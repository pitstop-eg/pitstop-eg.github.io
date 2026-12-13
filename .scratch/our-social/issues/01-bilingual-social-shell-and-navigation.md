# 01: Bilingual /social/ and /en/social/ shell, shared layout, and navigation

**What to build:** Visitors on both the Arabic and English PitStop sites can navigate to a dedicated "Our Social" page (`/social/` in Arabic RTL and `/en/social/` in English LTR), see PitStop's three social channels (Facebook, Instagram, TikTok) with their icons, handles, Follow links, and a no-JS fallback notice, and jump back to the homepage Primary action from a closing Asphalt CTA band. Behind the scenes, the shared page shell (document head, sticky header, footer, and scripts) is refactored into a reusable Eleventy layout so the homepage and social pages share one source of truth without duplicating chrome, and social account handles are configurable alongside the existing profile URLs in site configuration and PagesCMS.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] Refactor the shared HTML shell (`<head>`, sticky header, footer, scripts) into a reusable Eleventy layout without altering the rendered homepage (`/`, `/en/`) structure or existing section IDs.
- [x] Publish `/social/` (Arabic, RTL) and `/en/social/` (English, LTR) along with their markdown mirrors, reciprocal `hreflang` and canonical tags, language switch links between the two routes, structured metadata, and `sitemap.xml` entries.
- [x] Add an "Our Social" navigation link to the main header and footer in both locales, and add configurable account handles for Facebook, Instagram, and TikTok in site settings and PagesCMS schema.
- [x] Render the page bands following PitStop's design system: Asphalt hero (`#0A0F15`), three Paper platform sections (`#F1EEEB`, ordered Facebook → Instagram → TikTok) with `1px` dividers, platform icon, handle, Follow button, and a meaningful no-JS fallback state, followed by an Asphalt Primary action CTA band with the checkered flag strip linking to the homepage brief section.
- [x] Full static build and generated-site test suite pass, including valid HTML, resolved local references, and verified `/social/` and `/en/social/` outputs.

## Comments

Implemented: shared shell extracted to `_includes/layout.njk` (homepage rendered output unchanged except the two new Our Social links — verified by diff against pre-change build); `/social/` + `/en/social/` with markdown mirrors (`social/index.md`, `en/social/index.md`), reciprocal hreflang/canonical, JSON-LD, sitemap entries; header + footer Our Social links in both locales; handles in `_data/site.json` (`social.facebookHandle|instagramHandle|tiktokHandle`) and PagesCMS; Asphalt hero, three Paper platform sections (Facebook → Instagram → TikTok, 1px dividers, icon + handle + Follow + no-JS notice inside `data-social-platform` containers left for ticket 05 hydration), closing Asphalt CTA band with flag strip to `/#contact` / `/en/#contact`. Facebook handle is the placeholder display name `PitStop` (profile links by numeric ID) — editable in PagesCMS. Full suite: 30/30 pass.
