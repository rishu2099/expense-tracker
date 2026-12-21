const mongoose = require("mongoose");

const OVERALL_NORMALIZED_CATEGORY = "__overall__";

const BudgetSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    scope: {
      type: String,
      enum: ["overall", "category"],
      required: true,
      default: "category",
    },
    category: {
      type: String,
      trim: true,
      default: null,
    },
    // Server-derived canonical lookup key; never accepted directly from clients
    normalizedCategory: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    limitAmount: {
      type: Number,
      required: true,
      min: [0.01, "Budget limit must be at least 0.01"],
      validate: {
        validator: (value) =>
          typeof value === "number" && Number.isFinite(value) && value >= 0.01,
        message: "Budget limit must be a finite positive number (>= 0.01)",
      },
    },
    month: {
      type: Number,
      required: true,
      min: [1, "Month must be between 1 and 12"],
      max: [12, "Month must be between 1 and 12"],
      validate: {
        validator: (value) => Number.isInteger(value),
        message: "Month must be an integer between 1 and 12",
      },
    },
    year: {
      type: Number,
      required: true,
      min: [2000, "Year must be between 2000 and 2100"],
      max: [2100, "Year must be between 2000 and 2100"],
      validate: {
        validator: (value) => Number.isInteger(value),
        message: "Year must be an integer between 2000 and 2100",
      },
    },
  },
  {
    timestamps: true,
  }
);

// Derive canonical key server-side and reject reserved labels or contradictory payloads before validation
BudgetSchema.pre("validate", function () {
  if (this.scope === "overall") {
    if (
      this.category !== null &&
      this.category !== undefined &&
      this.category !== ""
    ) {
      this.invalidate("category", "Cannot set a category on an overall budget");
      return;
    }

    this.category = null;
    this.normalizedCategory = OVERALL_NORMALIZED_CATEGORY;
    return;
  }

  if (this.scope === "category") {
    if (typeof this.category !== "string" || !this.category.trim()) {
      this.invalidate("category", "Category is required for category budgets");
      return;
    }

    const trimmed = this.category.trim();
    const normalized = trimmed.toLowerCase();

    if (normalized === OVERALL_NORMALIZED_CATEGORY) {
      this.invalidate(
        "category",
        `Category label "${OVERALL_NORMALIZED_CATEGORY}" is reserved`
      );
      return;
    }

    this.category = trimmed;
    this.normalizedCategory = normalized;
  }
});

