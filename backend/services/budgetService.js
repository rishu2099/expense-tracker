const { Types } = require("mongoose");
const Budget = require("../models/Budget");
const Expense = require("../models/Expense");
const {
  syncDueRecurringExpensesBestEffort,
} = require("./recurringExpenseService");

const OVERALL_NORMALIZED_CATEGORY = Budget.OVERALL_NORMALIZED_CATEGORY || "__overall__";
const WARNING_THRESHOLD_NUMERATOR = 4; // Exact 80% = 4/5
const WARNING_THRESHOLD_DENOMINATOR = 5;
const MIN_BUDGET_LIMIT = 0.01;
const OBJECT_ID_HEX_REGEX = /^[a-fA-F0-9]{24}$/;
const INTEGER_STRING_REGEX = /^-?\d+$/;
const ALLOWED_BUDGET_MUTATION_FIELDS = new Set([
  "scope",
  "category",
  "limitAmount",
  "month",
  "year",
]);
const PROTECTED_BUDGET_FIELDS = new Set([
  "userId",
  "normalizedCategory",
  "_id",
  "createdAt",
  "updatedAt",
  "__v",
]);

/**
 * Creates an Error instance with an HTTP status code.
 */
const createHttpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

/**
 * Checks whether a Mongoose/MongoDB error represents a unique index E11000 violation.
 */
const isDuplicateKeyError = (error) =>
  Boolean(error && (error.code === 11000 || error.cause?.code === 11000));

/**
 * Parses a decimal string (including exponential notation) into an exact
 * integer coefficient and base-10 exponent: value = coeff * 10^exp.
 */
const parseDecimalStringToBigInt = (decimalStr) => {
  const match = String(decimalStr)
    .trim()
    .match(/^(-)?(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/);

  if (!match) {
    const err = new Error(`Invalid numeric decimal representation: ${decimalStr}`);
    err.status = 400;
    throw err;
  }

  const neg = Boolean(match[1]);
  const intPart = match[2];
  const fracPart = match[3] || "";
  const exp = match[4] ? Number(match[4]) : 0;
  const rawDigits = (intPart + fracPart).replace(/^0+/, "") || "0";
  const coeff = BigInt(rawDigits);

  return {
    coeff: neg && coeff !== 0n ? -coeff : coeff,
    exp: exp - fracPart.length,
  };
};

/**
 * Aligns two parsed decimal BigInt numbers to a shared exponent without truncating fractional digits.
 */
const alignDecimals = (a, b) => {
  const minExp = Math.min(a.exp, b.exp);
  return {
    aAligned: a.coeff * 10n ** BigInt(a.exp - minExp),
    bAligned: b.coeff * 10n ** BigInt(b.exp - minExp),
  };
};

/**
 * Normalizes a category label into its canonical lookup key.
 * Returns "" for missing/non-string values.
 */
const normalizeCategory = (category) => {
  if (typeof category !== "string") return "";
  return category.trim().toLowerCase();
};

/**
 * Performs sign-symmetric half-away-from-zero decimal rounding.
 * Preserves finite large numbers (>= 1e15) safely without overflowing to Infinity.
 */
const roundHalfAwayFromZero = (value, decimals) => {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return 0;

  const abs = Math.abs(num);
  // Values >= 2^52 (~4.5e15) in IEEE-754 have no fractional part and cannot be scaled near 1e308
  if (abs >= 1e15 || Number.isInteger(num)) {
    return Object.is(num, -0) ? 0 : num;
  }

  const sign = num < 0 ? -1 : 1;
  const factor = 10 ** decimals;
  const str = abs.toString();

  const scaled = str.includes("e")
    ? (abs + Number.EPSILON) * factor
    : Number(`${str}e${decimals}`);

  const result = sign * (Math.round(scaled) / factor);
  return Object.is(result, -0) ? 0 : result;
};

/**
 * Rounds currency figures symmetrically to 2 decimal places for display only.
 */
const roundCurrency = (value) => roundHalfAwayFromZero(value, 2);

/**
 * Rounds utilization percentage symmetrically to 1 decimal place for display only.
 */
const roundPercent = (value) => roundHalfAwayFromZero(value, 1);

/**
 * Validates calendar month (1-12) and year (2000-2100).
 * Throws an error with status 400 if invalid.
 */
const validateMonthYear = (month, year) => {
  if (
    month === null ||
    month === undefined ||
    typeof month === "boolean" ||
    typeof month === "object" ||
    (typeof month === "string" &&
      (!month.trim() || !INTEGER_STRING_REGEX.test(month.trim())))
  ) {
    throw createHttpError(400, "Month must be an integer between 1 and 12.");
  }

  if (
    year === null ||
    year === undefined ||
    typeof year === "boolean" ||
    typeof year === "object" ||
    (typeof year === "string" &&
      (!year.trim() || !INTEGER_STRING_REGEX.test(year.trim())))
  ) {
    throw createHttpError(400, "Year must be an integer between 2000 and 2100.");
  }

  const parsedMonth = Number(month);
  const parsedYear = Number(year);

  if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) {
    throw createHttpError(400, "Month must be an integer between 1 and 12.");
  }

  if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
    throw createHttpError(400, "Year must be an integer between 2000 and 2100.");
  }

  return { month: parsedMonth, year: parsedYear };
};

