const mongoose = require("mongoose");

const PENDING_UPLOAD_PURPOSES = ["signup", "profile_update"];
const PENDING_UPLOAD_STATUSES = [
  "uploading",
  "pending",
  "consumed",
  "cleanup_queued",
];
const STORAGE_DRIVERS = ["cloudinary", "local"];

const PendingUploadSchema = new mongoose.Schema(
  {
    publicId: {
      type: String,
      required: true,
      trim: true,
    },
    purpose: {
      type: String,
      enum: PENDING_UPLOAD_PURPOSES,
      required: true,
    },
    ownerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    storageDriver: {
      type: String,
      enum: STORAGE_DRIVERS,
      required: true,
      default: "cloudinary",
    },
    status: {
      type: String,
      enum: PENDING_UPLOAD_STATUSES,
      required: true,
      default: "uploading",
    },
    // Stores SHA-256 hash of claim token only; raw token is never persisted
    tokenHash: {
      type: String,
      default: null,
    },
    imageUrl: {
      type: String,
      default: null,
      trim: true,
    },
    uploadLeaseExpiresAt: {
      type: Date,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    consumedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    abortedAt: {
      type: Date,
      default: null,
    },
    // Zero automatic TTL deletion on unresolved uploads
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

PendingUploadSchema.index({ publicId: 1 }, { unique: true });
PendingUploadSchema.index(
  { tokenHash: 1 },
  {
    unique: true,
    partialFilterExpression: { tokenHash: { $type: "string" } },
  }
);
PendingUploadSchema.index({ status: 1, uploadLeaseExpiresAt: 1 });
PendingUploadSchema.index({ status: 1, expiresAt: 1 });
PendingUploadSchema.index(
  { purgeAfter: 1 },
  {
    expireAfterSeconds: 0,
    partialFilterExpression: { isPurgeable: true },
  }
);

const PendingUpload = mongoose.model("PendingUpload", PendingUploadSchema);
PendingUpload.PENDING_UPLOAD_PURPOSES = PENDING_UPLOAD_PURPOSES;
PendingUpload.PENDING_UPLOAD_STATUSES = PENDING_UPLOAD_STATUSES;
PendingUpload.STORAGE_DRIVERS = STORAGE_DRIVERS;

module.exports = PendingUpload;
