import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import worker from "../worker/src/index.mjs";
import { SOCIAL_POST_UPSERT_SQL, SOCIAL_SYNC_STATE_UPSERT_SQL } from "../worker/src/socialSql.mjs";

const ORIGIN = "https://pitstop-inbox.workers.dev";
const ENDPOINT = `${ORIGIN}/api/briefs`;
const DASHBOARD = `${ORIGIN}/admin`;
const PASSWORD = "correct horse battery";
const SESSION_SECRET = "test-session-secret";
const TELEGRAM_TOKEN = "123456:test-bot-token";
const TELEGRAM_CHAT_ID = "-1001234567890";

const telegram = { requests: [] };
globalThis.fetch = async (url, init = {}) => {
  telegram.requests.push({ url: String(url), init });
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

function telegramMessages() {
  return telegram.requests.map(({ url, init }) => ({
    url,
    body: JSON.parse(init.body),
  }));
}

function fakeDb(rows = []) {
  const inserts = [];
  const queries = [];
  const matching = (sql) => {
    const filter = sql.match(/WHERE is_read = (\d)/);
    return filter ? rows.filter((row) => row.is_read === Number(filter[1])) : rows.slice();
  };
  return {
    inserts,
    queries,
    prepare(sql) {
      queries.push(sql);
      const statement = {
        args: [],
        bind(...args) {
          statement.args = args;
          return statement;
        },
        async run() {
          if (/^INSERT/i.test(sql)) {
            inserts.push({ sql, args: statement.args });
            return { success: true };
          }
          if (/^UPDATE/i.test(sql)) {
            const [isRead, id] = statement.args;
            const row = rows.find((candidate) => candidate.id === id);
            if (row) row.is_read = isRead;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/^DELETE/i.test(sql)) {
            const index = rows.findIndex((candidate) => candidate.id === statement.args[0]);
            if (index >= 0) rows.splice(index, 1);
            return { success: true, meta: { changes: index >= 0 ? 1 : 0 } };
          }
          return { success: true };
        },
        async all() {
          let results = matching(sql);
          if (/ORDER BY created_at DESC/i.test(sql)) {
            results.sort((a, b) => b.created_at.localeCompare(a.created_at));
          }
          if (/LIMIT \?/i.test(sql)) {
            const [limit, offset] = statement.args;
            results = results.slice(offset, offset + limit);
          }
          return { results };
        },
        async first() {
          if (/COUNT\(\*\)/i.test(sql)) return { total: matching(sql).length };
          return rows.find((row) => row.id === statement.args[0]) ?? null;
        },
      };
      return statement;
    },
  };
}

function env(db = fakeDb(), overrides = {}) {
  return {
    DB: db,
    ADMIN_PASSWORD: PASSWORD,
    SESSION_SECRET,
    DASHBOARD_ORIGIN: ORIGIN,
    ...overrides,
  };
}

let ipCounter = 0;
const nextIp = () => `198.51.100.${++ipCounter}`;

function submission(overrides = {}, { ip = nextIp(), accept = "application/json", origin } = {}) {
  const form = new FormData();
  const values = {
    name: "Nour El-Din",
    phone: "+201001234567",
    brand: "Cairo Roastery",
    budget: "10,000 - 15,000 EGP",
    email: "nour@example.com",
    message: "Looking for a brand refresh and landing page.",
    page: "/ar",
    ...overrides,
  };

  const lanes = overrides.lane !== undefined ? overrides.lane : ["web", "design"];
  delete values.lane;

  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined && value !== null) form.set(key, value);
  }
  if (Array.isArray(lanes)) {
    for (const lane of lanes) form.append("lane", lane);
  } else if (lanes !== undefined && lanes !== null) {
    form.set("lane", lanes);
  }

  const headers = { "CF-Connecting-IP": ip };
  if (accept) headers.Accept = accept;
  if (origin) headers.Origin = origin;

  return new Request(ENDPOINT, { method: "POST", body: form, headers });
}

test.beforeEach(() => {
  telegram.requests.length = 0;
});

test("valid brief with optional fields omitted is stored unread in briefs", async () => {
  const db = fakeDb();
  const res = await worker.fetch(
    submission({ email: "", budget: "", page: "/en" }),
    { DB: db },
  );

  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.equal(db.inserts.length, 1);

  const { sql, args } = db.inserts[0];
  assert.match(sql, /INSERT INTO briefs/);
  const [id, name, phone, brand, budget, email, lanes, message, page, createdAt] = args;
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.equal(name, "Nour El-Din");
  assert.equal(phone, "+201001234567");
  assert.equal(brand, "Cairo Roastery");
  assert.equal(budget, "");
  assert.equal(email, "");
  assert.equal(lanes, "web, design");
  assert.equal(message, "Looking for a brand refresh and landing page.");
  assert.equal(page, "/en");
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
});

test("duplicate lane ids are deduplicated", async () => {
  const db = fakeDb();
  const res = await worker.fetch(
    submission({ lane: ["design", "ads", "design"] }),
    { DB: db },
  );

  assert.equal(res.status, 200);
  assert.equal(db.inserts[0].args[6], "design, ads");
});

test("unknown lane ids are dropped", async () => {
  const db = fakeDb();
  const res = await worker.fetch(
    submission({ lane: ["web", "bogus", "ads"] }),
    { DB: db },
  );

  assert.equal(res.status, 200);
  assert.equal(db.inserts[0].args[6], "web, ads");
});

