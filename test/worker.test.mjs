import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import worker from "../worker/src/index.mjs";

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

function fakeSocialDb(posts = [], syncRows = []) {
  return {
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) { statement.args = args; return statement; },
        async run() {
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
          if (/FROM social_posts/i.test(sql)) {
            let results = posts.slice();
            if (/WHERE is_hidden = 0/i.test(sql)) results = results.filter((p) => !p.is_hidden);
            if (/WHERE platform = \?/i.test(sql)) results = results.filter((p) => p.platform === statement.args[0]);
            return { results };
          }
          return { results: [] };
        },
        async first() {
          if (/FROM social_posts/i.test(sql)) return posts.find((p) => p.id === statement.args[0]) ?? null;
          if (/FROM social_sync_state/i.test(sql)) return syncRows[0] ?? null;
          return null;
        },
      };
      return statement;
    },
  };
}

function fakeR2(objects = {}) {
  const map = new Map(Object.entries(objects));
  return { map, async get(key) { return map.get(key) ?? null; }, async put(key, value, opts) { map.set(key, { body: value, httpMetadata: opts?.httpMetadata }); } };
}

function socialEnv(db, media, overrides = {}) {
  return env(db, { MEDIA: media, ...overrides });
}

function post(overrides = {}) {
  return {
    id: "fb-1", platform: "facebook", external_id: "111", permalink: "https://facebook.example/p1",
    media_type: "image", caption: "Launch day", published_at: "2026-12-01T10:00:00.000Z",
    thumbnail_key: "fb-1.jpg", has_media: 1, is_hidden: 0, is_pinned: 0, sort_order: null,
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

test("admin.html exposes Social curation controls wired to /admin/api/social/posts", () => {
  const html = readFileSync(new URL("../worker/public/admin.html", import.meta.url), "utf8");
  assert.match(html, /id="social-view"|id="social-section"/);
  assert.match(html, /\/admin\/api\/social\/posts/);
  assert.match(html, /Hide|Unhide/);
  assert.match(html, /Pin|Unpin/);
  assert.match(html, /sort_order/);
  assert.match(html, /\.social-actions \.field input:focus-visible\s*\{[^}]*3px solid var\(--red-deep\)/);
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
