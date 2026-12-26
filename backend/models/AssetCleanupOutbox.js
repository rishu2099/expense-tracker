const mongoose = require("mongoose");

const OUTBOX_STATUSES = [
  "pending",
  "dead_letter",
  "tombstone_unverified",
  "cleaned",
  "aborted_still_referenced",
];

const OUTBOX_REASONS = [
  "aborted_upload",
  "expired_uploading",
  "expired_pending",
  "replaced_user_avatar",
  "cleared_user_avatar",
  "replaced_legacy_local",
  "cleared_legacy_local",
  "untracked_tag_sweep",
  "late_discovered_asset",
];

const AuditEntrySchema = new mongoose.Schema(
  {
    at: { type: Date, required: true },
    action: { type: String, required: true, trim: true },
    operator: { type: String, default: null, trim: true },
    note: { type: String, default: null, trim: true },
  },
  { _id: false }
);

const AssetCleanupOutboxSchema = new mongoose.Schema(
  {
    dedupeKey: {
      type: String,
      required: true,
      trim: true,
    },
    assetType: {
      type: String,
      enum: ["cloudinary", "local"],
      required: true,
      default: "cloudinary",
    },
    publicId: {
      type: String,
      default: null,
      trim: true,
    },
    localUrl: {
      type: String,
      default: null,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    reason: {
      type: String,
      enum: OUTBOX_REASONS,
      required: true,
    },
    status: {
      type: String,
      enum: OUTBOX_STATUSES,
      required: true,
      default: "pending",
    },
    attempts: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    nextRetryAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    lockedByWorkerId: {
      type: String,
      default: null,
    },
    lockEpoch: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    lockedUntil: {
      type: Date,
      default: null,
    },
    lastErrorCode: {
      type: String,
      default: null,
    },
    lastErrorMessage: {
      type: String,
      default: null,
    },
    cloudinaryResult: {
      type: String,
      default: null,
    },
    cleanedReason: {
      type: String,
      default: null,
    },
    reactivatedAt: {
      type: Date,
      default: null,
    },
    reactivatedBySweepId: {
      type: String,
      default: null,
    },
    reactivationCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    compactedAt: {
      type: Date,
      default: null,
    },
    auditLog: {
      type: [AuditEntrySchema],
      default: [],
    },
    // Tombstones and active/dead-letter records remain non-purgeable
    isPurgeable: {
      type: Boolean,
      required: true,
      default: false,
    },
    purgeAfter: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

AssetCleanupOutboxSchema.index({ dedupeKey: 1 }, { unique: true });
AssetCleanupOutboxSchema.index({ status: 1, nextRetryAt: 1, lockedUntil: 1 });
AssetCleanupOutboxSchema.index({ publicId: 1, status: 1 });
AssetCleanupOutboxSchema.index(
  { purgeAfter: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: { isPurgeable: true },
  }
);

const AssetCleanupOutbox = mongoose.model(
  "AssetCleanupOutbox",
  AssetCleanupOutboxSchema
);
AssetCleanupOutbox.OUTBOX_STATUSES = OUTBOX_STATUSES;
AssetCleanupOutbox.OUTBOX_REASONS = OUTBOX_REASONS;

module.exports = AssetCleanupOutbox;
