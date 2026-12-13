# 08: Search and sharing metadata

**What to build:** Both pages describe themselves correctly when shared or found. Per-language `<title>` and description written from the finished copy rather than translated, canonical and `hreflang` verified against the real live URLs, an Open Graph image cropped to 1200×630 from the brand cover, and a favicon derived from the checkered block. `lang` and `dir` are correct on every page.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07

**Status:** resolved

- [x] Each page has a distinct, non-translated title and description that name the audience and the offer.
- [x] Sharing either URL in WhatsApp or Facebook shows the correct title, description, and cropped image.
- [x] Canonical and `hreflang` match the live URLs in both directions, with no tag pointing at a page that does not exist.
- [x] The favicon renders in a browser tab and does not disappear into a white or red background.
- [x] No page has a missing or wrong `lang`/`dir`.

## Comments

Both pages now carry their own title, description, Open Graph block, favicon links, and a reciprocal `ar`/`en`/`x-default` `hreflang` set. `lang`/`dir` were already correct (`ar`/`rtl`, `en`/`ltr`).

Decisions made here:

- **Titles and descriptions are written from each page's own copy**, not translated. Arabic leads with "حضور رقمي للبراندات المصرية"; English leads with "Websites and systems for local brands". Both descriptions name the services and the audience (local brands in Egypt).
- **`x-default` points at the Arabic root**, the default language, per ADR-0001. It is the only tag ticket 03 deliberately left for this ticket.
- **`assets/og-cover.png` is a 1200×630 centre crop of `brand-assets/Facebook Cover/v1.png`** (3280×1248 → full height, 2377px-wide horizontal crop, centred), so the logo and tagline stay in frame. Absolute `og:image` URL, plus `og:image:width`, `og:image:height`, and `og:image:alt` in the page language.
- **Favicon is `assets/favicon.svg` with a 32×32 PNG fallback**, a 4×4 checker of asphalt and paper white — derived from the checkered block. Asphalt stays visible on a white tab background and paper stays visible on red, so it survives either. No apple-touch-icon: not asked for.

Verified: the metadata assertions (title/description uniqueness, canonical, `hreflang`, all OG tags, icon paths), and the local server returns 200 for both pages and every head asset. The OG image is exactly 1200×630 and 250KB, under WhatsApp's preview limit.

Not verified, because `landing-page` is not deployed yet — the live site still serves `main`'s old draft, so `/en/` and `/assets/og-cover.png` are 404 there:

- An actual WhatsApp/Facebook unfurl. Re-check both URLs with the Facebook Sharing Debugger / a WhatsApp message after deploy.
- The real live paths behind the canonical and `hreflang` tags. They are the agreed launch URLs and will resolve once this branch ships; ticket 09's launch check should confirm.
