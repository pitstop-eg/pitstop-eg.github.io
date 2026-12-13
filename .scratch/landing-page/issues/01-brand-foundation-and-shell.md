# 01: Brand foundation and page shell

**What to build:** The Arabic page stops looking like a draft and starts looking like PitStop. The navy/blue draft palette is replaced by the brand tokens — racing red `#D81316`, pit yellow `#FDBC07`, asphalt `#0A0F15`, paper white `#F1EEEB` — with a temporary Arabic typeface in place of the final font. The logo is copied out of the git-ignored stash into the served tree and used in the header. The header and footer are rebuilt: logo, three anchors (Lanes, The Pit Stop, Team), primary button, and a footer with logo, public email, and the Instagram, Facebook, and TikTok links. The draft's three-service section is removed; the draft email contact block stays as a temporary route until ticket 07 replaces it.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] No trace of the old navy/blue palette remains in the served CSS; brand tokens drive every colour, including hover and focus states.
- [x] Text on red and on asphalt meets contrast requirements; yellow is used only where it stays readable.
- [x] The Arabic page renders RTL in the temporary typeface and stays readable at 320px wide.
- [ ] Header and footer are present with working anchors and real social links.
- [x] Old service cards are gone; a temporary email contact route still exists.

## Comments

Built the shell with the brand tokens (`--red`, `--red-deep`, `--yellow`, `--asphalt`, `--track`, `--paper`), Cairo as the temporary Arabic face, and the trimmed white logo at `assets/logo-white.png`. Header carries logo, three anchors, and the CTA; footer carries logo, email, socials, and copyright.

Left open deliberately:

- The three anchors (`#lanes`, `#pit-stop`, `#team`) have no targets yet — tickets 04, 05, and 06 own those sections, so "working anchors" completes there.
- Social links are `#` placeholders (chosen at build time); the real profile URLs still need to be supplied, and ticket 08's launch audit should treat them as unfinished.

Deferred or decided here, for the tickets that follow:

- The language switch (spec §1 and §7) is not in this shell; ticket 03 owns it and adds it to both header and footer.
- The draft `prefers-color-scheme: dark` block is deleted. The brand palette is a fixed light-page/dark-shell design and the guide defines no dark variant; adding one is a new decision, not a port.
- The hero keeps its draft copy until ticket 02 rewrites it, including the supporting line that still lists the three deliverables. Ticket 02 must not mistake that line for a kept service list.
- One checkered strip survives, under the header. Ticket 02 decides the motif and whether it stays.
