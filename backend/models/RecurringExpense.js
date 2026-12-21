const mongoose = require("mongoose");
const {
  VALID_FREQUENCIES,
  VALID_STATUSES,
  MIN_SCHEDULE_YEAR,
  MAX_SCHEDULE_YEAR,
  isValidDateInstance,
} = require("../services/recurringScheduler");

const RESERVED_OVERALL_CATEGORY = "__overall__";

const normalizeToUtcMidnight = (date) =>
  new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      0,
      0,
      0,
      0
    )
  );

const RecurringExpenseSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    title: {
      type: String,
      required: [true, "Title is required."],
      trim: true,
      maxlength: [100, "Title cannot exceed 100 characters."],
      validate: {
        validator: (value) =>
          typeof value === "string" && value.trim().length > 0,
        message: "Title must be a non-empty string.",
      },
    },
    category: {
      type: String,
      required: [true, "Category is required."],
      trim: true,
      maxlength: [80, "Category cannot exceed 80 characters."],
      validate: {
        validator: (value) =>
          typeof value === "string" &&
          value.trim().length > 0 &&
          value.trim().toLowerCase() !== RESERVED_OVERALL_CATEGORY,
        message: `Category must be a non-empty string and cannot be "${RESERVED_OVERALL_CATEGORY}".`,
      },
    },
    description: {
      type: String,
      trim: true,
      default: "",
      maxlength: [300, "Description cannot exceed 300 characters."],
    },
    icon: {
      type: String,
      trim: true,
      default: "",
    },
    amount: {
      type: Number,
      required: [true, "Amount is required."],
      min: [0.01, "Amount must be at least 0.01."],
      validate: {
        validator: (value) =>
          typeof value === "number" && Number.isFinite(value) && value >= 0.01,
        message: "Amount must be a finite number >= 0.01.",
      },
    },
    frequency: {
      type: String,
      enum: VALID_FREQUENCIES,
      required: [true, "Frequency is required."],
    },
    startDate: {
      type: Date,
      required: [true, "Start date is required."],
    },
    endDate: {
      type: Date,
      default: null,
    },
    // Server-derived schedule anchors from startDate; never trusted from clients
    anchorDay: {
      type: Number,
      required: true,
      min: [1, "anchorDay must be between 1 and 31."],
      max: [31, "anchorDay must be between 1 and 31."],
      validate: {
        validator: (value) => Number.isInteger(value),
        message: "anchorDay must be an integer between 1 and 31.",
      },
    },
    anchorMonth: {
      type: Number,
      required: true,
      min: [1, "anchorMonth must be between 1 and 12."],
      max: [12, "anchorMonth must be between 1 and 12."],
      validate: {
        validator: (value) => Number.isInteger(value),
        message: "anchorMonth must be an integer between 1 and 12.",
      },
    },
    nextDueDate: {
      type: Date,
      default: null,
    },
    lastGeneratedDate: {
      type: Date,
      default: null,
    },
    generatedCount: {
      type: Number,
      default: 0,
      min: [0, "generatedCount cannot be negative."],
      validate: {
        validator: (value) => Number.isInteger(value) && value >= 0,
        message: "generatedCount must be a non-negative integer.",
      },
    },
    status: {
      type: String,
      enum: VALID_STATUSES,
      default: "active",
      required: true,
    },
    // Phase 2 lease-lock fields (enforced atomically with token match)
    processingLockUntil: {
      type: Date,
      default: null,
    },
    processingLockToken: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

