# Standalone Cloudflare Worker and D1 database for the PitStop brief inbox

PitStop runs its own isolated contact backend inside `worker/` (Cloudflare Worker, `pitstop-briefs` D1 database, team Telegram notification, and a PitStop-branded `/admin` dashboard) rather than sharing the personal `portfolio` Worker at `hub.bassamalaraby.me`.

A shared backend would mix personal portfolio inquiries with agency briefs, require multi-tenant isolation in a personal repo, and expose personal messages if shared with the three-person PitStop team. Isolating PitStop's backend also lets the D1 schema (`briefs`) model PitStop's exact brief fields (`phone`, `brand`, `lanes`, optional `email` and `budget`, and language `page`) instead of forcing them into a generic `messages` table.
