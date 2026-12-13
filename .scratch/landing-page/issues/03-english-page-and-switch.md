# 03: English page and language switch

**What to build:** The English site exists at `/en/` as its own indexed page: the same header, hero, and footer as the Arabic page, natively written in English — same claims and structure, not a translation — with LTR direction. Both pages share one stylesheet. The switch reads `EN` on the Arabic page and `العربية` on the English page, and is a plain link to the equivalent URL. Reciprocal `hreflang` and canonical tags point at the two real URLs, as recorded in ADR-0001.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [x] `/en/` renders the header, hero, and footer in English, LTR, using the shared stylesheet.
- [x] The English copy reads natively and keeps the Arabic page's personality; no line is a literal translation.
- [x] The switch links to the equivalent page in both directions and is reachable by keyboard.
- [x] `hreflang` and canonical tags are reciprocal and use the live github.io URLs.
- [x] Nothing appears in the wrong direction on either page.

## Comments

`en/index.html` is a hand-maintained copy of the Arabic page: same sections, same IDs, same shell, English copy written from the offer rather than from the Arabic sentences. `lang="en" dir="ltr"` on the root. It links the shared `style.css` and the same logo, so there is still one stylesheet for both pages.

The H1 deliberately breaks the Arabic sentence shape. The first draft was a clause-for-clause rendering of it and read like a translation, so it was rewritten around a different claim ("Stop being the best-kept secret in your market") with a supporting line that carries the promise instead of restating the Arabic one.

The switch is a plain `<a>` in the header and footer of both pages — `EN` pointing at `en/` from the Arabic page, `العربية` pointing at `../` from the English one — with `lang`/`hreflang` set to the target language. Relative hrefs, and the brand links were switched from `/` to `./` on both pages, so the pages also work opened straight off disk.

Both pages carry the same reciprocal pair, pointing at the live URLs:

```
<link rel="canonical" href="https://pitstop-eg.github.io/">
<link rel="alternate" hreflang="ar" href="https://pitstop-eg.github.io/">
<link rel="alternate" hreflang="en" href="https://pitstop-eg.github.io/en/">
```

Decisions and loose ends:

- One style rule was added: `html[lang="en"] .hero h1 { max-width: 24ch; }`. The shared `18ch` measure is tuned to Cairo Arabic; on the Latin face it hyphen-broke "best-kept" and left a three-word rag. The switch itself needed no new styling — it joined the existing `.site-nav a, .social a` selector instead of duplicating their colour and weight.
- Titles and descriptions on `/en/` are written, not translated, but they are placeholders for ticket 08, which owns metadata for both pages. No Open Graph, favicon, or `x-default` here.
- The English page inherits the Arabic page's unfinished bits on purpose: `#lanes`, `#pit-stop`, `#team` have no targets until 04/05/06, the social links are still `#`, and the contact block is still the temporary email route until 07. Those tickets now have to touch two files, which is the accepted cost in ADR-0001.
- The `TODO(ticket 08)` comment above the social links was copied over from the Arabic page and is wrong in both: 08 owns metadata, not the profile URLs. Whoever supplies the real URLs should fix that comment rather than trusting it.
