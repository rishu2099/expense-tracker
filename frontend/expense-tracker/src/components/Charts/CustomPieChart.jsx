import React from "react";
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { addThousandsSeparator } from "../../utils/helper";

const CustomPieChart = ({
  data = [],
  label = "Total Balance",
  totalAmount = 0,
  colors = ["#875cf5", "#ef4444", "#f97316"],
  showLegend = true,
}) => {
  // Check if data has at least one positive value
  const hasData = data.some((item) => item.amount > 0);

  // If no data or all zeros, show empty placeholder ring
  const chartData = hasData
    ? data
    : [{ name: "No Data", amount: 1 }];

  const chartColors = hasData ? colors : ["#f1f5f9"];

  return (
    <div className="w-full flex flex-col items-center">
      <div className="relative w-full h-[260px]">
        <ResponsiveContainer width="100%" height="100%">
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
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const item = payload[0];
                    return (
                      <div className="bg-white p-2.5 rounded-lg shadow-md border border-gray-200 text-xs">
                        <p className="font-semibold text-gray-800">
                          {item.name}
                        </p>
                        <p className="text-gray-600 mt-0.5">
                          Amount: ${addThousandsSeparator(item.value)}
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
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <span className="text-xs text-gray-500 font-medium">
            {label}
          </span>
          <span className="text-2xl font-bold text-gray-900 mt-0.5">
            ${addThousandsSeparator(totalAmount || 0)}
          </span>
        </div>
      </div>

      {/* Custom Legend */}
      {showLegend && hasData && (
        <div className="flex flex-wrap items-center justify-center gap-6 mt-3">
          {data.map((item, index) => (
            <div key={`legend-${index}`} className="flex items-center gap-2">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: colors[index % colors.length] }}
              />
              <span className="text-xs text-gray-600 font-medium">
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
