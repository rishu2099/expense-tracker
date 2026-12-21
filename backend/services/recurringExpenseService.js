const crypto = require("crypto");
const mongoose = require("mongoose");
const { Types } = mongoose;
const RecurringExpense = require("../models/RecurringExpense");
const Expense = require("../models/Expense");
const {
  VALID_FREQUENCIES,
  MAX_GENERATIONS_PER_SYNC,
  MAX_SCHEDULE_YEAR,
  isValidDateInstance,
  toUtcMidnightDate,
  extractScheduleAnchors,
  computeNextOccurrenceDate,
  computeResumedNextDueDate,
} = require("./recurringScheduler");

const RESERVED_OVERALL_CATEGORY =
  RecurringExpense.RESERVED_OVERALL_CATEGORY || "__overall__";

const OBJECT_ID_HEX_REGEX = /^[a-fA-F0-9]{24}$/;
const MIN_AMOUNT = 0.01;
const MAX_TITLE_LENGTH = 100;
const MAX_CATEGORY_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_ICON_LENGTH = 120;

const LEASE_DURATION_MS = 30_000;
const LEASE_RENEWAL_THRESHOLD_MS = 10_000;
const SYNC_TIME_BUDGET_MS = 4_000;
const MAX_CAS_RETRIES = 3;
const READINESS_RECOVERY_COOLDOWN_MS = 30_000;

const ALLOWED_CREATE_FIELDS = new Set([
  "title",
  "category",
  "amount",
  "frequency",
  "startDate",
  "endDate",
  "description",
  "icon",
]);

const ALLOWED_UPDATE_FIELDS = new Set([
  "title",
  "category",
  "amount",
  "frequency",
  "startDate",
  "endDate",
  "description",
  "icon",
]);

const ALLOWED_STATUS_PATCH_FIELDS = new Set(["status"]);

const PROTECTED_RULE_FIELDS = new Set([
  "_id",
  "userId",
  "anchorDay",
  "anchorMonth",
  "nextDueDate",
  "lastGeneratedDate",
  "generatedCount",
  "status",
  "processingLockUntil",
  "processingLockToken",
  "createdAt",
  "updatedAt",
  "__v",
]);

let recurringReady = false;
let lastReadinessAttemptAt = 0;
let inFlightReadinessPromise = null;
const inFlightSyncByUser = new Map();

/**
 * Reset readiness immediately if the Mongoose connection drops so protected
 * endpoints fail closed until indexes and transaction support are re-verified.
 */
const registerConnectionListeners = () => {
  if (mongoose?.connection && typeof mongoose.connection.on === "function") {
    mongoose.connection.on("disconnected", () => {
      recurringReady = false;
    });
  }
};

registerConnectionListeners();

/**
 * Creates an Error instance with an explicit HTTP status code.
 */
const createHttpError = (status, message, code = null) => {
  const error = new Error(message);
  error.status = status;
  if (code) {
    error.code = code;
  }
  return error;
};

/**
 * Returns whether the recurring subsystem currently passes all index and transaction readiness checks.
 */
const isRecurringReady = () => recurringReady;

/**
 * Validates that the Expense collection has the exact partial unique index used
 * to guarantee idempotent per-occurrence expense creation.
 */
const verifyExpenseOccurrenceUniqueIndex = (indexes) => {
  if (!Array.isArray(indexes)) {
    throw createHttpError(
      503,
      "Unable to inspect Expense collection indexes for recurring expenses"
    );
  }

  const matched = indexes.find((idx) => {
    if (!idx || idx.unique !== true || !idx.key || typeof idx.key !== "object") {
      return false;
    }

    const keys = Object.keys(idx.key);
    const hasExactKey =
      keys.length === 3 &&
      idx.key.userId === 1 &&
      idx.key.recurringRuleId === 1 &&
      idx.key.occurrenceDate === 1;

    if (!hasExactKey) {
      return false;
    }

    const pfe = idx.partialFilterExpression;
    if (!pfe || typeof pfe !== "object") {
      return false;
    }

    const pfeKeys = Object.keys(pfe);
    return (
      pfeKeys.length === 2 &&
      pfe.recurringRuleId?.$type === "objectId" &&
      pfe.occurrenceDate?.$type === "date"
    );
  });

  if (!matched) {
    throw createHttpError(
      503,
      "Required partial unique index { userId: 1, recurringRuleId: 1, occurrenceDate: 1 } is missing on Expense collection"
    );
  }
};

/**
 * Validates that RecurringExpense has its required user scheduler and listing indexes.
 */