RecurringExpenseSchema.pre("validate", function () {
  const validationErrors = this.$__?.validationError?.errors || {};

  // 1. Validate and UTC-normalize startDate safely before deriving anchors
  if (validationErrors.startDate || !isValidDateInstance(this.startDate)) {
    if (!validationErrors.startDate && this.startDate !== undefined && this.startDate !== null) {
      this.invalidate("startDate", "startDate must be a valid Date.");
    }
    return;
  }

  const startYear = this.startDate.getUTCFullYear();
  if (startYear < MIN_SCHEDULE_YEAR || startYear > MAX_SCHEDULE_YEAR) {
    this.invalidate(
      "startDate",
      `startDate year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
    );
    return;
  }

  this.startDate = normalizeToUtcMidnight(this.startDate);
  this.anchorDay = this.startDate.getUTCDate();
  this.anchorMonth = this.startDate.getUTCMonth() + 1;

  // 2. Validate optional endDate
  if (validationErrors.endDate) {
    return;
  }

  if (this.endDate === undefined) {
    this.endDate = null;
  }

  if (this.endDate !== null) {
    if (!isValidDateInstance(this.endDate)) {
      this.invalidate("endDate", "endDate must be a valid Date.");
      return;
    }

    const endYear = this.endDate.getUTCFullYear();
    if (endYear < MIN_SCHEDULE_YEAR || endYear > MAX_SCHEDULE_YEAR) {
      this.invalidate(
        "endDate",
        `endDate year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
      );
      return;
    }

    this.endDate = normalizeToUtcMidnight(this.endDate);
    if (this.endDate.getTime() < this.startDate.getTime()) {
      this.invalidate("endDate", "endDate cannot be earlier than startDate.");
      return;
    }
  }

  const hasEndDate = isValidDateInstance(this.endDate);

  // 3. Enforce status vs nextDueDate invariants
  if (validationErrors.nextDueDate) {
    return;
  }

  if (this.status === "completed") {
    if (this.nextDueDate !== null && this.nextDueDate !== undefined) {
      this.invalidate(
        "nextDueDate",
        "Completed rules must have nextDueDate set to null."
      );
      return;
    }
    this.nextDueDate = null;
  } else if (this.status === "active" || this.status === "paused") {
    if (
      this.isNew &&
      (this.nextDueDate === null || this.nextDueDate === undefined)
    ) {
      this.nextDueDate = new Date(this.startDate.getTime());
    } else if (!isValidDateInstance(this.nextDueDate)) {
      this.invalidate(
        "nextDueDate",
        "Active and paused rules require a valid nextDueDate."
      );
      return;
    } else {
      const nextYear = this.nextDueDate.getUTCFullYear();
      if (nextYear < MIN_SCHEDULE_YEAR || nextYear > MAX_SCHEDULE_YEAR) {
        this.invalidate(
          "nextDueDate",
          `nextDueDate year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
        );
        return;
      }

      this.nextDueDate = normalizeToUtcMidnight(this.nextDueDate);
      if (this.nextDueDate.getTime() < this.startDate.getTime()) {
        this.invalidate(
          "nextDueDate",
          "nextDueDate cannot be earlier than startDate."
        );
        return;
      }
    }
  }

  // 4. Enforce generatedCount and lastGeneratedDate consistency
  if (validationErrors.generatedCount || validationErrors.lastGeneratedDate) {
    return;
  }

  if (
    typeof this.generatedCount !== "number" ||
    !Number.isInteger(this.generatedCount) ||
    this.generatedCount < 0
  ) {
    this.invalidate(
      "generatedCount",
      "generatedCount must be a non-negative integer."
    );
    return;
  }

  if (this.generatedCount === 0) {
    if (this.lastGeneratedDate !== null && this.lastGeneratedDate !== undefined) {
      this.invalidate(
        "lastGeneratedDate",
        "lastGeneratedDate must be null when generatedCount is 0."
      );
      return;
    }
    this.lastGeneratedDate = null;
    return;
  }

  // generatedCount > 0
  if (!isValidDateInstance(this.lastGeneratedDate)) {
    this.invalidate(
      "lastGeneratedDate",
      "lastGeneratedDate must be a valid Date when generatedCount > 0."
    );
    return;
  }

  const lastYear = this.lastGeneratedDate.getUTCFullYear();
  if (lastYear < MIN_SCHEDULE_YEAR || lastYear > MAX_SCHEDULE_YEAR) {
    this.invalidate(
      "lastGeneratedDate",
      `lastGeneratedDate year must be between ${MIN_SCHEDULE_YEAR} and ${MAX_SCHEDULE_YEAR}.`
    );
    return;
  }

  this.lastGeneratedDate = normalizeToUtcMidnight(this.lastGeneratedDate);

  if (this.lastGeneratedDate.getTime() < this.startDate.getTime()) {
    this.invalidate(
      "lastGeneratedDate",
      "lastGeneratedDate cannot be earlier than startDate."
    );
    return;
  }

  if (hasEndDate && this.lastGeneratedDate.getTime() > this.endDate.getTime()) {
    this.invalidate(
      "lastGeneratedDate",
      "lastGeneratedDate cannot exceed endDate."
    );
    return;
  }

  if (
    isValidDateInstance(this.nextDueDate) &&
    this.lastGeneratedDate.getTime() >= this.nextDueDate.getTime()
  ) {
    this.invalidate(
      "lastGeneratedDate",
      "lastGeneratedDate must be earlier than nextDueDate."
    );
  }
});

RecurringExpenseSchema.index({ userId: 1, status: 1, nextDueDate: 1 });
RecurringExpenseSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model("RecurringExpense", RecurringExpenseSchema);
module.exports.RESERVED_OVERALL_CATEGORY = RESERVED_OVERALL_CATEGORY;
