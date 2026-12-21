import { useState, useEffect, useContext, useRef, useCallback } from "react";
import axios from "axios";
import toast from "react-hot-toast";
import ThemedToaster from "../../components/layouts/ThemedToaster";
import {
  LuPiggyBank,
  LuPlus,
  LuChevronLeft,
  LuChevronRight,
  LuPencil,
  LuTrash2,
  LuTriangleAlert,
  LuCircleCheck,
  LuClock,
  LuRefreshCw,
  LuWalletMinimal,
  LuLayers,
  LuX,
} from "react-icons/lu";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import AddEditBudgetModal from "../../components/Budget/AddEditBudgetModal";
import { useUserAuth } from "../../hooks/useUserAuth";
import { UserContext } from "../../context/UserContext";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { formatAmount } from "../../utils/helper";
import { useScrollLock } from "../../context/SmoothScrollContext";
import ScrollReveal, { ProgressBarReveal } from "../../components/common/ScrollReveal";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const YEAR_OPTIONS = Array.from({ length: 101 }, (_, idx) => 2000 + idx);
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

const ALERT_BADGE_MAP = {
  normal: {
    label: "On Track",
    badgeClass:
      "bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
    barClass: "bg-primary",
  },
  warning: {
    label: "Approaching Limit",
    badgeClass:
      "bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
    barClass: "bg-amber-500",
  },
  exceeded: {
    label: "Over Budget",
    badgeClass:
      "bg-rose-50 text-rose-700 border border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
    barClass: "bg-rose-500",
  },
};

const getAlertMeta = (status) =>
  ALERT_BADGE_MAP[status] || ALERT_BADGE_MAP.normal;

const getClampedBarWidth = (utilizationPercent) => {
  const num = Number(utilizationPercent);
  if (!Number.isFinite(num) || num <= 0) return "0%";
  return `${Math.min(num, 100)}%`;
};