test("missing required fields or invalid optional email are rejected without storing", async () => {
  for (const overrides of [
    { name: "   " },
    { phone: "" },
    { brand: " " },
    { lane: [] },
    { message: "" },
    { email: "not-an-email" },
  ]) {
    const db = fakeDb();
    const res = await worker.fetch(submission(overrides), { DB: db });
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(overrides)}`);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.ok(body.error);
    assert.equal(db.inserts.length, 0);
  }
});

test("field length caps are enforced without storing", async () => {
  const cases = {
    name: "x".repeat(101),
    phone: "1".repeat(41),
    brand: "x".repeat(121),
    budget: "x".repeat(101),
    email: `${"a".repeat(190)}@example.com`,
    message: "x".repeat(5001),
  };

  for (const [field, value] of Object.entries(cases)) {
    const db = fakeDb();
    const res = await worker.fetch(submission({ [field]: value }), { DB: db });
    assert.equal(res.status, 400, `${field} over its cap should be rejected`);
    assert.equal((await res.json()).ok, false);
    assert.equal(db.inserts.length, 0);
  }
});

test("botcheck and website honeypots silently accept without storing or notifying", async () => {
  for (const hp of [{ botcheck: "on" }, { website: "https://spam.example" }]) {
    const db = fakeDb();
    const res = await worker.fetch(submission(hp), env(db, { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(db.inserts.length, 0);
    assert.equal(telegram.requests.length, 0);
  }
});

test("no-JS form POST without Accept: application/json returns PitStop HTML status pages", async () => {
  const db = fakeDb();
  const okRes = await worker.fetch(
    submission({ page: "/ar" }, { accept: "text/html" }),
    { DB: db },
  );
  assert.equal(okRes.status, 200);
  assert.match(okRes.headers.get("Content-Type"), /text\/html/);
  const okHtml = await okRes.text();
  assert.match(okHtml, /lang="ar" dir="rtl"/);
  assert.match(okHtml, /https:\/\/pitstop-eg\.github\.io\/#contact/);

  const errRes = await worker.fetch(
    submission({ phone: "", page: "/en" }, { accept: "text/html" }),
    { DB: db },
  );
  assert.equal(errRes.status, 400);
  const errHtml = await errRes.text();
  assert.match(errHtml, /lang="en" dir="ltr"/);
  assert.match(errHtml, /Phone is required\./);
  assert.match(errHtml, /https:\/\/pitstop-eg\.github\.io\/en\/#contact/);
});

test("urlencoded submissions are accepted", async () => {
  const db = fakeDb();
  const body = new URLSearchParams();
  body.set("name", "Nour");
  body.set("phone", "01001234567");
  body.set("brand", "Roastery");
  body.append("lane", "design");
  body.append("lane", "video");
  body.set("message", "Need reels and identity.");

  const res = await worker.fetch(
    new Request(ENDPOINT, {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "CF-Connecting-IP": nextIp(),
      },
    }),
    { DB: db },
  );

  assert.equal(res.status, 200);
  assert.equal(db.inserts.length, 1);
  assert.equal(db.inserts[0].args[6], "design, video");
});

test("rate limiting blocks the 6th submission from the same IP within a minute", async () => {
  const db = fakeDb();
  const ip = nextIp();
  for (let i = 0; i < 5; i += 1) {
    const res = await worker.fetch(submission({}, { ip }), { DB: db });
    assert.equal(res.status, 200);
  }
  const blocked = await worker.fetch(submission({}, { ip }), { DB: db });
  assert.equal(blocked.status, 429);
  assert.equal(db.inserts.length, 5);
});

test("CORS allows pitstop-eg.github.io and omits untrusted origins", async () => {
  const db = fakeDb();
  const allowed = await worker.fetch(
    submission({}, { origin: "https://pitstop-eg.github.io" }),
    { DB: db },
  );
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), "https://pitstop-eg.github.io");

  const denied = await worker.fetch(
    submission({}, { origin: "https://evil.example" }),
    { DB: db },
  );
  assert.equal(denied.headers.get("Access-Control-Allow-Origin"), null);
});

test("accepted brief sends Telegram message with Brand, Phone, Lanes, and dashboard link", async () => {
  const db = fakeDb();
  const res = await worker.fetch(
    submission({ brand: "Koshary & Co <Egypt>", message: "Need a site & reels." }),
    env(db, { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID: TELEGRAM_CHAT_ID }),
  );

  assert.equal(res.status, 200);
  assert.equal(telegram.requests.length, 1);
  const [sent] = telegramMessages();
  assert.equal(sent.url, `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`);
  assert.equal(sent.body.chat_id, TELEGRAM_CHAT_ID);

  const id = db.inserts[0].args[0];
  assert.ok(sent.body.text.includes("Koshary &amp; Co &lt;Egypt&gt;"));
  assert.ok(sent.body.text.includes("+201001234567"));
  assert.ok(sent.body.text.includes("Web &amp; Systems, Design"));
  assert.ok(sent.body.text.includes(`${DASHBOARD}?brief=${id}`));
});

test("Telegram failure never fails the visitor's brief submission", async () => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  globalThis.fetch = async () => new Response("bad gateway", { status: 502 });
  console.error = () => {};

  try {
    const db = fakeDb();
    const res = await worker.fetch(
      submission(),
      env(db, { TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID: TELEGRAM_CHAT_ID }),
    );
    assert.equal(res.status, 200);
    assert.equal(db.inserts.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  }
});

// Admin API tests.

function makeCookie(secret = SESSION_SECRET) {
  const payload = `v1.${Date.now() + 60_000}`;
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  return `pitstop_admin_session=${payload}.${sig}`;
}

test("unauthenticated admin API requests are rejected", async () => {
  const res = await worker.fetch(new Request(`${ORIGIN}/admin/api/briefs`), env());
  assert.equal(res.status, 401);
});

test("login sets HttpOnly cookie and lists/filters/updates/deletes briefs", async () => {
  const rows = [
    {
      id: "b1",
      name: "Ali",
      phone: "01011112222",
      brand: "Brand One",
      budget: "",
      email: "",
      lanes: "ads",
      message: "Meta ads brief",
      page: "/ar",
      created_at: "2026-12-01T10:00:00.000Z",
      is_read: 0,
    },
    {
      id: "b2",
      name: "Sara",
      phone: "01033334444",
      brand: "Brand Two",
      budget: "20k",
      email: "sara@example.com",
      lanes: "web",
      message: "Website brief",
      page: "/en",
      created_at: "2026-12-02T10:00:00.000Z",
      is_read: 1,
    },
  ];
  const db = fakeDb(rows);

  const loginRes = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/login`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "CF-Connecting-IP": nextIp() },
      body: JSON.stringify({ password: PASSWORD }),
    }),
    env(db),
  );
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.get("Set-Cookie");
  assert.match(cookie, /pitstop_admin_session=v1\./);
  assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);

  const authCookie = cookie.split(";")[0];

  const listRes = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/briefs?filter=unread`, {
      headers: { Cookie: authCookie },
    }),
    env(db),
  );
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.total, 1);
  assert.equal(listData.briefs[0].id, "b1");
  assert.equal(listData.briefs[0].lanes, "Ads");

  const markReadRes = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/briefs/b1/read`, {
      method: "POST",
      headers: { Cookie: authCookie, Origin: ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ is_read: true }),
    }),
    env(db),
  );
  assert.equal(markReadRes.status, 200);
  assert.equal(rows[0].is_read, 1);

  const crossOriginDelete = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/briefs/b1`, {
      method: "DELETE",
      headers: { Cookie: authCookie, Origin: "https://evil.example", "Content-Type": "application/json" },
    }),
    env(db),
  );
  assert.equal(crossOriginDelete.status, 403);

  const deleteRes = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/briefs/b1`, {
      method: "DELETE",
      headers: { Cookie: authCookie, Origin: ORIGIN, "Content-Type": "application/json" },
    }),
    env(db),
  );
  assert.equal(deleteRes.status, 200);
  assert.equal(rows.length, 1);
});

test("admin.html uses ?brief= deep links matching Telegram notifications", () => {
  const adminHtml = readFileSync(new URL("../worker/public/admin.html", import.meta.url), "utf8");
  assert.match(adminHtml, /URLSearchParams\(location\.search\)\.get\("brief"\)/);
  assert.match(adminHtml, /\/admin\/api\/briefs/);
});

