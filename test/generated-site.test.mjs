import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { HtmlValidate } from "html-validate";
import { LANE_LABELS } from "../worker/src/index.mjs";

const root = new URL("../", import.meta.url);
const site = new URL("../_site/", import.meta.url);
const read = (file) => readFileSync(new URL(file, site), "utf8");
const exists = (file) => existsSync(new URL(file, site));

const generatedPages = () =>
  readdirSync(site, { recursive: true }).filter((entry) => entry.endsWith(".html")).sort();

const localRefs = (html) =>
  [...html.matchAll(/(?:href|src)="([^"]*)"/g)]
    .map((match) => match[1])
    .filter((url) => url && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(url));

const resolveRef = (page, url) => {
  const ref = url.split(/[?#]/)[0];
  if (!ref) return page;
  const base = ref.startsWith("/") ? ref.slice(1) : path.posix.join(path.posix.dirname(page), ref);
  const target = ref.endsWith("/") ? `${base}index.html` : path.posix.normalize(base);
  return target.replace(/^\.\//, "");
};

const htmlValidate = new HtmlValidate({
  extends: ["html-validate:recommended"],
  rules: {
    "heading-level": "off",
    "hidden-focusable": "off",
    "no-inline-style": "off",
    "no-raw-characters": "off",
    "no-trailing-whitespace": "off",
    "require-sri": "off",
    "void-style": "off",
    "attribute-boolean-style": "off",
    "attribute-empty-style": "off",
    "form-dup-name": "off",
    "no-redundant-role": "off",
  },
});

test("build outputs both languages, markdown mirrors, 404, sitemap, and discovery files", () => {
  for (const file of [
    "index.html",
    "en/index.html",
    "social/index.html",
    "en/social/index.html",
    "index.md",
    "en/index.md",
    "social/index.md",
    "en/social/index.md",
    "404.html",
    "sitemap.xml",
    "robots.txt",
    "site.webmanifest",
    "style.css",
    "assets/js/form.js",
    "assets/js/menu.js",
    "assets/js/carousel.js",
    "assets/js/copy.js",
    "assets/js/social.js",
    ".well-known/ai-catalog.json",
    ".well-known/agent-skills/index.json",
    ".well-known/agent-skills/pitstop-site-guide.md",
  ]) {
    assert.ok(exists(file), `missing ${file} in _site`);
  }
});

test("every local href/src in every generated page resolves", () => {
  const pages = generatedPages();
  assert.ok(pages.length >= 3, "expected Arabic, English, and 404 HTML pages");

  for (const page of pages) {
    for (const url of localRefs(read(page))) {
      const target = resolveRef(page, url);
      assert.ok(exists(target), `${page} references missing ${url}`);
    }
  }
});

test("generated HTML is well-formed", async () => {
  for (const page of generatedPages()) {
    const report = await htmlValidate.validateString(read(page), page);
    const messages = report.results.flatMap((result) => result.messages);
    assert.ok(
      report.valid,
      `${page} is not well-formed:\n${messages.map((m) => `  ${m.ruleId}: ${m.message}`).join("\n")}`,
    );
  }
});

test("structured data parses on every page that has it", () => {
  for (const page of generatedPages()) {
    const blocks = [...read(page).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    for (const [, json] of blocks) {
      assert.doesNotThrow(() => JSON.parse(json), `${page} has unparsable JSON-LD`);
    }
  }
});

test("both language pages preserve section IDs and hreflang links", () => {
  for (const page of ["index.html", "en/index.html"]) {
    const html = read(page);
    for (const id of ["lanes", "pit-stop", "team", "contact"]) {
      assert.match(html, new RegExp(`id="${id}"`), `${page} is missing #${id}`);
    }
    assert.match(html, /hreflang="ar" href="https:\/\/pitstop-eg\.github\.io\/"/);
    assert.match(html, /hreflang="en" href="https:\/\/pitstop-eg\.github\.io\/en\/"/);
  }
});

test("sitemap lists Arabic and English homepages and excludes 404", () => {
  const sitemap = read("sitemap.xml");
  assert.match(sitemap, /<loc>https:\/\/pitstop-eg\.github\.io\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/pitstop-eg\.github\.io\/en\/<\/loc>/);
  assert.doesNotMatch(sitemap, /404\.html/);
});

test("social pages are bilingual with reciprocal hreflang, canonical, and language switch", () => {
  const cases = [
    ["social/index.html", "ar", "rtl", "/social/", "/en/social/", "../en/social/"],
    ["en/social/index.html", "en", "ltr", "/social/", "/en/social/", "../../social/"],
  ];
  for (const [file, lang, dir, arPath, enPath, switchHref] of cases) {
    const html = read(file);
    assert.match(html, new RegExp(`<html lang="${lang}" dir="${dir}">`), file);
    assert.match(html, new RegExp(`<link rel="canonical" href="https://pitstop-eg\\.github\\.io${lang === "ar" ? arPath : enPath}">`), file);
    assert.match(html, new RegExp(`hreflang="ar" href="https://pitstop-eg\\.github\\.io${arPath}"`), file);
    assert.match(html, new RegExp(`hreflang="en" href="https://pitstop-eg\\.github\\.io${enPath}"`), file);
    // language switch points at the other locale's social page
    assert.match(
      html,
      new RegExp(`class="lang-switch" href="${switchHref.replace(/\//g, "\\/")}" lang="${lang === "ar" ? "en" : "ar"}"`),
      `${file} missing language switch to ${switchHref}`,
    );
    assert.match(html, /property="og:url"/, file);
    assert.match(html, /application\/ld\+json/, `${file} missing structured data`);
  }
  const sitemap = read("sitemap.xml");
  assert.match(sitemap, /<loc>https:\/\/pitstop-eg\.github\.io\/social\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/pitstop-eg\.github\.io\/en\/social\/<\/loc>/);
  assert.match(sitemap, /hreflang="ar" href="https:\/\/pitstop-eg\.github\.io\/social\/"/);
  assert.match(sitemap, /hreflang="en" href="https:\/\/pitstop-eg\.github\.io\/en\/social\/"/);
});

test("header and footer link to Our Social on every page in both locales", () => {
  for (const [file, locale] of [
    ["index.html", "ar"],
    ["en/index.html", "en"],
    ["social/index.html", "ar"],
    ["en/social/index.html", "en"],
  ]) {
    const html = read(file);
    const data = JSON.parse(readFileSync(new URL(`_data/${locale}.json`, root), "utf8"));
    const socialHref = locale === "ar" ? "/social/" : "/en/social/";
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.ok(header.includes(`href="${socialHref}"`), `${file} header missing Our Social link`);
    assert.ok(header.includes(data.nav.social), `${file} header missing "${data.nav.social}"`);
    const footer = html.slice(html.indexOf("<footer"), html.indexOf("</footer>"));
    assert.ok(footer.includes(`href="${socialHref}"`), `${file} footer missing Our Social link`);
    assert.ok(footer.includes(data.nav.social), `${file} footer missing "${data.nav.social}"`);
  }
});

test("social pages render platform sections in order with handles, Follow links, and no-JS fallback", () => {
  const siteData = JSON.parse(readFileSync(new URL("_data/site.json", root), "utf8"));
  for (const [file, locale] of [
    ["social/index.html", "ar"],
    ["en/social/index.html", "en"],
  ]) {
    const html = read(file);
    const data = JSON.parse(readFileSync(new URL(`_data/${locale}.json`, root), "utf8"));
    assert.ok(data.socialPage?.heading && data.socialPage?.noJsNotice, `${locale}.json missing socialPage copy`);
    assert.ok(html.includes(data.socialPage.heading), `${file} missing social heading`);
    // platform sections in Facebook -> Instagram -> TikTok order
    const fb = html.indexOf('data-platform="facebook"');
    const ig = html.indexOf('data-platform="instagram"');
    const tt = html.indexOf('data-platform="tiktok"');
    assert.ok(fb > -1 && fb < ig && ig < tt, `${file} platform sections out of order`);
    const handles = [siteData.social.facebookHandle, siteData.social.instagramHandle, siteData.social.tiktokHandle];
    assert.ok(handles.every(Boolean), "site.json missing a social handle");
    for (const handle of handles) assert.ok(html.includes(handle), `${file} missing handle ${handle}`);
    for (const url of [siteData.social.facebook, siteData.social.instagram, siteData.social.tiktok]) {
      assert.ok(html.includes(`href="${url}" target="_blank" rel="noopener noreferrer"`), `${file} missing Follow link ${url}`);
    }
    assert.ok(html.includes(data.socialPage.noJsNotice), `${file} missing no-JS fallback notice`);
    assert.match(html, /ri-facebook-fill/, file);
    assert.match(html, /ri-instagram-line/, file);
    assert.match(html, /ri-tiktok-fill/, file);
    // closing Primary action CTA band links back to the homepage brief section
    const ctaHref = locale === "ar" ? "/#contact" : "/en/#contact";
    assert.ok(html.includes(`href="${ctaHref}"`), `${file} missing CTA link to ${ctaHref}`);
    assert.ok(html.includes(data.hero.primaryAction), `${file} missing Primary action label`);
  }
  // markdown mirrors carry the same handles and profile links
  for (const [file, locale] of [
    ["social/index.md", "ar"],
    ["en/social/index.md", "en"],
  ]) {
    const md = read(file);
    const data = JSON.parse(readFileSync(new URL(`_data/${locale}.json`, root), "utf8"));
    assert.ok(md.includes(data.socialPage.heading), `${file} missing heading`);
    assert.ok(md.includes(siteData.social.instagramHandle), `${file} missing handle`);
    assert.ok(md.includes(siteData.social.tiktok), `${file} missing profile link`);
  }
});

test("social handles are copy buttons with a touch-visible copy icon", () => {
  const siteData = JSON.parse(readFileSync(new URL("_data/site.json", root), "utf8"));
  const handles = [siteData.social.facebookHandle, siteData.social.instagramHandle, siteData.social.tiktokHandle];
  for (const [file, locale] of [
    ["social/index.html", "ar"],
    ["en/social/index.html", "en"],
  ]) {
    const html = read(file);
    const data = JSON.parse(readFileSync(new URL(`_data/${locale}.json`, root), "utf8"));
    for (const handle of handles) {
      assert.ok(html.includes(`data-copy="${handle}"`), `${file} missing copy button for ${handle}`);
    }
    assert.match(html, /assets\/js\/copy\.js/, `${file} missing copy.js script`);
    assert.ok(html.includes(data.socialPage.copyLabel), `${file} missing copy label`);
    assert.ok(html.includes(data.socialPage.copiedLabel), `${file} missing copied label`);
  }
  const css = read("style.css");
  assert.match(css, /@media \(hover: none\)/, "copy icon must stay visible on touch devices");
  assert.match(css, /\.social-handle \{[^}]*white-space: nowrap/, "handle must not wrap mid-text on mobile");
});

test("social pages hydrate from /api/social with PitStop card CSS (ticket 05)", () => {
  const endpoint = "https://brief.pitstop-agency-eg.workers.dev/api/social";
  for (const [file, locale] of [
    ["social/index.html", "ar"],
    ["en/social/index.html", "en"],
  ]) {
    const html = read(file);
    assert.match(html, /assets\/js\/social\.js/, `${file} missing social.js script`);
    assert.equal((html.match(/data-social-platform=/g) || []).length, 3, file);
    assert.ok(html.includes(`data-social-endpoint="${endpoint}"`), `${file} missing API endpoint`);
    assert.ok(html.includes(`data-locale="${locale}"`), `${file} missing locale`);
    assert.doesNotMatch(html, /data-see-more-label=|data-profile-url=/, `${file} still carries the removed See more card`);
    assert.ok(html.includes("data-video-label="), `${file} missing video label`);
    // no-JS fallback stays until JS hydrates (or clears it on empty/error)
    assert.match(html, /class="social-nojs"/, file);
  }
  const css = read("style.css");
  assert.match(css, /\.social-card \{[^}]*border-radius: 0/, "cards must be square");
  assert.doesNotMatch(css, /\.social-card \{[^}]*box-shadow/, "cards must not shadow");
  // pixel-identical to the team cards: same border-top tint/hover rules and photo treatment
  assert.match(css, /\.social-card \{[^}]*border-top: 3px solid rgba\(216, 19, 16, \.35\)/, "3px top border at 35% like team");
  assert.match(css, /\.social-card:hover,\s*\.social-card:focus-within \{ border-top-color: var\(--red\); \}/, "top border full red on hover/focus-within like team");
  assert.match(css, /\.social-card \{[^}]*background: rgba\(216, 19, 16, \.06\)[^}]*transition: background-color \.3s ease, border-color \.3s ease/, "6% tint + team transitions at rest");
  assert.match(css, /\.social-card:hover,\s*\.social-card:focus-within \{ background: rgba\(216, 19, 16, \.12\); \}/, "12% tint on hover/focus-within like team");
  assert.doesNotMatch(css, /\.social-card:only-child/, "no only-child width: a 1-post platform must render at the same card width as a 3-post platform");
  assert.match(css, /\.social-card-media \{[^}]*aspect-ratio: 4 \/ 5/, "4:5 media like team photo");
  assert.match(css, /\.social-card-media img \{[^}]*object-fit: cover[^}]*filter: grayscale\(\.85\)/, "grayscale thumbnails like team");
  assert.match(css, /\.social-card:hover \.social-card-media img,\s*\.social-card:focus-within \.social-card-media img \{ filter: grayscale\(0\); transform: scale\(1\.04\); \}/, "hover reveals color + zoom like team");
  assert.match(css, /\.social-card-media--fallback \{[^}]*background: var\(--asphalt\)/, "Asphalt fallback tile");
  assert.match(css, /\.social-card-caption \{[^}]*font-size: 1rem[^}]*-webkit-line-clamp: 3/, "1rem caption clamped to 3 lines");
  assert.match(css, /\.social-posts \{[^}]*gap: 1\.5rem; overflow-x: auto[^}]*scroll-snap-type: x mandatory/, "team carousel track (1.5rem gap + snap scroll)");
  // team-carousel card widths: 1-up peek on mobile, 2-up at >=48rem, all 3 posts in one row at >=64rem
  assert.match(css, /\.social-card \{[^}]*flex: 0 0 82%/, "mobile carousel card width like team");
  assert.match(css, /@media \(min-width: 48rem\) \{\s*\.social-card \{ flex: 0 0 calc\(\(100% - 1\.5rem\) \/ 2\); \}/, "2-up cards at >=48rem like team");
  assert.match(css, /@media \(min-width: 64rem\) \{\s*\.social-card \{ flex: 0 0 calc\(\(100% - 3rem\) \/ 3\); \}/, "3 posts in one row at >=64rem like team");
});

test("PagesCMS schema exposes social handles and social page copy", () => {
  const pagesYml = readFileSync(new URL(".pages.yml", root), "utf8");
  for (const field of ["facebookHandle", "instagramHandle", "tiktokHandle", "socialPage", "social"]) {
    assert.ok(pagesYml.includes(field), `.pages.yml missing ${field}`);
  }
});

test("brief forms post to the PitStop Worker with lanes derived from the Lanes section", () => {
  for (const [file, pageCode, dataFile] of [
    ["index.html", "/ar", "_data/ar.json"],
    ["en/index.html", "/en", "_data/en.json"],
  ]) {
    const html = read(file);
    const data = JSON.parse(readFileSync(new URL(dataFile, root), "utf8"));
    assert.match(
      html,
      /<form class="brief-form" action="https:\/\/[^"]+\/api\/briefs" method="POST"/,
      `${file} form action does not target /api/briefs`,
    );
    assert.match(html, new RegExp(`<input type="hidden" name="page" value="${pageCode}">`));
    assert.match(html, /name="botcheck"[^>]*tabindex="-1"/);
    assert.match(html, /toolname="submit_project_brief"/);
    // Form lane options must come from the same data as the Lanes section.
    for (const lane of data.lanes.items) {
      const title = lane.title.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
      assert.ok(html.includes(`name="lane" value="${lane.id}"`), `${file} missing lane option ${lane.id}`);
      assert.ok(html.includes(`> ${title}</label>`), `${file} missing lane label ${lane.title}`);
    }
    assert.ok(html.includes('name="lane" value="help"'), `${file} missing the "not sure" lane option`);
    assert.ok(
      html.includes(`> ${data.contact.form.laneHelp}</label>`),
      `${file} missing the "not sure" label`,
    );
  }

  const textFiles = readdirSync(site, { recursive: true }).filter((entry) =>
    /\.(html|css|js|md|xml|txt|json|webmanifest)$/i.test(entry),
  );
  for (const file of textFiles) {
    assert.doesNotMatch(read(file), /web3forms/i, `${file} still references Web3Forms`);
  }
});

test("agent-skills sha256 digest matches pitstop-site-guide.md", () => {
  const indexJson = JSON.parse(read(".well-known/agent-skills/index.json"));
  const guide = readFileSync(new URL(".well-known/agent-skills/pitstop-site-guide.md", site));
  const actual = `sha256:${createHash("sha256").update(guide).digest("hex")}`;
  assert.equal(indexJson.skills[0].digest, actual);
});

test("PagesCMS data files contain required template fields", () => {
  const siteData = JSON.parse(readFileSync(new URL("_data/site.json", root), "utf8"));
  assert.ok(siteData.url && siteData.email && siteData.social?.facebook);

  const linkTypes = JSON.parse(readFileSync(new URL("_data/teamLinkTypes.json", root), "utf8"));
  const teamData = JSON.parse(readFileSync(new URL("_data/team.json", root), "utf8"));
  assert.ok(Array.isArray(teamData.members) && teamData.members.length >= 1, "team.json should have at least 1 member");
  for (const [index, member] of teamData.members.entries()) {
    assert.ok(member.photo, `team.json member #${index + 1} missing photo`);
    assert.ok(member.name?.ar && member.name?.en, `team.json member #${index + 1} missing ar/en name`);
    assert.ok(member.role?.ar && member.role?.en, `team.json member #${index + 1} missing ar/en role`);
    for (const link of member.links || []) {
      assert.ok(link.type && linkTypes[link.type], `team.json member #${index + 1} has unknown link type "${link.type}"`);
      assert.ok(link.url, `team.json member #${index + 1} link "${link.type}" missing url`);
    }
  }

  for (const [locale, page, mdPage] of [
    ["ar", "index.html", "index.md"],
    ["en", "en/index.html", "en/index.md"],
  ]) {
    const data = JSON.parse(readFileSync(new URL(`_data/${locale}.json`, root), "utf8"));
    assert.ok(data.meta?.title && data.meta?.description);
    assert.ok(data.hero?.heading && data.hero?.lede);
    assert.equal(data.lanes?.items?.length, 4, `${locale}.json should have 4 lanes`);
    const laneIds = data.lanes.items.map((lane) => lane.id);
    assert.equal(new Set(laneIds).size, laneIds.length, `${locale}.json has duplicate lane ids`);
    assert.deepEqual(
      new Set([...laneIds, "help"]),
      new Set(Object.keys(LANE_LABELS)),
      `${locale}.json lane ids must match the Worker's lane list`,
    );
    assert.equal(data.pitStop?.stages?.length, 4, `${locale}.json should have 4 stages`);
    assert.ok(data.team?.heading, `${locale}.json missing team heading`);
    assert.ok(data.contact?.form?.laneHelp, `${locale}.json missing the "not sure" lane option`);

    const html = read(page);
    const md = read(mdPage);
    for (const member of teamData.members) {
      assert.ok(html.includes(member.name[locale]), `${page} missing team member ${member.name[locale]}`);
      assert.ok(md.includes(member.name[locale]), `${mdPage} missing team member ${member.name[locale]}`);
    }
  }
});
