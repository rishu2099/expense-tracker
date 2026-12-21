const Expense = require("../models/Expense");
const {
  syncDueRecurringExpensesBestEffort,
} = require("../services/recurringExpenseService");
const {
  parseObjectIdStrict,
  extractAuthenticatedUserObjectId,
  validateTransactionCreatePayload,
  sanitizeSpreadsheetCell,
  buildXlsxBuffer,
  EXPENSE_EXPORT_COLUMNS,
  sendXlsxDownload,
} = require("../utils/ledgerHelpers");

// Add Expense Source
exports.addExpense = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  const validation = validateTransactionCreatePayload(req.body, {
    labelField: "category",
    labelTitle: "Category",
    disallowReservedCategory: true,
  });
  if (!validation.valid) {
    return res.status(400).json({ message: validation.message });
  }

  try {
    const newExpense = new Expense({
      userId,
      icon: validation.value.icon,
      category: validation.value.category,
      amount: validation.value.amount,
      date: validation.value.date,
    });

    await newExpense.save();

    return res.status(200).json(newExpense);
  } catch (error) {
    console.error("Add expense error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Get All Expenses
exports.getAllExpense = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  try {
    await syncDueRecurringExpensesBestEffort(userId);
    const expense = await Expense.find({ userId }).sort({ date: -1 });

    return res.json(expense);
  } catch (error) {
    console.error("Get all expense error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Delete Expense Source (ownership-scoped)
exports.deleteExpense = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  const expenseId = parseObjectIdStrict(req.params?.id);
  if (!expenseId) {
    return res.status(400).json({ message: "Invalid expense ID" });
  }

  try {
    const deletedExpense = await Expense.findOneAndDelete({
      _id: expenseId,
      userId,
    });

    if (!deletedExpense) {
      return res.status(404).json({ message: "Expense not found" });
    }

    return res.status(200).json({ message: "Expense deleted successfully" });
  } catch (error) {
    console.error("Delete expense error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Download Excel (isolated in-memory buffer + formula injection neutralization)
exports.downloadExpenseExcel = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  try {
    await syncDueRecurringExpensesBestEffort(userId);
    const expense = await Expense.find({ userId }).sort({ date: -1 });

    const data = expense.map((item) => ({
      category: sanitizeSpreadsheetCell(item.category),
      Amount: item.amount,
      Date: item.date,
    }));

    const buffer = await buildXlsxBuffer(data, "Expenses", EXPENSE_EXPORT_COLUMNS);
    return sendXlsxDownload(res, buffer, "expense_details.xlsx");
  } catch (error) {
    console.error("Download expense Excel error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};