test("worker static pages and assets carry PitStop brand marks and tokens", () => {
  for (const asset of [
    "../worker/public/assets/logo-white.png",
    "../worker/public/assets/favicon.svg",
    "../worker/public/assets/favicon.png",
    "../worker/public/assets/apple-touch-icon.png",
  ]) {
    assert.ok(existsSync(new URL(asset, import.meta.url)), `missing ${asset}`);
  }

  for (const file of ["../worker/public/admin.html", "../worker/public/404.html"]) {
    const html = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(html, /src="\/assets\/logo-white\.png"/);
    assert.match(html, /--red:\s*#D81316;/);
    assert.match(html, /--asphalt:\s*#0A0F15;/);
    assert.match(html, /--paper:\s*#F1EEEB;/);
  }

  const errorHtml = readFileSync(new URL("../worker/public/404.html", import.meta.url), "utf8");
  assert.match(errorHtml, /class="error-sign"/);
  assert.match(errorHtml, /class="flag"/);
  assert.match(errorHtml, /This page isn't on the track/);

  const wranglerToml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  assert.match(wranglerToml, /run_worker_first\s*=\s*\["\/api\/\*",\s*"\/admin\/api\/\*"\]/);
});

// Social posts (Ticket 02): public feed, R2 media, admin curation.

function fakeSocialDb(posts = [], syncRows = [], sources = []) {
  return {
    sources,
    posts,
    syncRows,
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) { statement.args = args; return statement; },
        async run() {
          if (/INSERT INTO tiktok_sources/i.test(sql)) {
            const [id, url, publishedAt, createdAt] = statement.args;
            sources.push({ id, url, published_at: publishedAt, last_synced_at: null, last_error: null, created_at: createdAt });
            return { success: true, meta: { changes: 1 } };
          }
          if (/UPDATE tiktok_sources SET published_at = \?, last_synced_at/i.test(sql)) {
            const [publishedAt, syncedAt, id] = statement.args;
            const row = sources.find((s) => s.id === id);
            if (row) { row.published_at = publishedAt; row.last_synced_at = syncedAt; row.last_error = null; }
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE tiktok_sources SET published_at/i.test(sql)) {
            const [publishedAt, id] = statement.args;
            const row = sources.find((s) => s.id === id);
            if (row) row.published_at = publishedAt;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE tiktok_sources SET last_error/i.test(sql)) {
            const [error, id] = statement.args;
            const row = sources.find((s) => s.id === id);
            if (row) row.last_error = error;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/DELETE FROM tiktok_sources/i.test(sql)) {
            const index = sources.findIndex((s) => s.id === statement.args[0]);
            if (index >= 0) sources.splice(index, 1);
            return { success: true, meta: { changes: index >= 0 ? 1 : 0 } };
          }
          if (/INSERT INTO social_posts/i.test(sql)) {
            const [id, platform, externalId, permalink, mediaType, caption, publishedAt, thumbnailKey, hasMedia, source, rawUpdatedAt, createdAt] = statement.args;
            const row = posts.find((p) => p.platform === platform && p.external_id === externalId);
            if (row) {
              Object.assign(row, { permalink, media_type: mediaType, caption, published_at: publishedAt, thumbnail_key: thumbnailKey, has_media: hasMedia, source, raw_updated_at: rawUpdatedAt });
            } else {
              posts.push({ id, platform, external_id: externalId, permalink, media_type: mediaType, caption, published_at: publishedAt, thumbnail_key: thumbnailKey, has_media: hasMedia, is_hidden: 0, is_pinned: 0, is_archived: 0, sort_order: null, source, raw_updated_at: rawUpdatedAt, created_at: createdAt });
            }
            return { success: true, meta: { changes: 1 } };
          }
          if (/INSERT INTO social_sync_state/i.test(sql)) {
            const [platform, attempt, success, error] = statement.args;
            const row = syncRows.find((s) => s.platform === platform);
            if (row) { row.last_attempt_at = attempt; row.last_success_at = success ?? row.last_success_at ?? null; row.last_error = error; }
            else syncRows.push({ platform, last_attempt_at: attempt, last_success_at: success, last_error: error, last_alert_at: null });
            return { success: true, meta: { changes: 1 } };
          }
          if (/DELETE FROM social_posts/i.test(sql)) {
            const index = posts.findIndex((p) => p.id === statement.args[0]);
            if (index >= 0) posts.splice(index, 1);
            return { success: true, meta: { changes: index >= 0 ? 1 : 0 } };
          }
          if (/UPDATE social_sync_state SET last_alert_at/i.test(sql)) {
            const [alertAt, platform] = statement.args;
            const row = syncRows.find((s) => s.platform === platform);
            if (row) row.last_alert_at = alertAt;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE social_posts SET is_archived/i.test(sql)) {
            const [archived, id] = statement.args;
            const row = posts.find((p) => p.id === id);
            if (row) row.is_archived = archived;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE social_posts SET is_hidden.*is_pinned.*is_archived/i.test(sql)) {
            const [isHidden, isPinned, isArchived, sortOrder, id] = statement.args;
            const row = posts.find((p) => p.id === id);
            if (row) { row.is_hidden = isHidden; row.is_pinned = isPinned; row.is_archived = isArchived; row.sort_order = sortOrder; }
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE social_posts SET published_at/i.test(sql)) {
            const [publishedAt, id] = statement.args;
            const row = posts.find((p) => p.id === id);
            if (row) row.published_at = publishedAt;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE social_posts SET sort_order/i.test(sql)) {
            const [sortOrder, id] = statement.args;
            const row = posts.find((p) => p.id === id);
            if (row) row.sort_order = sortOrder;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (/UPDATE social_posts/i.test(sql)) {
            const [isHidden, isPinned, sortOrder, id] = statement.args;
            const row = posts.find((p) => p.id === id);
            if (row) { row.is_hidden = isHidden; row.is_pinned = isPinned; row.sort_order = sortOrder; }
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          return { success: true, meta: { changes: 0 } };
        },
        async all() {
          if (/FROM social_sync_state/i.test(sql)) return { results: syncRows.slice() };
          if (/FROM tiktok_sources/i.test(sql)) return { results: sources.slice() };
          if (/FROM social_posts/i.test(sql)) {
            let results = posts.slice();
            if (/WHERE is_hidden = 0/i.test(sql)) results = results.filter((p) => !p.is_hidden);
            else if (/WHERE platform = \? AND external_id/i.test(sql)) results = results.filter((p) => p.platform === statement.args[0] && p.external_id === statement.args[1]);
            else if (/WHERE platform = \?/i.test(sql)) results = results.filter((p) => p.platform === statement.args[0]);
            return { results };
          }
          return { results: [] };
        },
        async first() {
          if (/FROM tiktok_sources/i.test(sql)) {
            if (/WHERE url = \?/i.test(sql)) return sources.find((s) => s.url === statement.args[0]) ?? null;
            return sources.find((s) => s.id === statement.args[0]) ?? null;
          }
          if (/FROM social_posts/i.test(sql)) {
            if (/WHERE platform = \? AND external_id/i.test(sql)) return posts.find((p) => p.platform === statement.args[0] && p.external_id === statement.args[1]) ?? null;
            if (/WHERE permalink = \?/i.test(sql)) return posts.find((p) => p.permalink === statement.args[0]) ?? null;
            return posts.find((p) => p.id === statement.args[0]) ?? null;
          }
          if (/FROM social_sync_state/i.test(sql)) {
            if (/WHERE platform/i.test(sql)) return syncRows.find((s) => s.platform === statement.args[0]) ?? null;
            return syncRows[0] ?? null;
          }
          return null;
        },
      };
      return statement;
    },
  };
}

function fakeR2(objects = {}) {
  const map = new Map(Object.entries(objects));
  return { map, async get(key) { return map.get(key) ?? null; }, async put(key, value, opts) { map.set(key, { body: value, httpMetadata: opts?.httpMetadata }); }, async delete(key) { map.delete(key); } };
}

function socialEnv(db, media, overrides = {}) {
  return env(db, { MEDIA: media, ...overrides });
}

function post(overrides = {}) {
  return {
    id: "fb-1", platform: "facebook", external_id: "111", permalink: "https://facebook.example/p1",
    media_type: "image", caption: "Launch day", published_at: "2026-12-01T10:00:00.000Z",
    thumbnail_key: "fb-1.jpg", has_media: 1, is_hidden: 0, is_pinned: 0, is_archived: 0, sort_order: null,
    source: "meta", raw_updated_at: null, created_at: "2026-12-01T10:00:00.000Z", ...overrides,
  };
}

test("social migration creates social_posts, tiktok_sources, social_sync_state and R2 binding is configured", () => {
  const sql = readFileSync(new URL("../worker/migrations/0002_create_social.sql", import.meta.url), "utf8");
  for (const table of ["social_posts", "tiktok_sources", "social_sync_state"]) assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
  for (const col of ["external_id", "thumbnail_key", "has_media", "is_hidden", "is_pinned", "sort_order", "published_at"])
    assert.match(sql, new RegExp(col));
  assert.match(sql, /UNIQUE\s*\(\s*platform\s*,\s*external_id\s*\)/);
  const toml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /\[\[r2_buckets\]\]/);
  assert.match(toml, /binding\s*=\s*"MEDIA"/);
  assert.match(toml, /bucket_name\s*=\s*"pitstop-social-media"/);
});

test("GET /api/social groups max 3 visible per platform ordered pinned > sort_order(set) > newest, hidden excluded", async () => {
  const posts = [
    post({ id: "fb-old", external_id: "1", published_at: "2026-11-01T00:00:00.000Z" }),
    post({ id: "fb-new", external_id: "2", published_at: "2026-12-05T00:00:00.000Z" }),
    post({ id: "fb-pinned", external_id: "3", published_at: "2026-10-01T00:00:00.000Z", is_pinned: 1 }),
    post({ id: "fb-sorted", external_id: "4", published_at: "2026-09-01T00:00:00.000Z", sort_order: 1 }),
    post({ id: "fb-hidden", external_id: "5", published_at: "2026-12-06T00:00:00.000Z", is_hidden: 1, is_pinned: 1 }),
    post({ id: "ig-1", platform: "instagram", external_id: "9", media_type: "VIDEO", has_media: 1, published_at: "2026-12-02T00:00:00.000Z" }),
    post({ id: "tt-1", platform: "tiktok", external_id: "10", has_media: 0, thumbnail_key: null, published_at: "2026-12-03T00:00:00.000Z" }),
  ];
  const db = fakeSocialDb(posts, [{ platform: "facebook", last_success_at: "2026-12-10T00:00:00.000Z" }]);
  const res = await worker.fetch(new Request(`${ORIGIN}/api/social`, { headers: { Origin: "https://pitstop-eg.github.io" } }), socialEnv(db, fakeR2()));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://pitstop-eg.github.io");
  assert.match(res.headers.get("Cache-Control"), /max-age=60/);
  assert.match(res.headers.get("Cache-Control"), /s-maxage=300/);
  const body = await res.json();
  const grouped = body.posts ?? body;
  assert.deepEqual(Object.keys(grouped).sort(), ["facebook", "instagram", "tiktok"]);
  assert.deepEqual(grouped.facebook.map((p) => p.id), ["fb-pinned", "fb-sorted", "fb-new"]);
  assert.equal(grouped.facebook[0].is_pinned, true);
  assert.equal(grouped.facebook[0].thumbnail_url, `${ORIGIN}/api/social/media/fb-pinned`);
  assert.equal(body.platforms.facebook.last_success_at, "2026-12-10T00:00:00.000Z");
  assert.equal(body.platforms.tiktok.last_success_at, null);
  assert.equal(grouped.instagram[0].media_type, "VIDEO");
  assert.equal(grouped.tiktok[0].has_media, false);
  assert.equal(grouped.tiktok[0].thumbnail_url, null);
  assert.equal(body.last_sync_at, "2026-12-10T00:00:00.000Z");
});

test("GET /api/social with no rows returns empty groups; untrusted origin gets no CORS header", async () => {
  const db = fakeSocialDb([]);
  const res = await worker.fetch(new Request(`${ORIGIN}/api/social`, { headers: { Origin: "https://evil.example" } }), socialEnv(db, fakeR2()));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Access-Control-Allow-Origin"), null);
  const body = await res.json();
  assert.deepEqual((body.posts ?? body).facebook, []);
  const opt = await worker.fetch(new Request(`${ORIGIN}/api/social`, { method: "OPTIONS", headers: { Origin: "https://pitstop-eg.github.io" } }), socialEnv(db, fakeR2()));
  assert.equal(opt.status, 204);
  assert.match(opt.headers.get("Access-Control-Allow-Methods"), /GET/);
  const briefOpt = await worker.fetch(new Request(`${ORIGIN}/api/briefs`, { method: "OPTIONS", headers: { Origin: "https://pitstop-eg.github.io" } }), socialEnv(db, fakeR2()));
  assert.equal(briefOpt.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
});

test("GET /api/social/media/:id streams R2 thumbnail with immutable cache; absent object/post is clean 404", async () => {
  const posts = [post({ id: "fb-1", thumbnail_key: "fb-1.jpg" }), post({ id: "tt-1", platform: "tiktok", has_media: 0, thumbnail_key: null })];
  const media = fakeR2({ "fb-1.jpg": { body: "jpeg-bytes", httpMetadata: { contentType: "image/jpeg" }, httpEtag: '"abc"' }, orphan: { body: "orphan-bytes", httpMetadata: { contentType: "image/jpeg" } } });
  const res = await worker.fetch(new Request(`${ORIGIN}/api/social/media/fb-1`), socialEnv(fakeSocialDb(posts), media));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/jpeg");
  assert.match(res.headers.get("Cache-Control"), /immutable/);
  assert.equal(await res.text(), "jpeg-bytes");

  for (const url of [`${ORIGIN}/api/social/media/tt-1`, `${ORIGIN}/api/social/media/missing`, `${ORIGIN}/api/social/media/orphan`, `${ORIGIN}/api/social/media/%2E%2E%2Fsecret`]) {
    const missing = await worker.fetch(new Request(url), socialEnv(fakeSocialDb(posts), media));
    assert.equal(missing.status, 404, url);
  }
});

test("admin social API requires auth, lists including hidden by platform, and toggles hide/pin/sort_order", async () => {
  const posts = [post({ id: "fb-1" }), post({ id: "ig-1", platform: "instagram", is_hidden: 1 })];
  const db = fakeSocialDb(posts);
  const e = socialEnv(db, fakeR2());

  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts`), e)).status, 401);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: "{}" }), e)).status, 401);

  const cookie = makeCookie();
  const list = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts`, { headers: { Cookie: cookie } }), e);
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.equal(listBody.posts.length, 2);
  assert.equal(listBody.posts.find((p) => p.id === "ig-1").is_hidden, 1);

  const upd = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ is_hidden: true, is_pinned: true, sort_order: 2 }),
  }), e);
  assert.equal(upd.status, 200);
  assert.deepEqual([posts[0].is_hidden, posts[0].is_pinned, posts[0].sort_order], [1, 1, 2]);
  assert.deepEqual((await upd.json()).post.is_hidden, 1);

  // clearing sort_order with null, invalid payloads, unknown id, cross-origin, non-JSON
  const clear = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ sort_order: null }),
  }), e);
  assert.equal(clear.status, 200); assert.equal(posts[0].sort_order, null); assert.equal(posts[0].is_pinned, 1);

  for (const [body, status] of [[{}, 400], [{ is_hidden: "yes" }, 400], [{ sort_order: -1 }, 400], [{ sort_order: 1.5 }, 400], [{ bogus: 1 }, 400]]) {
    const r = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, {
      method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), e);
    assert.equal(r.status, status, JSON.stringify(body));
  }
  const notFound = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/nope/curation`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ is_pinned: true }),
  }), e);
  assert.equal(notFound.status, 404);

  const cross = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, {
    method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: JSON.stringify({ is_pinned: false }),
  }), e);
  assert.equal(cross.status, 403);
  const nonJson = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-1/curation`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "text/plain" }, body: "x",
  }), e);
  assert.equal(nonJson.status, 415);
});

