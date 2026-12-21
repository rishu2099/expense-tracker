import {
  LuLayoutDashboard,
  LuHandCoins,
  LuWalletMinimal,
  LuRepeat,
  LuLogOut,
  LuSparkles,
  LuPiggyBank,
} from "react-icons/lu";

export const SIDE_MENU_DATA = [
  {
    id: "01",
    label: "Dashboard",
    icon: LuLayoutDashboard,
    path: "/dashboard",
  },
  {
    id: "02",
    label: "Income",
    icon: LuWalletMinimal,
    path: "/income",
  },
  {
    id: "03",
    label: "Expense",
    icon: LuHandCoins,
    path: "/expense",
  },
  {
    id: "04",
    label: "Recurring Expenses",
    icon: LuRepeat,
    path: "/recurring-expenses",
  },
  {
    id: "05",
    label: "AI Insights",
    icon: LuSparkles,
    path: "/ai-insights",
  },
  {
    id: "06",
    label: "Budgets",
    icon: LuPiggyBank,
    path: "/budgets",
  },
  {
    id: "07",
    label: "Logout",
    icon: LuLogOut,
    path: "logout",
  },
];

export const CURRENCY_OPTIONS = [
  {
    code: "USD",
    name: "US Dollar",
    symbol: "$",
    label: "USD — US Dollar ($)",
  },
  {
    code: "INR",
    name: "Indian Rupee",
    symbol: "₹",
    label: "INR — Indian Rupee (₹)",
  },
  {
    code: "EUR",
    name: "Euro",
    symbol: "€",
    label: "EUR — Euro (€)",
  },
  {
    code: "GBP",
    name: "British Pound",
    symbol: "£",
    label: "GBP — British Pound (£)",
  },
  {
    code: "CAD",
    name: "Canadian Dollar",
    symbol: "$",
    label: "CAD — Canadian Dollar ($)",
  },
  {
    code: "AUD",
    name: "Australian Dollar",
    symbol: "$",
    label: "AUD — Australian Dollar ($)",
  },
  {
    code: "JPY",
    name: "Japanese Yen",
    symbol: "¥",
    label: "JPY — Japanese Yen (¥)",
  },
  {
    code: "AED",
    name: "UAE Dirham",
    symbol: "AED",
    label: "AED — UAE Dirham (AED)",
  },
  {
    code: "SGD",
    name: "Singapore Dollar",
    symbol: "$",
    label: "SGD — Singapore Dollar ($)",
  },
  {
    code: "CHF",
    name: "Swiss Franc",
    symbol: "CHF",
    label: "CHF — Swiss Franc (CHF)",
  },
];
