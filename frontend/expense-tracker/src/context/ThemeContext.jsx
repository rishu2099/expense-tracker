/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
} from "react";

const THEME_STORAGE_KEY = "expense-tracker-theme";
const VALID_PREFERENCES = ["light", "dark", "system"];
const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

const ThemeContext = createContext(null);

const sanitizePreference = (value) =>
  VALID_PREFERENCES.includes(value) ? value : "light";

const readStoredThemePreference = () => {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return "light";
    }
    return sanitizePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "light";
  }
};

const getSystemPrefersDark = () => {
  try {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(SYSTEM_DARK_QUERY).matches;
  } catch {
    return false;
  }
};

const applyThemeToDocument = (resolvedTheme) => {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const isDark = resolvedTheme === "dark";
  root.classList.toggle("dark", isDark);
  root.style.colorScheme = isDark ? "dark" : "light";
};

export const ThemeProvider = ({ children }) => {
  const [themePreference, setThemePreferenceState] = useState(
    readStoredThemePreference
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    getSystemPrefersDark
  );

  // Subscribe to OS color-scheme changes while preference is "system"
  useEffect(() => {
    if (
      themePreference !== "system" ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return undefined;
    }

    const mediaQuery = window.matchMedia(SYSTEM_DARK_QUERY);
    const handleChange = (event) => {
      setSystemPrefersDark(Boolean(event.matches));
    };

    if (mediaQuery.addEventListener) {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }

    mediaQuery.addListener(handleChange);
    return () => mediaQuery.removeListener(handleChange);
  }, [themePreference]);

  const resolvedTheme =
    themePreference === "dark"
      ? "dark"
      : themePreference === "light"
      ? "light"
      : systemPrefersDark
      ? "dark"
      : "light";

  // Keep DOM .dark class and native colorScheme synced with resolvedTheme
  useEffect(() => {
    applyThemeToDocument(resolvedTheme);
  }, [resolvedTheme]);

  const setThemePreference = useCallback((nextValue) => {
    const validPref = sanitizePreference(nextValue);

    try {
      if (typeof window !== "undefined" && window.localStorage) {
        window.localStorage.setItem(THEME_STORAGE_KEY, validPref);
      }
    } catch {
      // Ignore storage errors (e.g., private mode / blocked storage)
    }

    const nextSystemDark = getSystemPrefersDark();
    setSystemPrefersDark(nextSystemDark);
    setThemePreferenceState(validPref);

    const nextResolved =
      validPref === "dark"
        ? "dark"
        : validPref === "light"
        ? "light"
        : nextSystemDark
        ? "dark"
        : "light";
    applyThemeToDocument(nextResolved);
  }, []);

  const value = useMemo(
    () => ({
      themePreference,
      resolvedTheme,
      isDark: resolvedTheme === "dark",
      setThemePreference,
    }),
    [themePreference, resolvedTheme, setThemePreference]
  );

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
};

export const useTheme = () => {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
};