test("admin social reorder assigns sequential sort_order, validates ids, and list order is global feed order", async () => {
  const posts = [
    post({ id: "fb-1", published_at: "2026-12-10T00:00:00.000Z" }),
    post({ id: "ig-1", platform: "instagram", external_id: "2", published_at: "2026-11-01T00:00:00.000Z", is_pinned: 0 }),
    post({ id: "tt-1", platform: "tiktok", external_id: "3", published_at: "2026-10-01T00:00:00.000Z", is_pinned: 1, is_hidden: 1 }),
  ];
  const db = fakeSocialDb(posts);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();

  // Global order (same comparator as the public feed): pinned first across platforms, then newest.
  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts`, { headers: { Cookie: cookie } }), e)).json();
  assert.deepEqual(list.posts.map((p) => p.id), ["tt-1", "fb-1", "ig-1"]);

  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/reorder`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ ids: ["ig-1"] }) }), e)).status, 401);

  const res = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/reorder`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ["ig-1", "fb-1", "tt-1"] }),
  }), e);
  assert.equal(res.status, 200);
  assert.deepEqual(posts.map((p) => p.sort_order), [1, 0, 2]);
  assert.equal(posts[2].is_pinned, 1, "reorder preserves editorial flags");
  assert.equal(posts[2].is_hidden, 1);

  for (const body of [{ ids: "ig-1" }, { ids: [] }, { ids: ["ig-1", "ig-1"] }, { ids: [42] }, { ids: ["ig-1"], extra: 1 }, {}]) {
    const r = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/reorder`, {
      method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body),
    }), e);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  const unknown = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/reorder`, {
    method: "POST", headers: { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify({ ids: ["nope"] }),
  }), e);
  assert.equal(unknown.status, 400);
  const cross = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/reorder`, {
    method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: JSON.stringify({ ids: ["ig-1"] }),
  }), e);
  assert.equal(cross.status, 403);
});

test("admin.html exposes Social curation controls wired to /admin/api/social/posts", () => {
  const html = readFileSync(new URL("../worker/public/admin.html", import.meta.url), "utf8");
  assert.match(html, /id="social-view"/);
  assert.match(html, /id="social-section"/);
  // Social Posts lives on its own admin page, linked from the header nav.
  assert.match(html, /id="nav-social"[^>]*>Social Posts/);
  assert.match(html, /id="nav-inbox"/);
  // Mobile menu mirrors the landing page: toggle + menu-open state.
  assert.match(html, /id="menu-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="site-nav"/);
  assert.match(html, /\.site-header\.menu-open \.site-nav/);
  assert.match(html, /menuToggle\.addEventListener\("click"/);
  assert.match(html, /isSocialView\(\)/);
  assert.match(html, /\?view=social/);
  assert.match(html, /\/admin\/api\/social\/posts/);
  assert.match(html, /Hide|Unhide/);
  assert.match(html, /Pin|Unpin/);
  // Drag-and-drop ordering: grip-initiated Pointer Events drag (mouse + touch) + arrow buttons, saving via the bulk reorder endpoint.
  assert.match(html, /\/admin\/api\/social\/posts\/reorder/);
  assert.match(html, /addEventListener\("pointerdown"/);
  assert.match(html, /addEventListener\("pointermove"/);
  assert.match(html, /setPointerCapture/);
  assert.match(html, /touch-action:\s*none/, "grip must not be hijacked as a scroll gesture on touch");
  assert.match(html, /\/api\/social\/media\//, "rows render persisted thumbnails");
  // Phone distill: icon-only row actions (icons carry aria-labels; text spans swap out on small screens).
  assert.match(html, /class="btn-icon"/);
  assert.match(html, /ICON_PIN|ICON_SYNC|ICON_TRASH/);
  assert.doesNotMatch(html, /Save order/, "numeric sort_order input is replaced by drag ordering");
  assert.match(html, /\.tiktok-source-edit input:focus-visible\s*\{[^}]*3px solid var\(--red-deep\)/);
});

// TikTok curation (Ticket 03): oEmbed sync, R2 thumbnails, editable dates.
const TT_VIDEO_ID = "7301444403323456789"; // upper 32 bits = 1700000000 = 2023-11-14T22:13:20.000Z
const TT_VIDEO_URL = `https://www.tiktok.com/@pitstop.agency/video/${TT_VIDEO_ID}`;
const TT_PHOTO_ID = "7559142441947654321";
const TT_PHOTO_URL = `https://www.tiktok.com/@pitstop.agency/photo/${TT_PHOTO_ID}`;
async function withFetch(handler, fn) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push(String(url)); return handler(String(url), init); };
  try { return await fn(calls); } finally { globalThis.fetch = original; }
}

function tiktokFetch({ oembedStatus = 200, oembedBody, thumbStatus = 200, thumbBody = "jpeg-bytes", microStatus = 200, microBody } = {}) {
  return (url) => {
    if (url.startsWith("https://api.microlink.io?")) {
      return microStatus === 200
        ? new Response(JSON.stringify(microBody ?? { status: "success", data: {} }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response("microlink down", { status: microStatus });
    }
    if (url.startsWith("https://www.tiktok.com/oembed")) {
      return oembedStatus === 200
        ? new Response(JSON.stringify(oembedBody), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response("oembed down", { status: oembedStatus });
    }
    if (url.startsWith("https://cdn.example/")) {
      return thumbStatus === 200
        ? new Response(thumbBody, { status: 200, headers: { "Content-Type": "image/jpeg" } })
        : new Response("no thumb", { status: thumbStatus });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
}

function tiktokAdmin(method, path, cookie, body) {
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers: body === undefined ? { Cookie: cookie } : { Cookie: cookie, Origin: ORIGIN, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("adding a TikTok video URL extracts the publish date from the video ID, resolves oEmbed, and persists the R2 thumbnail", async () => {
  const posts = []; const sources = []; const syncRows = [];
  const db = fakeSocialDb(posts, syncRows, sources);
  const media = fakeR2();
  const e = socialEnv(db, media);
  const cookie = makeCookie();
  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "PitStop reel", thumbnail_url: "https://cdn.example/thumb.jpg" } }), async (calls) => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_VIDEO_URL }), e);
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.source.published_at, "2023-11-14T22:13:20.000Z");
    assert.equal(body.source.last_error, null);
    assert.ok(body.source.last_synced_at);
    assert.ok(calls[0].startsWith(`https://www.tiktok.com/oembed?url=${encodeURIComponent(TT_VIDEO_URL)}`));
    assert.equal(posts.length, 1);
    const [p] = posts;
    assert.equal(p.platform, "tiktok");
    assert.equal(p.external_id, TT_VIDEO_ID);
    assert.equal(p.permalink, TT_VIDEO_URL);
    assert.equal(p.caption, "PitStop reel");
    assert.equal(p.media_type, "video");
    assert.equal(p.published_at, "2023-11-14T22:13:20.000Z");
    assert.equal(p.has_media, 1);
    assert.equal(p.thumbnail_key, `tiktok-${TT_VIDEO_ID}.jpg`);
    assert.equal(new TextDecoder().decode(media.map.get(p.thumbnail_key).body), "jpeg-bytes");
    assert.equal(media.map.get(p.thumbnail_key).httpMetadata.contentType, "image/jpeg");
    assert.equal(body.post.thumbnail_key, p.thumbnail_key);
    assert.equal(syncRows.find((s) => s.platform === "tiktok")?.last_error, null);
    assert.ok(syncRows.find((s) => s.platform === "tiktok")?.last_success_at);
  });
});

test("TikTok photo URLs are not flagged as video, manual dates override extraction, and short links fall back to now/oEmbed IDs", async () => {
  const posts = []; const sources = [];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();
  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "Carousel", thumbnail_url: "https://cdn.example/p.jpg" } }), async (calls) => {
    // TikTok oEmbed rejects /photo/ URLs (400) but answers the same ID under /video/.
    const manual = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_PHOTO_URL, published_at: "2026-01-02T03:04:05.000Z" }), e);
    assert.ok(calls[0].startsWith("https://www.tiktok.com/oembed?url="), calls[0]);
    assert.ok(decodeURIComponent(calls[0]).includes(`/video/${TT_PHOTO_ID}`), calls[0]);
    assert.equal(manual.status, 201);
    assert.equal(posts.find((p) => p.external_id === TT_PHOTO_ID).media_type, "photo");
    assert.equal(posts.find((p) => p.external_id === TT_PHOTO_ID).published_at, "2026-01-02T03:04:05.000Z");
    assert.equal(sources.find((s) => s.url === TT_PHOTO_URL).published_at, "2026-01-02T03:04:05.000Z");
  });

  const before = Date.now();
  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "Short", embed_product_id: TT_VIDEO_ID, thumbnail_url: "https://cdn.example/s.jpg" } }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: "https://vm.tiktok.com/abc123/" }), e);
    assert.equal(res.status, 201);
    const created = posts.find((p) => p.external_id === TT_VIDEO_ID);
    assert.ok(created, "external_id comes from oEmbed embed_product_id");
    assert.ok(Math.abs(Date.parse(created.published_at) - before) < 60_000, `fallback date ~now, got ${created.published_at}`);
  });
});