const verifyRecurringRuleIndexes = (indexes) => {
  if (!Array.isArray(indexes)) {
    throw createHttpError(
      503,
      "Unable to inspect RecurringExpense collection indexes"
    );
  }

  const hasSchedulerIndex = indexes.some((idx) => {
    if (!idx || !idx.key || typeof idx.key !== "object") return false;
    const keys = Object.keys(idx.key);
    return (
      keys.length === 3 &&
      idx.key.userId === 1 &&
      idx.key.status === 1 &&
      idx.key.nextDueDate === 1
    );
  });

  const hasListIndex = indexes.some((idx) => {
    if (!idx || !idx.key || typeof idx.key !== "object") return false;
    const keys = Object.keys(idx.key);
    return (
      keys.length === 2 &&
      idx.key.userId === 1 &&
      idx.key.createdAt === -1
    );
  });

  if (!hasSchedulerIndex || !hasListIndex) {
    throw createHttpError(
      503,
      "Required compound indexes are missing on RecurringExpense collection"
    );
  }
};

/**
 * Verifies live MongoDB multi-document transaction capability via admin hello.
 */
const verifyMongoTransactionSupport = async () => {
  const db = mongoose?.connection?.db;
  if (!db || typeof db.admin !== "function") {
    throw createHttpError(
      503,
      "MongoDB connection is unavailable for recurring expense transactions"
    );
  }

  const adminDb = db.admin();
  const hello = await adminDb.command({ hello: 1 });
  const isReplicaOrSharded =
    Boolean(hello?.setName) || hello?.msg === "isdbgrid";
  const hasLogicalSessions =
    hello?.logicalSessionTimeoutMinutes !== undefined &&
    hello?.logicalSessionTimeoutMinutes !== null;

  if (!isReplicaOrSharded || !hasLogicalSessions) {
    throw createHttpError(
      503,
      "MongoDB multi-document transactions require a replica set or sharded cluster with logical sessions"
    );
  }
};

/**
 * Creates missing targeted indexes (never syncIndexes) and verifies index and
 * transaction readiness before marking the recurring subsystem ready.
 */
const ensureRecurringIndexesReady = async () => {
  if (inFlightReadinessPromise) {
    return inFlightReadinessPromise;
  }

  inFlightReadinessPromise = (async () => {
    lastReadinessAttemptAt = Date.now();
    try {
      await Promise.all([
        Expense.createIndexes(),
        RecurringExpense.createIndexes(),
      ]);

      const [expenseIndexes, recurringIndexes] = await Promise.all([
        Expense.collection.indexes(),
        RecurringExpense.collection.indexes(),
      ]);

      verifyExpenseOccurrenceUniqueIndex(expenseIndexes);
      verifyRecurringRuleIndexes(recurringIndexes);
      await verifyMongoTransactionSupport();

      recurringReady = true;
      return { ready: true };
    } catch (error) {
      recurringReady = false;
      throw error;
    } finally {
      inFlightReadinessPromise = null;
    }
  })();

  return inFlightReadinessPromise;
};

/**
 * Attempts throttled lazy recovery when not ready, then fails closed with HTTP 503.
 */
const ensureReadyOrRecover = async () => {
  if (recurringReady) {
    return;
  }

  const now = Date.now();
  const canRetry =
    lastReadinessAttemptAt === 0 ||
    now - lastReadinessAttemptAt >= READINESS_RECOVERY_COOLDOWN_MS;

  if (canRetry) {
    try {
      await ensureRecurringIndexesReady();
    } catch (_) {
      // Fail closed below with HTTP 503
    }
  }

  if (!recurringReady) {
    throw createHttpError(
      503,
      "Recurring expenses service is temporarily unavailable while database readiness checks fail"
    );
  }
};

/**
 * Parses and validates a strict 24-hex ObjectId or Types.ObjectId.
 */
const parseObjectId = (value, label = "ID", invalidStatus = 400) => {
  if (value instanceof Types.ObjectId) {
    return value;
  }

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (OBJECT_ID_HEX_REGEX.test(trimmed)) {
      return new Types.ObjectId(trimmed);
    }
  }

  throw createHttpError(invalidStatus, `Invalid ${label}`);
};

const toUserObjectId = (userId) => {
  if (userId === undefined || userId === null || userId === "") {
    throw createHttpError(401, "Not authorized");
  }
  return parseObjectId(userId, "userId", 401);
};

/**
 * Validates a positive finite number >= 0.01 rounded cleanly to currency precision.
 */
const parseStrictAmount = (rawAmount) => {
  if (typeof rawAmount !== "number" || !Number.isFinite(rawAmount)) {
    throw createHttpError(400, "amount must be a finite number");
  }
  const rounded = Math.round(rawAmount * 100) / 100;
  if (rounded < MIN_AMOUNT) {
    throw createHttpError(400, "amount must be at least 0.01");
  }
  return rounded;
};

const parseRequiredTrimmedString = (raw, fieldName, maxLength) => {
  if (typeof raw !== "string") {
    throw createHttpError(400, `${fieldName} must be a non-empty string`);
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw createHttpError(400, `${fieldName} is required`);
  }
  if (trimmed.length > maxLength) {
    throw createHttpError(
      400,
      `${fieldName} cannot exceed ${maxLength} characters`
    );
  }
  if (
    fieldName === "category" &&
    trimmed.toLowerCase() === RESERVED_OVERALL_CATEGORY.toLowerCase()
  ) {
    throw createHttpError(400, "This category name is reserved");
  }
  return trimmed;
};

