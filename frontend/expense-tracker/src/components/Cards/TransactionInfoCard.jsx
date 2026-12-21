import { useContext } from "react";
import {
  LuUtensils,
  LuTrendingUp,
  LuTrendingDown,
  LuTrash2,
} from "react-icons/lu";
import { UserContext } from "../../context/UserContext";
import { formatAmount } from "../../utils/helper";

const TransactionInfoCard = ({
  title,
  subtitle,
  badge,
  icon,
  date,
  amount,
  type,
  hideDeleteBtn,
  isDeleting = false,
  onDelete,
}) => {
  const { user } = useContext(UserContext);

  const getAmountStyles = () => {
    return type === "income"
      ? "bg-green-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
      : "bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-400";
  };

  const numericAmount =
    typeof amount === "string"
      ? Number(amount.replace(/,/g, ""))
      : Number(amount);

  const isImageIcon =
    typeof icon === "string" &&
    (icon.startsWith("http") || icon.startsWith("/") || icon.startsWith("data:"));

  return (
    <div className="group relative flex items-center gap-4 mt-2 p-3 rounded-lg border border-transparent hover:border-purple-200/60 dark:hover:border-purple-500/25 hover:bg-gray-100/70 dark:hover:bg-slate-800/60 hover:shadow-xs transition-all duration-200 motion-reduce:transition-none">
      <div className="icon-badge icon-badge--neutral w-12 h-12 shrink-0 text-xl text-gray-800 dark:text-slate-200 rounded-full">
        {icon ? (
          isImageIcon ? (
            <img src={icon} alt={title} className="w-6 h-6" />
          ) : (
            <span className="text-xl leading-none">{icon}</span>
          )
        ) : (
          <LuUtensils />
        )}
      </div>

      <div className="flex-1 min-w-0 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <p className="text-sm text-gray-700 dark:text-slate-100 font-medium truncate">{title}</p>
            {badge && (
              <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium leading-none bg-purple-50 text-purple-700 border border-purple-200/70 dark:bg-purple-500/15 dark:text-purple-300 dark:border-purple-500/30">
                {badge}
              </span>
            )}
          </div>
          {subtitle ? (
            <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-slate-400 mt-1 min-w-0">
              <span className="text-gray-600 dark:text-slate-300 truncate">{subtitle}</span>
              <span aria-hidden="true">•</span>
              <span className="shrink-0">{date}</span>
            </div>
          ) : (
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">{date}</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!hideDeleteBtn && (
            <button
              type="button"
              disabled={isDeleting}
              aria-label={title ? `Delete ${title}` : "Delete transaction"}
              className="icon-glow-btn icon-glow-btn--danger w-8 h-8 inline-flex items-center justify-center shrink-0 text-gray-400 dark:text-slate-400 hover:text-red-500 dark:hover:text-red-400 opacity-100 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer rounded-lg disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-500"
              onClick={onDelete}
            >
              <LuTrash2 size={18} />
            </button>
          )}

          <div
            className={`flex items-center gap-2 px-3 py-1.5 rounded-md ${getAmountStyles()}`}
          >
            <span className="text-xs font-medium">
              {type === "income" ? "+" : "-"} {formatAmount(Math.abs(numericAmount) || 0, user?.currency)}
            </span>

            {type === "income" ? (
              <LuTrendingUp />
            ) : (
              <LuTrendingDown />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default TransactionInfoCard;