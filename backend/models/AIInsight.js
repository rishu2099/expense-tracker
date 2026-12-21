const mongoose = require("mongoose");

const AIInsightSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    insights: {
      type: Object,
      required: true,
    },
    financialSnapshot: {
      type: Object,
      required: true,
    },
    dataHash: {
      type: String,
      required: true,
    },
    lastGeneratedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

// Background cleanup index for stale records older than 7 days
// Real-time 24h cache freshness is enforced authoritatively in application logic (aiService.js)
AIInsightSchema.index(
  { lastGeneratedAt: 1 },
  { expireAfterSeconds: 7 * 24 * 60 * 60 }
);

module.exports = mongoose.model("AIInsight", AIInsightSchema);