const parseOptionalTrimmedString = (raw, fieldName, maxLength) => {
  if (raw === undefined || raw === null) {
    return "";
  }
  if (typeof raw !== "string") {
    throw createHttpError(400, `${fieldName} must be a string`);
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxLength) {
    throw createHttpError(
      400,
      `${fieldName} cannot exceed ${maxLength} characters`
    );
  }
  return trimmed;
};

const parseFrequency = (raw) => {
  if (typeof raw !== "string" || !VALID_FREQUENCIES.includes(raw)) {
    throw createHttpError(
      400,
      `frequency must be one of: ${VALID_FREQUENCIES.join(", ")}`
    );
  }
  return raw;
};

/**
 * Enforces an allowlist and rejects protected internal fields on request payloads.
 */
const assertAllowedPayloadKeys = (payload, allowedKeys, options = {}) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Request body must be a JSON object");
  }

  const protectedExclusions = options.protectedExclusions || new Set();

  for (const key of Object.keys(payload)) {
    if (
      PROTECTED_RULE_FIELDS.has(key) &&
      !protectedExclusions.has(key)
    ) {
      throw createHttpError(400, `Field "${key}" cannot be set directly`);
    }
    if (!allowedKeys.has(key)) {
      throw createHttpError(400, `Unsupported field "${key}"`);
    }
  }
};

/**
 * Strips lock/internal lease metadata before returning RecurringExpense documents to clients.
 */
const sanitizeRecurringRule = (doc) => {
  if (!doc) return null;
  const plain =
    typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete plain.processingLockToken;
  delete plain.processingLockUntil;
  return plain;
};

/**
 * Computes the next cursor status & nextDueDate after committing an occurrence on occDate.
 */
const computeNextCursorAfterOccurrence = (rule, occDate) => {
  let nextDueDate;
  try {
    nextDueDate = computeNextOccurrenceDate({
      currentDueDate: occDate,
      frequency: rule.frequency,
      anchorDay: rule.anchorDay,
      anchorMonth: rule.anchorMonth,
    });
  } catch (error) {
    if (error?.code === "SCHEDULE_YEAR_LIMIT") {
      return { status: "completed", nextDueDate: null };
    }
    throw error;
  }

  if (
    !nextDueDate ||
    (rule.endDate &&
      isValidDateInstance(rule.endDate) &&
      nextDueDate.getTime() > rule.endDate.getTime())
  ) {
    return { status: "completed", nextDueDate: null };
  }

  return {
    status: "active",
    nextDueDate,
  };
};

/**
 * Creates a new recurring expense rule with server-derived anchors and initial schedule cursor.
 */
const createRecurringExpenseForUser = async (userId, payload) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  assertAllowedPayloadKeys(payload, ALLOWED_CREATE_FIELDS);

  const title = parseRequiredTrimmedString(
    payload.title,
    "title",
    MAX_TITLE_LENGTH
  );
  const category = parseRequiredTrimmedString(
    payload.category,
    "category",
    MAX_CATEGORY_LENGTH
  );
  const amount = parseStrictAmount(payload.amount);
  const frequency = parseFrequency(payload.frequency);
  const startDate = toUtcMidnightDate(payload.startDate, "startDate");

  let endDate = null;
  if (
    payload.endDate !== undefined &&
    payload.endDate !== null &&
    payload.endDate !== ""
  ) {
    endDate = toUtcMidnightDate(payload.endDate, "endDate");
    if (endDate.getTime() < startDate.getTime()) {
      throw createHttpError(
        400,
        "endDate cannot be earlier than startDate"
      );
    }
  }

  const description = parseOptionalTrimmedString(
    payload.description,
    "description",
    MAX_DESCRIPTION_LENGTH
  );
  const icon = parseOptionalTrimmedString(
    payload.icon,
    "icon",
    MAX_ICON_LENGTH
  );

  const { anchorDay, anchorMonth } = extractScheduleAnchors(
    startDate,
    frequency
  );

  const created = await RecurringExpense.create({
    userId: userObjectId,
    title,
    category,
    amount,
    frequency,
    anchorDay,
    anchorMonth,
    startDate,
    endDate,
    nextDueDate: new Date(startDate.getTime()),
    lastGeneratedDate: null,
    generatedCount: 0,
    status: "active",
    description,
    icon,
    processingLockUntil: null,
    processingLockToken: null,
  });

  return sanitizeRecurringRule(created);
};

/**
 * Computes schedule fields during a PUT edit without touching generatedCount or lastGeneratedDate.
 */
