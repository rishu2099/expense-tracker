const crypto = require("crypto");
const express = require("express");
const assetCleanupService = require("../services/assetCleanupService");
const { MIN_JWT_SECRET_LENGTH } = require("../config/env");

const router = express.Router();

const sha256Digest = (value) =>
  crypto.createHash("sha256").update(String(value), "utf8").digest();

/**
 * Constant-time CRON_SECRET verifier comparing fixed-length SHA-256 digests
 * so neither secret value nor secret length can leak through timing channels.
 */
const isValidCronSecret = (providedToken, expectedSecret) => {
  if (
    typeof providedToken !== "string" ||
    typeof expectedSecret !== "string" ||
    !providedToken ||
    !expectedSecret
  ) {
    return false;
  }
  const a = sha256Digest(providedToken);
  const b = sha256Digest(expectedSecret);
  return crypto.timingSafeEqual(a, b);
};

const requireCronAuth = (req, res, next) => {
  const configuredSecret =
    typeof process.env.CRON_SECRET === "string" ? process.env.CRON_SECRET.trim() : "";

  if (!configuredSecret || configuredSecret.length < MIN_JWT_SECRET_LENGTH) {
    return res.status(503).json({
      message: "Cron endpoint is not configured",
    });
  }

  const authHeader = req.get("authorization") || req.headers?.authorization || "";
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const token = authHeader.slice("Bearer ".length).trim();
  if (!isValidCronSecret(token, configuredSecret)) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  return next();
};

const runBoundedCleanupHandler = async (req, res) => {
  try {
    const reapSummary = await assetCleanupService.reapExpiredPendingUploads({
      maxItems: 20,
    });
    const outboxSummary = await assetCleanupService.runCleanupOutboxBatch({
      maxItems: 15,
      timeBudgetMs: 25_000,
    });
    return res.status(200).json({
      status: outboxSummary.blocked ? "blocked" : "ok",
      reap: reapSummary,
      cleanup: outboxSummary,
    });
  } catch (err) {
    console.error("Cron cleanup error:", err?.message || "Cleanup failed");
    return res.status(500).json({ message: "Cron cleanup execution failed" });
  }
};

const runBoundedReconcileHandler = async (req, res) => {
  try {
    const reconcileSummary = await assetCleanupService.reconcileCloudinaryAssets({
      pageBudget: 5,
      maxResults: 500,
      timeBudgetMs: 25_000,
    });
    return res.status(200).json({
      status: reconcileSummary.blocked ? "blocked" : "ok",
      reconcile: reconcileSummary,
    });
  } catch (err) {
    console.error("Cron reconcile error:", err?.message || "Reconcile failed");
    return res.status(500).json({ message: "Cron reconciliation failed" });
  }
};

const runDailyMaintenanceHandler = async (req, res) => {
  try {
    const reap = await assetCleanupService.reapExpiredPendingUploads({ maxItems: 20 });
    const cleanup = await assetCleanupService.runCleanupOutboxBatch({
      maxItems: 15,
      timeBudgetMs: 20_000,
    });
    const reconcile = await assetCleanupService.reconcileCloudinaryAssets({
      pageBudget: 5,
      maxResults: 500,
      timeBudgetMs: 20_000,
    });
    const compaction = await assetCleanupService.compactUnverifiedTombstones();

    return res.status(200).json({
      status: cleanup.blocked || reconcile.blocked ? "blocked" : "ok",
      reap,
      cleanup,
      reconcile,
      compaction,
    });
  } catch (err) {
    console.error("Cron daily maintenance error:", err?.message || "Maintenance failed");
    return res.status(500).json({ message: "Cron maintenance failed" });
  }
};

const getCronStatusHandler = async (req, res) => {
  try {
    const summary = await assetCleanupService.getCleanupOperationalStatus();
    return res.status(200).json(summary);
  } catch (err) {
    console.error("Cron status error:", err?.message || "Status failed");
    return res.status(500).json({ message: "Unable to retrieve cleanup status" });
  }
};

router.use(requireCronAuth);

// Support both GET (Vercel Cron) and POST (external authenticated schedulers)
router.get("/cleanup", runBoundedCleanupHandler);
router.post("/cleanup", runBoundedCleanupHandler);

router.get("/reconcile", runBoundedReconcileHandler);
router.post("/reconcile", runBoundedReconcileHandler);

router.get("/maintenance", runDailyMaintenanceHandler);
router.post("/maintenance", runDailyMaintenanceHandler);

router.get("/status", getCronStatusHandler);

module.exports = router;
module.exports.isValidCronSecret = isValidCronSecret;
module.exports.requireCronAuth = requireCronAuth;
