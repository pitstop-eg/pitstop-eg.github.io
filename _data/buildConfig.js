// Build-time constants that stay in code rather than PagesCMS.
// Update `workerOrigin` once your Cloudflare Workers subdomain (or custom domain) is set.
const WORKER_ORIGIN = "https://brief.pitstop-agency-eg.workers.dev";
const DEV_WORKER_ORIGIN = "http://localhost:8787";

module.exports = ({ eleventy }) => {
  const isServe = eleventy?.env?.runMode === "serve";
  const workerOrigin = isServe ? DEV_WORKER_ORIGIN : WORKER_ORIGIN;

  return {
    workerOrigin,
    briefsEndpoint: `${workerOrigin}/api/briefs`,
    socialEndpoint: `${workerOrigin}/api/social`,
    analyticsToken: "30e80babef8b42ae81f77499024b2209",
    googleSiteVerification: "dUAGVM5Hosa2zhPNbyvMe-MDZ0LRWvYSSa55SpGVs4M",
    tagline: "EVERY BRAND DESERVES A PIT STOP.",
  };
};
