const MIN_JWT_SECRET_LENGTH = 32;
const DEFAULT_DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];

const INSECURE_SECRET_VALUES = new Set([
  "secret",
  "jwt_secret",
  "your_jwt_secret",
  "changeme",
  "default",
  "password",
  "123456",
  "test",
  "testsecret",
]);

const normalizeOrigin = (rawOrigin) => {
  const parsed = new URL(rawOrigin);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Origin must use http or https protocol");
  }
  return parsed.origin;
};

const parseAllowedOrigins = (rawClientUrl, isProduction) => {
  if (typeof rawClientUrl !== "string" || !rawClientUrl.trim()) {
    if (isProduction) {
      throw new Error(
        "CLIENT_URL must be configured with explicit allowed origins in production."
      );
    }
    return [...DEFAULT_DEV_ORIGINS];
  }

  const parts = rawClientUrl
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length === 0 || parts.includes("*")) {
    throw new Error(
      "CLIENT_URL cannot be empty or contain wildcard '*'."
    );
  }

  const normalized = [];
  for (const part of parts) {
    try {
      const origin = normalizeOrigin(part);
      if (!normalized.includes(origin)) {
        normalized.push(origin);
      }
    } catch {
      throw new Error("CLIENT_URL contains an invalid origin URL.");
    }
  }
  return normalized;
};

const parsePort = (rawPort) => {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") {
    return 5000;
  }
  const str = String(rawPort).trim();
  if (!/^\d+$/.test(str)) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const port = Number(str);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  return port;
};

const parseTrustProxy = (rawTrustProxy) => {
  if (
    rawTrustProxy === undefined ||
    rawTrustProxy === null ||
    String(rawTrustProxy).trim() === ""
  ) {
    return 0;
  }
  const str = String(rawTrustProxy).trim().toLowerCase();
  if (str === "false") {
    return 0;
  }
  if (str === "true") {
    throw new Error(
      "TRUST_PROXY cannot be boolean true; specify a concrete non-negative hop count (e.g., 1)."
    );
  }
  if (!/^\d+$/.test(str)) {
    throw new Error("TRUST_PROXY must be a non-negative integer hop count.");
  }
  const hops = Number(str);
  if (!Number.isInteger(hops) || hops < 0 || hops > 10) {
    throw new Error("TRUST_PROXY hop count must be between 0 and 10.");
  }
  return hops;
};

/**
 * Validates required startup environment variables safely without ever printing secret values.
 */
const validateEnv = (env = process.env) => {
  const nodeEnv = String(env.NODE_ENV || "development").trim().toLowerCase();
  const isProduction = nodeEnv === "production";

  const mongoUri = typeof env.MONGO_URI === "string" ? env.MONGO_URI.trim() : "";
  if (
    !mongoUri ||
    (!mongoUri.startsWith("mongodb://") && !mongoUri.startsWith("mongodb+srv://"))
  ) {
    throw new Error(
      "MONGO_URI must be configured with a valid mongodb:// or mongodb+srv:// URI."
    );
  }

  const jwtSecret = typeof env.JWT_SECRET === "string" ? env.JWT_SECRET.trim() : "";
  if (!jwtSecret) {
    throw new Error("JWT_SECRET must be configured.");
  }
  if (
    jwtSecret.length < MIN_JWT_SECRET_LENGTH ||
    INSECURE_SECRET_VALUES.has(jwtSecret.toLowerCase())
  ) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters and not a weak placeholder.`
    );
  }

  const port = parsePort(env.PORT);
  const trustProxyHops = parseTrustProxy(env.TRUST_PROXY);
  const allowedOrigins = parseAllowedOrigins(env.CLIENT_URL, isProduction);
  const hasGeminiKey =
    typeof env.GEMINI_API_KEY === "string" && env.GEMINI_API_KEY.trim().length > 0;

  return {
    nodeEnv,
    isProduction,
    port,
    trustProxyHops,
    allowedOrigins,
    hasGeminiKey,
  };
};

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  DEFAULT_DEV_ORIGINS,
  validateEnv,
};
