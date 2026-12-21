const EmptyState = ({
  icon,
  title,
  description,
  actionLabel,
  onAction,
  actionIcon,
  compact = false,
  className = "",
}) => {
  return (
    <div
      className={`flex flex-col items-center justify-center text-center ${
        compact ? "py-8 px-4" : "py-10 px-4"
      } ${className}`}
    >
      {icon && (
        <div
          className={`icon-badge icon-badge--purple mx-auto rounded-2xl text-primary dark:text-purple-300 shrink-0 ${
            compact ? "w-11 h-11 text-xl" : "w-13 h-13 text-2xl"
          }`}
        >
          {icon}
        </div>
      )}

      <p
        className={`font-semibold text-gray-900 dark:text-white ${
          icon ? (compact ? "mt-3" : "mt-4") : ""
        } ${compact ? "text-sm" : "text-base"}`}
      >
        {title}
      </p>

      {description && (
        <p
          className={`text-xs text-gray-500 dark:text-slate-400 mt-1 max-w-sm mx-auto leading-relaxed`}
        >
          {description}
        </p>
      )}

      {actionLabel && onAction && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={onAction}
            className="inline-flex items-center gap-1.5 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2 rounded-xl cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            {actionIcon}
            <span>{actionLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
};

export default EmptyState;
