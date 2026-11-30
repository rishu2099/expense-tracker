import React, { useState } from "react";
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
import { addThousandsSeparator } from "../../utils/helper";

const Last30DaysExpenses = ({ data = [] }) => {
  const [hoveredIndex, setHoveredIndex] = useState(null);

  // Prepare chart data from actual transactions
  const chartData = (data || []).slice(0, 10).map((item) => ({
    category: item.category,
    amount: item.amount,
    date: moment(item.date).format("Do MMM"),
  }));

  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h5 className="text-lg">Last 30 Days Expenses</h5>
      </div>

      {chartData.length > 0 ? (
        <div className="mt-6 w-full h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={chartData}
              margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="#f3f4f6"
              />
              <XAxis
                dataKey="category"
                tickLine={false}
                axisLine={false}
                tick={{ fill: "#6b7280", fontSize: 11 }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fill: "#6b7280", fontSize: 11 }}
                tickFormatter={(value) => `$${value}`}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const item = payload[0].payload;
                    return (
                      <div className="bg-white p-2.5 rounded-lg shadow-md border border-gray-200 text-xs">
                        <p className="font-semibold text-gray-800">
                          {item.category}
                        </p>
                        <p className="text-gray-400 text-[11px] mt-0.5">
                          {item.date}
                        </p>
                        <p className="text-purple-600 font-semibold mt-1">
                          Amount: ${addThousandsSeparator(item.amount)}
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
                        : "#c4b5fd"
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-[300px] flex items-center justify-center text-sm text-gray-400">
          No expense data available for the last 30 days.
        </div>
      )}
    </div>
  );
};

export default Last30DaysExpenses;