const Budgets = () => {
  useUserAuth();

  const { user } = useContext(UserContext);
  const userKey = String(user?._id || user?.id || user?.email || "");

  const [selectedPeriod, setSelectedPeriod] = useState(() => {
    const now = new Date();
    return {
      month: now.getUTCMonth() + 1,
      year: now.getUTCFullYear(),
    };
  });

  const selectedMonth = selectedPeriod.month;
  const selectedYear = selectedPeriod.year;

  const [summaryData, setSummaryData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(userKey));
  const [error, setError] = useState("");

  const [openModal, setOpenModal] = useState(false);
  const [editingBudget, setEditingBudget] = useState(null);
  const [confirmDeleteBudget, setConfirmDeleteBudget] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  useScrollLock(Boolean(confirmDeleteBudget));
  const deleteDialogRef = useRef(null);

  const [prevUserKey, setPrevUserKey] = useState(userKey);
  if (prevUserKey !== userKey) {
    setPrevUserKey(userKey);
    setSummaryData(null);
    setError("");
    setLoading(Boolean(userKey));
    setOpenModal(false);
    setEditingBudget(null);
    setConfirmDeleteBudget(null);
    setDeletingId(null);
  }

  const isMountedRef = useRef(true);
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const deletingRef = useRef(false);

  const fetchSummaryForPeriod = useCallback(
    async (targetMonth, targetYear, { showSkeleton = true } = {}) => {
      if (!userKey) return;

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      requestSeqRef.current += 1;
      const requestId = requestSeqRef.current;

      if (showSkeleton) {
        setLoading(true);
      }
      setError("");

      try {
        const response = await axiosInstance.get(
          API_PATHS.BUDGETS.GET_SUMMARY,
          {
            params: {
              month: Number(targetMonth),
              year: Number(targetYear),
            },
            signal: controller.signal,
          }
        );

        if (!isMountedRef.current || requestId !== requestSeqRef.current) {
          return;
        }

        setSummaryData(response.data || null);
        setError("");
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          err.code === "ERR_CANCELED" ||
          controller.signal.aborted
        ) {
          return;
        }

        if (!isMountedRef.current || requestId !== requestSeqRef.current) {
          return;
        }

        setError(
          err.response?.data?.message ||
            "Unable to load monthly budgets. Please try again."
        );
      } finally {
        if (isMountedRef.current && requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [userKey]
  );

  useEffect(() => {
    isMountedRef.current = true;

    if (!userKey) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      return () => {
        isMountedRef.current = false;
      };
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    requestSeqRef.current += 1;
    const requestId = requestSeqRef.current;

    const loadInitialPeriod = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.BUDGETS.GET_SUMMARY,
          {
            params: {
              month: Number(selectedMonth),
              year: Number(selectedYear),
            },
            signal: controller.signal,
          }
        );

        if (!isMountedRef.current || requestId !== requestSeqRef.current) {
          return;
        }

        setSummaryData(response.data || null);
        setError("");
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          err.code === "ERR_CANCELED" ||
          controller.signal.aborted
        ) {
          return;
        }

        if (!isMountedRef.current || requestId !== requestSeqRef.current) {
          return;
        }

        setError(
          err.response?.data?.message ||
            "Unable to load monthly budgets. Please try again."
        );
      } finally {
        if (isMountedRef.current && requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    };

    loadInitialPeriod();

    return () => {
      isMountedRef.current = false;
      controller.abort();
    };
  }, [userKey, selectedMonth, selectedYear]);

  useDialogFocusTrap({
    isOpen: Boolean(confirmDeleteBudget),
    containerRef: deleteDialogRef,
    onEscape: () => {
      if (!deletingId) {
        setConfirmDeleteBudget(null);
      }
    },
  });

  const isAtMinBoundary = selectedYear <= MIN_YEAR && selectedMonth <= 1;
  const isAtMaxBoundary = selectedYear >= MAX_YEAR && selectedMonth >= 12;

  const updatePeriod = (nextMonth, nextYear) => {
    const clampedYear = Math.min(Math.max(Number(nextYear), MIN_YEAR), MAX_YEAR);
    const clampedMonth = Math.min(Math.max(Number(nextMonth), 1), 12);
    if (clampedMonth === selectedMonth && clampedYear === selectedYear) return;

    setLoading(true);
    setError("");
    setConfirmDeleteBudget(null);
    setSelectedPeriod({ month: clampedMonth, year: clampedYear });
  };

  const handlePrevMonth = () => {
    if (isAtMinBoundary) return;
    if (selectedMonth === 1) {
      updatePeriod(12, selectedYear - 1);
    } else {
      updatePeriod(selectedMonth - 1, selectedYear);
    }
  };

  const handleNextMonth = () => {
    if (isAtMaxBoundary) return;
    if (selectedMonth === 12) {
      updatePeriod(1, selectedYear + 1);
    } else {
      updatePeriod(selectedMonth + 1, selectedYear);
    }
  };

  const handleOpenCreateModal = () => {
    setEditingBudget(null);
    setOpenModal(true);
  };

  const handleOpenEditModal = (budgetItem) => {
    setEditingBudget(budgetItem);
    setOpenModal(true);
  };

  const handleModalSuccess = (result) => {
    const msg =
      result?.message ||
      (editingBudget
        ? "Budget updated successfully"
        : "Budget created successfully");
    toast.success(msg);
    setOpenModal(false);
    setEditingBudget(null);
    fetchSummaryForPeriod(selectedMonth, selectedYear, { showSkeleton: false });
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteBudget?._id || deletingRef.current) return;

    const targetId = confirmDeleteBudget._id;
    deletingRef.current = true;
    setDeletingId(targetId);

    try {
      const response = await axiosInstance.delete(
        API_PATHS.BUDGETS.DELETE_BUDGET(targetId)
      );
      if (!isMountedRef.current) return;

      toast.success(response.data?.message || "Budget deleted successfully");
      setConfirmDeleteBudget(null);
      await fetchSummaryForPeriod(selectedMonth, selectedYear, {
        showSkeleton: false,
      });
    } catch (err) {
      if (!isMountedRef.current) return;
      const status = err.response?.status;
      const serverMsg = err.response?.data?.message;

      if (status === 404) {
        toast.error(
          serverMsg || "Budget not found or already deleted. Refreshing list."
        );
        setConfirmDeleteBudget(null);
        await fetchSummaryForPeriod(selectedMonth, selectedYear, {
          showSkeleton: false,
        });
      } else {
        toast.error(serverMsg || "Failed to delete budget. Please try again.");
      }
    } finally {
      deletingRef.current = false;
      if (isMountedRef.current) {
        setDeletingId(null);
      }
    }
  };

  const isPeriodSynced =
    summaryData &&
    summaryData.month === selectedMonth &&
    summaryData.year === selectedYear;
  const activeData = isPeriodSynced ? summaryData : null;
  const showSkeleton = useDelayedLoading(loading && !activeData);

  const currency = activeData?.currency || user?.currency || "USD";
  const summary = activeData?.summary || {};
  const overallBudget = activeData?.overallBudget || null;
  const categoryBudgets = activeData?.categoryBudgets || [];
  const suggestedCategories = activeData?.suggestedCategories || [];
  const hasAnyBudget = Boolean(overallBudget) || categoryBudgets.length > 0;

  const periodLabel = `${MONTH_NAMES[selectedMonth - 1]} ${selectedYear}`;
  const overallAlertMeta = getAlertMeta(overallBudget?.alertStatus);

  return (
    <DashboardLayout activeMenu="Budgets">
      <div className="my-5 mx-auto max-w-7xl space-y-6">
        {/* Page Header & Month/Year Controls */}
        <div className="card flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="icon-badge icon-badge--purple w-12 h-12 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
              <LuPiggyBank />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">Budgets</h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Plan overall monthly limits and category caps with real-time 80% and 100% alerts.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* UTC Month/Year Navigation */}
            <div className="flex items-center gap-1.5 bg-gray-50 dark:bg-[#1b1830] border border-gray-200/70 dark:border-slate-700/80 rounded-xl p-1">
              <button
                type="button"
                aria-label="Previous month"
                disabled={isAtMinBoundary}
                onClick={handlePrevMonth}
                className="icon-glow-btn p-2 rounded-lg text-gray-600 dark:text-slate-300 hover:text-primary dark:hover:text-purple-300 hover:bg-white dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuChevronLeft className="text-base" />
              </button>

              <select
                aria-label="Select month"
                value={selectedMonth}
                onChange={(e) =>
                  updatePeriod(Number(e.target.value), selectedYear)
                }
                className="bg-transparent text-xs font-medium text-gray-800 dark:text-slate-100 px-2 py-1.5 rounded-md cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                {MONTH_NAMES.map((name, index) => (
                  <option
                    key={name}
                    value={index + 1}
                    className="bg-white text-black dark:bg-slate-900 dark:text-slate-100"
                  >
                    {name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Select year"
                value={selectedYear}
                onChange={(e) =>
                  updatePeriod(selectedMonth, Number(e.target.value))
                }
                className="bg-transparent text-xs font-medium text-gray-800 dark:text-slate-100 px-2 py-1.5 rounded-md cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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

              <button
                type="button"
                aria-label="Next month"
                disabled={isAtMaxBoundary}
                onClick={handleNextMonth}
                className="icon-glow-btn p-2 rounded-lg text-gray-600 dark:text-slate-300 hover:text-primary dark:hover:text-purple-300 hover:bg-white dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuChevronRight className="text-base" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleOpenCreateModal}
              className="flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2.5 rounded-xl cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <LuPlus className="text-base" />
              <span>Set Budget</span>
            </button>
          </div>
        </div>

        {/* Loading Skeleton */}
        {showSkeleton && (
          <div
            aria-label="Loading budgets"
            className="space-y-6 animate-pulse motion-reduce:animate-none"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {[1, 2, 3, 4].map((idx) => (
                <div
                  key={idx}
                  className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 h-28 flex items-center gap-4"
                >
                  <div className="w-12 h-12 rounded-full bg-purple-100/70 dark:bg-purple-500/20 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3 w-24 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-5 w-28 bg-gray-200 dark:bg-slate-700 rounded" />
                  </div>
                </div>
              ))}
            </div>
            <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-purple-100/70 dark:bg-purple-500/20" />
                  <div className="space-y-2">
                    <div className="h-4 w-44 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-3 w-32 bg-gray-100 dark:bg-slate-800 rounded" />
                  </div>
                </div>
                <div className="h-8 w-20 bg-gray-100 dark:bg-slate-800 rounded-lg" />
              </div>
              <div className="h-2.5 w-full bg-gray-100 dark:bg-slate-800 rounded-full" />
              <div className="flex justify-between">
                <div className="h-3 w-28 bg-gray-100 dark:bg-slate-800 rounded" />
                <div className="h-3 w-24 bg-gray-100 dark:bg-slate-800 rounded" />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <div className="space-y-2">
                      <div className="h-4 w-28 bg-gray-200 dark:bg-slate-700 rounded" />
                      <div className="h-4 w-16 bg-gray-100 dark:bg-slate-800 rounded-full" />
                    </div>
                    <div className="h-7 w-14 bg-gray-100 dark:bg-slate-800 rounded-lg" />
                  </div>
                  <div className="space-y-2">
                    <div className="flex justify-between">
                      <div className="h-3 w-24 bg-gray-100 dark:bg-slate-800 rounded" />
                      <div className="h-3 w-10 bg-gray-200 dark:bg-slate-700 rounded" />
                    </div>
                    <div className="h-2 w-full bg-gray-100 dark:bg-slate-800 rounded-full" />
                  </div>
                  <div className="h-3 w-24 bg-gray-100 dark:bg-slate-800 rounded pt-1" />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Inline Error State */}
        {error && !loading && (
          <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-red-200/80 dark:border-red-500/30 shadow-sm dark:shadow-none flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-red-500 dark:text-red-400 text-xl shrink-0">
                <LuTriangleAlert />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                  Failed to Load Budgets
                </h2>
                <p className="text-xs text-gray-600 dark:text-slate-300 mt-1">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                fetchSummaryForPeriod(selectedMonth, selectedYear, {
                  showSkeleton: true,
                })
              }
              className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
            >
              <LuRefreshCw className="text-sm" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Main Content when data is loaded */}
        {activeData && !error && (
          <>
            {/* Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {/* Total Month Spending */}
              <ScrollReveal delay={0} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--red w-12 h-12 text-white text-xl shrink-0">
                  <LuWalletMinimal className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Total Month Spending
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5 truncate">
                    {formatAmount(summary.totalMonthSpent || 0, currency)}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    {periodLabel} (UTC)
                  </p>
                </div>
              </div>
              </ScrollReveal>

              {/* Overall Budget Limit & Status */}
              <ScrollReveal delay={80} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--purple w-12 h-12 text-white text-xl shrink-0">
                  <LuPiggyBank className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Overall Budget Limit
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5 truncate">
                    {summary.overallLimit !== null &&
                    summary.overallLimit !== undefined
                      ? formatAmount(summary.overallLimit, currency)
                      : "Not Set"}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    {overallBudget
                      ? overallAlertMeta.label
                      : "No monthly ceiling"}
                  </p>
                </div>
              </div>
              </ScrollReveal>

              {/* Category Budget Allocation */}
              <ScrollReveal delay={160} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--orange w-12 h-12 text-white text-xl shrink-0">
                  <LuLayers className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Category Allocation
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5 truncate">
                    {formatAmount(
                      summary.totalCategoryBudgetsLimit || 0,
                      currency
                    )}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    {categoryBudgets.length}{" "}
                    {categoryBudgets.length === 1 ? "category" : "categories"} •{" "}
                    {formatAmount(
                      summary.totalCategoryBudgetsSpent || 0,
                      currency
                    )}{" "}
                    spent
                  </p>
                </div>
              </div>
              </ScrollReveal>

              {/* Warning & Exceeded Alert Counts */}
              <ScrollReveal delay={240} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div
                  className={`summary-orb-icon w-12 h-12 text-white text-xl shrink-0 ${
                    (summary.exceededCount || 0) > 0
                      ? "summary-orb-icon--red"
                      : (summary.warningCount || 0) > 0
                      ? "summary-orb-icon--amber"
                      : "summary-orb-icon--emerald"
                  }`}
                >
                  {(summary.exceededCount || 0) > 0 ||
                  (summary.warningCount || 0) > 0 ? (
                    <LuTriangleAlert className="relative z-10" />
                  ) : (
                    <LuCircleCheck className="relative z-10" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Budget Alerts
                  </h2>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
                      {summary.warningCount || 0} Warning
                    </span>
                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                      {summary.exceededCount || 0} Exceeded
                    </span>
                  </div>
                </div>
              </div>
              </ScrollReveal>
            </div>

            {/* Empty State when neither Overall nor Category budgets exist */}
            {!hasAnyBudget ? (
              <div className="card py-12 text-center">
                <div className="icon-badge icon-badge--purple w-14 h-14 mx-auto rounded-2xl text-primary dark:text-purple-300 text-2xl">
                  <LuPiggyBank />
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white mt-4">
                  No budgets configured for {periodLabel}
                </h2>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-1.5 max-w-md mx-auto leading-relaxed">
                  Create an overall monthly spending ceiling or category budgets to track progress and trigger 80% warning and 100% exceeded alerts.
                </p>
                <div className="mt-5 flex justify-center">
                  <button
                    type="button"
                    onClick={handleOpenCreateModal}
                    className="inline-flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-xl cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuPlus className="text-base" />
                    <span>Set Budget</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Overall Monthly Budget Card */}
                {overallBudget && (
                  <ScrollReveal variant="fade-up" className="min-w-0">
                  <div className="card card-hover space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-lg shrink-0">
                          <LuPiggyBank />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                              Overall Monthly Budget
                            </h2>
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${overallAlertMeta.badgeClass}`}
                            >
                              {overallBudget.alertStatus === "normal" ? (
                                <LuCircleCheck className="text-xs" />
                              ) : (
                                <LuTriangleAlert className="text-xs" />
                              )}
                              <span>{overallAlertMeta.label}</span>
                            </span>
                          </div>
                          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                            {periodLabel} • Tracks all expenses this month
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label="Edit overall budget"
                          onClick={() => handleOpenEditModal(overallBudget)}
                          className="icon-glow-btn p-2 rounded-lg text-gray-500 dark:text-slate-400 hover:text-primary dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-500/15 border border-gray-200/70 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          title="Edit overall budget"
                        >
                          <LuPencil className="text-sm" />
                        </button>
                        <button
                          type="button"
                          aria-label="Delete overall budget"
                          disabled={deletingId === overallBudget._id}
                          onClick={() => setConfirmDeleteBudget(overallBudget)}
                          className="icon-glow-btn icon-glow-btn--danger p-2 rounded-lg text-gray-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 border border-gray-200/70 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                          title="Delete overall budget"
                        >
                          <LuTrash2 className="text-sm" />
                        </button>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div>
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span className="font-medium text-gray-700 dark:text-slate-200">
                          {formatAmount(overallBudget.spentAmount, currency)} spent of{" "}
                          {formatAmount(overallBudget.limitAmount, currency)}
                        </span>
                        <span className="font-bold text-gray-900 dark:text-white">
                          {overallBudget.utilizationPercent}%
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-gray-100 dark:bg-slate-800 rounded-full overflow-hidden">
                        <ProgressBarReveal
                          key={overallBudget._id}
                          ariaLabel="Overall Monthly Budget progress"
                          ariaValue={overallBudget.utilizationPercent}
                          targetWidth={getClampedBarWidth(
                            overallBudget.utilizationPercent
                          )}
                          className={`h-full rounded-full ${overallAlertMeta.barClass}`}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      {overallBudget.alertStatus === "exceeded" ||
                      overallBudget.overBudgetAmount > 0 ? (
                        <span className="font-semibold text-rose-600 dark:text-rose-400">
                          Over by{" "}
                          {formatAmount(
                            overallBudget.overBudgetAmount,
                            currency
                          )}
                        </span>
                      ) : (
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          Remaining:{" "}
                          {formatAmount(
                            overallBudget.remainingAmount,
                            currency
                          )}
                        </span>
                      )}
                      <span className="text-gray-500 dark:text-slate-400">
                        80% warning at{" "}
                        {formatAmount(overallBudget.limitAmount * 0.8, currency)}
                      </span>
                    </div>
                  </div>
                  </ScrollReveal>
                )}

                {/* Category Budgets Section */}
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                        Category Budgets
                      </h2>
                      <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                        Per-category monthly spending targets for {periodLabel}
                      </p>
                    </div>
                    <span className="text-xs font-medium text-gray-500 dark:text-slate-300 bg-white dark:bg-[#141224] px-3 py-1 rounded-full border border-gray-200/70 dark:border-slate-800/80">
                      {categoryBudgets.length}{" "}
                      {categoryBudgets.length === 1 ? "Category" : "Categories"}
                    </span>
                  </div>

                  {categoryBudgets.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                      {categoryBudgets.map((item, idx) => {
                        const meta = getAlertMeta(item.alertStatus);
                        const isExceeded =
                          item.alertStatus === "exceeded" ||
                          item.overBudgetAmount > 0;

                        return (
                          <ScrollReveal
                            key={item._id}
                            delay={(idx % 3) * 80}
                            className="min-w-0"
                          >
                          <div className="card card-hover space-y-4 h-full">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="text-sm font-semibold text-gray-900 dark:text-white truncate">
                                  {item.category}
                                </h3>
                                <span
                                  className={`inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${meta.badgeClass}`}
                                >
                                  {item.alertStatus === "normal" ? (
                                    <LuCircleCheck className="text-[11px]" />
                                  ) : (
                                    <LuTriangleAlert className="text-[11px]" />
                                  )}
                                  <span>{meta.label}</span>
                                </span>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  aria-label={`Edit ${item.category} budget`}
                                  onClick={() => handleOpenEditModal(item)}
                                  className="icon-glow-btn p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:text-primary dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-500/15 border border-gray-200/60 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                  title="Edit budget"
                                >
                                  <LuPencil className="text-xs" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete ${item.category} budget`}
                                  disabled={deletingId === item._id}
                                  onClick={() => setConfirmDeleteBudget(item)}
                                  className="icon-glow-btn icon-glow-btn--danger p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 border border-gray-200/60 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                  title="Delete budget"
                                >
                                  <LuTrash2 className="text-xs" />
                                </button>
                              </div>
                            </div>

                            {/* Utilization Progress Bar */}
                            <div>
                              <div className="flex items-center justify-between text-xs mb-1.5">
                                <span className="text-gray-600 dark:text-slate-300">
                                  {formatAmount(item.spentAmount, currency)} /{" "}
                                  <span className="font-semibold text-gray-900 dark:text-white">
                                    {formatAmount(item.limitAmount, currency)}
                                  </span>
                                </span>
                                <span className="font-bold text-gray-900 dark:text-white">
                                  {item.utilizationPercent}%
                                </span>
                              </div>

                              <div className="w-full h-2 bg-gray-100 dark:bg-slate-800 rounded-full overflow-hidden">
                                <ProgressBarReveal
                                  key={item._id}
                                  ariaLabel={`${item.category} budget progress`}
                                  ariaValue={item.utilizationPercent}
                                  targetWidth={getClampedBarWidth(
                                    item.utilizationPercent
                                  )}
                                  delay={(idx % 3) * 70}
                                  className={`h-full rounded-full ${meta.barClass}`}
                                />
                              </div>
                            </div>

                            {/* Remaining or Excess */}
                            <div className="pt-2 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-xs">
                              {isExceeded ? (
                                <span className="font-semibold text-rose-600 dark:text-rose-400">
                                  Over by{" "}
                                  {formatAmount(item.overBudgetAmount, currency)}
                                </span>
                              ) : (
                                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                                  Remaining:{" "}
                                  {formatAmount(item.remainingAmount, currency)}
                                </span>
                              )}
                              <span className="inline-flex items-center gap-1 text-[11px] text-gray-500 dark:text-slate-400">
                                <LuClock className="text-[11px]" />
                                <span>{MONTH_NAMES[item.month - 1]}</span>
                              </span>
                            </div>
                          </div>
                          </ScrollReveal>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="card py-8 text-center">
                      <p className="text-sm font-medium text-gray-800 dark:text-slate-100">
                        No category budgets set for {periodLabel}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
                        Your overall monthly budget is active above. Add category limits to monitor specific spending areas.
                      </p>
                      <div className="mt-4 flex justify-center">
                        <button
                          type="button"
                          onClick={handleOpenCreateModal}
                          className="card-btn !text-purple-700 dark:!text-purple-300 !bg-purple-50 dark:!bg-purple-500/15 hover:!bg-purple-100 dark:hover:!bg-purple-500/25 dark:!border-purple-400/65"
                        >
                          <LuPlus className="text-sm" />
                          <span>Add Category Budget</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Add / Edit Budget Modal */}
      <AddEditBudgetModal
        isOpen={openModal}
        onClose={() => {
          setOpenModal(false);
          setEditingBudget(null);
        }}
        onSuccess={handleModalSuccess}
        onRefresh={() =>
          fetchSummaryForPeriod(selectedMonth, selectedYear, {
            showSkeleton: false,
          })
        }
        budget={editingBudget}
        selectedMonth={selectedMonth}
        selectedYear={selectedYear}
        suggestedCategories={suggestedCategories}
      />

      {/* Explicit Delete Confirmation Dialog */}
      {confirmDeleteBudget && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => {
            if (!deletingId) setConfirmDeleteBudget(null);
          }}
        >
          <div
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-budget-modal-title"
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
                    id="delete-budget-modal-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Delete Budget?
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
                onClick={() => setConfirmDeleteBudget(null)}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              Are you sure you want to delete the{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {confirmDeleteBudget.scope === "overall"
                  ? "Overall Monthly"
                  : confirmDeleteBudget.category}
              </span>{" "}
              budget ({formatAmount(confirmDeleteBudget.limitAmount, currency)}) for{" "}
              {MONTH_NAMES[(confirmDeleteBudget.month || selectedMonth) - 1]}{" "}
              {confirmDeleteBudget.year || selectedYear}?
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteBudget(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={handleConfirmDelete}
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

export default Budgets;
