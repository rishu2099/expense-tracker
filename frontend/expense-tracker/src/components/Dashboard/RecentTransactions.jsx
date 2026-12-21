import { LuArrowRight, LuClock } from "react-icons/lu";
import moment from 'moment'
import TransactionInfoCard from "../Cards/TransactionInfoCard";
import EmptyState from "../common/EmptyState";

const RecentTransactions = ({ transactions, onSeeMore }) => {
  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Recent Transactions</h2>

        <button type="button" className="card-btn" onClick={onSeeMore}>
          See All <LuArrowRight className="text-base" />
        </button>
      </div>

        <div className="mt-6">
          {transactions && transactions.length > 0 ? (
            transactions.slice(0, 5).map((item) => {
              const isExpense = item.type === "expense";
              const isRecurringExpense = isExpense && Boolean(item.recurringRuleId);
              const primaryTitle = isExpense
                ? isRecurringExpense
                  ? item.title || item.category
                  : item.category
                : item.source;
              const categorySubtitle =
                isRecurringExpense &&
                item.category &&
                primaryTitle?.trim().toLowerCase() !== item.category.trim().toLowerCase()
                  ? item.category
                  : undefined;
              const formattedDate = isRecurringExpense
                ? moment.utc(item.occurrenceDate || item.date).format("Do MMM YYYY")
                : moment(item.date).format("Do MMM YYYY");

              return (
                <TransactionInfoCard
                  key={item._id}
                  title={primaryTitle}
                  subtitle={categorySubtitle}
                  badge={isRecurringExpense ? "Auto" : undefined}
                  icon={item.icon}
                  date={formattedDate}
                  amount={item.amount}
                  type={item.type}
                  hideDeleteBtn
                />
              );
            })
          ) : (
            <EmptyState
              compact
              icon={<LuClock />}
              title="No recent transactions yet"
              description="Your latest income and expenses will appear here once recorded."
            />
          )}
        </div>

    </div>
  );
};

export default RecentTransactions;