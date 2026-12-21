import { useState, useEffect, useContext, useRef, useCallback } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import {
  LuPiggyBank,
  LuArrowRight,
  LuTriangleAlert,
  LuCircleCheck,
  LuRefreshCw,
  LuPlus,
} from "react-icons/lu";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";
import { formatAmount } from "../../utils/helper";
import { ProgressBarReveal } from "../common/ScrollReveal";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";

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

const ALERT_PRIORITY = {
  exceeded: 0,
  warning: 1,
  normal: 2,
};

const ALERT_META = {
  normal: {
    label: "On Track",
    badgeClass:
      "bg-emerald-50 text-emerald-700 border border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
    barClass: "bg-primary",
  },
  warning: {
    label: "Approaching Limit",
    badgeClass:
      "bg-amber-50 text-amber-700 border border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
    barClass: "bg-amber-500",
  },
  exceeded: {
    label: "Over Budget",
    badgeClass:
      "bg-rose-50 text-rose-700 border border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30",
    barClass: "bg-rose-500",
  },
};

const getAlertMeta = (status) => ALERT_META[status] || ALERT_META.normal;

const getClampedWidth = (utilizationPercent) => {
  const num = Number(utilizationPercent);
  if (!Number.isFinite(num) || num <= 0) return "0%";
  return `${Math.min(num, 100)}%`;
};

const getCurrentUtcPeriodLabel = (month, year) => {
  const now = new Date();
  const validMonth =
    Number.isInteger(month) && month >= 1 && month <= 12
      ? month
      : now.getUTCMonth() + 1;
  const validYear =
    Number.isInteger(year) && year >= 2000 && year <= 2100
      ? year
      : now.getUTCFullYear();
  return `${MONTH_NAMES[validMonth - 1]} ${validYear}`;
};

