# 04: Meta Graph API auto-sync (Facebook & Instagram), 6-hour Cron, stale fallback, and Telegram alerts

**What to build:** The Worker automatically syncs PitStop's latest Facebook Page posts and linked Instagram Professional posts every 6 hours via the Meta Graph API (plus on-demand via a "Sync now" button in `/admin`), stores their thumbnails in Cloudflare R2, preserves existing editorial curation flags across syncs, keeps serving the last known good Social Posts if an upstream platform fetch fails, and notifies the team via a rate-limited Telegram alert when a platform sync fails.

**Blocked by:** 02 (Worker social post store, R2 media proxy, public /api/social, and /admin curation)

**Status:** ready-for-agent

- [ ] Implement Facebook Page feed sync (`FB_PAGE_ID` + `META_ACCESS_TOKEN`) and Instagram Professional media sync (`IG_USER_ID` + `META_ACCESS_TOKEN`) via Meta Graph API, normalizing captions, permalinks, publish timestamps, and video/reel flags while handling text-only Facebook posts and audio-stripped Instagram Reels cleanly (`has_media = 0`).
- [ ] Persist fetched Meta thumbnails into R2 during sync and upsert `social_posts` on `(platform, external_id)` without clobbering `is_hidden`, `is_pinned`, `is_archived`, or `sort_order`.
- [ ] Add migration `0003_add_social_archive.sql` (`is_archived` default 0) and enforce the workspace cap after each platform sync: at most 10 non-archived, non-pinned posts per platform in `/admin`; archive excess from the bottom of the current display order (pinned exempt). All posts stay retained — archiving never deletes the row or its R2 thumbnail, and syncs never prune.
- [ ] Exclude archived posts from `GET /api/social` and the `/admin` workspace list; `POST .../curation` accepts `is_archived`, and `POST .../reorder` rejects archived ids. Add archive search (by caption/platform/date, capped results, no pagination) plus restore (appended to the workspace end, then renumbered) and permanent delete (row + R2 thumbnail, explicit action only) in `/admin`.
- [ ] Add a 6-hour Cloudflare Cron Trigger (`0 */6 * * *`) invoking the Worker's `scheduled` handler to sync Facebook, Instagram, and curated TikTok sources independently so one failing platform does not block the others.
- [ ] Add a "Sync now" trigger (`POST /admin/api/social/sync`) and per-platform sync status/error readout (`social_sync_state`) in `/admin`, preserving stale cached posts on upstream failure (stale-on-error).
- [ ] Send rate-limited failure alerts via the existing Telegram bot (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) using `last_alert_at` throttling, and document Meta Development Mode secret setup (`META_ACCESS_TOKEN`, `FB_PAGE_ID`, `IG_USER_ID`) in Worker docs.
- [ ] Worker tests verify Facebook/Instagram Graph API normalization, missing-media handling, R2 thumbnail download, `scheduled` multi-platform isolation, stale-on-error preservation, rate-limited Telegram alerts, `/admin` manual sync, workspace cap enforcement (bottom non-pinned archived over 10/platform, pinned exempt, nothing deleted by sync), archived excluded from public feed/workspace/reorder, and archive restore renumbering.

## Comments

Workspace/archive decision (added before implementation): all synced posts are retained indefinitely; curation works on a per-platform workspace capped at 10 non-pinned posts so drag-and-drop ordering stays manageable without pagination. Excess posts archive from the bottom of the display order after each platform sync (pinned exempt); archived posts are searchable/restorable and excluded from the public feed; permanent deletion is manual only. See the spec's Workspace vs archive section.

Carry-over from Ticket 03 (implemented): TikTok sync already exists — `syncTikTokSource`/`syncAllTikTokSources` in `worker/src/index.mjs` (oEmbed with `/photo/`→`/video/` rewrite, Microlink metadata fallback for entries oEmbed no longer returns, R2 persistence, editorial-flag-preserving upsert via `worker/src/socialSql.mjs`, per-source `last_error`). The cron/`scheduled` handler and `POST /admin/api/social/sync` should call `syncAllTikTokSources(env)` alongside Meta syncs, platform-isolated. Note Microlink is only fetched when a TikTok post's caption/thumbnail is missing everywhere, so cron cost stays bounded; keep it that way. Worker entrypoint (`index.mjs`) must only export handlers — value exports break `wrangler dev`.
