import { Component } from "react";
import { LuTriangleAlert, LuRefreshCw, LuArrowLeft } from "react-icons/lu";

const getSafeRecoveryTarget = () => {
  try {
    return localStorage.getItem("token") ? "/dashboard" : "/login";
  } catch {
    return "/login";
  }
};

export const ErrorFallbackView = ({
  title = "Something went wrong",
  description = "An unexpected display error occurred. Your financial records are safe. You can return to a safe page or reload the application.",
  onReset,
}) => {
  const recoveryPath = getSafeRecoveryTarget();
  const recoveryLabel =
    recoveryPath === "/dashboard" ? "Back to Dashboard" : "Go to Login";

  const handleNavigateSafe = () => {
    onReset?.();
    if (typeof window !== "undefined") {
      if (window.location.pathname !== recoveryPath) {
        window.location.assign(recoveryPath);
      } else {
        window.location.reload();
      }
    }
  };

  const handleReload = () => {
    onReset?.();
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg-page)] text-[var(--text-primary)] flex items-center justify-center p-6">
      <main className="w-full max-w-md card text-center space-y-5">
        <div className="icon-badge icon-badge--rose w-14 h-14 rounded-2xl text-rose-600 dark:text-rose-400 text-2xl mx-auto">
          <LuTriangleAlert aria-hidden="true" />
        </div>

        <div className="space-y-2">
          <h1 className="text-xl font-semibold text-gray-900 dark:text-white">
            {title}
          </h1>
          <p className="text-sm text-gray-600 dark:text-slate-300 leading-relaxed">
            {description}
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <button
            type="button"
            onClick={handleNavigateSafe}
            className="inline-flex items-center gap-2 bg-[#7143e8] hover:bg-[#5f34d6] text-white text-xs font-medium px-4 py-2.5 rounded-lg cursor-pointer transition-colors motion-reduce:transition-none shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <LuArrowLeft className="text-sm" aria-hidden="true" />
            <span>{recoveryLabel}</span>
          </button>

          <button
            type="button"
            onClick={handleReload}
            className="card-btn py-2.5"
          >
            <LuRefreshCw className="text-sm" aria-hidden="true" />
            <span>Reload</span>
          </button>
        </div>
      </main>
    </div>
  );
};

class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
    this.resetError = this.resetError.bind(this);
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Intentionally suppress raw stack/path leakage in production UI
  }

  resetError() {
    this.setState({ hasError: false });
  }

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <ErrorFallbackView
          title={this.props.title}
          description={this.props.description}
          onReset={this.resetError}
        />
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
