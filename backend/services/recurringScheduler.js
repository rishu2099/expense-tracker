const VALID_FREQUENCIES = Object.freeze([
  "daily",
  "weekly",
  "monthly",
  "yearly",
]);
const VALID_STATUSES = Object.freeze(["active", "paused", "completed"]);
const MAX_GENERATIONS_PER_SYNC = 60;
const MIN_SCHEDULE_YEAR = 2000;
const MAX_SCHEDULE_YEAR = 2100;
const MS_PER_DAY = 86_400_000;
const MS_PER_WEEK = 7 * MS_PER_DAY;
const MAX_UTC_DATE_MS = Date.UTC(MAX_SCHEDULE_YEAR, 11, 31, 0, 0, 0, 0);

const STRICT_DATE_STRING_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Creates a standardized Error with HTTP status and optional error code.
 */
const createScheduleError = (status, message, code = null) => {
  const err = new Error(message);
  err.status = status;
  if (code) {
    err.code = code;
  }
  return err;
};

/**
 * Checks whether a value is a valid JavaScript Date instance (not Invalid Date).
 */
const isValidDateInstance = (value) =>
  value instanceof Date && !Number.isNaN(value.getTime());

/**
 * Returns the exact number of days in a UTC calendar month (1-12).
 */
const getDaysInUtcMonth = (year, month1To12) => {
  if (
    typeof year !== "number" ||
    !Number.isInteger(year) ||
    typeof month1To12 !== "number" ||
    !Number.isInteger(month1To12) ||
    month1To12 < 1 ||
    month1To12 > 12
  ) {
    throw createScheduleError(400, "Invalid year or month for UTC calculation.");
  }
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
};

/**
 * Validates supported schedule year bounds (2000..2100).
 */
