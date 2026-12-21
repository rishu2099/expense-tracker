const budgetService = require("../services/budgetService");

/**
 * Extracts and verifies the authenticated user's ID and currency from req.user.
 * Sends HTTP 401 and returns null if authentication context is missing.
 */
const getAuthenticatedUserContext = (req, res) => {
  const userId = req.user?._id || req.user?.id;
  if (!userId) {
    res.status(401).json({ message: "Not authorized, user not found" });
    return null;
  }

  const currency =
    typeof req.user?.currency === "string" && req.user.currency.trim()
      ? req.user.currency.trim()
      : "USD";

  return { userId, currency };
};

/**
 * Maps known service/Mongoose errors to safe HTTP JSON responses without leaking internals.
 */
const handleBudgetError = (res, error) => {
  if (error && (error.code === 11000 || error.cause?.code === 11000)) {
    return res.status(409).json({
      message: "A budget already exists for this scope/category and month.",
    });
  }

  if (
    error &&
    (error.status === 400 ||
      error.status === 401 ||
      error.status === 404 ||
      error.status === 409)
  ) {
    return res.status(error.status).json({
      message: error.message,
    });
  }

  if (error?.name === "ValidationError") {
    const firstError = Object.values(error.errors || {})[0];
    return res.status(400).json({
      message: firstError?.message || "Invalid budget payload.",
    });
  }

  if (error?.name === "CastError") {
    return res.status(400).json({
      message: "Invalid budget identifier or field value.",
    });
  }

  console.error("Budget Controller Error:", error?.message || error);
  return res.status(500).json({
    message: "Server Error",
  });
};

/**
 * GET /api/v1/budgets?month=&year=
 * Fetches all budgets for the requested (or current UTC) month/year with progress and alerts.
 */
exports.getBudgets = async (req, res) => {
  const auth = getAuthenticatedUserContext(req, res);
  if (!auth) return;

  try {
    const { month, year } = req.query;
    const data = await budgetService.getBudgetsWithProgress(
      auth.userId,
      month,
      year,
      auth.currency
    );

    const budgets = data.overallBudget
      ? [data.overallBudget, ...data.categoryBudgets]
      : [...data.categoryBudgets];

    return res.status(200).json({
      month: data.month,
      year: data.year,
      currency: data.currency,
      overallBudget: data.overallBudget,
      categoryBudgets: data.categoryBudgets,
      budgets,
      alerts: data.alerts,
    });
  } catch (error) {
    return handleBudgetError(res, error);
  }
};

/**
 * GET /api/v1/budgets/summary?month=&year=
 * Returns full overall and category-wise progress summary, total month spending, and suggested categories.
 */
exports.getBudgetSummary = async (req, res) => {
  const auth = getAuthenticatedUserContext(req, res);
  if (!auth) return;

  try {
    const { month, year } = req.query;
    const summaryPayload = await budgetService.getBudgetsWithProgress(
      auth.userId,
      month,
      year,
      auth.currency
    );

    return res.status(200).json(summaryPayload);
  } catch (error) {
    return handleBudgetError(res, error);
  }
};

/**
 * POST /api/v1/budgets
 * Creates an overall or category budget scoped strictly to the authenticated user.
 */
exports.createBudget = async (req, res) => {
  const auth = getAuthenticatedUserContext(req, res);
  if (!auth) return;

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      message: "Request body must be a JSON object.",
    });
  }

  try {
    const budget = await budgetService.createBudgetForUser(auth.userId, req.body);
    return res.status(201).json({
      message: "Budget created successfully",
      budget,
    });
  } catch (error) {
    return handleBudgetError(res, error);
  }
};

/**
 * PUT /api/v1/budgets/:id
 * Updates an authenticated user's budget (amount, category rename, period, or scope transition).
 */
exports.updateBudget = async (req, res) => {
  const auth = getAuthenticatedUserContext(req, res);
  if (!auth) return;

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
    return res.status(400).json({
      message: "Request body must be a JSON object.",
    });
  }

  try {
    const budget = await budgetService.updateBudgetForUser(
      auth.userId,
      req.params.id,
      req.body
    );

    return res.status(200).json({
      message: "Budget updated successfully",
      budget,
    });
  } catch (error) {
    return handleBudgetError(res, error);
  }
};

/**
 * DELETE /api/v1/budgets/:id
 * Deletes an existing budget strictly owned by the authenticated user.
 */
exports.deleteBudget = async (req, res) => {
  const auth = getAuthenticatedUserContext(req, res);
  if (!auth) return;

  try {
    await budgetService.deleteBudgetForUser(auth.userId, req.params.id);
    return res.status(200).json({
      message: "Budget deleted successfully",
    });
  } catch (error) {
    return handleBudgetError(res, error);
  }
};
