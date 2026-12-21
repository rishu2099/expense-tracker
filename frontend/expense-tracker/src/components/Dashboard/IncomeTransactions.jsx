import { LuArrowRight, LuTrendingUp } from "react-icons/lu";
import moment from "moment";
import TransactionInfoCard from "../Cards/TransactionInfoCard";
import EmptyState from "../common/EmptyState";

const IncomeTransactions = ({ transactions = [], onSeeMore }) => {
  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Income</h2>

        <button type="button" className="card-btn" onClick={onSeeMore}>
          See All <LuArrowRight className="text-base" />
        </button>
      </div>

      <div className="mt-6">
        {transactions && transactions.length > 0 ? (
          transactions.slice(0, 5).map((item) => (
            <TransactionInfoCard
              key={item._id}
              title={item.source}
              icon={item.icon}
              date={moment(item.date).format("Do MMM YYYY")}
              amount={item.amount}
              type="income"
              hideDeleteBtn
            />
          ))
        ) : (
          <EmptyState
            compact
            icon={<LuTrendingUp />}
            title="No income recorded in the last 60 days"
            description="Record an income entry to view recent earnings here."
          />
        )}
      </div>
    </div>
  );
};

export default IncomeTransactions;