const buildRescheduledFieldsForUpdate = (
  currentRule,
  nextFrequency,
  nextStartDate,
  nextEndDate
) => {
  const { anchorDay, anchorMonth } = extractScheduleAnchors(
    nextStartDate,
    nextFrequency
  );

  let baselineDate;
  if (isValidDateInstance(currentRule.lastGeneratedDate)) {
    baselineDate = new Date(
      Date.UTC(
        currentRule.lastGeneratedDate.getUTCFullYear(),
        currentRule.lastGeneratedDate.getUTCMonth(),
        currentRule.lastGeneratedDate.getUTCDate() + 1,
        0,
        0,
        0,
        0
      )
    );
    if (baselineDate.getTime() < nextStartDate.getTime()) {
      baselineDate = new Date(nextStartDate.getTime());
    }
  } else {
    baselineDate = new Date(nextStartDate.getTime());
  }

  if (baselineDate.getUTCFullYear() > MAX_SCHEDULE_YEAR) {
    return {
      anchorDay,
      anchorMonth,
      status: "completed",
      nextDueDate: null,
    };
  }

  const anchorChanged =
    nextFrequency !== currentRule.frequency ||
    nextStartDate.getTime() !== currentRule.startDate.getTime();

  let candidateNextDue = null;
  let candidateStatus = currentRule.status;

  if (!anchorChanged && isValidDateInstance(currentRule.nextDueDate)) {
    candidateNextDue = new Date(currentRule.nextDueDate.getTime());
  } else {
    const simulated = computeResumedNextDueDate({
      rule: {
        status: "paused",
        frequency: nextFrequency,
        anchorDay,
        anchorMonth,
        startDate: nextStartDate,
        endDate: nextEndDate,
        nextDueDate: nextStartDate,
      },
      resumeDate: baselineDate,
    });
    candidateNextDue = simulated.nextDueDate;
    if (simulated.nextStatus === "completed") {
      candidateStatus = "completed";
    }
  }

  if (
    nextEndDate &&
    candidateNextDue &&
    candidateNextDue.getTime() > nextEndDate.getTime()
  ) {
    candidateStatus = "completed";
    candidateNextDue = null;
  }

  if (candidateStatus === "completed") {
    candidateNextDue = null;
  }

  return {
    anchorDay,
    anchorMonth,
    status: candidateStatus,
    nextDueDate: candidateNextDue,
  };
};

/**
 * Updates a recurring expense rule using optimistic __v CAS and lock fencing so
 * active scheduler runs cannot race with user edits or lose cursor updates.
 */
const updateRecurringExpenseForUser = async (userId, ruleId, payload) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  const parsedRuleId = parseObjectId(ruleId, "recurringRuleId");
  assertAllowedPayloadKeys(payload, ALLOWED_UPDATE_FIELDS);

  const keys = Object.keys(payload);
  if (keys.length === 0) {
    throw createHttpError(400, "At least one editable field is required");
  }

  const validatedUpdates = {};
  if ("title" in payload) {
    validatedUpdates.title = parseRequiredTrimmedString(
      payload.title,
      "title",
      MAX_TITLE_LENGTH
    );
  }
  if ("category" in payload) {
    validatedUpdates.category = parseRequiredTrimmedString(
      payload.category,
      "category",
      MAX_CATEGORY_LENGTH
    );
  }
  if ("amount" in payload) {
    validatedUpdates.amount = parseStrictAmount(payload.amount);
  }
  if ("description" in payload) {
    validatedUpdates.description = parseOptionalTrimmedString(
      payload.description,
      "description",
      MAX_DESCRIPTION_LENGTH
    );
  }
  if ("icon" in payload) {
    validatedUpdates.icon = parseOptionalTrimmedString(
      payload.icon,
      "icon",
      MAX_ICON_LENGTH
    );
  }

  const hasFrequencyChange = "frequency" in payload;
  const hasStartDateChange = "startDate" in payload;
  const hasEndDateChange = "endDate" in payload;
  const parsedFrequency = hasFrequencyChange
    ? parseFrequency(payload.frequency)
    : undefined;
  const parsedStartDate = hasStartDateChange
    ? toUtcMidnightDate(payload.startDate, "startDate")
    : undefined;

  let parsedEndDateProvided = false;
  let parsedEndDate = null;
  if (hasEndDateChange) {
    parsedEndDateProvided = true;
    if (
      payload.endDate !== undefined &&
      payload.endDate !== null &&
      payload.endDate !== ""
    ) {
      parsedEndDate = toUtcMidnightDate(payload.endDate, "endDate");
    }
  }

  const scheduleFieldsTouched =
    hasFrequencyChange || hasStartDateChange || hasEndDateChange;

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const current = await RecurringExpense.findOne({
      _id: parsedRuleId,
      userId: userObjectId,
    });

    if (!current) {
      throw createHttpError(404, "Recurring expense rule not found");
    }

    const setFields = {
      ...validatedUpdates,
      processingLockToken: null,
      processingLockUntil: null,
    };

    if (scheduleFieldsTouched) {
      if (current.status === "completed") {
        throw createHttpError(
          400,
          "Completed recurring expenses cannot have their schedule modified"
        );
      }

      const nextFrequency = parsedFrequency ?? current.frequency;
      const nextStartDate = parsedStartDate ?? current.startDate;
      const nextEndDate = parsedEndDateProvided
        ? parsedEndDate
        : current.endDate || null;

      if (
        hasStartDateChange &&
        isValidDateInstance(current.lastGeneratedDate)
      ) {
        const lastGeneratedUtcMs = Date.UTC(
          current.lastGeneratedDate.getUTCFullYear(),
          current.lastGeneratedDate.getUTCMonth(),
          current.lastGeneratedDate.getUTCDate(),
          0,
          0,
          0,
          0
        );
        if (nextStartDate.getTime() > lastGeneratedUtcMs) {
          throw createHttpError(
            400,
            "startDate cannot be later than lastGeneratedDate"
          );
        }
      }

      if (nextEndDate && nextEndDate.getTime() < nextStartDate.getTime()) {
        throw createHttpError(
          400,
          "endDate cannot be earlier than startDate"
        );
      }

      const rescheduled = buildRescheduledFieldsForUpdate(
        current,
        nextFrequency,
        nextStartDate,
        nextEndDate
      );

      setFields.frequency = nextFrequency;
      setFields.startDate = nextStartDate;
      setFields.endDate = nextEndDate;
      setFields.anchorDay = rescheduled.anchorDay;
      setFields.anchorMonth = rescheduled.anchorMonth;
      setFields.status = rescheduled.status;
      setFields.nextDueDate = rescheduled.nextDueDate;
    }

    const updated = await RecurringExpense.findOneAndUpdate(
      {
        _id: current._id,
        userId: userObjectId,
        __v: current.__v,
      },
      {
        $set: setFields,
        $inc: { __v: 1 },
      },
      { returnDocument: "after" }
    );

    if (updated) {
      return sanitizeRecurringRule(updated);
    }
  }

  throw createHttpError(
    409,
    "Recurring expense was modified concurrently; please retry"
  );
};

