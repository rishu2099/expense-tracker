/**
 * Sets HTTP security response headers without requiring external packages.
 * Tailors CSP and CORP cleanly for JSON APIs vs static image uploads consumed cross-origin by Vite.
 */
const securityHeadersMiddleware = (isProduction = false) => {
  return (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");

    const reqPath = String(req.path || "");
    if (reqPath.startsWith("/uploads")) {
      // Images are fetched across origins by the Vite frontend; isolate content cleanly
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; img-src 'self'; sandbox"
      );
    } else {
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'"
      );
    }

    if (isProduction || req.secure) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains"
      );
    }

    next();
  };
};

module.exports = {
  securityHeadersMiddleware,
};
