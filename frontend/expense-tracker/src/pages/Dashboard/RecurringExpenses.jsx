import { useState, useEffect, useContext, useRef, useCallback } from "react";
import axios from "axios";
import moment from "moment";
import toast from "react-hot-toast";
import ThemedToaster from "../../components/layouts/ThemedToaster";
import {
  LuRepeat,
  LuPlus,
  LuPencil,
  LuTrash2,
  LuPause,
  LuPlay,
  LuHistory,
  LuTriangleAlert,
  LuCircleCheck,
  LuClock,
  LuRefreshCw,
  LuInfo,
  LuX,
  LuCalendar,
} from "react-icons/lu";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import RecurringExpenseModal from "../../components/Recurring/RecurringExpenseModal";
import RecurringRuleHistoryModal from "../../components/Recurring/RecurringRuleHistoryModal";
import { useUserAuth } from "../../hooks/useUserAuth";
import { UserContext } from "../../context/UserContext";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { formatAmount } from "../../utils/helper";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import EmptyState from "../../components/common/EmptyState";
import ScrollReveal from "../../components/common/ScrollReveal";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";

const STATUS_META = {
  active: {
    label: "Active",
    badgeClass:
      "bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  },
  paused: {
    label: "Paused",
    badgeClass:
      "bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  },
  completed: {
    label: "Completed",
    badgeClass:
      "bg-gray-100 text-gray-600 border border-gray-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  },
};

const FREQUENCY_LABEL = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
};

const FILTER_TABS = [
  { key: "all", label: "All" },
  { key: "active", label: "Active" },
  { key: "paused", label: "Paused" },
  { key: "completed", label: "Completed" },
];

const formatUtcDate = (rawDate) => {
  if (!rawDate) return "—";
  const m = moment.utc(rawDate);
  return m.isValid() ? m.format("Do MMM YYYY") : "—";
};

const isImageIconUrl = (icon) =>
  typeof icon === "string" &&
  (icon.startsWith("http") || icon.startsWith("/") || icon.startsWith("data:"));

const RecurringExpenses = () => {
  useUserAuth();

  const { user } = useContext(UserContext);
  const userKey = String(user?._id || user?.id || user?.email || "");
  const currency = user?.currency || "USD";

  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(() => Boolean(userKey));
  const showSkeleton = useDelayedLoading(loading);
  const [error, setError] = useState("");
  const [errorStatus, setErrorStatus] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");

  const [openFormModal, setOpenFormModal] = useState(false);
  const [editingRule, setEditingRule] = useState(null);
  const [historyRule, setHistoryRule] = useState(null);
  const [confirmDeleteRule, setConfirmDeleteRule] = useState(null);

  const [togglingId, setTogglingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  useScrollLock(Boolean(confirmDeleteRule));
  const deleteDialogRef = useRef(null);

  // Immediately wipe account-specific state on user identity switch
  const [prevUserKey, setPrevUserKey] = useState(userKey);
  if (prevUserKey !== userKey) {
    setPrevUserKey(userKey);
    setRules([]);
    setError("");
    setErrorStatus(null);
    setLoading(Boolean(userKey));
    setStatusFilter("all");
    setOpenFormModal(false);
    setEditingRule(null);
    setHistoryRule(null);
    setConfirmDeleteRule(null);
    setTogglingId(null);
    setDeletingId(null);
  }

  const isMountedRef = useRef(true);
  const activeUserKeyRef = useRef(userKey);
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);
  const togglingRef = useRef(false);
  const deletingRef = useRef(false);

  useEffect(() => {
    activeUserKeyRef.current = userKey;
  }, [userKey]);

  const fetchRules = useCallback(
    async ({ showSkeleton = true } = {}) => {
      if (!userKey) return;

      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;

      requestSeqRef.current += 1;
      const requestId = requestSeqRef.current;
      const targetUserKey = userKey;

      if (showSkeleton) {
        setLoading(true);
      }
      setError("");
      setErrorStatus(null);

      try {
        const response = await axiosInstance.get(
          API_PATHS.RECURRING.GET_ALL_RECURRING,
          { signal: controller.signal }
        );

        if (
          !isMountedRef.current ||
          requestId !== requestSeqRef.current ||
          activeUserKeyRef.current !== targetUserKey
        ) {
          return;
        }

        setRules(Array.isArray(response.data) ? response.data : []);
        setError("");
        setErrorStatus(null);
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          err.code === "ERR_CANCELED" ||
          controller.signal.aborted
        ) {
          return;
        }

        if (
          !isMountedRef.current ||
          requestId !== requestSeqRef.current ||
          activeUserKeyRef.current !== targetUserKey
        ) {
          return;
        }

        const status = err.response?.status || null;
        const serverMsg =
          typeof err.response?.data?.message === "string"
            ? err.response.data.message
            : "";

        setErrorStatus(status);
        if (status === 503) {
          setError(
            serverMsg ||
              "Recurring expenses service is temporarily unavailable while database readiness checks fail. Manual expenses remain unaffected."
          );
        } else {
          setError(
            serverMsg ||
              "Unable to load recurring expenses. Please try again."
          );
        }
      } finally {
        if (
          isMountedRef.current &&
          requestId === requestSeqRef.current &&
          activeUserKeyRef.current === targetUserKey
        ) {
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
    const targetUserKey = userKey;

    const loadInitialRules = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.RECURRING.GET_ALL_RECURRING,
          { signal: controller.signal }
        );

        if (
          !isMountedRef.current ||
          requestId !== requestSeqRef.current ||
          activeUserKeyRef.current !== targetUserKey
        ) {
          return;
        }

        setRules(Array.isArray(response.data) ? response.data : []);
        setError("");
        setErrorStatus(null);
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          err.code === "ERR_CANCELED" ||
          controller.signal.aborted
        ) {
          return;
        }

        if (
          !isMountedRef.current ||
          requestId !== requestSeqRef.current ||
          activeUserKeyRef.current !== targetUserKey
        ) {
          return;
        }

        const status = err.response?.status || null;
        const serverMsg =
          typeof err.response?.data?.message === "string"
            ? err.response.data.message
            : "";

        setErrorStatus(status);
        if (status === 503) {
          setError(
            serverMsg ||
              "Recurring expenses service is temporarily unavailable while database readiness checks fail. Manual expenses remain unaffected."
          );
        } else {
          setError(
            serverMsg ||
              "Unable to load recurring expenses. Please try again."
          );
        }
      } finally {
        if (
          isMountedRef.current &&
          requestId === requestSeqRef.current &&
          activeUserKeyRef.current === targetUserKey
        ) {
          setLoading(false);
        }
      }
    };

    loadInitialRules();

    return () => {
      isMountedRef.current = false;
      controller.abort();
    };
  }, [userKey]);

  useDialogFocusTrap({
    isOpen: Boolean(confirmDeleteRule),
    containerRef: deleteDialogRef,
    onEscape: () => {
      if (!deletingRef.current) {
        setConfirmDeleteRule(null);
      }
    },
  });

  const handleOpenCreateModal = () => {
    setEditingRule(null);
    setOpenFormModal(true);
  };

  const handleOpenEditModal = (rule) => {
    setEditingRule(rule);
    setOpenFormModal(true);
  };

  const handleModalSuccess = () => {
    toast.success(
      editingRule
        ? "Recurring expense updated successfully"
        : "Recurring expense created successfully"
    );
    setOpenFormModal(false);
    setEditingRule(null);
    fetchRules({ showSkeleton: false });
  };

  const handleToggleRuleStatus = async (rule) => {
    if (!rule?._id || rule.status === "completed" || togglingRef.current) {
      return;
    }

    const nextStatus = rule.status === "paused" ? "active" : "paused";
    const targetUserKey = userKey;
    togglingRef.current = true;
    setTogglingId(rule._id);

    try {
      const response = await axiosInstance.patch(
        API_PATHS.RECURRING.UPDATE_RECURRING_STATUS(rule._id),
        { status: nextStatus }
      );

      if (!isMountedRef.current || activeUserKeyRef.current !== targetUserKey) {
        return;
      }

      const updatedStatus = response.data?.status;
      if (nextStatus === "paused") {
        toast.success("Recurring rule paused", { id: "recurring-action" });
      } else if (updatedStatus === "completed") {
        toast.success(
          "Recurring rule completed because its end date has passed",
          { id: "recurring-action" }
        );
      } else {
        toast.success("Recurring rule resumed cleanly from today (UTC)", {
          id: "recurring-action",
        });
      }

      await fetchRules({ showSkeleton: false });
    } catch (err) {
      if (!isMountedRef.current || activeUserKeyRef.current !== targetUserKey) {
        return;
      }

      const status = err.response?.status;
      const serverMsg =
        typeof err.response?.data?.message === "string"
          ? err.response.data.message
          : "";

      if (status === 409) {
        toast.error(
          serverMsg ||
            "Recurring rule was modified concurrently. Refreshing latest data.",
          { id: "recurring-action" }
        );
        await fetchRules({ showSkeleton: false });
      } else if (status === 404) {
        toast.error(
          serverMsg || "Recurring rule was not found. Refreshing list.",
          { id: "recurring-action" }
        );
        await fetchRules({ showSkeleton: false });
      } else if (status === 503) {
        toast.error(
          serverMsg ||
            "Recurring expenses service is temporarily unavailable. Please try again shortly.",
          { id: "recurring-action" }
        );
      } else {
        toast.error(
          serverMsg || "Failed to update recurring rule status. Please try again.",
          { id: "recurring-action" }
        );
      }
    } finally {
      togglingRef.current = false;
      if (isMountedRef.current && activeUserKeyRef.current === targetUserKey) {
        setTogglingId(null);
      }
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteRule?._id || deletingRef.current) return;

    const targetId = confirmDeleteRule._id;
    const targetUserKey = userKey;
    deletingRef.current = true;
    setDeletingId(targetId);

    try {
      const response = await axiosInstance.delete(
        API_PATHS.RECURRING.DELETE_RECURRING(targetId)
      );

      if (!isMountedRef.current || activeUserKeyRef.current !== targetUserKey) {
        return;
      }

      toast.success(
        response.data?.message ||
          "Recurring rule deleted. Existing historical expenses were preserved.",
        { id: "recurring-action" }
      );
      setConfirmDeleteRule(null);
      await fetchRules({ showSkeleton: false });
    } catch (err) {
      if (!isMountedRef.current || activeUserKeyRef.current !== targetUserKey) {
        return;
      }

      const status = err.response?.status;
      const serverMsg =
        typeof err.response?.data?.message === "string"
          ? err.response.data.message
          : "";

      if (status === 404) {
        toast.error(
          serverMsg || "Recurring rule not found or already deleted.",
          { id: "recurring-action" }
        );
        setConfirmDeleteRule(null);
        await fetchRules({ showSkeleton: false });
      } else if (status === 503) {
        toast.error(
          serverMsg ||
            "Recurring expenses service is temporarily unavailable. Please try again shortly.",
          { id: "recurring-action" }
        );
      } else {
        toast.error(
          serverMsg || "Failed to delete recurring rule. Please try again.",
          { id: "recurring-action" }
        );
      }
    } finally {
      deletingRef.current = false;
      if (isMountedRef.current && activeUserKeyRef.current === targetUserKey) {
        setDeletingId(null);
      }
    }
  };

  const activeCount = rules.filter((r) => r.status === "active").length;
  const pausedCount = rules.filter((r) => r.status === "paused").length;
  const completedCount = rules.filter((r) => r.status === "completed").length;

  const filteredRules =
    statusFilter === "all"
      ? rules
      : rules.filter((r) => r.status === statusFilter);

  const countByFilter = {
    all: rules.length,
    active: activeCount,
    paused: pausedCount,
    completed: completedCount,
  };

  return (
    <DashboardLayout activeMenu="Recurring Expenses">
      <div className="my-5 mx-auto max-w-7xl space-y-6">
        {/* Page Header */}
        <div className="card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="icon-badge icon-badge--purple w-12 h-12 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
              <LuRepeat />
            </div>
            <div>
              <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                Recurring Expenses
              </h1>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Automate repeating expenses on a UTC schedule without manual re-entry.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="inline-flex items-center justify-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2.5 rounded-xl cursor-pointer transition-colors motion-reduce:transition-none shadow-sm shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <LuPlus className="text-base" />
            <span>Add Recurring Expense</span>
          </button>
        </div>

        {/* Loading Skeleton */}
        {showSkeleton && (
          <div
            aria-label="Loading recurring expenses"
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
                    <div className="h-5 w-16 bg-gray-200 dark:bg-slate-700 rounded" />
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {[1, 2].map((idx) => (
                <div
                  key={idx}
                  className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-xl bg-purple-100/70 dark:bg-purple-500/20 shrink-0" />
                      <div className="space-y-2">
                        <div className="h-4 w-32 bg-gray-200 dark:bg-slate-700 rounded" />
                        <div className="h-3 w-24 bg-gray-100 dark:bg-slate-800 rounded" />
                      </div>
                    </div>
                    <div className="h-5 w-16 bg-gray-200 dark:bg-slate-700 rounded" />
                  </div>
                  <div className="grid grid-cols-4 gap-3 pt-2 border-t border-gray-100 dark:border-slate-800">
                    {[0, 1, 2, 3].map((col) => (
                      <div key={col} className="space-y-1.5">
                        <div className="h-2.5 w-12 bg-gray-100 dark:bg-slate-800 rounded" />
                        <div className="h-3.5 w-16 bg-gray-200 dark:bg-slate-700 rounded" />
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-end gap-2 pt-2 border-t border-gray-100 dark:border-slate-800">
                    <div className="h-7 w-16 bg-gray-100 dark:bg-slate-800 rounded-lg" />
                    <div className="h-7 w-14 bg-gray-100 dark:bg-slate-800 rounded-lg" />
                  </div>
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
                  {errorStatus === 503
                    ? "Recurring Expenses Temporarily Unavailable"
                    : "Failed to Load Recurring Expenses"}
                </h2>
                <p className="text-xs text-gray-600 dark:text-slate-300 mt-1">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => fetchRules({ showSkeleton: true })}
              className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <LuRefreshCw className="text-sm" />
              <span>Retry</span>
            </button>
          </div>
        )}

        {/* Main Content */}
        {!loading && !error && (
          <>
            {/* Summary Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              <ScrollReveal delay={0} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--purple w-12 h-12 text-white text-xl shrink-0">
                  <LuRepeat className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Total Rules
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5">
                    {rules.length}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    UTC schedule rules
                  </p>
                </div>
              </div>
              </ScrollReveal>

              <ScrollReveal delay={80} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--emerald w-12 h-12 text-white text-xl shrink-0">
                  <LuCircleCheck className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Active
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5">
                    {activeCount}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    Syncing on demand
                  </p>
                </div>
              </div>
              </ScrollReveal>

              <ScrollReveal delay={160} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--amber w-12 h-12 text-white text-xl shrink-0">
                  <LuPause className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Paused
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5">
                    {pausedCount}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    Missed dates skipped on resume
                  </p>
                </div>
              </div>
              </ScrollReveal>

              <ScrollReveal delay={240} className="min-w-0">
              <div className="card card-hover flex items-center gap-4 h-full">
                <div className="summary-orb-icon summary-orb-icon--slate w-12 h-12 text-white text-xl shrink-0">
                  <LuClock className="relative z-10" />
                </div>
                <div className="min-w-0 flex-1">
                  <h2 className="text-xs font-medium text-gray-500 dark:text-slate-400 truncate">
                    Completed
                  </h2>
                  <p className="text-lg font-bold text-gray-900 dark:text-white mt-0.5">
                    {completedCount}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 truncate">
                    Reached end date
                  </p>
                </div>
              </div>
              </ScrollReveal>
            </div>

            {/* On-demand Scheduling Note */}
            <div className="p-3.5 rounded-2xl bg-purple-50/70 dark:bg-purple-500/10 border border-purple-100 dark:border-purple-500/25 flex items-start gap-2.5 text-xs text-purple-900 dark:text-purple-200">
              <LuInfo className="text-primary dark:text-purple-300 text-base shrink-0 mt-0.5" />
              <span>
                Due recurring expenses sync on demand (up to 60 occurrences per rule per sync) whenever you visit Recurring Expenses, Expenses, Dashboard, Budgets, or AI Insights.
              </span>
            </div>

            {/* Empty State or Filter + Rule List */}
            {rules.length === 0 ? (
              <div className="card py-12 text-center">
                <div className="icon-badge icon-badge--purple w-14 h-14 mx-auto rounded-2xl text-primary dark:text-purple-300 text-2xl">
                  <LuRepeat />
                </div>
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white mt-4">
                  No recurring expenses configured yet
                </h2>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-1.5 max-w-md mx-auto leading-relaxed">
                  Set up repeating expenses like rent, subscriptions, or utilities so due transactions are recorded automatically when you view your finances.
                </p>
                <div className="mt-5 flex justify-center">
                  <button
                    type="button"
                    onClick={handleOpenCreateModal}
                    className="inline-flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-xl cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuPlus className="text-base" />
                    <span>Add Recurring Expense</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Status Filter Bar */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div
                    role="tablist"
                    aria-label="Filter recurring expenses by status"
                    className="flex flex-wrap items-center gap-2"
                  >
                    {FILTER_TABS.map((tab) => {
                      const isSelected = statusFilter === tab.key;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          onClick={() => setStatusFilter(tab.key)}
                          className={`px-3.5 py-1.5 rounded-full text-xs font-medium border transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                            isSelected
                              ? "bg-[#7143e8] text-white border-[#7143e8] shadow-sm"
                              : "bg-white dark:bg-[#141224] text-gray-600 dark:text-slate-300 border-gray-200/80 dark:border-slate-700/80 hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-purple-700 dark:hover:text-purple-300"
                          }`}
                        >
                          {tab.label} ({countByFilter[tab.key]})
                        </button>
                      );
                    })}
                  </div>
                </div>

                {filteredRules.length === 0 ? (
                  <div className="card py-4">
                    <EmptyState
                      compact
                      icon={<LuRepeat />}
                      title={`No ${statusFilter} recurring rules found`}
                      description="Switch filters or view all recurring expense schedules."
                      actionLabel="Show All Rules"
                      onAction={() => setStatusFilter("all")}
                    />
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    {filteredRules.map((rule, idx) => {
                      const statusMeta =
                        STATUS_META[rule.status] || STATUS_META.active;
                      const frequencyLabel =
                        FREQUENCY_LABEL[rule.frequency] || rule.frequency;
                      const isCompleted = rule.status === "completed";
                      const isPaused = rule.status === "paused";
                      const isToggling = togglingId === rule._id;
                      const isDeleting = deletingId === rule._id;
                      const isBusy = isToggling || isDeleting;

                      return (
                        <ScrollReveal
                          key={rule._id}
                          delay={(idx % 2) * 80}
                          className="min-w-0"
                        >
                        <div className="card card-hover flex flex-col gap-4 h-full">
                          {/* Top Row: Icon, Title/Category/Status, Amount */}
                          <div className="flex items-start justify-between gap-3">
                            <div className="flex items-start gap-3 min-w-0">
                              <div className="icon-badge icon-badge--purple w-11 h-11 rounded-xl text-primary dark:text-purple-300 text-lg shrink-0">
                                {rule.icon ? (
                                  isImageIconUrl(rule.icon) ? (
                                    <img
                                      src={rule.icon}
                                      alt={rule.title}
                                      className="w-6 h-6 object-contain"
                                    />
                                  ) : (
                                    <span className="text-xl leading-none">
                                      {rule.icon}
                                    </span>
                                  )
                                ) : (
                                  <LuRepeat />
                                )}
                              </div>

                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <h2 className="text-base font-semibold text-gray-900 dark:text-white truncate">
                                    {rule.title}
                                  </h2>
                                  <span
                                    className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusMeta.badgeClass}`}
                                  >
                                    {statusMeta.label}
                                  </span>
                                </div>
                                <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 truncate">
                                  {rule.category} • {frequencyLabel}
                                </p>
                              </div>
                            </div>

                            <div className="text-right shrink-0">
                              <p className="text-base font-bold text-gray-900 dark:text-white">
                                {formatAmount(rule.amount, currency)}
                              </p>
                              <p className="text-[11px] text-gray-500 dark:text-slate-400">
                                per {rule.frequency === "daily" ? "day" : rule.frequency === "weekly" ? "week" : rule.frequency === "monthly" ? "month" : "year"}
                              </p>
                            </div>
                          </div>

                          {/* Optional Description */}
                          {rule.description && (
                            <p className="text-xs text-gray-600 dark:text-slate-300 line-clamp-2">
                              {rule.description}
                            </p>
                          )}

                          {/* UTC Schedule Grid */}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-gray-100 dark:border-slate-800 text-xs">
                            <div>
                              <span className="text-gray-500 dark:text-slate-400 block">
                                Next Due (UTC)
                              </span>
                              <span className="font-semibold text-gray-800 dark:text-slate-100">
                                {isCompleted
                                  ? "Completed"
                                  : formatUtcDate(rule.nextDueDate)}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500 dark:text-slate-400 block">
                                Start Date
                              </span>
                              <span className="font-medium text-gray-700 dark:text-slate-200">
                                {formatUtcDate(rule.startDate)}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500 dark:text-slate-400 block">
                                End Date
                              </span>
                              <span className="font-medium text-gray-700 dark:text-slate-200">
                                {rule.endDate
                                  ? formatUtcDate(rule.endDate)
                                  : "No end date"}
                              </span>
                            </div>
                            <div>
                              <span className="text-gray-500 dark:text-slate-400 block">
                                Generated
                              </span>
                              <span className="font-semibold text-gray-800 dark:text-slate-100">
                                {rule.generatedCount || 0}
                              </span>
                            </div>
                          </div>

                          {/* Action Toolbar */}
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-gray-100 dark:border-slate-800">
                            <span className="inline-flex items-center gap-1 text-[11px] text-gray-500 dark:text-slate-400">
                              <LuCalendar className="text-xs" />
                              <span>
                                {rule.lastGeneratedDate
                                  ? `Last: ${formatUtcDate(rule.lastGeneratedDate)}`
                                  : "No occurrences yet"}
                              </span>
                            </span>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setHistoryRule(rule)}
                                aria-label={`View history for ${rule.title}`}
                                className="icon-glow-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-50 dark:bg-[#1b1830] hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-primary dark:hover:text-purple-300 border border-gray-200/70 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                              >
                                <LuHistory className="text-xs" />
                                <span>History</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleOpenEditModal(rule)}
                                aria-label={`Edit ${rule.title}`}
                                className="icon-glow-btn inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-50 dark:bg-[#1b1830] hover:bg-purple-50 dark:hover:bg-purple-500/15 hover:text-primary dark:hover:text-purple-300 border border-gray-200/70 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                              >
                                <LuPencil className="text-xs" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                disabled={isCompleted || isBusy}
                                title={
                                  isCompleted
                                    ? "Completed rules cannot be paused or resumed"
                                    : isPaused
                                    ? "Resume recurring rule"
                                    : "Pause recurring rule"
                                }
                                aria-label={
                                  isPaused
                                    ? `Resume ${rule.title}`
                                    : `Pause ${rule.title}`
                                }
                                onClick={() => handleToggleRuleStatus(rule)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors motion-reduce:transition-none ${
                                  isCompleted
                                    ? "bg-gray-50 dark:bg-slate-800/60 text-gray-400 dark:text-slate-500 border-gray-200 dark:border-slate-700/70 cursor-not-allowed"
                                    : isPaused
                                    ? "bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/30 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/25 cursor-pointer"
                                    : "bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-200/80 dark:border-amber-500/30 hover:bg-amber-100/70 dark:hover:bg-amber-500/25 cursor-pointer"
                                } disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary`}
                              >
                                {isPaused ? (
                                  <LuPlay className="text-xs" />
                                ) : (
                                  <LuPause className="text-xs" />
                                )}
                                <span>
                                  {isToggling
                                    ? "Updating..."
                                    : isPaused
                                    ? "Resume"
                                    : "Pause"}
                                </span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteRule(rule)}
                                aria-label={`Delete ${rule.title}`}
                                className="icon-glow-btn icon-glow-btn--danger inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 bg-gray-50 dark:bg-[#1b1830] hover:bg-rose-50 dark:hover:bg-rose-500/15 border border-gray-200/70 dark:border-slate-700/80 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                              >
                                <LuTrash2 className="text-xs" />
                                <span>Delete</span>
                              </button>
                            </div>
                          </div>
                        </div>
                        </ScrollReveal>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Create / Edit Modal */}
      <RecurringExpenseModal
        isOpen={openFormModal}
        onClose={() => {
          setOpenFormModal(false);
          setEditingRule(null);
        }}
        onSubmitSuccess={handleModalSuccess}
        onRefresh={() => fetchRules({ showSkeleton: false })}
        rule={editingRule}
      />

      {/* History Modal */}
      <RecurringRuleHistoryModal
        isOpen={Boolean(historyRule)}
        onClose={() => setHistoryRule(null)}
        rule={historyRule}
        onRefresh={() => fetchRules({ showSkeleton: false })}
      />

      {/* Explicit Delete Confirmation Dialog */}
      {confirmDeleteRule && (
        <div
          data-lenis-prevent
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4 overflow-y-auto"
          onClick={() => {
            if (!deletingId) setConfirmDeleteRule(null);
          }}
        >
          <div
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-recurring-title"
            tabIndex={-1}
            className="bg-white dark:bg-[#141224] w-full max-w-[440px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 my-auto motion-reduce:transition-none focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                  <LuTriangleAlert />
                </div>
                <div>
                  <h2
                    id="delete-recurring-title"
                    className="text-base font-semibold text-gray-900 dark:text-white"
                  >
                    Delete Recurring Rule?
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                    This stops future scheduled occurrences.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close delete confirmation"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteRule(null)}
                className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuX className="text-lg" />
              </button>
            </div>

            <p className="text-xs text-gray-700 dark:text-slate-300 mt-4 leading-relaxed">
              Are you sure you want to delete{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {confirmDeleteRule.title}
              </span>{" "}
              ({formatAmount(confirmDeleteRule.amount, currency)} •{" "}
              {FREQUENCY_LABEL[confirmDeleteRule.frequency] ||
                confirmDeleteRule.frequency}
              )?{" "}
              <span className="font-medium text-gray-900 dark:text-white">
                Already-generated historical Expense records will be preserved.
              </span>
            </p>

            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setConfirmDeleteRule(null)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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

export default RecurringExpenses;
