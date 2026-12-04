# PitStop — Landing Page

Static, bilingual landing page for **PitStop**, a digital-presence agency for local brands in Egypt. Hosted on GitHub Pages at `pitstop-eg.github.io`.

- `/` — Arabic (`_site/index.html`, built from `index.njk` + `_data/ar.json`)
- `/en/` — English (`_site/en/index.html`, built from `en/index.njk` + `_data/en.json`)
- `/404.html` — custom 404, Arabic by default with an inline English switch on `/en/` paths

## Stack

Built with **Eleventy (11ty)** into `_site/` (gitignored) and deployed via GitHub Actions. No client framework, plain CSS (`style.css`), and vanilla JS (`assets/js/`).

- **CMS**: [PagesCMS](https://pagescms.org) configured via `.pages.yml`, editing `_data/site.json`, `_data/ar.json`, and `_data/en.json`.
- **Fonts & icons**: Google Fonts (Cairo) + Remixicon via CDN.
- **Brief inbox**: Cloudflare Worker + D1 (`worker/`) receiving `POST /api/briefs` (`assets/js/form.js` handles `FormData` fetch + status message, with HTML fallback when JavaScript is disabled). See `worker/README.md`.
- **Mobile menu**: `assets/js/menu.js`.
- **Analytics**: cookieless Cloudflare Web Analytics beacon (no consent prompt).

## Development

```sh
npm install     # first time only
npm run dev     # http://localhost:8080 (form posts to http://localhost:8787/api/briefs)
npm test        # build _site/ and run generated-site + worker tests
npm run build   # one-time build to _site/
```

Eleventy generates `index.md`, `en/index.md`, and `sitemap.xml` directly from `_data/*.json`, keeping both languages and agent mirrors in sync.

When `.well-known/agent-skills/pitstop-site-guide.md` changes, recompute its `sha256` digest in `.well-known/agent-skills/index.json` (`npm test` verifies this automatically).

## Repo conventions

- **Issues**: local markdown under `.scratch/<feature-slug>/` (gitignored). See `docs/agents/issue-tracker.md`.
- **Domain language**: `GLOSSARY.md`; architecture decisions in `docs/adr/`.
- **Design rules** (color, type, layout): `DESIGN.md`.
