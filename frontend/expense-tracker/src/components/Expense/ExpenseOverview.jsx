import { useContext } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import moment from "moment";
import { LuPlus, LuTrendingDown } from "react-icons/lu";
import { UserContext } from "../../context/UserContext";
import EmptyState from "../common/EmptyState";
import { useTheme } from "../../context/ThemeContext";
import { formatAmount, formatChartAxisCurrency } from "../../utils/helper";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import ScrollReveal from "../common/ScrollReveal";

const CustomTooltip = ({ active, payload }) => {
  const { user } = useContext(UserContext);

  if (active && payload && payload.length) {
    const data = payload[0].payload;
    return (
      <div className="bg-white dark:bg-[#1b1830] shadow-md rounded-lg py-2 px-3 border border-gray-100 dark:border-slate-700 text-xs max-w-[220px] break-words">
        <p className="font-semibold text-gray-800 dark:text-slate-100">{data.category}</p>
        {data.date && (
          <p className="text-[11px] text-gray-500 dark:text-slate-400 mt-0.5">
            {data.date}
          </p>
        )}
        <p className="text-gray-600 dark:text-slate-300 mt-1">
          Amount:{" "}
          <span className="font-semibold text-purple-600 dark:text-purple-400">
            {formatAmount(data.amount, user?.currency)}
          </span>
        </p>
      </div>
    );
  }
  return null;
};

const ExpenseOverview = ({ transactions, data, onAddExpense, loading = false }) => {
  const { user } = useContext(UserContext);
  const { isDark } = useTheme();
  const prefersReducedMotion = usePrefersReducedMotion();
  const expenseList = transactions || data || [];

  // Sort transactions chronologically ascending for the chart
  const chartData = [...expenseList]
    .sort((a, b) => new Date(a?.date || 0) - new Date(b?.date || 0))
    .map((item) => {
      const rawDate = item?.recurringRuleId
        ? moment.utc(item.occurrenceDate || item.date)
        : moment(item?.date);
      const parsedAmount = Number(item?.amount);

      return {
        date: rawDate.isValid() ? rawDate.format("Do MMM") : "",
        amount: Number.isFinite(parsedAmount) ? parsedAmount : 0,
        category: item?.category?.trim() || "Uncategorized",
      };
    });
  const showSkeleton = useDelayedLoading(loading && chartData.length === 0);

  return (
    <div className="card card-hover min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg text-gray-900 dark:text-white">Expense Overview</h1>
          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
            Track your spending trends over time and gain insights into where your money goes.
          </p>
        </div>

        <button
          type="button"
          className="card-btn !text-purple-700 dark:!text-purple-300 !bg-purple-50 dark:!bg-purple-500/15 hover:!bg-purple-100 dark:hover:!bg-purple-500/25 dark:!border-purple-400/65 font-medium shrink-0"
          onClick={onAddExpense}
        >
          <LuPlus className="text-base" /> Add Expense
        </button>
      </div>

      {showSkeleton ? (
        <div
          aria-label="Loading expense chart"
          className="mt-6 w-full h-[300px] flex flex-col justify-between p-5 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] animate-pulse motion-reduce:animate-none"
        >
          <div className="space-y-4 flex-1 flex flex-col justify-around">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="h-px w-full bg-gray-200/70 dark:bg-slate-700/50" />
            ))}
          </div>
          <div className="h-24 w-full rounded-xl bg-gradient-to-t from-purple-200/40 dark:from-purple-500/15 to-transparent" />
          <div className="flex justify-between pt-3">
            {[0, 1, 2, 3, 4].map((tick) => (
              <div key={tick} className="h-2.5 w-10 rounded bg-gray-200 dark:bg-slate-700" />
            ))}
          </div>
        </div>
      ) : loading && chartData.length === 0 ? (
        <div className="mt-6 w-full h-[300px]" aria-hidden="true" />
      ) : chartData.length > 0 ? (
        <ScrollReveal
          variant="soft-scale"
          className="mt-6 w-full min-w-0 h-[300px]"
        >
          <div
            className="w-full h-full min-w-0"
            role="region"
            aria-label="Expense overview area chart"
          >
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart
                data={chartData}
                margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="expenseGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#875cf5" stopOpacity={0.4} />
                    <stop offset="95%" stopColor="#875cf5" stopOpacity={0} />
                  </linearGradient>
                </defs>

                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke={isDark ? "#2a2545" : "#f3f4f6"}
                />

                <XAxis
                  dataKey="date"
                  minTickGap={24}
                  padding={{ left: 10, right: 10 }}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: isDark ? "#94a3b8" : "#6b7280", fontSize: 11 }}
                />

                <YAxis
                  width={56}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: isDark ? "#94a3b8" : "#6b7280", fontSize: 11 }}
                  tickFormatter={(value) =>
                    formatChartAxisCurrency(value, user?.currency)
                  }
                />

                <Tooltip
                  wrapperStyle={{ zIndex: 30, pointerEvents: "none" }}
                  content={<CustomTooltip />}
                  cursor={{ stroke: isDark ? "#475569" : "#e2e8f0", strokeWidth: 1 }}
                />

                <Area
                  type="monotone"
                  dataKey="amount"
                  stroke="#875cf5"
                  strokeWidth={2.5}
                  fill="url(#expenseGradient)"
                  dot={{ r: 3, fill: "#875cf5" }}
                  activeDot={{ r: 6, fill: "#875cf5" }}
                  isAnimationActive={!prefersReducedMotion}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </ScrollReveal>
      ) : (
        <div className="mt-6 h-[200px] flex items-center justify-center">
          <EmptyState
            compact
            icon={<LuTrendingDown />}
            title="No expense data available"
            description="Your spending trend chart will appear once expenses are added."
          />
        </div>
      )}
    </div>
  );
};

export default ExpenseOverview;
