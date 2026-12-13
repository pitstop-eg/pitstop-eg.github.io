# PitStop Brief Inbox (Cloudflare Worker)

Public endpoint: `POST /api/briefs`. Accepts `multipart/form-data` or `application/x-www-form-urlencoded`, validates PitStop brief fields (`name`, `phone`, `brand`, `lanes`, `message`, optional `budget` and `email`, plus `page`), silently drops honeypot submissions (`botcheck` / `website`), rate-limits per IP (best-effort per Worker isolate), and stores accepted briefs in Cloudflare D1 (`pitstop-briefs`).

Each stored brief triggers a Telegram notification containing the Brand, sender details, Lanes, language page, message body, and a direct link to open the brief in `/admin`. Storage runs first so a Telegram failure never fails the visitor's submission.

- Requests with `Accept: application/json` (normal `fetch` from `assets/js/form.js`) receive JSON (`{ ok: true }` or `{ ok: false, error }`).
- Plain browser form `POST`s without JavaScript receive a PitStop-styled HTML confirmation or error response in Arabic (`/ar`) or English (`/en`) with a link back to the site.

## Local development

```sh
cd worker
npx wrangler d1 migrations apply pitstop-briefs --local
npx wrangler dev   # http://localhost:8787 (dashboard at /admin)
```

Create `worker/.dev.vars` (gitignored) before starting:

```sh
ADMIN_PASSWORD=your-team-password
SESSION_SECRET=$(openssl rand -base64 32)
DEV_ORIGINS=http://localhost:8787,http://localhost:8080,http://127.0.0.1:8080
```

Optionally add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` to test Telegram alerts locally.

Run Worker unit tests from the repository root:

```sh
npm run test:worker
```

## Social posts (Our Social feed)

- `GET /api/social` — public, CORS-limited to the GitHub Pages origin (plus `DEV_ORIGINS` locally), `Cache-Control: public, max-age=60, s-maxage=300`. Returns `{ ok: true, posts: { facebook, instagram, tiktok }, platforms, last_sync_at, generated_at }` (`platforms` carries per-platform `last_success_at`/`last_error` from `social_sync_state`; each post's `thumbnail_url` is absolute on the Worker origin) with at most 3 visible posts per platform, ordered pinned first, then set `sort_order` ascending, then newest `published_at`. Hidden posts are excluded (archived posts will be too, once the workspace/archive split lands with Ticket 04).
- `GET /api/social/media/:id` — streams the post's persisted thumbnail from R2 (`MEDIA` binding) with its stored content type and `Cache-Control: public, max-age=31536000, immutable`; clean `404` when the post/object is absent.
- `GET /admin/api/social/posts` and `POST /admin/api/social/posts/:id/curation` (`{ is_hidden?, is_pinned?, sort_order? }`) — authenticated Social curation in `/admin` on its own page (`?view=social`, linked from the admin header nav next to Brief Inbox), reusing the session cookie, same-origin, and JSON content-type checks. The admin list is in global feed order (pinned, then `sort_order`, then newest) across platforms with thumbnails and Pin/Hide toggles; `POST /admin/api/social/posts/reorder` (`{ ids: [...] }`) assigns sequential `sort_order` 0..n-1 from drag-and-drop (grip-initiated drag or ↑/↓ buttons, clamped to the pinned/feed band, editorial flags preserved) — there is no numeric sort-order input in the UI anymore. TikTok source controls (sync, publish-date editor collapsed behind “Edit date”, remove) are merged into the matching post’s row — a source and its post are the same underlying post — matched client-side by permalink or numeric post ID; sources with no synced post yet (failed first sync) appear in a separate “not yet synced” list below. Adding a TikTok post happens in a modal `<dialog>` opened from the Social Posts header (“Add TikTok post”, next to “Sync all TikTok”). Planned with Ticket 04 (Meta sync): the admin list becomes a **workspace** capped at 10 non-pinned posts per platform — every synced post is retained, but excess posts are archived from the bottom of the display order after each sync (pinned exempt; searchable and restorable; excluded from the public feed; nothing is deleted by syncs), `is_archived` joins the preserved editorial flags, and reorder accepts workspace posts only. No pagination in either surface.
- TikTok curation in `/admin` (`/admin/api/social/tiktok/*`): `GET` lists curated URLs; `POST` adds one (optionally with `published_at`), auto-extracting the publish date from numeric video/photo IDs (upper 32 bits) and falling back to now, then resolving it via TikTok oEmbed (`title` → caption, `thumbnail_url` → R2-persisted thumbnail keyed deterministically `tiktok-<id>.<ext>`, `/photo/` URLs classified as photo posts, never video; TikTok oEmbed rejects `/photo/` URLs with 400, so photo posts are resolved via the same ID under `/video/` while keeping the photo permalink/type — and since current oEmbed responses omit `title`/`thumbnail_url` entirely, missing fields fall back to Microlink link-preview metadata (`api.microlink.io`: description as caption unless it's photo boilerplate like “34 likes, 5 comments…”, `image.url` as thumbnail), and only if that also fails do they degrade to an empty caption / `has_media = 0` fallback card rather than a sync failure) and upserting `social_posts` without overwriting `is_hidden`/`is_pinned`/`sort_order`. `POST /:id` edits the publish date (persisted on the source and post, so re-syncs keep it), `POST /:id/sync` and `POST /sync` re-sync one/all, and `DELETE /:id` removes the source, its post, and the R2 thumbnail. oEmbed failures are stored per-source in `last_error`, surfaced in `/admin`, and never delete the previously synced post; a failed thumbnail download retains the previous R2 thumbnail or falls back to `has_media = 0`.

One-time R2 + schema setup:

```sh
cd worker
npx wrangler r2 bucket create pitstop-social-media   # binding MEDIA in wrangler.toml
npx wrangler d1 migrations apply pitstop-briefs --remote   # applies 0002_create_social.sql
```

Migration `0002_create_social.sql` adds `social_posts` (unique on `platform, external_id`), `tiktok_sources`, and `social_sync_state` alongside `briefs`. A follow-up migration in Ticket 04 adds `social_posts.is_archived` for the workspace/archive split described above. TikTok oEmbed sync is implemented as described above; Meta Graph API sync and the 6-hour cron follow in a later ticket and upsert into these tables without overwriting editorial flags (the cron will reuse `syncAllTikTokSources`; Microlink is only called when a post's caption/thumbnail is missing everywhere, bounding fallback calls).

## First deploy

1. Create the D1 database and put its returned `database_id` into `worker/wrangler.toml`:

   ```sh
   cd worker
   npx wrangler d1 create pitstop-briefs
   ```

2. Set the Cloudflare Worker URL in `_data/buildConfig.js` (`WORKER_ORIGIN`) to your `https://pitstop-inbox.<your-subdomain>.workers.dev` URL (or custom domain later).
3. Add repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in GitHub Settings.
4. Set the Worker secrets:

   ```sh
   cd worker
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   ```

   Do not set `DEV_ORIGINS` in production.

   Optionally set `DASHBOARD_ORIGIN` (for example `https://pitstop-inbox.<your-subdomain>.workers.dev`, or a custom domain) as a Worker variable in `wrangler.toml` or the dashboard. Login and admin mutations only accept that exact origin (plus `DEV_ORIGINS` locally), and Telegram links use it. When unset, the Worker uses the request URL's origin.

5. Push to `main`. `.github/workflows/worker.yml` runs `npm run test:worker`, applies remote D1 migrations, and deploys the Worker.