test("manual publish-date edits persist across re-syncs and editorial flags survive, even when the new thumbnail fails", async () => {
  const existingPost = post({
    id: `tiktok-${TT_VIDEO_ID}`, platform: "tiktok", external_id: TT_VIDEO_ID, permalink: TT_VIDEO_URL,
    media_type: "video", caption: "Old caption", published_at: "2023-11-14T22:13:20.000Z",
    thumbnail_key: "tiktok-old.jpg", has_media: 1, is_hidden: 1, is_pinned: 1, sort_order: 2, source: "oembed",
  });
  const posts = [existingPost];
  const sources = [{ id: "src-1", url: TT_VIDEO_URL, published_at: "2023-11-14T22:13:20.000Z", last_synced_at: "2026-01-01T00:00:00.000Z", last_error: null, created_at: "2026-01-01T00:00:00.000Z" }];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2({ "tiktok-old.jpg": { body: "old", httpMetadata: { contentType: "image/jpeg" } } }));
  const cookie = makeCookie();

  const upd = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/src-1", cookie, { published_at: "2025-05-06" }), e);
  assert.equal(upd.status, 200);
  assert.equal(sources[0].published_at, "2025-05-06T00:00:00.000Z");
  assert.equal(existingPost.published_at, "2025-05-06T00:00:00.000Z");

  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "New caption", thumbnail_url: "https://cdn.example/down.jpg" }, thumbStatus: 500 }), async () => {
    const resync = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/src-1/sync", cookie, {}), e);
    assert.equal(resync.status, 200);
  });
  assert.equal(existingPost.caption, "New caption");
  assert.equal(existingPost.published_at, "2025-05-06T00:00:00.000Z", "manual date not overwritten by extracted ID date");
  assert.deepEqual([existingPost.is_hidden, existingPost.is_pinned, existingPost.sort_order], [1, 1, 2]);
  assert.equal(existingPost.thumbnail_key, "tiktok-old.jpg", "previous R2 thumbnail retained on download failure");
  assert.equal(existingPost.has_media, 1);
  assert.equal(sources[0].last_error, null);
});

test("oEmbed failure surfaces per-URL, records last_error, and retains the previously synced post", async () => {
  const existingPost = post({
    id: `tiktok-${TT_VIDEO_ID}`, platform: "tiktok", external_id: TT_VIDEO_ID, permalink: TT_VIDEO_URL,
    caption: "Last good caption", thumbnail_key: "tiktok-old.jpg", has_media: 1,
  });
  const posts = [existingPost];
  const sources = [{ id: "src-1", url: TT_VIDEO_URL, published_at: "2024-01-01T00:00:00.000Z", last_synced_at: "2026-01-01T00:00:00.000Z", last_error: null, created_at: "2026-01-01T00:00:00.000Z" }];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();

  await withFetch(tiktokFetch({ oembedStatus: 503 }), async () => {
    const resync = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/src-1/sync", cookie, {}), e);
    assert.equal(resync.status, 502);
    const body = await resync.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /oEmbed/);
    assert.equal(body.source.id, "src-1");
  });
  assert.equal(existingPost.caption, "Last good caption");
  assert.match(sources[0].last_error, /503|oEmbed/);
  assert.equal(sources[0].last_synced_at, "2026-01-01T00:00:00.000Z");

  // A failing add still stores the curated URL with its error so /admin can retry or remove it.
  await withFetch(tiktokFetch({ oembedStatus: 404 }), async () => {
    const add = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_PHOTO_URL }), e);
    assert.equal(add.status, 502);
    const body = await add.json();
    assert.equal(body.ok, false);
    assert.equal(body.source.url, TT_PHOTO_URL);
    assert.match(body.source.last_error, /oEmbed/);
  });
  assert.equal(posts.length, 1, "no new post created on oEmbed failure");
  assert.ok(sources.some((s) => s.url === TT_PHOTO_URL && s.last_error));
});

test("TikTok source CRUD: list, auth, validation, duplicates, sync-all, and delete removes source, post, and R2 object", async () => {
  const media = fakeR2({ "tiktok-old.jpg": { body: "old", httpMetadata: { contentType: "image/jpeg" } } });
  const existingPost = post({ id: `tiktok-${TT_VIDEO_ID}`, platform: "tiktok", external_id: TT_VIDEO_ID, permalink: TT_VIDEO_URL, thumbnail_key: "tiktok-old.jpg", has_media: 1 });
  const posts = [existingPost];
  const sources = [{ id: "src-1", url: TT_VIDEO_URL, published_at: null, last_synced_at: null, last_error: "stale error", created_at: "2026-01-01T00:00:00.000Z" }];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, media);
  const cookie = makeCookie();

  for (const req of [
    tiktokAdmin("GET", "/admin/api/social/tiktok", "", undefined),
    new Request(`${ORIGIN}/admin/api/social/tiktok`, { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: "{}" }),
    new Request(`${ORIGIN}/admin/api/social/tiktok/src-1`, { method: "DELETE", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: "{}" }),
  ]) assert.equal((await worker.fetch(req, e)).status, 401);

  const list = await worker.fetch(tiktokAdmin("GET", "/admin/api/social/tiktok", cookie), e);
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).sources.map((s) => s.id), ["src-1"]);

  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: "https://example.com/not-tiktok" }), e)).status, 400);
  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_VIDEO_URL }), e)).status, 409);
  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_PHOTO_URL, published_at: "not-a-date" }), e)).status, 400);
  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/nope", cookie, { published_at: "2026-01-01" }), e)).status, 404);
  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/src-1", cookie, { published_at: "bogus" }), e)).status, 400);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/tiktok/src-1`, { method: "DELETE", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" }), e)).status, 403);

  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "Synced", thumbnail_url: "https://cdn.example/t.jpg" } }), async () => {
    const all = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/sync", cookie, {}), e);
    assert.equal(all.status, 200);
    const body = await all.json();
    assert.equal(body.synced, 1);
    assert.equal(body.failed, 0);
    assert.equal(sources[0].last_error, null);
  });
  // extracted date was stored by the sync when the source had none
  assert.equal(sources[0].published_at, "2023-11-14T22:13:20.000Z");

  const del = await worker.fetch(tiktokAdmin("DELETE", "/admin/api/social/tiktok/src-1", cookie, {}), e);
  assert.equal(del.status, 200);
  assert.equal(sources.length, 0);
  assert.equal(posts.length, 0);
  assert.equal(media.map.has(existingPost.thumbnail_key), false);
  assert.equal((await worker.fetch(tiktokAdmin("DELETE", "/admin/api/social/tiktok/src-1", cookie, {}), e)).status, 404);
});

test("thumbnail download failure with no prior thumbnail upserts the post with has_media 0", async () => {
  const posts = []; const sources = [];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();
  await withFetch(tiktokFetch({ oembedBody: { type: "video", title: "No thumb", thumbnail_url: "https://cdn.example/x.jpg" }, thumbStatus: 500 }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_VIDEO_URL }), e);
    assert.equal(res.status, 201);
  });
  assert.equal(posts[0].has_media, 0);
  assert.equal(posts[0].thumbnail_key, null);
  assert.equal(posts[0].caption, "No thumb");
});

