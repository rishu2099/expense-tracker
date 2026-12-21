import { useContext, useEffect } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { LuLogOut, LuRefreshCw, LuShieldAlert, LuWifiOff } from "react-icons/lu";
import { UserContext } from "../../context/UserContext";
import { API_BASE_URL_ERROR, BASE_URL } from "../../utils/apiPaths";
import { ErrorFallbackView } from "../common/ErrorBoundary";

const hasStoredToken = () => {
  try {
    const raw = localStorage.getItem("token");
    return typeof raw === "string" && raw.trim().length > 0;
  } catch {
    return false;
  }
};

const ProtectedRoute = () => {
  const { user, authStatus, authError, clearUser, retryAuth, ensureUserAuth } =
    useContext(UserContext);

  const tokenPresent = hasStoredToken();

  useEffect(() => {
    if (tokenPresent && !user && authStatus === "unauthenticated") {
      ensureUserAuth();
    }
  }, [tokenPresent, user, authStatus, ensureUserAuth]);

  if (API_BASE_URL_ERROR || !BASE_URL) {
    return (
      <ErrorFallbackView
        title="Service Configuration Error"
        description={
          API_BASE_URL_ERROR ||
          "The application API origin is not configured properly."
        }
      />
    );
  }

  if (!tokenPresent || authStatus === "unauthenticated") {
    return <Navigate to="/login" replace />;
  }

  if (authStatus === "error") {
    const isForbidden = authError?.type === "forbidden";

    const handleBackToLogin = () => {
      try {
        localStorage.removeItem("token");
      } catch {
        // ignore storage errors
      }
      clearUser();
    };

    return (
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex flex-col">
        <header className="flex items-center bg-white dark:bg-[#141224] border-b border-gray-200/50 dark:border-slate-800/80 py-4 px-7">
          <span className="text-lg font-semibold text-black dark:text-white">
            Expense Tracker
          </span>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md card text-center space-y-5">
            <div
              className={`icon-badge w-14 h-14 rounded-2xl text-2xl mx-auto ${
                isForbidden
                  ? "icon-badge--rose text-rose-600 dark:text-rose-400"
                  : "icon-badge--amber text-amber-600 dark:text-amber-400"
              }`}
            >
              {isForbidden ? (
                <LuShieldAlert aria-hidden="true" />
              ) : (
                <LuWifiOff aria-hidden="true" />
              )}
            </div>

            <div className="space-y-2">
              <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
                {isForbidden
                  ? "Session Access Restricted"
                  : "Unable to Verify Session"}
              </h1>
              <p
                role="alert"
                className="text-sm text-gray-600 dark:text-slate-300 leading-relaxed"
              >
                {authError?.message ||
                  "We could not verify your session right now. Please try again."}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => retryAuth()}
                className="inline-flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-5 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <LuRefreshCw className="text-sm" aria-hidden="true" />
                <span>Retry</span>
              </button>

              <button
                type="button"
                onClick={handleBackToLogin}
                className="card-btn py-2.5"
              >
                <LuLogOut className="text-sm" aria-hidden="true" />
                <span>Sign In Again</span>
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  if (authStatus === "initializing" || !user) {
    return (
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex flex-col">
        <header className="flex items-center bg-white dark:bg-[#141224] border-b border-gray-200/50 dark:border-slate-800/80 py-4 px-7">
          <span className="text-lg font-semibold text-black dark:text-white">
            Expense Tracker
          </span>
        </header>

        <main
          aria-busy="true"
          aria-label="Loading workspace"
          className="flex-1 flex items-center justify-center p-6"
        >
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="w-10 h-10 rounded-full border-3 border-purple-200 dark:border-purple-500/30 border-t-primary animate-spin motion-reduce:animate-none" />
            <h1 className="text-sm font-medium text-gray-600 dark:text-slate-300">
              Loading your workspace...
            </h1>
          </div>
        </main>
      </div>
    );
  }

  return <Outlet />;
};

export default ProtectedRoute;
