const crypto = require("crypto");
const { Types } = require("mongoose");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const AIInsight = require("../models/AIInsight");
const {
  syncDueRecurringExpensesBestEffort,
} = require("./recurringExpenseService");

/**
 * In-memory in-flight request tracker for concurrent request deduplication.
 * Maps userId (string) -> Promise<Object>.
 * Note: This deduplication is per-process (Node.js runtime).
 * In a multi-instance or clustered environment, distributed locking (e.g. via Redis
 * or MongoDB lock leases) would be required to coordinate across separate processes.
 */
const inFlightRequests = new Map();

/**
 * Calculates authoritative financial statistics and anomalies for an authenticated user using MongoDB aggregations.
 * @param {string|Types.ObjectId} userId
 * @param {string} currency
 * @returns {Promise<Object>} Aggregated metrics and SHA-256 data signature
 */
const calculateFinancialSnapshot = async (userId, currency = "USD") => {
  const userObjectId = new Types.ObjectId(String(userId));

  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();

  // Strict calendar-month boundaries with both lower and upper bounds
  const currentMonthStart = new Date(currentYear, currentMonth, 1, 0, 0, 0, 0);
  const currentMonthEnd = new Date(
    currentYear,
    currentMonth + 1,
    0,
    23,
    59,
    59,
    999
  );

  const prevMonthStart = new Date(currentYear, currentMonth - 1, 1, 0, 0, 0, 0);
  const prevMonthEnd = new Date(currentYear, currentMonth, 0, 23, 59, 59, 999);

  // 1. Lifetime Total Income aggregation with latest date and latest update timestamps
  const incomeAgg = await Income.aggregate([
    { $match: { userId: userObjectId } },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
        latestDate: { $max: "$date" },
        latestUpdate: { $max: "$updatedAt" },
      },
    },
  ]);

  // 2. Lifetime Total Expense aggregation with latest date and latest update timestamps
  const expenseAgg = await Expense.aggregate([
    { $match: { userId: userObjectId } },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
        latestDate: { $max: "$date" },
        latestUpdate: { $max: "$updatedAt" },
      },
    },
  ]);

  // 3. Current Month Income aggregation (strictly bounded, excludes future transactions)
  const currentMonthIncomeAgg = await Income.aggregate([
    {
      $match: {
        userId: userObjectId,
        date: { $gte: currentMonthStart, $lte: currentMonthEnd },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
  ]);

  // 4. Current Month Expense aggregation (strictly bounded, excludes future transactions)
  const currentMonthExpenseAgg = await Expense.aggregate([
    {
      $match: {
        userId: userObjectId,
        date: { $gte: currentMonthStart, $lte: currentMonthEnd },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
  ]);

  // 5. Previous Month Income aggregation
  const prevMonthIncomeAgg = await Income.aggregate([
    {
      $match: {
        userId: userObjectId,
        date: { $gte: prevMonthStart, $lte: prevMonthEnd },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
  ]);

  // 6. Previous Month Expense aggregation
  const prevMonthExpenseAgg = await Expense.aggregate([
    {
      $match: {
        userId: userObjectId,
        date: { $gte: prevMonthStart, $lte: prevMonthEnd },
      },
    },
    {
      $group: {
        _id: null,
        total: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
  ]);

  // 7. Category-wise Expenses (Lifetime breakdown sorted descending)
  const categoryAgg = await Expense.aggregate([
    { $match: { userId: userObjectId } },
    {
      $group: {
        _id: "$category",
        totalAmount: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
    { $sort: { totalAmount: -1 } },
  ]);

  // 8. Category Statistics for Anomaly Detection (count, sum, sum of squares)
  const categoryStatsAgg = await Expense.aggregate([
    { $match: { userId: userObjectId } },
    {
      $group: {
        _id: "$category",
        count: { $sum: 1 },
        totalAmount: { $sum: "$amount" },
        totalAmountSq: { $sum: { $multiply: ["$amount", "$amount"] } },
      },
    },
  ]);

  const categoryStats = {};
  categoryStatsAgg.forEach((stat) => {
    categoryStats[stat._id] = {
      count: stat.count,
      totalAmount: stat.totalAmount,
      totalAmountSq: stat.totalAmountSq,
    };
  });

  // 9. Deterministic Unusual Expense Anomaly Detection
  // Evaluates candidate expenses against historical category baselines EXCLUDING the candidate itself
  // Requires at least 3 historical transactions in that category (excluding candidate)
  const candidateExpenses = await Expense.find({ userId: userObjectId })
    .sort({ date: -1 })
    .limit(100)
    .select("category amount date icon");

  const unusualExpenses = [];
  for (const exp of candidateExpenses) {
    const stats = categoryStats[exp.category];
    if (!stats) continue;

    // Historical count strictly excluding the candidate
    const nHist = stats.count - 1;
    // Must have at least 3 historical records in this category (excluding candidate)
    if (nHist < 3) continue;

    // Historical sum and sum of squares strictly excluding candidate's values
    const sumHist = stats.totalAmount - exp.amount;
    const sumSqHist = stats.totalAmountSq - exp.amount * exp.amount;

    // Guard against floating point rounding issues
    const meanHist = sumHist / nHist;
    const varianceNumerator = sumSqHist - (sumHist * sumHist) / nHist;
    const varianceHist =
      varianceNumerator > 0 ? varianceNumerator / (nHist - 1) : 0;
    const stdDevHist = Math.sqrt(Math.max(0, varianceHist));

    // Threshold: at least 2.0x historical category mean OR 2 standard deviations above historical mean,
    // plus a minimum absolute difference of 20 units
    const statisticalThreshold = Math.max(
      meanHist * 2.0,
      meanHist + 2 * stdDevHist
    );
    if (exp.amount >= statisticalThreshold && exp.amount - meanHist >= 20) {
      unusualExpenses.push({
        category: exp.category,
        amount: exp.amount,
        date: exp.date,
        categoryAvg: Number(meanHist.toFixed(2)),
        ratio: Number((exp.amount / meanHist).toFixed(1)),
      });
    }
    // Limit to top 3 most significant anomalies
    if (unusualExpenses.length >= 3) break;
  }

  // --- Authoritative Metric Calculations ---
  const totalIncome = incomeAgg[0]?.total || 0;
  const totalIncomeCount = incomeAgg[0]?.count || 0;
  const latestIncomeDate = incomeAgg[0]?.latestDate || null;
  const latestIncomeUpdate = incomeAgg[0]?.latestUpdate
    ? new Date(incomeAgg[0].latestUpdate).getTime()
    : 0;

  const totalExpenses = expenseAgg[0]?.total || 0;
  const totalExpenseCount = expenseAgg[0]?.count || 0;
  const latestExpenseDate = expenseAgg[0]?.latestDate || null;
  const latestExpenseUpdate = expenseAgg[0]?.latestUpdate
    ? new Date(expenseAgg[0].latestUpdate).getTime()
    : 0;

  const currentMonthIncome = currentMonthIncomeAgg[0]?.total || 0;
  const currentMonthIncomeCount = currentMonthIncomeAgg[0]?.count || 0;

  const currentMonthExpenses = currentMonthExpenseAgg[0]?.total || 0;
  const currentMonthExpenseCount = currentMonthExpenseAgg[0]?.count || 0;

  const currentMonthNetBalance = currentMonthIncome - currentMonthExpenses;
  const currentMonthSavingsRate =
    currentMonthIncome > 0
      ? Number(
        (
          ((currentMonthIncome - currentMonthExpenses) / currentMonthIncome) *
          100
        ).toFixed(1)
      )
      : null;

  const previousMonthIncome = prevMonthIncomeAgg[0]?.total || 0;
  const previousMonthIncomeCount = prevMonthIncomeAgg[0]?.count || 0;

  const previousMonthExpenses = prevMonthExpenseAgg[0]?.total || 0;
  const previousMonthExpenseCount = prevMonthExpenseAgg[0]?.count || 0;

  const previousMonthNetBalance = previousMonthIncome - previousMonthExpenses;

  // Month-over-month percentage change (handled safely without division by zero)
  let monthOverMonthExpenseChange = null;
  if (previousMonthExpenses > 0) {
    monthOverMonthExpenseChange = Number(
      (
        ((currentMonthExpenses - previousMonthExpenses) /
          previousMonthExpenses) *
        100
      ).toFixed(1)
    );
  }

  // Lifetime / all-time remaining balance and savings rate
  const remainingBalance = totalIncome - totalExpenses;
  const savingsRate =
    totalIncome > 0
      ? Number((((totalIncome - totalExpenses) / totalIncome) * 100).toFixed(1))
      : null;

  // Format category breakdown with percentages
  const categoryBreakdown = categoryAgg.map((item) => ({
    category: item._id || "Other",
    totalAmount: item.totalAmount,
    count: item.count,
    percentage:
      totalExpenses > 0
        ? Number(((item.totalAmount / totalExpenses) * 100).toFixed(1))
        : 0,
  }));

  const topCategories = categoryBreakdown.slice(0, 5);

  // Canonical category signature sorted alphabetically by category name
  const categorySignature = categoryAgg
    .slice()
    .sort((a, b) => String(a._id).localeCompare(String(b._id)))
    .map((c) => `${c._id}:${c.totalAmount}:${c.count}`)
    .join("|");

  // Deterministic SHA-256 data signature incorporating currency, counts, totals,
  // current & previous monthly figures, category distributions, and updatedAt timestamps
  const signaturePayload = [
    currency,
    totalIncomeCount,
    totalExpenseCount,
    totalIncome,
    totalExpenses,
    currentMonthIncome,
    currentMonthExpenses,
    previousMonthIncome,
    previousMonthExpenses,
    monthOverMonthExpenseChange !== null ? monthOverMonthExpenseChange : "none",
    latestIncomeUpdate,
    latestExpenseUpdate,
    latestIncomeDate ? new Date(latestIncomeDate).getTime() : 0,
    latestExpenseDate ? new Date(latestExpenseDate).getTime() : 0,
    categorySignature,
  ].join("::");

  const dataHash = crypto
    .createHash("sha256")
    .update(signaturePayload)
    .digest("hex");

  return {
    // Current Calendar Month
    currentMonthIncome,
    currentMonthIncomeCount,
    currentMonthExpenses,
    currentMonthExpenseCount,
    currentMonthNetBalance,
    currentMonthSavingsRate,

    // Previous Calendar Month
    previousMonthIncome,
    previousMonthIncomeCount,
    previousMonthExpenses,
    previousMonthExpenseCount,
    previousMonthNetBalance,

    // Month-over-Month Dynamics
    monthOverMonthExpenseChange,

    // All-time (Lifetime) Totals
    totalIncome,
    totalExpenses,
    remainingBalance,
    savingsRate,

    // Category Breakdown & Statistical Anomalies
    categoryBreakdown,
    topCategories,
    unusualExpenses,

    // Counts & Metadata
    totalTransactions: totalIncomeCount + totalExpenseCount,
    expenseCount: totalExpenseCount,
    incomeCount: totalIncomeCount,
    currency,
    dataHash,
  };
};

/**
 * Builds an anonymized prompt for Google Gemini containing only financial statistics.
 * No user names, emails, passwords, or raw transaction logs are included.
 */
const buildGeminiPrompt = (snapshot) => {
  return `You are a financial analysis assistant for a personal finance tracker.
Analyze the following authoritative aggregated financial metrics for a user and produce structured insights.

User Selected Currency: ${snapshot.currency}

--- CURRENT CALENDAR MONTH METRICS ---
- Current Month Income: ${snapshot.currentMonthIncome} ${snapshot.currency} (${snapshot.currentMonthIncomeCount} records)
- Current Month Expenses: ${snapshot.currentMonthExpenses} ${snapshot.currency} (${snapshot.currentMonthExpenseCount} records)
- Current Month Net Cash Flow: ${snapshot.currentMonthNetBalance} ${snapshot.currency}
- Current Month Savings Rate: ${snapshot.currentMonthSavingsRate !== null
      ? `${snapshot.currentMonthSavingsRate}%`
      : snapshot.currentMonthIncome === 0 && snapshot.currentMonthExpenses > 0
        ? "Deficit (Zero Income recorded this month)"
        : "N/A"
    }

--- PREVIOUS CALENDAR MONTH METRICS ---
- Previous Month Income: ${snapshot.previousMonthIncome} ${snapshot.currency} (${snapshot.previousMonthIncomeCount} records)
- Previous Month Expenses: ${snapshot.previousMonthExpenses} ${snapshot.currency} (${snapshot.previousMonthExpenseCount} records)
- Previous Month Net Cash Flow: ${snapshot.previousMonthNetBalance} ${snapshot.currency}
- Month-over-Month Expense Change: ${snapshot.monthOverMonthExpenseChange !== null
      ? `${snapshot.monthOverMonthExpenseChange > 0 ? "+" : ""}${snapshot.monthOverMonthExpenseChange}%`
      : "Insufficient previous month data"
    }

--- ALL-TIME (LIFETIME) OVERVIEW ---
- Lifetime Total Income: ${snapshot.totalIncome} ${snapshot.currency} (${snapshot.incomeCount} records)
- Lifetime Total Expenses: ${snapshot.totalExpenses} ${snapshot.currency} (${snapshot.expenseCount} records)
- Lifetime Net Balance: ${snapshot.remainingBalance} ${snapshot.currency}
- Lifetime Overall Savings Rate: ${snapshot.savingsRate !== null
      ? `${snapshot.savingsRate}%`
      : snapshot.totalIncome === 0 && snapshot.totalExpenses > 0
        ? "Deficit (Zero Income)"
        : "N/A"
    }

--- CATEGORY BREAKDOWN (Sorted by highest spend) ---
${snapshot.categoryBreakdown.length > 0
      ? snapshot.categoryBreakdown
        .map(
          (c) =>
            `- ${c.category}: ${c.totalAmount} ${snapshot.currency} (${c.percentage}% of total expenses, ${c.count} transactions)`
        )
        .join("\n")
      : "No expense categories recorded."
    }

--- DETECTED UNUSUAL SPENDING ANOMALIES (Statistically computed by backend) ---
${snapshot.unusualExpenses.length === 0
      ? "None detected. You MUST return an empty array [] for unusualSpending."
      : snapshot.unusualExpenses
        .map(
          (u) =>
            `- Category: "${u.category}", Amount: ${u.amount} ${snapshot.currency} (Category baseline average: ${u.categoryAvg} ${snapshot.currency}, ${u.ratio}x baseline on ${new Date(u.date).toISOString().split("T")[0]})`
        )
        .join("\n")
    }

STRICT INSTRUCTIONS:
1. Ground all explanations strictly in the calculated numbers provided above. Never invent, alter, or hallucinate figures.
2. In monthlySummary, focus primarily on the CURRENT CALENDAR MONTH figures (${snapshot.currentMonthExpenses} ${snapshot.currency} spent, ${snapshot.currentMonthIncome} ${snapshot.currency} earned). Do not confuse current month spending with lifetime totals.
3. If current month income is zero, honestly state that no income was recorded this month and report the net deficit.
4. For unusualSpending, only report the mathematically detected anomalies listed above. If "None detected" is indicated, return an empty array [].
5. For each detected anomaly in unusualSpending, use the provided category and amount, and explain the note concisely. Do not invent merchant names or store items.
6. In savingRecommendations, provide 2-3 practical, realistic recommendations grounded in the user's highest spending categories.
7. Do NOT invent a "Financial Health Score" or give investment/speculative advice.
8. Refer to all amounts in the user's currency (${snapshot.currency}).`;
};

const GEMINI_PRIMARY_MODEL = "gemini-3.8-flash";
const GEMINI_SECONDARY_MODEL = "gemini-3.5-flash-lite";
const TOTAL_AI_DEADLINE_MS = 16000;
const PRIMARY_MAX_TIMEOUT_MS = 9000;
const MIN_FALLBACK_BUDGET_MS = 3000;

const GEMINI_PROVIDER_ERROR_NAMES = new Set([
  "ApiError",
  "APIError",
  "APIConnectionError",
  "APIConnectionTimeoutError",
  "BadRequestError",
  "AuthenticationError",
  "PermissionDeniedError",
  "NotFoundError",
  "ConflictError",
  "UnprocessableEntityError",
  "RateLimitError",
  "InternalServerError",
  "GoogleGenAiError",
  "CreateInteractionClientError",
  "CreateInteractionServerError",
]);

/**
 * Identifies upstream Gemini SDK/provider errors while ensuring internal JS
 * programming errors, missing API key errors, and MongoDB errors are never masked.
 */
const isGeminiProviderFailure = (err) => {
  if (!err || typeof err !== "object") return false;
  if (err.code === "MISSING_API_KEY") return false;
  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof RangeError ||
    err instanceof SyntaxError
  ) {
    return false;
  }

  const name = err.name || "";
  if (
    name === "MongoError" ||
    name === "MongoServerError" ||
    name === "MongooseError"
  ) {
    return false;
  }

  if (GEMINI_PROVIDER_ERROR_NAMES.has(name)) {
    return true;
  }

  const httpStatus = err.status ?? err.statusCode;
  if (typeof httpStatus === "number" && httpStatus >= 400 && httpStatus < 600) {
    return true;
  }

  return false;
};

/**
 * Determines whether a primary Gemini failure is eligible for secondary model fallback.
 * Triggers fallback ONLY for transient HTTP 502, 503, 504 and genuine timeout errors.
 */
const isFallbackEligibleError = (err) => {
  if (!err || typeof err !== "object") return false;
  if (
    err.code === "MISSING_API_KEY" ||
    err.code === "INVALID_AI_RESPONSE" ||
    err.code === "RATE_LIMIT"
  ) {
    return false;
  }

  if (
    err instanceof TypeError ||
    err instanceof ReferenceError ||
    err instanceof RangeError ||
    err instanceof SyntaxError
  ) {
    return false;
  }

  const name = err.name || "";
  if (
    name === "MongoError" ||
    name === "MongoServerError" ||
    name === "MongooseError"
  ) {
    return false;
  }

  const httpStatus = err.status ?? err.statusCode;
  if (
    httpStatus === 400 ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    httpStatus === 404 ||
    httpStatus === 429
  ) {
    return false;
  }

  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return true;
  }

  if (
    err.code === "GEMINI_TIMEOUT" ||
    err.code === "UNAVAILABLE" ||
    err.code === "ABORT_ERR" ||
    name === "TimeoutError" ||
    name === "AbortError" ||
    name === "APIConnectionTimeoutError" ||
    err.message?.includes("timed out") ||
    err.message?.includes("aborted")
  ) {
    return true;
  }

  return false;
};

/**
 * Sanitizes error messages to guarantee API keys, bearer tokens, or credentials
 * are never written to backend logs.
 */
const sanitizeGeminiErrorMessage = (message) => {
  if (!message) return "Unknown Gemini error";
  return String(message)
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED_API_KEY]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/([?&]key=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
};

/**
 * Logs structured Gemini failure metadata safely without exposing secrets or user financial data.
 */
const logGeminiFailure = (stage, err, extra = {}) => {
  const payload = {
    stage,
    name: err?.name || "Error",
    httpStatus: err?.status ?? err?.statusCode ?? null,
    code: err?.code || err?.error?.status || err?.error?.code || null,
    message: sanitizeGeminiErrorMessage(err?.message),
    ...extra,
  };
  console.error("[Gemini AI Error]", JSON.stringify(payload));
};

/**
 * Extracts text output from a completed Interactions API response using
 * the SDK's primary output_text property or documented steps[].content fallback.
 */
const extractInteractionOutputText = (interaction) => {
  if (typeof interaction?.output_text === "string" && interaction.output_text.trim()) {
    return interaction.output_text;
  }

  if (!Array.isArray(interaction?.steps)) {
    return "";
  }

  const textParts = [];
  for (let i = interaction.steps.length - 1; i >= 0; i--) {
    const step = interaction.steps[i];
    if (step?.type === "user_input") break;
    if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;

    for (const item of step.content) {
      if (item?.type === "text" && typeof item.text === "string") {
        textParts.push(item.text);
      }
    }
    if (textParts.length > 0) break;
  }

  return textParts.join("");
};

/**
 * Invokes a single Gemini model via the Interactions API (or models.generateContent fallback)
 * and enforces strict response status, error inspection, output extraction, and JSON validation.
 */
const invokeGeminiModel = async ({
  ai,
  model,
  prompt,
  jsonSchema,
  timeoutMs,
}) => {
  const abortSignal = AbortSignal.timeout(timeoutMs);
  let interactionStatus = null;

  try {
    let responseText = "";

    // Use official Interactions API if supported by SDK, otherwise fallback to models.generateContent
    if (ai.interactions && typeof ai.interactions.create === "function") {
      const interaction = await ai.interactions.create(
        {
          model,
          input: prompt,
          response_format: jsonSchema,
          generation_config: {
            thinking_level: "low",
          },
        },
        {
          signal: abortSignal,
          timeout_ms: timeoutMs,
          retries: { strategy: "none" },
          retry_codes: [],
        }
      );

      interactionStatus = interaction?.status || null;

      if (!interaction || typeof interaction !== "object") {
        const invalidError = new Error(
          "Gemini returned an invalid interaction object."
        );
        invalidError.code = "INVALID_AI_RESPONSE";
        throw invalidError;
      }

      const interactionErrorSummary =
        Array.isArray(interaction.errors) && interaction.errors.length > 0
          ? interaction.errors
            .map((e) => [e?.code, e?.message].filter(Boolean).join(": "))
            .filter(Boolean)
            .join("; ")
          : "";

      if (interaction.status && interaction.status !== "completed") {
        const statusError = new Error(
          `Gemini interaction did not complete (status: ${interaction.status})${interactionErrorSummary ? ` - ${interactionErrorSummary}` : ""
          }`
        );
        statusError.code = "INVALID_AI_RESPONSE";
        throw statusError;
      }

      responseText = extractInteractionOutputText(interaction);

      if (!responseText.trim() && interactionErrorSummary) {
        const errDetail = new Error(
          `Gemini returned empty output with errors: ${interactionErrorSummary}`
        );
        errDetail.code = "INVALID_AI_RESPONSE";
        throw errDetail;
      }
    } else {
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          abortSignal,
          responseMimeType: "application/json",
          responseSchema: jsonSchema,
          httpOptions: {
            timeout: timeoutMs,
            retryOptions: {
              attempts: 1,
              httpStatusCodes: [],
            },
          },
        },
      });
      responseText =
        typeof response.text === "function" ? response.text() : response.text;
    }

    if (typeof responseText !== "string" || !responseText.trim()) {
      const emptyError = new Error("Gemini returned an empty response.");
      emptyError.code = "INVALID_AI_RESPONSE";
      throw emptyError;
    }

    let parsed;
    try {
      const cleaned = responseText
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```\s*$/i, "")
        .trim();
      parsed = JSON.parse(cleaned);
    } catch {
      const parseError = new Error(
        "Failed to parse structured JSON response from Gemini."
      );
      parseError.code = "INVALID_AI_RESPONSE";
      throw parseError;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const shapeError = new Error(
        "Gemini returned structured JSON with an unexpected root type."
      );
      shapeError.code = "INVALID_AI_RESPONSE";
      throw shapeError;
    }

    return parsed;
  } catch (err) {
    // Check if error is a rate limit / quota exhaustion (HTTP 429) first
    const isRateLimit =
      err.status === 429 ||
      err.statusCode === 429 ||
      err.code === "RATE_LIMIT" ||
      err.message?.includes("429") ||
      err.message?.includes("Rate limit") ||
      err.message?.includes("RESOURCE_EXHAUSTED") ||
      err.message?.includes("quota");

    if (isRateLimit) {
      const rateLimitError = new Error(
        "Gemini API rate limit reached. Quota is temporarily exhausted."
      );
      rateLimitError.status = 429;
      rateLimitError.code = "RATE_LIMIT";
      if (interactionStatus) {
        rateLimitError._interactionStatus = interactionStatus;
      }
      throw rateLimitError;
    }

    // Intercept client-side abort/timeout and translate to GEMINI_TIMEOUT (HTTP 504)
    if (
      abortSignal.aborted ||
      err.name === "AbortError" ||
      err.name === "TimeoutError" ||
      err.name === "APIConnectionTimeoutError" ||
      err.code === "ABORT_ERR" ||
      err.message?.includes("timed out") ||
      err.message?.includes("aborted")
    ) {
      const timeoutError = new Error(
        `Gemini AI request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
      );
      timeoutError.code = "GEMINI_TIMEOUT";
      timeoutError.status = 504;
      if (interactionStatus) {
        timeoutError._interactionStatus = interactionStatus;
      }
      throw timeoutError;
    }

    if (interactionStatus && err && typeof err === "object") {
      err._interactionStatus = interactionStatus;
    }
    throw err;
  }
};

/**
 * Generates structured AI insights using Google's official @google/genai SDK (Interactions API / models API)
 * with primary model gemini-3.8-flash and conditional fallback to gemini-3.5-flash-lite within a shared 16s budget.
 *
 * Note on SDK Limitation:
 * As documented in the official @google/genai SDK, AbortSignal is a client-side cancellation operation.
 * It immediately aborts the local HTTP fetch request and frees client resources, but once dispatched,
 * it does not guarantee cancellation of server-side generation on Google's infrastructure or prevent
 * applicable API token usage charges.
 */
const generateGeminiInsights = async (snapshot) => {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey || !apiKey.trim()) {
    const error = new Error(
      "GEMINI_API_KEY is not configured on the server. Please add your GEMINI_API_KEY to backend/.env."
    );
    error.code = "MISSING_API_KEY";
    throw error;
  }

  // Lazy-load official Google Gen AI SDK
  const { GoogleGenAI } = require("@google/genai");
  const ai = new GoogleGenAI({ apiKey: apiKey.trim() });

  const prompt = buildGeminiPrompt(snapshot);

  const jsonSchema = {
    type: "object",
    properties: {
      monthlySummary: {
        type: "string",
        description:
          "2-3 sentence summary of current calendar month spending, income, and cash flow status.",
      },
      spendingTrends: {
        type: "string",
        description:
          "Factual explanation of month-over-month trend and spending patterns.",
      },
      categoryObservations: {
        type: "array",
        items: {
          type: "object",
          properties: {
            category: { type: "string" },
            observation: { type: "string" },
          },
          required: ["category", "observation"],
        },
        description: "Key observations for top spending categories.",
      },
      unusualSpending: {
        type: "array",
        items: {
          type: "object",
          properties: {
            category: {
              type: "string",
              description: "The expense category of the detected anomaly.",
            },
            amount: {
              type: "number",
              description:
                "The numeric transaction amount of the detected anomaly.",
            },
            note: {
              type: "string",
              description:
                "Brief factual explanation comparing against category baseline.",
            },
          },
          required: ["category", "amount", "note"],
        },
        description:
          "Mathematically detected unusual spending spikes. Must be an empty list [] if no anomalies were detected.",
      },
      savingRecommendations: {
        type: "array",
        items: { type: "string" },
        description:
          "Practical, actionable recommendations grounded in top spending categories.",
      },
    },
    required: [
      "monthlySummary",
      "spendingTrends",
      "categoryObservations",
      "unusualSpending",
      "savingRecommendations",
    ],
  };

  const deadlineAt = Date.now() + TOTAL_AI_DEADLINE_MS;
  const primaryRemainingMs = deadlineAt - Date.now();
  const primaryTimeoutMs = Math.min(PRIMARY_MAX_TIMEOUT_MS, primaryRemainingMs);

  try {
    return await invokeGeminiModel({
      ai,
      model: GEMINI_PRIMARY_MODEL,
      prompt,
      jsonSchema,
      timeoutMs: primaryTimeoutMs,
    });
  } catch (primaryErr) {
    const remainingMs = deadlineAt - Date.now();
    const eligible = isFallbackEligibleError(primaryErr);
    const hasBudget = remainingMs >= MIN_FALLBACK_BUDGET_MS;
    const willFallback = eligible && hasBudget;

    logGeminiFailure("generateGeminiInsights", primaryErr, {
      model: GEMINI_PRIMARY_MODEL,
      attempt: 1,
      willFallback,
      fallbackDecision: willFallback
        ? "fallback_to_secondary"
        : !eligible
          ? "non_fallback_error"
          : "insufficient_budget",
      ...(primaryErr?._interactionStatus
        ? { interactionStatus: primaryErr._interactionStatus }
        : {}),
    });

    if (!willFallback) {
      throw primaryErr;
    }

    try {
      return await invokeGeminiModel({
        ai,
        model: GEMINI_SECONDARY_MODEL,
        prompt,
        jsonSchema,
        timeoutMs: remainingMs,
      });
    } catch (secondaryErr) {
      logGeminiFailure("generateGeminiInsights", secondaryErr, {
        model: GEMINI_SECONDARY_MODEL,
        attempt: 2,
        willFallback: false,
        fallbackDecision: "exhausted_fallback_chain",
        ...(secondaryErr?._interactionStatus
          ? { interactionStatus: secondaryErr._interactionStatus }
          : {}),
      });
      throw secondaryErr;
    }
  }
};

/**
 * Main service method: aggregates metrics, handles caching, checks sufficiency,
 * deduplicates concurrent in-flight requests, and orchestrates AI insight generation.
 * @param {string} userId - Authenticated user ID
 * @param {string} currency - User's selected currency
 * @param {boolean} forceRefresh - If true, bypasses cache
 */
const getAIInsightsForUser = async (
  userId,
  currency = "USD",
  forceRefresh = false
) => {
  const userKey = String(userId);

  // If a request is already running in-flight for this user, await the active promise
  // instead of spawning duplicate concurrent Gemini calls
  if (inFlightRequests.has(userKey)) {
    return inFlightRequests.get(userKey);
  }

  const taskPromise = (async () => {
    try {
      await syncDueRecurringExpensesBestEffort(userId);

      // 1. Calculate authoritative financial snapshot via MongoDB aggregations
      const snapshot = await calculateFinancialSnapshot(userId, currency);

      // 2. Check data sufficiency (requires at least 3 expenses for meaningful analysis)
      if (snapshot.expenseCount < 3) {
        return {
          success: true,
          cached: false,
          hasSufficientData: false,
          message:
            "Insufficient transaction history to generate meaningful AI insights. Please record at least 3 expenses to unlock personalized insights.",
          financialSnapshot: snapshot,
          insights: null,
          lastGeneratedAt: new Date(),
        };
      }

      // 3. Cache check: Check existing cache in MongoDB (if not forceRefresh)
      if (!forceRefresh) {
        const cachedInsight = await AIInsight.findOne({ userId });

        // Cache valid if dataHash matches and age is less than 24 hours
        if (cachedInsight && cachedInsight.dataHash === snapshot.dataHash) {
          const cacheAge =
            Date.now() - new Date(cachedInsight.lastGeneratedAt).getTime();
          const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;

          if (cacheAge < TWENTY_FOUR_HOURS) {
            return {
              success: true,
              cached: true,
              hasSufficientData: true,
              financialSnapshot: cachedInsight.financialSnapshot,
              insights: cachedInsight.insights,
              lastGeneratedAt: cachedInsight.lastGeneratedAt,
            };
          }
        }
      }

      // 4. Generate fresh insights via Gemini with 15s timeout
      let insights = null;
      let aiGeneration = null;

      try {
        insights = await generateGeminiInsights(snapshot);
      } catch (geminiErr) {
        // Handle upstream AI failures gracefully:
        // Return the authoritative financial snapshot rather than failing the entire request.
        if (
          geminiErr.status === 429 ||
          geminiErr.statusCode === 429 ||
          geminiErr.code === "RATE_LIMIT" ||
          geminiErr.message?.includes("RESOURCE_EXHAUSTED") ||
          geminiErr.message?.includes("quota") ||
          geminiErr.message?.includes("429")
        ) {
          aiGeneration = {
            status: "rate_limited",
            message:
              "AI quota is temporarily unavailable. Your financial data is still available.",
          };
        } else if (
          geminiErr.code === "GEMINI_TIMEOUT" ||
          geminiErr.status === 504 ||
          geminiErr.statusCode === 504 ||
          geminiErr.name === "TimeoutError" ||
          geminiErr.name === "AbortError" ||
          geminiErr.message?.includes("timed out")
        ) {
          aiGeneration = {
            status: "timed_out",
            message:
              "AI analysis request timed out. Your financial data is still available.",
          };
        } else if (
          geminiErr.code === "INVALID_AI_RESPONSE" ||
          geminiErr.message?.includes("Failed to parse") ||
          geminiErr.message?.includes("empty response")
        ) {
          aiGeneration = {
            status: "invalid_response",
            message:
              "AI returned an incomplete or malformed response. Your financial data is still available.",
          };
        } else if (
          geminiErr.status === 503 ||
          geminiErr.statusCode === 503 ||
          geminiErr.status === 502 ||
          geminiErr.statusCode === 502 ||
          geminiErr.code === "UNAVAILABLE" ||
          geminiErr.name === "APIConnectionError" ||
          geminiErr.message?.includes("temporarily unavailable") ||
          geminiErr.message?.includes("fetch failed") ||
          isGeminiProviderFailure(geminiErr)
        ) {
          aiGeneration = {
            status: "upstream_unavailable",
            message:
              "AI service is temporarily unavailable. Your financial data is still available.",
          };
        } else {
          // Re-throw missing API keys, database errors, internal JS errors, etc.
          throw geminiErr;
        }
      }

      // If AI generation failed with a known upstream condition (429, 504, 503),
      // return the calculated snapshot with the partial-success contract.
      // Do NOT cache partial results in MongoDB and do NOT set lastGeneratedAt.
      if (aiGeneration) {
        return {
          success: true,
          cached: false,
          hasSufficientData: true,
          financialSnapshot: snapshot,
          insights: null,
          aiGeneration,
          lastGeneratedAt: null,
        };
      }

      // 5. Update cache in MongoDB ONLY on successful generation
      const savedDoc = await AIInsight.findOneAndUpdate(
        { userId },
        {
          insights,
          financialSnapshot: snapshot,
          dataHash: snapshot.dataHash,
          lastGeneratedAt: new Date(),
        },
        { upsert: true, new: true }
      );

      return {
        success: true,
        cached: false,
        hasSufficientData: true,
        financialSnapshot: snapshot,
        insights: savedDoc.insights,
        lastGeneratedAt: savedDoc.lastGeneratedAt,
      };
    } catch (err) {
      throw err;
    }
  })().finally(() => {
    // Always remove the active promise when settled (success or failure) to prevent memory leaks
    inFlightRequests.delete(userKey);
  });

  inFlightRequests.set(userKey, taskPromise);
  return taskPromise;
};

module.exports = {
  getAIInsightsForUser,
  calculateFinancialSnapshot,
  generateGeminiInsights,
  invokeGeminiModel,
  buildGeminiPrompt,
  extractInteractionOutputText,
  sanitizeGeminiErrorMessage,
  isGeminiProviderFailure,
  isFallbackEligibleError,
  inFlightRequests,
};
