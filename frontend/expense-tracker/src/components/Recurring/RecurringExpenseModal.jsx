import { useState, useContext, useEffect, useRef } from "react";
import { LuX, LuTriangleAlert, LuInfo, LuRefreshCw } from "react-icons/lu";
import Input from "../layouts/Inputs/input";
import EmojiPickerPopup from "../Income/EmojiPickerPopup";
import { UserContext } from "../../context/UserContext";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { getCurrencySymbol } from "../../utils/helper";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";

const FREQUENCY_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
];

const RESERVED_CATEGORY = "__overall__";
const STRICT_YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;
const MIN_AMOUNT = 0.01;
const MAX_TITLE_LENGTH = 100;
const MAX_CATEGORY_LENGTH = 80;
const MAX_DESCRIPTION_LENGTH = 300;
const MAX_ICON_LENGTH = 120;

/**
 * Formats a Date or ISO string into strict UTC YYYY-MM-DD without local timezone shifting.
 */
const toUtcYmdString = (value) => {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (STRICT_YMD_REGEX.test(trimmed)) {
      return trimmed;
    }
  }

  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";

  const year = parsed.getUTCFullYear();
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

/**
 * Validates strict YYYY-MM-DD calendar date bounds (2000..2100) using UTC calendar arithmetic.
 */