/**
 * Pauses or resumes a recurring expense rule using fresh __v CAS retries and lock fencing.
 */
const updateRecurringExpenseStatusForUser = async (
  userId,
  ruleId,
  payload
) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  const parsedRuleId = parseObjectId(ruleId, "recurringRuleId");
  assertAllowedPayloadKeys(payload, ALLOWED_STATUS_PATCH_FIELDS, {
    protectedExclusions: ALLOWED_STATUS_PATCH_FIELDS,
  });

  const targetStatus = payload.status;
  if (targetStatus !== "paused" && targetStatus !== "active") {
    throw createHttpError(
      400,
      'status must be either "paused" or "active"'
    );
  }

  for (let attempt = 0; attempt < MAX_CAS_RETRIES; attempt += 1) {
    const current = await RecurringExpense.findOne({
      _id: parsedRuleId,
      userId: userObjectId,
    });

    if (!current) {
      throw createHttpError(404, "Recurring expense rule not found");
    }

    if (current.status === "completed") {
      throw createHttpError(
        400,
        "Completed recurring expenses cannot change status"
      );
    }

    const setFields = {
      processingLockToken: null,
      processingLockUntil: null,
    };

    if (targetStatus === "paused") {
      setFields.status = "paused";
    } else if (current.status === "paused") {
      const todayUtc = toUtcMidnightDate(new Date(), "today");
      const resumed = computeResumedNextDueDate({
        rule: current,
        resumeDate: todayUtc,
      });
      setFields.status = resumed.nextStatus;
      setFields.nextDueDate = resumed.nextDueDate;
    } else {
      setFields.status = "active";
    }

    const updated = await RecurringExpense.findOneAndUpdate(
      {
        _id: current._id,
        userId: userObjectId,
        __v: current.__v,
      },
      {
        $set: setFields,
        $inc: { __v: 1 },
      },
      { returnDocument: "after" }
    );

    if (updated) {
      return sanitizeRecurringRule(updated);
    }
  }

  throw createHttpError(
    409,
    "Recurring expense status change conflicted with a concurrent update; please retry"
  );
};

/**
 * Deletes only the RecurringExpense rule while preserving already-generated Expense documents.
 */
const deleteRecurringExpenseForUser = async (userId, ruleId) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  const parsedRuleId = parseObjectId(ruleId, "recurringRuleId");

  const deleted = await RecurringExpense.findOneAndDelete({
    _id: parsedRuleId,
    userId: userObjectId,
  });

  if (!deleted) {
    throw createHttpError(404, "Recurring expense rule not found");
  }

  return sanitizeRecurringRule(deleted);
};

const OCCURRENCE_UNIQUE_INDEX_REGEX =
  /(?:^|[^a-zA-Z0-9_-])userId_1_recurringRuleId_1_occurrenceDate_1(?:$|[^a-zA-Z0-9_-])/;

/**
 * Inspects a transaction error to confirm it is specifically a duplicate key error on
 * the Expense partial unique occurrence index { userId, recurringRuleId, occurrenceDate }.
 */
