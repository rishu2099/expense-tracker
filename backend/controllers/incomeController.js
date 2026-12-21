const Income = require("../models/Income");
const {
  parseObjectIdStrict,
  extractAuthenticatedUserObjectId,
  validateTransactionCreatePayload,
  sanitizeSpreadsheetCell,
  buildXlsxBuffer,
  INCOME_EXPORT_COLUMNS,
  sendXlsxDownload,
} = require("../utils/ledgerHelpers");

// Add Income Source
exports.addIncome = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  const validation = validateTransactionCreatePayload(req.body, {
    labelField: "source",
    labelTitle: "Income source",
  });
  if (!validation.valid) {
    return res.status(400).json({ message: validation.message });
  }

  try {
    const newIncome = new Income({
      userId,
      icon: validation.value.icon,
      source: validation.value.source,
      amount: validation.value.amount,
      date: validation.value.date,
    });

    await newIncome.save();

    return res.status(200).json(newIncome);
  } catch (error) {
    console.error("Add income error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Get All Income Sources
exports.getAllIncome = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  try {
    const income = await Income.find({ userId }).sort({ date: -1 });
    return res.json(income);
  } catch (error) {
    console.error("Get all income error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Delete Income Source (ownership-scoped)
exports.deleteIncome = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  const incomeId = parseObjectIdStrict(req.params?.id);
  if (!incomeId) {
    return res.status(400).json({ message: "Invalid income ID" });
  }

  try {
    const deletedIncome = await Income.findOneAndDelete({
      _id: incomeId,
      userId,
    });

    if (!deletedIncome) {
      return res.status(404).json({ message: "Income not found" });
    }

    return res.status(200).json({ message: "Income deleted successfully" });
  } catch (error) {
    console.error("Delete income error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};

// Download Excel (isolated in-memory buffer + formula injection neutralization)
exports.downloadIncomeExcel = async (req, res) => {
  const userId = extractAuthenticatedUserObjectId(req);
  if (!userId) {
    return res.status(401).json({ message: "Not authorized" });
  }

  try {
    const income = await Income.find({ userId }).sort({ date: -1 });

    const data = income.map((item) => ({
      Source: sanitizeSpreadsheetCell(item.source),
      Amount: item.amount,
      Date: item.date,
    }));

    const buffer = await buildXlsxBuffer(data, "Income", INCOME_EXPORT_COLUMNS);
    return sendXlsxDownload(res, buffer, "income_details.xlsx");
  } catch (error) {
    console.error("Download income Excel error:", error?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  }
};