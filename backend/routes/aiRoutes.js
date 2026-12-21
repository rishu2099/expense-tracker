const express = require("express");
const router = express.Router();
const { protect } = require("../middleware/authMiddleware");
const { getAIInsights } = require("../controllers/aiController");
const {
  createRateLimiter,
  ipAndUserKeyGenerator,
} = require("../middleware/rateLimitMiddleware");

const aiRefreshLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: ipAndUserKeyGenerator,
  skip: (req) => req.method === "GET" && req.query?.refresh !== "true",
  message: "Too many AI refresh requests. Please wait before regenerating insights.",
});

// Protected routes for AI insights (rate limit enforced on refresh operations)
router.get("/insights", protect, aiRefreshLimiter, getAIInsights);
router.post("/insights/refresh", protect, aiRefreshLimiter, getAIInsights);

router.aiRefreshLimiter = aiRefreshLimiter;

module.exports = router;