const validateStrictUtcYmd = (rawValue, fieldLabel) => {
  if (typeof rawValue !== "string" || !rawValue.trim()) {
    return { valid: false, error: `${fieldLabel} is required.` };
  }

  const trimmed = rawValue.trim();
  const match = trimmed.match(STRICT_YMD_REGEX);
  if (!match) {
    return {
      valid: false,
      error: `${fieldLabel} must follow YYYY-MM-DD format.`,
    };
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (year < MIN_YEAR || year > MAX_YEAR) {
    return {
      valid: false,
      error: `${fieldLabel} year must be between ${MIN_YEAR} and ${MAX_YEAR}.`,
    };
  }

  if (month < 1 || month > 12) {
    return { valid: false, error: `${fieldLabel} has an invalid month.` };
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return {
      valid: false,
      error: `${fieldLabel} is not a valid calendar date.`,
    };
  }

  return { valid: true, value: trimmed };
};

const getInitialFormValues = (rule) => {
  if (rule && rule._id) {
    return {
      title: String(rule.title || ""),
      category: String(rule.category || ""),
      amount:
        rule.amount !== undefined && rule.amount !== null
          ? String(rule.amount)
          : "",
      frequency: FREQUENCY_OPTIONS.some((opt) => opt.value === rule.frequency)
        ? rule.frequency
        : "monthly",
      startDate: toUtcYmdString(rule.startDate) || toUtcYmdString(new Date()),
      endDate: toUtcYmdString(rule.endDate),
      description: String(rule.description || ""),
      icon: String(rule.icon || ""),
    };
  }

  return {
    title: "",
    category: "",
    amount: "",
    frequency: "monthly",
    startDate: toUtcYmdString(new Date()),
    endDate: "",
    description: "",
    icon: "",
  };
};

const RecurringExpenseModal = ({
  isOpen,
  onClose,
  onSubmitSuccess,
  onSuccess,
  rule = null,
  onRefresh,
}) => {
  const { user } = useContext(UserContext);
  useScrollLock(Boolean(isOpen));

  const isEditMode = Boolean(rule && rule._id);
  const isCompleted = isEditMode && rule.status === "completed";
  const lastGeneratedYmd =
    isEditMode &&
    Number(rule.generatedCount) > 0 &&
    rule.lastGeneratedDate
      ? toUtcYmdString(rule.lastGeneratedDate)
      : "";

  const initialValues = getInitialFormValues(rule);

  const [title, setTitle] = useState(initialValues.title);
  const [category, setCategory] = useState(initialValues.category);
  const [amount, setAmount] = useState(initialValues.amount);
  const [frequency, setFrequency] = useState(initialValues.frequency);
  const [startDate, setStartDate] = useState(initialValues.startDate);
  const [endDate, setEndDate] = useState(initialValues.endDate);
  const [description, setDescription] = useState(initialValues.description);
  const [icon, setIcon] = useState(initialValues.icon);

  const [error, setError] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [invalidField, setInvalidField] = useState(null);
  const [showRefreshAction, setShowRefreshAction] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const sessionKey = isOpen
    ? `${rule?._id || "create"}:${rule?.__v ?? ""}:${rule?.status || ""}:${rule?.updatedAt || ""}`
    : "closed";
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);

  const dialogRef = useRef(null);
  const titleRef = useRef(null);
  const categoryRef = useRef(null);
  const amountRef = useRef(null);
  const frequencyRef = useRef(null);
  const startDateRef = useRef(null);
  const endDateRef = useRef(null);
  const descriptionRef = useRef(null);
  const isMountedRef = useRef(true);
  const isSubmittingRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const resetFormState = (nextRule = rule) => {
    const nextValues = getInitialFormValues(nextRule);
    setTitle(nextValues.title);
    setCategory(nextValues.category);
    setAmount(nextValues.amount);
    setFrequency(nextValues.frequency);
    setStartDate(nextValues.startDate);
    setEndDate(nextValues.endDate);
    setDescription(nextValues.description);
    setIcon(nextValues.icon);
    setError("");
    setInfoMessage("");
    setInvalidField(null);
    setShowRefreshAction(false);
    setIsSubmitting(false);
  };

  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    resetFormState(isOpen ? rule : null);
  }

  useDialogFocusTrap({
    isOpen: Boolean(isOpen),
    containerRef: dialogRef,
    onEscape: () => {
      if (!isSubmittingRef.current) {
        onClose?.();
      }
    },
  });

  if (!isOpen) return null;

  const clearFeedback = () => {
    setError("");
    setInfoMessage("");
    setInvalidField(null);
    setShowRefreshAction(false);
  };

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

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;

    clearFeedback();

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Title is required.");
      setInvalidField("title");
      titleRef.current?.focus();
      return;
    }
    if (trimmedTitle.length > MAX_TITLE_LENGTH) {
      setError(`Title cannot exceed ${MAX_TITLE_LENGTH} characters.`);
      setInvalidField("title");
      titleRef.current?.focus();
      return;
    }

    const trimmedCategory = category.trim();
    if (!trimmedCategory) {
      setError("Category is required.");
      setInvalidField("category");
      categoryRef.current?.focus();
      return;
    }
    if (trimmedCategory.length > MAX_CATEGORY_LENGTH) {
      setError(`Category cannot exceed ${MAX_CATEGORY_LENGTH} characters.`);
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

    const rawAmountStr = String(amount ?? "").trim();
    const parsedAmount = Number(rawAmountStr);
    if (
      !rawAmountStr ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount < MIN_AMOUNT
    ) {
      setError("Amount must be a finite number of at least 0.01.");
      setInvalidField("amount");
      amountRef.current?.focus();
      return;
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription.length > MAX_DESCRIPTION_LENGTH) {
      setError(
        `Description cannot exceed ${MAX_DESCRIPTION_LENGTH} characters.`
      );
      setInvalidField("description");
      descriptionRef.current?.focus();
      return;
    }

    const trimmedIcon = icon.trim();
    if (trimmedIcon.length > MAX_ICON_LENGTH) {
      setError(`Icon value cannot exceed ${MAX_ICON_LENGTH} characters.`);
      return;
    }

    let validatedStartYmd = initialValues.startDate;
    let validatedEndYmd = null;

    if (!isCompleted) {
      if (!FREQUENCY_OPTIONS.some((opt) => opt.value === frequency)) {
        setError("Please select a valid recurrence frequency.");
        setInvalidField("frequency");
        frequencyRef.current?.focus();
        return;
      }

      const startValidation = validateStrictUtcYmd(startDate, "Start date");
      if (!startValidation.valid) {
        setError(startValidation.error);
        setInvalidField("startDate");
        startDateRef.current?.focus();
        return;
      }
      validatedStartYmd = startValidation.value;

      if (
        isEditMode &&
        lastGeneratedYmd &&
        validatedStartYmd > lastGeneratedYmd
      ) {
        setError(
          `Start date cannot be later than the last generated occurrence (${lastGeneratedYmd}).`
        );
        setInvalidField("startDate");
        startDateRef.current?.focus();
        return;
      }

      const trimmedEnd = String(endDate ?? "").trim();
      if (trimmedEnd) {
        const endValidation = validateStrictUtcYmd(trimmedEnd, "End date");
        if (!endValidation.valid) {
          setError(endValidation.error);
          setInvalidField("endDate");
          endDateRef.current?.focus();
          return;
        }
        if (endValidation.value < validatedStartYmd) {
          setError("End date cannot be earlier than start date.");
          setInvalidField("endDate");
          endDateRef.current?.focus();
          return;
        }
        validatedEndYmd = endValidation.value;
      }
    }

    if (isEditMode) {
      const origTitle = String(rule.title || "").trim();
      const origCategory = String(rule.category || "").trim();
      const origAmount = Number(rule.amount);
      const origDescription = String(rule.description || "").trim();
      const origIcon = String(rule.icon || "").trim();
      const origFrequency = rule.frequency;
      const origStartYmd = toUtcYmdString(rule.startDate);
      const origEndYmd = toUtcYmdString(rule.endDate) || null;

      const updatePayload = {};
      if (trimmedTitle !== origTitle) updatePayload.title = trimmedTitle;
      if (trimmedCategory !== origCategory) {
        updatePayload.category = trimmedCategory;
      }
      if (parsedAmount !== origAmount) {
        updatePayload.amount = parsedAmount;
      }
      if (trimmedDescription !== origDescription) {
        updatePayload.description = trimmedDescription;
      }
      if (trimmedIcon !== origIcon) updatePayload.icon = trimmedIcon;

      if (!isCompleted) {
        if (frequency !== origFrequency) updatePayload.frequency = frequency;
        if (validatedStartYmd !== origStartYmd) {
          updatePayload.startDate = validatedStartYmd;
        }
        if (validatedEndYmd !== origEndYmd) {
          updatePayload.endDate = validatedEndYmd;
        }
      }

      if (Object.keys(updatePayload).length === 0) {
        setInfoMessage(
          "No changes were made. Update a field or cancel to close."
        );
        return;
      }

      isSubmittingRef.current = true;
      setIsSubmitting(true);

      try {
        const response = await axiosInstance.put(
          API_PATHS.RECURRING.UPDATE_RECURRING(rule._id),
          updatePayload
        );
        if (!isMountedRef.current) return;
        onSubmitSuccess?.(response.data);
        onSuccess?.(response.data);
        resetFormState(null);
        onClose?.();
      } catch (err) {
        if (!isMountedRef.current) return;
        const status = err.response?.status;
        const serverMsg =
          typeof err.response?.data?.message === "string"
            ? err.response.data.message
            : "";

        if (status === 404) {
          setShowRefreshAction(true);
          setError(
            serverMsg ||
              "This recurring expense rule no longer exists. Refresh to sync your list."
          );
        } else if (status === 409) {
          setShowRefreshAction(true);
          setError(
            serverMsg ||
              "This recurring expense was updated concurrently. Refresh and try again."
          );
        } else if (status === 503) {
          setError(
            serverMsg ||
              "Recurring expenses service is temporarily unavailable. Please try again shortly."
          );
        } else {
          setError(
            serverMsg ||
              "Unable to update recurring expense. Please check your inputs."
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

    // Create payload (allowlisted fields only)
    const createPayload = {
      title: trimmedTitle,
      category: trimmedCategory,
      amount: parsedAmount,
      frequency,
      startDate: validatedStartYmd,
      endDate: validatedEndYmd,
      description: trimmedDescription,
      icon: trimmedIcon,
    };

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const response = await axiosInstance.post(
        API_PATHS.RECURRING.CREATE_RECURRING,
        createPayload
      );
      if (!isMountedRef.current) return;
      onSubmitSuccess?.(response.data);
      onSuccess?.(response.data);
      resetFormState(null);
      onClose?.();
    } catch (err) {
      if (!isMountedRef.current) return;
      const status = err.response?.status;
      const serverMsg =
        typeof err.response?.data?.message === "string"
          ? err.response.data.message
          : "";

      if (status === 503) {
        setError(
          serverMsg ||
            "Recurring expenses service is temporarily unavailable. Please try again shortly."
        );
      } else {
        setError(
          serverMsg ||
            "Unable to create recurring expense. Please check your inputs."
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-3 sm:p-4"
      onClick={handleClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="recurring-modal-title"
        tabIndex={-1}
        className="bg-white dark:bg-[#141224] w-full max-w-[540px] rounded-2xl shadow-xl border border-gray-200/60 dark:border-slate-800/90 relative max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] flex flex-col overflow-hidden motion-reduce:transition-none focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Pinned Header */}
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-3 border-b border-gray-100 dark:border-slate-800 shrink-0">
          <div>
            <h2
              id="recurring-modal-title"
              className="text-lg font-semibold text-gray-900 dark:text-white"
            >
              {isEditMode ? "Edit Recurring Expense" : "New Recurring Expense"}
            </h2>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              {isCompleted
                ? "This rule is completed. You can update metadata, but the schedule is locked."
                : isEditMode
                ? "Changes apply to future occurrences only; past generated expenses stay intact."
                : "Automate repeating expenses on a daily, weekly, monthly, or yearly UTC schedule."}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            disabled={isSubmitting}
            className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-pointer p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary shrink-0"
            onClick={handleClose}
          >
            <LuX className="text-xl" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0" noValidate>
          {/* Scrollable Form Content */}
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
          {/* Icon Picker */}
          <EmojiPickerPopup
            icon={icon}
            disabled={isSubmitting}
            onSelect={(selectedIcon) => {
              setIcon(selectedIcon || "");
              clearFeedback();
            }}
          />

          {/* Title & Category */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Input
                value={title}
                onChange={({ target }) => {
                  setTitle(target.value);
                  clearFeedback();
                }}
                label="Title"
                placeholder="e.g., Apartment Rent, Netflix"
                type="text"
                name="title"
                required
                ariaInvalid={invalidField === "title"}
                ariaDescribedBy={invalidField === "title" && error ? "recurring-modal-error" : undefined}
                inputRef={titleRef}
                disabled={isSubmitting}
              />
            </div>

            <div>
              <Input
                value={category}
                onChange={({ target }) => {
                  setCategory(target.value);
                  clearFeedback();
                }}
                label="Category"
                placeholder="e.g., Housing, Utilities"
                type="text"
                name="category"
                required
                ariaInvalid={invalidField === "category"}
                ariaDescribedBy={invalidField === "category" && error ? "recurring-modal-error" : undefined}
                inputRef={categoryRef}
                disabled={isSubmitting}
              />
            </div>
          </div>

          {/* Amount & Frequency */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <Input
                value={amount}
                onChange={({ target }) => {
                  setAmount(target.value);
                  clearFeedback();
                }}
                label={`Amount (${getCurrencySymbol(user?.currency)})`}
                placeholder="e.g., 1200"
                type="number"
                name="amount"
                required
                ariaInvalid={invalidField === "amount"}
                ariaDescribedBy={invalidField === "amount" && error ? "recurring-modal-error" : undefined}
                inputRef={amountRef}
                disabled={isSubmitting}
              />
            </div>

            <div>
              <label
                htmlFor="recurring-frequency"
                className="text-[13px] text-slate-800 dark:text-slate-300 block"
              >
                Frequency
              </label>
              <select
                ref={frequencyRef}
                id="recurring-frequency"
                value={frequency}
                aria-invalid={invalidField === "frequency"}
                aria-describedby={invalidField === "frequency" && error ? "recurring-modal-error" : undefined}
                disabled={isSubmitting || isCompleted}
                onChange={(e) => {
                  setFrequency(e.target.value);
                  clearFeedback();
                }}
                className={`input-box ${invalidField === "frequency" ? "input-box--error" : ""} !mb-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
              >
                {FREQUENCY_OPTIONS.map((opt) => (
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
          </div>

          {/* Start Date & Optional End Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="recurring-start-date"
                className="text-[13px] text-slate-800 dark:text-slate-300 block"
              >
                Start Date (UTC)
              </label>
              <input
                ref={startDateRef}
                id="recurring-start-date"
                type="date"
                min="2000-01-01"
                max={lastGeneratedYmd || "2100-12-31"}
                value={startDate}
                required={!isCompleted}
                aria-invalid={invalidField === "startDate"}
                aria-describedby={invalidField === "startDate" && error ? "recurring-modal-error" : undefined}
                disabled={isSubmitting || isCompleted}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  clearFeedback();
                }}
                className={`input-box ${invalidField === "startDate" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
              />
              {lastGeneratedYmd && !isCompleted && (
                <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-1">
                  Must remain on or before {lastGeneratedYmd}
                </p>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label
                  htmlFor="recurring-end-date"
                  className="text-[13px] text-slate-800 dark:text-slate-300 block"
                >
                  End Date (Optional, UTC)
                </label>
                {endDate && !isCompleted && !isSubmitting && (
                  <button
                    type="button"
                    onClick={() => {
                      setEndDate("");
                      clearFeedback();
                    }}
                    className="text-[11px] font-medium text-purple-700 dark:text-purple-400 hover:underline cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    Clear
                  </button>
                )}
              </div>
              <input
                ref={endDateRef}
                id="recurring-end-date"
                type="date"
                min={startDate || "2000-01-01"}
                max="2100-12-31"
                value={endDate}
                aria-invalid={invalidField === "endDate"}
                aria-describedby={invalidField === "endDate" && error ? "recurring-modal-error" : undefined}
                disabled={isSubmitting || isCompleted}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  clearFeedback();
                }}
                className={`input-box ${invalidField === "endDate" ? "input-box--error" : ""} !mb-0 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <div className="flex items-center justify-between">
              <label
                htmlFor="recurring-description"
                className="text-[13px] text-slate-800 dark:text-slate-300 block"
              >
                Description (Optional)
              </label>
              <span className="text-[11px] text-gray-500 dark:text-slate-400">
                {description.trim().length}/{MAX_DESCRIPTION_LENGTH}
              </span>
            </div>
            <textarea
              ref={descriptionRef}
              id="recurring-description"
              rows={2}
              value={description}
              aria-invalid={invalidField === "description"}
              aria-describedby={invalidField === "description" && error ? "recurring-modal-error" : undefined}
              disabled={isSubmitting}
              placeholder="Optional note for generated transactions"
              onChange={(e) => {
                setDescription(e.target.value);
                clearFeedback();
              }}
              className={`input-box ${invalidField === "description" ? "input-box--error" : ""} !mb-0 resize-none placeholder:text-slate-500 dark:placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
            />
          </div>

          {/* Info Feedback */}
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

          {/* Error Feedback Banner */}
          {error && (
            <div
              id="recurring-modal-error"
              role="alert"
              className="p-3 rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200/80 dark:border-red-500/30 space-y-2 text-xs text-red-700 dark:text-red-300"
            >
              <div className="flex items-start gap-2.5">
                <LuTriangleAlert className="text-red-500 dark:text-red-400 text-base shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
              {showRefreshAction && onRefresh && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleRefreshAndClose}
                    className="inline-flex items-center gap-1.5 font-semibold text-red-800 dark:text-red-200 bg-white dark:bg-[#1e1b33] px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-500/40 hover:bg-red-100/60 dark:hover:bg-red-500/20 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuRefreshCw className="text-xs" />
                    <span>Refresh Rules</span>
                  </button>
                </div>
              )}
            </div>
          )}

          </div>

          {/* Pinned Action Footer */}
          <div className="flex items-center justify-end gap-3 px-6 py-4 border-t border-gray-100 dark:border-slate-800 bg-white dark:bg-[#141224] shrink-0">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleClose}
              className="px-4 py-2.5 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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
                : "Create Recurring Rule"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default RecurringExpenseModal;
