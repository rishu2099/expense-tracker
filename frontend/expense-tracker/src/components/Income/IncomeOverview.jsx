import React from "react";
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
import { LuPlus } from "react-icons/lu";

const CustomTooltip = ({ active, payload }) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-white shadow-md rounded-lg py-1.5 px-3 border border-gray-100">
        <p className="text-xs font-semibold text-gray-800">
          Amount: ${payload[0].value}
        </p>
      </div>
    );
  }
  return null;
};

const IncomeOverview = ({ transactions, data, onAddIncome }) => {
  const incomeList = transactions || data || [];

  // Sort transactions chronologically ascending for the chart
  const chartData = [...incomeList]
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((item) => ({
      date: moment(item.date).format("Do MMM"),
      amount: item.amount,
      source: item.source,
    }));

  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <div>
          <h5 className="text-lg">Income Overview</h5>
          <p className="text-xs text-gray-400 mt-0.5">
            Track your earnings over time and analyze your income trends.
          </p>
        </div>

        <button
          className="card-btn !text-primary !bg-purple-50 hover:!bg-purple-100 font-medium"
          onClick={onAddIncome}
        >
          <LuPlus className="text-base" /> Add Income
        </button>
      </div>

      {chartData.length > 0 ? (
        <div className="mt-6 w-full h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={chartData}
              margin={{ top: 10, right: 10, left: -10, bottom: 0 }}
            >
              <CartesianGrid
                strokeDasharray="3 3"
                vertical={false}
                stroke="#f3f4f6"
              />
              <XAxis
                dataKey="date"
                tickLine={false}
                axisLine={false}
                tick={{ fill: "#6b7280", fontSize: 12 }}
              />
              <YAxis
                tickLine={false}
                axisLine={false}
                tick={{ fill: "#6b7280", fontSize: 12 }}
              />
              <Tooltip
                content={<CustomTooltip />}
                cursor={{ fill: "rgba(0, 0, 0, 0.05)" }}
              />
              <Bar dataKey="amount" radius={[10, 10, 0, 0]} maxBarSize={45}>
                {chartData.map((entry, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={index % 2 === 0 ? "#875cf5" : "#cfbefb"}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center justify-center h-[200px] text-gray-400">
          <p className="text-sm">No income data available</p>
        </div>
      )}
    </div>
  );
};

export default IncomeOverview;
