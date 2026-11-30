import React from "react";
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
import { LuPlus } from "react-icons/lu";

const CustomTooltip = ({ active, payload }) => {
  if (active && payload && payload.length) {
    const data = payload[0].payload;
    return (
      <div className="bg-white shadow-md rounded-lg py-1.5 px-3 border border-gray-100 text-xs">
        <p className="font-semibold text-gray-800">{data.category}</p>
        <p className="text-gray-600 mt-0.5">
          Amount: <span className="font-semibold text-gray-900">${data.amount}</span>
        </p>
      </div>
    );
  }
  return null;
};

const ExpenseOverview = ({ transactions, data, onAddExpense }) => {
  const expenseList = transactions || data || [];

  // Sort transactions chronologically ascending for the chart
  const chartData = [...expenseList]
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .map((item) => ({
      date: moment(item.date).format("Do MMM"),
      amount: item.amount,
      category: item.category,
    }));

  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <div>
          <h5 className="text-lg">Expense Overview</h5>
          <p className="text-xs text-gray-400 mt-0.5">
            Track your spending trends over time and gain insights into where your money goes.
          </p>
        </div>

        <button
          className="card-btn !text-primary !bg-purple-50 hover:!bg-purple-100 font-medium"
          onClick={onAddExpense}
        >
          <LuPlus className="text-base" /> Add Expense
        </button>
      </div>

      {chartData.length > 0 ? (
        <div className="mt-6 w-full h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={chartData}
              margin={{ top: 10, right: 10, left: -10, bottom: 0 }}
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
                cursor={{ stroke: "#e2e8f0", strokeWidth: 1 }}
              />

              <Area
                type="monotone"
                dataKey="amount"
                stroke="#875cf5"
                strokeWidth={2.5}
                fill="url(#expenseGradient)"
                dot={{ r: 3, fill: "#875cf5" }}
                activeDot={{ r: 6, fill: "#875cf5" }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="mt-6 flex flex-col items-center justify-center h-[200px] text-gray-400">
          <p className="text-sm">No expense data available</p>
        </div>
      )}
    </div>
  );
};

export default ExpenseOverview;
