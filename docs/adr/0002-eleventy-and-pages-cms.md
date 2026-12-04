# Move to Eleventy and PagesCMS while keeping separate `/` and `/en/` URLs

`ADR-0001` accepted hand-duplicating `/index.html` and `/en/index.html` with no build step until a third page or shared layout change appeared. Adopting PagesCMS requires editing structured data (`_data/site.json`, `_data/ar.json`, `_data/en.json`) rather than raw HTML, so we replace manual page duplication with **Eleventy (11ty)** built and deployed via GitHub Actions.

The two-URL bilingual architecture from `ADR-0001` stays intact: `/` (Arabic, RTL) and `/en/` (English, LTR) remain separately indexed HTML pages with reciprocal `hreflang` tags and identical section IDs. Eleventy also generates `index.md`, `en/index.md`, and `sitemap.xml` from the same data files so agent mirrors and SEO metadata cannot drift when content is edited in PagesCMS.