// Enforce validators and server-side normalization on query updates (findOneAndUpdate / updateOne / updateMany)
BudgetSchema.pre(["findOneAndUpdate", "updateOne", "updateMany"], async function () {
  this.setOptions({ runValidators: true });

  const update = this.getUpdate();
  if (!update || typeof update !== "object") {
    return;
  }

  if (Array.isArray(update)) {
    throw new Error(
      "Aggregation pipeline updates are not supported on Budget; use document .save() instead."
    );
  }

  const PROTECTED_FIELDS = new Set(["scope", "category", "normalizedCategory"]);
  const ALLOWED_UPDATE_OPS = new Set(["$set", "$setOnInsert"]);

  for (const key of Object.keys(update)) {
    if (!key.startsWith("$")) continue;
    if (!ALLOWED_UPDATE_OPS.has(key)) {
      const opPayload = update[key];
      if (
        opPayload &&
        typeof opPayload === "object" &&
        Object.keys(opPayload).some((f) => PROTECTED_FIELDS.has(f))
      ) {
        throw new Error(
          `Operator ${key} is not supported on Budget scope/category/normalizedCategory.`
        );
      }
    }
  }

  const $set = update.$set && typeof update.$set === "object" ? update.$set : null;
  const $setOnInsert =
    update.$setOnInsert && typeof update.$setOnInsert === "object"
      ? update.$setOnInsert
      : null;

  if (
    Object.prototype.hasOwnProperty.call(update, "normalizedCategory") ||
    ($set && Object.prototype.hasOwnProperty.call($set, "normalizedCategory")) ||
    ($setOnInsert &&
      Object.prototype.hasOwnProperty.call($setOnInsert, "normalizedCategory"))
  ) {
    throw new Error(
      "normalizedCategory is server-derived and cannot be modified directly."
    );
  }

  const hasTopScope = Object.prototype.hasOwnProperty.call(update, "scope");
  const hasSetScope = $set && Object.prototype.hasOwnProperty.call($set, "scope");
  const hasTopCategory = Object.prototype.hasOwnProperty.call(update, "category");
  const hasSetCategory =
    $set && Object.prototype.hasOwnProperty.call($set, "category");

  if (hasTopScope && hasSetScope && update.scope !== $set.scope) {
    throw new Error("Conflicting scope values in update payload.");
  }
  if (hasTopCategory && hasSetCategory && update.category !== $set.category) {
    throw new Error("Conflicting category values in update payload.");
  }

  const hasInsertScope =
    $setOnInsert && Object.prototype.hasOwnProperty.call($setOnInsert, "scope");
  const hasInsertCategory =
    $setOnInsert &&
    Object.prototype.hasOwnProperty.call($setOnInsert, "category");

  const modifiesScope = hasTopScope || hasSetScope;
  const modifiesCategory = hasTopCategory || hasSetCategory;
  const modifiesInsert = hasInsertScope || hasInsertCategory;

  if (!modifiesScope && !modifiesCategory && !modifiesInsert) {
    return;
  }

  if (this.op === "updateMany") {
    throw new Error(
      "Updating scope or category via updateMany is not supported; update individual documents instead."
    );
  }

  // Normalize & validate $setOnInsert if present (consistent with $set)
  if (modifiesInsert) {
    if ((hasInsertScope && modifiesScope) || (hasInsertCategory && modifiesCategory)) {
      throw new Error(
        "Cannot specify scope or category in both $set and $setOnInsert."
      );
    }

    const insertScope = hasInsertScope ? $setOnInsert.scope : "category";
    const insertCategory = $setOnInsert.category;

    if (insertScope !== "overall" && insertScope !== "category") {
      throw new Error(`Invalid budget scope in $setOnInsert: ${String(insertScope)}`);
    }

    if (insertScope === "overall") {
      if (
        insertCategory !== null &&
        insertCategory !== undefined &&
        insertCategory !== ""
      ) {
        throw new Error("Cannot set a category on an overall budget.");
      }

      update.$setOnInsert = Object.assign({}, $setOnInsert, {
        scope: "overall",
        category: null,
        normalizedCategory: OVERALL_NORMALIZED_CATEGORY,
      });
    } else {
      if (typeof insertCategory !== "string" || !insertCategory.trim()) {
        throw new Error("Category is required for category budgets");
      }
      const trimmedInsert = insertCategory.trim();
      const normalizedInsert = trimmedInsert.toLowerCase();
      if (normalizedInsert === OVERALL_NORMALIZED_CATEGORY) {
        throw new Error(
          `Category label "${OVERALL_NORMALIZED_CATEGORY}" is reserved`
        );
      }
      update.$setOnInsert = Object.assign({}, $setOnInsert, {
        scope: "category",
        category: trimmedInsert,
        normalizedCategory: normalizedInsert,
      });
    }
  }

  if (!modifiesScope && !modifiesCategory) {
    return;
  }

  const incomingScope = hasSetScope ? $set.scope : update.scope;
  const incomingCategory = hasSetCategory ? $set.category : update.category;

  if (
    modifiesCategory &&
    incomingCategory !== null &&
    incomingCategory !== undefined &&
    incomingCategory !== ""
  ) {
    if (typeof incomingCategory !== "string" || !incomingCategory.trim()) {
      throw new Error("Category must be a non-empty string");
    }
    if (incomingCategory.trim().toLowerCase() === OVERALL_NORMALIZED_CATEGORY) {
      throw new Error(
        `Category label "${OVERALL_NORMALIZED_CATEGORY}" is reserved`
      );
    }
  }

  const existing = await this.model
    .findOne(this.getFilter())
    .select("scope category")
    .lean();

  if (!existing && !modifiesScope && !this.getOptions().upsert) {
    return;
  }

  const targetScope = modifiesScope
    ? incomingScope
    : existing?.scope || "category";

  if (targetScope !== "overall" && targetScope !== "category") {
    throw new Error(`Invalid budget scope: ${String(targetScope)}`);
  }

  if (targetScope === "overall") {
    if (
      modifiesCategory &&
      incomingCategory !== null &&
      incomingCategory !== undefined &&
      incomingCategory !== ""
    ) {
      throw new Error("Cannot set a category on an overall budget.");
    }

    delete update.category;
    delete update.scope;
    update.$set = Object.assign({}, $set, {
      scope: "overall",
      category: null,
      normalizedCategory: OVERALL_NORMALIZED_CATEGORY,
    });
    return;
  }

  // targetScope === "category"
  const rawCategory = modifiesCategory ? incomingCategory : existing?.category;

  if (typeof rawCategory !== "string" || !rawCategory.trim()) {
    throw new Error("Category is required for category budgets");
  }

  const trimmed = rawCategory.trim();
  const normalized = trimmed.toLowerCase();

  if (normalized === OVERALL_NORMALIZED_CATEGORY) {
    throw new Error(
      `Category label "${OVERALL_NORMALIZED_CATEGORY}" is reserved`
    );
  }

  delete update.category;
  delete update.scope;
  update.$set = Object.assign({}, $set, {
    scope: "category",
    category: trimmed,
    normalizedCategory: normalized,
  });
});

// Prevent duplicate budgets for the same user, calendar month/year, scope, and category
BudgetSchema.index(
  { userId: 1, year: 1, month: 1, scope: 1, normalizedCategory: 1 },
  { unique: true }
);

module.exports = mongoose.model("Budget", BudgetSchema);
module.exports.OVERALL_NORMALIZED_CATEGORY = OVERALL_NORMALIZED_CATEGORY;