/**
 * Resolves optional month/year inputs, defaulting to the current UTC calendar month/year.
 * Rejects arrays, objects, booleans, and malformed values.
 */
const resolveMonthYear = (month, year) => {
  if (Array.isArray(month) || (month !== null && typeof month === "object")) {
    throw createHttpError(400, "Month must be an integer between 1 and 12.");
  }
  if (Array.isArray(year) || (year !== null && typeof year === "object")) {
    throw createHttpError(400, "Year must be an integer between 2000 and 2100.");
  }

  const now = new Date();
  const targetMonth =
    month !== undefined && month !== null && month !== ""
      ? month
      : now.getUTCMonth() + 1;
  const targetYear =
    year !== undefined && year !== null && year !== ""
      ? year
      : now.getUTCFullYear();

  return validateMonthYear(targetMonth, targetYear);
};

/**
 * Computes inclusive UTC calendar-month start and end bounds.
 * Matches how AddExpenseModal ("YYYY-MM-DD") + new Date(date) store expenses as UTC midnight.
 */
const getMonthDateBounds = (month, year) => {
  const valid = validateMonthYear(month, year);

  const monthStart = new Date(Date.UTC(valid.year, valid.month - 1, 1, 0, 0, 0, 0));
  const monthEnd = new Date(Date.UTC(valid.year, valid.month, 0, 23, 59, 59, 999));

  return { monthStart, monthEnd };
};

/**
 * Classifies budget alert state strictly from raw amounts using exact BigInt decimal comparison
 * over canonical IEEE-754 Number.toString() representations.
 * - Rejects non-finite inputs and invalid/non-positive limits explicitly.
 * - "exceeded": exact canonical decimal spent >= limit
 * - "warning": 5 * spent >= 4 * limit
 * - "normal": otherwise
 */
const classifyBudgetAlert = (spentAmount, limitAmount) => {
  if (typeof limitAmount !== "number" || !Number.isFinite(limitAmount) || limitAmount <= 0) {
    const err = new Error("Budget limit must be a finite positive number.");
    err.status = 400;
    throw err;
  }

  if (typeof spentAmount !== "number" || !Number.isFinite(spentAmount)) {
    const err = new Error("Spent amount must be a finite number.");
    err.status = 400;
    throw err;
  }

  if (spentAmount <= 0) {
    return "normal";
  }

  // Exact canonical decimal comparison for both 100% and 80% thresholds
  const spentExact = parseDecimalStringToBigInt(spentAmount.toString());
  const limitExact = parseDecimalStringToBigInt(limitAmount.toString());
  const { aAligned: spentAlignedExact, bAligned: limitAlignedExact } = alignDecimals(
    spentExact,
    limitExact
  );

  if (spentAlignedExact >= limitAlignedExact) {
    return "exceeded";
  }

  if (
    spentAlignedExact * BigInt(WARNING_THRESHOLD_DENOMINATOR) >=
    limitAlignedExact * BigInt(WARNING_THRESHOLD_NUMERATOR)
  ) {
    return "warning";
  }

  return "normal";
};

/**
 * Computes progress metrics for a single budget document against raw spent amount.
 */
