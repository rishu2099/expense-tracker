import { useState, useEffect, useContext, useRef } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";
import { formatAmount } from "../../utils/helper";
import CustomPieChart from "../../components/Charts/CustomPieChart";
import ScrollReveal from "../../components/common/ScrollReveal";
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
  LuZap,
  LuX,
  LuChartPie,
  LuWalletMinimal,
  LuHandCoins,
  LuScale,
  LuPercent,
  LuCircleCheck,
  LuArrowRight,
} from "react-icons/lu";

const AIInsights = () => {
  useUserAuth();

  const { user } = useContext(UserContext);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [errorType, setErrorType] = useState(null); // 'UNCONFIGURED' | 'TIMEOUT' | 'RATE_LIMIT' | 'GENERIC' | null
  const [refreshError, setRefreshError] = useState(null);
  const showSkeleton = useDelayedLoading(loading && !data);

  const abortControllerRef = useRef(null);
  const isMountedRef = useRef(true);

  const fetchInsights = async (isRefresh = false) => {
    // Prevent duplicate calls if already in-flight
    if (!isRefresh && loading && data) return;
    if (isRefresh && refreshing) return;

    // Cancel previous in-flight request if any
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
      // Ignore intentionally canceled requests on unmount or retry
      if (
        axios.isCancel(err) ||
        err.name === "CanceledError" ||
        controller.signal.aborted
      ) {
        return;
      }

      if (!isMountedRef.current) return;

      const status = err.response?.status;
      const responseData = err.response?.data;

      // If a refresh failed while old insights exist, preserve data and display inline error banner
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

      // Initial load failures or no prior data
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

  const snapshot = data?.financialSnapshot || {};
  const insights = data?.insights || {};
  const currency = snapshot.currency || user?.currency || "USD";

  // Pre-process category breakdown data for CustomPieChart
  const pieChartData = (snapshot.categoryBreakdown || []).map((c) => ({
    name: c.category,
    amount: c.totalAmount,
  }));

  const pieChartColors = [
    "#875cf5",
    "#a855f7",
    "#ec4899",
    "#f43f5e",
    "#f97316",
    "#eab308",
    "#10b981",
    "#06b6d4",
    "#3b82f6",
  ];

  const unusualSpendingList = insights.unusualSpending || [];
  const categoryObservationsList = insights.categoryObservations || [];
  const savingRecommendationsList = insights.savingRecommendations || [];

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

  // --- RENDER 1: SKELETON LOADING ---
  if (showSkeleton) {
    return (
      <DashboardLayout activeMenu="AI Insights">
        <div
          aria-label="Loading AI insights"
          className="my-5 mx-auto max-w-7xl animate-pulse motion-reduce:animate-none space-y-6"
        >
          {/* Header Skeleton */}
          <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="h-6 w-56 bg-gray-200 dark:bg-slate-700 rounded-md"></div>
              <div className="h-4 w-40 bg-gray-100 dark:bg-slate-800 rounded-md"></div>
            </div>
            <div className="h-10 w-36 bg-gray-100 dark:bg-slate-800 rounded-xl"></div>
          </div>

          {/* 4 KPI Cards Skeleton */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 h-32 flex items-center gap-4"
              >
                <div className="w-14 h-14 rounded-full bg-purple-100/60 dark:bg-purple-500/20 shrink-0"></div>
                <div className="space-y-2 flex-1">
                  <div className="h-3 w-20 bg-gray-200 dark:bg-slate-700 rounded"></div>
                  <div className="h-6 w-28 bg-gray-200 dark:bg-slate-700 rounded"></div>
                </div>
              </div>
            ))}
          </div>

          {/* Large Summary Skeleton */}
          <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 h-36"></div>

          {/* 2-Column Grid Skeleton */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 h-80"></div>
            <div className="lg:col-span-7 bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 h-80"></div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (loading && !data) {
    return (
      <DashboardLayout activeMenu="AI Insights">
        <div className="my-5 mx-auto max-w-7xl min-h-[60vh]" aria-hidden="true" />
      </DashboardLayout>
    );
  }

  // --- RENDER 2: UNCONFIGURED (MISSING API KEY) ---
  if (errorType === "UNCONFIGURED" && !data) {
    return (
      <DashboardLayout activeMenu="AI Insights">
        <div className="my-5 mx-auto max-w-7xl">
          <div className="bg-white dark:bg-[#141224] p-8 rounded-2xl border border-purple-100 dark:border-slate-800/80 shadow-sm shadow-purple-50 dark:shadow-none">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
              <div className="icon-badge icon-badge--purple w-14 h-14 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
                <LuSparkles />
              </div>
              <div className="flex-1">
                <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
                  AI Insights Currently Unavailable
                </h1>
                <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
                  Automated AI Financial Insights are temporarily unavailable because the AI service is not configured on the server. Please try again later.
                </p>
              </div>
              <button
                type="button"
                onClick={() => fetchInsights(false)}
                className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center transition-colors shadow-sm"
              >
                Check Again
              </button>
            </div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  // --- RENDER 3: ERROR / TIMEOUT / RATE LIMIT ---
  if (error && !data) {
    return (
      <DashboardLayout activeMenu="AI Insights">
        <div className="my-5 mx-auto max-w-7xl">
          <div className="bg-white dark:bg-[#141224] p-8 rounded-2xl border border-red-100 dark:border-red-500/30 shadow-sm shadow-red-50 dark:shadow-none">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
              <div className="icon-badge icon-badge--rose w-14 h-14 rounded-2xl text-red-500 dark:text-red-400 text-2xl shrink-0">
                <LuTriangleAlert />
              </div>
              <div className="flex-1">
                <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
                  {errorType === "TIMEOUT"
                    ? "AI Analysis Timed Out"
                    : errorType === "RATE_LIMIT"
                    ? "AI Service Rate Limit Reached"
                    : "Unable to Generate Financial Insights"}
                </h1>
                <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">{error}</p>
              </div>
              <button
                type="button"
                onClick={() => fetchInsights(false)}
                className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center transition-colors shadow-sm"
              >
                Retry Analysis
              </button>
            </div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  // --- RENDER 4: INSUFFICIENT DATA (< 3 EXPENSES) ---
  if (data && data.hasSufficientData === false) {
    const recordedCount = snapshot.expenseCount || 0;

    return (
      <DashboardLayout activeMenu="AI Insights">
        <div className="my-5 mx-auto max-w-7xl space-y-6">
          {/* Header */}
          <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="icon-badge icon-badge--purple w-12 h-12 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
                <LuSparkles />
              </div>
              <div>
                <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                  AI Financial Insights
                </h1>
                <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                  Personalized Financial Analysis • Powered by Google Gemini
                </p>
              </div>
            </div>
          </div>

          {/* Insufficient Data State Card */}
          <div className="bg-white dark:bg-[#141224] p-8 rounded-2xl border border-purple-100 dark:border-slate-800/80 shadow-sm shadow-purple-50 dark:shadow-none">
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-5">
              <div className="icon-badge icon-badge--purple w-14 h-14 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
                <LuChartPie />
              </div>
              <div className="flex-1">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Record More Transactions to Unlock Intelligence
                </h2>
                <p className="text-sm text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
                  {data.message ||
                    "Gemini AI requires at least 3 recorded expenses to compute mathematical baselines, detect spending anomalies, and generate meaningful trends."}
                </p>
                <div className="mt-3 flex items-center gap-3">
                  <span className="text-xs font-semibold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-500/15 px-3 py-1 rounded-full border border-purple-100 dark:border-purple-500/30">
                    {recordedCount} of 3 expenses recorded
                  </span>
                  <Link
                    to="/expense"
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1.5 -ml-1 text-xs font-semibold text-purple-700 dark:text-purple-400 hover:text-purple-800 dark:hover:text-purple-300 hover:bg-purple-50 dark:hover:bg-purple-500/15 transition-colors rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <span>Add Expense</span>
                    <LuArrowRight className="text-xs" />
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  // --- RENDER 5: FULL DEDICATED AI INSIGHTS VIEW ---
  return (
    <DashboardLayout activeMenu="AI Insights">
      <div className="my-5 mx-auto max-w-7xl space-y-6">
        {/* SECTION A: PAGE HEADER & CONTROLS */}
        <div className="bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="icon-badge icon-badge--purple w-12 h-12 rounded-2xl text-primary dark:text-purple-300 text-2xl shrink-0">
              <LuSparkles />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                  AI Financial Insights
                </h1>
                {hasValidInsights && isCached && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-slate-300">
                    <LuClock className="text-xs" />
                    Cached {timeAgo ? `• ${timeAgo}` : ""}
                  </span>
                )}
                {hasValidInsights && !isCached && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-500/30">
                    <LuZap className="text-xs" />
                    Fresh Analysis
                  </span>
                )}
                {!hasValidInsights && aiStatus === "rate_limited" && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                    <LuTriangleAlert className="text-xs" />
                    AI Quota Unavailable
                  </span>
                )}
                {!hasValidInsights && aiStatus === "timed_out" && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30">
                    <LuClock className="text-xs" />
                    Analysis Timed Out
                  </span>
                )}
                {!hasValidInsights && aiStatus === "invalid_response" && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30">
                    <LuTriangleAlert className="text-xs" />
                    Invalid AI Response
                  </span>
                )}
                {!hasValidInsights && aiStatus === "upstream_unavailable" && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-slate-300 border border-gray-200 dark:border-slate-700">
                    <LuTriangleAlert className="text-xs" />
                    AI Temporarily Unavailable
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
                Personalized Financial Analysis • Powered by Google Gemini
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {formattedTimestamp && (
              <span className="text-xs text-gray-500 dark:text-slate-400 hidden sm:inline-block">
                Generated {formattedTimestamp}
              </span>
            )}
            <button
              type="button"
              onClick={() => fetchInsights(true)}
              disabled={refreshing || loading}
              className="card-btn !text-purple-700 dark:!text-purple-300 !bg-purple-50 dark:!bg-purple-500/15 hover:!bg-purple-100 dark:hover:!bg-purple-500/25 dark:!border-purple-400/65 disabled:opacity-60 disabled:cursor-not-allowed transition-colors motion-reduce:transition-none shadow-sm"
              title="Regenerate insights with latest financial transactions"
            >
              <LuRefreshCw
                className={`text-sm ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`}
              />
              <span>{refreshing ? "Analyzing..." : "Refresh Insights"}</span>
            </button>
          </div>
        </div>

        {/* INLINE REFRESH FAILURE FEEDBACK BANNER */}
        {refreshError && (
          <div className="p-4 bg-amber-50/90 dark:bg-amber-500/15 rounded-2xl border border-amber-200/80 dark:border-amber-500/30 flex items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200 animate-fadeIn">
            <div className="flex items-center gap-2.5">
              <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-base shrink-0" />
              <span className="font-medium">{refreshError}</span>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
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

        {/* LOCALIZED AI STATUS BANNER (When financial snapshot is present but AI analysis is unavailable) */}
        {!hasValidInsights && data?.aiGeneration && !refreshError && (
          <div className="p-4 bg-amber-50/90 dark:bg-amber-500/15 rounded-2xl border border-amber-200/80 dark:border-amber-500/30 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200 animate-fadeIn shadow-xs dark:shadow-none">
            <div className="flex items-center gap-2.5">
              <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-base shrink-0" />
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
                <span className="text-amber-800 dark:text-amber-200/90 text-xs">
                  {data.aiGeneration.message ||
                    "AI spending analysis is temporarily unavailable. All your financial data, balances, and calculated metrics are shown below."}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => fetchInsights(true)}
              disabled={refreshing || loading}
              className="font-semibold text-amber-900 dark:text-amber-100 hover:text-amber-950 dark:hover:text-white bg-white dark:bg-[#1e1b33] px-3 py-1.5 rounded-lg border border-amber-200/80 dark:border-amber-500/40 hover:bg-amber-100 dark:hover:bg-amber-500/20 transition-colors motion-reduce:transition-none shrink-0 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              Retry AI Analysis
            </button>
          </div>
        )}

        {/* SECTION B: MONTHLY FINANCIAL OVERVIEW (4 KPI CARDS) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {/* 1. Current Month Income */}
          <ScrollReveal delay={0} className="min-w-0">
          <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl shadow-sm dark:shadow-none border border-gray-200/50 dark:border-slate-800/80 flex items-center gap-5 h-full">
            <div className="summary-orb-icon summary-orb-icon--purple w-14 h-14 text-white text-2xl shrink-0">
              <LuWalletMinimal className="relative z-10" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider truncate">
                Current Month Income
              </h2>
              <p className="text-xl font-bold text-gray-900 dark:text-white mt-1 truncate">
                {formatAmount(snapshot.currentMonthIncome || 0, currency)}
              </p>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                {snapshot.currentMonthIncomeCount || 0} transaction
                {(snapshot.currentMonthIncomeCount || 0) === 1 ? "" : "s"}
              </p>
            </div>
          </div>
          </ScrollReveal>

          {/* 2. Current Month Expenses */}
          <ScrollReveal delay={80} className="min-w-0">
          <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl shadow-sm dark:shadow-none border border-gray-200/50 dark:border-slate-800/80 flex items-center gap-5 h-full">
            <div className="summary-orb-icon summary-orb-icon--red w-14 h-14 text-white text-2xl shrink-0">
              <LuHandCoins className="relative z-10" />
            </div>
            <div className="flex-1 min-w-0">
              <h2 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider truncate">
                Current Month Expenses
              </h2>
              <p className="text-xl font-bold text-gray-900 dark:text-white mt-1 truncate">
                {formatAmount(snapshot.currentMonthExpenses || 0, currency)}
              </p>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                {snapshot.currentMonthExpenseCount || 0} transaction
                {(snapshot.currentMonthExpenseCount || 0) === 1 ? "" : "s"}
              </p>
            </div>
          </div>
          </ScrollReveal>

          {/* 3. Monthly Net Cash Flow */}
          {(() => {
            const rawNet = snapshot.currentMonthNetBalance;
            const netBalance =
              typeof rawNet === "number" && Number.isFinite(rawNet)
                ? rawNet
                : 0;
            const isPositive = netBalance > 0;
            const isNegative = netBalance < 0;

            const netBadgeText = isPositive
              ? "Surplus"
              : isNegative
              ? "Deficit"
              : "Balanced";
            const netBadgeClass = isPositive
              ? "bg-emerald-50 text-emerald-700 border border-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
              : isNegative
              ? "bg-rose-50 text-rose-700 border border-rose-100 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30"
              : "bg-gray-100 text-gray-600 border border-gray-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";

            const netIconClass = isPositive
              ? "summary-orb-icon--emerald"
              : isNegative
              ? "summary-orb-icon--red"
              : "summary-orb-icon--slate";

            const netSubtext = isPositive
              ? "Net positive cash flow"
              : isNegative
              ? "Spending exceeds income"
              : "Income and expenses balanced";

            return (
              <ScrollReveal delay={160} className="min-w-0">
              <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl shadow-sm dark:shadow-none border border-gray-200/50 dark:border-slate-800/80 flex items-center gap-5 h-full">
                <div
                  className={`summary-orb-icon w-14 h-14 text-2xl text-white shrink-0 ${netIconClass}`}
                >
                  <LuScale className="relative z-10" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider truncate">
                      Net Cash Flow
                    </h2>
                    <span
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${netBadgeClass}`}
                    >
                      {netBadgeText}
                    </span>
                  </div>
                  <p className="text-xl font-bold text-gray-900 dark:text-white mt-1 truncate">
                    {formatAmount(netBalance, currency)}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                    {netSubtext}
                  </p>
                </div>
              </div>
              </ScrollReveal>
            );
          })()}

          {/* 4. Monthly Savings Rate */}
          {(() => {
            const rawRate = snapshot.currentMonthSavingsRate;
            const hasValidRate =
              typeof rawRate === "number" && Number.isFinite(rawRate);

            return (
              <ScrollReveal delay={240} className="min-w-0">
              <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl shadow-sm dark:shadow-none border border-gray-200/50 dark:border-slate-800/80 flex items-center gap-5 h-full">
                <div className="summary-orb-icon summary-orb-icon--purple w-14 h-14 text-white text-2xl shrink-0">
                  <LuPercent className="relative z-10" />
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="text-xs font-semibold text-gray-500 dark:text-slate-400 uppercase tracking-wider truncate">
                    Monthly Savings Rate
                  </h2>
                  <p className="text-xl font-bold text-gray-900 dark:text-white mt-1 truncate">
                    {hasValidRate ? `${rawRate}%` : "N/A"}
                  </p>
                  <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5 truncate">
                    {hasValidRate
                      ? "of current month income saved"
                      : "No income recorded this month"}
                  </p>
                </div>
              </div>
              </ScrollReveal>
            );
          })()}
        </div>

        {/* SECTION C: AI MONTHLY EXECUTIVE SUMMARY */}
        {insights.monthlySummary && (
          <ScrollReveal variant="fade-up" className="min-w-0">
          <div className="card-hover bg-gradient-to-r from-purple-50/70 via-white to-purple-50/40 dark:from-[#1b1633] dark:via-[#141224] dark:to-[#191430] p-6 rounded-2xl border border-purple-100 dark:border-purple-500/25 shadow-sm dark:shadow-none space-y-2">
            <div className="flex items-center gap-2 text-purple-700 dark:text-purple-300">
              <LuSparkles className="text-lg" />
              <h2 className="text-xs font-bold uppercase tracking-wider">
                Monthly Financial Assessment
              </h2>
            </div>
            <p className="text-sm text-gray-800 dark:text-slate-100 leading-relaxed font-normal">
              {insights.monthlySummary}
            </p>
          </div>
          </ScrollReveal>
        )}

        {/* SECTION D: MONTH-OVER-MONTH COMPARISON & TRENDS */}
        <ScrollReveal variant="soft-scale" className="min-w-0">
        <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-gray-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div
                className={`icon-badge w-8 h-8 rounded-lg text-base shrink-0 ${
                  isExpenseIncreasing
                    ? "icon-badge--amber text-amber-700 dark:text-amber-300"
                    : "icon-badge--emerald text-emerald-700 dark:text-emerald-300"
                }`}
              >
                {isExpenseIncreasing ? <LuTrendingUp /> : <LuTrendingDown />}
              </div>
              <h2 className="text-sm font-bold text-gray-900 dark:text-white">
                Month-over-Month Dynamics
              </h2>
            </div>

            {typeof snapshot.monthOverMonthExpenseChange === "number" &&
            Number.isFinite(snapshot.monthOverMonthExpenseChange) ? (
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold ${
                  isExpenseIncreasing
                    ? "bg-amber-50 text-amber-800 border border-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30"
                    : "bg-emerald-50 text-emerald-800 border border-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30"
                }`}
              >
                {isExpenseIncreasing ? (
                  <LuTrendingUp className="text-xs" />
                ) : (
                  <LuTrendingDown className="text-xs" />
                )}
                <span>
                  {snapshot.monthOverMonthExpenseChange > 0 ? "+" : ""}
                  {snapshot.monthOverMonthExpenseChange}% expense shift vs last month
                </span>
              </span>
            ) : (
              <span className="text-xs font-medium text-gray-500 dark:text-slate-400 bg-gray-50 dark:bg-[#1b1830] px-2.5 py-1 rounded-full">
                No prior month expense baseline
              </span>
            )}
          </div>

          {/* Previous Month Metrics Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
            <div className="p-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Previous Month Income
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1">
                {formatAmount(snapshot.previousMonthIncome || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {snapshot.previousMonthIncomeCount || 0} transactions
              </span>
            </div>

            <div className="p-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Previous Month Expenses
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1">
                {formatAmount(snapshot.previousMonthExpenses || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {snapshot.previousMonthExpenseCount || 0} transactions
              </span>
            </div>

            <div className="p-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Previous Month Net
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1">
                {formatAmount(snapshot.previousMonthNetBalance || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {(() => {
                  const prevNet =
                    typeof snapshot.previousMonthNetBalance === "number" &&
                    Number.isFinite(snapshot.previousMonthNetBalance)
                      ? snapshot.previousMonthNetBalance
                      : 0;
                  const prevIncomeCount =
                    typeof snapshot.previousMonthIncomeCount === "number" &&
                    Number.isFinite(snapshot.previousMonthIncomeCount)
                      ? snapshot.previousMonthIncomeCount
                      : 0;
                  const prevExpenseCount =
                    typeof snapshot.previousMonthExpenseCount === "number" &&
                    Number.isFinite(snapshot.previousMonthExpenseCount)
                      ? snapshot.previousMonthExpenseCount
                      : 0;

                  if (prevNet > 0) return "Net surplus";
                  if (prevNet < 0) return "Net deficit";
                  if (prevIncomeCount === 0 && prevExpenseCount === 0) {
                    return "No activity";
                  }
                  return "Balanced";
                })()}
              </span>
            </div>
          </div>

          {/* AI Spending Trends Narrative */}
          {insights.spendingTrends && (
            <div className="p-4 rounded-xl bg-purple-50/40 dark:bg-purple-500/10 border border-purple-100/60 dark:border-purple-500/25 mt-3">
              <span className="text-[11px] font-semibold text-purple-700 dark:text-purple-300 uppercase tracking-wider block mb-1">
                Trend Analysis
              </span>
              <p className="text-xs text-gray-700 dark:text-slate-200 leading-relaxed font-normal">
                {insights.spendingTrends}
              </p>
            </div>
          )}
        </div>
        </ScrollReveal>

        {/* SECTION E: CATEGORY SPENDING ANALYSIS (2-COLUMN GRID) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Column: Visual Category Breakdown with CustomPieChart (5 Cols) */}
          <ScrollReveal variant="soft-scale" className="lg:col-span-5 min-w-0">
          <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none flex flex-col justify-between h-full">
            <div>
              <div className="flex items-center gap-2 mb-4 pb-3 border-b border-gray-100 dark:border-slate-800">
                <LuChartPie className="text-primary dark:text-purple-400 text-lg" />
                <h2 className="text-sm font-bold text-gray-900 dark:text-white">
                  Category Spending Distribution
                </h2>
              </div>

              {pieChartData.length > 0 ? (
                <div>
                  <CustomPieChart
                    data={pieChartData}
                    label="Current Spend"
                    totalAmount={snapshot.currentMonthExpenses || snapshot.totalExpenses || 0}
                    colors={pieChartColors}
                    showLegend={true}
                  />

                  {/* Category Breakdown Details List */}
                  <div className="mt-5 space-y-2 border-t border-gray-100 dark:border-slate-800 pt-4 max-h-56 overflow-y-auto">
                    {(snapshot.categoryBreakdown || []).map((cat, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between text-xs py-1.5 px-2 rounded-lg hover:bg-gray-50 dark:hover:bg-slate-800/50 transition-colors"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                pieChartColors[idx % pieChartColors.length],
                            }}
                          ></span>
                          <span className="font-medium text-gray-800 dark:text-slate-200 truncate">
                            {cat.category}
                          </span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="text-gray-900 dark:text-white font-semibold">
                            {formatAmount(cat.totalAmount, currency)}
                          </span>
                          <span className="text-gray-500 dark:text-slate-400 text-[11px] w-12 text-right">
                            {cat.percentage}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="p-8 text-center text-gray-500 dark:text-slate-400 text-xs italic">
                  No categorized expenses recorded yet.
                </div>
              )}
            </div>
          </div>
          </ScrollReveal>

          {/* Right Column: AI Category Observations (7 Cols) */}
          <ScrollReveal variant="fade-up" delay={80} className="lg:col-span-7 min-w-0">
          <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none flex flex-col justify-between h-full">
            <div>
              <div className="flex items-center gap-2 mb-4 pb-3 border-b border-gray-100 dark:border-slate-800">
                <LuSparkles className="text-primary dark:text-purple-400 text-lg" />
                <h2 className="text-sm font-bold text-gray-900 dark:text-white">
                  AI Category Observations
                </h2>
              </div>

              {categoryObservationsList.length > 0 ? (
                <div className="space-y-3">
                  {categoryObservationsList.map((obs, idx) => (
                    <div
                      key={idx}
                      className="p-3.5 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800 text-xs flex flex-col sm:flex-row items-start gap-2.5"
                    >
                      <span className="font-semibold text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-500/15 px-2 py-0.5 rounded text-[11px] shrink-0 border border-purple-100/60 dark:border-purple-500/30">
                        {obs.category}
                      </span>
                      <p className="text-gray-700 dark:text-slate-200 leading-relaxed flex-1">
                        {obs.observation}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-center text-gray-500 dark:text-slate-400 text-xs italic">
                  No notable category observations detected.
                </div>
              )}
            </div>
          </div>
          </ScrollReveal>
        </div>

        {/* SECTION F: UNUSUAL SPENDING ALERTS */}
        <ScrollReveal variant="fade-up" className="min-w-0">
        {unusualSpendingList.length > 0 ? (
          <div className="card-hover bg-amber-50/70 dark:bg-amber-500/10 p-6 rounded-2xl border border-amber-200/80 dark:border-amber-500/30 shadow-sm dark:shadow-none space-y-4">
            <div className="flex items-center gap-2">
              <LuTriangleAlert className="text-amber-600 dark:text-amber-400 text-lg" />
              <h2 className="text-sm font-bold text-amber-950 dark:text-amber-200 uppercase tracking-wider">
                Unusual Spending Spikes Detected
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {unusualSpendingList.map((anomaly, idx) => {
                // Find matching anomaly in financialSnapshot.unusualExpenses if available
                const statisticalMeta = (snapshot.unusualExpenses || []).find(
                  (u) =>
                    u.category === anomaly.category &&
                    Number(u.amount) === Number(anomaly.amount)
                );

                return (
                  <div
                    key={idx}
                    className="p-4 rounded-xl bg-white dark:bg-[#141224] border border-amber-200/60 dark:border-amber-500/30 shadow-sm dark:shadow-none space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-amber-900 dark:text-amber-200 bg-amber-100/70 dark:bg-amber-500/20 px-2 py-0.5 rounded text-[11px]">
                        {anomaly.category}
                      </span>
                      <span className="font-bold text-gray-900 dark:text-white text-sm">
                        {formatAmount(anomaly.amount, currency)}
                      </span>
                    </div>

                    {statisticalMeta && (
                      <div className="flex items-center gap-3 text-[11px] text-gray-500 dark:text-slate-400">
                        {statisticalMeta.ratio && (
                          <span className="text-amber-700 dark:text-amber-300 font-semibold">
                            {statisticalMeta.ratio}x category baseline
                          </span>
                        )}
                        {statisticalMeta.date && (
                          <span>
                            • {moment(statisticalMeta.date).format("MMM D, YYYY")}
                          </span>
                        )}
                      </div>
                    )}

                    <p className="text-gray-600 dark:text-slate-300 leading-relaxed pt-1 border-t border-gray-100 dark:border-slate-800">
                      {anomaly.note}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="card-hover bg-emerald-50/40 dark:bg-emerald-500/10 p-5 rounded-2xl border border-emerald-100 dark:border-emerald-500/25 shadow-sm dark:shadow-none flex items-center gap-3.5">
            <div className="icon-badge icon-badge--emerald w-10 h-10 rounded-full text-emerald-700 dark:text-emerald-300 text-xl shrink-0">
              <LuCircleCheck />
            </div>
            <div>
              <h2 className="text-xs font-bold text-emerald-950 dark:text-emerald-200 uppercase tracking-wider">
                All Spending Within Normal Baseline
              </h2>
              <p className="text-xs text-gray-600 dark:text-slate-300 mt-0.5">
                No statistical anomalies or unusual category spending spikes were detected in your transaction history.
              </p>
            </div>
          </div>
        )}
        </ScrollReveal>

        {/* SECTION G: PERSONALIZED SAVING RECOMMENDATIONS */}
        <ScrollReveal variant="fade-up" className="min-w-0">
        <div className="card-hover bg-white dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-gray-100 dark:border-slate-800">
            <LuLightbulb className="text-amber-500 dark:text-amber-400 text-lg" />
            <h2 className="text-sm font-bold text-gray-900 dark:text-white">
              Actionable Recommendations
            </h2>
          </div>

          {savingRecommendationsList.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {savingRecommendationsList.map((rec, idx) => (
                <div
                  key={idx}
                  className="flex items-start gap-3 p-4 rounded-xl bg-gray-50/60 dark:bg-[#1b1830] border border-gray-100 dark:border-slate-800 text-xs leading-relaxed text-gray-800 dark:text-slate-200"
                >
                  <div className="w-6 h-6 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0 text-xs font-bold border border-emerald-100 dark:border-emerald-500/30">
                    {idx + 1}
                  </div>
                  <p className="flex-1 mt-0.5">{rec}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-8 text-center text-gray-500 dark:text-slate-400 text-xs italic">
              Continue recording transactions to generate specific recommendations.
            </div>
          )}
        </div>
        </ScrollReveal>

        {/* SECTION H: LIFETIME FINANCIAL OVERVIEW */}
        <ScrollReveal variant="fade-up" delay={60} className="min-w-0">
        <div className="bg-gray-50/70 dark:bg-[#141224] p-6 rounded-2xl border border-gray-200/50 dark:border-slate-800/80 shadow-sm dark:shadow-none space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-200/60 dark:border-slate-800">
            <div>
              <h2 className="text-xs font-bold text-gray-500 dark:text-slate-400 uppercase tracking-wider">
                All-Time Lifetime Overview
              </h2>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
                Cumulative historical totals across all recorded transactions
              </p>
            </div>
            <span className="text-xs font-medium text-gray-500 dark:text-slate-300 bg-white dark:bg-[#1b1830] px-2.5 py-1 rounded-md border border-gray-200 dark:border-slate-700/80">
              {snapshot.totalTransactions || 0} Total Transactions
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-white dark:bg-[#1b1830] border border-gray-200/60 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Lifetime Total Income
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1 truncate">
                {formatAmount(snapshot.totalIncome || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {snapshot.incomeCount || 0} income entries
              </span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-[#1b1830] border border-gray-200/60 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Lifetime Total Expenses
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1 truncate">
                {formatAmount(snapshot.totalExpenses || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {snapshot.expenseCount || 0} expense entries
              </span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-[#1b1830] border border-gray-200/60 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Lifetime Net Balance
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1 truncate">
                {formatAmount(snapshot.remainingBalance || 0, currency)}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                Remaining cumulative balance
              </span>
            </div>

            <div className="p-4 rounded-xl bg-white dark:bg-[#1b1830] border border-gray-200/60 dark:border-slate-800">
              <span className="text-[11px] font-medium text-gray-500 dark:text-slate-400 uppercase tracking-wider block">
                Lifetime Savings Rate
              </span>
              <p className="text-base font-bold text-gray-900 dark:text-white mt-1 truncate">
                {typeof snapshot.savingsRate === "number" &&
                Number.isFinite(snapshot.savingsRate)
                  ? `${snapshot.savingsRate}%`
                  : "N/A"}
              </p>
              <span className="text-[11px] text-gray-500 dark:text-slate-400 block mt-0.5">
                {typeof snapshot.savingsRate === "number" &&
                Number.isFinite(snapshot.savingsRate)
                  ? "Overall historical savings rate"
                  : "No lifetime income recorded"}
              </span>
            </div>
          </div>
        </div>
        </ScrollReveal>

        {/* FOOTER METADATA */}
        <div className="pt-2 text-center text-xs text-gray-500 dark:text-slate-400">
          Personalized Financial Intelligence • Powered by Google Gemini
        </div>
      </div>
    </DashboardLayout>
  );
};

export default AIInsights;
