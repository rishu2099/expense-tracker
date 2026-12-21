export const validateEmail = (email) => {
  const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return regex.test(email);
};

export const getInitials = (name) => {
  if (typeof name !== "string") return "";

  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";

  return words
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
};

export const addThousandsSeparator = (num) => {
  if (num == null || isNaN(num)) return "";

  const [integerPart, fractionalPart] = num.toString().split(".");

  const formattedInteger = integerPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

  return fractionalPart
    ? `${formattedInteger}.${fractionalPart}`
    : formattedInteger;
};

// Currency to locale mapping for natural locale formatting
const CURRENCY_LOCALE_MAP = {
  USD: "en-US",
  INR: "en-IN",
  EUR: "en-IE",
  GBP: "en-GB",
  CAD: "en-CA",
  AUD: "en-AU",
  JPY: "ja-JP",
  AED: "en-AE",
  SGD: "en-SG",
  CHF: "de-CH",
};

// Returns the appropriate currency symbol with fallback to USD ($)
export const getCurrencySymbol = (currencyCode) => {
  const code =
    (typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "") ||
    "USD";

  const currencySymbols = {
    USD: "$",
    INR: "₹",
    EUR: "€",
    GBP: "£",
    CAD: "$",
    AUD: "$",
    JPY: "¥",
    AED: "AED",
    SGD: "$",
    CHF: "CHF",
  };

  return currencySymbols[code] || "$";
};

// Formats an amount using Intl.NumberFormat with currency styling and locale grouping
export const formatAmount = (amount, currencyCode) => {
  const code =
    (typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "") ||
    "USD";

  const validCode = CURRENCY_LOCALE_MAP[code] ? code : "USD";
  const locale = CURRENCY_LOCALE_MAP[validCode] || "en-US";

  let numericAmount = Number(amount);
  if (isNaN(numericAmount)) {
    numericAmount = 0;
  }

  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: validCode,
    }).format(numericAmount);
  } catch {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(numericAmount);
  }
};

// Formats currency amounts compactly for chart axes while keeping full precision for tooltips
export const formatChartAxisCurrency = (value, currencyCode) => {
  const numericAmount = Number(value);
  if (!Number.isFinite(numericAmount)) {
    return "";
  }

  const code =
    (typeof currencyCode === "string" ? currencyCode.trim().toUpperCase() : "") ||
    "USD";
  const validCode = CURRENCY_LOCALE_MAP[code] ? code : "USD";
  const locale = CURRENCY_LOCALE_MAP[validCode] || "en-US";

  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: validCode,
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(numericAmount);
  } catch {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(numericAmount);
  }
};

// Truncates long chart axis labels cleanly with ellipsis so ticks do not collide
export const truncateChartLabel = (label, maxLength = 12) => {
  if (label == null) return "";
  const text = String(label).trim();
  if (!text) return "";
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
};