const calculateBudgetProgress = (budget, rawSpentAmount = 0) => {
  const rawLimit = Number(budget.limitAmount);
  const rawSpent =
    typeof rawSpentAmount === "number" && Number.isFinite(rawSpentAmount) && rawSpentAmount > 0
      ? rawSpentAmount
      : 0;

  const alertStatus = classifyBudgetAlert(rawSpent, rawLimit);
  const remainingAmount = roundCurrency(rawLimit - rawSpent);
  const overBudgetAmount =
    rawSpent > rawLimit ? roundCurrency(rawSpent - rawLimit) : 0;
  const utilizationPercent =
    rawLimit > 0 ? roundPercent((rawSpent / rawLimit) * 100) : 0;

  return {
    _id: budget._id,
    userId: budget.userId,
    scope: budget.scope,
    category: budget.scope === "overall" ? null : budget.category,
    normalizedCategory: budget.normalizedCategory,
    month: budget.month,
    year: budget.year,
    limitAmount: roundCurrency(rawLimit),
    spentAmount: roundCurrency(rawSpent),
    remainingAmount,
    overBudgetAmount,
    utilizationPercent,
    alertStatus,
    createdAt: budget.createdAt,
    updatedAt: budget.updatedAt,
  };
};

/**
 * Casts and validates a userId into a MongoDB ObjectId.
 */
const toUserObjectId = (userId) => {
  const str = String(userId || "").trim();
  if (!str || !OBJECT_ID_HEX_REGEX.test(str) || !Types.ObjectId.isValid(str)) {
    throw createHttpError(400, "Invalid user ID.");
  }
  return new Types.ObjectId(str);
};

/**
 * Strictly validates a budget ObjectId parameter (24-hex canonical string).
 */
const parseBudgetObjectId = (budgetId) => {
  if (typeof budgetId !== "string") {
    throw createHttpError(400, "Invalid budget ID.");
  }
  const trimmed = budgetId.trim();
  if (!OBJECT_ID_HEX_REGEX.test(trimmed) || !Types.ObjectId.isValid(trimmed)) {
    throw createHttpError(400, "Invalid budget ID.");
  }
  return new Types.ObjectId(trimmed);
};

/**
 * Strictly validates a monetary budget limit without string/boolean coercion.
 */
const parseStrictLimitAmount = (value) => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < MIN_BUDGET_LIMIT
  ) {
    throw createHttpError(
      400,
      "limitAmount must be a finite number of at least 0.01."
    );
  }
  return value;
};

/**
 * Strictly validates JSON-body month/year integers (1-12, 2000-2100) without coercing strings/booleans.
 * When optional=true and value is undefined, defaults to current UTC month/year.
 */
const parseStrictBodyMonthYear = (month, year, { defaultIfUndefined = false } = {}) => {
  const now = new Date();
  const resolvedMonth =
    defaultIfUndefined && month === undefined ? now.getUTCMonth() + 1 : month;
  const resolvedYear =
    defaultIfUndefined && year === undefined ? now.getUTCFullYear() : year;

  if (
    typeof resolvedMonth !== "number" ||
    !Number.isInteger(resolvedMonth) ||
    resolvedMonth < 1 ||
    resolvedMonth > 12
  ) {
    throw createHttpError(400, "Month must be an integer between 1 and 12.");
  }

  if (
    typeof resolvedYear !== "number" ||
    !Number.isInteger(resolvedYear) ||
    resolvedYear < 2000 ||
    resolvedYear > 2100
  ) {
    throw createHttpError(400, "Year must be an integer between 2000 and 2100.");
  }

  return { month: resolvedMonth, year: resolvedYear };
};

/**
 * Validates that a mutation payload is a plain object containing only allowed fields,
 * rejecting protected/ownership fields and unknown properties.
 */
const assertValidBudgetPayloadShape = (payload, { allowEmpty = false } = {}) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Request body must be a JSON object.");
  }

  const keys = Object.keys(payload);
  if (!allowEmpty && keys.length === 0) {
    throw createHttpError(400, "At least one updatable budget field is required.");
  }

  for (const key of keys) {
    if (PROTECTED_BUDGET_FIELDS.has(key)) {
      throw createHttpError(
        400,
        `Field "${key}" cannot be supplied or modified by clients.`
      );
    }
    if (!ALLOWED_BUDGET_MUTATION_FIELDS.has(key)) {
      throw createHttpError(400, `Unsupported field "${key}" in request body.`);
    }
  }
};

