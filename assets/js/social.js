// Hydrate Our Social cards from the Worker's GET /api/social payload.
// Pure builders first (unit-tested in Node), DOM wiring only in the browser.
function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function isVideoPost(post) {
  return /video|reels/i.test(String(post?.media_type || ""));
}

function formatPostDate(value, locale) {
  const date = new Date(value || "");
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-US", {
    dateStyle: "medium",
  }).format(date);
}

function buildPostCard(post, config) {
  const dateText = formatPostDate(post.published_at, config.locale);
  const media =
    post.has_media && post.thumbnail_url
      ? `<span class="social-card-media"><img src="${escapeHtml(post.thumbnail_url)}" alt="" loading="lazy"></span>`
      : `<span class="social-card-media social-card-media--fallback"><i class="${escapeHtml(config.icon)}" aria-hidden="true"></i></span>`;
  const badge = isVideoPost(post)
    ? `<span class="social-card-badge"><i class="ri-play-fill" aria-hidden="true"></i><span class="visually-hidden">${escapeHtml(config.videoLabel)}</span></span>`
    : "";
  const caption = post.caption
    ? `<span class="social-card-caption" dir="auto">${escapeHtml(post.caption)}</span>`
    : "";
  const date = dateText
    ? `<time datetime="${escapeHtml(post.published_at)}">${escapeHtml(dateText)}</time>`
    : "";
  // Caption-less posts would otherwise be a bare-date (or empty) link: name them explicitly.
  const name = post.caption
    ? ""
    : ` aria-label="${escapeHtml([config.platformName, dateText, isVideoPost(post) ? config.videoLabel : ""].filter(Boolean).join(" — "))}"`;
  return `<a class="social-card" href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener noreferrer"${name}>${media}${badge}<span class="social-card-body">${caption}<span class="social-card-meta">${date}<i class="${escapeHtml(config.icon)}" aria-hidden="true"></i></span></span></a>`;
}

function buildSeeMoreCard(config) {
  return `<a class="social-card social-card--more" href="${escapeHtml(config.profileUrl)}" target="_blank" rel="noopener noreferrer"><span class="social-card-media social-card-media--fallback"><i class="${escapeHtml(config.icon)}" aria-hidden="true"></i><i class="ri-arrow-right-line social-card-arrow" aria-hidden="true"></i></span><span class="social-card-body"><span class="social-card-caption" dir="auto">${escapeHtml(config.seeMoreLabel)} ${escapeHtml(config.platformName)}</span></span></a>`;
}

// Up to 3 posts + "See more" card; an empty platform renders nothing (header + Follow only).
function renderPlatformCards(posts, config) {
  const visible = (Array.isArray(posts) ? posts : []).filter((post) => post?.permalink).slice(0, 3);
  if (!visible.length) return "";
  return visible.map((post) => buildPostCard(post, config)).join("") + buildSeeMoreCard(config);
}

// dataset keys already match the builder config names (data-platform-name -> platformName, ...).
// payload is null on fetch/HTTP failure: every platform falls back to header-only.
function hydrateContainers(containers, payload) {
  for (const container of containers) {
    const posts = payload?.posts?.[container.dataset.socialPlatform];
    container.innerHTML = renderPlatformCards(posts, container.dataset);
  }
}

if (typeof module !== "undefined") {
  module.exports = { buildPostCard, buildSeeMoreCard, escapeHtml, formatPostDate, hydrateContainers, isVideoPost, renderPlatformCards };
}

if (typeof document !== "undefined") {
  const containers = [...document.querySelectorAll("[data-social-platform]")];
  const endpoint = containers[0]?.dataset.socialEndpoint;
  if (containers.length && endpoint) {
    (async () => {
      let payload = null;
      try {
        const response = await fetch(endpoint, { headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error(`Social feed failed: ${response.status}`);
        payload = await response.json();
      } catch {
        payload = null; // unreachable backend: keep header + Follow only
      }
      hydrateContainers(containers, payload);
    })();
  }
}
