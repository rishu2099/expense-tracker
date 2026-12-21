import { useContext, useEffect, useRef, useState } from "react";
import axios from "axios";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import { UserContext } from "../../context/UserContext";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { formatAmount } from "../../utils/helper";
import IncomeOverview from "../../components/Income/IncomeOverview";
import TransactionInfoCard from "../../components/Cards/TransactionInfoCard";
import AddIncomeModal from "../../components/Income/AddIncomeModal";
import moment from "moment";
import {
  LuDownload,
  LuPlus,
  LuTriangleAlert,
  LuRefreshCw,
  LuTrendingUp,
  LuX,
} from "react-icons/lu";
import toast from "react-hot-toast";
import ThemedToaster from "../../components/layouts/ThemedToaster";
import ScrollReveal from "../../components/common/ScrollReveal";
import EmptyState from "../../components/common/EmptyState";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

const Income = () => {
  useUserAuth();
  const { user } = useContext(UserContext);
  const currency = user?.currency || "USD";

  const [incomeData, setIncomeData] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [openAddIncomeModal, setOpenAddIncomeModal] = useState(false);
  const [confirmDeleteIncome, setConfirmDeleteIncome] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const showSkeleton = useDelayedLoading(loading && incomeData.length === 0);

  const isMountedRef = useRef(true);
  const deletingRef = useRef(false);
  const deleteDialogRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useScrollLock(Boolean(confirmDeleteIncome));

  useDialogFocusTrap({
    isOpen: Boolean(confirmDeleteIncome),
    containerRef: deleteDialogRef,
    onEscape: () => {
      if (!deletingRef.current) {
        setConfirmDeleteIncome(null);
      }
    },
  });

  // Trigger a fresh income load
  const fetchIncomeDetails = () => {
    setError("");
    setRefreshKey((k) => k + 1);
  };

  // Handle Add Income
  const handleAddIncome = async (income) => {
    const { source, amount, date, icon } = income;

    // Validation: Check for missing fields
    if (!source || !source.trim()) {
      toast.error("Please enter the income source", { id: "income-action" });
      return;
    }

    if (!amount || isNaN(amount) || Number(amount) <= 0) {
      toast.error("Please enter a valid positive amount", {
        id: "income-action",
      });
      return;
    }

    if (!date) {
      toast.error("Please select a date", { id: "income-action" });
      return;
    }

    try {
      await axiosInstance.post(API_PATHS.INCOME.ADD_INCOME, {
        source: source.trim(),
        amount: Number(amount),
        date,
        icon: icon || "",
      });

      toast.success("Income added successfully", { id: "income-action" });
      setOpenAddIncomeModal(false);
      fetchIncomeDetails();
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn("Add income failed:", err?.response?.status || err?.message);
      }
      toast.error(
        err.response?.data?.message || "Failed to add income",
        { id: "income-action" }
      );
    }
  };

  // Confirm delete income with per-item in-flight guard
  const handleConfirmDeleteIncome = async () => {
    if (!confirmDeleteIncome?._id || deletingRef.current) return;

    const targetId = confirmDeleteIncome._id;
    deletingRef.current = true;
    setDeletingId(targetId);

    try {
      await axiosInstance.delete(API_PATHS.INCOME.DELETE_INCOME(targetId));
      if (!isMountedRef.current) return;

      toast.success("Income deleted successfully", { id: "income-action" });
      setConfirmDeleteIncome(null);
      fetchIncomeDetails();
    } catch (err) {
      if (!isMountedRef.current) return;
      if (import.meta.env.DEV) {
        console.warn("Delete income failed:", err?.response?.status || err?.message);
      }

      if (err.response?.status === 404) {
        toast.error(
          err.response?.data?.message ||
            "Income record not found or already deleted.",
          { id: "income-action" }
        );
        setConfirmDeleteIncome(null);
        fetchIncomeDetails();
      } else {
        toast.error(
          err.response?.data?.message || "Failed to delete income",
          { id: "income-action" }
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
        API_PATHS.INCOME.DOWNLOAD_INCOME,
        {
          responseType: "blob",
        }
      );

      // Create a URL for the blob
      const url = window.URL.createObjectURL(new Blob([response.data]));
      const link = document.createElement("a");
      link.href = url;
      link.setAttribute("download", "income_details.xlsx");
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      window.URL.revokeObjectURL(url);
      toast.success("Income report downloaded", { id: "income-download" });
    } catch (err) {
      if (import.meta.env.DEV) {
        console.warn("Download income details failed:", err?.response?.status || err?.message);
      }
      toast.error("Failed to download income details", {
        id: "income-download",
      });
    }
  };

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    const loadIncomeDetails = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.INCOME.GET_ALL_INCOME,
          { signal: controller.signal }
        );

        if (!isMounted || controller.signal.aborted) return;

        if (response.data) {
          setIncomeData(response.data);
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
          console.warn("Load income failed:", err?.response?.status || err?.message);
        }
        setError(
          err.response?.data?.message ||
            "Unable to load income details. Please try again."
        );
      } finally {
        if (isMounted && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadIncomeDetails();

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [refreshKey]);

  const handleRetryIncome = () => {
    setError("");
    setLoading(true);
    setRefreshKey((k) => k + 1);
  };

  return (
    <DashboardLayout activeMenu="Income">
      <div className="my-5 mx-auto">
        <IncomeOverview
          transactions={incomeData}
          loading={loading}
          onAddIncome={() => setOpenAddIncomeModal(true)}
        />

        <ScrollReveal variant="list" delay={70} className="card mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg text-gray-900 dark:text-white">Income Sources</h2>

            <button
              type="button"
              className="card-btn shrink-0"
              onClick={handleDownloadExcel}
            >
              <LuDownload className="text-base" /> Download
            </button>
          </div>

          {showSkeleton ? (
            <div
              aria-label="Loading income sources"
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
          ) : loading && incomeData.length === 0 ? (
            <div className="mt-6 h-[156px]" aria-hidden="true" />
          ) : error && incomeData.length === 0 ? (
            <div className="mt-6 p-5 rounded-2xl bg-rose-50/70 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                  <LuTriangleAlert />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                    Failed to load income sources
                  </h2>
                  <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">{error}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleRetryIncome}
                className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
              >
                <LuRefreshCw className="text-xs" />
                <span>Retry</span>
              </button>
            </div>
          ) : incomeData.length > 0 ? (
            <>
              {error && (
                <div className="mt-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200/80 dark:border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
                  <span>{error}</span>
                  <button
                    type="button"
                    onClick={handleRetryIncome}
                    className="font-semibold text-rose-800 dark:text-rose-200 underline shrink-0 cursor-pointer rounded px-1 py-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    Retry
                  </button>
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                {incomeData.map((item) => (
                  <TransactionInfoCard
                    key={item._id}
                    title={item.source}
                    icon={item.icon}
                    date={moment(item.date).format("Do MMM YYYY")}
                    amount={item.amount}
                    type="income"
                    isDeleting={deletingId === item._id}
                    onDelete={() => setConfirmDeleteIncome(item)}
                  />
                ))}
              </div>
            </>
          ) : (
            <EmptyState
              icon={<LuTrendingUp />}
              title="No income sources recorded yet"
              description="Add your salary, freelance, or other earnings to track your balance."
              actionLabel="Add Income"
              actionIcon={<LuPlus className="text-sm" />}
              onAction={() => setOpenAddIncomeModal(true)}
            />
          )}
        </ScrollReveal>
      </div>

      {openAddIncomeModal && (
        <AddIncomeModal
          isOpen={openAddIncomeModal}
          onClose={() => setOpenAddIncomeModal(false)}
          onAddIncome={handleAddIncome}
        />
      )}

      {/* Explicit Delete Confirmation Dialog */}
      {confirmDeleteIncome && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => {
            if (!deletingId) setConfirmDeleteIncome(null);
          }}
        >
          <div
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-income-modal-title"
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
                    id="delete-income-modal-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Delete Income?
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
                onClick={() => setConfirmDeleteIncome(null)}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              Are you sure you want to delete{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {confirmDeleteIncome.source}
              </span>{" "}
              ({formatAmount(confirmDeleteIncome.amount, currency)})?
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteIncome(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={handleConfirmDeleteIncome}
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

export default Income;
