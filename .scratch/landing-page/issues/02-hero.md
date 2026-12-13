# 02: Hero

**What to build:** The first screen sells the offer. A localized Egyptian-colloquial H1 does the work, with the untranslated English tagline lockup beneath it — small caps, checkered block — plus one supporting line and the primary button with a quiet "or email us" secondary link. The checkered motif and the red/asphalt treatment are decided and applied here, and nowhere else on the page.

**Blocked by:** 01

**Status:** ready-for-agent

- [x] The H1 states who the page is for and what they get, in professional Egyptian colloquial.
- [x] "Every brand deserves a pit stop." appears untranslated, as a brand mark, and is clearly not the H1.
- [x] The primary button reaches the contact route; the email link is visibly secondary.
- [x] No list of services appears in the hero.
- [x] The hero holds at 320px wide without horizontal scroll or clipped text.

## Comments

The hero is now its own `<section class="hero">` on asphalt with the H1, the untranslated tagline lockup (checkered block + small caps, `dir="ltr"` `lang="en"` inside the RTL page), one supporting line, and the primary button with a quiet "or email us" link.

Decisions made here, for the tickets that follow:

- The checkered motif appears twice, both as full-width finish strips: one closing the hero on its bottom edge, one opening the footer on its top edge. The hero's tagline also carries a small red checker block. Paper-white squares, since the backdrop under both strips is asphalt. The draft strip's old position under the header is gone.
- The supporting line deliberately avoids naming services, and was rewritten off the Pit Stop copy so it does not pre-empt section 4.
- The email address now appears three times (hero, contact placeholder, footer). Ticket 07 should decide whether the hero keeps its quiet link once the form exists.
- The secondary link points at the same `mailto:` as the temporary contact block until ticket 07 replaces that block with the form.

