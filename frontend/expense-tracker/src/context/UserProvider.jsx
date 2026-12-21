import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { UserContext } from "./UserContext";
import axiosInstance, { AUTH_UNAUTHORIZED_EVENT } from "../utils/axiosInstance";
import { API_BASE_URL_ERROR, API_PATHS, BASE_URL } from "../utils/apiPaths";

const getStoredToken = () => {
  try {
    const raw = localStorage.getItem("token");
    return typeof raw === "string" && raw.trim() ? raw.trim() : "";
  } catch {
    return "";
  }
};

const classifyAuthFetchError = (err) => {
  const status = err?.response?.status;

  if (status === 403) {
    return {
      type: "forbidden",
      message:
        "Access to verify your account session was denied. Your session has been kept; please retry or sign in again.",
    };
  }

  if (typeof status === "number" && status >= 500) {
    return {
      type: "server",
      message:
        "The server is temporarily unable to verify your session. Please try again in a moment.",
    };
  }

  if (err?.code === "ECONNABORTED") {
    return {
      type: "timeout",
      message:
        "Session verification timed out. Please check your connection and retry.",
    };
  }

  return {
    type: "network",
    message:
      "Unable to reach the server to verify your session. Check your network connection and retry.",
  };
};

const UserProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState(() =>
    getStoredToken() ? "initializing" : "unauthenticated"
  );
  const [authError, setAuthError] = useState(null);

  const userRef = useRef(user);
  const inFlightAuthRef = useRef(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // Merge updated user fields while preserving createdAt and avoiding undefined overwrites
  const updateUser = useCallback((userData) => {
    if (!userData || typeof userData !== "object") {
      userRef.current = null;
      setUser(null);
      setAuthStatus("unauthenticated");
      setAuthError(null);
      return;
    }

    setUser((prevUser) => {
      const sanitizedIncoming = Object.fromEntries(
        Object.entries(userData).filter(([, value]) => value !== undefined)
      );

      const merged = {
        ...(prevUser || {}),
        ...sanitizedIncoming,
      };

      if (merged.createdAt === undefined && prevUser?.createdAt !== undefined) {
        merged.createdAt = prevUser.createdAt;
      }

      merged.currency = merged.currency || "USD";
      userRef.current = merged;
      return merged;
    });
    setAuthStatus("authenticated");
    setAuthError(null);
  }, []);

  // Function to clear user data (e.g., on logout or genuine 401)
  const clearUser = useCallback(() => {
    inFlightAuthRef.current = null;
    userRef.current = null;
    setUser(null);
    setAuthStatus("unauthenticated");
    setAuthError(null);
  }, []);

  const runAuthVerification = useCallback(
    ({ force = false } = {}) => {
      const token = getStoredToken();
      if (!token) {
        return Promise.resolve({ status: "unauthenticated" });
      }

      if (API_BASE_URL_ERROR || !BASE_URL) {
        return Promise.resolve({
          status: "error",
          error: {
            type: "config",
            message:
              API_BASE_URL_ERROR || "Application API origin is not configured.",
          },
        });
      }

      if (!force && userRef.current) {
        return Promise.resolve({ status: "authenticated", user: userRef.current });
      }

      if (inFlightAuthRef.current) {
        return inFlightAuthRef.current;
      }

      const requestPromise = axiosInstance
        .get(API_PATHS.AUTH.GET_USER_INFO)
        .then((response) => {
          if (response?.data && typeof response.data === "object") {
            return { status: "authenticated", user: response.data };
          }
          return {
            status: "error",
            error: {
              type: "server",
              message: "Received an unexpected session response. Please retry.",
            },
          };
        })
        .catch((err) => {
          if (axios.isCancel(err) || err?.name === "CanceledError") {
            return { status: "canceled" };
          }
          if (err?.response?.status === 401) {
            try {
              localStorage.removeItem("token");
            } catch {
              // ignore storage errors
            }
            return { status: "unauthenticated" };
          }
          return {
            status: "error",
            error: classifyAuthFetchError(err),
          };
        })
        .finally(() => {
          if (inFlightAuthRef.current === requestPromise) {
            inFlightAuthRef.current = null;
          }
        });

      inFlightAuthRef.current = requestPromise;
      return requestPromise;
    },
    []
  );

  const applyAuthOutcome = useCallback(
    (outcome) => {
      if (!outcome || outcome.status === "canceled") return;
      if (outcome.status === "authenticated") {
        updateUser(outcome.user);
      } else if (outcome.status === "unauthenticated") {
        clearUser();
      } else if (outcome.status === "error") {
        setAuthStatus("error");
        setAuthError(outcome.error);
      }
    },
    [clearUser, updateUser]
  );

  const ensureUserAuth = useCallback(
    async ({ force = false } = {}) => {
      const outcome = await runAuthVerification({ force });
      applyAuthOutcome(outcome);
    },
    [applyAuthOutcome, runAuthVerification]
  );

  const retryAuth = useCallback(() => {
    setAuthStatus("initializing");
    setAuthError(null);
    return ensureUserAuth({ force: true });
  }, [ensureUserAuth]);

  useEffect(() => {
    if (!getStoredToken()) return undefined;
    let isMounted = true;
    runAuthVerification().then((outcome) => {
      if (isMounted) {
        applyAuthOutcome(outcome);
      }
    });
    return () => {
      isMounted = false;
    };
  }, [applyAuthOutcome, runAuthVerification]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleUnauthorized = () => {
      clearUser();
    };

    const handleStorage = (event) => {
      if (event.key === "token" && !event.newValue) {
        clearUser();
      }
    };

    window.addEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(AUTH_UNAUTHORIZED_EVENT, handleUnauthorized);
      window.removeEventListener("storage", handleStorage);
    };
  }, [clearUser]);

  const value = useMemo(
    () => ({
      user,
      authStatus,
      authError,
      updateUser,
      clearUser,
      retryAuth,
      ensureUserAuth,
    }),
    [user, authStatus, authError, updateUser, clearUser, retryAuth, ensureUserAuth]
  );

  return (
    <UserContext.Provider value={value}>{children}</UserContext.Provider>
  );
};

export default UserProvider;
