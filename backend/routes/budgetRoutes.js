const express = require("express");
const { protect } = require("../middleware/authMiddleware");
const {
  getBudgets,
  getBudgetSummary,
  createBudget,
  updateBudget,
  deleteBudget,
} = require("../controllers/budgetController");

const router = express.Router();

// Register static /summary route before parameterized /:id routes
router.get("/", protect, getBudgets);
router.get("/summary", protect, getBudgetSummary);
router.post("/", protect, createBudget);
router.put("/:id", protect, updateBudget);
router.delete("/:id", protect, deleteBudget);

module.exports = router;
