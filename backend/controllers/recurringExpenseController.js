const {
  createRecurringExpenseForUser,
  listRecurringExpensesForUser,
  getRecurringExpenseHistoryForUser,
  updateRecurringExpenseForUser,
  updateRecurringExpenseStatusForUser,
  deleteRecurringExpenseForUser,
  handleRecurringServiceError,
  createHttpError,
} = require("../services/recurringExpenseService");

const getAuthenticatedUserId = (req) => {
  const userId = req.user?._id || req.user?.id;
  if (!userId) {
    throw createHttpError(401, "Not authorized, user context missing");
  }
  return userId;
};

exports.createRecurringExpense = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const created = await createRecurringExpenseForUser(userId, req.body);
    return res.status(201).json(created);
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};

exports.getRecurringExpenses = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const rules = await listRecurringExpensesForUser(userId);
    return res.status(200).json(rules);
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};

exports.getRecurringExpenseHistory = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const history = await getRecurringExpenseHistoryForUser(
      userId,
      req.params.id
    );
    return res.status(200).json(history);
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};

exports.updateRecurringExpense = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const updated = await updateRecurringExpenseForUser(
      userId,
      req.params.id,
      req.body
    );
    return res.status(200).json(updated);
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};

exports.updateRecurringExpenseStatus = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const updated = await updateRecurringExpenseStatusForUser(
      userId,
      req.params.id,
      req.body
    );
    return res.status(200).json(updated);
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};

exports.deleteRecurringExpense = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const deleted = await deleteRecurringExpenseForUser(userId, req.params.id);
    return res.status(200).json({
      message: "Recurring expense deleted successfully",
      rule: deleted,
    });
  } catch (error) {
    return handleRecurringServiceError(res, error);
  }
};
