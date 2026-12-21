const aiService = require("../services/aiService");

/**
 * Controller to fetch or refresh AI-powered expense insights for the authenticated user.
 * Route: GET /api/v1/ai/insights
 * Route: POST /api/v1/ai/insights/refresh
 */
exports.getAIInsights = async (req, res) => {
  const userId = req.user?.id || req.user?._id;
  const currency = req.user?.currency || "USD";

  // Check if caller requests a force-refresh (query param ?refresh=true or POST body { refresh: true })
  const forceRefresh =
    req.query.refresh === "true" || req.body?.refresh === true;

  try {
    const result = await aiService.getAIInsightsForUser(
      userId,
      currency,
      forceRefresh
    );

    return res.status(200).json(result);
  } catch (error) {
    console.error("AI Insights Controller Error:", error.message);

    // Missing API key handled cleanly without exposing server paths or env keys
    if (error.code === "MISSING_API_KEY") {
      return res.status(503).json({
        success: false,
        message:
          "AI insights service is currently unavailable. Please try again later.",
        configured: false,
      });
    }

    // Timeout handling (15-second abort)
    if (error.code === "GEMINI_TIMEOUT") {
      return res.status(504).json({
        success: false,
        message: "AI analysis request timed out. Please try again.",
      });
    }

    // Rate limits or external API errors
    if (
      error.status === 429 ||
      error.code === "RATE_LIMIT" ||
      error.message?.includes("RESOURCE_EXHAUSTED") ||
      error.message?.includes("quota")
    ) {
      return res.status(429).json({
        success: false,
        message:
          "Gemini API rate limit reached. Please wait a moment before trying again.",
      });
    }

    // Fallback safe error response (no internal secrets leaked)
    return res.status(500).json({
      success: false,
      message: "An error occurred while generating AI insights. Please try again later.",
    });
  }
};