/**
 * Validates a category string for category-scoped budgets.
 */
const parseStrictCategoryLabel = (rawCategory) => {
  if (typeof rawCategory !== "string" || !rawCategory.trim()) {
    throw createHttpError(400, "Category is required for category budgets.");
  }
  const trimmed = rawCategory.trim();
  if (trimmed.toLowerCase() === OVERALL_NORMALIZED_CATEGORY) {
    throw createHttpError(
      400,
      `Category label "${OVERALL_NORMALIZED_CATEGORY}" is reserved.`
    );
  }
  return trimmed;
};

/**
 * Aggregates all expenses for a specific authenticated user within the given calendar month,
 * grouped by normalized (trimmed, lowercase) category.
 */
const getMonthlyExpenseSummaryByCategory = async (userId, month, year) => {
  const userObjectId = toUserObjectId(userId);
  const { monthStart, monthEnd } = getMonthDateBounds(month, year);

  const grouped = await Expense.aggregate([
    {
      $match: {
        userId: userObjectId,
        date: { $gte: monthStart, $lte: monthEnd },
      },
    },
    {
      $group: {
        _id: {
          $cond: [
            { $eq: [{ $type: "$category" }, "string"] },
            { $toLower: { $trim: { input: "$category" } } },
            "",
          ],
        },
        totalSpent: { $sum: "$amount" },
        transactionCount: { $sum: 1 },
      },
    },
  ]);

  const categorySpendMap = new Map();
  let totalMonthSpent = 0;

  for (const row of grouped) {
    const normalized = normalizeCategory(row?._id);
    const amount = Number(row?.totalSpent) || 0;

    // Include every matched expense in overall monthly spend, even if category is missing/null/empty/non-string
    totalMonthSpent += amount;

    // Exclude invalid/empty/reserved category keys from named category budget mapping
    if (!normalized || normalized === OVERALL_NORMALIZED_CATEGORY) continue;

    categorySpendMap.set(
      normalized,
      (categorySpendMap.get(normalized) || 0) + amount
    );
  }

  return {
    monthStart,
    monthEnd,
    categorySpendMap,
    totalMonthSpent,
  };
};

/**
 * Fetches distinct expense category labels for a user (case-insensitively deduplicated)
 * to populate UI category suggestions.
 */
const getSuggestedExpenseCategories = async (userId) => {
  const userObjectId = toUserObjectId(userId);
  const rawCategories = await Expense.distinct("category", {
    userId: userObjectId,
  });

  const deduped = new Map();
  for (const raw of rawCategories || []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    const normalized = trimmed.toLowerCase();
    if (!trimmed || normalized === OVERALL_NORMALIZED_CATEGORY) continue;
    if (!deduped.has(normalized)) {
      deduped.set(normalized, trimmed);
    }
  }

  return Array.from(deduped.values()).sort((a, b) => a.localeCompare(b));
};

/**
 * Computes all monthly budgets (overall + category-wise) and authoritative progress/alerts
 * for a specific authenticated user without double-counting overall and category totals.
 */
