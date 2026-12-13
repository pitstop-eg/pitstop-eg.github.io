// PitStop Brief Inbox backend: public brief submission endpoint and admin API.
// The admin shell itself is a static asset in ../public/admin.html.
import { SOCIAL_POST_UPSERT_SQL, SOCIAL_SYNC_STATE_UPSERT_SQL } from "./socialSql.mjs";
const ALLOWED_ORIGINS = new Set([
  "https://pitstop-eg.github.io",
]);

const SITE_ORIGIN = "https://pitstop-eg.github.io";
const TELEGRAM_LIMIT = 4096;

const LIMITS = {
  name: 100,
  phone: 40,
  brand: 120,
  budget: 100,
  email: 200,
  lanes: 200,
  message: 5000,
};
const LABELS = {
  name: "Name",
  phone: "Phone",
  brand: "Brand",
  budget: "Budget",
  email: "Email",
  lanes: "Lanes",
  message: "Message",
};
export const LANE_LABELS = {
  web: "Web & Systems",
  design: "Design",
  ads: "Ads",
  video: "Video",
  help: "Help me choose",
};
const LANE_IDS = new Set(Object.keys(LANE_LABELS));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 5;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX = 5;

const SESSION_COOKIE = "pitstop_admin_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
function cookieAttrs(secure) {
  return secure
    ? "Path=/; HttpOnly; Secure; SameSite=Strict"
    : "Path=/; HttpOnly; SameSite=Strict";
}
const SOCIAL_COLUMNS = "id, platform, external_id, permalink, media_type, caption, published_at, thumbnail_key, has_media, is_hidden, is_pinned, is_archived, sort_order, source, raw_updated_at, created_at";
const WORKSPACE_CAP = 10;
const ARCHIVE_SEARCH_CAP = 50;
const ALERT_THROTTLE_MS = 24 * 60 * 60 * 1000;
const GRAPH_API_BASE = "https://graph.facebook.com/v21.0";
const SOCIAL_PLATFORMS = ["facebook", "instagram", "tiktok"];
const TIKTOK_SOURCE_COLUMNS = "id, url, published_at, last_synced_at, last_error, created_at";
// SOCIAL_POST_UPSERT_SQL / SOCIAL_SYNC_STATE_UPSERT_SQL live in ./socialSql.mjs (see there).
const BRIEF_COLUMNS = "id, name, phone, brand, budget, email, lanes, message, page, created_at, is_read";
const DEFAULT_PAGE_SIZE = 8;
const FILTER_WHERE = { unread: " WHERE is_read = 0", read: " WHERE is_read = 1" };

// Best-effort per Worker isolate; not global or DDoS-grade limits.
const submissionHits = new Map();
const loginHits = new Map();

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    const { pathname } = requestUrl;

    if (pathname.startsWith("/admin/api/")) return adminApi(request, env, pathname, requestUrl);

    const cors = corsHeaders(request.headers.get("Origin") || "", env);
    const socialPath = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Allow-Methods": socialPath.startsWith("/api/social") ? "GET, OPTIONS" : "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    if (socialPath === "/api/social") return publicSocial(request, env, cors);
    if (socialPath.startsWith("/api/social/media/")) return socialMedia(request, env, socialPath, cors);

    if (pathname !== "/api/briefs") return json({ ok: false, error: "Not found." }, 404, cors);
    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed." }, 405, cors);

    let form;
    try {
      form = await request.formData();
    } catch {
      return respondSubmission(request, {
        ok: false,
        status: 400,
        error: "Expected form data.",
        page: "/ar",
        cors,
      });
    }

    const page = normalizePage(text(form, "page"));

    // Bots that fill the honeypot get the success response they expect, before
    // the rate limiter can reveal the trap.
    if (text(form, "botcheck") || text(form, "website")) {
      return respondSubmission(request, { ok: true, status: 200, page, cors });
    }

    if (isRateLimited(submissionHits, clientIp(request), RATE_MAX, RATE_WINDOW_MS)) {
      return respondSubmission(request, {
        ok: false,
        status: 429,
        error: "Too many submissions. Please try again shortly.",
        page,
        cors,
      });
    }

    const values = {
      name: text(form, "name"),
      phone: text(form, "phone"),
      brand: text(form, "brand"),
      budget: text(form, "budget"),
      email: text(form, "email"),
      lanes: extractLanes(form),
      message: text(form, "message"),
      page,
    };

    const error = validate(values);
    if (error) {
      return respondSubmission(request, { ok: false, status: 400, error, page, cors });
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    try {
      await env.DB.prepare(
        "INSERT INTO briefs (id, name, phone, brand, budget, email, lanes, message, page, created_at, is_read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
      )
        .bind(
          id,
          values.name,
          values.phone,
          values.brand,
          values.budget,
          values.email,
          values.lanes,
          values.message,
          values.page,
          createdAt,
        )
        .run();
    } catch (err) {
      console.error("Failed to store brief", err);
      return respondSubmission(request, {
        ok: false,
        status: 500,
        error: "Could not save your brief. Please try again.",
        page,
        cors,
      });
    }

    // Storage already succeeded, so a notification failure must not fail the visitor.
    try {
      await notifyTelegram(env, { ...values, id }, dashboardOrigin(requestUrl, env));
    } catch (err) {
      console.error("Failed to send Telegram notification", err);
    }

    return respondSubmission(request, { ok: true, status: 200, page, cors });
  },

  // Cron (every 6 hours, see wrangler.toml): sync all platforms independently.
  async scheduled(event, env, ctx) {
    const run = syncAllSocial(env);
    if (ctx?.waitUntil) ctx.waitUntil(run);
    else await run;
  },
};

// --- Social posts: public feed, R2 media, admin curation ---

function compareSocial(a, b) {
  if (Boolean(b.is_pinned) !== Boolean(a.is_pinned)) return b.is_pinned ? 1 : -1;
  const aSort = a.sort_order, bSort = b.sort_order;
  if (aSort == null && bSort != null) return 1;
  if (aSort != null && bSort == null) return -1;
  if (aSort != null && bSort != null && aSort !== bSort) return aSort - bSort;
  const byDate = String(b.published_at || "").localeCompare(String(a.published_at || ""));
  return byDate || String(a.id || "").localeCompare(String(b.id || ""));
}

function normalizePublicPost(row, origin = "") {
  const hasMedia = Boolean(row.has_media) && Boolean(row.thumbnail_key);
  return {
    id: row.id, platform: row.platform, external_id: row.external_id, permalink: row.permalink,
    media_type: row.media_type, caption: row.caption, published_at: row.published_at,
    has_media: hasMedia, is_pinned: Boolean(row.is_pinned), sort_order: row.sort_order ?? null,
    // Absolute: the site (GitHub Pages) and this Worker are different origins.
    thumbnail_url: hasMedia ? `${origin}/api/social/media/${encodeURIComponent(row.id)}` : null,
  };
}

