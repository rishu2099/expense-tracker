import { useState, useEffect, useContext, useRef } from "react";
import axios from "axios";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";
import { formatAmount } from "../../utils/helper";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import moment from "moment";
import {
  LuSparkles,
  LuRefreshCw,
  LuTrendingUp,
  LuTrendingDown,
  LuTriangleAlert,
  LuLightbulb,
  LuClock,
  LuInfo,
  LuChartPie,
  LuZap,
  LuX,
} from "react-icons/lu";

const AISpendingInsightsCard = () => {
  const { user } = useContext(UserContext);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [errorType, setErrorType] = useState(null); // 'UNCONFIGURED' | 'TIMEOUT' | 'RATE_LIMIT' | 'GENERIC'
  const [refreshError, setRefreshError] = useState(null); // Inline banner message when refresh fails while data exists
  const showSkeleton = useDelayedLoading(loading && !data);

  const abortControllerRef = useRef(null);
  const isMountedRef = useRef(true);

  const fetchInsights = async (isRefresh = false) => {
    // Prevent duplicate calls if already in-flight
    if (!isRefresh && loading && data) return;
    if (isRefresh && refreshing) return;

    // Cancel any existing in-flight request before launching a new one
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (isRefresh) {
      setRefreshing(true);
      setRefreshError(null);
    } else {
      setLoading(true);
      setError(null);
      setErrorType(null);
    }

    try {
      let response;
      if (isRefresh) {
        response = await axiosInstance.post(
          API_PATHS.AI.REFRESH_INSIGHTS,
          { refresh: true },
          { signal: controller.signal, timeout: 20000 }
        );
      } else {
        response = await axiosInstance.get(API_PATHS.AI.GET_INSIGHTS, {
          signal: controller.signal,
          timeout: 20000,
        });
      }

      if (!isMountedRef.current || controller.signal.aborted) return;

      if (response?.data) {
        // If a refresh was triggered with existing valid insights, and the new response has no insights (partial failure)
        if (isRefresh && data?.insights && !response.data.insights) {
          setData({
            ...response.data,
            insights: data.insights,
            lastGeneratedAt: data.lastGeneratedAt,
            cached: true,
          });
          const msg =
            response.data.aiGeneration?.message ||
            "Couldn't refresh AI insights. Showing your previous analysis.";
          setRefreshError(msg);
        } else {
          setData(response.data);
          setError(null);
          setErrorType(null);
          setRefreshError(null);
        }
      }
    } catch (err) {
      // 1. If the request was intentionally aborted (component unmounted or new fetch started), ignore silently
      if (
        axios.isCancel(err) ||
        err.name === "CanceledError" ||
        controller.signal.aborted
      ) {
        return;
      }

      // Avoid updating state if component is unmounted
      if (!isMountedRef.current) return;

      if (import.meta.env.DEV) {
        console.warn("AI Insights Error:", err?.response?.status || err?.message);
      }

      const status = err.response?.status;
      const responseData = err.response?.data;

      // 2. If a REFRESH fails while previous data already exists:
      // Preserve old insights, do NOT replace with null, and show a small inline error banner
      if (isRefresh && data) {
        let msg = "Couldn't refresh insights. Showing your previous analysis.";
        if (status === 504 || err.code === "ECONNABORTED") {
          msg = "Refresh timed out. Showing your previous analysis.";
        } else if (status === 429) {
          msg = "AI service rate limit reached. Showing your previous analysis.";
        } else if (status === 503 || responseData?.configured === false) {
          msg = "AI service is currently unavailable. Showing your previous analysis.";
        }
        setRefreshError(msg);
        return;
      }

      // 3. Initial load failure or no previous data available
      if (status === 503 || responseData?.configured === false) {
        setErrorType("UNCONFIGURED");
        setError(
          "AI spending insights are currently unavailable because the AI service is not configured on the server."
        );
      } else if (status === 504 || err.code === "ECONNABORTED") {
        setErrorType("TIMEOUT");
        setError(
          "AI analysis request timed out. Please try refreshing again."
        );
      } else if (status === 429) {
        setErrorType("RATE_LIMIT");
        setError(
          responseData?.message ||
          "AI service rate limit reached. Please wait a moment before refreshing."
        );
      } else {
        setErrorType("GENERIC");
        setError(
          responseData?.message ||
          "Unable to generate AI spending insights. Please check your connection and try again."
        );
      }
    } finally {
      if (isMountedRef.current && !controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const loadInitialInsights = async () => {
      try {
        const response = await axiosInstance.get(API_PATHS.AI.GET_INSIGHTS, {
          signal: controller.signal,
          timeout: 20000,
        });

        if (!isMountedRef.current || controller.signal.aborted) return;

        if (response?.data) {
          setData(response.data);
          setError(null);
          setErrorType(null);
          setRefreshError(null);
        }
      } catch (err) {
        if (
          axios.isCancel(err) ||
          err.name === "CanceledError" ||
          err.code === "ERR_CANCELED"
        ) {
          return;
        }

        if (!isMountedRef.current) return;

        const status = err.response?.status;
        const responseData = err.response?.data;

        if (
          (status === 503 && responseData?.configured === false) ||
          responseData?.configured === false
        ) {
          setErrorType("UNCONFIGURED");
          setError(
            "AI spending insights are currently unavailable because the AI service is not configured on the server."
          );
        } else if (status === 504 || err.code === "ECONNABORTED") {
          setErrorType("TIMEOUT");
          setError(
            "AI analysis request timed out. Please try refreshing again."
          );
        } else if (status === 429) {
          setErrorType("RATE_LIMIT");
          setError(
            responseData?.message ||
              "AI service rate limit reached. Please wait a moment before refreshing."
          );
        } else {
          setErrorType("GENERIC");
          setError(
            responseData?.message ||
              "Unable to generate AI spending insights. Please check your connection and try again."
          );
        }
      } finally {
        if (isMountedRef.current && !controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    loadInitialInsights();

    return () => {
      isMountedRef.current = false;
      controller.abort();
    };
  }, []);

  const currency =
    data?.financialSnapshot?.currency || user?.currency || "USD";

  // --- RENDER 1: INITIAL LOADING SKELETON ---
  if (showSkeleton) {
    return (
      <div
        aria-label="Loading AI spending insights"
        className="card mt-6 animate-pulse motion-reduce:animate-none"
      >
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-100/70 dark:bg-purple-500/20"></div>
            <div>
              <div className="h-5 w-44 bg-gray-200 dark:bg-slate-700 rounded-md mb-2"></div>
              <div className="h-3 w-28 bg-gray-100 dark:bg-slate-800 rounded-md"></div>
            </div>
          </div>
          <div className="h-8 w-24 bg-gray-100 dark:bg-slate-800 rounded-lg"></div>
        </div>

        <div className="mt-5 space-y-4">
          <div className="h-20 bg-purple-50/50 dark:bg-purple-500/10 rounded-xl border border-purple-50 dark:border-purple-500/20"></div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="h-32 bg-gray-50 dark:bg-[#1b1830] rounded-xl"></div>
            <div className="h-32 bg-gray-50 dark:bg-[#1b1830] rounded-xl"></div>
          </div>
        </div>
      </div>
    );
  }

  if (loading && !data) {
    return <div className="mt-6 min-h-[240px]" aria-hidden="true" />;
  }

  // --- RENDER 2: SERVER UNCONFIGURED (MISSING API KEY) ---
  if (errorType === "UNCONFIGURED" && !data) {
    return (
      <div className="card mt-6 border-purple-100 dark:border-slate-800/80 bg-white dark:bg-[#141224]">
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl">
              <LuSparkles />
            </div>
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                AI Spending Insights
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Powered by Google Gemini
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 p-5 bg-purple-50/60 dark:bg-purple-500/10 rounded-xl border border-purple-100/80 dark:border-purple-500/25 flex flex-col sm:flex-row items-start sm:items-center gap-4">
          <div className="icon-badge icon-badge--purple w-10 h-10 rounded-full text-primary dark:text-purple-300 text-xl shrink-0">
            <LuInfo />
          </div>
          <div className="flex-1">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
              AI Insights Currently Unavailable
            </h3>
            <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
              Automated AI spending insights are temporarily unavailable because the AI service is not configured on the server. Please check back later.
            </p>
          </div>
          <button
            type="button"
            onClick={() => fetchInsights(false)}
            className="card-btn !text-purple-700 dark:!text-purple-300 !bg-white dark:!bg-[#1e1b33] hover:!bg-purple-100 dark:hover:!bg-purple-500/20 shrink-0 self-end sm:self-center"
          >
            Check Again
          </button>
        </div>
      </div>
    );
  }

  // --- RENDER 3: ERROR / TIMEOUT (WITH RETRY BUTTON) ---
  if (error && !data) {
    return (
      <div className="card mt-6 border-gray-100 dark:border-slate-800/80 bg-white dark:bg-[#141224]">
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl">
              <LuSparkles />
            </div>
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                AI Spending Insights
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Personalized Financial Analysis
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 p-5 bg-red-50/50 dark:bg-red-500/15 rounded-xl border border-red-100 dark:border-red-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="icon-badge icon-badge--rose w-9 h-9 rounded-full text-red-500 dark:text-red-400 text-lg shrink-0 mt-0.5">
              <LuTriangleAlert />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                {errorType === "TIMEOUT"
                  ? "Analysis Timed Out"
                  : errorType === "RATE_LIMIT"
                    ? "Rate Limit Reached"
                    : "Unable to Load Insights"}
              </h3>
              <p className="text-xs text-gray-600 dark:text-slate-300 mt-1">{error}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => fetchInsights(false)}
            className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
          >
            Retry Analysis
          </button>
        </div>
      </div>
    );
  }

  // --- RENDER 4: INSUFFICIENT DATA (< 3 EXPENSES) ---
  if (data && data.hasSufficientData === false) {
    const expenseCount = data.financialSnapshot?.expenseCount || 0;

    return (
      <div className="card card-hover mt-6">
        <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl">
              <LuSparkles />
            </div>
            <div>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                AI Spending Insights
              </h2>
              <p className="text-xs text-gray-500 dark:text-slate-400">
                Personalized Financial Intelligence
              </p>
            </div>
          </div>
        </div>

        <div className="mt-5 p-5 bg-purple-50/50 dark:bg-purple-500/10 rounded-xl border border-purple-100/70 dark:border-purple-500/25 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="icon-badge icon-badge--purple w-10 h-10 rounded-full text-primary dark:text-purple-300 text-xl shrink-0">
              <LuChartPie />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                Record More Transactions to Unlock Insights
              </h3>
              <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
                {data.message ||
                  "To produce reliable spending trends and anomaly detection, Gemini requires at least 3 expense records."}
              </p>
              <div className="mt-2.5 flex items-center gap-2">
                <span className="text-[11px] font-medium text-purple-700 dark:text-purple-300 bg-white dark:bg-[#1e1b33] px-2 py-0.5 rounded border border-purple-100 dark:border-purple-500/30">
                  {expenseCount} of 3 expenses recorded
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- RENDER 5: ACTIVE AI INSIGHTS ---
  const snapshot = data?.financialSnapshot || {};
  const insights = data?.insights || {};
  const unusualSpending = insights.unusualSpending || [];
  const categoryObservations = insights.categoryObservations || [];
  const savingRecommendations = insights.savingRecommendations || [];

  const isCached = data?.cached === true;
  const timeAgo = data?.lastGeneratedAt
    ? moment(data.lastGeneratedAt).fromNow()
    : null;
  const formattedTimestamp = data?.lastGeneratedAt
    ? moment(data.lastGeneratedAt).format("MMM D, YYYY • h:mm A")
    : null;

  const hasValidInsights = Boolean(
    data?.insights &&
      typeof data.insights === "object" &&
      Object.keys(data.insights).length > 0 &&
      data?.hasSufficientData !== false
  );

  const aiStatus = data?.aiGeneration?.status;

  const isExpenseIncreasing =
    typeof snapshot.monthOverMonthExpenseChange === "number" &&
    Number.isFinite(snapshot.monthOverMonthExpenseChange) &&
    snapshot.monthOverMonthExpenseChange > 0;

  return (
    <div className="card card-hover mt-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-100 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="icon-badge icon-badge--purple w-10 h-10 rounded-xl text-primary dark:text-purple-300 text-xl shrink-0">
            <LuSparkles />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                AI Spending Insights
              </h2>
              {hasValidInsights && isCached && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300">
                  <LuClock className="text-[11px]" />
                  Cached {timeAgo ? `• ${timeAgo}` : ""}
                </span>
              )}
              {hasValidInsights && !isCached && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-500/30">
                  <LuZap className="text-[11px]" />
                  Fresh Insights
                </span>
              )}
              {!hasValidInsights && aiStatus === "rate_limited" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                  <LuTriangleAlert className="text-[11px]" />
                  AI Quota Unavailable
                </span>
              )}
              {!hasValidInsights && aiStatus === "timed_out" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                  <LuClock className="text-[11px]" />
                  Analysis Timed Out
                </span>
              )}
              {!hasValidInsights && aiStatus === "invalid_response" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                  <LuTriangleAlert className="text-[11px]" />
                  Invalid AI Response
                </span>
              )}
              {!hasValidInsights && aiStatus === "upstream_unavailable" && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 border border-gray-200 dark:border-slate-700">
                  <LuTriangleAlert className="text-[11px]" />
                  AI Unavailable
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              Powered by Google Gemini
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => fetchInsights(true)}
          disabled={refreshing || loading}
          className="card-btn !text-purple-700 dark:!text-purple-300 !bg-purple-50 dark:!bg-purple-500/15 hover:!bg-purple-100 dark:hover:!bg-purple-500/25 dark:!border-purple-400/65 disabled:opacity-60 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none"
          title="Regenerate insights with latest transaction data"
        >
          <LuRefreshCw
            className={`text-sm ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`}
          />
          <span>{refreshing ? "Analyzing..." : "Refresh Insights"}</span>
        </button>
      </div>

      {/* Inline Refresh Failure Feedback Banner (Preserves old insights while informing user) */}
      {refreshError && (
        <div className="mt-4 p-3 bg-amber-50/90 dark:bg-amber-500/15 rounded-xl border border-amber-200/80 dark:border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200 animate-fadeIn">
          <div className="flex items-center gap-2.5">
            <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-sm shrink-0" />
            <span className="font-medium">{refreshError}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fetchInsights(true)}
              disabled={refreshing || loading}
              className="font-semibold text-amber-800 dark:text-amber-200 hover:text-amber-950 dark:hover:text-white underline cursor-pointer rounded px-1 py-0.5 disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Retry
            </button>
            <button
              type="button"
              onClick={() => setRefreshError(null)}
              aria-label="Dismiss refresh error"
              className="icon-glow-btn text-amber-500 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-200 p-0.5 rounded cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              title="Dismiss"
            >
              <LuX className="text-sm" />
            </button>
          </div>
        </div>
      )}

      {/* Localized AI Status Banner inside Card */}
      {!hasValidInsights && data?.aiGeneration && !refreshError && (
        <div className="mt-4 p-3 bg-amber-50/90 dark:bg-amber-500/15 rounded-xl border border-amber-200/80 dark:border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200 animate-fadeIn">
          <div className="flex items-center gap-2.5">
            <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-sm shrink-0" />
            <div>
              <span className="font-semibold block text-amber-950 dark:text-amber-100">
                {aiStatus === "rate_limited"
                  ? "AI Quota Temporarily Exhausted"
                  : aiStatus === "timed_out"
                  ? "AI Analysis Request Timed Out"
                  : aiStatus === "invalid_response"
                  ? "Invalid AI Response"
                  : "AI Service Temporarily Unavailable"}
              </span>
              <span className="text-amber-800 dark:text-amber-200/90 text-[11px]">
                {data.aiGeneration.message ||
                  "Personalized spending commentary is temporarily unavailable. Your recorded transactions and financial metrics are preserved."}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => fetchInsights(true)}
            disabled={refreshing || loading}
            className="font-semibold text-amber-900 dark:text-amber-100 hover:text-amber-950 dark:hover:text-white bg-white dark:bg-[#1e1b33] px-2.5 py-1 rounded-md border border-amber-200/80 dark:border-amber-500/40 hover:bg-amber-100 dark:hover:bg-amber-500/20 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed shadow-xs text-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            Retry
          </button>
        </div>
      )}

      {/* Main Insights Content */}
      <div className="mt-5 space-y-5">
        {/* 1. Monthly Summary Callout */}
        {insights.monthlySummary && (
          <div className="p-4 rounded-xl bg-purple-50/60 dark:bg-purple-500/10 border border-purple-100/80 dark:border-purple-500/25">
            <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
              <span className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 uppercase tracking-wider">
                Monthly Spending & Cash Flow Overview
              </span>
              {typeof snapshot.currentMonthSavingsRate === "number" &&
                Number.isFinite(snapshot.currentMonthSavingsRate) && (
                  <span className="text-xs font-medium text-purple-700 dark:text-purple-300 bg-white dark:bg-[#1e1b33] px-2 py-0.5 rounded-md border border-purple-100 dark:border-purple-500/30">
                    Savings Rate: {snapshot.currentMonthSavingsRate}%
                  </span>
                )}
            </div>
            <p className="text-sm text-gray-800 dark:text-slate-100 leading-relaxed font-normal">
              {insights.monthlySummary}
            </p>
          </div>
        )}

        {/* 2. Spending Trends */}
        {insights.spendingTrends && (
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-gray-50/80 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800">
            <div
              className={`icon-badge w-8 h-8 rounded-lg shrink-0 text-base ${isExpenseIncreasing
                  ? "icon-badge--amber text-amber-700 dark:text-amber-300"
                  : "icon-badge--emerald text-emerald-700 dark:text-emerald-300"
                }`}
            >
              {isExpenseIncreasing ? <LuTrendingUp /> : <LuTrendingDown />}
            </div>
            <div className="flex-1">
              <span className="text-[11px] font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider">
                Spending Trend Dynamics
              </span>
              <p className="text-xs text-gray-700 dark:text-slate-200 mt-0.5 leading-relaxed">
                {insights.spendingTrends}
              </p>
            </div>
          </div>
        )}

        {/* 3. Category Observations & Saving Recommendations */}
        {hasValidInsights && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Left Column: Category Observations */}
            <div className="p-4 rounded-xl bg-gray-50/50 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <LuChartPie className="text-primary dark:text-purple-400 text-base" />
                  <h3 className="text-xs font-semibold text-gray-900 dark:text-white uppercase tracking-wider">
                    Category Breakdown Insights
                  </h3>
                </div>

                {categoryObservations.length > 0 ? (
                  <div className="space-y-2.5">
                    {categoryObservations.map((obs, idx) => (
                      <div
                        key={idx}
                        className="p-2.5 rounded-lg bg-white dark:bg-[#141224] border border-gray-100 dark:border-slate-800 text-xs"
                      >
                        <span className="font-semibold mr-1.5 inline-block bg-purple-50 dark:bg-purple-500/15 text-purple-700 dark:text-purple-300 px-1.5 py-0.5 rounded text-[11px]">
                          {obs.category}
                        </span>
                        <span className="text-gray-700 dark:text-slate-200">{obs.observation}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-gray-500 dark:text-slate-400 italic">
                    No notable category patterns detected.
                  </p>
                )}
              </div>
            </div>

            {/* Right Column: Practical Recommendations */}
            <div className="p-4 rounded-xl bg-gray-50/50 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <LuLightbulb className="text-amber-500 dark:text-amber-400 text-base" />
                  <h3 className="text-xs font-semibold text-gray-900 dark:text-white uppercase tracking-wider">
                    Actionable Recommendations
                  </h3>
                </div>

                {savingRecommendations.length > 0 ? (
                  <div className="space-y-2.5">
                    {savingRecommendations.map((rec, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2.5 p-2.5 rounded-lg bg-white dark:bg-[#141224] border border-gray-100 dark:border-slate-800 text-xs leading-relaxed text-gray-700 dark:text-slate-200"
                      >
                        <div className="w-4 h-4 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0 mt-0.5 text-[10px] font-bold">
                          {idx + 1}
                        </div>
                        <span>{rec}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-gray-500 dark:text-slate-400 italic">
                    Continue tracking your daily expenses to unlock specific tips.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* 4. Unusual Spending Alerts (Rendered ONLY when unusualSpending has entries) */}
        {unusualSpending.length > 0 && (
          <div className="p-4 rounded-xl bg-amber-50/70 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/30">
            <div className="flex items-center gap-2 mb-2.5">
              <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-base" />
              <h3 className="text-xs font-semibold text-amber-900 dark:text-amber-200 uppercase tracking-wider">
                Unusual Spending Spikes Detected
              </h3>
            </div>
            <div className="space-y-2">
              {unusualSpending.map((anomaly, idx) => (
                <div
                  key={idx}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-[#141224] border border-amber-200/60 dark:border-amber-500/30 text-xs"
                >
                  <div className="flex items-center gap-2">
                    <span className="font-semibold bg-amber-100/70 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 px-2 py-0.5 rounded text-[11px]">
                      {anomaly.category}
                    </span>
                    <span className="text-gray-700 dark:text-slate-100 font-medium">
                      {formatAmount(anomaly.amount, currency)}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 dark:text-slate-300 italic">
                    {anomaly.note}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Card Footer with Timestamp */}
        {formattedTimestamp && (
          <div className="pt-3 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-gray-500 dark:text-slate-400">
            <span>
              Generated {formattedTimestamp}
            </span>
            <span className="font-medium text-gray-500 dark:text-slate-300">
              Currency: {currency}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default AISpendingInsightsCard;