test("minimal oEmbed response (no title/thumbnail_url) still syncs a photo post with fallback media", async () => {
  const posts = []; const sources = [];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();
  // Current TikTok oEmbed returns only embed fields (see TikTok's Embed Videos docs example).
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_PHOTO_ID, embed_type: "video" } }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_PHOTO_URL }), e);
    assert.equal(res.status, 201);
  });
  assert.equal(posts.length, 1);
  assert.equal(posts[0].media_type, "photo");
  assert.equal(posts[0].caption, "");
  assert.equal(posts[0].has_media, 0);
  assert.equal(posts[0].thumbnail_key, null);
  assert.equal(sources[0].last_error, null);
});

test("Microlink fallback fills caption and thumbnail when oEmbed omits them", async () => {
  const posts = []; const sources = [];
  const db = fakeSocialDb(posts, [], sources);
  const media = fakeR2();
  const e = socialEnv(db, media);
  const cookie = makeCookie();
  const microBody = { status: "success", data: { title: "Scout (@scout2015) on TikTok", description: "Real caption #fyp", image: { url: "https://cdn.example/micro.jpg", type: "jpg" } } };
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_VIDEO_ID, embed_type: "video" }, microBody }), async (calls) => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_VIDEO_URL }), e);
    assert.equal(res.status, 201);
    assert.ok(calls.some((u) => u.startsWith("https://api.microlink.io?") && decodeURIComponent(u).includes(TT_VIDEO_URL)), calls.join(" | "));
  });
  assert.equal(posts[0].caption, "Real caption #fyp");
  assert.equal(posts[0].has_media, 1);
  assert.equal(posts[0].thumbnail_key, `tiktok-${TT_VIDEO_ID}.jpg`);
  assert.equal(new TextDecoder().decode(media.map.get(posts[0].thumbnail_key).body), "jpeg-bytes");
  assert.equal(sources[0].last_error, null);
});

test("Microlink boilerplate is the last-resort caption for caption-less posts, a real caption later replaces it, and Microlink failure never fails the sync", async () => {
  const posts = []; const sources = [];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();
  const microBody = { status: "success", data: { description: "34 likes, 5 comments. Check out PitStop's post.", image: { url: "https://cdn.example/photo.jpg" } } };
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_PHOTO_ID, embed_type: "video" }, microBody }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_PHOTO_URL }), e);
    assert.equal(res.status, 201);
  });
  assert.equal(posts[0].caption, "34 likes, 5 comments. Check out PitStop's post.", "boilerplate used as last-resort caption");
  assert.equal(posts[0].media_type, "photo");
  assert.equal(posts[0].has_media, 1, "first photo image from Microlink persisted");

  // A real caption arriving on a later sync replaces the stored boilerplate.
  const realBody = { status: "success", data: { description: "Real caption now", image: { url: "https://cdn.example/photo.jpg" } } };
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_PHOTO_ID, embed_type: "video" }, microBody: realBody }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", `/admin/api/social/tiktok/${sources[0].id}/sync`, cookie, {}), e);
    assert.equal(res.status, 200);
  });
  assert.equal(posts[0].caption, "Real caption now");

  const posts2 = []; const sources2 = [];
  const e2 = socialEnv(fakeSocialDb(posts2, [], sources2), fakeR2());
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_VIDEO_ID, embed_type: "video" }, microStatus: 500 }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok", cookie, { url: TT_VIDEO_URL }), e2);
    assert.equal(res.status, 201);
  });
  assert.equal(posts2[0].caption, "");
  assert.equal(posts2[0].has_media, 0);
  assert.equal(sources2[0].last_error, null);
});

test("re-sync preserves the stored caption when oEmbed and Microlink both miss, without calling Microlink when already populated", async () => {
  const existingPost = post({
    id: `tiktok-${TT_VIDEO_ID}`, platform: "tiktok", external_id: TT_VIDEO_ID, permalink: TT_VIDEO_URL,
    caption: "Stored caption", thumbnail_key: "tiktok-old.jpg", has_media: 1,
  });
  const posts = [existingPost];
  const sources = [{ id: "src-1", url: TT_VIDEO_URL, published_at: null, last_synced_at: null, last_error: null, created_at: "2026-01-01T00:00:00.000Z" }];
  const db = fakeSocialDb(posts, [], sources);
  const e = socialEnv(db, fakeR2({ "tiktok-old.jpg": { body: "old", httpMetadata: { contentType: "image/jpeg" } } }));
  const cookie = makeCookie();
  await withFetch(tiktokFetch({ oembedBody: { version: "1.0", type: "video", embed_product_id: TT_VIDEO_ID, embed_type: "video" }, microStatus: 500 }), async (calls) => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/tiktok/src-1/sync", cookie, {}), e);
    assert.equal(res.status, 200);
    assert.ok(!calls.some((u) => u.startsWith("https://api.microlink.io?")), "Microlink skipped when caption + thumbnail already stored");
  });
  assert.equal(existingPost.caption, "Stored caption");
  assert.equal(existingPost.thumbnail_key, "tiktok-old.jpg");
});

test("production upsert SQL preserves editorial flags when executed against real SQLite", async (t) => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); }
  catch { t.skip("node:sqlite unavailable in this Node version"); return; }
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../worker/migrations/0002_create_social.sql", import.meta.url), "utf8"));
  const upsert = db.prepare(SOCIAL_POST_UPSERT_SQL);
  const args = (caption) => [`tiktok-${TT_VIDEO_ID}`, "tiktok", TT_VIDEO_ID, TT_VIDEO_URL, "video", caption, "2023-11-14T22:13:20.000Z", "tiktok-x.jpg", 1, "oembed", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"];
  upsert.run(...args("First caption"));
  db.prepare("UPDATE social_posts SET is_hidden = 1, is_pinned = 1, sort_order = 3 WHERE id = ?").run(`tiktok-${TT_VIDEO_ID}`);
  upsert.run(...args("Second caption"));
  const row = db.prepare("SELECT caption, created_at, is_hidden, is_pinned, sort_order FROM social_posts WHERE id = ?").get(`tiktok-${TT_VIDEO_ID}`);
  assert.equal(row.caption, "Second caption");
  assert.deepEqual([row.is_hidden, row.is_pinned, row.sort_order], [1, 1, 3]);

  const syncUpsert = db.prepare(SOCIAL_SYNC_STATE_UPSERT_SQL);
  syncUpsert.run("tiktok", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z", null);
  syncUpsert.run("tiktok", "2026-01-02T00:00:00.000Z", null, "boom");
  const syncRow = db.prepare("SELECT last_success_at, last_error FROM social_sync_state WHERE platform = 'tiktok'").get();
  assert.equal(syncRow.last_success_at, "2026-01-01T00:00:00.000Z");
  assert.equal(syncRow.last_error, "boom");
  db.close();
});

test("admin.html exposes TikTok curation wired to /admin/api/social/tiktok", () => {
  const html = readFileSync(new URL("../worker/public/admin.html", import.meta.url), "utf8");
  assert.match(html, /id="tiktok-form"/);
  // Add form lives in a modal dialog opened from the Social Posts header.
  assert.match(html, /<dialog id="tiktok-dialog"/);
  assert.match(html, /id="tiktok-add-open"/);
  assert.match(html, /showModal\(\)/);
  // TikTok source controls are merged into the matching post row (no separate sources list for synced posts).
  assert.match(html, /buildSourceControls/);
  assert.match(html, /sourceMatchesPost/);
  assert.match(html, /id="tiktok-orphans"/);
  assert.match(html, /\/admin\/api\/social\/tiktok/);
  assert.match(html, /TikTok/);
  assert.match(html, /datetime-local|Publish date/);
});

// Ticket 04: Meta Graph sync, 6-hour cron, stale fallback, Telegram alerts, workspace/archive.

const META_ENV = { FB_PAGE_ID: "999", IG_USER_ID: "888", META_ACCESS_TOKEN: "meta-token" };