async function publicSocial(request, env, cors) {
  if (request.method !== "GET" && request.method !== "HEAD") return json({ ok: false, error: "Method not allowed." }, 405, cors);
  let rows;
  try {
    ({ results: rows } = await env.DB.prepare(
      `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE is_hidden = 0 AND is_archived = 0`,
    ).all());
  } catch (err) {
    console.error("Failed to load social posts", err);
    return json({ ok: false, error: "Social feed unavailable." }, 500, cors);
  }
  let lastSyncAt = null;
  const platforms = Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, { last_success_at: null, last_error: null }]));
  try {
    const { results } = await env.DB.prepare("SELECT platform, last_success_at, last_error FROM social_sync_state").all();
    for (const row of results || []) {
      if (platforms[row.platform]) platforms[row.platform] = { last_success_at: row.last_success_at ?? null, last_error: row.last_error ?? null };
      if (row.last_success_at && (!lastSyncAt || row.last_success_at > lastSyncAt)) lastSyncAt = row.last_success_at;
    }
  } catch { /* sync state is optional metadata; the feed itself still serves */ }

  const origin = new URL(request.url).origin;
  const posts = Object.fromEntries(SOCIAL_PLATFORMS.map((p) => [p, []]));
  for (const row of (rows || []).filter((r) => !r.is_hidden && !r.is_archived).sort(compareSocial)) {
    if (posts[row.platform] && posts[row.platform].length < 3) posts[row.platform].push(normalizePublicPost(row, origin));
  }
  const headers = { ...cors, "Cache-Control": "public, max-age=60, s-maxage=300" };
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: { ...headers, "Content-Type": "application/json" } });
  return json({ ok: true, posts, platforms, last_sync_at: lastSyncAt, generated_at: new Date().toISOString() }, 200, headers);
}

async function socialMedia(request, env, pathname, cors) {
  const notFound = () => json({ ok: false, error: "Not found." }, 404, cors);
  if (request.method !== "GET" && request.method !== "HEAD") return json({ ok: false, error: "Method not allowed." }, 405, cors);
  const id = decodeId(pathname.slice("/api/social/media/".length));
  if (!id || id.includes("/") || id.includes("\\") || id.includes("..")) return notFound();

  let key;
  try {
    const row = await env.DB.prepare("SELECT thumbnail_key, has_media FROM social_posts WHERE id = ?").bind(id).first();
    if (!row?.thumbnail_key) return notFound();
    key = row.thumbnail_key;
  } catch { return notFound(); }

  if (!env.MEDIA?.get) return notFound();
  let object;
  try { object = await env.MEDIA.get(key); } catch { return notFound(); }
  if (!object) return notFound();

  const headers = {
    ...cors,
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Type": object.httpMetadata?.contentType || "application/octet-stream",
    "X-Content-Type-Options": "nosniff",
  };
  const etag = object.httpEtag;
  if (etag) headers.ETag = etag;
  return new Response(request.method === "HEAD" ? null : (object.body ?? object), { status: 200, headers });
}

// --- TikTok curation: curated URLs resolved via oEmbed into social_posts ---

function shortHash(value) {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) hash = (((hash << 5) + hash) ^ value.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

function normalizePublishedAt(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(trimmed)) return null;
  const time = Date.parse(trimmed);
  if (Number.isNaN(time)) return null;
  const date = new Date(time);
  if (date.getUTCFullYear() < 2000 || date.getUTCFullYear() > 2100) return null;
  return date.toISOString();
}

// TikTok IDs pack the creation time (seconds) into their upper 32 bits.
function extractTikTokPublishedAt(externalId) {
  if (!/^\d{15,}$/.test(String(externalId || ""))) return null;
  const seconds = Number(BigInt(externalId) >> 32n);
  if (seconds < 946684800 || seconds > 4102444800) return null;
  return new Date(seconds * 1000).toISOString();
}

function parseTikTokUrl(value) {
  if (typeof value !== "string" || value.trim().length > 2048) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "tiktok.com" && !host.endsWith(".tiktok.com")) return null;
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const match = pathname.match(/\/(video|photo)\/(\d{10,})/);
  const lastSegment = pathname.split("/").pop() || "";
  const externalId = match ? match[2] : (/^\d{15,}$/.test(lastSegment) ? lastSegment : null);
  // Query string (e.g. ?image_index=5 on photo carousels) is dropped: the post URL is canonical.
  return { url: `https://${host}${pathname}`, externalId, mediaKind: match ? match[1] : null };
}

function tiktokMediaType(parsed, oembed) {
  if (parsed.mediaKind === "photo" || oembed.type === "photo") return "photo";
  return "video";
}

function resolveTikTokExternalId(parsed, oembed) {
  if (parsed.externalId) return parsed.externalId;
  if (/^\d+$/.test(String(oembed.embed_product_id || ""))) return String(oembed.embed_product_id);
  const fromHtml = String(oembed.html || "").match(/data-video-id="(\d+)"/);
  if (fromHtml) return fromHtml[1];
  return `url-${shortHash(parsed.url)}`;
}

