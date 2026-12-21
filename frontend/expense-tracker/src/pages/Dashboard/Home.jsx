import { useEffect, useState, useContext } from "react";
import axios from "axios";
import DashboardLayout from "../../components/layouts/DashboardLayout";
import { useUserAuth } from "../../hooks/useUserAuth";
import { useNavigate } from "react-router-dom";
import axiosInstance from "../../utils/axiosInstance";
import { API_PATHS } from "../../utils/apiPaths";
import { UserContext } from "../../context/UserContext";
import InfoCard from "../../components/Cards/InfoCard";
import AISpendingInsightsCard from "../../components/Cards/AISpendingInsightsCard";
import BudgetOverviewCard from "../../components/Dashboard/BudgetOverviewCard";
import ScrollReveal from "../../components/common/ScrollReveal";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";

import { LuWalletMinimal, LuTriangleAlert, LuRefreshCw } from "react-icons/lu";
import { IoMdCard } from "react-icons/io";
import RecentTransactions from "../../components/Dashboard/RecentTransactions";
import FinanceOverview from "../../components/Dashboard/FinanceOverview";
import ExpenseTransactions from "../../components/Dashboard/ExpenseTransactions";
import Last30DaysExpenses from "../../components/Dashboard/Last30DaysExpenses";
import Last60DaysIncome from "../../components/Dashboard/Last60DaysIncome";
import IncomeTransactions from "../../components/Dashboard/IncomeTransactions";

const getGreetingDetails = (date) => {
  const hour = date.getHours();

  if (hour >= 5 && hour < 12) {
    return { text: "Good Morning", emoji: "☀️" };
  }
  if (hour >= 12 && hour < 17) {
    return { text: "Good Afternoon", emoji: "🌤️" };
  }
  if (hour >= 17 && hour < 21) {
    return { text: "Good Evening", emoji: "🌆" };
  }
  return { text: "Good Night", emoji: "🌙" };
};

