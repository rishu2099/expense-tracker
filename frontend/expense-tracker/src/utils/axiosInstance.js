import axios from "axios";
import { API_BASE_URL_ERROR, BASE_URL } from "./apiPaths";

export const AUTH_UNAUTHORIZED_EVENT = "expense-tracker:auth-unauthorized";

const AUTH_PASSWORD_CHECK_PATHS = new Set([
  "/api/v1/auth/change-password",
  "/api/v1/auth/change-email",
]);

const extractRequestPathname = (rawUrl) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    const fallbackOrigin =
      BASE_URL ||
      (typeof window !== "undefined" ? window.location.origin : "https://invalid.local");
    return new URL(rawUrl, fallbackOrigin).pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
};

const axiosInstance = axios.create({
  baseURL: BASE_URL || undefined,
  timeout: 10000,
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json",
  },
});

// Request Interceptor
axiosInstance.interceptors.request.use(
  (config) => {
    if (!BASE_URL || API_BASE_URL_ERROR) {
      return Promise.reject(
        new Error(API_BASE_URL_ERROR || "Application API origin is not configured.")
      );
    }

    const accessToken = localStorage.getItem("token");

    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }

    return config;
  },
  (error) => {
    return Promise.reject(error);
  }
);

// Response Interceptor
axiosInstance.interceptors.response.use(
  (response) => {
    return response;
  },
  (error) => {
    if (error.response) {
      if (error.response.status === 401) {
        const requestPath = extractRequestPathname(error.config?.url);
        const isInlinePasswordVerification =
          AUTH_PASSWORD_CHECK_PATHS.has(requestPath);

        if (!isInlinePasswordVerification) {
          localStorage.removeItem("token");
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent(AUTH_UNAUTHORIZED_EVENT));
          }
        }
      }
    }

    return Promise.reject(error);
  }
);

export default axiosInstance;
