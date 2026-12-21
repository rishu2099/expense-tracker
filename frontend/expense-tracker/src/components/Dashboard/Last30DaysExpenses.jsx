import { useState, useContext } from "react";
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
import { LuTrendingDown } from "react-icons/lu";
import { UserContext } from "../../context/UserContext";
import EmptyState from "../common/EmptyState";
import { useTheme } from "../../context/ThemeContext";
import {
  formatAmount,
  formatChartAxisCurrency,
  truncateChartLabel,
} from "../../utils/helper";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";

const Last30DaysExpenses = ({ data = [] }) => {
  const { user } = useContext(UserContext);
  const { isDark } = useTheme();
  const prefersReducedMotion = usePrefersReducedMotion();
  const [hoveredIndex, setHoveredIndex] = useState(null);

  // Prepare chart data from actual transactions
  const chartData = (data || []).slice(0, 10).map((item) => {
    const rawDate = item?.recurringRuleId
      ? moment.utc(item.occurrenceDate || item.date)
      : moment(item?.date);
    const parsedAmount = Number(item?.amount);

    return {
      category: item?.category?.trim() || "Uncategorized",
      amount: Number.isFinite(parsedAmount) ? parsedAmount : 0,
      date: rawDate.isValid() ? rawDate.format("Do MMM") : "",
    };
  });

  return (
    <div className="card card-hover min-w-0">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Last 30 Days Expenses</h2>
      </div>

      {chartData.length > 0 ? (
        <div
          className="mt-6 w-full min-w-0 h-[300px]"
          role="region"
          aria-label="Last 30 days expenses bar chart"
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
                dataKey="category"
                interval="preserveStartEnd"
                minTickGap={14}
                tickLine={false}
                axisLine={false}
                tick={{ fill: isDark ? "#94a3b8" : "#6b7280", fontSize: 11 }}
                tickFormatter={(value) => truncateChartLabel(value, 11)}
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
                cursor={{
                  fill: isDark ? "rgba(135, 92, 245, 0.12)" : "rgba(0, 0, 0, 0.05)",
                }}
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const item = payload[0].payload;
                    return (
                      <div className="bg-white dark:bg-[#1b1830] p-2.5 rounded-lg shadow-md border border-gray-200 dark:border-slate-700 text-xs max-w-[220px] break-words">
                        <p className="font-semibold text-gray-800 dark:text-slate-100">
                          {item.category}
                        </p>
                        {item.date && (
                          <p className="text-gray-500 dark:text-slate-400 text-[11px] mt-0.5">
                            {item.date}
                          </p>
                        )}
                        <p className="text-purple-600 dark:text-purple-400 font-semibold mt-1">
                          Amount: {formatAmount(item.amount, user?.currency)}
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Bar
                dataKey="amount"
                radius={[10, 10, 0, 0]}
                maxBarSize={42}
                isAnimationActive={!prefersReducedMotion}
                onMouseMove={(state) => {
                  if (state && state.activeTooltipIndex !== undefined) {
                    setHoveredIndex(state.activeTooltipIndex);
                  }
                }}
                onMouseLeave={() => setHoveredIndex(null)}
              >
                {chartData.map((entry, index) => (
                  <Cell
                    key={`bar-${index}`}
                    fill={
                      hoveredIndex === index ||
                      (hoveredIndex === null && index === 0)
                        ? "#875cf5"
                        : isDark
                        ? "#4c3b80"
                        : "#c4b5fd"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-[300px] flex items-center justify-center">
          <EmptyState
            compact
            icon={<LuTrendingDown />}
            title="No expense data for the last 30 days"
            description="Daily category bars will appear once recent expenses are recorded."
          />
        </div>
      )}
    </div>
  );
};

export default Last30DaysExpenses;
