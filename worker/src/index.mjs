// PitStop Brief Inbox backend: public brief submission endpoint and admin API.
// The admin shell itself is a static asset in ../public/admin.html.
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

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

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
};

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
  const emailLabel = isEn ? "Email pitstop.agency.eg@gmail.com" : "ابعتلنا على الإيميل";

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: #0A0F15;
    color: #F1EEEB;
    font-family: Cairo, Tahoma, Arial, sans-serif;
    font-size: 16px;
    line-height: 1.75;
    min-height: 100svh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px 20px;
  }
  main {
    width: 100%;
    max-width: 560px;
    border-top: 3px solid ${ok ? "#D81316" : "#FDBC07"};
    background: #111822;
    padding: 32px 24px;
  }
  .badge {
    display: inline-block;
    font-size: 0.85rem;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: ${ok ? "#D81316" : "#FDBC07"};
    margin-bottom: 10px;
  }
  h1 {
    font-size: clamp(1.6rem, 4vw, 2.2rem);
    font-weight: 700;
    line-height: 1.25;
    margin-bottom: 12px;
  }
  p {
    color: #D7D2CE;
    margin-bottom: 24px;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 16px;
  }
  .btn {
    display: inline-block;
    background: #D81316;
    color: #FFFFFF;
    text-decoration: none;
    font-weight: 700;
    padding: 10px 22px;
    border-radius: 4px;
  }
  .btn:hover { background: #A11F1D; }
  .mail {
    color: #FDBC07;
    font-weight: 600;
    text-underline-offset: 4px;
  }
</style>
</head>
<body>
  <main>
    <p class="badge">${escapeHtml(badge)}</p>
    <h1>${escapeHtml(heading)}</h1>
    <p>${escapeHtml(bodyText)}</p>
    <div class="actions">
      <a class="btn" href="${returnUrl}">${escapeHtml(backLabel)}</a>
      ${ok ? "" : `<a class="mail" href="mailto:pitstop.agency.eg@gmail.com">${escapeHtml(emailLabel)}</a>`}
    </div>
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