function metaFetch({ fbStatus = 200, fbBody, igStatus = 200, igBody, thumbStatus = 200 } = {}) {
  return (url) => {
    if (url.startsWith("https://graph.facebook.com/") && url.includes("/posts?")) {
      return fbStatus === 200
        ? new Response(JSON.stringify(fbBody ?? { data: [] }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ error: { message: "FB upstream down" } }), { status: fbStatus, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://graph.facebook.com/") && url.includes("/media?")) {
      return igStatus === 200
        ? new Response(JSON.stringify(igBody ?? { data: [] }), { status: 200, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ error: { message: "IG upstream down" } }), { status: igStatus, headers: { "Content-Type": "application/json" } });
    }
    if (url.startsWith("https://cdn.example/")) {
      return thumbStatus === 200
        ? new Response("jpeg-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } })
        : new Response("no thumb", { status: thumbStatus });
    }
    if (url.startsWith("https://api.telegram.org/")) return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    if (url.startsWith("https://www.tiktok.com/oembed") || url.startsWith("https://api.microlink.io?")) {
      return new Response(JSON.stringify({ type: "video", title: "TT clip", thumbnail_url: "https://cdn.example/tt.jpg", embed_product_id: TT_VIDEO_ID }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
}

const FB_BODY = { data: [
  { id: "999_1", message: "FB image post", full_picture: "https://cdn.example/fb1.jpg", permalink_url: "https://facebook.example/p1", created_time: "2026-12-05T10:00:00+0000", attachments: { data: [{ media_type: "photo" }] } },
  { id: "999_2", message: "FB text only", permalink_url: "https://facebook.example/p2", created_time: "2026-12-04T10:00:00+0000" },
  { id: "999_3", message: "FB video", full_picture: "https://cdn.example/fb3.jpg", permalink_url: "https://facebook.example/p3", created_time: "2026-12-03T10:00:00+0000", attachments: { data: [{ media_type: "video" }] } },
] };
const IG_BODY = { data: [
  { id: "178_1", caption: "IG photo", media_type: "IMAGE", media_url: "https://cdn.example/ig1.jpg", permalink: "https://instagram.example/p1", timestamp: "2026-12-05T11:00:00+0000" },
  { id: "178_2", caption: "IG reel audio-stripped", media_type: "REELS", permalink: "https://instagram.example/p2", timestamp: "2026-12-04T11:00:00+0000" },
  { id: "178_3", caption: "IG video", media_type: "VIDEO", thumbnail_url: "https://cdn.example/ig3.jpg", media_url: "https://cdn.example/ig3.mp4", permalink: "https://instagram.example/p3", timestamp: "2026-12-03T11:00:00+0000" },
] };

test("migration 0003 adds is_archived and cron trigger is configured", () => {
  const sql = readFileSync(new URL("../worker/migrations/0003_add_social_archive.sql", import.meta.url), "utf8");
  assert.match(sql, /ALTER TABLE social_posts ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0/);
  const toml = readFileSync(new URL("../worker/wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /crons\s*=\s*\["0 \*\/6 \* \* \*"\]/);
});

test("scheduled sync normalizes Facebook and Instagram, persists R2 thumbnails, handles missing media, and preserves editorial flags", async () => {
  const existingFb = post({ id: "facebook-999_1", platform: "facebook", external_id: "999_1", caption: "Old", is_hidden: 1, is_pinned: 1, is_archived: 1, sort_order: 3, thumbnail_key: null, has_media: 0 });
  const posts = [existingFb]; const syncRows = []; const sources = [];
  const media = fakeR2();
  const e = socialEnv(fakeSocialDb(posts, syncRows, sources), media, META_ENV);
  await withFetch(metaFetch({ fbBody: FB_BODY, igBody: IG_BODY }), async (calls) => {
    let waited = null;
    await worker.scheduled({ cron: "0 */6 * * *" }, e, { waitUntil(p) { waited = p; } });
    if (waited) await waited;
    assert.ok(calls.some((u) => u.includes("graph.facebook.com/v25.0/") && u.includes("/posts?") && u.includes("FB_PAGE_ID=") === false && u.includes("999") && u.includes("access_token=meta-token")), calls.join(" | "));
    assert.ok(calls.some((u) => u.includes("/media?") && u.includes("888")));
  });
  const fb1 = posts.find((p) => p.external_id === "999_1");
  assert.equal(fb1.caption, "FB image post");
  assert.deepEqual([fb1.is_hidden, fb1.is_pinned, fb1.is_archived, fb1.sort_order], [1, 1, 1, 3], "editorial flags preserved across upsert");
  assert.equal(fb1.has_media, 1);
  assert.equal(fb1.thumbnail_key, "facebook-999_1.jpg");
  assert.equal(new TextDecoder().decode(media.map.get("facebook-999_1.jpg").body), "jpeg-bytes");
  const fbText = posts.find((p) => p.external_id === "999_2");
  assert.equal(fbText.caption, "FB text only");
  assert.equal(fbText.has_media, 0);
  assert.equal(fbText.thumbnail_key, null);
  assert.equal(posts.find((p) => p.external_id === "999_3").media_type, "video");
  const igReel = posts.find((p) => p.platform === "instagram" && p.external_id === "178_2");
  assert.equal(igReel.media_type, "video");
  assert.equal(igReel.has_media, 0, "audio-stripped reel with no media_url falls back cleanly");
  assert.equal(igReel.thumbnail_key, null);
  const igVideo = posts.find((p) => p.external_id === "178_3");
  assert.equal(igVideo.thumbnail_key, "instagram-178_3.jpg", "video thumbnail_url (poster) is persisted, not the mp4");
  assert.equal(posts.find((p) => p.external_id === "178_1").published_at, "2026-12-05T11:00:00.000Z");
  assert.ok(syncRows.find((s) => s.platform === "facebook")?.last_success_at);
  assert.ok(syncRows.find((s) => s.platform === "instagram")?.last_success_at);
});

test("scheduled sync isolates platforms: Facebook failure keeps stale posts, Instagram and TikTok still sync", async () => {
  const stale = post({ id: "facebook-999_9", external_id: "999_9", caption: "Last good FB", thumbnail_key: "facebook-old.jpg", has_media: 1 });
  const posts = [stale];
  const sources = [{ id: "src-1", url: TT_VIDEO_URL, published_at: "2025-01-01T00:00:00.000Z", last_synced_at: null, last_error: null, created_at: "2026-01-01T00:00:00.000Z" }];
  const syncRows = [{ platform: "facebook", last_attempt_at: "2026-12-01T00:00:00.000Z", last_success_at: "2026-12-01T00:00:00.000Z", last_error: null, last_alert_at: null }];
  const e = socialEnv(fakeSocialDb(posts, syncRows, sources), fakeR2(), META_ENV);
  await withFetch(metaFetch({ fbStatus: 500, igBody: IG_BODY }), async () => {
    await worker.scheduled({}, e, {});
  });
  assert.equal(stale.caption, "Last good FB", "stale-on-error: prior post untouched");
  const fbState = syncRows.find((s) => s.platform === "facebook");
  assert.match(fbState.last_error, /500|FB upstream/);
  assert.equal(fbState.last_success_at, "2026-12-01T00:00:00.000Z", "last success preserved on failure");
  assert.ok(posts.some((p) => p.platform === "instagram" && p.external_id === "178_1"), "Instagram synced despite FB failure");
  assert.ok(posts.some((p) => p.platform === "tiktok"), "TikTok synced despite FB failure");
});

test("manual POST /admin/api/social/sync syncs all platforms and sync-state readout exposes per-platform status", async () => {
  const posts = []; const syncRows = []; const sources = [];
  const e = socialEnv(fakeSocialDb(posts, syncRows, sources), fakeR2(), META_ENV);
  const cookie = makeCookie();
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/sync`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), e)).status, 401);
  const cross = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/sync`, { method: "POST", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" }), e);
  assert.equal(cross.status, 403);
  await withFetch(metaFetch({ fbBody: FB_BODY, igBody: IG_BODY }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.failed, 0);
    assert.deepEqual(body.results.map((r) => r.platform).sort(), ["facebook", "instagram", "tiktok"]);
  });
  assert.ok(posts.some((p) => p.platform === "facebook"));
  const stateRes = await worker.fetch(new Request(`${ORIGIN}/admin/api/social/sync-state`, { headers: { Cookie: cookie } }), e);
  assert.equal(stateRes.status, 200);
  const stateBody = await stateRes.json();
  const byPlatform = Object.fromEntries((stateBody.platforms || stateBody.sync || []).map((s) => [s.platform, s]));
  assert.ok(byPlatform.facebook.last_success_at, "facebook status readable");
  assert.ok(byPlatform.instagram.last_success_at);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/sync-state`), e)).status, 401);
});

test("platform sync failure sends rate-limited Telegram alert throttled via last_alert_at", async () => {
  const posts = [post({ id: "facebook-999_9", external_id: "999_9", caption: "Stale" })];
  const syncRows = [];
  const e = socialEnv(fakeSocialDb(posts, syncRows, []), fakeR2(), { ...META_ENV, TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID });
  const cookie = makeCookie();
  await withFetch(metaFetch({ fbStatus: 503, igStatus: 503 }), async (calls) => {
    const telegramCalls = () => calls.filter((u) => u.startsWith("https://api.telegram.org/")).length;
    await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
    assert.equal(telegramCalls(), 2, "one alert per failing platform");
    assert.ok(syncRows.find((s) => s.platform === "facebook")?.last_alert_at, "last_alert_at recorded");
    await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
    assert.equal(telegramCalls(), 2, "immediate repeat is throttled");
    // After the throttle window, a new failure alerts again.
    for (const row of syncRows) row.last_alert_at = "2026-01-01T00:00:00.000Z";
    await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
    assert.equal(telegramCalls(), 4);
  });
  assert.equal(posts[0].caption, "Stale", "stale post preserved on failure");
});

test("workspace cap after sync archives bottom non-pinned over 10 per platform, pinned exempt, nothing deleted", async () => {
  const pinned = post({ id: "facebook-pin", external_id: "pin", caption: "Pinned flagship", published_at: "2026-01-01T00:00:00.000Z", is_pinned: 1, sort_order: null });
  const posts = [pinned];
  const fbData = Array.from({ length: 12 }, (_, i) => ({
    id: `999_${i}`, message: `Post ${i}`, full_picture: "https://cdn.example/fb.jpg",
    permalink_url: `https://facebook.example/${i}`,
    created_time: `2026-12-${String(20 - i).padStart(2, "0")}T10:00:00+0000`,
  }));
  const media = fakeR2({ "facebook-pin.jpg": { body: "pin", httpMetadata: { contentType: "image/jpeg" } } });
  const e = socialEnv(fakeSocialDb(posts, [], []), media, META_ENV);
  const cookie = makeCookie();
  await withFetch(metaFetch({ fbBody: { data: fbData }, igBody: { data: [] } }), async () => {
    const res = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
    assert.equal(res.status, 200);
  });
  const r2AfterFirstSync = media.map.size;
  assert.ok(media.map.has("facebook-999_11.jpg"), "archived post keeps its R2 thumbnail");
  assert.equal(posts.length, 13, "sync never deletes rows");
  const fb = posts.filter((p) => p.platform === "facebook");
  assert.equal(fb.filter((p) => !p.is_archived && !p.is_pinned).length, 10, "cap is 10 non-archived non-pinned");
  assert.equal(pinned.is_archived, 0, "pinned exempt from auto-archive");
  const archivedIds = fb.filter((p) => p.is_archived).map((p) => p.external_id).sort();
  assert.deepEqual(archivedIds, ["999_10", "999_11"], "bottom (oldest) of display order archived");
  // Re-syncing the same feed must not delete or un-archive anything.
  await withFetch(metaFetch({ fbBody: { data: fbData }, igBody: { data: [] } }), async () => {
    await worker.fetch(tiktokAdmin("POST", "/admin/api/social/sync", cookie, {}), e);
  });
  assert.equal(posts.length, 13);
  assert.equal(posts.find((p) => p.external_id === "999_11").is_archived, 1, "archived flag preserved across re-sync");
  assert.equal(media.map.size, r2AfterFirstSync, "re-sync archiving deletes no R2 objects");
});

test("archived posts are excluded from public feed, workspace list, and reorder; curation accepts is_archived", async () => {
  const posts = [
    post({ id: "fb-a", external_id: "a", sort_order: 0 }),
    post({ id: "fb-b", external_id: "b", sort_order: 1 }),
    post({ id: "fb-arch", external_id: "arch", is_archived: 1, is_pinned: 1, caption: "Beach shoot", published_at: "2026-01-02T00:00:00.000Z" }),
  ];
  const db = fakeSocialDb(posts, [], []);
  const e = socialEnv(db, fakeR2());
  const cookie = makeCookie();

  const pub = await (await worker.fetch(new Request(`${ORIGIN}/api/social`), e)).json();
  assert.ok(!pub.posts.facebook.some((p) => p.id === "fb-arch"), "archived excluded from public feed even when pinned");

  const list = await (await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts`, { headers: { Cookie: cookie } }), e)).json();
  assert.deepEqual(list.posts.map((p) => p.id).sort(), ["fb-a", "fb-b"], "archived excluded from workspace list");

  const reorder = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/posts/reorder", cookie, { ids: ["fb-a", "fb-arch"] }), e);
  assert.equal(reorder.status, 400, "reorder rejects archived ids");

  const arch = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/posts/fb-a/curation", cookie, { is_archived: true }), e);
  assert.equal(arch.status, 200);
  assert.equal(posts[0].is_archived, 1);
  assert.equal((await arch.json()).post.is_archived, 1);
  assert.equal((await worker.fetch(tiktokAdmin("POST", "/admin/api/social/posts/fb-b/curation", cookie, { is_archived: "yes" }), e)).status, 400);
});

test("archive search by caption/platform/date is capped, restore appends to workspace end renumbered, permanent delete removes row and R2 object", async () => {
  const posts = [
    post({ id: "fb-a", external_id: "a", sort_order: 0, published_at: "2026-12-01T00:00:00.000Z" }),
    post({ id: "fb-b", external_id: "b", sort_order: 1, published_at: "2026-11-01T00:00:00.000Z" }),
    post({ id: "fb-c", external_id: "c", is_archived: 1, sort_order: 99, caption: "Beach shoot", published_at: "2026-01-02T00:00:00.000Z", thumbnail_key: "facebook-c.jpg" }),
    post({ id: "ig-d", platform: "instagram", external_id: "d", is_archived: 1, caption: "Beach reel", published_at: "2026-02-03T00:00:00.000Z", thumbnail_key: "instagram-d.jpg" }),
    post({ id: "fb-e", external_id: "e", is_archived: 1, caption: "Old campaign", published_at: "2026-03-04T00:00:00.000Z", thumbnail_key: "facebook-e.jpg" }),
  ];
  const media = fakeR2({ "facebook-e.jpg": { body: "x", httpMetadata: { contentType: "image/jpeg" } }, "facebook-c.jpg": { body: "y", httpMetadata: { contentType: "image/jpeg" } } });
  const e = socialEnv(fakeSocialDb(posts, [], []), media);
  const cookie = makeCookie();

  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/archive?q=beach`), e)).status, 401);
  const byCaption = await (await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/archive?q=beach`, { headers: { Cookie: cookie } }), e)).json();
  assert.deepEqual(byCaption.posts.map((p) => p.id).sort(), ["fb-c", "ig-d"]);
  const byPlatform = await (await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/archive?q=instagram`, { headers: { Cookie: cookie } }), e)).json();
  assert.deepEqual(byPlatform.posts.map((p) => p.id), ["ig-d"]);
  const byDate = await (await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/archive?q=2026-01-02`, { headers: { Cookie: cookie } }), e)).json();
  assert.deepEqual(byDate.posts.map((p) => p.id), ["fb-c"]);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/archive?platform=bogus`, { headers: { Cookie: cookie } }), e)).status, 400);

  // Restore fb-c: appended after fb-a/fb-b and the workspace is renumbered.
  const restore = await worker.fetch(tiktokAdmin("POST", "/admin/api/social/posts/fb-c/curation", cookie, { is_archived: false }), e);
  assert.equal(restore.status, 200);
  const restored = (await restore.json()).post;
  assert.equal(restored.is_archived, 0);
  assert.equal(restored.sort_order, 2, "restored post appended to workspace end");
  assert.deepEqual([posts.find((p) => p.id === "fb-a").sort_order, posts.find((p) => p.id === "fb-b").sort_order], [0, 1], "workspace renumbered in display order");

  // Permanent delete requires auth + same-origin, is refused for workspace posts, and removes archived row + thumbnail.
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-e`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}" }), e)).status, 401);
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin/api/social/posts/fb-e`, { method: "DELETE", headers: { Cookie: cookie, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" }), e)).status, 403);
  assert.equal((await worker.fetch(tiktokAdmin("DELETE", "/admin/api/social/posts/fb-a", cookie, {}), e)).status, 400);
  assert.ok(posts.some((p) => p.id === "fb-a"));
  const del = await worker.fetch(tiktokAdmin("DELETE", "/admin/api/social/posts/fb-e", cookie, {}), e);
  assert.equal(del.status, 200);
  assert.ok(!posts.some((p) => p.id === "fb-e"), "row deleted");
  assert.ok(!media.map.has("facebook-e.jpg"), "R2 thumbnail deleted");
  assert.equal((await worker.fetch(tiktokAdmin("DELETE", "/admin/api/social/posts/nope", cookie, {}), e)).status, 404);
});

