# 05: Live /api/social card hydration, 4:5 PitStop card styling, and responsive mobile/desktop grid

**What to build:** When visitors open `/social/` or `/en/social/`, a lightweight client script fetches `GET /api/social` and renders up to 3 PitStop-styled Social Post preview cards plus a fourth "See more on [Platform]" card inside each platform section. Cards follow PitStop's flat visual language (`0` radius, no `box-shadow`, `3px` Pit Red top rule extending on hover/focus, `6% → 12%` red tint), display a `4:5` thumbnail (or branded Asphalt fallback tile when media is unavailable), show a video badge only on video posts, clamp captions to 3 lines at `1rem` with `dir="auto"`, format dates per locale, scroll horizontally on mobile (`<48rem`), arrange as a `2×2` grid on tablet/desktop (`>=48rem`), and fall back cleanly to header + Follow button only when a platform is empty or unreachable.

**Blocked by:**
- 01 (Bilingual /social/ and /en/social/ shell, shared layout, and navigation)
- 02 (Worker social post store, R2 media proxy, public /api/social, and /admin curation)

**Status:** ready-for-agent

- [ ] Hydrate `/social/` and `/en/social/` from the configured Worker's `GET /api/social` endpoint and render up to 3 Social Post cards + 1 "See more on [Platform]" card per non-empty platform, leaving empty or failed platforms with header and Follow button only.
- [ ] Render each Social Post card as an accessible external anchor (`target="_blank" rel="noopener noreferrer"`) with `4:5` `object-fit: cover` thumbnail (or branded Asphalt `#0A0F15` fallback tile when `has_media` is false), video indicator badge on video posts only, 3-line clamped `1rem` caption (`dir="auto"`), localized date (`ar-EG` / `en-US`), and platform icon.
- [ ] Implement PitStop card and layout CSS strictly matching `DESIGN.md` (`0` card radius, no `box-shadow`, `3px` Pit Red top rule, `6% → 12%` red tint, horizontal snap scroll below `48rem`, `2×2` grid at `>=48rem`, `3px` visible focus outlines, and RTL/LTR symmetry down to `320px`).
- [ ] Add client rendering contract tests covering `4:5` cards, `3 + See more` cap, video-only badge, Asphalt fallback, `dir="auto"`, localized dates, and empty/error header-only fallback, and verify the full Eleventy build and test suite pass.
