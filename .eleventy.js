const TEAM_LINK_TYPES = require("./_data/teamLinkTypes.json");

module.exports = function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy({
    assets: "assets",
    "style.css": "style.css",
    "robots.txt": "robots.txt",
    "site.webmanifest": "site.webmanifest",
    ".well-known": ".well-known",
  });

  eleventyConfig.addWatchTarget("style.css");
  eleventyConfig.addWatchTarget("assets/js/");

  eleventyConfig.addFilter("json", (value) => JSON.stringify(value));
  eleventyConfig.addFilter("assetPath", (value, prefix = "") => {
    const clean = String(value || "").replace(/^\/+/, "");
    return `${prefix}${clean}`;
  });
  eleventyConfig.addFilter("resolveTeamLinks", (links, locale = "ar") => {
    if (!Array.isArray(links)) return [];
    return links
      .map((link) => {
        const rawUrl = String(link?.url || "").trim();
        if (!rawUrl) return null;
        const type = String(link?.type || "other").trim();
        const preset = TEAM_LINK_TYPES[type] || TEAM_LINK_TYPES.other;
        const url =
          type === "email" && !/^[a-z][a-z0-9+.-]*:/i.test(rawUrl)
            ? `mailto:${rawUrl}`
            : rawUrl;
        const customLabel =
          typeof link?.label === "string"
            ? link.label.trim()
            : String(link?.label?.[locale] || "").trim();
        const label = customLabel || preset.label[locale] || preset.label.en;
        return {
          type,
          url,
          icon: preset.icon,
          label,
          isExternal: !url.startsWith("mailto:"),
        };
      })
      .filter(Boolean);
  });

  // Repo docs, backend, tests, and local tooling stay out of the published _site/.
  for (const entry of [
    "AGENTS.md",
    "DESIGN.md",
    "GLOSSARY.md",
    "PRODUCT.md",
    "README.md",
    "docs/**",
    ".well-known/**/*.md",
    ".scratch/**",
    ".impeccable/**",
    ".github/**",
    "brand-assets/**",
    "test/**",
    "worker/**",
    "node_modules/**",
  ]) {
    eleventyConfig.ignores.add(entry);
  }

  return {
    dir: { input: ".", output: "_site" },
  };
};