const isOccurrenceDuplicateKeyError = (error) => {
  if (!error || error.code !== 11000) {
    return false;
  }

  if (error.keyPattern && typeof error.keyPattern === "object") {
    const keys = Object.keys(error.keyPattern);
    return (
      keys.length === 3 &&
      "userId" in error.keyPattern &&
      "recurringRuleId" in error.keyPattern &&
      "occurrenceDate" in error.keyPattern
    );
  }

  if (typeof error.message === "string") {
    return OCCURRENCE_UNIQUE_INDEX_REGEX.test(error.message);
  }

  return false;
};

/**
 * Executes a single-occurrence transaction that advances RecurringExpense FIRST
 * (CAS + token + unexpired lease + active status) and inserts Expense SECOND.
 */
const commitSingleOccurrenceTransaction = async (
  userObjectId,
  currentRule,
  occDate,
  lockToken,
  nextCursor
) => {
  const session = await mongoose.startSession();
  try {
    const committedRule = await session.withTransaction(async () => {
      const txNow = new Date();
      const advancedRule = await RecurringExpense.findOneAndUpdate(
        {
          _id: currentRule._id,
          userId: userObjectId,
          status: "active",
          nextDueDate: occDate,
          processingLockToken: lockToken,
          processingLockUntil: { $gt: txNow },
          __v: currentRule.__v,
        },
        {
          $set: {
            lastGeneratedDate: occDate,
            nextDueDate: nextCursor.nextDueDate,
            status: nextCursor.status,
          },
          $inc: {
            generatedCount: 1,
            __v: 1,
          },
        },
        {
          session,
          returnDocument: "after",
        }
      );

      if (!advancedRule) {
        throw createHttpError(
          409,
          "Recurring rule ownership or version became stale before occurrence commit",
          "SYNC_STATE_STALE"
        );
      }

      await Expense.create(
        [
          {
            userId: userObjectId,
            title: advancedRule.title,
            category: advancedRule.category,
            amount: advancedRule.amount,
            date: occDate,
            description: advancedRule.description || "",
            icon: advancedRule.icon || "",
            recurringRuleId: advancedRule._id,
            occurrenceDate: occDate,
          },
        ],
        { session }
      );

      return advancedRule;
    });

    return committedRule;
  } finally {
    await session.endSession();
  }
};

/**
 * Recovers outside an aborted transaction when Expense.create hit E11000 on the
 * occurrence unique index while RecurringExpense cursor still points to occDate.
 */
const recoverOccurrenceDuplicateOutsideTransaction = async (
  userObjectId,
  ruleId,
  occDate,
  lockToken,
  originalError
) => {
  if (!isOccurrenceDuplicateKeyError(originalError)) {
    throw originalError;
  }

  const existingExpense = await Expense.findOne({
    userId: userObjectId,
    recurringRuleId: ruleId,
    occurrenceDate: occDate,
  });

  if (
    !existingExpense ||
    !isValidDateInstance(existingExpense.date) ||
    existingExpense.date.getTime() !== occDate.getTime()
  ) {
    throw originalError;
  }

  const freshRule = await RecurringExpense.findOne({
    _id: ruleId,
    userId: userObjectId,
  });

  if (
    !freshRule ||
    freshRule.status !== "active" ||
    !isValidDateInstance(freshRule.nextDueDate) ||
    freshRule.nextDueDate.getTime() !== occDate.getTime() ||
    freshRule.processingLockToken !== lockToken ||
    !isValidDateInstance(freshRule.processingLockUntil) ||
    freshRule.processingLockUntil.getTime() <= Date.now()
  ) {
    return null;
  }

  const nextCursor = computeNextCursorAfterOccurrence(freshRule, occDate);

  const advancedRule = await RecurringExpense.findOneAndUpdate(
    {
      _id: freshRule._id,
      userId: userObjectId,
      status: "active",
      nextDueDate: occDate,
      processingLockToken: lockToken,
      processingLockUntil: { $gt: new Date() },
      __v: freshRule.__v,
    },
    {
      $set: {
        lastGeneratedDate: occDate,
        nextDueDate: nextCursor.nextDueDate,
        status: nextCursor.status,
      },
      $inc: {
        generatedCount: 1,
        __v: 1,
      },
    },
    { returnDocument: "after" }
  );

  return advancedRule;
};

/**
 * Processes due occurrences for a single claimed recurring expense rule while
 * enforcing lease renewal, 60-occurrence cap, time budget, and token-guarded release.
 */
