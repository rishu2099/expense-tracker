const mongoose = require("mongoose");

const RECONCILIATION_MODES = ["idle", "phase_a_listing", "phase_b_deleting"];
const DEFAULT_SINGLETON_ID = "cloudinary_profile_reconciler";
const EPOCH_ISO = "1970-01-01T00:00:00Z";

const ReconciliationStateSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: DEFAULT_SINGLETON_ID,
    },
    mode: {
      type: String,
      enum: RECONCILIATION_MODES,
      required: true,
      default: "idle",
    },
    globalEpoch: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    activeWorkerId: {
      type: String,
      default: null,
    },
    leaseOwnerHost: {
      type: String,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    phaseARequestedAt: {
      type: Date,
      default: null,
    },
    takeoverCooldownUntil: {
      type: Date,
      default: null,
    },
    sweepId: {
      type: String,
      default: null,
    },
    sweepHorizonIso: {
      type: String,
      default: null,
    },
    cursorCreatedAtIso: {
      type: String,
      required: true,
      default: EPOCH_ISO,
    },
    tieSecondIso: {
      type: String,
      default: null,
    },
    tieShardPrefixList: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    tieOverflowBlocked: {
      type: Boolean,
      required: true,
      default: false,
    },
    fullScanCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
    lastFullScanCompletedAt: {
      type: Date,
      default: null,
    },
    lastRunOutcome: {
      type: String,
      default: null,
    },
    rateLimitedUntil: {
      type: Date,
      default: null,
    },
    consecutiveFailures: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    lastError: {
      type: String,
      default: null,
    },
    legacyMigrationVerified: {
      type: Boolean,
      required: true,
      default: false,
    },
    blockedReason: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

const ReconciliationState = mongoose.model(
  "ReconciliationState",
  ReconciliationStateSchema
);
ReconciliationState.RECONCILIATION_MODES = RECONCILIATION_MODES;
ReconciliationState.DEFAULT_SINGLETON_ID = DEFAULT_SINGLETON_ID;
ReconciliationState.EPOCH_ISO = EPOCH_ISO;

module.exports = ReconciliationState;
