const MIN_JWT_SECRET_LENGTH = 32;
const DEFAULT_DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"];
const VALID_IMAGE_STORAGE_DRIVERS = new Set(["local", "cloudinary"]);
const SAFE_CLOUD_NAME_REGEX = /^[A-Za-z0-9_-]{1,100}$/;
const SAFE_HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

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

const parseImageStorageDriver = (rawDriver) => {
  if (
    rawDriver === undefined ||
    rawDriver === null ||
    String(rawDriver).trim() === ""
  ) {
    return "local";
  }
  const normalized = String(rawDriver).trim().toLowerCase();
  if (!VALID_IMAGE_STORAGE_DRIVERS.has(normalized)) {
    throw new Error(
      "IMAGE_STORAGE_DRIVER must be either 'local' or 'cloudinary'."
    );
  }
  return normalized;
};

const parseAllowedCustomHosts = (rawHosts) => {
  if (typeof rawHosts !== "string" || !rawHosts.trim()) {
    return [];
  }
  const parts = rawHosts
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

  const normalized = [];
  for (const host of parts) {
    if (
      host.includes("*") ||
      host.includes("/") ||
      host.includes(":") ||
      !SAFE_HOSTNAME_REGEX.test(host)
    ) {
      throw new Error(
        "CLOUDINARY_ALLOWED_CUSTOM_HOSTS must contain valid comma-separated hostnames without ports, paths, or wildcards."
      );
    }
    if (!normalized.includes(host)) {
      normalized.push(host);
    }
  }
  return normalized;
};

const parseOptionalWebhookUrl = (rawUrl, isProduction) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("CLEANUP_ALERT_WEBHOOK_URL must be a valid URL.");
  }
  const allowedProtocols = isProduction ? ["https:"] : ["http:", "https:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      isProduction
        ? "CLEANUP_ALERT_WEBHOOK_URL must use https in production."
        : "CLEANUP_ALERT_WEBHOOK_URL must use http or https."
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      "CLEANUP_ALERT_WEBHOOK_URL must not contain embedded credentials."
    );
  }
  return true;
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

  const imageStorageDriver = parseImageStorageDriver(env.IMAGE_STORAGE_DRIVER);
  const cloudinaryCloudName =
    typeof env.CLOUDINARY_CLOUD_NAME === "string"
      ? env.CLOUDINARY_CLOUD_NAME.trim()
      : "";
  const hasCloudinaryApiKey =
    typeof env.CLOUDINARY_API_KEY === "string" &&
    env.CLOUDINARY_API_KEY.trim().length > 0;
  const hasCloudinaryApiSecret =
    typeof env.CLOUDINARY_API_SECRET === "string" &&
    env.CLOUDINARY_API_SECRET.trim().length > 0;

  if (imageStorageDriver === "cloudinary") {
    if (
      !cloudinaryCloudName ||
      !SAFE_CLOUD_NAME_REGEX.test(cloudinaryCloudName)
    ) {
      throw new Error(
        "CLOUDINARY_CLOUD_NAME must be configured with a valid cloud name when IMAGE_STORAGE_DRIVER is 'cloudinary'."
      );
    }
    if (!hasCloudinaryApiKey || !hasCloudinaryApiSecret) {
      throw new Error(
        "CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET must be configured when IMAGE_STORAGE_DRIVER is 'cloudinary'."
      );
    }
  } else if (
    cloudinaryCloudName &&
    !SAFE_CLOUD_NAME_REGEX.test(cloudinaryCloudName)
  ) {
    throw new Error("CLOUDINARY_CLOUD_NAME contains invalid characters.");
  }

  const cloudinaryCustomHosts = parseAllowedCustomHosts(
    env.CLOUDINARY_ALLOWED_CUSTOM_HOSTS
  );
  const hasCleanupAlertWebhook = parseOptionalWebhookUrl(
    env.CLEANUP_ALERT_WEBHOOK_URL,
    isProduction
  );

  const cronSecret = typeof env.CRON_SECRET === "string" ? env.CRON_SECRET.trim() : "";
  if (cronSecret) {
    if (
      cronSecret.length < MIN_JWT_SECRET_LENGTH ||
      INSECURE_SECRET_VALUES.has(cronSecret.toLowerCase())
    ) {
      throw new Error(
        `CRON_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters and not a weak placeholder.`
      );
    }
  }

  return {
    nodeEnv,
    isProduction,
    port,
    trustProxyHops,
    allowedOrigins,
    hasGeminiKey,
    imageStorageDriver,
    cloudinaryConfigured: Boolean(
      cloudinaryCloudName && hasCloudinaryApiKey && hasCloudinaryApiSecret
    ),
    cloudinaryCloudName: cloudinaryCloudName || null,
    cloudinaryCustomHosts,
    hasCleanupAlertWebhook,
    hasCronSecret: Boolean(cronSecret),
  };
};

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  DEFAULT_DEV_ORIGINS,
  VALID_IMAGE_STORAGE_DRIVERS,
  parseImageStorageDriver,
  validateEnv,
};
