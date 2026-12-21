import { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import { UserContext } from "../../context/UserContext";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { formatAmount } from "../../utils/helper";
import ExpenseOverview from "../../components/Expense/ExpenseOverview";
import TransactionInfoCard from "../../components/Cards/TransactionInfoCard";
import AddExpenseModal from "../../components/Expense/AddExpenseModal";
import moment from "moment";
import {
  LuDownload,
  LuPlus,
  LuRepeat,
  LuTriangleAlert,
  LuRefreshCw,
  LuTrendingDown,
  LuX,
} from "react-icons/lu";
import toast from "react-hot-toast";
import ThemedToaster from "../../components/layouts/ThemedToaster";
import ScrollReveal from "../../components/common/ScrollReveal";
import EmptyState from "../../components/common/EmptyState";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

const Expense = () => {
  useUserAuth();
  const navigate = useNavigate();
  const { user } = useContext(UserContext);
  const currency = user?.currency || "USD";

  const [expenseData, setExpenseData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [openAddExpenseModal, setOpenAddExpenseModal] = useState(false);
  const [confirmDeleteExpense, setConfirmDeleteExpense] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const showSkeleton = useDelayedLoading(loading && expenseData.length === 0);

  const isMountedRef = useRef(true);
  const deletingRef = useRef(false);
  const deleteDialogRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useScrollLock(Boolean(confirmDeleteExpense));

  useDialogFocusTrap({
    isOpen: Boolean(confirmDeleteExpense),
    containerRef: deleteDialogRef,
    onEscape: () => {
      if (!deletingRef.current) {
        setConfirmDeleteExpense(null);
      }
    },
  });

  // Trigger a fresh expense load
  const fetchExpenseDetails = () => {
    setError("");
    setRefreshKey((k) => k + 1);
  };

  // Handle Add Expense
  const handleAddExpense = async (expense) => {
    const { category, amount, date, icon } = expense;

    // Validation: Check for missing fields
    if (!category || !category.trim()) {
      toast.error("Please enter the category", { id: "expense-action" });
      return;
    }

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      toast.error("Please enter a valid positive amount", {
        id: "expense-action",
      });
      return;
    }

    if (!date) {
      toast.error("Please select a date", { id: "expense-action" });
      return;
    }

    try {
      await axiosInstance.post(API_PATHS.EXPENSE.ADD_EXPENSE, {
        category: category.trim(),
        amount: Number(amount),
        date,
        icon: icon || "",
      });

      toast.success("Expense added successfully", { id: "expense-action" });
      setOpenAddExpenseModal(false);
      fetchExpenseDetails();
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn("Add expense failed:", err?.response?.status || err?.message);
      }
      toast.error(
        err.response?.data?.message || "Failed to add expense",
        { id: "expense-action" }
      );
    }
  };

  // Confirm delete expense with per-item in-flight guard
  const handleConfirmDeleteExpense = async () => {
    if (!confirmDeleteExpense?._id || deletingRef.current) return;

    const targetId = confirmDeleteExpense._id;
    deletingRef.current = true;
    setDeletingId(targetId);

    try {
      await axiosInstance.delete(API_PATHS.EXPENSE.DELETE_EXPENSE(targetId));
      if (!isMountedRef.current) return;

      toast.success("Expense deleted successfully", { id: "expense-action" });
      setConfirmDeleteExpense(null);
      fetchExpenseDetails();
    } catch (err) {
      if (!isMountedRef.current) return;
      if (import.meta.env.DEV) {
        console.warn("Delete expense failed:", err?.response?.status || err?.message);
      }

      if (err.response?.status === 404) {
        toast.error(
          err.response?.data?.message ||
            "Expense record not found or already deleted.",
          { id: "expense-action" }
        );
        setConfirmDeleteExpense(null);
        fetchExpenseDetails();
      } else {
        toast.error(
          err.response?.data?.message || "Failed to delete expense",
          { id: "expense-action" }
        );
      }
    } finally {
      deletingRef.current = false;
      if (isMountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  // Handle Excel download
  const handleDownloadExcel = async () => {
    try {
      const response = await axiosInstance.get(
        API_PATHS.EXPENSE.DOWNLOAD_EXPENSE,
        {
          responseType: "blob",
        }
      );

      // Create a URL for the blob
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "expense_details.xlsx");
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("Expense report downloaded", { id: "expense-download" });
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn("Download expense details failed:", err?.response?.status || err?.message);
      }
      toast.error("Failed to download expense details", {
        id: "expense-download",
      });
    }
  };

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    const loadExpenseDetails = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.EXPENSE.GET_ALL_EXPENSE,
          { signal: controller.signal }
        );

        if (!isMounted || controller.signal.aborted) return;

        if (response.data) {
          setExpenseData(response.data);
          setError("");
        }
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          controller.signal.aborted ||
          !isMounted
        ) {
          return;
        }

        if (import.meta.env.DEV) {
          console.warn("Load expense failed:", err?.response?.status || err?.message);
        }
        setError(
          err.response?.data?.message ||
            "Unable to load expense details. Please try again."
        );
      } finally {
        if (isMounted && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadExpenseDetails();

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [refreshKey]);

  const handleRetryExpense = () => {
    setError("");
    setLoading(true);
    setRefreshKey((k) => k + 1);
  };

  return (
    <DashboardLayout activeMenu="Expense">
      <div className="my-5 mx-auto">
        <ExpenseOverview
          transactions={expenseData}
          loading={loading}
          onAddExpense={() => setOpenAddExpenseModal(true)}
        />

        <ScrollReveal variant="list" delay={70} className="card mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg text-gray-900 dark:text-white">All Expenses</h2>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="card-btn"
                onClick={() => navigate("/recurring-expenses")}
              >
                <LuRepeat className="text-sm" /> Recurring Rules
              </button>

              <button
                type="button"
                className="card-btn shrink-0"
                onClick={handleDownloadExcel}
              >
                <LuDownload className="text-base" /> Download
              </button>
            </div>
          </div>

          {showSkeleton ? (
            <div
              aria-label="Loading expense details"
              className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6 animate-pulse motion-reduce:animate-none"
            >
              {[0, 1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-4 p-3 rounded-lg bg-gray-50/70 dark:bg-[#1b1830]"
                >
                  <div className="w-12 h-12 rounded-full bg-gray-200 dark:bg-slate-700 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-32 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-2.5 w-24 bg-gray-100 dark:bg-slate-800 rounded" />
                  </div>
                  <div className="h-7 w-20 bg-gray-200/80 dark:bg-slate-700/70 rounded-md" />
                </div>
              ))}
            </div>
          ) : loading && expenseData.length === 0 ? (
            <div className="mt-6 h-[156px]" aria-hidden="true" />
          ) : error && expenseData.length === 0 ? (
            <div className="mt-6 p-5 rounded-2xl bg-rose-50/70 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                  <LuTriangleAlert />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                    Failed to load expenses
                  </h2>
                  <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">{error}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleRetryExpense}
                className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
              >
                <LuRefreshCw className="text-xs" />
                <span>Retry</span>
              </button>
            </div>
          ) : expenseData.length > 0 ? (
            <>
              {error && (
                <div className="mt-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={handleRetryExpense}
                    className="font-semibold text-rose-800 dark:text-rose-200 underline shrink-0 cursor-pointer rounded px-1 py-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
              {expenseData.map((item) => {
                const isRecurring = Boolean(item.recurringRuleId);
                const primaryTitle = isRecurring
                  ? item.title || item.category
                  : item.category;
                const categorySubtitle =
                  isRecurring &&
                  item.category &&
                  primaryTitle.trim().toLowerCase() !==
                    item.category.trim().toLowerCase()
                    ? item.category
                    : undefined;
                const formattedDate = isRecurring
                  ? moment
                      .utc(item.occurrenceDate || item.date)
                      .format("Do MMM YYYY")
                  : moment(item.date).format("Do MMM YYYY");

                return (
                  <TransactionInfoCard
                    key={item._id}
                    title={primaryTitle}
                    subtitle={categorySubtitle}
                    badge={isRecurring ? "Auto" : undefined}
                    icon={item.icon}
                    date={formattedDate}
                    amount={item.amount}
                    type="expense"
                    isDeleting={deletingId === item._id}
                    onDelete={() => setConfirmDeleteExpense(item)}
                  />
                );
              })}
              </div>
            </>
          ) : (
            <EmptyState
              icon={<LuTrendingDown />}
              title="No expenses recorded yet"
              description="Track your spending by adding an expense or setting up a recurring rule."
              actionLabel="Add Expense"
              actionIcon={<LuPlus className="text-sm" />}
              onAction={() => setOpenAddExpenseModal(true)}
            />
          )}
        </ScrollReveal>
      </div>

      {openAddExpenseModal && (
        <AddExpenseModal
          isOpen={openAddExpenseModal}
          onClose={() => setOpenAddExpenseModal(false)}
          onAddExpense={handleAddExpense}
        />
      )}

      {/* Explicit Delete Confirmation Dialog */}
      {confirmDeleteExpense && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => {
            if (!deletingId) setConfirmDeleteExpense(null);
          }}
        >
          <div
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-expense-modal-title"
            tabIndex={-1}
            className="bg-white dark:bg-[#141224] w-full max-w-[420px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 my-auto focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                  <LuTriangleAlert />
                </div>
                <div>
                  <h2
                    id="delete-expense-modal-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Delete Expense?
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    This action cannot be undone.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close delete confirmation"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteExpense(null)}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              Are you sure you want to delete{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {confirmDeleteExpense.title || confirmDeleteExpense.category}
              </span>{" "}
              ({formatAmount(confirmDeleteExpense.amount, currency)})?
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteExpense(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={handleConfirmDeleteExpense}
                className="px-4 py-2 rounded-lg text-xs font-medium text-white bg-rose-600 hover:bg-rose-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {deletingId ? "Deleting..." : "Confirm Delete"}
              </button>
            </div>
          </div>
        </div>
      )}

      <ThemedToaster />
    </DashboardLayout>
  );
};

export default Expense;