const processClaimedRule = async (
  userObjectId,
  claimedRule,
  lockToken,
  todayUtc,
  syncStartedAt
) => {
  let currentRule = claimedRule;
  let generated = 0;
  let recoveredDuplicates = 0;
  let hitTimeBudget = false;

  try {
    while (
      currentRule &&
      currentRule.status === "active" &&
      isValidDateInstance(currentRule.nextDueDate) &&
      currentRule.nextDueDate.getTime() <= todayUtc.getTime()
    ) {
      if (generated >= MAX_GENERATIONS_PER_SYNC) {
        break;
      }

      if (Date.now() - syncStartedAt >= SYNC_TIME_BUDGET_MS) {
        hitTimeBudget = true;
        break;
      }

      const occDate = new Date(currentRule.nextDueDate.getTime());

      // Complete rule immediately without generating an Expense if nextDueDate sits past endDate
      if (
        currentRule.endDate &&
        isValidDateInstance(currentRule.endDate) &&
        occDate.getTime() > currentRule.endDate.getTime()
      ) {
        const completedRule = await RecurringExpense.findOneAndUpdate(
          {
            _id: currentRule._id,
            userId: userObjectId,
            status: "active",
            processingLockToken: lockToken,
            processingLockUntil: { $gt: new Date() },
            __v: currentRule.__v,
          },
          {
            $set: {
              status: "completed",
              nextDueDate: null,
            },
            $inc: { __v: 1 },
          },
          { returnDocument: "after" }
        );
        currentRule = completedRule;
        break;
      }

      // Renew lease if under threshold before opening a per-occurrence transaction
      if (
        !isValidDateInstance(currentRule.processingLockUntil) ||
        currentRule.processingLockUntil.getTime() - Date.now() <
        LEASE_RENEWAL_THRESHOLD_MS
      ) {
        const renewNow = new Date();
        const renewed = await RecurringExpense.findOneAndUpdate(
          {
            _id: currentRule._id,
            userId: userObjectId,
            status: "active",
            processingLockToken: lockToken,
            processingLockUntil: { $gt: renewNow },
            __v: currentRule.__v,
          },
          {
            $set: {
              processingLockUntil: new Date(
                renewNow.getTime() + LEASE_DURATION_MS
              ),
            },
            $inc: { __v: 1 },
          },
          { returnDocument: "after" }
        );

        if (!renewed) {
          break;
        }
        currentRule = renewed;
      }

      const nextCursor = computeNextCursorAfterOccurrence(currentRule, occDate);

      try {
        const committed = await commitSingleOccurrenceTransaction(
          userObjectId,
          currentRule,
          occDate,
          lockToken,
          nextCursor
        );
        currentRule = committed;
        generated += 1;
      } catch (error) {
        if (error?.code === "SYNC_STATE_STALE") {
          break;
        }

        if (isOccurrenceDuplicateKeyError(error)) {
          const recovered = await recoverOccurrenceDuplicateOutsideTransaction(
            userObjectId,
            currentRule._id,
            occDate,
            lockToken,
            error
          );
          if (!recovered) {
            break;
          }
          currentRule = recovered;
          generated += 1;
          recoveredDuplicates += 1;
          continue;
        }

        throw error;
      }
    }
  } finally {
    try {
      await RecurringExpense.updateOne(
        {
          _id: claimedRule._id,
          processingLockToken: lockToken,
        },
        {
          $set: {
            processingLockToken: null,
            processingLockUntil: null,
          },
        }
      );
    } catch (_) {
      // Do not mask primary sync result or error on best-effort lock cleanup
    }
  }

  return {
    generated,
    recoveredDuplicates,
    hitTimeBudget,
  };
};

/**
 * Synchronizes all due active recurring expense rules for a single authenticated user,
 * coalescing concurrent in-process triggers and isolating work per user and occurrence.
 */
const syncDueRecurringExpensesForUser = async (userId) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  const userKey = String(userObjectId);

  if (inFlightSyncByUser.has(userKey)) {
    return inFlightSyncByUser.get(userKey);
  }

  const syncPromise = (async () => {
    const syncStartedAt = Date.now();
    const todayUtc = toUtcMidnightDate(new Date(), "today");

    const candidateRules = await RecurringExpense.find({
      userId: userObjectId,
      status: "active",
      nextDueDate: { $lte: todayUtc },
      $or: [
        { processingLockUntil: null },
        { processingLockUntil: { $lte: new Date() } },
      ],
    })
      .sort({ nextDueDate: 1 })
      .select("_id")
      .lean();

    let totalGenerated = 0;
    let totalRecoveredDuplicates = 0;
    let processedRules = 0;
    let hitTimeBudget = false;

    for (const candidate of candidateRules) {
      if (Date.now() - syncStartedAt >= SYNC_TIME_BUDGET_MS) {
        hitTimeBudget = true;
        break;
      }

      const lockToken = crypto.randomUUID();
      const claimTime = new Date();
      const lockUntil = new Date(claimTime.getTime() + LEASE_DURATION_MS);

      const claimedRule = await RecurringExpense.findOneAndUpdate(
        {
          _id: candidate._id,
          userId: userObjectId,
          status: "active",
          nextDueDate: { $lte: todayUtc },
          $or: [
            { processingLockUntil: null },
            { processingLockUntil: { $lte: claimTime } },
          ],
        },
        {
          $set: {
            processingLockToken: lockToken,
            processingLockUntil: lockUntil,
          },
        },
        { returnDocument: "after" }
      );

      if (!claimedRule) {
        continue;
      }

      processedRules += 1;
      const ruleResult = await processClaimedRule(
        userObjectId,
        claimedRule,
        lockToken,
        todayUtc,
        syncStartedAt
      );

      totalGenerated += ruleResult.generated;
      totalRecoveredDuplicates += ruleResult.recoveredDuplicates;
      if (ruleResult.hitTimeBudget) {
        hitTimeBudget = true;
        break;
      }
    }

    return {
      skipped: false,
      processedRules,
      generatedCount: totalGenerated,
      recoveredDuplicates: totalRecoveredDuplicates,
      hitTimeBudget,
    };
  })();

  inFlightSyncByUser.set(userKey, syncPromise);
  try {
    return await syncPromise;
  } finally {
    if (inFlightSyncByUser.get(userKey) === syncPromise) {
      inFlightSyncByUser.delete(userKey);
    }
  }
};

