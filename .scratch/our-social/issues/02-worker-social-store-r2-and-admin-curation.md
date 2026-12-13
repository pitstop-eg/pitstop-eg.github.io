# 02: Worker social post store, R2 media proxy, public /api/social, and /admin curation

**What to build:** The existing Cloudflare Worker stores normalized Social Posts across Facebook, Instagram, and TikTok in the existing D1 database, serves persisted thumbnail images from Cloudflare R2 so CDN links never expire, exposes a public `GET /api/social` endpoint returning up to three curated posts per platform, and adds Social curation controls inside the existing authenticated `/admin` dashboard so the team can hide, unhide, pin, and reorder posts across all three platforms.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] Add D1 database migrations for `social_posts`, `tiktok_sources`, and `social_sync_state` alongside the existing briefs schema, and configure the Cloudflare R2 media bucket binding and setup instructions.
- [x] Expose `GET /api/social` with allowed CORS origins and short edge/browser cache headers, returning normalized data grouped by `facebook`, `instagram`, and `tiktok` (max 3 visible posts per platform ordered by pinned first, then custom `sort_order`, then newest `published_at`, excluding hidden posts).
- [x] Expose `GET /api/social/media/:id` to stream persisted thumbnails from R2 with appropriate content-type and long-lived immutable cache headers, returning a clean 404 when absent.
- [x] Extend the authenticated `/admin` UI and `/admin/api/social/*` endpoints (reusing existing session auth, origin checks, and CSRF protections) to list Social Posts by platform and toggle `hide/unhide`, `pin/unpin`, and `sort_order`.
- [x] Worker test suite verifies D1 schema operations, R2 media serving, `/api/social` ordering/filtering/CORS, and authenticated vs unauthenticated `/admin/api/social/*` behavior.

## Comments

Implemented: migration `0002_create_social.sql` (`social_posts` unique on `(platform, external_id)` with platform CHECK, `tiktok_sources`, `social_sync_state`; verified against SQLite); R2 binding `MEDIA` → `pitstop-social-media` in `wrangler.toml` (`/api/*` already routes first, covering `/api/social/*`) plus setup instructions in `worker/README.md`. `GET /api/social` returns `{ posts: {facebook,instagram,tiktok}, last_sync_at, generated_at }`, CORS from existing allowed+dev origins, `Cache-Control: public, max-age=60, s-maxage=300`, max 3/platform ordered pinned > set `sort_order` > newest `published_at`, hidden excluded, booleans normalized and `thumbnail_url` only when `has_media` + persisted key. `GET /api/social/media/:id` resolves the post's `thumbnail_key` in D1, streams from R2 with stored content-type + immutable cache, clean 404 for absent post/object/key and traversal ids. Admin: `GET /admin/api/social/posts` (all incl. hidden, optional `?platform=`) and `POST /admin/api/social/posts/:id/curation` (`is_hidden`/`is_pinned`/`sort_order`, `null` clears sort) behind existing session + same-origin/JSON CSRF checks; Social section in `admin.html` with Hide/Unhide, Pin/Unpin, and sort_order controls loaded with the inbox. Full suite 37/37 pass. Platform sync (Meta/TikTok/cron) intentionally left to tickets 03–04.
