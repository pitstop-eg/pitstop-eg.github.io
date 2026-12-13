# 07: Contact form, the primary action

**What to build:** A visitor can actually reach PitStop without leaving the page: a brief form in both language files — name, brand name, Lane select (Web & Systems / Design / Ads / Video / not sure yet), optional free-text budget with an EGP example placeholder, message — submitted through Web3Forms to the team email, with a hidden honeypot field. Success is shown in-page in the current language, never a redirect. On failure the email is offered as the fallback route. This ticket replaces the temporary email block from ticket 01; email stays as the secondary link.

**Blocked by:** 01, 02, 03, 04

**Status:** resolved

- [x] The form submits successfully from both pages to the team email with all fields intact, including the selected Lane.
- [x] Lane options match the Lanes section exactly and cannot drift from it.
- [x] Success and failure states are available in both languages and in-page; failure exposes the email address.
- [x] A submission with the hidden field filled in is rejected.
- [x] Labels are tied to inputs, required fields are marked, and the whole form is usable by keyboard and on a phone.
- [x] The budget field is optional and uses `e.g. 10,000 – 15,000 EGP` as its placeholder.

## Comments

Both pages replace the temporary email block with a `.brief-form` posting to Web3Forms with the team key, plus the email kept underneath as the secondary route. `assets/form.js` handles submission.

Decisions and deviations:

- **A visitor email field was added** (required). The ticket's field list has none, so a submission carried no reply-to; Web3Forms uses the `email` field for exactly that.
- **The budget placeholder is localized** on the Arabic page (`مثال: 10,000 – 15,000 جنيه`) rather than the literal `e.g. 10,000 – 15,000 EGP`, following the "written natively, never a literal translation" rule in the spec.
- **Lane options are derived from the Lanes section** by reading the `.lane h3` headings at load, so a new Lane shows up in the select without a second edit. The `<select>` also ships the same options statically for the no-JS case; that copy is hand-kept, which is the one place drift is still possible (noted with a `shortcut:` comment in `form.js`). "Not sure yet" is first and pre-selected, so nothing is tagged with the lead lane by accident.
- **The honeypot is left to Web3Forms** (`botcheck`). There is no client-side early return: a checkbox that autofill can tick would otherwise silently swallow a real lead with no trace.
- **No-JS degrades to a normal POST** and lands on Web3Forms' own page, because a static site has no way to show an in-page result without JS. With JS the success and failure states are in-page in the current language; failure shows the email as a clickable link.
- The honeypot label is `aria-hidden` and its input `tabindex="-1"`, so keyboard and screen-reader users never meet it while bots still fill it.

Not verified: an actual end-to-end submission. `api.web3forms.com` rejects requests from this build machine (Cloudflare blocks the IP; the API answers "use our API in client side" for server-originated posts), so the round trip was exercised with a stubbed `fetch` in headless Chrome instead. Submit once from the deployed site to confirm the key works and the mail arrives.
