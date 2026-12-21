const HAS_VITE_ENV =
  typeof import.meta.env === "object" && import.meta.env !== null;
const DEV_FALLBACK_ORIGIN = (
  HAS_VITE_ENV ? Boolean(import.meta.env.DEV) : true
)
  ? "http://localhost:8000"
  : "";

/**
 * Validates and normalizes the configured backend API origin.
 * In development, falls back to http://localhost:8000 when unset.
 * In production, requires a valid bare https:// origin and fails closed if missing or invalid.
 */
export const resolveApiBaseUrl = (
  rawOrigin = HAS_VITE_ENV ? import.meta.env.VITE_API_BASE_URL : undefined,
  isProd = HAS_VITE_ENV ? Boolean(import.meta.env.PROD) : false
) => {
  const trimmed = typeof rawOrigin === "string" ? rawOrigin.trim() : "";

  if (!trimmed) {
    if (!isProd && DEV_FALLBACK_ORIGIN) {
      return { baseUrl: DEV_FALLBACK_ORIGIN, error: "" };
    }
    return {
      baseUrl: "",
      error: "Application API origin is not configured for production.",
    };
  }

  const withoutTrailingSlashes = trimmed.replace(/\/+$/, "");

  let parsed;
  try {
    parsed = new URL(withoutTrailingSlashes);
  } catch {
    return {
      baseUrl: "",
      error: "Configured API origin is not a valid URL.",
    };
  }

  const allowedProtocols = isProd ? ["https:"] : ["http:", "https:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return {
      baseUrl: "",
      error: isProd
        ? "Production API origin must use HTTPS."
        : "API origin must use HTTP or HTTPS.",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      baseUrl: "",
      error: "Configured API origin must not include credentials.",
    };
  }

  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return {
      baseUrl: "",
      error:
        "Configured API origin must be a root origin without path, query, or hash segments.",
    };
  }

  return { baseUrl: parsed.origin, error: "" };
};

const apiOriginConfig = resolveApiBaseUrl();

export const BASE_URL = apiOriginConfig.baseUrl;
export const API_BASE_URL_ERROR = apiOriginConfig.error;

const SAFE_RASTER_DATA_URI_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

/**
 * Resolves profile image references safely against the configured backend origin
 * while preserving valid legacy absolute URLs, blob previews, and raster data URIs.
 */
export const resolveProfileImageUrl = (rawUrl) => {
  if (typeof rawUrl !== "string") return "";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("/uploads/")) {
    if (!BASE_URL) return "";
    return `${BASE_URL}${trimmed}`;
  }

  if (
    /^https?:\/\//i.test(trimmed) ||
    trimmed.startsWith("blob:") ||
    SAFE_RASTER_DATA_URI_REGEX.test(trimmed)
  ) {
    return trimmed;
  }

  return "";
};

// utils/apiPaths.js
export const API_PATHS = {
  AUTH: {
    LOGIN: "/api/v1/auth/login",
    REGISTER: "/api/v1/auth/register",
    GET_USER_INFO: "/api/v1/auth/getUser",
    UPDATE_PROFILE: "/api/v1/auth/update-profile",
    CHANGE_PASSWORD: "/api/v1/auth/change-password",
    CHANGE_EMAIL: "/api/v1/auth/change-email",
  },

  DASHBOARD: {
    GET_DATA: "/api/v1/dashboard",
  },

  INCOME: {
    ADD_INCOME: "/api/v1/income/add",
    GET_ALL_INCOME: "/api/v1/income/get",
    DELETE_INCOME: (incomeId) => `/api/v1/income/${incomeId}`,
    DOWNLOAD_INCOME: `/api/v1/income/downloadexcel`,
  },

  EXPENSE: {
    ADD_EXPENSE: "/api/v1/expense/add",
    GET_ALL_EXPENSE: "/api/v1/expense/get",
    DELETE_EXPENSE: (expenseId) => `/api/v1/expense/${expenseId}`,
    DOWNLOAD_EXPENSE: `/api/v1/expense/downloadexcel`,
  },

  IMAGE: {
    UPLOAD_IMAGE: "/api/v1/auth/upload-image",
    UPLOAD_PROFILE_IMAGE: "/api/v1/auth/upload-profile-image",
  },

  AI: {
    GET_INSIGHTS: "/api/v1/ai/insights",
    REFRESH_INSIGHTS: "/api/v1/ai/insights/refresh",
  },

  BUDGETS: {
    GET_BUDGETS: "/api/v1/budgets",
    GET_SUMMARY: "/api/v1/budgets/summary",
    CREATE_BUDGET: "/api/v1/budgets",
    UPDATE_BUDGET: (budgetId) => `/api/v1/budgets/${budgetId}`,
    DELETE_BUDGET: (budgetId) => `/api/v1/budgets/${budgetId}`,
  },

  RECURRING: {
    GET_ALL_RECURRING: "/api/v1/recurring-expenses",
    CREATE_RECURRING: "/api/v1/recurring-expenses",
    UPDATE_RECURRING: (recurringId) => `/api/v1/recurring-expenses/${recurringId}`,
    UPDATE_RECURRING_STATUS: (recurringId) =>
      `/api/v1/recurring-expenses/${recurringId}/status`,
    DELETE_RECURRING: (recurringId) => `/api/v1/recurring-expenses/${recurringId}`,
    GET_RECURRING_HISTORY: (recurringId) =>
      `/api/v1/recurring-expenses/${recurringId}/history`,
  },
};