async function fetchTikTokOembed(url) {
  const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`TikTok oEmbed responded ${res.status}`);
  let data;
  try { data = await res.json(); } catch { throw new Error("TikTok oEmbed returned invalid JSON"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("TikTok oEmbed returned invalid JSON");
  return data;
}

// TikTok oEmbed no longer returns title/thumbnail_url (its own docs example is minimal),
// so missing fields fall back to Microlink's link-preview metadata for the post URL:
// description is the real caption for video posts, image.url is the poster / first
// photo image. Photo posts with no caption text get Microlink boilerplate instead
// ("34 likes, 5 comments. Check out …"): it is flagged here and used by the caller
// only as a last-resort caption, so caption-less posts don't render empty (the
// like/comment counts freeze at sync time). Any failure must never fail the sync.
const TIKTOK_BOILERPLATE_RE = /^\s*[\d,.]+\s+likes?,\s*[\d,.]+\s+comments?\./i;
async function fetchMicrolinkMetadata(url) {
  try {
    const res = await fetch(`https://api.microlink.io?url=${encodeURIComponent(url)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return {};
    const body = await res.json().catch(() => null);
    const data = body?.data;
    if (!data || typeof data !== "object") return {};
    const description = typeof data.description === "string" ? data.description.trim() : "";
    const imageUrl = typeof data.image?.url === "string" && /^https?:\/\//i.test(data.image.url) ? data.image.url : null;
    return { caption: description || null, boilerplate: TIKTOK_BOILERPLATE_RE.test(description), thumbnailUrl: imageUrl };
  } catch {
    return {};
  }
}

async function recordSyncState(env, platform, error, now) {
  try {
    await env.DB.prepare(SOCIAL_SYNC_STATE_UPSERT_SQL).bind(platform, now, error ? null : now, error).run();
  } catch { /* sync state is optional metadata */ }
}

async function recordTikTokSyncState(env, error, now) {
  return recordSyncState(env, "tiktok", error, now);
}

// Rate-limited failure alert: at most one Telegram message per platform per
// ALERT_THROTTLE_MS (tracked in social_sync_state.last_alert_at), so repeated
// 6-hour cron failures do not spam the team. Best-effort: never throws.
async function maybeAlertSyncFailure(env, platform, error, now = new Date().toISOString()) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  try {
    const row = await env.DB.prepare(
      "SELECT platform, last_attempt_at, last_success_at, last_error, last_alert_at FROM social_sync_state WHERE platform = ?",
    ).bind(platform).first();
    const lastAlert = Date.parse(row?.last_alert_at || "");
    if (!Number.isNaN(lastAlert) && Date.now() - lastAlert < ALERT_THROTTLE_MS) return false;
    const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: `PitStop social sync failed (${platform}): ${String(error).slice(0, 1000)}\nStale posts are still being served.`,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    await env.DB.prepare("UPDATE social_sync_state SET last_alert_at = ? WHERE platform = ?").bind(now, platform).run();
    return true;
  } catch (err) {
    console.error("Failed to send social sync Telegram alert", err);
    return false;
  }
}

// Workspace cap: at most WORKSPACE_CAP non-archived, non-pinned posts per
// platform. Excess is archived from the bottom of the display order (pinned
// exempt). Archiving never deletes the row or its R2 thumbnail.
async function enforceWorkspaceCap(env, platform) {
  let rows;
  try {
    ({ results: rows } = await env.DB.prepare(
      `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ?`,
    ).bind(platform).all());
  } catch { return 0; /* e.g. migration 0003 not applied yet; cap is best-effort */ }
  const excess = (rows || []).filter((p) => !p.is_archived && !p.is_pinned).sort(compareSocial);
  const over = excess.length - WORKSPACE_CAP;
  if (over <= 0) return 0;
  for (const post of excess.slice(-over)) {
    try {
      await env.DB.prepare("UPDATE social_posts SET is_archived = ? WHERE id = ?").bind(1, post.id).run();
    } catch { /* best-effort */ }
  }
  return over;
}

// Restore appends the post to the end of its platform workspace band (pinned
// band end if pinned, otherwise the very end), then renumbers the platform
// workspace sort_order 0..n-1 in display order. Returns the new sort_order.
async function renumberWorkspaceAfterRestore(env, restored) {
  const { results } = await env.DB.prepare(
    `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ?`,
  ).bind(restored.platform).all();
  const others = (results || []).filter((p) => !p.is_archived && p.id !== restored.id).sort(compareSocial);
  const insertAt = restored.is_pinned ? others.filter((p) => p.is_pinned).length : others.length;
  others.splice(insertAt, 0, restored);
  for (let i = 0; i < others.length; i += 1) {
    await env.DB.prepare("UPDATE social_posts SET sort_order = ? WHERE id = ?").bind(i, others[i].id).run();
  }
  return insertAt;
}

async function markTikTokSourceError(env, source, message, now = new Date().toISOString()) {
  const error = String(message).slice(0, 500);
  try {
    await env.DB.prepare("UPDATE tiktok_sources SET last_error = ? WHERE id = ?").bind(error, source.id).run();
  } catch { /* the returned error still surfaces the failure */ }
  await recordTikTokSyncState(env, error, now);
  return { ...source, last_error: error };
}

async function persistThumbnail(env, platform, externalId, thumbnailUrl, existing) {
  const fallback = existing?.thumbnail_key
    ? { thumbnail_key: existing.thumbnail_key, has_media: existing.has_media ? 1 : 0 }
    : { thumbnail_key: null, has_media: 0 };
  if (typeof thumbnailUrl !== "string" || !thumbnailUrl) return fallback;
  try {
    const res = await fetch(thumbnailUrl, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Thumbnail responded ${res.status}`);
    const bytes = await res.arrayBuffer();
    if (!bytes.byteLength) throw new Error("Thumbnail was empty");
    let contentType = (res.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) contentType = "image/jpeg";
    const ext = { "image/png": "png", "image/webp": "webp", "image/gif": "gif" }[contentType] || "jpg";
    if (!env.MEDIA?.put) throw new Error("R2 media bucket is not configured");
    // One deterministic key per post (reused on re-sync): no orphaned objects or rotating signed-URL keys.
    const safeId = String(externalId).replace(/[^A-Za-z0-9_-]/g, "-");
    const key = existing?.thumbnail_key || `${platform}-${safeId}.${ext}`;
    await env.MEDIA.put(key, bytes, { httpMetadata: { contentType } });
    return { thumbnail_key: key, has_media: 1 };
  } catch {
    return fallback;
  }
}

function persistTikTokThumbnail(env, externalId, thumbnailUrl, existing) {
  return persistThumbnail(env, "tiktok", externalId, thumbnailUrl, existing);
}

async function syncTikTokSource(env, source) {
  const now = new Date().toISOString();
  const parsed = parseTikTokUrl(source.url);
  if (!parsed) {
    const error = "Not a valid TikTok post URL.";
    return { source: await markTikTokSourceError(env, source, error, now), error };
  }
  // A stored date (auto-extracted on add, or manually edited) wins over re-extraction.
  const publishedAt = normalizePublishedAt(source.published_at) || extractTikTokPublishedAt(parsed.externalId) || now;

  let oembed;
  try {
    // TikTok oEmbed rejects /photo/ URLs (400) but answers the same post ID under /video/;
    // the stored permalink/media type still come from the original photo URL.
    const oembedUrl = parsed.mediaKind === "photo" ? parsed.url.replace("/photo/", "/video/") : parsed.url;
    oembed = await fetchTikTokOembed(oembedUrl);
  } catch (err) {
    const error = `TikTok oEmbed fetch failed: ${err?.message || err}`;
    return { source: await markTikTokSourceError(env, source, error, now), error: error.slice(0, 500) };
  }

  const externalId = resolveTikTokExternalId(parsed, oembed);
  const existing = await env.DB.prepare(
    `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ? AND external_id = ?`,
  ).bind("tiktok", externalId).first();
  let caption = typeof oembed.title === "string" ? oembed.title : "";
  let thumbnailUrl = typeof oembed.thumbnail_url === "string" ? oembed.thumbnail_url : null;
  // Only pay for Microlink when a field is missing everywhere; never blank a stored caption.
  // A stored boilerplate caption counts as missing, so a real caption can replace it later;
  // boilerplate itself is only used when no real caption exists anywhere.
  const storedCaption = existing?.caption || "";
  const storedIsBoilerplate = TIKTOK_BOILERPLATE_RE.test(storedCaption);
  const needsMeta = (!caption && (!storedCaption || storedIsBoilerplate)) || (!thumbnailUrl && !existing?.thumbnail_key);
  if (needsMeta) {
    const meta = await fetchMicrolinkMetadata(parsed.url);
    if (!caption && meta.caption && (!meta.boilerplate || !storedCaption || storedIsBoilerplate)) caption = meta.caption;
    if (!thumbnailUrl) thumbnailUrl = meta.thumbnailUrl || null;
  }
  if (!caption) caption = storedCaption;
  const thumb = await persistTikTokThumbnail(env, externalId, thumbnailUrl, existing);
  const postId = `tiktok-${externalId}`;
  await env.DB.prepare(SOCIAL_POST_UPSERT_SQL).bind(
    postId, "tiktok", externalId, parsed.url, tiktokMediaType(parsed, oembed),
    caption.slice(0, 5000),
    publishedAt, thumb.thumbnail_key, thumb.has_media, "oembed", now, existing?.created_at || now,
  ).run();
  await env.DB.prepare("UPDATE tiktok_sources SET published_at = ?, last_synced_at = ?, last_error = NULL WHERE id = ?")
    .bind(publishedAt, now, source.id).run();
  await enforceWorkspaceCap(env, "tiktok");
  await recordTikTokSyncState(env, null, now);
  const post = await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE id = ?`).bind(postId).first();
  return { source: { ...source, published_at: publishedAt, last_synced_at: now, last_error: null }, post };
}

async function syncAllTikTokSources(env) {
  const { results } = await env.DB.prepare(
    `SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources ORDER BY created_at ASC`,
  ).all();
  const out = [];
  for (const source of results || []) {
    try {
      out.push(await syncTikTokSource(env, source));
    } catch (err) {
      const error = String(err?.message || err).slice(0, 500);
      out.push({ source: await markTikTokSourceError(env, source, error), error });
    }
  }
  return out;
}

// --- Meta Graph API sync: Facebook Page feed + Instagram Professional media ---

async function fetchMetaJson(env, path, label) {
  const res = await fetch(`${GRAPH_API_BASE}/${path}&access_token=${encodeURIComponent(env.META_ACCESS_TOKEN)}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  });
  let body = null;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) {
    const detail = typeof body?.error?.message === "string" ? `: ${body.error.message}` : "";
    throw new Error(`${label} Graph API responded ${res.status}${detail}`);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(`${label} Graph API returned invalid JSON`);
  return body;
}