const BudgetOverviewCard = () => {
  const { user } = useContext(UserContext);
  const userKey = String(user?._id || user?.id || user?.email || "");

  const [summaryData, setSummaryData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(userKey));
  const [error, setError] = useState("");
  const showSkeleton = useDelayedLoading(loading && !summaryData);

  const [prevUserKey, setPrevUserKey] = useState(userKey);
  if (prevUserKey !== userKey) {
    setPrevUserKey(userKey);
    setSummaryData(null);
    setError("");
    setLoading(Boolean(userKey));
  }

  const isMountedRef = useRef(true);
  const abortControllerRef = useRef(null);
  const requestSeqRef = useRef(0);

  const retryFetch = useCallback(async () => {
    if (!userKey) return;

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    requestSeqRef.current += 1;
    const requestId = requestSeqRef.current;

    setLoading(true);
    setError("");

    try {
      const response = await axiosInstance.get(API_PATHS.BUDGETS.GET_SUMMARY, {
        signal: controller.signal,
      });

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
          "Unable to load monthly budget overview."
      );
    } finally {
      if (isMountedRef.current && requestId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [userKey]);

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

    const loadSummary = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.BUDGETS.GET_SUMMARY,
          { signal: controller.signal }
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
            "Unable to load monthly budget overview."
        );
      } finally {
        if (isMountedRef.current && requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    };

    loadSummary();

    return () => {
      isMountedRef.current = false;
      controller.abort();
    };
  }, [userKey]);

  const currency = summaryData?.currency || user?.currency || "USD";
  const periodLabel = getCurrentUtcPeriodLabel(
    summaryData?.month,
    summaryData?.year
  );

  // --- LOADING SKELETON ---
  if (showSkeleton) {
    return (
      <div
        aria-label="Loading budget overview"
        className="card mt-6 animate-pulse motion-reduce:animate-none"
      >
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-100/70 dark:bg-purple-500/20" />
            <div className="space-y-2">
              <div className="h-4 w-44 bg-gray-200 dark:bg-slate-700 rounded" />
              <div className="h-3 w-28 bg-gray-100 dark:bg-slate-800 rounded" />
            </div>
          </div>
          <div className="h-8 w-28 bg-gray-100 dark:bg-slate-800 rounded-lg" />
        </div>
        <div className="mt-4 space-y-3">
          <div className="h-16 bg-gray-50 dark:bg-[#1b1830] rounded-xl" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="h-20 bg-gray-50 dark:bg-[#1b1830] rounded-xl" />
            <div className="h-20 bg-gray-50 dark:bg-[#1b1830] rounded-xl" />
            <div className="h-20 bg-gray-50 dark:bg-[#1b1830] rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (loading && !summaryData) {
    return <div className="mt-6 min-h-[220px]" aria-hidden="true" />;
  }

  // --- ERROR STATE ---
  if (error && !summaryData) {
    return (
      <div className="card mt-6">
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl">
              <LuPiggyBank />
            </div>
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                Monthly Budget Overview
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">{periodLabel} (UTC)</p>
            </div>
          </div>
          <Link to="/budgets" className="card-btn">
            <span>Manage Budgets</span>
            <LuArrowRight className="text-sm" />
          </Link>
        </div>

        <div className="mt-4 p-4 rounded-xl bg-rose-50/60 dark:bg-rose-500/15 border border-rose-200/70 dark:border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-rose-800 dark:text-rose-200">
            <LuTriangleAlert className="text-rose-500 dark:text-rose-400 text-base shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={retryFetch}
            className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
          >
            <LuRefreshCw className="text-xs" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  const summary = summaryData?.summary || {};
  const overallBudget = summaryData?.overallBudget || null;
  const categoryBudgets = Array.isArray(summaryData?.categoryBudgets)
    ? summaryData.categoryBudgets
    : [];
  const hasAnyBudget = Boolean(overallBudget) || categoryBudgets.length > 0;
  const warningCount = Number(summary.warningCount) || 0;
  const exceededCount = Number(summary.exceededCount) || 0;

  // Prioritize exceeded -> warning -> normal, then highest utilization %
  const topCategoryBudgets = [...categoryBudgets]
    .sort((a, b) => {
      const rankDiff =
        (ALERT_PRIORITY[a.alertStatus] ?? 3) -
        (ALERT_PRIORITY[b.alertStatus] ?? 3);
      if (rankDiff !== 0) return rankDiff;
      return (
        (Number(b.utilizationPercent) || 0) -
        (Number(a.utilizationPercent) || 0)
      );
    })
    .slice(0, 3);

  const remainingCategoriesCount = Math.max(
    categoryBudgets.length - topCategoryBudgets.length,
    0
  );

  // --- EMPTY STATE ---
  if (!hasAnyBudget) {
    return (
      <div className="card card-hover mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl">
              <LuPiggyBank />
            </div>
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                Monthly Budget Overview
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">{periodLabel} (UTC)</p>
            </div>
          </div>

          <Link to="/budgets" className="card-btn">
            <span>Manage Budgets</span>
            <LuArrowRight className="text-sm" />
          </Link>
        </div>

        <div className="mt-4 p-5 rounded-xl bg-purple-50/50 dark:bg-purple-500/10 border border-purple-100/80 dark:border-purple-500/25 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
              No budgets set for {periodLabel}
            </h3>
            <p className="text-xs text-gray-600 dark:text-slate-300 mt-1">
              Set an overall monthly ceiling or category spending limits to track real-time 80% and 100% alerts.
            </p>
          </div>
          <Link
            to="/budgets"
            className="inline-flex items-center gap-1.5 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2 rounded-lg shrink-0 self-start sm:self-center transition-colors shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <LuPlus className="text-sm" />
            <span>Set Budget</span>
          </Link>
        </div>
      </div>
    );
  }

  const overallMeta = getAlertMeta(overallBudget?.alertStatus);

  // --- POPULATED / OVERALL-ONLY STATE ---
  return (
    <div className="card card-hover mt-6 space-y-4">
      {/* Header & Alert Counts */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl shrink-0">
            <LuPiggyBank />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                Monthly Budget Overview
              </h2>
              {exceededCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200/70 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                  <LuTriangleAlert className="text-[11px]" />
                  {exceededCount} Exceeded
                </span>
              )}
              {warningCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/70 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30">
                  <LuTriangleAlert className="text-[11px]" />
                  {warningCount} Warning
                </span>
              )}
              {warningCount === 0 && exceededCount === 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/70 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30">
                  <LuCircleCheck className="text-[11px]" />
                  All On Track
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              {periodLabel} (UTC) • Total Spent:{" "}
              {formatAmount(summary.totalMonthSpent || 0, currency)}
            </p>
          </div>
        </div>

        <Link to="/budgets" className="card-btn">
          <span>Manage Budgets</span>
          <LuArrowRight className="text-sm" />
        </Link>
      </div>

      {/* Overall Monthly Progress (when configured) */}
      {overallBudget && (
        <div className="p-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-gray-900 dark:text-white">
                Overall Monthly Budget
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${overallMeta.badgeClass}`}
              >
                {overallMeta.label}
              </span>
            </div>
            <span className="text-xs font-bold text-gray-900 dark:text-white">
              {overallBudget.utilizationPercent}%
            </span>
          </div>

          <div className="w-full h-2 bg-gray-200/70 dark:bg-slate-700/80 rounded-full overflow-hidden">
            <ProgressBarReveal
              key={overallBudget._id}
              ariaLabel="Overall Monthly Budget progress"
              ariaValue={overallBudget.utilizationPercent}
              targetWidth={getClampedWidth(overallBudget.utilizationPercent)}
              className={`h-full rounded-full ${overallMeta.barClass}`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-gray-600 dark:text-slate-300">
              <span className="font-semibold text-gray-900 dark:text-white">
                {formatAmount(overallBudget.spentAmount, currency)}
              </span>{" "}
              of {formatAmount(overallBudget.limitAmount, currency)}
            </span>
            {overallBudget.alertStatus === "exceeded" ||
            overallBudget.overBudgetAmount > 0 ? (
              <span className="font-semibold text-rose-600 dark:text-rose-400">
                Over by {formatAmount(overallBudget.overBudgetAmount, currency)}
              </span>
            ) : (
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                Remaining: {formatAmount(overallBudget.remainingAmount, currency)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Top Category Budgets (up to 3) or Overall-Only note */}
      {topCategoryBudgets.length > 0 ? (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            {topCategoryBudgets.map((item, idx) => {
              const meta = getAlertMeta(item.alertStatus);
              return (
                <div
                  key={item._id}
                  className="p-3.5 rounded-xl bg-white dark:bg-[#19162d] border border-gray-200/70 dark:border-slate-700/80 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                      {item.category}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${meta.badgeClass}`}
                    >
                      {item.alertStatus === "exceeded"
                        ? `${meta.label} · ${item.utilizationPercent}%`
                        : `${item.utilizationPercent}%`}
                    </span>
                  </div>

                  <div className="w-full h-1.5 bg-gray-100 dark:bg-slate-800 rounded-full overflow-hidden">
                    <ProgressBarReveal
                      key={item._id}
                      ariaLabel={`${item.category} budget progress`}
                      ariaValue={item.utilizationPercent}
                      targetWidth={getClampedWidth(item.utilizationPercent)}
                      delay={idx * 70}
                      className={`h-full rounded-full ${meta.barClass}`}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-slate-400">
                    <span>{formatAmount(item.spentAmount, currency)}</span>
                    <span className="font-medium text-gray-700 dark:text-slate-200">
                      / {formatAmount(item.limitAmount, currency)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {remainingCategoriesCount > 0 && (
            <div className="flex justify-end">
              <Link
                to="/budgets"
                className="text-[11px] font-medium text-purple-700 dark:text-purple-400 hover:text-purple-800 dark:hover:text-purple-300 inline-flex items-center gap-1 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <span>
                  +{remainingCategoriesCount} more category{" "}
                  {remainingCategoriesCount === 1 ? "budget" : "budgets"}
                </span>
                <LuArrowRight className="text-xs" />
              </Link>
            </div>
          )}
        </div>
      ) : (
        <div className="p-3 rounded-xl bg-purple-50/40 dark:bg-purple-500/10 border border-purple-100/70 dark:border-purple-500/25 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-gray-600 dark:text-slate-300">
            No category budgets set for {periodLabel}. Add category caps to track specific areas.
          </span>
          <Link
            to="/budgets"
            className="font-semibold text-primary dark:text-purple-400 hover:text-purple-700 dark:hover:text-purple-300 inline-flex items-center gap-1"
          >
            <span>Add Category Budget</span>
            <LuArrowRight className="text-xs" />
          </Link>
        </div>
      )}
    </div>
  );
};

export default BudgetOverviewCard;
