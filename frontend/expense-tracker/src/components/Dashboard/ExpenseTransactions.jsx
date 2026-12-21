import { LuArrowRight, LuTrendingDown } from "react-icons/lu";
import moment from "moment";
import TransactionInfoCard from "../Cards/TransactionInfoCard";
import EmptyState from "../common/EmptyState";

const ExpenseTransactions = ({ transactions = [], onSeeMore }) => {
  return (
    <div className="card">
      <div className="flex items-center justify-between">
        <h2 className="text-lg text-gray-900 dark:text-white">Expenses</h2>

        <button type="button" className="card-btn" onClick={onSeeMore}>
          See All <LuArrowRight className="text-base" />
        </button>
      </div>

      <div className="mt-6">
        {transactions && transactions.length > 0 ? (
          transactions.slice(0, 5).map((item) => {
            const isRecurring = Boolean(item.recurringRuleId);
            const primaryTitle = isRecurring
              ? item.title || item.category
              : item.category;
            const categorySubtitle =
              isRecurring &&
              item.category &&
              primaryTitle.trim().toLowerCase() !==
                item.category.trim().toLowerCase()
                ? item.category
                : undefined;
            const formattedDate = isRecurring
              ? moment
                  .utc(item.occurrenceDate || item.date)
                  .format("Do MMM YYYY")
              : moment(item.date).format("Do MMM YYYY");

            return (
              <TransactionInfoCard
                key={item._id}
                title={primaryTitle}
                subtitle={categorySubtitle}
                badge={isRecurring ? "Auto" : undefined}
                icon={item.icon}
                date={formattedDate}
                amount={item.amount}
                type="expense"
                hideDeleteBtn
              />
            );
          })
        ) : (
          <EmptyState
            compact
            icon={<LuTrendingDown />}
            title="No expenses recorded yet"
            description="Add an expense or recurring rule to start tracking your spending."
          />
        )}
      </div>
    </div>
  );
};

export default ExpenseTransactions;