test("0003 migration + production upsert SQL preserve is_archived against real SQLite", async (t) => {
  let DatabaseSync;
  try { ({ DatabaseSync } = await import("node:sqlite")); }
  catch { t.skip("node:sqlite unavailable in this Node version"); return; }
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../worker/migrations/0002_create_social.sql", import.meta.url), "utf8"));
  db.exec(readFileSync(new URL("../worker/migrations/0003_add_social_archive.sql", import.meta.url), "utf8"));
  const upsert = db.prepare(SOCIAL_POST_UPSERT_SQL);
  const args = (caption) => ["facebook-1", "facebook", "1", "https://facebook.example/p", "image", caption, "2026-12-01T00:00:00.000Z", "facebook-1.jpg", 1, "meta", "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"];
  upsert.run(...args("First"));
  let row = db.prepare("SELECT is_archived FROM social_posts WHERE id = 'facebook-1'").get();
  assert.equal(row.is_archived, 0, "is_archived defaults to 0");
  db.prepare("UPDATE social_posts SET is_archived = 1, is_hidden = 1, is_pinned = 1, sort_order = 2 WHERE id = 'facebook-1'").run();
  upsert.run(...args("Second"));
  row = db.prepare("SELECT caption, is_archived, is_hidden, is_pinned, sort_order FROM social_posts WHERE id = 'facebook-1'").get();
  assert.deepEqual([row.caption, row.is_archived, row.is_hidden, row.is_pinned, row.sort_order], ["Second", 1, 1, 1, 2]);
  db.close();
});

test("admin.html exposes Sync now, per-platform sync status, and archive search/restore/delete", () => {
  const html = readFileSync(new URL("../worker/public/admin.html", import.meta.url), "utf8");
  assert.match(html, /id="social-sync-now"/);
  assert.match(html, /\/admin\/api\/social\/sync/);
  assert.match(html, /id="social-sync-status"/);
  assert.match(html, /\/admin\/api\/social\/sync-state/);
  assert.match(html, /id="social-archive-search"/);
  assert.match(html, /\/admin\/api\/social\/posts\/archive/);
  assert.match(html, /Restore/);
  assert.match(html, /Archive/);
  assert.match(html, /is_archived/);
});

test("invalid session signature is rejected", async () => {
  const res = await worker.fetch(
    new Request(`${ORIGIN}/admin/api/briefs`, {
      headers: { Cookie: makeCookie("wrong-secret") },
    }),
    env(),
  );
  assert.equal(res.status, 401);
});