/**
 * Best-effort sync helper for existing read endpoints (expenses, Excel, dashboard, budgets, AI).
 * Skips silently when readiness fails or when sync encounters a transient error so reads never fail.
 */
const syncDueRecurringExpensesBestEffort = async (userId) => {
  try {
    if (!recurringReady) {
      return { skipped: true, reason: "Recurring service not ready" };
    }
    return await syncDueRecurringExpensesForUser(userId);
  } catch (error) {
    return {
      skipped: true,
      reason: error?.message || "Recurring sync failed",
    };
  }
};

/**
 * Lists all recurring expense rules owned by the authenticated user after best-effort sync.
 */
const listRecurringExpensesForUser = async (userId) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);

  await syncDueRecurringExpensesBestEffort(userObjectId);

  const rules = await RecurringExpense.find({ userId: userObjectId })
    .sort({ createdAt: -1 })
    .lean();

  return rules.map(sanitizeRecurringRule);
};

/**
 * Returns the rule metadata and generated expense history owned by the authenticated user.
 */
const getRecurringExpenseHistoryForUser = async (userId, ruleId) => {
  await ensureReadyOrRecover();
  const userObjectId = toUserObjectId(userId);
  const parsedRuleId = parseObjectId(ruleId, "recurringRuleId");

  const rule = await RecurringExpense.findOne({
    _id: parsedRuleId,
    userId: userObjectId,
  }).lean();

  if (!rule) {
    throw createHttpError(404, "Recurring expense rule not found");
  }

  const expenses = await Expense.find({
    userId: userObjectId,
    recurringRuleId: rule._id,
  })
    .sort({ occurrenceDate: -1, date: -1, createdAt: -1 })
    .lean();

  return {
    rule: sanitizeRecurringRule(rule),
    expenses,
  };
};

/**
 * Maps service/Mongoose errors into clean HTTP status/payload pairs.
 */
const handleRecurringServiceError = (res, error) => {
  if (error && typeof error.status === "number") {
    return res.status(error.status).json({ message: error.message });
  }

  if (error && error.name === "ValidationError") {
    const firstMessage =
      Object.values(error.errors || {})[0]?.message ||
      "Invalid recurring expense payload";
    return res.status(400).json({ message: firstMessage });
  }

  if (error && error.name === "CastError") {
    return res.status(400).json({ message: "Invalid recurring expense ID" });
  }

  console.error("Recurring expense service error:", error);
  return res.status(500).json({ message: "Server error" });
};

/**
 * Test-only state reset helper for isolated unit tests.
 */
const _resetRecurringServiceStateForTest = () => {
  recurringReady = false;
  lastReadinessAttemptAt = 0;
  inFlightReadinessPromise = null;
  inFlightSyncByUser.clear();
};

module.exports = {
  LEASE_DURATION_MS,
  LEASE_RENEWAL_THRESHOLD_MS,
  SYNC_TIME_BUDGET_MS,
  MAX_CAS_RETRIES,
  READINESS_RECOVERY_COOLDOWN_MS,
  createHttpError,
  isRecurringReady,
  ensureRecurringIndexesReady,
  ensureReadyOrRecover,
  verifyExpenseOccurrenceUniqueIndex,
  verifyRecurringRuleIndexes,
  verifyMongoTransactionSupport,
  sanitizeRecurringRule,
  isOccurrenceDuplicateKeyError,
  computeNextCursorAfterOccurrence,
  createRecurringExpenseForUser,
  updateRecurringExpenseForUser,
  updateRecurringExpenseStatusForUser,
  deleteRecurringExpenseForUser,
  listRecurringExpensesForUser,
  getRecurringExpenseHistoryForUser,
  syncDueRecurringExpensesForUser,
  syncDueRecurringExpensesBestEffort,
  handleRecurringServiceError,
  _resetRecurringServiceStateForTest,
};