const getBudgetsWithProgress = async (
  userId,
  month,
  year,
  currency = "USD"
) => {
  const userObjectId = toUserObjectId(userId);
  const validPeriod = resolveMonthYear(month, year);

  await syncDueRecurringExpensesBestEffort(userObjectId);

  const [budgets, expenseSummary, suggestedCategories] = await Promise.all([
    Budget.find({
      userId: userObjectId,
      month: validPeriod.month,
      year: validPeriod.year,
    })
      .sort({ scope: 1, category: 1 })
      .lean(),
    getMonthlyExpenseSummaryByCategory(
      userObjectId,
      validPeriod.month,
      validPeriod.year
    ),
    getSuggestedExpenseCategories(userObjectId),
  ]);

  let overallBudget = null;
  const categoryBudgets = [];
  let totalCategoryBudgetsLimitRaw = 0;
  let totalCategoryBudgetsSpentRaw = 0;

  for (const doc of budgets) {
    if (doc.scope === "overall") {
      overallBudget = calculateBudgetProgress(
        doc,
        expenseSummary.totalMonthSpent
      );
    } else {
      const key = normalizeCategory(doc.normalizedCategory || doc.category);
      const rawSpent = expenseSummary.categorySpendMap.get(key) || 0;
      const enriched = calculateBudgetProgress(doc, rawSpent);
      categoryBudgets.push(enriched);
      totalCategoryBudgetsLimitRaw += Number(doc.limitAmount) || 0;
      totalCategoryBudgetsSpentRaw += rawSpent;
    }
  }

  const allBudgets = overallBudget
    ? [overallBudget, ...categoryBudgets]
    : [...categoryBudgets];

  const alerts = allBudgets.filter(
    (b) => b.alertStatus === "warning" || b.alertStatus === "exceeded"
  );

  const warningCount = alerts.filter((b) => b.alertStatus === "warning").length;
  const exceededCount = alerts.filter((b) => b.alertStatus === "exceeded").length;

  return {
    month: validPeriod.month,
    year: validPeriod.year,
    currency: currency || "USD",
    summary: {
      overallLimit: overallBudget ? overallBudget.limitAmount : null,
      totalCategoryBudgetsLimit: roundCurrency(totalCategoryBudgetsLimitRaw),
      totalCategoryBudgetsSpent: roundCurrency(totalCategoryBudgetsSpentRaw),
      totalMonthSpent: roundCurrency(expenseSummary.totalMonthSpent),
      overallRemainingAmount: overallBudget
        ? overallBudget.remainingAmount
        : null,
      overallOverBudgetAmount: overallBudget
        ? overallBudget.overBudgetAmount
        : null,
      overallUtilizationPercent: overallBudget
        ? overallBudget.utilizationPercent
        : null,
      overallAlertStatus: overallBudget ? overallBudget.alertStatus : null,
      warningCount,
      exceededCount,
    },
    overallBudget,
    categoryBudgets,
    alerts,
    suggestedCategories,
  };
};

/**
 * Enriches a saved Budget document with its current month spent amount and alert status.
 */
const enrichSavedBudgetWithProgress = async (userObjectId, savedDoc) => {
  const plain = savedDoc.toObject ? savedDoc.toObject() : savedDoc;
  const expenseSummary = await getMonthlyExpenseSummaryByCategory(
    userObjectId,
    plain.month,
    plain.year
  );

  const rawSpent =
    plain.scope === "overall"
      ? expenseSummary.totalMonthSpent
      : expenseSummary.categorySpendMap.get(
          normalizeCategory(plain.normalizedCategory || plain.category)
        ) || 0;

  return calculateBudgetProgress(plain, rawSpent);
};

/**
 * Creates an overall or category budget strictly scoped to the authenticated user.
 */
const createBudgetForUser = async (userId, payload) => {
  const userObjectId = toUserObjectId(userId);
  assertValidBudgetPayloadShape(payload, { allowEmpty: false });

  const hasScope = Object.prototype.hasOwnProperty.call(payload, "scope");
  const hasCategory = Object.prototype.hasOwnProperty.call(payload, "category");
  const hasLimit = Object.prototype.hasOwnProperty.call(payload, "limitAmount");

  const scope = hasScope ? payload.scope : "category";
  if (scope !== "overall" && scope !== "category") {
    throw createHttpError(400, 'Scope must be either "overall" or "category".');
  }

  if (!hasLimit) {
    throw createHttpError(400, "limitAmount is required.");
  }
  const limitAmount = parseStrictLimitAmount(payload.limitAmount);
  const { month, year } = parseStrictBodyMonthYear(payload.month, payload.year, {
    defaultIfUndefined: true,
  });

  let categoryValue = null;
  if (scope === "overall") {
    if (
      hasCategory &&
      payload.category !== null &&
      payload.category !== undefined &&
      payload.category !== ""
    ) {
      throw createHttpError(400, "Cannot set a category on an overall budget.");
    }
  } else {
    categoryValue = parseStrictCategoryLabel(payload.category);
  }

  try {
    const budget = new Budget({
      userId: userObjectId,
      scope,
      category: categoryValue,
      limitAmount,
      month,
      year,
    });
    const saved = await budget.save();
    return await enrichSavedBudgetWithProgress(userObjectId, saved);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw createHttpError(
        409,
        scope === "overall"
          ? "An overall budget already exists for this month and year."
          : "A budget for this category already exists for this month and year."
      );
    }
    throw error;
  }
};

