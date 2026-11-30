import React, { useMemo } from "react";
import CustomPieChart from "../Charts/CustomPieChart";

const COLORS = [
  "#875cf5",
  "#fa2c37",
  "#ff6900",
  "#4f46e5",
  "#10b981",
  "#06b6d4",
  "#ec4899",
];

const Last60DaysIncome = ({ transactions = [], total = 0 }) => {
  // Group actual income transactions by source
  const chartData = useMemo(() => {
    const grouped = {};
    (transactions || []).forEach((item) => {
      const source = item.source || "Other";
      grouped[source] = (grouped[source] || 0) + (Number(item.amount) || 0);
    });

    return Object.keys(grouped).map((source) => ({
      name: source,
      amount: grouped[source],
    }));
  }, [transactions]);

  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h5 className="text-lg">Last 60 Days Income</h5>
      </div>

      <div className="mt-4">
        <CustomPieChart
          data={chartData}
          label="Total Income"
          totalAmount={total}
          colors={COLORS}
          showLegend={chartData.length > 0}
        />
      </div>
    </div>
  );
};

export default Last60DaysIncome;
