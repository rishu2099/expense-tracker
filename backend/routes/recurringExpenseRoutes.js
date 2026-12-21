const express = require("express");
const { protect } = require("../middleware/authMiddleware");
const {
  createRecurringExpense,
  getRecurringExpenses,
  getRecurringExpenseHistory,
  updateRecurringExpense,
  updateRecurringExpenseStatus,
  deleteRecurringExpense,
} = require("../controllers/recurringExpenseController");

const router = express.Router();

router.get("/", protect, getRecurringExpenses);
router.post("/", protect, createRecurringExpense);
router.get("/:id/history", protect, getRecurringExpenseHistory);
router.put("/:id", protect, updateRecurringExpense);
router.patch("/:id/status", protect, updateRecurringExpenseStatus);
router.delete("/:id", protect, deleteRecurringExpense);

module.exports = router;
