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
