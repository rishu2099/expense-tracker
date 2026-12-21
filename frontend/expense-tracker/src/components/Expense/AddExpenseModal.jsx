import { useState, useContext, useEffect, useRef } from "react";
import { LuX, LuTriangleAlert } from "react-icons/lu";
import Input from "../layouts/Inputs/input";
import EmojiPickerPopup from "../Income/EmojiPickerPopup";
import { UserContext } from "../../context/UserContext";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { getCurrencySymbol } from "../../utils/helper";

const AddExpenseModal = ({ isOpen, onClose, onAddExpense }) => {
  const { user } = useContext(UserContext);
  useScrollLock(Boolean(isOpen));
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [icon, setIcon] = useState("");
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const dialogRef = useRef(null);
  const categoryRef = useRef(null);
  const amountRef = useRef(null);
  const dateRef = useRef(null);
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);

  const resetForm = () => {
    setCategory("");
    setAmount("");
    setDate("");
    setIcon("");
    setError("");
    setInvalidField(null);
  };

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useDialogFocusTrap({
    isOpen: Boolean(isOpen),
    containerRef: dialogRef,
    onEscape: () => {
      if (!submittingRef.current) {
        resetForm();
        onCloseRef.current?.();
      }
    },
  });

  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) {
      resetForm();
    }
  }

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current) return;

    const trimmedCategory = String(category || "").trim();
    const numericAmount = Number(amount);

    if (!trimmedCategory) {
      setError("Please enter the category.");
      setInvalidField("category");
      categoryRef.current?.focus();
      return;
    }

    if (!String(amount ?? "").trim() || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError("Please enter a valid positive amount.");
      setInvalidField("amount");
      amountRef.current?.focus();
      return;
    }

    if (!date || Number.isNaN(new Date(date).getTime())) {
      setError("Please select a valid date.");
      setInvalidField("date");
      dateRef.current?.focus();
      return;
    }

    setError("");
    setInvalidField(null);
    submittingRef.current = true;
    setIsSubmitting(true);
    try {
      await onAddExpense({
        category: trimmedCategory,
        amount,
        date,
        icon,
      });
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleClose = () => {
    if (submittingRef.current) return;
    resetForm();
    onClose();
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
        aria-labelledby="add-expense-modal-title"
        tabIndex={-1}
        className="bg-white dark:bg-[#141224] dark:border dark:border-slate-800/90 w-full max-w-[480px] rounded-2xl p-6 shadow-xl relative overflow-visible my-auto focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-2">
          <h2
            id="add-expense-modal-title"
            className="text-lg font-semibold text-gray-900 dark:text-white"
          >
            Add Expense
          </h2>
          <button
            type="button"
            aria-label="Close modal"
            disabled={isSubmitting}
            className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-pointer p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={handleClose}
          >
            <LuX className="text-xl" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4" noValidate>
          <EmojiPickerPopup
            icon={icon}
            disabled={isSubmitting}
            onSelect={(selectedIcon) => setIcon(selectedIcon)}
          />

          <Input
            value={category}
            onChange={({ target }) => {
              setCategory(target.value);
              if (invalidField === "category") {
                setInvalidField(null);
                setError("");
              }
            }}
            label="Category"
            placeholder="Rent, Groceries, etc"
            type="text"
            name="category"
            required
            ariaInvalid={invalidField === "category"}
            ariaDescribedBy={
              invalidField === "category" && error ? "add-expense-form-error" : undefined
            }
            inputRef={categoryRef}
            disabled={isSubmitting}
          />

          <Input
            value={amount}
            onChange={({ target }) => {
              setAmount(target.value);
              if (invalidField === "amount") {
                setInvalidField(null);
                setError("");
              }
            }}
            label={`Amount (${getCurrencySymbol(user?.currency)})`}
            placeholder=""
            type="number"
            name="amount"
            required
            ariaInvalid={invalidField === "amount"}
            ariaDescribedBy={
              invalidField === "amount" && error ? "add-expense-form-error" : undefined
            }
            inputRef={amountRef}
            disabled={isSubmitting}
          />

          <Input
            value={date}
            onChange={({ target }) => {
              setDate(target.value);
              if (invalidField === "date") {
                setInvalidField(null);
                setError("");
              }
            }}
            label="Date"
            placeholder="dd/mm/yyyy"
            type="date"
            name="date"
            required
            ariaInvalid={invalidField === "date"}
            ariaDescribedBy={
              invalidField === "date" && error ? "add-expense-form-error" : undefined
            }
            inputRef={dateRef}
            disabled={isSubmitting}
          />

          {error && (
            <p
              id="add-expense-form-error"
              role="alert"
              className="flex items-center gap-1.5 text-red-600 dark:text-red-400 text-xs mt-1 pb-1"
            >
              <LuTriangleAlert className="text-sm shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </p>
          )}

          <div className="flex justify-end mt-6">
            <button
              type="submit"
              disabled={isSubmitting}
              className="bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none disabled:opacity-60 disabled:cursor-not-allowed shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              {isSubmitting ? "Adding..." : "Add Expense"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddExpenseModal;
