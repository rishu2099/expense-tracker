const mongoose = require("mongoose");

const ASSET_FENCE_STATES = [
  "uploading_intent",
  "referenced",
  "cleanup_pending",
  "fenced",
  "deleting",
  "deleting_retry_wait",
  "deleting_unverified",
  "deleted",
];

const AssetCleanupFenceSchema = new mongoose.Schema(
  {
    publicId: {
      type: String,
      required: true,
      trim: true,
    },
    state: {
      type: String,
      enum: ASSET_FENCE_STATES,
      required: true,
      default: "uploading_intent",
    },
    ownerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    referencedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    fenceEpoch: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
    },
    // Shared write-conflict signal incremented atomically when a User stops owning the asset
    releaseGeneration: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    cleanupRequested: {
      type: Boolean,
      required: true,
      default: false,
    },
    unreferencedAt: {
      type: Date,
      default: null,
    },
    workerId: {
      type: String,
      default: null,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
    },
    deletingStartedAt: {
      type: Date,
      default: null,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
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

AssetCleanupFenceSchema.index({ publicId: 1 }, { unique: true });
AssetCleanupFenceSchema.index({ state: 1, leaseExpiresAt: 1 });
AssetCleanupFenceSchema.index(
  { purgeAfter: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: { isPurgeable: true },
  }
);

const AssetCleanupFence = mongoose.model(
  "AssetCleanupFence",
  AssetCleanupFenceSchema
);
AssetCleanupFence.ASSET_FENCE_STATES = ASSET_FENCE_STATES;

module.exports = AssetCleanupFence;
