import { Suspense, lazy } from "react";
import {
  createBrowserRouter,
  RouterProvider,
  Navigate,
  Outlet,
} from "react-router-dom";
import UserProvider from "./context/UserProvider";
import { ThemeProvider } from "./context/ThemeContext";
import { SmoothScrollProvider } from "./context/SmoothScrollContext";
import ErrorBoundary, { ErrorFallbackView } from "./components/common/ErrorBoundary";
import ProtectedRoute from "./components/layouts/ProtectedRoute";
import PublicOnlyRoute from "./components/layouts/PublicOnlyRoute";
import { API_BASE_URL_ERROR, BASE_URL } from "./utils/apiPaths";

const Login = lazy(() => import("./pages/Auth/Login"));
const SingUp = lazy(() => import("./pages/Auth/SingUp"));
const Home = lazy(() => import("./pages/Dashboard/Home"));
const Income = lazy(() => import("./pages/Dashboard/Income"));
const Expense = lazy(() => import("./pages/Dashboard/Expense"));
const RecurringExpenses = lazy(() => import("./pages/Dashboard/RecurringExpenses"));
const AIInsights = lazy(() => import("./pages/Dashboard/AIInsights"));
const Budgets = lazy(() => import("./pages/Dashboard/Budgets"));
const ProfileSettings = lazy(() => import("./pages/Dashboard/ProfileSettings"));
const NotFound = lazy(() => import("./pages/NotFound"));

const RouteLoadingFallback = () => (
  <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex items-center justify-center p-6">
    <div
      aria-busy="true"
      aria-label="Loading page"
      className="flex flex-col items-center gap-3 text-center"
    >
      <div className="w-9 h-9 rounded-full border-3 border-purple-200 dark:border-purple-500/30 border-t-primary animate-spin motion-reduce:animate-none" />
      <p className="text-xs font-medium text-gray-500 dark:text-slate-400">
        Loading...
      </p>
    </div>
  </div>
);

const SuspenseOutlet = () => (
  <Suspense fallback={<RouteLoadingFallback />}>
    <Outlet />
  </Suspense>
);

const hasStoredToken = () => {
  try {
    return Boolean(localStorage.getItem("token")?.trim());
  } catch {
    return false;
  }
};

const Root = () => {
  return hasStoredToken() ? (
    <Navigate to="/dashboard" replace />
  ) : (
    <Navigate to="/login" replace />
  );
};

const router = createBrowserRouter([
  {
    element: <SuspenseOutlet />,
    errorElement: <ErrorFallbackView />,
    children: [
      { path: "/", element: <Root /> },
      { path: "/signup", element: <Navigate to="/singUp" replace /> },
      {
        element: <PublicOnlyRoute />,
        children: [
          { path: "/login", element: <Login /> },
          { path: "/singUp", element: <SingUp /> },
        ],
      },
      {
        element: <ProtectedRoute />,
        children: [
          { path: "/dashboard", element: <Home /> },
          { path: "/income", element: <Income /> },
          { path: "/expense", element: <Expense /> },
          { path: "/recurring-expenses", element: <RecurringExpenses /> },
          { path: "/ai-insights", element: <AIInsights /> },
          { path: "/budgets", element: <Budgets /> },
          { path: "/settings", element: <ProfileSettings /> },
        ],
      },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

const App = () => {
  return (
    <ThemeProvider>
      <ErrorBoundary>
        {API_BASE_URL_ERROR || !BASE_URL ? (
          <ErrorFallbackView
            title="Service Configuration Error"
            description={
              API_BASE_URL_ERROR ||
              "The application API origin is not configured properly."
            }
          />
        ) : (
          <UserProvider>
            <SmoothScrollProvider>
              <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)]">
                <RouterProvider router={router} />
              </div>
            </SmoothScrollProvider>
          </UserProvider>
        )}
      </ErrorBoundary>
    </ThemeProvider>
  );
};

export default App;