async function upsertMetaPost(env, platform, externalId, { permalink, mediaType, caption, publishedAt, thumbnailUrl }) {
  const now = new Date().toISOString();
  const existing = await env.DB.prepare(
    `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ? AND external_id = ?`,
  ).bind(platform, externalId).first();
  const thumb = await persistThumbnail(env, platform, externalId, thumbnailUrl, existing);
  await env.DB.prepare(SOCIAL_POST_UPSERT_SQL).bind(
    `${platform}-${externalId}`, platform, externalId, permalink || existing?.permalink || "",
    mediaType, String(caption || existing?.caption || "").slice(0, 5000),
    publishedAt || existing?.published_at || now, thumb.thumbnail_key, thumb.has_media,
    "meta", now, existing?.created_at || now,
  ).run();
  return existing;
}

async function syncFacebook(env) {
  if (!env.FB_PAGE_ID || !env.META_ACCESS_TOKEN) {
    throw new Error("Facebook sync is not configured: set FB_PAGE_ID and META_ACCESS_TOKEN.");
  }
  const body = await fetchMetaJson(
    env,
    `${env.FB_PAGE_ID}/posts?fields=id,message,full_picture,permalink_url,created_time,attachments&limit=25`,
    "Facebook",
  );
  let synced = 0;
  for (const item of Array.isArray(body.data) ? body.data : []) {
    if (!item?.id) continue;
    const attachment = Array.isArray(item.attachments?.data) ? item.attachments.data[0] : null;
    const rawMediaType = String(attachment?.media_type || "").toLowerCase();
    const mediaType = rawMediaType.includes("video") ? "video" : (rawMediaType || "image");
    const thumbnailUrl = (typeof item.full_picture === "string" && item.full_picture)
      || attachment?.media?.image?.src || null;
    await upsertMetaPost(env, "facebook", String(item.id), {
      permalink: typeof item.permalink_url === "string" ? item.permalink_url : null,
      mediaType,
      caption: typeof item.message === "string" ? item.message : null,
      publishedAt: normalizePublishedAt(item.created_time),
      thumbnailUrl,
    });
    synced += 1;
  }
  await enforceWorkspaceCap(env, "facebook");
  return synced;
}

async function syncInstagram(env) {
  if (!env.IG_USER_ID || !env.META_ACCESS_TOKEN) {
    throw new Error("Instagram sync is not configured: set IG_USER_ID and META_ACCESS_TOKEN.");
  }
  const body = await fetchMetaJson(
    env,
    `${env.IG_USER_ID}/media?fields=id,caption,media_type,media_url,thumbnail_url,permalink,timestamp&limit=25`,
    "Instagram",
  );
  let synced = 0;
  for (const item of Array.isArray(body.data) ? body.data : []) {
    if (!item?.id) continue;
    const rawType = String(item.media_type || "").toUpperCase();
    const isVideo = rawType === "VIDEO" || rawType === "REELS";
    const mediaType = isVideo ? "video"
      : rawType === "CAROUSEL_ALBUM" ? "carousel_album"
      : rawType === "IMAGE" ? "image"
      : (rawType ? rawType.toLowerCase() : "image");
    // Video posts use thumbnail_url (poster); media_url is the video file.
    // Copyright-stripped audio can omit both: thumbnail stays null (has_media = 0).
    const thumbnailUrl = isVideo
      ? (typeof item.thumbnail_url === "string" ? item.thumbnail_url : null)
      : (item.media_url || item.thumbnail_url || null);
    await upsertMetaPost(env, "instagram", String(item.id), {
      permalink: typeof item.permalink === "string" ? item.permalink : null,
      mediaType,
      caption: typeof item.caption === "string" ? item.caption : null,
      publishedAt: normalizePublishedAt(item.timestamp),
      thumbnailUrl,
    });
    synced += 1;
  }
  await enforceWorkspaceCap(env, "instagram");
  return synced;
}

// One platform's sync, isolated: failure records state + alerts and leaves
// previously synced posts untouched (stale-on-error), never blocking others.
async function syncMetaPlatform(env, platform, syncFn) {
  const now = new Date().toISOString();
  try {
    const synced = await syncFn(env);
    await recordSyncState(env, platform, null, now);
    return { platform, synced, failed: 0, error: null };
  } catch (err) {
    const error = String(err?.message || err).slice(0, 500);
    await recordSyncState(env, platform, error, now);
    await maybeAlertSyncFailure(env, platform, error, now);
    return { platform, synced: 0, failed: 1, error };
  }
}

async function syncAllSocial(env) {
  const results = [
    await syncMetaPlatform(env, "facebook", syncFacebook),
    await syncMetaPlatform(env, "instagram", syncInstagram),
  ];
  const now = new Date().toISOString();
  try {
    const tiktok = await syncAllTikTokSources(env);
    const failures = tiktok.filter((r) => r.error);
    if (failures.length > 0) {
      const error = `TikTok sync failed for ${failures.length} of ${tiktok.length} source(s): ${failures[0].error}`.slice(0, 500);
      await recordSyncState(env, "tiktok", error, now);
      await maybeAlertSyncFailure(env, "tiktok", error, now);
      results.push({ platform: "tiktok", synced: tiktok.length - failures.length, failed: failures.length, error });
    } else {
      results.push({ platform: "tiktok", synced: tiktok.length, failed: 0, error: null });
    }
  } catch (err) {
    const error = String(err?.message || err).slice(0, 500);
    await recordSyncState(env, "tiktok", error, now);
    await maybeAlertSyncFailure(env, "tiktok", error, now);
    results.push({ platform: "tiktok", synced: 0, failed: 1, error });
  }
  return results;
}

