import { useState, useEffect, useContext, useRef } from "react";
import axios from "axios";
import moment from "moment";
import {
  LuX,
  LuRepeat,
  LuCalendar,
  LuTriangleAlert,
  LuRefreshCw,
} from "react-icons/lu";
import { UserContext } from "../../context/UserContext";
import { useScrollLock } from "../../context/SmoothScrollContext";
import { useDialogFocusTrap } from "../../hooks/useDialogFocusTrap";
import { formatAmount } from "../../utils/helper";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";

const STATUS_BADGE_MAP = {
  active: {
    label: "Active",
    className:
      "bg-emerald-50 text-emerald-700 border border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30",
  },
  paused: {
    label: "Paused",
    className:
      "bg-amber-50 text-amber-700 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30",
  },
  completed: {
    label: "Completed",
    className:
      "bg-gray-100 text-gray-600 border border-gray-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  },
};

const FREQUENCY_LABEL_MAP = {
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
};

const formatUtcDate = (rawDate) => {
  if (!rawDate) return "—";
  const m = moment.utc(rawDate);
  return m.isValid() ? m.format("Do MMM YYYY") : "—";
};

const RecurringRuleHistoryModal = ({
  isOpen,
  onClose,
  rule = null,
  onRefresh,
}) => {
  const { user } = useContext(UserContext);
  const currency = user?.currency || "USD";
  const ruleId = rule?._id || null;
  useScrollLock(Boolean(isOpen && ruleId));

  const [historyData, setHistoryData] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(isOpen && ruleId));
  const [error, setError] = useState("");
  const [isNotFoundError, setIsNotFoundError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const sessionKey = isOpen && ruleId ? `${ruleId}` : "closed";
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey);

  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey);
    setHistoryData(null);
    setError("");
    setIsNotFoundError(false);
    setLoading(Boolean(isOpen && ruleId));
  }

  const dialogRef = useRef(null);
  const isMountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  useDialogFocusTrap({
    isOpen: Boolean(isOpen && ruleId),
    containerRef: dialogRef,
    onEscape: () => onClose?.(),
  });

  useEffect(() => {
    if (!isOpen || !ruleId) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      return undefined;
    }

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    requestSeqRef.current += 1;
    const requestId = requestSeqRef.current;

    const loadHistory = async () => {
      try {
        const response = await axiosInstance.get(
          API_PATHS.RECURRING.GET_RECURRING_HISTORY(ruleId),
          { signal: controller.signal }
        );

        if (!isMountedRef.current || requestId !== requestSeqRef.current) {
          return;
        }

        const payload = response.data || {};
        setHistoryData({
          rule: payload.rule || null,
          expenses: Array.isArray(payload.expenses) ? payload.expenses : [],
        });
        setError("");
        setIsNotFoundError(false);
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

        const status = err.response?.status;
        const serverMsg =
          typeof err.response?.data?.message === "string"
            ? err.response.data.message
            : "";

        if (status === 404) {
          setIsNotFoundError(true);
          setError(
            serverMsg ||
              "This recurring expense rule was deleted or could not be found."
          );
        } else if (status === 503) {
          setIsNotFoundError(false);
          setError(
            serverMsg ||
              "Recurring expenses service is temporarily unavailable. Please retry shortly."
          );
        } else {
          setIsNotFoundError(false);
          setError(
            serverMsg || "Unable to load occurrence history. Please try again."
          );
        }
      } finally {
        if (isMountedRef.current && requestId === requestSeqRef.current) {
          setLoading(false);
        }
      }
    };

    loadHistory();

    return () => {
      controller.abort();
    };
  }, [isOpen, ruleId, retryCount]);

  if (!isOpen || !ruleId) return null;

  const activeRule = historyData?.rule || rule;
  const expenses = historyData?.expenses || [];
  const statusMeta =
    STATUS_BADGE_MAP[activeRule?.status] || STATUS_BADGE_MAP.active;
  const frequencyLabel =
    FREQUENCY_LABEL_MAP[activeRule?.frequency] || activeRule?.frequency || "—";
  const generatedCount = Number(activeRule?.generatedCount) || 0;

  const handleRetry = () => {
    setLoading(true);
    setError("");
    setIsNotFoundError(false);
    setRetryCount((prev) => prev + 1);
  };

  const handleRefreshAndClose = async () => {
    try {
      await onRefresh?.();
    } finally {
      if (isMountedRef.current) {
        onClose?.();
      }
    }
  };

  return (
    <div
      data-lenis-prevent
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="recurring-history-modal-title"
        tabIndex={-1}
        className="bg-white dark:bg-[#141224] w-full max-w-[580px] rounded-2xl p-6 shadow-xl border border-gray-200/60 dark:border-slate-800/90 relative max-h-[90vh] flex flex-col motion-reduce:transition-none focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-lg shrink-0">
              <LuRepeat />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2
                  id="recurring-history-modal-title"
                  className="text-lg font-semibold text-gray-900 dark:text-white truncate"
                >
                  {activeRule?.title || activeRule?.category || "Occurrence History"}
                </h2>
                <span
                  className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusMeta.className}`}
                >
                  {statusMeta.label}
                </span>
              </div>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 truncate">
                {activeRule?.category} • {frequencyLabel} •{" "}
                {formatAmount(activeRule?.amount || 0, currency)}
              </p>
            </div>
          </div>

          <button
            type="button"
            aria-label="Close history modal"
            className="icon-glow-btn text-gray-400 dark:text-slate-400 hover:text-gray-600 dark:hover:text-slate-200 cursor-pointer p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors motion-reduce:transition-none shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            onClick={onClose}
          >
            <LuX className="text-xl" />
          </button>
        </div>

        {/* Rule Metadata Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 py-3 border-b border-gray-100 dark:border-slate-800 text-xs shrink-0">
          <div>
            <span className="text-gray-500 dark:text-slate-400 block">Occurrences Generated</span>
            <span className="font-semibold text-gray-900 dark:text-slate-100">
              {generatedCount}
            </span>
          </div>
          <div>
            <span className="text-gray-500 dark:text-slate-400 block">Next Due (UTC)</span>
            <span className="font-semibold text-gray-900 dark:text-slate-100">
              {activeRule?.status === "completed"
                ? "Completed"
                : formatUtcDate(activeRule?.nextDueDate)}
            </span>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <span className="text-gray-500 dark:text-slate-400 block">Last Generated (UTC)</span>
            <span className="font-semibold text-gray-900 dark:text-slate-100">
              {formatUtcDate(activeRule?.lastGeneratedDate)}
            </span>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="mt-4 overflow-y-auto flex-1 pr-1 space-y-3">
          {loading ? (
            <div className="space-y-3 animate-pulse motion-reduce:animate-none">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl border border-gray-100 dark:border-slate-800 bg-gray-50/70 dark:bg-[#1b1830] flex items-center justify-between gap-3"
                >
                  <div className="space-y-2 flex-1">
                    <div className="h-3.5 w-36 bg-gray-200 dark:bg-slate-700 rounded" />
                    <div className="h-3 w-24 bg-gray-200 dark:bg-slate-700 rounded" />
                  </div>
                  <div className="h-6 w-20 bg-gray-200 dark:bg-slate-700 rounded-md" />
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-500/15 border border-red-200/80 dark:border-red-500/30 space-y-3 text-xs text-red-700 dark:text-red-300">
              <div className="flex items-start gap-2.5">
                <LuTriangleAlert className="text-red-500 dark:text-red-400 text-base shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
              <div className="flex justify-end gap-2">
                {isNotFoundError && onRefresh ? (
                  <button
                    type="button"
                    onClick={handleRefreshAndClose}
                    className="inline-flex items-center gap-1.5 font-semibold text-red-800 dark:text-red-200 bg-white dark:bg-[#1e1b33] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-500/40 hover:bg-red-100/60 dark:hover:bg-red-500/20 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuRefreshCw className="text-xs" />
                    <span>Refresh List</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="inline-flex items-center gap-1.5 font-semibold text-white bg-[#7143e8] px-3 py-1.5 rounded-lg hover:bg-[#5f34d6] transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <LuRefreshCw className="text-xs" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>
          ) : expenses.length === 0 ? (
            <div className="py-10 text-center">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-purple-50 dark:bg-purple-500/15 text-primary dark:text-purple-300 flex items-center justify-center text-xl">
                <LuCalendar />
              </div>
              <p className="text-sm font-medium text-gray-800 dark:text-slate-100 mt-3">
                No generated expenses recorded
              </p>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-sm mx-auto">
                {generatedCount > 0
                  ? "Previously generated expenses from this rule were deleted. Deleted historical occurrences are not regenerated."
                  : "Occurrences will appear here automatically once the scheduled due date arrives."}
              </p>
            </div>
          ) : (
            <>
              {generatedCount > expenses.length && (
                <p className="text-[11px] text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-[#1b1830] border border-gray-200/60 dark:border-slate-700/80 rounded-lg px-3 py-2">
                  Showing {expenses.length} active expense{" "}
                  {expenses.length === 1 ? "record" : "records"} out of{" "}
                  {generatedCount} generated total (deleted transactions are omitted).
                </p>
              )}

              <div className="space-y-2">
                {expenses.map((expense) => {
                  const primaryTitle = expense.title || expense.category;
                  const showSubtitle =
                    expense.category &&
                    primaryTitle.trim().toLowerCase() !==
                      expense.category.trim().toLowerCase();
                  const dateText = formatUtcDate(
                    expense.occurrenceDate || expense.date
                  );

                  return (
                    <div
                      key={expense._id}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl border border-gray-100 dark:border-slate-800 hover:bg-gray-50/80 dark:hover:bg-slate-800/50 transition-colors motion-reduce:transition-none"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <p className="text-sm font-medium text-gray-800 dark:text-slate-100 truncate">
                            {primaryTitle}
                          </p>
                          <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none bg-purple-50 text-purple-700 border border-purple-200/70 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30">
                            Auto
                          </span>
                        </div>
                        <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5 truncate">
                          {showSubtitle ? `${expense.category} • ` : ""}
                          {dateText}
                        </p>
                      </div>

                      <span className="shrink-0 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-500/15 px-2.5 py-1 rounded-md">
                        - {formatAmount(expense.amount || 0, currency)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="pt-4 mt-4 border-t border-gray-100 dark:border-slate-800 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg text-xs font-medium text-gray-700 dark:text-slate-200 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default RecurringRuleHistoryModal;
