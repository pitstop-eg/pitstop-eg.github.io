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
