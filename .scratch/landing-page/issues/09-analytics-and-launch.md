# 09: Analytics and launch check

**What to build:** The page is ready to be seen by strangers. Cookieless Cloudflare Web Analytics is installed on both pages, and the whole thing is audited end to end: dead draft CSS and markup deleted, mobile and desktop widths checked, focus states and keyboard order verified, and the two language files compared for identical structure and section IDs so that `#pit-stop` and the other anchors resolve in either language.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08

**Status:** resolved

- [x] Cloudflare Web Analytics loads once per page and reports visits without a consent prompt.
- [x] No unused draft styles or leftover placeholder copy remain in the served files.
- [x] Every section reads correctly at 320px, 768px, and desktop widths, in both directions.
- [x] Tab order follows visual order, every interactive element has a visible focus state, and the language switch and form are reachable.
- [x] Both language files expose the same section IDs, and every header anchor works from either page.