/**
 * Updates an authenticated user's budget using load -> validate -> save,
 * supporting category renaming, limit/period updates, and safe scope transitions.
 */
const updateBudgetForUser = async (userId, budgetId, payload) => {
  const userObjectId = toUserObjectId(userId);
  const budgetObjectId = parseBudgetObjectId(budgetId);
  assertValidBudgetPayloadShape(payload, { allowEmpty: false });

  const hasScope = Object.prototype.hasOwnProperty.call(payload, "scope");
  const hasCategory = Object.prototype.hasOwnProperty.call(payload, "category");
  const hasLimit = Object.prototype.hasOwnProperty.call(payload, "limitAmount");
  const hasMonth = Object.prototype.hasOwnProperty.call(payload, "month");
  const hasYear = Object.prototype.hasOwnProperty.call(payload, "year");

  if (hasScope && payload.scope !== "overall" && payload.scope !== "category") {
    throw createHttpError(400, 'Scope must be either "overall" or "category".');
  }

  const validatedLimit = hasLimit
    ? parseStrictLimitAmount(payload.limitAmount)
    : undefined;

  if (hasMonth) {
    parseStrictBodyMonthYear(payload.month, 2000);
  }
  if (hasYear) {
    parseStrictBodyMonthYear(1, payload.year);
  }

  const existing = await Budget.findOne({
    _id: budgetObjectId,
    userId: userObjectId,
  });

  if (!existing) {
    throw createHttpError(404, "Budget not found.");
  }

  const targetScope = hasScope ? payload.scope : existing.scope;

  if (targetScope === "overall") {
    if (
      hasCategory &&
      payload.category !== null &&
      payload.category !== undefined &&
      payload.category !== ""
    ) {
      throw createHttpError(400, "Cannot set a category on an overall budget.");
    }
    existing.scope = "overall";
    existing.category = null;
  } else {
    if (hasCategory) {
      existing.category = parseStrictCategoryLabel(payload.category);
    } else if (existing.scope === "overall") {
      throw createHttpError(
        400,
        "Category is required when switching from an overall budget to a category budget."
      );
    }
    existing.scope = "category";
  }

  if (hasLimit) existing.limitAmount = validatedLimit;
  if (hasMonth) existing.month = payload.month;
  if (hasYear) existing.year = payload.year;

  try {
    const saved = await existing.save();
    return await enrichSavedBudgetWithProgress(userObjectId, saved);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw createHttpError(
        409,
        targetScope === "overall"
          ? "An overall budget already exists for this month and year."
          : "A budget for this category already exists for this month and year."
      );
    }
    throw error;
  }
};

/**
 * Deletes an existing budget strictly owned by the authenticated user.
 */
const deleteBudgetForUser = async (userId, budgetId) => {
  const userObjectId = toUserObjectId(userId);
  const budgetObjectId = parseBudgetObjectId(budgetId);

  const deleted = await Budget.findOneAndDelete({
    _id: budgetObjectId,
    userId: userObjectId,
  });

  if (!deleted) {
    throw createHttpError(404, "Budget not found.");
  }

  return { deletedId: deleted._id };
};

module.exports = {
  OVERALL_NORMALIZED_CATEGORY,
  WARNING_THRESHOLD_NUMERATOR,
  WARNING_THRESHOLD_DENOMINATOR,
  normalizeCategory,
  roundCurrency,
  roundPercent,
  validateMonthYear,
  resolveMonthYear,
  getMonthDateBounds,
  classifyBudgetAlert,
  calculateBudgetProgress,
  parseBudgetObjectId,
  parseStrictLimitAmount,
  getMonthlyExpenseSummaryByCategory,
  getSuggestedExpenseCategories,
  getBudgetsWithProgress,
  createBudgetForUser,
  updateBudgetForUser,
  deleteBudgetForUser,
};