async function tiktokPostForSource(env, source) {
  const parsed = parseTikTokUrl(source.url);
  if (parsed?.externalId) {
    const byId = await env.DB.prepare(
      `SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ? AND external_id = ?`,
    ).bind("tiktok", parsed.externalId).first();
    if (byId) return byId;
  }
  return env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE permalink = ?`)
    .bind(parsed?.url || source.url).first();
}

async function parseJsonObject(request) {
  let body;
  try { body = await request.json(); } catch { return null; }
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

function normalizePage(value) {
  return value === "/en" ? "/en" : "/ar";
}

function extractLanes(form) {
  const seen = new Set();
  const lanes = [];
  for (const item of form.getAll("lane")) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!LANE_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    lanes.push(id);
  }
  return lanes.join(", ");
}

function laneLabels(lanes) {
  return String(lanes || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => LANE_LABELS[id] || id)
    .join(", ");
}

function wantsJson(request) {
  return (request.headers.get("Accept") || "").toLowerCase().includes("application/json");
}

function respondSubmission(request, { ok, status, error, page, cors }) {
  if (wantsJson(request)) {
    return json(ok ? { ok: true } : { ok: false, error }, status, cors);
  }
  return html(renderSubmissionHtml({ ok, error, page }), status);
}

function renderSubmissionHtml({ ok, error, page }) {
  const isEn = page === "/en";
  const dir = isEn ? "ltr" : "rtl";
  const lang = isEn ? "en" : "ar";
  const homeUrl = isEn ? `${SITE_ORIGIN}/en/` : `${SITE_ORIGIN}/`;
  const returnUrl = isEn ? `${SITE_ORIGIN}/en/#contact` : `${SITE_ORIGIN}/#contact`;

  const title = isEn
    ? (ok ? "PitStop | Brief received" : "PitStop | Could not send brief")
    : (ok ? "PitStop | وصلنا برِيفك" : "PitStop | ماحصلش إرسال");
  const badge = isEn ? (ok ? "Brief received" : "Submission error") : (ok ? "تم الاستلام" : "تعذر الإرسال");
  const heading = isEn
    ? (ok ? "Your brief is in." : "That brief didn't go through.")
    : (ok ? "وصلنا برِيفك بنجاح." : "ماحصلش إرسال للبرِيف.");
  const bodyText = ok
    ? (isEn
        ? "Thank you for reaching out. The PitStop team will review your brief and get back to you soon."
        : "شكرًا لتواصلك معانا. فريق PitStop هيراجع برِيفك وهيرد عليك في أقرب وقت.")
    : (isEn
        ? `Please go back and check your form details (${error}), or email us directly.`
        : `تأكد من بيانات الفورم وحاول مرة تانية (${error})، أو ابعتلنا على الإيميل مباشرة.`);
  const backLabel = isEn ? "Back to PitStop" : "ارجع للموقع";
  const emailLabel = isEn ? "or email pitstop.agency.eg@gmail.com" : "أو ابعتلنا على الإيميل";

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#0A0F15">
<title>${escapeHtml(title)}</title>
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/favicon.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" sizes="180x180" href="/assets/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">
<style>
  :root {
    --red: #D81316;
    --red-deep: #A11F1D;
    --yellow: #FDBC07;
    --asphalt: #0A0F15;
    --track: #625D5E;
    --paper: #F1EEEB;
  }
  * { box-sizing: border-box; margin: 0; }
  body {
    background: var(--asphalt);
    color: var(--paper);
    font-family: "Cairo", Tahoma, Arial, sans-serif;
    line-height: 1.8;
    min-height: 100svh;
    display: flex;
    flex-direction: column;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 960px; width: 100%; margin: 0 auto; padding: 0 1.25rem; }
  a:focus-visible { outline: 3px solid var(--yellow); outline-offset: 3px; }
  ::selection { background: var(--yellow); color: var(--asphalt); }
  h1 { text-wrap: balance; }
  p { text-wrap: pretty; }

  .site-header { background: var(--asphalt); color: var(--paper); }
  .site-header .wrap { display: flex; align-items: center; padding: 1.1rem 1.25rem; }
  .brand { display: inline-flex; flex: none; }
  .brand img { display: block; height: 28px; width: auto; }

  main { flex: 1; display: grid; }
  .submission {
    position: relative;
    display: grid;
    align-content: center;
    min-height: calc(100svh - 4rem);
    padding: 4.5rem 0 7.5rem;
  }
  .tagline {
    display: flex;
    align-items: center;
    gap: .6rem;
    font-size: .85rem;
    letter-spacing: .16em;
    font-variant-caps: small-caps;
    font-weight: 700;
    color: ${ok ? "var(--paper)" : "var(--yellow)"};
  }
  .checker {
    display: inline-block;
    flex: none;
    width: 1.4rem;
    height: 1.4rem;
    margin-inline-end: .4rem;
    background:
      conic-gradient(${ok ? "var(--red)" : "var(--yellow)"} 25%, transparent 0 50%, ${ok ? "var(--red)" : "var(--yellow)"} 0 75%, transparent 0)
      0 0 / .7rem .7rem;
  }
  h1 {
    margin-top: 1.1rem;
    font-size: clamp(2.1rem, 5vw, 3.4rem);
    font-weight: 800;
    line-height: 1.2;
    letter-spacing: -.02em;
    max-width: ${isEn ? "24ch" : "18ch"};
    overflow-wrap: anywhere;
  }
  .lede {
    margin-top: 1.1rem;
    max-width: 52ch;
    opacity: .8;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: .75rem 1.5rem;
    margin-top: 2rem;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: .6rem;
    padding: .75rem 1.9rem;
    background: var(--red);
    color: #fff;
    text-decoration: none;
    font: inherit;
    font-weight: 800;
    border-radius: 4px;
    transition: background .25s;
  }
  .btn:hover { background: var(--red-deep); }
  .btn svg { width: 1.15em; height: 1.15em; flex: none; transition: transform .35s cubic-bezier(.16,1,.3,1); }
  .btn:hover svg { transform: translateX(4px); }
  html[dir="rtl"] .btn svg { transform: scaleX(-1); }
  html[dir="rtl"] .btn:hover svg { transform: scaleX(-1) translateX(4px); }
  .quiet { color: var(--paper); text-underline-offset: .2em; }
  .quiet:hover { color: var(--yellow); }
  .flag {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    height: 28px;
    background:
      conic-gradient(var(--paper) 25%, transparent 0 50%, var(--paper) 0 75%, transparent 0)
      0 0 / 28px 28px;
    animation: contact-flag 3.6s linear infinite;
  }
  @keyframes contact-flag { to { background-position: 28px 0; } }
  @media (prefers-reduced-motion: reduce) {
    .flag { animation: none; }
    .btn, .btn svg { transition: none; }
  }
</style>
</head>
<body>
  <header class="site-header">
    <div class="wrap">
      <a class="brand" href="${homeUrl}">
        <img src="/assets/logo-white.png" alt="PitStop" width="78" height="28">
      </a>
    </div>
  </header>
  <main>
    <section class="submission">
      <div class="wrap">
        <p class="tagline"><span class="checker" aria-hidden="true"></span>${escapeHtml(badge)}</p>
        <h1>${escapeHtml(heading)}</h1>
        <p class="lede">${escapeHtml(bodyText)}</p>
        <div class="actions">
          <a class="btn" href="${returnUrl}">${escapeHtml(backLabel)} <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M16.1716 10.9999L10.8076 5.63589L12.2218 4.22168L20 11.9999L12.2218 19.778L10.8076 18.3638L16.1716 12.9999H4V10.9999H16.1716Z"/></svg></a>
          ${ok ? "" : `<a class="quiet" href="mailto:pitstop.agency.eg@gmail.com">${escapeHtml(emailLabel)}</a>`}
        </div>
      </div>
      <div class="flag" aria-hidden="true"></div>
    </section>
  </main>
</body>
</html>`;
}

async function notifyTelegram(env, brief, origin) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.error("Telegram notification skipped: credentials are not configured");
    return;
  }

  const lines = [
    "<b>New PitStop brief</b>",
    "",
    `<b>Brand:</b> ${escapeHtml(brief.brand)}`,
    `<b>Name:</b> ${escapeHtml(brief.name)}`,
    `<b>Phone:</b> ${escapeHtml(brief.phone)}`,
  ];
  if (brief.email) lines.push(`<b>Email:</b> ${escapeHtml(brief.email)}`);
  if (brief.budget) lines.push(`<b>Budget:</b> ${escapeHtml(brief.budget)}`);
  lines.push(`<b>Lanes:</b> ${escapeHtml(laneLabels(brief.lanes))}`);
  lines.push(`<b>Page:</b> ${escapeHtml(brief.page === "/en" ? "English (/en)" : "Arabic (/ar)")}`);
  lines.push("", "");

  const header = lines.join("\n");
  const footer = `\n\n<a href="${origin}/admin?brief=${encodeURIComponent(brief.id)}">Open in dashboard</a>`;

  // Telegram rejects messages over 4096 characters, and escaping can expand a
  // 5000-character message well past that, so trim the body to the room left.
  const body = fitEscaped(brief.message, TELEGRAM_LIMIT - header.length - footer.length);
  const messageText = `${header}${body}${footer}`;

  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: messageText, parse_mode: "HTML" }),
    // A hung Telegram must not hold the visitor's request open.
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Telegram responded ${res.status}: ${detail}`);
  }
}

