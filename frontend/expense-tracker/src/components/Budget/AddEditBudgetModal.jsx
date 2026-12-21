import { useState, useContext, useEffect, useRef } from "react";
import { LuX, LuTriangleAlert, LuInfo, LuRefreshCw } from "react-icons/lu";
import Input from "../layouts/Inputs/input";
import { UserContext } from "../../context/UserContext";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { getCurrencySymbol } from "../../utils/helper";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";

const MONTH_OPTIONS = [
  { value: 1, label: "January" },
  { value: 2, label: "February" },
  { value: 3, label: "March" },
  { value: 4, label: "April" },
  { value: 5, label: "May" },
  { value: 6, label: "June" },
  { value: 7, label: "July" },
  { value: 8, label: "August" },
  { value: 9, label: "September" },
  { value: 10, label: "October" },
  { value: 11, label: "November" },
  { value: 12, label: "December" },
];

const YEAR_OPTIONS = Array.from({ length: 101 }, (_, idx) => 2000 + idx);
const RESERVED_CATEGORY = "__overall__";

const resolveValidMonth = (rawMonth) => {
  const num = Number(rawMonth);
  if (Number.isInteger(num) && num >= 1 && num <= 12) {
    return num;
  }
  return new Date().getUTCMonth() + 1;
};

const resolveValidYear = (rawYear) => {
  const num = Number(rawYear);
  if (Number.isInteger(num) && num >= 2000 && num <= 2100) {
    return num;
  }
  return new Date().getUTCFullYear();
};

const getInitialFormValues = (budget, selectedMonth, selectedYear) => {
  if (budget && budget._id) {
    return {
      scope: budget.scope === "overall" ? "overall" : "category",
      category:
        budget.scope === "overall" ? "" : String(budget.category || "").trim(),
      limitAmount:
        budget.limitAmount !== undefined && budget.limitAmount !== null
          ? String(budget.limitAmount)
          : "",
      month: resolveValidMonth(budget.month),
      year: resolveValidYear(budget.year),
    };
  }

  return {
    scope: "category",
    category: "",
    limitAmount: "",
    month: resolveValidMonth(selectedMonth),
    year: resolveValidYear(selectedYear),
  };
};

const getUniqueSuggestedCategories = (suggestedCategories) => {
  if (!Array.isArray(suggestedCategories)) return [];

  const seen = new Set();
  const list = [];

  for (const raw of suggestedCategories) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    const normalized = trimmed.toLowerCase();
    if (!trimmed || normalized === RESERVED_CATEGORY || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    list.push(trimmed);
  }

  return list;
};

