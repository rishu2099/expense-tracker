import { useContext } from "react";
import { Navigate, Outlet } from "react-router-dom";
import { UserContext } from "../../context/UserContext";

const hasStoredToken = () => {
  try {
    const raw = localStorage.getItem("token");
    return typeof raw === "string" && raw.trim().length > 0;
  } catch {
    return false;
  }
};

const PublicOnlyRoute = () => {
  const { user, authStatus } = useContext(UserContext);
  const tokenPresent = hasStoredToken();

  if (tokenPresent && authStatus === "authenticated" && user) {
    return <Navigate to="/dashboard" replace />;
  }

  if (tokenPresent && authStatus === "initializing") {
    return (
      <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex items-center justify-center p-6">
        <div
          aria-busy="true"
          aria-label="Checking session"
          className="flex flex-col items-center gap-3 text-center"
        >
          <div className="w-9 h-9 rounded-full border-3 border-purple-200 dark:border-purple-500/30 border-t-primary animate-spin motion-reduce:animate-none" />
          <p className="text-xs font-medium text-gray-500 dark:text-slate-400">
            Checking session...
          </p>
        </div>
      </div>
    );
  }

  return <Outlet />;
};

export default PublicOnlyRoute;
