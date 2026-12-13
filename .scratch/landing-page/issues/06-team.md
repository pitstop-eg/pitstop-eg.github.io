# 06: Team section

**What to build:** Three specific people instead of an anonymous agency, in both language files. Each card carries a square photo slot that falls back to a brand-coloured initial tile, the person's name, role, a one-line bio slot, and their optional links: Bassam Tarek (Web Developer — portfolio and Instagram), Mohamed Tarek (Ads Specialist — Instagram), Mahmoud (Graphic Designer — Instagram). The section ships complete with tiles and no bios, so photos and bios can drop in later without touching layout.

**Blocked by:** 01, 02, 03

**Status:** resolved

- [x] Three cards appear on both pages with correct names, roles, and links, opening in a new tab with safe rel attributes.
- [x] A missing photo renders the initial tile — no broken image, no empty box, no layout shift.
- [x] Adding a photo or a bio later is a content edit only.
- [x] Cards stay readable at 320px wide and align in both directions.

## Comments

The `#team` anchor now has a target on both pages: three `<article class="team-card">` in a `.team-grid`, reusing the lanes/pit-stages grid pattern (`repeat(auto-fit, minmax(14rem, 1fr))`), so the cards stack at 320px and sit three-across from 768px up with no new breakpoint.

Each card is a `.team-avatar` square, name, role, and a `.team-links` row. The tile is a red square with the person's initial in white, sized `min(100%, 9rem)` so it stays square and centered in the card at every width.

The grid stacks to one column and switches to three at the existing `48rem` breakpoint rather than using `auto-fit` like Lanes: three people in a `minmax(14rem, 1fr)` auto-fit grid go four-across around 800px and orphan the third card, and capping the width to prevent that broke alignment with the rest of the page.

Adding content later is markup only:

- Photo: drop `<img src="…" alt="">` into `.team-avatar`. It is absolutely positioned over the tile, so the initial is covered and the layout does not move.
- Bio: add a plain `<p>` after `.team-role`. `.team-card p` already carries the muted small-text style.

The initial sits in its own `aria-hidden="true"` span rather than on the tile, so a future `<img alt>` inside the tile is still announced.

Open items, not owned here:

- The Instagram hrefs are `#` placeholders, same unfinished item and same behaviour as the footer's social links. The ticket's "correct links" box is ticked for structure, names, and roles; the real profile URLs still need supplying. A TODO comment sits above the section in both files. Placeholders deliberately carry no `target="_blank"`, since that combination opens a blank tab and jumps to the top of the page.
- Bassam's portfolio link is real (`https://bassamalaraby.me`, verified 200) and is the only live link on the section.
- Bios are absent by design, per the spec's open items. Roles are written in each page's own voice, not translated: Arabic uses مطور ويب / متخصص إعلانات / مصمم جرافيك, and the names are transliterated (بسام طارق, محمد طارق, محمود) rather than left in Latin script.