const AddEditBudgetModal = ({
  isOpen,
  onClose,
  onSuccess,
  budget = null,
  selectedMonth,
  selectedYear,
  suggestedCategories = [],
  onRefresh,
}) => {
  const { user } = useContext(UserContext);

  const isEditMode = Boolean(budget && budget._id);
  const initialValues = getInitialFormValues(budget, selectedMonth, selectedYear);

  const [scope, setScope] = useState(initialValues.scope);
  const [category, setCategory] = useState(initialValues.category);
  const [limitAmount, setLimitAmount] = useState(initialValues.limitAmount);
  const [month, setMonth] = useState(initialValues.month);
  const [year, setYear] = useState(initialValues.year);
  const [error, setError] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [invalidField, setInvalidField] = useState(null);
  const [isNotFoundError, setIsNotFoundError] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const sessionKey = isOpen
    ? `${budget?._id || "create"}:${budget?.scope || ""}:${budget?.category ?? ""}:${budget?.limitAmount ?? ""}:${budget?.month ?? ""}:${budget?.year ?? ""}:${selectedMonth ?? ""}:${selectedYear ?? ""}`
    : "closed";
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);

  const dialogRef = useRef(null);
  const categoryRef = useRef(null);
  const limitRef = useRef(null);
  const monthRef = useRef(null);
  const yearRef = useRef(null);
  const isMountedRef = useRef(true);
  const isSubmittingRef = useRef(false);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useScrollLock(Boolean(isOpen));

  useDialogFocusTrap({
    isOpen: Boolean(isOpen),
    containerRef: dialogRef,
    onEscape: () => {
      if (!isSubmittingRef.current) {
        onCloseRef.current?.();
      }
    },
  });

  const resetFormState = (nextBudget = budget) => {
    const nextValues = getInitialFormValues(
      nextBudget,
      selectedMonth,
      selectedYear
    );
    setScope(nextValues.scope);
    setCategory(nextValues.category);
    setLimitAmount(nextValues.limitAmount);
    setMonth(nextValues.month);
    setYear(nextValues.year);
    setError("");
    setInfoMessage("");
    setInvalidField(null);
    setIsNotFoundError(false);
    setIsSubmitting(false);
  };

  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    resetFormState(isOpen ? budget : null);
  }

  if (!isOpen) return null;

  const cleanSuggestions = getUniqueSuggestedCategories(suggestedCategories);
  const normalizedTypedCategory = category.trim().toLowerCase();

  const handleClose = () => {
    if (isSubmittingRef.current) return;
    resetFormState(null);
    onClose?.();
  };

  const handleRefreshAndClose = async () => {
    if (isSubmittingRef.current) return;
    try {
      await onRefresh?.();
    } finally {
      if (isMountedRef.current) {
        resetFormState(null);
        onClose?.();
      }
    }
  };

  const handleScopeChange = (nextScope) => {
    setScope(nextScope);
    setError("");
    setInfoMessage("");
    setInvalidField(null);
    setIsNotFoundError(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (isSubmittingRef.current) return;

    setError("");
    setInfoMessage("");
    setInvalidField(null);
    setIsNotFoundError(false);

    if (scope !== "overall" && scope !== "category") {
      setError('Budget scope must be "overall" or "category".');
      return;
    }

    const trimmedCategory = category.trim();
    if (scope === "category") {
      if (!trimmedCategory) {
        setError("Please enter a category name.");
        setInvalidField("category");
        categoryRef.current?.focus();
        return;
      }
      if (trimmedCategory.toLowerCase() === RESERVED_CATEGORY) {
        setError(`Category "${RESERVED_CATEGORY}" is reserved.`);
        setInvalidField("category");
        categoryRef.current?.focus();
        return;
      }
    }

    const rawAmountStr = String(limitAmount ?? "").trim();
    const parsedLimit = Number(rawAmountStr);
    if (!rawAmountStr || !Number.isFinite(parsedLimit) || parsedLimit < 0.01) {
      setError("Please enter a valid budget limit of at least 0.01.");
      setInvalidField("limitAmount");
      limitRef.current?.focus();
      return;
    }

    const parsedMonth = Number(month);
    if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) {
      setError("Month must be an integer between 1 and 12.");
      setInvalidField("month");
      monthRef.current?.focus();
      return;
    }

    const parsedYear = Number(year);
    if (
      !Number.isInteger(parsedYear) ||
      parsedYear < 2000 ||
      parsedYear > 2100
    ) {
      setError("Year must be an integer between 2000 and 2100.");
      setInvalidField("year");
      yearRef.current?.focus();
      return;
    }

    if (isEditMode) {
      const origScope = budget.scope === "overall" ? "overall" : "category";
      const origCategory =
        origScope === "category" ? String(budget.category || "").trim() : null;
      const origLimit = Number(budget.limitAmount);
      const origMonth = Number(budget.month);
      const origYear = Number(budget.year);

      const scopeChanged = scope !== origScope;
      const categoryChanged =
        scope === "category" &&
        (origScope !== "category" || trimmedCategory !== origCategory);
      const limitChanged = parsedLimit !== origLimit;
      const monthChanged = parsedMonth !== origMonth;
      const yearChanged = parsedYear !== origYear;

      if (
        !scopeChanged &&
        !categoryChanged &&
        !limitChanged &&
        !monthChanged &&
        !yearChanged
      ) {
        setInfoMessage(
          "No changes were made. Update a field or cancel to close."
        );
        return;
      }

      const updatePayload = {};
      if (scopeChanged) {
        updatePayload.scope = scope;
      }
      if (scope === "category" && (scopeChanged || categoryChanged)) {
        updatePayload.category = trimmedCategory;
      }
      if (limitChanged) {
        updatePayload.limitAmount = parsedLimit;
      }
      if (monthChanged) {
        updatePayload.month = parsedMonth;
      }
      if (yearChanged) {
        updatePayload.year = parsedYear;
      }

      isSubmittingRef.current = true;
      setIsSubmitting(true);

      try {
        const response = await axiosInstance.put(
          API_PATHS.BUDGETS.UPDATE_BUDGET(budget._id),
          updatePayload
        );
        if (!isMountedRef.current) return;
        onSuccess?.(response.data);
        resetFormState(null);
        onClose?.();
      } catch (err) {
        if (!isMountedRef.current) return;
        const status = err.response?.status;
        const serverMessage = err.response?.data?.message;

        if (status === 404) {
          setIsNotFoundError(true);
          setError(
            serverMessage ||
              "This budget no longer exists. Refresh your budgets list to sync the latest data."
          );
        } else if (status === 409) {
          setError(
            serverMessage ||
              "A budget for this scope/category and month already exists."
          );
        } else {
          setError(
            serverMessage || "Unable to update budget. Please check your inputs."
          );
        }
      } finally {
        isSubmittingRef.current = false;
        if (isMountedRef.current) {
          setIsSubmitting(false);
        }
      }
      return;
    }

    // Create flow
    const createPayload = {
      scope,
      limitAmount: parsedLimit,
      month: parsedMonth,
      year: parsedYear,
    };
    if (scope === "category") {
      createPayload.category = trimmedCategory;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const response = await axiosInstance.post(
        API_PATHS.BUDGETS.CREATE_BUDGET,
        createPayload
      );
      if (!isMountedRef.current) return;
      onSuccess?.(response.data);
      resetFormState(null);
      onClose?.();
    } catch (err) {
      if (!isMountedRef.current) return;
      const status = err.response?.status;
      const serverMessage = err.response?.data?.message;

      if (status === 409) {
        setError(
          serverMessage ||
            "A budget for this scope/category and month already exists."
        );
      } else {
        setError(
          serverMessage || "Unable to create budget. Please check your inputs."
        );
      }
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  return (
    <div
      data-lenis-prevent
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
      onClick={handleClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="budget-modal-title"
        tabIndex={-1}
        className="bg-white dark:bg-[#141224] w-full max-w-[500px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 relative max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] overflow-y-auto my-auto focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 border-b border-gray-100 dark:border-slate-800">
          <div>
            <h2
              id="budget-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white"
            >
              {isEditMode ? "Edit Budget" : "Create Budget"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              {isEditMode
                ? "Update your monthly spending limit, category, or period."
                : "Set an overall monthly ceiling or category spending target."}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            disabled={isSubmitting}
            className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-pointer p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={handleClose}
          >
            <LuX className="text-xl" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4" noValidate>
          {/* Scope Selector */}
          <div>
            <label className="text-[13px] text-slate-800 dark:text-slate-300 block mb-2">
              Budget Scope
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleScopeChange("category")}
                className={`py-2.5 px-3 rounded-lg text-xs font-medium border transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  scope === "category"
                    ? "bg-[#7143e8] text-white border-[#7143e8] shadow-sm"
                    : "bg-slate-50 dark:bg-[#1e1b33] text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700 hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-purple-700 dark:hover:text-purple-300"
                }`}
              >
                Category Budget
              </button>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => handleScopeChange("overall")}
                className={`py-2.5 px-3 rounded-lg text-xs font-medium border transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                  scope === "overall"
                    ? "bg-[#7143e8] text-white border-[#7143e8] shadow-sm"
                    : "bg-slate-50 dark:bg-[#1e1b33] text-gray-700 dark:text-slate-200 border-gray-200 dark:border-slate-700 hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-purple-700 dark:hover:text-purple-300"
                }`}
              >
                Overall Monthly
              </button>
            </div>
          </div>

          {/* Category Input & Suggested Chips (hidden for Overall scope) */}
          {scope === "category" && (
            <div>
              <Input
                value={category}
                onChange={({ target }) => {
                  setCategory(target.value);
                  setError("");
                  setInfoMessage("");
                  if (invalidField === "category") setInvalidField(null);
                }}
                label="Category"
                placeholder="Groceries, Rent, Utilities, etc."
                type="text"
                name="category"
                required
                ariaInvalid={invalidField === "category"}
                ariaDescribedBy={invalidField === "category" && error ? "budget-modal-error" : undefined}
                inputRef={categoryRef}
                disabled={isSubmitting}
              />

              {cleanSuggestions.length > 0 && (
                <div className="-mt-1 mb-1">
                  <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 block mb-1.5">
                    Existing Expense Categories
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {cleanSuggestions.map((item) => {
                      const isSelected =
                        normalizedTypedCategory === item.toLowerCase();
                      return (
                        <button
                          key={item}
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => {
                            setCategory(item);
                            setError("");
                            setInfoMessage("");
                            if (invalidField === "category") setInvalidField(null);
                          }}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                            isSelected
                              ? "bg-purple-100 dark:bg-purple-500/25 text-purple-700 dark:text-purple-300 border-purple-300 dark:border-purple-500/40"
                              : "bg-gray-50 dark:bg-[#1e1b33] text-gray-700 dark:text-slate-300 border-gray-200 dark:border-slate-700 hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-purple-700 dark:hover:text-purple-300"
                          }`}
                        >
                          {item}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Limit Amount */}
          <Input
            value={limitAmount}
            onChange={({ target }) => {
              setLimitAmount(target.value);
              setError("");
              setInfoMessage("");
              if (invalidField === "limitAmount") setInvalidField(null);
            }}
            label={`Limit Amount (${getCurrencySymbol(user?.currency)})`}
            placeholder="e.g., 500"
            type="number"
            name="limitAmount"
            required
            ariaInvalid={invalidField === "limitAmount"}
            ariaDescribedBy={invalidField === "limitAmount" && error ? "budget-modal-error" : undefined}
            inputRef={limitRef}
            disabled={isSubmitting}
          />

          {/* Month & Year Selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="budget-month"
                className="text-[13px] text-slate-800 dark:text-slate-300 block"
              >
                Month
              </label>
              <select
                ref={monthRef}
                id="budget-month"
                value={month}
                aria-invalid={invalidField === "month"}
                aria-describedby={invalidField === "month" && error ? "budget-modal-error" : undefined}
                disabled={isSubmitting}
                onChange={(e) => {
                  setMonth(Number(e.target.value));
                  setError("");
                  setInfoMessage("");
                  if (invalidField === "month") setInvalidField(null);
                }}
                className={`input-box ${invalidField === "month" ? "input-box--error" : ""} !mb-0 cursor-pointer`}
              >
                {MONTH_OPTIONS.map((opt) => (
                  <option
                    key={opt.value}
                    value={opt.value}
                    className="bg-white text-black dark:bg-slate-900 dark:text-slate-100"
                  >
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="budget-year"
                className="text-[13px] text-slate-800 dark:text-slate-300 block"
              >
                Year
              </label>
              <select
                ref={yearRef}
                id="budget-year"
                value={year}
                aria-invalid={invalidField === "year"}
                aria-describedby={invalidField === "year" && error ? "budget-modal-error" : undefined}
                disabled={isSubmitting}
                onChange={(e) => {
                  setYear(Number(e.target.value));
                  setError("");
                  setInfoMessage("");
                  if (invalidField === "year") setInvalidField(null);
                }}
                className={`input-box ${invalidField === "year" ? "input-box--error" : ""} !mb-0 cursor-pointer`}
              >
                {YEAR_OPTIONS.map((yr) => (
                  <option
                    key={yr}
                    value={yr}
                    className="bg-white text-black dark:bg-slate-900 dark:text-slate-100"
                  >
                    {yr}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Info Message (e.g., unchanged edit submission) */}
          {infoMessage && (
            <div
              role="status"
              aria-live="polite"
              className="p-3 rounded-xl bg-purple-50 dark:bg-purple-500/15 border border-purple-100 dark:border-purple-500/30 flex items-start gap-2.5 text-xs text-purple-900 dark:text-purple-200"
            >
              <LuInfo className="text-primary dark:text-purple-300 text-base shrink-0 mt-0.5" aria-hidden="true" />
              <span>{infoMessage}</span>
            </div>
          )}

          {/* Error Feedback Banner (400 / 409 / 404) */}
          {error && (
            <div
              id="budget-modal-error"
              role="alert"
              className="p-3 rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200/80 dark:border-red-500/30 space-y-2 text-xs text-red-700 dark:text-red-300"
            >
              <div className="flex items-start gap-2.5">
                <LuTriangleAlert className="text-red-500 dark:text-red-400 text-base shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
              {isNotFoundError && onRefresh && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleRefreshAndClose}
                    className="inline-flex items-center gap-1.5 font-semibold text-red-800 dark:text-red-200 bg-white dark:bg-[#1e1b33] px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-500/40 hover:bg-red-100/60 dark:hover:bg-red-500/20 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuRefreshCw className="text-xs" />
                    <span>Refresh Budgets</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleClose}
              className="px-4 py-2.5 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none disabled:opacity-60 disabled:cursor-not-allowed shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {isSubmitting
                ? isEditMode
                  ? "Saving..."
                  : "Creating..."
                : isEditMode
                ? "Save Changes"
                : "Create Budget"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddEditBudgetModal;
