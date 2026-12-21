import { useContext } from "react";
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { UserContext } from "../../context/UserContext";
import { useTheme } from "../../context/ThemeContext";
import { formatAmount } from "../../utils/helper";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";

const CustomPieChart = ({
  data = [],
  label = "Total Balance",
  totalAmount = 0,
  colors = ["#875cf5", "#ef4444", "#f97316"],
  showLegend = true,
  ariaLabel,
}) => {
  const { user } = useContext(UserContext);
  const { isDark } = useTheme();
  const prefersReducedMotion = usePrefersReducedMotion();

  const normalizedData = (data || []).map((item) => {
    const rawAmount = Number(item?.amount);
    return {
      ...item,
      name: item?.name || "Other",
      amount: Number.isFinite(rawAmount) ? Math.max(rawAmount, 0) : 0,
    };
  });

  // Check if data has at least one positive value
  const hasData = normalizedData.some((item) => item.amount > 0);

  // If no data or all zeros, show empty placeholder ring
  const chartData = hasData
    ? normalizedData
    : [{ name: "No Data", amount: 1 }];

  const chartColors = hasData ? colors : [isDark ? "#26223d" : "#f1f5f9"];
  const formattedTotal = formatAmount(totalAmount || 0, user?.currency);
  const centerValueSizeClass =
    formattedTotal.length > 13
      ? "text-base sm:text-lg"
      : formattedTotal.length > 10
      ? "text-lg sm:text-xl"
      : "text-xl sm:text-2xl";

  return (
    <div
      className="w-full min-w-0 flex flex-col items-center"
      role="region"
      aria-label={ariaLabel || `${label} distribution chart`}
    >
      <div className="relative w-full min-w-0 h-[260px]">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <PieChart>
            <Pie
              data={chartData}
              dataKey="amount"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={70}
              outerRadius={95}
              paddingAngle={hasData ? 2 : 0}
              isAnimationActive={!prefersReducedMotion}
            >
              {chartData.map((entry, index) => (
                <Cell
                  key={`cell-${index}`}
                  fill={chartColors[index % chartColors.length]}
                />
              ))}
            </Pie>
            {hasData && (
              <Tooltip
                wrapperStyle={{ zIndex: 30, pointerEvents: "none" }}
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const item = payload[0];
                    return (
                      <div className="bg-white dark:bg-[#1b1830] p-2.5 rounded-lg shadow-md border border-gray-200 dark:border-slate-700 text-xs max-w-[220px] break-words">
                        <p className="font-semibold text-gray-800 dark:text-slate-100">
                          {item.name}
                        </p>
                        <p className="text-gray-600 dark:text-slate-300 mt-0.5">
                          Amount:{" "}
                          <span className="font-semibold text-gray-900 dark:text-white">
                            {formatAmount(item.value, user?.currency)}
                          </span>
                        </p>
                      </div>
                    );
                  }
                  return null;
                }}
              />
            )}
          </PieChart>
        </ResponsiveContainer>

        {/* Center Text inside Donut Hole */}
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-4">
          <span className="text-xs text-gray-500 dark:text-slate-400 font-medium max-w-[116px] truncate text-center">
            {label}
          </span>
          <span
            title={formattedTotal}
            className={`${centerValueSizeClass} font-bold text-gray-900 dark:text-white mt-0.5 max-w-[126px] truncate text-center tabular-nums`}
          >
            {formattedTotal}
          </span>
        </div>
      </div>

      {/* Custom Legend */}
      {showLegend && hasData && (
        <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 mt-3 px-2 max-w-full">
          {normalizedData.map((item, index) => (
            <div key={`legend-${index}`} className="flex items-center gap-2 min-w-0 max-w-full">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: colors[index % colors.length] }}
              />
              <span
                title={item.name}
                className="text-xs text-gray-600 dark:text-slate-300 font-medium max-w-[150px] truncate"
              >
                {item.name}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default CustomPieChart;
