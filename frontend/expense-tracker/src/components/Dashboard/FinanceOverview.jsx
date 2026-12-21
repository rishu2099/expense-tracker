import CustomPieChart from "../Charts/CustomPieChart";

const COLORS = ["#875cf5", "#ef4444", "#f97316"];

const FinanceOverview = ({
  totalBalance = 0,
  totalIncome = 0,
  totalExpenses = 0,
}) => {
  const balanceData = [
    { name: "Total Balance", amount: Math.max(totalBalance, 0) },
    { name: "Total Expenses", amount: Math.max(totalExpenses, 0) },
    { name: "Total Income", amount: Math.max(totalIncome, 0) },
  ];

  return (
    <div className="card card-hover min-w-0">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Financial Overview</h2>
      </div>

      <div className="mt-4 min-w-0">
        <CustomPieChart
          data={balanceData}
          label="Total Balance"
          totalAmount={totalBalance}
          colors={COLORS}
          showLegend
        />
      </div>
    </div>
  );
};

export default FinanceOverview;
