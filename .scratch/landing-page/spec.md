# PitStop landing page — spec

## Purpose

Turn a small or medium local brand with a weak digital presence into a form submission. One primary action, seven sections, no proof section until there is proof.

## Audience and offer

Small and medium Egyptian brands that already sell something but have no serious digital presence. PitStop is three people: web development is the core, graphic design, Meta ads, and short-form video are real but secondary lanes.

## Global decisions

- **Languages**: Arabic at `/` (default, RTL), English at `/en/` (LTR). Two hand-maintained HTML files, shared `style.css`, reciprocal `hreflang` and canonical tags, switch is a plain link. See `docs/adr/0001-two-page-language-architecture.md`.
- **Voice**: professional Egyptian colloquial Arabic — direct, confident, approachable. English is written natively with the same personality, never a literal translation.
- **Tagline**: "Every brand deserves a pit stop." stays in English in both versions, as a brand mark. It is not the H1.
- **Primary action**: the brief form. It becomes WhatsApp once a business number exists; the form then stays as secondary.
- **Palette**: racing red `#D81316` primary, pit yellow `#FDBC07` accent, asphalt `#0A0F15` / carbon / track grey for neutrals, paper white `#F1EEEB` base.
- **Type**: still open. Cairo is the Arabic candidate; the logo keeps the Grid Sans wordmark and is never re-typeset.
- **No** work/portfolio, pricing, FAQ, or testimonials at launch.

## Sections, in order

### 1. Header

Sticky or static; decides on scroll behavior at build time.

- PitStop logo (white version on dark header, black/red version on light).
- Three anchors: Lanes, The Pit Stop, Team.
- Language switch: `EN` on the Arabic page, `العربية` on the English page, linking to the equivalent URL.
- Primary button that jumps to the form.

### 2. Hero

Purpose: state who this is for and what they get, in one screen, then push to the form.

- Localized H1 that does the selling.
- English tagline lockup underneath: small caps, checkered block, untranslated.
- One supporting line — no list of services here.
- Primary button plus a quiet "or email us" secondary link.
- Racing-red and asphalt treatment; the checkered strip from the draft is a candidate motif.

### 3. Lanes

Purpose: show breadth honestly, with web leading.

Four cards, unequal weight — Web & Systems roughly twice the area of the other three.

- **Web & Systems**: Landing Pages, Multi-page Websites, Custom Systems.
- **Design**: Visual Identity, Social Media Design, Print Design.
- **Ads**: Meta Ads.
- **Video**: Short-form Videos & Reels.

Only named services may appear. Room is left for future lanes without a redesign.

### 4. The Pit Stop

Purpose: remove uncertainty about working with a new, small agency. The only section that plays the racing metaphor literally.

Four stages, each one line of what the brand gets:

1. **Diagnose** — understand the brand, the goal, the gap.
2. **Plan** — scope, direction, and what success looks like.
3. **Build** — work in visible checkpoints, not a black box.
4. **Launch** — handover, and support through go-live.

### 5. Team

Purpose: make three strangers feel like three specific people.

Three cards: photo (square, falls back to a brand-colored initial tile), name, role, one-line bio, optional links. Bios are pending and must be short enough to fit one line plus one supporting sentence.

- Bassam Tarek — Web Developer — `bassamalaraby.me`, Instagram.
- Mohamed Tarek — Ads Specialist — Instagram.
- Mahmoud — Graphic Designer — Instagram.

### 6. Contact

Purpose: the primary action, with no friction.

- Fields: name, brand name, lane (select: Web & Systems / Design / Ads / Video / not sure yet), budget (optional free text, placeholder `e.g. 10,000 – 15,000 EGP`), message.
- Web3Forms endpoint, submitting to `pitstop.agency.eg@gmail.com`; hidden honeypot field.
- In-page success message in the current language, no redirect. On failure, the email address is shown as the fallback.
- Email shown as the secondary route.

### 7. Footer

- Logo, email, copyright.
- Social links: Instagram, Facebook, TikTok.
- Language link.

## Constraints

- Static GitHub Pages, no build step, no backend. Cloudflare Web Analytics, cookieless, no consent banner.
- Launch URL is `https://pitstop-eg.github.io/` until a custom domain is bought; moving is a four-line change plus a redirect.
- Brand assets live in a git-ignored `brand-assets/` stash; anything used must be copied into the served tree.

## Open items (owner: team)

- Team bios.
- Real team photos.
- Web3Forms access key generated with the team email.
- Final font choice for Arabic and Latin.
- Optional per-person professional links.