// Escapes the value into at most `budget` characters, keeping whole characters
// so no entity is cut in half. A trimmed body ends with an ellipsis.
function fitEscaped(value, budget) {
  if (budget <= 1) return "…";
  let out = "";
  for (const char of value) {
    const escaped = escapeHtml(char);
    if (out.length + escaped.length > budget - 1) return `${out}…`;
    out += escaped;
  }
  return out;
}

// Telegram's HTML mode only needs these three escaped (plus quotes for safety).
function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function adminApi(request, env, pathname, requestUrl) {
  if (pathname === "/admin/api/login") return login(request, env, requestUrl);
  if (pathname === "/admin/api/logout") return logout(request, env, requestUrl);

  if (!(await validSession(request, env))) {
    return json({ ok: false, error: "Unauthorized." }, 401);
  }

  if (pathname === "/admin/api/social/sync-state") {
    if (request.method !== "GET") return methodNotAllowed();
    let rows = [];
    try {
      ({ results: rows } = await env.DB.prepare("SELECT platform, last_attempt_at, last_success_at, last_error, last_alert_at FROM social_sync_state").all());
    } catch { rows = []; }
    const byPlatform = Object.fromEntries((rows || []).map((r) => [r.platform, r]));
    const platforms = SOCIAL_PLATFORMS.map((platform) => ({
      platform,
      last_attempt_at: byPlatform[platform]?.last_attempt_at ?? null,
      last_success_at: byPlatform[platform]?.last_success_at ?? null,
      last_error: byPlatform[platform]?.last_error ?? null,
      last_alert_at: byPlatform[platform]?.last_alert_at ?? null,
    }));
    const lastSyncAt = platforms.reduce((max, p) => (p.last_success_at && (!max || p.last_success_at > max) ? p.last_success_at : max), null);
    return json({ ok: true, platforms, sync: platforms, last_sync_at: lastSyncAt }, 200);
  }

  if (pathname === "/admin/api/social/sync") {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const results = await syncAllSocial(env);
    const failed = results.filter((r) => r.error).length;
    return json({ ok: failed === 0, results, synced: results.reduce((n, r) => n + (r.synced || 0), 0), failed }, 200);
  }

  // Archive search: archived posts by caption/platform/date, capped, no pagination.
  if (pathname === "/admin/api/social/posts/archive") {
    if (request.method !== "GET") return methodNotAllowed();
    const platform = requestUrl.searchParams.get("platform");
    if (platform !== null && !SOCIAL_PLATFORMS.includes(platform)) return json({ ok: false, error: "Unknown platform." }, 400);
    const query = (requestUrl.searchParams.get("q") || "").trim().toLowerCase();
    const { results } = await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts`).all();
    const posts = (results || [])
      .filter((p) => p.is_archived && (!platform || p.platform === platform))
      .filter((p) => !query
        || String(p.caption || "").toLowerCase().includes(query)
        || String(p.platform || "").includes(query)
        || String(p.published_at || "").toLowerCase().includes(query))
      .sort(compareSocial)
      .slice(0, ARCHIVE_SEARCH_CAP);
    return json({ ok: true, posts }, 200);
  }

  if (pathname === "/admin/api/social/posts") {
    if (request.method !== "GET") return methodNotAllowed();
    const platform = requestUrl.searchParams.get("platform");
    if (platform !== null && !SOCIAL_PLATFORMS.includes(platform)) return json({ ok: false, error: "Unknown platform." }, 400);
    const { results } = platform
      ? await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE platform = ?`).bind(platform).all()
      : await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts`).all();
    // Workspace only: archived posts are excluded (search/restore via the archive endpoint).
    // Global feed order (pinned, then sort_order, then newest) across platforms,
    // so the admin drag list shows exactly what the public feed shows.
    const posts = (results || []).filter((p) => !p.is_archived).sort(compareSocial);
    return json({ posts }, 200);
  }

  // Bulk reorder from /admin drag-and-drop: ids in desired order get sort_order 0..n-1.
  // Editorial flags are untouched (only sort_order is written), so pins/hides survive.
  if (pathname === "/admin/api/social/posts/reorder") {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const body = await parseJsonObject(request);
    if (!body) return json({ ok: false, error: "Expected JSON." }, 400);
    if (Object.keys(body).some((k) => k !== "ids")) return json({ ok: false, error: "Unknown field." }, 400);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500
      || ids.some((id) => typeof id !== "string" || !id)
      || new Set(ids).size !== ids.length)
      return json({ ok: false, error: "ids must be a unique array of post ids." }, 400);
    const { results } = await env.DB.prepare("SELECT id, is_archived FROM social_posts").all();
    const known = new Set((results || []).map((r) => r.id));
    if (ids.some((id) => !known.has(id))) return json({ ok: false, error: "Unknown post id." }, 400);
    const archived = new Set((results || []).filter((r) => r.is_archived).map((r) => r.id));
    if (ids.some((id) => archived.has(id))) return json({ ok: false, error: "Archived posts cannot be reordered." }, 400);
    for (let i = 0; i < ids.length; i++) {
      await env.DB.prepare("UPDATE social_posts SET sort_order = ? WHERE id = ?").bind(i, ids[i]).run();
    }
    return json({ ok: true, reordered: ids.length }, 200);
  }

  const curationMatch = pathname.match(/^\/admin\/api\/social\/posts\/([^/]+)\/curation$/);
  if (curationMatch) {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const id = decodeId(curationMatch[1]);
    if (id === null) return json({ ok: false, error: "Social post not found." }, 404);
    const body = await parseJsonObject(request);
    if (!body) return json({ ok: false, error: "Expected JSON." }, 400);
    const allowed = ["is_hidden", "is_pinned", "is_archived", "sort_order"];
    if (Object.keys(body).some((k) => !allowed.includes(k))) return json({ ok: false, error: "Unknown field." }, 400);
    if (!allowed.some((k) => k in body)) return json({ ok: false, error: "At least one of is_hidden, is_pinned, is_archived, sort_order is required." }, 400);
    for (const field of ["is_hidden", "is_pinned", "is_archived"]) {
      if (field in body && typeof body[field] !== "boolean") return json({ ok: false, error: `${field} must be a boolean.` }, 400);
    }
    if ("sort_order" in body && body.sort_order !== null && (!Number.isSafeInteger(body.sort_order) || body.sort_order < 0))
      return json({ ok: false, error: "sort_order must be a non-negative integer or null." }, 400);

    const existing = await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE id = ?`).bind(id).first();
    if (!existing) return json({ ok: false, error: "Social post not found." }, 404);
    const isHidden = "is_hidden" in body ? (body.is_hidden ? 1 : 0) : (existing.is_hidden ? 1 : 0);
    const isPinned = "is_pinned" in body ? (body.is_pinned ? 1 : 0) : (existing.is_pinned ? 1 : 0);
    const isArchived = "is_archived" in body ? (body.is_archived ? 1 : 0) : (existing.is_archived ? 1 : 0);
    const sortOrder = "sort_order" in body ? body.sort_order : (existing.sort_order ?? null);
    const wasArchived = Boolean(existing.is_archived);
    const result = await env.DB.prepare("UPDATE social_posts SET is_hidden = ?, is_pinned = ?, is_archived = ?, sort_order = ? WHERE id = ?")
      .bind(isHidden, isPinned, isArchived, sortOrder, id).run();
    if (!result.meta?.changes) return json({ ok: false, error: "Social post not found." }, 404);
    const updated = { ...existing, is_hidden: isHidden, is_pinned: isPinned, is_archived: isArchived, sort_order: sortOrder };
    // Restore (archived -> workspace): appended to the workspace end, then renumbered.
    if (wasArchived && !isArchived) {
      updated.sort_order = await renumberWorkspaceAfterRestore(env, updated);
    }
    return json({ ok: true, post: updated }, 200);
  }

  // Permanent delete is explicit and archived-only: removes the row and its R2 thumbnail.
  const deletePostMatch = pathname.match(/^\/admin\/api\/social\/posts\/([^/]+)$/);
  if (deletePostMatch) {
    if (request.method !== "DELETE") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const id = decodeId(deletePostMatch[1]);
    if (id === null) return json({ ok: false, error: "Social post not found." }, 404);
    const existing = await env.DB.prepare(`SELECT ${SOCIAL_COLUMNS} FROM social_posts WHERE id = ?`).bind(id).first();
    if (!existing) return json({ ok: false, error: "Social post not found." }, 404);
    if (!existing.is_archived) return json({ ok: false, error: "Only archived posts can be permanently deleted." }, 400);
    await env.DB.prepare("DELETE FROM social_posts WHERE id = ?").bind(id).run();
    if (existing.thumbnail_key && env.MEDIA?.delete) {
      try { await env.MEDIA.delete(existing.thumbnail_key); } catch { /* R2 cleanup is best-effort */ }
    }
    return json({ ok: true }, 200);
  }

  if (pathname === "/admin/api/social/tiktok") {
    if (request.method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources ORDER BY created_at ASC`,
      ).all();
      return json({ ok: true, sources: results || [] }, 200);
    }
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const body = await parseJsonObject(request);
    if (!body) return json({ ok: false, error: "Expected JSON." }, 400);
    if (Object.keys(body).some((k) => !["url", "published_at"].includes(k))) return json({ ok: false, error: "Unknown field." }, 400);
    const parsed = parseTikTokUrl(body.url);
    if (!parsed) return json({ ok: false, error: "A valid TikTok post URL is required." }, 400);
    let publishedAt = null;
    if ("published_at" in body && body.published_at !== null && body.published_at !== "") {
      publishedAt = normalizePublishedAt(body.published_at);
      if (!publishedAt) return json({ ok: false, error: "published_at must be a valid date." }, 400);
    }
    const duplicate = await env.DB.prepare(`SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources WHERE url = ?`)
      .bind(parsed.url).first();
    if (duplicate) return json({ ok: false, error: "This TikTok URL is already curated.", source: duplicate }, 409);
    const now = new Date().toISOString();
    const source = {
      id: crypto.randomUUID(), url: parsed.url,
      published_at: publishedAt || extractTikTokPublishedAt(parsed.externalId) || now,
      last_synced_at: null, last_error: null, created_at: now,
    };
    await env.DB.prepare(
      "INSERT INTO tiktok_sources (id, url, published_at, last_synced_at, last_error, created_at) VALUES (?, ?, ?, NULL, NULL, ?)",
    ).bind(source.id, source.url, source.published_at, source.created_at).run();
    const result = await syncTikTokSource(env, source);
    if (result.error) return json({ ok: false, error: result.error, source: result.source }, 502);
    return json({ ok: true, source: result.source, post: result.post }, 201);
  }

  if (pathname === "/admin/api/social/tiktok/sync") {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const results = await syncAllTikTokSources(env);
    const failed = results.filter((r) => r.error).length;
    return json({ ok: failed === 0, results, synced: results.length - failed, failed }, 200);
  }

  const tiktokSyncMatch = pathname.match(/^\/admin\/api\/social\/tiktok\/([^/]+)\/sync$/);
  if (tiktokSyncMatch) {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const id = decodeId(tiktokSyncMatch[1]);
    if (id === null) return json({ ok: false, error: "TikTok source not found." }, 404);
    const source = await env.DB.prepare(`SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources WHERE id = ?`).bind(id).first();
    if (!source) return json({ ok: false, error: "TikTok source not found." }, 404);
    const result = await syncTikTokSource(env, source);
    if (result.error) return json({ ok: false, error: result.error, source: result.source }, 502);
    return json({ ok: true, source: result.source, post: result.post }, 200);
  }

  const tiktokMatch = pathname.match(/^\/admin\/api\/social\/tiktok\/([^/]+)$/);
  if (tiktokMatch) {
    const id = decodeId(tiktokMatch[1]);
    if (id === null) return json({ ok: false, error: "TikTok source not found." }, 404);

    if (request.method === "DELETE") {
      const rejected = mutationRejected(request, env, requestUrl);
      if (rejected) return rejected;
      const source = await env.DB.prepare(`SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources WHERE id = ?`).bind(id).first();
      if (!source) return json({ ok: false, error: "TikTok source not found." }, 404);
      const post = await tiktokPostForSource(env, source);
      await env.DB.prepare("DELETE FROM tiktok_sources WHERE id = ?").bind(id).run();
      if (post) {
        await env.DB.prepare("DELETE FROM social_posts WHERE id = ?").bind(post.id).run();
        if (post.thumbnail_key && env.MEDIA?.delete) {
          try { await env.MEDIA.delete(post.thumbnail_key); } catch { /* R2 cleanup is best-effort */ }
        }
      }
      return json({ ok: true }, 200);
    }

    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;
    const body = await parseJsonObject(request);
    if (!body) return json({ ok: false, error: "Expected JSON." }, 400);
    if (Object.keys(body).some((k) => k !== "published_at")) return json({ ok: false, error: "Unknown field." }, 400);
    if (!("published_at" in body)) return json({ ok: false, error: "published_at is required." }, 400);
    const publishedAt = normalizePublishedAt(body.published_at);
    if (!publishedAt) return json({ ok: false, error: "published_at must be a valid date." }, 400);
    const source = await env.DB.prepare(`SELECT ${TIKTOK_SOURCE_COLUMNS} FROM tiktok_sources WHERE id = ?`).bind(id).first();
    if (!source) return json({ ok: false, error: "TikTok source not found." }, 404);
    await env.DB.prepare("UPDATE tiktok_sources SET published_at = ? WHERE id = ?").bind(publishedAt, id).run();
    const post = await tiktokPostForSource(env, source);
    let updatedPost = null;
    if (post) {
      await env.DB.prepare("UPDATE social_posts SET published_at = ? WHERE id = ?").bind(publishedAt, post.id).run();
      updatedPost = { ...post, published_at: publishedAt };
    }
    return json({ ok: true, source: { ...source, published_at: publishedAt }, post: updatedPost }, 200);
  }

  if (pathname === "/admin/api/briefs") {
    if (request.method !== "GET") return methodNotAllowed();
    const params = requestUrl.searchParams;
    const filter = params.get("filter");
    if (filter !== null && !["all", "unread", "read"].includes(filter)) {
      return json({ ok: false, error: "Unknown filter." }, 400);
    }
    const where = FILTER_WHERE[filter] || "";
    const limit = DEFAULT_PAGE_SIZE;
    const { total } = await env.DB.prepare(`SELECT COUNT(*) AS total FROM briefs${where}`).first();
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const page = boundedInteger(params.get("page"), 1, totalPages);

    const { results } = await env.DB.prepare(
      `SELECT ${BRIEF_COLUMNS} FROM briefs${where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?`,
    )
      .bind(limit, (page - 1) * limit)
      .all();
    const briefs = (results || []).map((brief) => ({ ...brief, lanes: laneLabels(brief.lanes) }));
    return json({ briefs, page, limit, total, totalPages }, 200);
  }

  const readMatch = pathname.match(/^\/admin\/api\/briefs\/([^/]+)\/read$/);
  if (readMatch) {
    if (request.method !== "POST") return methodNotAllowed();
    const rejected = mutationRejected(request, env, requestUrl);
    if (rejected) return rejected;

    const id = decodeId(readMatch[1]);
    if (id === null) return json({ ok: false, error: "Brief not found." }, 404);

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "Expected JSON." }, 400);
    }
    if (typeof body?.is_read !== "boolean") {
      return json({ ok: false, error: "is_read must be a boolean." }, 400);
    }

    const result = await env.DB.prepare("UPDATE briefs SET is_read = ? WHERE id = ?")
      .bind(body.is_read ? 1 : 0, id)
      .run();
    if (!result.meta?.changes) return json({ ok: false, error: "Brief not found." }, 404);
    return json({ ok: true }, 200);
  }

  const match = pathname.match(/^\/admin\/api\/briefs\/([^/]+)$/);
  if (match) {
    const id = decodeId(match[1]);
    if (id === null) return json({ ok: false, error: "Brief not found." }, 404);

    if (request.method === "DELETE") {
      const rejected = mutationRejected(request, env, requestUrl);
      if (rejected) return rejected;
      const result = await env.DB.prepare("DELETE FROM briefs WHERE id = ?").bind(id).run();
      if (!result.meta?.changes) return json({ ok: false, error: "Brief not found." }, 404);
      return json({ ok: true }, 200);
    }

    if (request.method !== "GET") return methodNotAllowed();
    const brief = await env.DB.prepare(
      `SELECT ${BRIEF_COLUMNS} FROM briefs WHERE id = ?`,
    )
      .bind(id)
      .first();
    if (!brief) return json({ ok: false, error: "Brief not found." }, 404);
    return json({ brief: { ...brief, lanes: laneLabels(brief.lanes) } }, 200);
  }

  return json({ ok: false, error: "Not found." }, 404);
}

function dashboardOrigin(requestUrl, env) {
  return (env?.DASHBOARD_ORIGIN || requestUrl.origin).replace(/\/+$/, "");
}

function decodeId(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

// Query-string integers are untrusted: anything not a positive integer falls
// back, and the result never exceeds `max` so a page can't be out of range.
function boundedInteger(value, fallback, max) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) return fallback;
  return Math.min(number, max);
}

// State-changing admin routes need a same-origin request and a JSON content
// type, which blocks cross-site form posts alongside SameSite=Strict.
function mutationRejected(request, env, requestUrl) {
  if (!sameOrigin(request, env, requestUrl)) return json({ ok: false, error: "Origin not allowed." }, 403);
  if (!isJson(request)) return json({ ok: false, error: "Expected JSON." }, 415);
  return null;
}

async function login(request, env, requestUrl) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!sameOrigin(request, env, requestUrl)) return json({ ok: false, error: "Origin not allowed." }, 403);
  if (!isJson(request)) return json({ ok: false, error: "Expected JSON." }, 415);

  const ip = clientIp(request);
  if (loginAttemptsExceeded(loginHits, ip)) {
    return json({ ok: false, error: "Too many attempts. Try again later." }, 429);
  }

  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
    return json({ ok: false, error: "Admin login is not configured." }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Expected JSON." }, 400);
  }

  const password = typeof body?.password === "string" ? body.password : "";
  if (!(await safeEqual(password, env.ADMIN_PASSWORD))) {
    recordFailedLogin(loginHits, ip);
    return json({ ok: false, error: "Incorrect password." }, 401);
  }

  loginHits.delete(ip);
  const session = await createSession(env);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(session, requestUrl.protocol === "https:") });
}

async function logout(request, env, requestUrl) {
  if (request.method !== "POST") return methodNotAllowed();
  if (!sameOrigin(request, env, requestUrl)) return json({ ok: false, error: "Origin not allowed." }, 403);
  if (!isJson(request)) return json({ ok: false, error: "Expected JSON." }, 415);
  return json({ ok: true }, 200, { "Set-Cookie": clearCookie(requestUrl.protocol === "https:") });
}

function sameOrigin(request, env, requestUrl) {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  const expected = dashboardOrigin(requestUrl, env);
  return origin === expected || devOrigins(env).has(origin);
}

// Local development origins only. DEV_ORIGINS lives only in .dev.vars, never in production.
function devOrigins(env) {
  return new Set(
    (env?.DEV_ORIGINS || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

function isJson(request) {
  return (request.headers.get("Content-Type") || "").toLowerCase().startsWith("application/json");
}

function methodNotAllowed() {
  return json({ ok: false, error: "Method not allowed." }, 405);
}

const encoder = new TextEncoder();

async function safeEqual(a, b) {
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const leftBytes = new Uint8Array(left);
  const rightBytes = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < leftBytes.length; i += 1) difference |= leftBytes[i] ^ rightBytes[i];
  return difference === 0;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function createSession(env) {
  const expires = Date.now() + SESSION_TTL_MS;
  const payload = `v1.${expires}`;
  const key = await hmacKey(env.SESSION_SECRET);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
  return { token: `${payload}.${base64Url(signature)}`, expires };
}

async function validSession(request, env) {
  if (!env.SESSION_SECRET) return false;

  const token = cookies(request).get(SESSION_COOKIE);
  if (!token) return false;

  const [version, expires, signature] = token.split(".");
  if (version !== "v1" || !signature) return false;

  const expiresAt = Number(expires);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return false;

  try {
    const key = await hmacKey(env.SESSION_SECRET);
    return await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(signature),
      encoder.encode(`v1.${expires}`),
    );
  } catch {
    return false;
  }
}

function sessionCookie({ token, expires }, secure = true) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE}=${token}; ${cookieAttrs(secure)}; Max-Age=${maxAge}; Expires=${new Date(expires).toUTCString()}`;
}

function clearCookie(secure = true) {
  return `${SESSION_COOKIE}=; ${cookieAttrs(secure)}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

function cookies(request) {
  const map = new Map();
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const index = part.indexOf("=");
    if (index > 0) map.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return map;
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function validate(values) {
  for (const field of ["name", "phone", "brand", "lanes", "message"]) {
    if (!values[field]) return `${LABELS[field]} is required.`;
  }
  if (values.email && !EMAIL.test(values.email)) return "Email is invalid.";
  for (const [field, max] of Object.entries(LIMITS)) {
    if (values[field].length > max) return `${LABELS[field]} must be ${max} characters or fewer.`;
  }
  return null;
}

// FormData yields File objects for uploads; only string fields are accepted.
function text(form, name) {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function clientIp(request) {
  const forwarded = (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim();
  return request.headers.get("CF-Connecting-IP") || forwarded || "unknown";
}

function sweepExpired(store, now) {
  if (store.size > 1000) {
    for (const [key, entry] of store) if (now >= entry.resetAt) store.delete(key);
  }
}

function isRateLimited(store, ip, max, windowMs) {
  const now = Date.now();
  sweepExpired(store, now);
  const entry = store.get(ip);
  if (!entry || now >= entry.resetAt) {
    store.set(ip, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > max;
}

function loginAttemptsExceeded(store, ip) {
  const entry = store.get(ip);
  return Boolean(entry && Date.now() < entry.resetAt && entry.count >= LOGIN_MAX);
}

function recordFailedLogin(store, ip) {
  const now = Date.now();
  sweepExpired(store, now);
  const entry = store.get(ip);
  if (!entry || now >= entry.resetAt) store.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  else entry.count += 1;
}

function corsHeaders(origin, env) {
  const headers = { Vary: "Origin" };
  if (ALLOWED_ORIGINS.has(origin) || devOrigins(env).has(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function html(body, status, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...headers,
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

function json(body, status, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
