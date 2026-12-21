import { Link } from "react-router-dom";
import { LuCompass, LuArrowLeft } from "react-icons/lu";

const hasStoredToken = () => {
  try {
    return Boolean(localStorage.getItem("token")?.trim());
  } catch {
    return false;
  }
};

const NotFound = () => {
  const hasToken = hasStoredToken();

  const targetPath = hasToken ? "/dashboard" : "/login";
  const targetLabel = hasToken ? "Return to Dashboard" : "Go to Login";

  return (
    <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex flex-col">
      <header className="flex items-center bg-white dark:bg-[#141224] border-b border-gray-200/50 dark:border-slate-800/80 py-4 px-7">
        <span className="text-lg font-semibold text-black dark:text-white">
          Expense Tracker
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-md card text-center space-y-5">
          <div className="icon-badge icon-badge--purple w-14 h-14 rounded-2xl text-primary dark:text-purple-300 text-2xl mx-auto">
            <LuCompass aria-hidden="true" />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-purple-700 dark:text-purple-300">
              404 • Page Not Found
            </p>
            <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
              We couldn&apos;t find that page
            </h1>
            <p className="text-sm text-gray-600 dark:text-slate-300 leading-relaxed">
              The address you opened doesn&apos;t match an active page in Expense
              Tracker.
            </p>
          </div>

          <div className="pt-1 flex justify-center">
            <Link
              to={targetPath}
              className="inline-flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <LuArrowLeft className="text-sm" aria-hidden="true" />
              <span>{targetLabel}</span>
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
};

export default NotFound;
