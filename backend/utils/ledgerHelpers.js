const writeExcelModule = require("write-excel-file/node");
const writeExcelFile =
  typeof writeExcelModule === "function" ? writeExcelModule : writeExcelModule.default;
const { Types } = require("mongoose");

const OBJECT_ID_HEX_REGEX = /^[a-fA-F0-9]{24}$/;
const RESERVED_OVERALL_CATEGORY = "__overall__";
const MIN_AMOUNT = 0.01;
const MAX_LABEL_LENGTH = 80;
const MAX_ICON_LENGTH = 500;
const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const SAFE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const FORMULA_PREFIX_REGEX = /^(?:[\s\u0000-\u001f]*[=+\-@]|[\t\r\n])/;

const isPlainObject = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * Parses a strict 24-hex MongoDB ObjectId string or ObjectId instance.
 * Returns null if invalid.
 */
const parseObjectIdStrict = (rawValue) => {
  if (rawValue instanceof Types.ObjectId) {
    return rawValue;
  }
  if (typeof rawValue === "string") {
    const trimmed = rawValue.trim();
    if (OBJECT_ID_HEX_REGEX.test(trimmed) && Types.ObjectId.isValid(trimmed)) {
      return new Types.ObjectId(trimmed);
    }
  }
  return null;
};

/**
 * Extracts and validates the authenticated user's ObjectId from req.user.
 */
const extractAuthenticatedUserObjectId = (req) => {
  const rawUserId = req?.user?._id || req?.user?.id;
  return parseObjectIdStrict(rawUserId);
};

/**
 * Strictly parses a calendar date (YYYY-MM-DD at UTC midnight) or full ISO-8601 datetime string.
 * Rejects rollover calendar dates (e.g., 2026-02-30) and non-string payloads.
 */
const parseStrictTransactionDate = (rawDate) => {
  if (typeof rawDate !== "string" || !rawDate.trim()) {
    return { valid: false, message: "A valid date string is required." };
  }

  const trimmed = rawDate.trim();
  const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);

    if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
      return { valid: false, message: "Invalid transaction date." };
    }

    const utcDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    if (
      utcDate.getUTCFullYear() !== year ||
      utcDate.getUTCMonth() !== month - 1 ||
      utcDate.getUTCDate() !== day
    ) {
      return { valid: false, message: "Invalid calendar date." };
    }

    return { valid: true, value: utcDate };
  }

  const isoMatch = ISO_DATETIME_REGEX.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);

    if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > 31) {
      return { valid: false, message: "Invalid transaction date." };
    }

    // Confirm calendar date portion does not roll over before full timestamp parsing
    const checkDate = new Date(Date.UTC(year, month - 1, day));
    if (
      checkDate.getUTCFullYear() !== year ||
      checkDate.getUTCMonth() !== month - 1 ||
      checkDate.getUTCDate() !== day
    ) {
      return { valid: false, message: "Invalid calendar date." };
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      return { valid: false, message: "Invalid transaction date." };
    }

    return { valid: true, value: parsed };
  }

  return { valid: false, message: "Date must be in YYYY-MM-DD or ISO-8601 format." };
};

/**
 * Validates creation payloads for manual Income and Expense records, blocking
 * negative/zero/non-numeric amounts, invalid dates, reserved category labels, and mass assignment.
 */
