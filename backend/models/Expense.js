const mongoose = require("mongoose");
const {
  isValidDateInstance,
  MIN_SCHEDULE_YEAR,
  MAX_SCHEDULE_YEAR,
} = require("../services/recurringScheduler");

const ExpenseSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User",
    required: true
  },
  icon: {
    type: String
  },
  category: {
    type: String,
    required: true
  },
  amount: {
    type: Number,
    required: true
  },
  date: {
    type: Date,
    default: Date.now
  },
  // Optional metadata for expenses materialized from recurring schedules
  title: {
    type: String,
    trim: true,
    default: null
  },
  description: {
    type: String,
    trim: true,
    default: null
  },
  recurringRuleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "RecurringExpense",
    default: null
  },
  occurrenceDate: {
    type: Date,
    default: null
  }
}, { timestamps: true });

ExpenseSchema.pre("validate", function () {
  const validationErrors = this.$__?.validationError?.errors || {};
  const hasRuleCastErr = Boolean(validationErrors.recurringRuleId);
  const hasOccCastErr = Boolean(validationErrors.occurrenceDate);

  if (hasRuleCastErr || hasOccCastErr) {
    return;
  }

  const hasRuleId =
    this.recurringRuleId !== null && this.recurringRuleId !== undefined;
  const hasOccDate =
    this.occurrenceDate !== null && this.occurrenceDate !== undefined;

  if (hasRuleId !== hasOccDate) {
    this.invalidate(
      hasRuleId ? "occurrenceDate" : "recurringRuleId",
      "recurringRuleId and occurrenceDate must either both be provided or both be null."
    );
    return;
  }

  if (hasOccDate) {
    if (!isValidDateInstance(this.occurrenceDate)) {
      this.invalidate(
        "occurrenceDate",
        "occurrenceDate must be a valid Date instance."
      );
      return;
    }

    const occYear = this.occurrenceDate.getUTCFullYear();
    if (occYear < MIN_SCHEDULE_YEAR || occYear > MAX_SCHEDULE_YEAR) {
      this.invalidate(
        "occurrenceDate",
        `occurrenceDate year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
      );
      return;
    }

    this.occurrenceDate = new Date(
      Date.UTC(
        occYear,
        this.occurrenceDate.getUTCMonth(),
        this.occurrenceDate.getUTCDate(),
        0,
        0,
        0,
        0
      )
    );
  }
});

ExpenseSchema.index({ userId: 1, date: -1 });
ExpenseSchema.index(
  { userId: 1, recurringRuleId: 1, occurrenceDate: 1 },
  {
    unique: true,
    partialFilterExpression: {
      recurringRuleId: { $type: "objectId" },
      occurrenceDate: { $type: "date" },
    },
  }
);

module.exports = mongoose.model("Expense", ExpenseSchema);