import { useContext } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  CartesianGrid,
} from "recharts";
import moment from "moment";
import { LuPlus, LuTrendingUp } from "react-icons/lu";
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
        <p className="font-semibold text-gray-800 dark:text-slate-100">
          {data.source}
        </p>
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

const IncomeOverview = ({ transactions, data, onAddIncome, loading = false }) => {
  const { user } = useContext(UserContext);
  const { isDark } = useTheme();
  const prefersReducedMotion = usePrefersReducedMotion();
  const incomeList = transactions || data || [];

  // Sort transactions chronologically ascending for the chart
  const chartData = [...incomeList]
    .sort((a, b) => new Date(a?.date || 0) - new Date(b?.date || 0))
    .map((item) => {
      const rawDate = moment(item?.date);
      const parsedAmount = Number(item?.amount);

      return {
        date: rawDate.isValid() ? rawDate.format("Do MMM") : "",
        amount: Number.isFinite(parsedAmount) ? parsedAmount : 0,
        source: item?.source?.trim() || "Income",
      };
    });
  const showSkeleton = useDelayedLoading(loading && chartData.length === 0);

  return (
    <div className="card card-hover min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg text-gray-900 dark:text-white">Income Overview</h1>
          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
            Track your earnings over time and analyze your income trends.
          </p>
        </div>

        <button
          type="button"
          className="card-btn !text-purple-700 dark:!text-purple-300 !bg-purple-50 dark:!bg-purple-500/15 hover:!bg-purple-100 dark:hover:!bg-purple-500/25 dark:!border-purple-400/65 font-medium shrink-0"
          onClick={onAddIncome}
        >
          <LuPlus className="text-base" /> Add Income
        </button>
      </div>

      {showSkeleton ? (
        <div
          aria-label="Loading income chart"
          className="mt-6 w-full h-[300px] flex items-end justify-between gap-3 px-4 pt-8 pb-4 rounded-xl bg-gray-50/70 dark:bg-[#1b1830] animate-pulse motion-reduce:animate-none"
        >
          {[42, 68, 54, 85, 62, 92, 48, 76].map((pct, idx) => (
            <div
              key={idx}
              className="flex-1 rounded-t-lg bg-purple-200/70 dark:bg-purple-500/20"
              style={{ height: `${pct}%` }}
            />
          ))}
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
            aria-label="Income overview bar chart"
          >
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart
                data={chartData}
                margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke={isDark ? "#2a2545" : "#f3f4f6"}
                />
                <XAxis
                  dataKey="date"
                  minTickGap={24}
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
                  cursor={{
                    fill: isDark ? "rgba(135, 92, 245, 0.12)" : "rgba(0, 0, 0, 0.05)",
                  }}
                />
                <Bar
                  dataKey="amount"
                  radius={[10, 10, 0, 0]}
                  maxBarSize={45}
                  isAnimationActive={!prefersReducedMotion}
                >
                {chartData.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={
                      index % 2 === 0
                        ? "#875cf5"
                        : isDark
                        ? "#5b469c"
                        : "#cfbefb"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          </div>
        </ScrollReveal>
      ) : (
        <div className="mt-6 h-[200px] flex items-center justify-center">
          <EmptyState
            compact
            icon={<LuTrendingUp />}
            title="No income data available"
            description="Your income trend chart will appear once earnings are recorded."
          />
        </div>
      )}
    </div>
  );
};

export default IncomeOverview;