const assertSupportedYear = (year, fieldName = "date") => {
  if (
    typeof year !== "number" ||
    !Number.isInteger(year) ||
    year < MIN_SCHEDULE_YEAR ||
    year > MAX_SCHEDULE_YEAR
  ) {
    throw createScheduleError(
      400,
      `${fieldName} year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
    );
  }
};

/**
 * Parses a strict "YYYY-MM-DD" calendar string or valid JS Date instance
 * into a canonical UTC midnight Date (00:00:00.000Z) within years 2000..2100.
 * Explicitly rejects ISO datetime/offset strings and invalid calendar dates.
 */
const toUtcMidnightDate = (input, fieldName = "date") => {
  if (typeof input === "string") {
    const trimmed = input.trim();
    const match = trimmed.match(STRICT_DATE_STRING_REGEX);
    if (!match) {
      throw createScheduleError(
        400,
        `${fieldName} must be a strict YYYY-MM-DD calendar date string or valid Date.`
      );
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);

    assertSupportedYear(year, fieldName);

    if (month < 1 || month > 12) {
      throw createScheduleError(400, `${fieldName} has an invalid month.`);
    }

    const maxDay = getDaysInUtcMonth(year, month);
    if (day < 1 || day > maxDay) {
      throw createScheduleError(
        400,
        `${fieldName} has an invalid calendar day for ${year}-${String(month).padStart(2, "0")}.`
      );
    }

    return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
  }

  if (isValidDateInstance(input)) {
    const year = input.getUTCFullYear();
    const month = input.getUTCMonth();
    const day = input.getUTCDate();

    assertSupportedYear(year, fieldName);
    return new Date(Date.UTC(year, month, day, 0, 0, 0, 0));
  }

  throw createScheduleError(
    400,
    `${fieldName} must be a valid YYYY-MM-DD date string or Date instance.`
  );
};

/**
 * Strictly validates an already-stored rule schedule Date (such as active nextDueDate):
 * must be a valid Date instance at exact UTC midnight (00:00:00.000Z) within 2000..2100.
 */
const assertStrictUtcMidnightScheduleDate = (value, fieldName = "nextDueDate") => {
  if (!isValidDateInstance(value)) {
    throw createScheduleError(
      400,
      `${fieldName} must be a valid JavaScript Date instance.`
    );
  }

  assertSupportedYear(value.getUTCFullYear(), fieldName);

  if (
    value.getUTCHours() !== 0 ||
    value.getUTCMinutes() !== 0 ||
    value.getUTCSeconds() !== 0 ||
    value.getUTCMilliseconds() !== 0
  ) {
    throw createScheduleError(
      400,
      `${fieldName} must represent UTC midnight (00:00:00.000Z).`
    );
  }

  return new Date(value.getTime());
};

/**
 * Formats a valid Date as UTC "YYYY-MM-DD".
 */
const formatUtcDateString = (date) => {
  const utc = toUtcMidnightDate(date, "date");
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
};

/**
 * Validates and normalizes frequency against the supported allowlist.
 */
const assertValidFrequency = (frequency) => {
  if (typeof frequency !== "string" || !VALID_FREQUENCIES.includes(frequency)) {
    throw createScheduleError(
      400,
      `Frequency must be one of: ${VALID_FREQUENCIES.join(", ")}.`
    );
  }
  return frequency;
};

/**
 * Validates anchorDay (1..31) and anchorMonth (1..12) integers.
 */
const assertValidAnchors = ({
  frequency,
  anchorDay,
  anchorMonth,
  startUtc = null,
}) => {
  let resolvedDay = anchorDay;
  let resolvedMonth = anchorMonth;

  if (resolvedDay === undefined || resolvedDay === null) {
    if (startUtc) {
      resolvedDay = startUtc.getUTCDate();
    } else if (frequency === "monthly" || frequency === "yearly") {
      throw createScheduleError(
        400,
        "anchorDay (or startDate) is required for monthly and yearly schedules."
      );
    }
  }

  if (resolvedMonth === undefined || resolvedMonth === null) {
    if (startUtc) {
      resolvedMonth = startUtc.getUTCMonth() + 1;
    } else if (frequency === "yearly") {
      throw createScheduleError(
        400,
        "anchorMonth (or startDate) is required for yearly schedules."
      );
    }
  }

  if (resolvedDay !== undefined && resolvedDay !== null) {
    if (
      typeof resolvedDay !== "number" ||
      !Number.isInteger(resolvedDay) ||
      resolvedDay < 1 ||
      resolvedDay > 31
    ) {
      throw createScheduleError(
        400,
        "anchorDay must be an integer between 1 and 31."
      );
    }
  }

  if (resolvedMonth !== undefined && resolvedMonth !== null) {
    if (
      typeof resolvedMonth !== "number" ||
      !Number.isInteger(resolvedMonth) ||
      resolvedMonth < 1 ||
      resolvedMonth > 12
    ) {
      throw createScheduleError(
        400,
        "anchorMonth must be an integer between 1 and 12."
      );
    }
  }

  return {
    anchorDay: resolvedDay ?? null,
    anchorMonth: resolvedMonth ?? null,
  };
};

/**
 * Extracts canonical UTC anchorDay and anchorMonth from a start date.
 */
const extractScheduleAnchors = (startDate) => {
  const utc = toUtcMidnightDate(startDate, "startDate");
  return {
    anchorDay: utc.getUTCDate(),
    anchorMonth: utc.getUTCMonth() + 1,
  };
};

/**
 * Computes the next occurrence Date strictly in UTC after currentDueDate.
 * Throws SCHEDULE_YEAR_LIMIT (status 400) if advancing would exceed year 2100.
 */
const computeNextOccurrenceDate = ({
  currentDueDate,
  frequency,
  anchorDay,
  anchorMonth,
}) => {
  assertValidFrequency(frequency);
  const currentUtc = toUtcMidnightDate(currentDueDate, "currentDueDate");

  const y = currentUtc.getUTCFullYear();
  const m = currentUtc.getUTCMonth() + 1;
  const d = currentUtc.getUTCDate();

  let nextMs;

  if (frequency === "daily") {
    nextMs = currentUtc.getTime() + MS_PER_DAY;
  } else if (frequency === "weekly") {
    nextMs = currentUtc.getTime() + MS_PER_WEEK;
  } else if (frequency === "monthly") {
    if (
      typeof anchorDay !== "number" ||
      !Number.isInteger(anchorDay) ||
      anchorDay < 1 ||
      anchorDay > 31
    ) {
      throw createScheduleError(
        400,
        "anchorDay must be an integer between 1 and 31 for monthly schedules."
      );
    }

    const nextY = m === 12 ? y + 1 : y;
    const nextM = m === 12 ? 1 : m + 1;

    if (nextY > MAX_SCHEDULE_YEAR) {
      throw createScheduleError(
        400,
        `Next occurrence exceeds maximum supported year ${MAX_SCHEDULE_YEAR}.`,
        "SCHEDULE_YEAR_LIMIT"
      );
    }

    const clampedDay = Math.min(anchorDay, getDaysInUtcMonth(nextY, nextM));
    nextMs = Date.UTC(nextY, nextM - 1, clampedDay, 0, 0, 0, 0);
  } else {
    // yearly
    if (
      typeof anchorDay !== "number" ||
      !Number.isInteger(anchorDay) ||
      anchorDay < 1 ||
      anchorDay > 31
    ) {
      throw createScheduleError(
        400,
        "anchorDay must be an integer between 1 and 31 for yearly schedules."
      );
    }
    if (
      typeof anchorMonth !== "number" ||
      !Number.isInteger(anchorMonth) ||
      anchorMonth < 1 ||
      anchorMonth > 12
    ) {
      throw createScheduleError(
        400,
        "anchorMonth must be an integer between 1 and 12 for yearly schedules."
      );
    }

    const nextY = y + 1;
    if (nextY > MAX_SCHEDULE_YEAR) {
      throw createScheduleError(
        400,
        `Next occurrence exceeds maximum supported year ${MAX_SCHEDULE_YEAR}.`,
        "SCHEDULE_YEAR_LIMIT"
      );
    }

    const clampedDay = Math.min(
      anchorDay,
      getDaysInUtcMonth(nextY, anchorMonth)
    );
    nextMs = Date.UTC(nextY, anchorMonth - 1, clampedDay, 0, 0, 0, 0);
  }

  if (nextMs > MAX_UTC_DATE_MS) {
    throw createScheduleError(
      400,
      `Next occurrence exceeds maximum supported year ${MAX_SCHEDULE_YEAR}.`,
      "SCHEDULE_YEAR_LIMIT"
    );
  }

  return new Date(nextMs);
};

/**
 * Pure, deterministic due-occurrence planner for a single recurring rule.
 * Enforces hard maxOccurrences cap (1..60) per rule per sync run without mutating input.
 */
const computeDueOccurrences = ({
  rule,
  asOfDate,
  maxOccurrences = MAX_GENERATIONS_PER_SYNC,
}) => {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
    throw createScheduleError(400, "Recurring rule must be an object.");
  }

  if (
    typeof maxOccurrences !== "number" ||
    !Number.isInteger(maxOccurrences) ||
    maxOccurrences < 1 ||
    maxOccurrences > MAX_GENERATIONS_PER_SYNC
  ) {
    throw createScheduleError(
      400,
      `maxOccurrences must be an integer between 1 and ${MAX_GENERATIONS_PER_SYNC}.`
    );
  }

  if (typeof rule.status !== "string" || !VALID_STATUSES.includes(rule.status)) {
    throw createScheduleError(
      400,
      `Rule status must be one of: ${VALID_STATUSES.join(", ")}.`
    );
  }

  const frequency = assertValidFrequency(rule.frequency);
  const todayUtc = toUtcMidnightDate(asOfDate, "asOfDate");

  const hasStart = rule.startDate !== undefined && rule.startDate !== null;
  const startUtc = hasStart
    ? toUtcMidnightDate(rule.startDate, "startDate")
    : null;

  const hasEnd = rule.endDate !== undefined && rule.endDate !== null;
  const endUtc = hasEnd ? toUtcMidnightDate(rule.endDate, "endDate") : null;

  if (startUtc && endUtc && endUtc.getTime() < startUtc.getTime()) {
    throw createScheduleError(
      400,
      "endDate cannot be earlier than startDate."
    );
  }

  if (rule.status === "paused") {
    const pausedNextDue = assertStrictUtcMidnightScheduleDate(
      rule.nextDueDate,
      "nextDueDate"
    );
    if (startUtc && pausedNextDue.getTime() < startUtc.getTime()) {
      throw createScheduleError(
        400,
        "nextDueDate cannot be earlier than startDate."
      );
    }
    return {
      dueDates: [],
      nextDueDate: pausedNextDue,
      nextStatus: "paused",
      hasMoreBacklog: false,
    };
  }

  if (rule.status === "completed") {
    if (rule.nextDueDate !== null && rule.nextDueDate !== undefined) {
      throw createScheduleError(
        400,
        "Completed rules must have nextDueDate set to null."
      );
    }
    return {
      dueDates: [],
      nextDueDate: null,
      nextStatus: "completed",
      hasMoreBacklog: false,
    };
  }

  // Active rule: strictly validate nextDueDate and anchors (never return empty/completed on bad input)
  let cursor = assertStrictUtcMidnightScheduleDate(
    rule.nextDueDate,
    "nextDueDate"
  );

  if (startUtc && cursor.getTime() < startUtc.getTime()) {
    throw createScheduleError(
      400,
      "nextDueDate cannot be earlier than startDate."
    );
  }

  const { anchorDay, anchorMonth } = assertValidAnchors({
    frequency,
    anchorDay: rule.anchorDay,
    anchorMonth: rule.anchorMonth,
    startUtc,
  });

  // Case A: rule nextDueDate has already passed inclusive endDate
  if (endUtc && cursor.getTime() > endUtc.getTime()) {
    return {
      dueDates: [],
      nextDueDate: null,
      nextStatus: "completed",
      hasMoreBacklog: false,
    };
  }

  const effectiveCeilingMs = endUtc
    ? Math.min(todayUtc.getTime(), endUtc.getTime())
    : todayUtc.getTime();

  const dueDates = [];
  let completedByHorizon = false;

  while (cursor.getTime() <= effectiveCeilingMs && dueDates.length < maxOccurrences) {
    dueDates.push(new Date(cursor.getTime()));

    try {
      const candidateNext = computeNextOccurrenceDate({
        currentDueDate: cursor,
        frequency,
        anchorDay,
        anchorMonth,
      });

      cursor = candidateNext;

      if (endUtc && cursor.getTime() > endUtc.getTime()) {
        completedByHorizon = true;
        break;
      }
    } catch (err) {
      if (err && err.code === "SCHEDULE_YEAR_LIMIT") {
        completedByHorizon = true;
        break;
      }
      throw err;
    }
  }

  if (completedByHorizon || (endUtc && cursor.getTime() > endUtc.getTime())) {
    return {
      dueDates,
      nextDueDate: null,
      nextStatus: "completed",
      hasMoreBacklog: false,
    };
  }

  const hasMoreBacklog = cursor.getTime() <= effectiveCeilingMs;

  return {
    dueDates,
    nextDueDate: cursor,
    nextStatus: "active",
    hasMoreBacklog,
  };
};

/**
 * Pure O(1) computation of the resumed nextDueDate when transitioning paused -> active,
 * skipping any missed paused cycles without loops while preserving anchors.
 */
const computeResumedNextDueDate = ({ rule, resumeDate }) => {
  if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
    throw createScheduleError(400, "Recurring rule must be an object.");
  }

  if (
    rule.status !== undefined &&
    rule.status !== null &&
    (typeof rule.status !== "string" || !VALID_STATUSES.includes(rule.status))
  ) {
    throw createScheduleError(
      400,
      `Rule status must be one of: ${VALID_STATUSES.join(", ")}.`
    );
  }

  if (rule.status === "completed") {
    throw createScheduleError(
      400,
      "Completed recurring rules cannot be resumed."
    );
  }

  const frequency = assertValidFrequency(rule.frequency);
  const resumeUtc = toUtcMidnightDate(resumeDate, "resumeDate");

  const hasStart = rule.startDate !== undefined && rule.startDate !== null;
  const startUtc = hasStart
    ? toUtcMidnightDate(rule.startDate, "startDate")
    : null;

  const hasNext = rule.nextDueDate !== undefined && rule.nextDueDate !== null;
  const nextUtc = hasNext
    ? assertStrictUtcMidnightScheduleDate(rule.nextDueDate, "nextDueDate")
    : null;

  if (!startUtc && !nextUtc) {
    throw createScheduleError(
      400,
      "At least one of nextDueDate or startDate is required to resume a schedule."
    );
  }

  if (startUtc && nextUtc && nextUtc.getTime() < startUtc.getTime()) {
    throw createScheduleError(
      400,
      "nextDueDate cannot be earlier than startDate."
    );
  }

  const hasEnd = rule.endDate !== undefined && rule.endDate !== null;
  const endUtc = hasEnd ? toUtcMidnightDate(rule.endDate, "endDate") : null;

  if (startUtc && endUtc && endUtc.getTime() < startUtc.getTime()) {
    throw createScheduleError(
      400,
      "endDate cannot be earlier than startDate."
    );
  }

  const { anchorDay, anchorMonth } = assertValidAnchors({
    frequency,
    anchorDay: rule.anchorDay,
    anchorMonth: rule.anchorMonth,
    startUtc,
  });

  const cursor = nextUtc || startUtc;
  let targetMs;

  if (cursor.getTime() >= resumeUtc.getTime()) {
    targetMs = cursor.getTime();
  } else if (frequency === "daily") {
    const days = Math.ceil((resumeUtc.getTime() - cursor.getTime()) / MS_PER_DAY);
    targetMs = cursor.getTime() + days * MS_PER_DAY;
  } else if (frequency === "weekly") {
    const weeks = Math.ceil(
      (resumeUtc.getTime() - cursor.getTime()) / MS_PER_WEEK
    );
    targetMs = cursor.getTime() + weeks * MS_PER_WEEK;
  } else if (frequency === "monthly") {
    const ry = resumeUtc.getUTCFullYear();
    const rm = resumeUtc.getUTCMonth() + 1;
    const cand1Ms = Date.UTC(
      ry,
      rm - 1,
      Math.min(anchorDay, getDaysInUtcMonth(ry, rm)),
      0,
      0,
      0,
      0
    );

    if (cand1Ms >= resumeUtc.getTime()) {
      targetMs = cand1Ms;
    } else {
      const nextY = rm === 12 ? ry + 1 : ry;
      const nextM = rm === 12 ? 1 : rm + 1;
      if (nextY > MAX_SCHEDULE_YEAR) {
        return { nextDueDate: null, nextStatus: "completed" };
      }
      targetMs = Date.UTC(
        nextY,
        nextM - 1,
        Math.min(anchorDay, getDaysInUtcMonth(nextY, nextM)),
        0,
        0,
        0,
        0
      );
    }
  } else {
    // yearly
    const ry = resumeUtc.getUTCFullYear();
    const cand1Ms = Date.UTC(
      ry,
      anchorMonth - 1,
      Math.min(anchorDay, getDaysInUtcMonth(ry, anchorMonth)),
      0,
      0,
      0,
      0
    );

    if (cand1Ms >= resumeUtc.getTime()) {
      targetMs = cand1Ms;
    } else {
      const nextY = ry + 1;
      if (nextY > MAX_SCHEDULE_YEAR) {
        return { nextDueDate: null, nextStatus: "completed" };
      }
      targetMs = Date.UTC(
        nextY,
        anchorMonth - 1,
        Math.min(anchorDay, getDaysInUtcMonth(nextY, anchorMonth)),
        0,
        0,
        0,
        0
      );
    }
  }

  if (
    targetMs > MAX_UTC_DATE_MS ||
    (endUtc && targetMs > endUtc.getTime())
  ) {
    return {
      nextDueDate: null,
      nextStatus: "completed",
    };
  }

  return {
    nextDueDate: new Date(targetMs),
    nextStatus: "active",
  };
};

module.exports = {
  VALID_FREQUENCIES,
  VALID_STATUSES,
  MAX_GENERATIONS_PER_SYNC,
  MIN_SCHEDULE_YEAR,
  MAX_SCHEDULE_YEAR,
  isValidDateInstance,
  toUtcMidnightDate,
  assertStrictUtcMidnightScheduleDate,
  formatUtcDateString,
  getDaysInUtcMonth,
  extractScheduleAnchors,
  computeNextOccurrenceDate,
  computeDueOccurrences,
  computeResumedNextDueDate,
};