const Home = () => {
  useUserAuth();

  const navigate = useNavigate();
  const { user } = useContext(UserContext);

  const [dashboardData, setDashboardData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const [currentDate, setCurrentDate] = useState(new Date());
  const showSkeleton = useDelayedLoading(loading && !dashboardData);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentDate(new Date());
    }, 60000);

    return () => clearInterval(timer);
  }, []);

  const greeting = getGreetingDetails(currentDate);

  const firstName = user?.fullName ? user.fullName.trim().split(" ")[0] : "";

  const formattedDate = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(currentDate);

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();

    const loadDashboardData = async () => {
      try {
        const response = await axiosInstance.get(
          `${API_PATHS.DASHBOARD.GET_DATA}`,
          { signal: controller.signal }
        );

        if (!isMounted || controller.signal.aborted) return;

        if (response.data) {
          setDashboardData(response.data);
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
          console.warn("Dashboard summary request failed:", err?.response?.status || err?.message);
        }
        setError(
          err.response?.data?.message ||
            "Unable to load dashboard summary. Please try again."
        );
      } finally {
        if (isMounted && !controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    loadDashboardData();

    return () => {
      isMounted = false;
      controller.abort();
    };
  }, [retryCount]);

  const handleRetryDashboard = () => {
    setError("");
    setLoading(true);
    setRetryCount((c) => c + 1);
  };

  return (
    <DashboardLayout activeMenu="Dashboard">
      <div className="my-5 mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            {firstName
              ? `${greeting.text}, ${firstName} ${greeting.emoji}`
              : `${greeting.text} ${greeting.emoji}`}
          </h1>
          <p className="text-sm font-normal text-gray-500 dark:text-slate-400 mt-1">
            {formattedDate}
          </p>
        </div>

        {showSkeleton ? (
          <div
            aria-label="Loading dashboard summary"
            className="grid grid-cols-1 md:grid-cols-3 gap-6 animate-pulse motion-reduce:animate-none"
          >
            {[0, 1, 2].map((item) => (
              <div
                key={item}
                className="card flex items-center gap-6"
              >
                <div className="w-14 h-14 rounded-full bg-purple-100/70 dark:bg-purple-500/20 shrink-0" />
                <div className="space-y-2.5 flex-1">
                  <div className="h-3.5 w-24 bg-gray-200 dark:bg-slate-700 rounded" />
                  <div className="h-6 w-28 bg-gray-200 dark:bg-slate-700 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : loading && !dashboardData ? null : error && !dashboardData ? (
          <div className="card !border-rose-200/80 dark:!border-rose-500/30 !bg-rose-50/50 dark:!bg-rose-500/15 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="icon-badge icon-badge--rose w-10 h-10 rounded-xl text-rose-600 dark:text-rose-400 text-lg shrink-0">
                <LuTriangleAlert />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-gray-900 dark:text-white">
                  Unable to load dashboard overview
                </h2>
                <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">{error}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleRetryDashboard}
              className="card-btn !text-white !bg-[#7143e8] hover:!bg-[#5f34d6] shrink-0 self-end sm:self-center"
            >
              <LuRefreshCw className="text-xs" />
              <span>Retry</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <ScrollReveal delay={0} className="min-w-0">
              <InfoCard
                icon={<IoMdCard />}
                label="Total Balance"
                value={dashboardData?.totalBalance || 0}
                color="bg-primary"
              />
            </ScrollReveal>

            <ScrollReveal delay={80} className="min-w-0">
              <InfoCard
                icon={<LuWalletMinimal />}
                label="Total Income"
                value={dashboardData?.totalIncome || 0}
                color="bg-orange-500"
              />
            </ScrollReveal>

            <ScrollReveal delay={160} className="min-w-0">
              <InfoCard
                icon={<LuWalletMinimal />}
                label="Total Expense"
                value={dashboardData?.totalExpenses || 0}
                color="bg-red-500"
              />
            </ScrollReveal>
          </div>
        )}

        {/* Monthly Budget Overview */}
        <ScrollReveal variant="fade-up" className="min-w-0">
          <BudgetOverviewCard />
        </ScrollReveal>

        {/* AI Spending Insights */}
        <ScrollReveal variant="fade-up" delay={60} className="min-w-0">
          <AISpendingInsightsCard />
        </ScrollReveal>

        {dashboardData ? (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
              <ScrollReveal variant="list" className="min-w-0">
                <RecentTransactions
                  transactions={dashboardData?.recentTransactions}
                  onSeeMore={() => navigate("/expense")}
                />
              </ScrollReveal>

              <ScrollReveal variant="soft-scale" delay={80} className="min-w-0">
                <FinanceOverview
                  totalBalance={dashboardData?.totalBalance || 0}
                  totalIncome={dashboardData?.totalIncome || 0}
                  totalExpenses={dashboardData?.totalExpenses || 0}
                />
              </ScrollReveal>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
              <ScrollReveal variant="list" className="min-w-0">
                <ExpenseTransactions
                  transactions={dashboardData?.last30DaysExpenses?.transactions}
                  onSeeMore={() => navigate("/expense")}
                />
              </ScrollReveal>

              <ScrollReveal variant="soft-scale" delay={80} className="min-w-0">
                <Last30DaysExpenses
                  data={dashboardData?.last30DaysExpenses?.transactions}
                />
              </ScrollReveal>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
              <ScrollReveal variant="soft-scale" className="min-w-0">
                <Last60DaysIncome
                  transactions={dashboardData?.last60DaysIncome?.transactions}
                  total={dashboardData?.last60DaysIncome?.total || 0}
                />
              </ScrollReveal>

              <ScrollReveal variant="list" delay={80} className="min-w-0">
                <IncomeTransactions
                  transactions={dashboardData?.last60DaysIncome?.transactions}
                  onSeeMore={() => navigate("/income")}
                />
              </ScrollReveal>
            </div>
          </>
        ) : (
          showSkeleton && (
            <div
              aria-label="Loading dashboard charts and transactions"
              className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6 animate-pulse motion-reduce:animate-none"
            >
              {/* Transaction List Skeleton */}
              <div className="card space-y-4">
                <div className="flex items-center justify-between">
                  <div className="h-5 w-40 bg-gray-200 dark:bg-slate-700 rounded" />
                  <div className="h-7 w-20 bg-gray-100 dark:bg-slate-800 rounded-lg" />
                </div>
                <div className="space-y-3 pt-1">
                  {[0, 1, 2, 3].map((row) => (
                    <div key={row} className="flex items-center gap-3 p-2">
                      <div className="w-11 h-11 rounded-full bg-gray-100 dark:bg-[#1b1830] shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-3.5 w-32 bg-gray-200 dark:bg-slate-700 rounded" />
                        <div className="h-2.5 w-20 bg-gray-100 dark:bg-slate-800 rounded" />
                      </div>
                      <div className="h-7 w-20 bg-gray-100 dark:bg-[#1b1830] rounded-md" />
                    </div>
                  ))}
                </div>
              </div>

              {/* Pie Chart Skeleton */}
              <div className="card flex flex-col justify-between">
                <div className="h-5 w-36 bg-gray-200 dark:bg-slate-700 rounded" />
                <div className="my-6 flex items-center justify-center">
                  <div className="w-52 h-52 rounded-full border-[22px] border-gray-100 dark:border-[#1b1830]" />
                </div>
                <div className="flex justify-center gap-4">
                  {[0, 1, 2].map((dot) => (
                    <div key={dot} className="h-3 w-16 bg-gray-100 dark:bg-slate-800 rounded" />
                  ))}
                </div>
              </div>
            </div>
          )
        )}

      </div>
    </DashboardLayout>
  );
};

export default Home;