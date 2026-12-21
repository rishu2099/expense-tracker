import { Toaster } from "react-hot-toast";
import { useTheme } from "../../context/ThemeContext";

const ThemedToaster = () => {
  const { isDark } = useTheme();

  return (
    <Toaster
      position="bottom-right"
      containerStyle={{ zIndex: 9999 }}
      toastOptions={{
        duration: 3500,
        ariaProps: {
          role: "status",
          "aria-live": "polite",
        },
        style: {
          background: isDark ? "#1b1830" : "#ffffff",
          color: isDark ? "#f8fafc" : "#0f172a",
          border: isDark
            ? "1px solid rgba(135, 92, 245, 0.28)"
            : "1px solid rgba(135, 92, 245, 0.2)",
          boxShadow: isDark
            ? "0 12px 28px -6px rgba(0, 0, 0, 0.55)"
            : "0 12px 28px -6px rgba(15, 23, 42, 0.12)",
          borderRadius: "12px",
          padding: "10px 14px",
          fontSize: "13px",
          maxWidth: "420px",
        },
        success: {
          duration: 3000,
          iconTheme: {
            primary: "#10b981",
            secondary: isDark ? "#1b1830" : "#ffffff",
          },
        },
        error: {
          duration: 4500,
          iconTheme: {
            primary: "#ef4444",
            secondary: isDark ? "#1b1830" : "#ffffff",
          },
        },
      }}
    />
  );
};

export default ThemedToaster;
