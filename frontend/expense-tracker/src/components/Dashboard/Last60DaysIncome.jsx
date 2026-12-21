import { useMemo } from "react";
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
      const source = item?.source?.trim() || "Other";
      const amt = Number(item?.amount);
      grouped[source] = (grouped[source] || 0) + (Number.isFinite(amt) ? amt : 0);
    });

    return Object.keys(grouped).map((source) => ({
      name: source,
      amount: grouped[source],
    }));
  }, [transactions]);

  return (
    <div className="card card-hover min-w-0">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Last 60 Days Income</h2>
      </div>

      <div className="mt-4 min-w-0">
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
