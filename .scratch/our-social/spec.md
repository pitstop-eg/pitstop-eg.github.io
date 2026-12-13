# Our Social — Spec

Status: ready-for-agent

## Problem Statement

PitStop already runs active Facebook, Instagram, and TikTok channels where it shares both agency updates and client work, yet visitors landing on the PitStop website only see small icon links in the footer. A local Brand owner evaluating PitStop cannot preview PitStop's recent work or social presence without leaving the site and hunting across three external apps, while standard platform embeds and widgets clash with PitStop's visual identity, depend on third-party scripts, and slow down or break page layout.

At the same time, pulling posts directly from Meta and TikTok in the browser would expose API tokens, fail when TikTok requires formal App Review for its Display API, and break images when Meta (~32 hours to 4.5 days) and TikTok (~24 hours) expire their signed CDN media URLs.

## Solution

Add a dedicated bilingual **Our Social** page (`/social/` in Arabic RTL and `/en/social/` in English LTR) that presents PitStop's latest **Social Posts** from Facebook, Instagram, and TikTok as flat, PitStop-branded preview cards linking directly to the original posts, and routes visitors back toward PitStop's **Primary action**.

To power the feed securely and reliably without building a second backend, extend PitStop's existing Cloudflare Worker and D1 database with a scheduled sync, R2 thumbnail persistence, a public JSON endpoint, and curation controls inside the existing admin dashboard:
- **Facebook and Instagram** sync automatically from the Meta Graph API using a Development Mode Meta App (no App Review needed for PitStop's own Page and linked Instagram Professional account).
- **TikTok** resolves from a curated list of video or photo post URLs managed in the admin dashboard via TikTok's oEmbed endpoint (no API key or App Review needed), with editable publish dates auto-filled from numeric video IDs.
- **Editorial control** across all three platforms allows the team to hide, pin, and reorder posts directly in the admin dashboard, while downloaded thumbnails live in Cloudflare R2 so card images never expire.

## User Stories

1. As a local Brand owner visiting the Arabic site, I want to open an "Our Social" page from the header navigation or footer, so that I can browse PitStop's recent agency updates and client work in one place.
2. As an English-speaking Brand owner visiting `/en/`, I want an equivalent English "Our Social" page at `/en/social/` with a working language switcher between `/social/` and `/en/social/`, so that I experience the same native bilingual quality as the homepage.
3. As a visitor on the Our Social page, I want to see three stacked platform sections in order (Facebook, Instagram, TikTok), each with the platform icon, PitStop's account handle, and a Follow button, so that I immediately recognize each channel and can follow it directly.
4. As a visitor scanning a platform section, I want to see the latest 3 Social Posts for that platform, so that I can preview recent content and jump to the full channel via the Follow button if interested.
5. As a visitor inspecting a Social Post card, I want to see a `4:5` thumbnail image, a short caption snippet (up to 3 lines), the post date formatted for the current page language (`ar-EG` or `en-US`), and the platform icon, so that I get context before clicking out.
6. As a visitor clicking anywhere on a Social Post card, I want the entire card to open the original post on Facebook, Instagram, or TikTok in a new tab (`noopener noreferrer`), so that interaction feels direct and natural.
7. As a visitor browsing video Reels or TikTok videos, I want a subtle video indicator badge on video posts only (and not on TikTok photo carousel posts or static image posts), so that I know when clicking a card opens a video.
8. As an Arabic or bilingual visitor reading captions written in Arabic, English, or mixed text, I want each caption rendered in its original published language with automatic text direction (`dir="auto"`), so that bidirectional text never scrambles punctuation or alignment.
9. As a visitor encountering a text-only Facebook post or an Instagram Reel whose media URL is omitted due to audio copyright rules, I want to see a branded PitStop Asphalt fallback card with the platform icon and caption instead of a broken image icon, so that every card remains legible and on-brand.
10. As a mobile visitor, I want each platform's row of cards to scroll horizontally in a smooth pit-lane track, so that the page stays scannable without endless vertical scrolling.
11. As a tablet or desktop visitor, I want each platform's 3 posts arranged in one row when the viewport allows (like the team carousel: 3-up at `≥64rem`, 2-up at `≥48rem`), with the horizontal snap carousel on smaller screens, so that captions stay readable at PitStop's minimum `1rem` body size without cramped columns.
12. As a keyboard or screen-reader user, I want every Follow button, Social Post card, and navigation link to have clear accessible labels and visible `3px` focus outlines in both RTL and LTR, so that I can navigate the page without a mouse.
13. As a visitor with JavaScript disabled or when the backend is unreachable, I want the Our Social page to still render the page header, platform sections, account handles, and working Follow/profile links, so that no essential path to PitStop's social channels is lost.
14. As a visitor whose confidence is built by seeing PitStop's social work, I want a Primary action band at the bottom of the Our Social page linking straight to the homepage brief form, so that I can start a project immediately.
15. As a PitStop team member, I want Facebook and Instagram posts to sync automatically every 6 hours without manual copy-pasting, so that the website always reflects recent posts.
16. As a PitStop team member, I want to paste a TikTok post URL in the existing `/admin` dashboard and have its thumbnail, caption, and media type fetched via TikTok oEmbed with an auto-extracted publish date (editable before or after saving), so that TikTok posts appear alongside Meta posts without waiting for TikTok Display API approval.
17. As a PitStop team member, I want to hide, pin, or reorder any Social Post across Facebook, Instagram, or TikTok inside `/admin`, so that flagship client work can stay featured in the 3 visible slots, off-brand or test posts can be suppressed, and posts outside the 10-per-platform working set can be archived out of the way without being deleted.
18. As a PitStop team member, I want a "Sync now" button in `/admin` that triggers an immediate sync and shows per-platform sync status and errors, so that I can verify updates or recover quickly after fixing a URL or token.
19. As a PitStop team member, I want thumbnails downloaded and persisted in Cloudflare R2 when synced, so that expiring Meta and TikTok CDN image URLs never produce broken images on the live site.
20. As a PitStop team member, I want the Worker to keep serving the last good cached Social Posts if a platform fetch fails and send a rate-limited alert via our existing Telegram bot, so that an expired token or upstream outage never blanks the site and the team knows promptly.

## Implementation Decisions

- **Bilingual Static Pages & Navigation**:
  - Extend the Eleventy static build to output `/social/` (Arabic, RTL) and `/en/social/` (English, LTR), along with corresponding markdown mirrors, `sitemap.xml` entries, reciprocal `hreflang` and canonical tags, and structured metadata.
  - Add an "Our Social" navigation link to the main header and footer in both locales, keeping `/social/` and `/en/social/` linked cleanly via the language switch.
  - Configure social account display handles alongside the existing profile URLs in the global site data configuration so they remain editable in PagesCMS.
  - Follow PitStop's design system strictly: Asphalt hero band (`#0A0F15`), three Paper platform sections (`#F1EEEB`) separated by `1px` rules, flat cards (`0` radius, no `box-shadow`, `3px` Pit Red top rule extending/deepening on hover/focus, `6% → 12%` red tint), `1rem` minimum body copy, team-style carousel layout (horizontal snap scroll track; cards step up from mobile to 2-up at `48rem` to all 3 posts in one row at `64rem`), and a closing Asphalt Primary action band with the checkered flag strip linking to the homepage contact section.
- **Shared Worker & Storage Architecture**:
  - Extend the existing Cloudflare Worker (previously brief-inbox-only) rather than deploying a second Worker or adding KV.
  - Reuse the existing D1 database (`pitstop-briefs`) via new migrations for:
    - `social_posts`: normalized post record (`id`, `platform`, `external_id`, `permalink`, `media_type`, `caption`, `published_at`, `thumbnail_key`, `has_media`, `is_hidden`, `is_pinned`, `is_archived`, `sort_order`, `source`, `raw_updated_at`, `created_at`).
    - `tiktok_sources`: curated TikTok URL entries (`id`, `url`, `published_at`, `last_synced_at`, `last_error`, `created_at`).
    - `social_sync_state`: per-platform status (`platform`, `last_attempt_at`, `last_success_at`, `last_error`, `last_alert_at`).
  - Bind a Cloudflare R2 bucket to the Worker to store downloaded thumbnail binaries keyed by normalized post ID/hash, served publicly from `GET /api/social/media/:id` with long-lived immutable cache headers and clean 404/fallback handling.
  - **Workspace vs archive**: every synced post is retained indefinitely (D1 row + R2 thumbnail; syncs never delete). Curation and drag-and-drop operate on a **workspace** of at most **10 non-archived, non-pinned posts per platform** (30 total); pinned posts are exempt from auto-archiving. After each platform sync, any excess is archived **from the bottom of the current display order** (non-pinned only). Archived posts are excluded from the workspace list, reordering, and the public feed, but remain searchable and restorable; permanent deletion is an explicit manual action only.
- **Public Read API & Caching**:
  - Expose `GET /api/social` with CORS headers allowing the GitHub Pages origin (and configured local development origins).
  - Return a single normalized JSON payload grouped by platform (`facebook`, `instagram`, `tiktok`), returning up to 3 visible posts per platform (drawn only from the non-archived workspace) ordered by: pinned first (`is_pinned DESC`), then custom order (`sort_order ASC` when set), then newest (`published_at DESC`), plus platform metadata and last sync timestamp.
  - Exclude hidden posts (`is_hidden = 1`) and archived posts (`is_archived = 1`) from the public payload.
  - Include HTTP `Cache-Control` headers suitable for short edge/browser caching without serving stale hidden/unpinned admin changes for too long.
- **Platform Ingestion & Normalization**:
  - **Facebook**: Query the configured Page's feed/posts via Meta Graph API using `FB_PAGE_ID` and `META_ACCESS_TOKEN` secrets (`message`, `full_picture`, `attachments` media type, `permalink_url`, `created_time`).
  - **Instagram**: Query the linked Professional account's media via Meta Graph API using `IG_USER_ID` and `META_ACCESS_TOKEN` (`caption`, `media_type`, `media_url`, `thumbnail_url`, `permalink`, `timestamp`). Treat `VIDEO`/`REELS` as video posts; fall back gracefully (`has_media = 0`) when copyrighted audio omits media URLs.
  - **TikTok**: For each URL in `tiktok_sources`, query `https://www.tiktok.com/oembed?url=...`. Extract `title` as caption and `thumbnail_url` as source image; detect video vs photo post (`type === "video"` and URL path check); auto-extract creation timestamp from numeric 64-bit TikTok video IDs (upper 32 bits) when present, falling back to current UTC time, while preserving user-edited dates in `/admin`. (Amended after Ticket 03 live testing — see Further Notes: oEmbed rejects `/photo/` URLs and no longer returns `title`/`thumbnail_url`, so photo posts are resolved via the same ID under `/video/` and missing fields fall back to Microlink link-preview metadata.)
  - During sync, preserve existing editorial flags (`is_hidden`, `is_pinned`, `sort_order`, `is_archived`) across re-syncs using a deterministic upsert on `(platform, external_id)`.
  - After each platform sync (cron, manual, or TikTok), enforce the workspace cap: while a platform has more than 10 non-archived, non-pinned posts, archive the lowest-ranked one in current display order. Pinned posts are never auto-archived, and archiving never deletes the row or its R2 thumbnail.
  - Download new or changed thumbnails into R2 during sync; if a thumbnail download fails, retain any previously persisted R2 thumbnail or mark `has_media = 0` so cards fall back cleanly.
- **Cron Trigger, Resilience & Alerts**:
  - Add a Cloudflare Cron Trigger running every 6 hours (`0 */6 * * *`) invoking the Worker's `scheduled` handler.
  - Sync platforms independently so a Facebook or Instagram failure never blocks TikTok or vice versa.
  - On platform error, preserve previously cached `social_posts` rows (stale-on-error) and record the failure in `social_sync_state`.
  - Trigger a rate-limited Telegram notification (using the existing `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets, throttled via `last_alert_at` so repeated 6-hour failures do not spam) whenever a platform sync fails.
- **Admin Dashboard Extensions**:
  - Extend the existing authenticated `/admin` shell and `/admin/api/*` endpoints (reusing existing session cookie, origin checks, and CSRF/auth middleware) with a Social section:
    - Add/edit/remove TikTok post URLs with an editable publish-date field (pre-filled on add).
    - List **workspace** posts (non-archived; capped at 10 non-pinned per platform) across Facebook, Instagram, and TikTok with controls to toggle `hide/unhide`, toggle `pin/unpin`, toggle `archive/unarchive`, and adjust `sort_order` by drag-and-drop (reorder renumbers workspace posts only and rejects archived ids).
    - Display per-platform sync status/last error and provide a "Sync now" action (`POST /admin/api/social/sync`).
    - Search archived posts by caption, platform, or date (capped result set, no pagination) and restore them into the workspace — appended at the end of the workspace order, ready to drag/pin/hide. Permanent deletion of an archived post (row + R2 thumbnail) is a separate explicit action.
- **Frontend Progressive Enhancement**:
  - Static HTML renders all three platform sections with headers, handles, Follow links, and an initial no-JS message/fallback state inside each section.
  - A small client script fetches `GET /api/social` from the configured Worker origin, hydrates up to 3 Social Post cards per non-empty platform, formats dates using `Intl.DateTimeFormat` for `ar-EG` or `en-US`, sets `dir="auto"` on captions, and leaves any empty or failed platform showing only its header and Follow button.

## Testing Decisions

- **What makes a good test here**: Tests should assert externally observable behavior—HTTP responses, D1/R2 persisted state, normalized JSON payloads, generated static HTML structure, link integrity, and DOM rendering outcomes—rather than internal helper signatures or SQL string formatting.
- **Seam 1 — Worker HTTP & Scheduled Sync Seam (Existing)**:
  - Test directly against the Worker module's `fetch` and `scheduled` entrypoints with in-memory D1/R2 test doubles and mocked outbound `fetch` responses for Meta Graph API, TikTok oEmbed, thumbnail binary downloads, and Telegram Bot API.
  - Verify: public `GET /api/social` filtering/sorting (pinned > custom order > date, max 3 per platform, hidden excluded), R2 thumbnail persistence and `/api/social/media/:id` serving, TikTok URL CRUD + date auto-extraction/editing + oEmbed resolution, hide/pin/reorder persistence across re-syncs, workspace cap enforcement (bottom non-pinned archived over 10/platform, pinned exempt, nothing deleted by sync), archived posts excluded from public feed/workspace/reorder, archive restore renumbering, stale-on-error preservation, rate-limited Telegram failure alerts, and existing brief-inbox auth/CSRF enforcement on new `/admin/api/social/*` routes.
  - Prior art: matches the existing Worker unit test suite that invokes the Worker's `fetch` handler with an in-memory D1 double and mocked `globalThis.fetch`.
- **Seam 2 — Eleventy Static Build & Output Contract Seam (Existing)**:
  - Run the static build and assert against the generated `_site/` artifacts: presence of `/social/index.html`, `/en/social/index.html`, markdown mirrors, and `sitemap.xml` entries; reciprocal `hreflang` and canonical links; valid HTML; all local `href`/`src` references resolving; nav/footer links present across pages; and static Follow/profile fallback links rendered with no JS required.
  - Prior art: matches the existing generated-site test suite using Node's test runner and `html-validate`.
- **Seam 3 — Client Feed Rendering Contract (Lightweight Extension)**:
  - If client rendering logic is structured as a pure DOM/markup builder function (or tested with a minimal DOM stub), verify `4:5` card rendering, 3-post cap, video badge applied only to video posts, Asphalt fallback on `has_media = false`, `dir="auto"` on captions, localized dates, and graceful header-only fallback on network/API failure.

## Out of Scope

- TikTok Display API OAuth flow and App Review (deferred until needed; the normalized schema and adapter structure leave room for it later).
- Interactive in-page video players, lightboxes, likes/comment counts, or third-party embed scripts (`embed.js`, Meta SDK).
- Automated Meta App creation or live Meta/TikTok token provisioning via scripts (credentials are configured manually via `wrangler secret`).
- Replacing the brief form with WhatsApp as the Primary action (tracked separately).

## Further Notes

- Meta Graph API setup assumes a Development Mode Meta App owned/administered by the same account that admins PitStop's Facebook Page and linked Instagram Professional account, using a long-lived Page Access Token stored in Worker secrets.
- Account handles in site config should be populated for Facebook (which currently links by numeric profile ID), Instagram (`@pitstop.agency.eg`), and TikTok (`@pitstopeg`).
- Existing domain docs (`GLOSSARY.md`, `PRODUCT.md`, and `docs/adr/0004-social-feed-pages-and-worker.md`) have already been updated to reflect this design.
- **Ticket 03 live findings (Dec 2026)**: TikTok oEmbed returns `400` for `/photo/` URLs but `200` for the same ID under `/video/` — photo syncs rewrite the oEmbed request path while keeping the photo permalink/media type, and strip carousel query params (`?image_index=…`). Current oEmbed responses also omit `title` and `thumbnail_url` entirely (matching TikTok's own Embed Videos docs example), so missing caption/thumbnail fall back to Microlink link-preview metadata (`api.microlink.io`: `description` as caption unless it's photo boilerplate like “34 likes, 5 comments…”, `image.url` as thumbnail), then to an empty caption / `has_media = 0` fallback card; a stored caption/thumbnail is never blanked by a failed fallback. Microlink is only called when a field is missing everywhere, which bounds cost under the 6-hour cron. Worker entrypoint exports must stay handlers-only (value exports break `wrangler dev` startup) — shared SQL lives in `worker/src/socialSql.mjs`.
- **Workspace/archive decision**: all synced posts are retained; curation works on a per-platform workspace capped at 10 non-pinned posts so drag-and-drop ordering stays manageable without pagination in either the public page or `/admin`. Excess posts are archived from the bottom of the display order after each sync (pinned exempt), remain searchable/restorable, and are excluded from the public feed; permanent deletion is manual only. `hidden` (suppressed but managed), `pinned` (promoted), and `archived` (out of the working set) are distinct editorial states.