const validateTransactionCreatePayload = (
  body,
  { labelField, labelTitle, disallowReservedCategory = false }
) => {
  if (!isPlainObject(body)) {
    return { valid: false, message: "Request body must be a JSON object." };
  }

  const allowedKeys = new Set(["icon", labelField, "amount", "date"]);
  for (const key of Object.keys(body)) {
    if (!allowedKeys.has(key)) {
      return {
        valid: false,
        message: `Unsupported field "${key}" in request body.`,
      };
    }
  }

  const rawLabel = body[labelField];
  if (typeof rawLabel !== "string" || !rawLabel.trim()) {
    return { valid: false, message: `${labelTitle} is required.` };
  }
  const trimmedLabel = rawLabel.trim();
  if (trimmedLabel.length > MAX_LABEL_LENGTH) {
    return {
      valid: false,
      message: `${labelTitle} cannot exceed ${MAX_LABEL_LENGTH} characters.`,
    };
  }
  if (
    disallowReservedCategory &&
    trimmedLabel.toLowerCase() === RESERVED_OVERALL_CATEGORY
  ) {
    return {
      valid: false,
      message: `Category "${RESERVED_OVERALL_CATEGORY}" is reserved.`,
    };
  }

  const rawAmount = body.amount;
  if (
    typeof rawAmount !== "number" ||
    !Number.isFinite(rawAmount) ||
    rawAmount < MIN_AMOUNT
  ) {
    return {
      valid: false,
      message: "Amount must be a finite number of at least 0.01.",
    };
  }

  const dateResult = parseStrictTransactionDate(body.date);
  if (!dateResult.valid) {
    return { valid: false, message: dateResult.message };
  }

  let cleanIcon = "";
  const rawIcon = body.icon;
  if (rawIcon !== undefined && rawIcon !== null && rawIcon !== "") {
    if (typeof rawIcon !== "string") {
      return { valid: false, message: "Icon must be a string." };
    }
    const trimmedIcon = rawIcon.trim();
    if (trimmedIcon.length > MAX_ICON_LENGTH) {
      return {
        valid: false,
        message: `Icon cannot exceed ${MAX_ICON_LENGTH} characters.`,
      };
    }
    if (/^javascript:/i.test(trimmedIcon) || /^vbscript:/i.test(trimmedIcon)) {
      return { valid: false, message: "Invalid icon URL scheme." };
    }
    if (/^data:/i.test(trimmedIcon) && !SAFE_DATA_IMAGE_REGEX.test(trimmedIcon)) {
      return { valid: false, message: "Unsupported inline icon data format." };
    }
    cleanIcon = trimmedIcon;
  }

  return {
    valid: true,
    value: {
      [labelField]: trimmedLabel,
      amount: rawAmount,
      date: dateResult.value,
      icon: cleanIcon,
    },
  };
};

/**
 * Neutralizes spreadsheet formula injection in string cells without altering
 * numeric values, Date objects, or normal text.
 */
const sanitizeSpreadsheetCell = (value) => {
  if (typeof value !== "string") {
    return value;
  }
  if (FORMULA_PREFIX_REGEX.test(value)) {
    return `'${value}`;
  }
  return value;
};

const EXPENSE_EXPORT_COLUMNS = Object.freeze([
  { key: "category", header: "category", type: String },
  { key: "Amount", header: "Amount", type: Number },
  { key: "Date", header: "Date", type: Date, format: "yyyy-mm-dd" },
]);

const INCOME_EXPORT_COLUMNS = Object.freeze([
  { key: "Source", header: "Source", type: String },
  { key: "Amount", header: "Amount", type: Number },
  { key: "Date", header: "Date", type: Date, format: "yyyy-mm-dd" },
]);

const toTypedXlsxCell = (rawValue, column) => {
  if (rawValue === null || rawValue === undefined) {
    return { value: null };
  }

  if (column.type === Number) {
    const num = typeof rawValue === "number" ? rawValue : Number(rawValue);
    return Number.isFinite(num) ? { type: Number, value: num } : { value: null };
  }

  if (column.type === Date) {
    const dt = rawValue instanceof Date ? rawValue : new Date(rawValue);
    return Number.isNaN(dt.getTime())
      ? { value: null }
      : { type: Date, value: dt, format: column.format || "yyyy-mm-dd" };
  }

  if (column.type === Boolean) {
    return { type: Boolean, value: Boolean(rawValue) };
  }

  return { type: String, value: String(rawValue) };
};

/**
 * Serializes row objects into an isolated in-memory XLSX Buffer without writing to disk.
 * Requires an explicit columns definition so headers are never derived from rows[0].
 */
const buildXlsxBuffer = async (rows, sheetName, columns) => {
  if (!Array.isArray(columns) || columns.length === 0) {
    throw new Error("Explicit export columns schema is required");
  }

  const headerRow = columns.map((col) => ({
    value: col.header,
    fontWeight: "bold",
  }));

  const safeRows = Array.isArray(rows) ? rows : [];
  const dataRows = safeRows.map((row) =>
    columns.map((col) => toTypedXlsxCell(row?.[col.key], col))
  );

  return writeExcelFile([headerRow, ...dataRows], { sheet: sheetName }).toBuffer();
};

/**
 * Sends an isolated XLSX download buffer with strict headers.
 */
const sendXlsxDownload = (res, buffer, filename) => {
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).send(buffer);
};

module.exports = {
  RESERVED_OVERALL_CATEGORY,
  MIN_AMOUNT,
  MAX_LABEL_LENGTH,
  parseObjectIdStrict,
  extractAuthenticatedUserObjectId,
  parseStrictTransactionDate,
  validateTransactionCreatePayload,
  sanitizeSpreadsheetCell,
  buildXlsxBuffer,
  EXPENSE_EXPORT_COLUMNS,
  INCOME_EXPORT_COLUMNS,
  sendXlsxDownload,
};
