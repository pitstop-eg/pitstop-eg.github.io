import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const { buildPostCard, formatPostDate, hydrateContainers, isVideoPost, renderPlatformCards, resolveSocialEndpoint } =
  createRequire(import.meta.url)("../assets/js/social.js");

const config = {
  locale: "en",
  platformName: "Instagram",
  icon: "ri-instagram-line",
  videoLabel: "Video",
};

const post = (overrides = {}) => ({
  id: "1",
  platform: "instagram",
  permalink: "https://www.instagram.com/reel/abc/",
  media_type: "video",
  caption: "New launch <script>alert(1)</script>",
  published_at: "2026-12-13T12:00:00Z",
  has_media: true,
  thumbnail_url: "https://worker.example/api/social/media/1",
  ...overrides,
});

test("post card is a 4:5 external anchor with clamped dir=auto caption, localized date, and platform icon", () => {
  const html = buildPostCard(post({ media_type: "image" }), config);
  assert.match(html, /<a class="social-card" href="https:\/\/www\.instagram\.com\/reel\/abc\/" target="_blank" rel="noopener noreferrer">/);
  assert.match(html, /class="social-card-media"/);
  assert.match(html, /<img src="https:\/\/worker\.example\/api\/social\/media\/1" alt="" loading="lazy">/);
  assert.match(html, /<span class="social-card-caption" dir="auto">New launch &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/span>/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /<time datetime="2026-12-13T12:00:00Z">Dec 13, 2026<\/time>/);
  assert.match(html, /<i class="ri-instagram-line" aria-hidden="true"><\/i>/);
});

test("caption-less posts still get an accessible name; captioned posts are named by their content", () => {
  const bare = buildPostCard(post({ caption: "", media_type: "photo" }), config);
  assert.match(bare, /aria-label="Instagram — Dec 13, 2026"/);
  const video = buildPostCard(post({ caption: null }), config);
  assert.match(video, /aria-label="Instagram — Dec 13, 2026 — Video"/);
  assert.doesNotMatch(buildPostCard(post(), config), /aria-label=/);
});

test("video badge appears only on video posts", () => {
  assert.equal(isVideoPost({ media_type: "video" }), true);
  assert.equal(isVideoPost({ media_type: "REELS" }), true);
  assert.equal(isVideoPost({ media_type: "photo" }), false);
  assert.equal(isVideoPost({ media_type: "carousel_album" }), false);
  assert.match(buildPostCard(post(), config), /social-card-badge/);
  assert.doesNotMatch(buildPostCard(post({ media_type: "photo" }), config), /social-card-badge/);
});

test("has_media=false renders the Asphalt fallback tile instead of an image", () => {
  const html = buildPostCard(post({ has_media: false, thumbnail_url: null }), config);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /class="social-card-media social-card-media--fallback"/);
  assert.match(html, /<i class="ri-instagram-line" aria-hidden="true"><\/i>/);
});

test("dates localize to ar-EG on Arabic pages", () => {
  assert.equal(formatPostDate("2026-12-13T12:00:00Z", "en"), "Dec 13, 2026");
  const ar = formatPostDate("2026-12-13T12:00:00Z", "ar");
  assert.ok(ar && ar !== "Dec 13, 2026" && ar.includes("٢٠٢٦"), `unexpected ar date: ${ar}`);
  assert.equal(formatPostDate("not-a-date", "en"), "");
  assert.equal(formatPostDate(null, "en"), "");
});

test("platform renders at most 3 posts (no See more card), and nothing when empty", () => {
  const posts = [post(), post({ id: "2" }), post({ id: "3" }), post({ id: "4" })];
  const html = renderPlatformCards(posts, config);
  assert.equal((html.match(/<a class="social-card"/g) || []).length, 3);
  assert.doesNotMatch(html, /social-card--more|See more/);
  assert.equal(renderPlatformCards([], config), "");
  assert.equal(renderPlatformCards(undefined, config), "");
});

test("local pages always fetch the local Worker even from a production build", () => {
  const prod = "https://brief.pitstop-agency-eg.workers.dev/api/social";
  assert.equal(resolveSocialEndpoint(prod, "localhost"), "http://localhost:8787/api/social");
  assert.equal(resolveSocialEndpoint(prod, "127.0.0.1"), "http://localhost:8787/api/social");
  assert.equal(resolveSocialEndpoint("http://localhost:8787/api/social", "localhost"), "http://localhost:8787/api/social");
  assert.equal(resolveSocialEndpoint(prod, "pitstop-eg.github.io"), prod);
});

test("hydration leaves empty or failed platforms header-only (no-JS notice cleared)", () => {
  const stub = (platform) => ({ innerHTML: '<p class="social-nojs">Enable JavaScript</p>', dataset: { socialPlatform: platform, ...config } });
  const containers = [stub("instagram"), stub("facebook")];
  hydrateContainers(containers, { posts: { instagram: [post()] } });
  assert.match(containers[0].innerHTML, /<a class="social-card"/);
  assert.equal(containers[1].innerHTML, "");
  // failed fetch: payload is null -> every platform falls back to header + Follow only
  const failed = [stub("instagram")];
  hydrateContainers(failed, null);
  assert.equal(failed[0].innerHTML, "");
});
