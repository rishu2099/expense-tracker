const crypto = require("crypto");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const User = require("../models/User");
const { MANAGED_PROFILE_FOLDER } = require("./imageStorageService");

const DURABLE_TX_OPTIONS = {
  readConcern: { level: "majority" },
  writeConcern: { w: "majority", j: true, wtimeout: 5000 },
  readPreference: "primary",
};

const MAJORITY_WRITE_CONCERN = { w: "majority", j: true, wtimeout: 5000 };
const DEFAULT_UPLOAD_LEASE_MS = 2 * 60 * 1000; // 2 minutes
const DEFAULT_CLAIM_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MIN_CLAIM_TOKEN_LENGTH = 32;
const MAX_CLAIM_TOKEN_LENGTH = 256;

const STANDARD_CLOUDINARY_HOST_REGEX = /^res(?:-[1-5])?\.cloudinary\.com$/i;
const ALLOWED_DELIVERY_TYPES = new Set(["upload", "authenticated", "private"]);
const CLOUDINARY_SIGNATURE_REGEX = /^s--[A-Za-z0-9_-]{8}--$/;
const NAMED_TRANSFORM_REGEX = /^t_[A-Za-z0-9_-]+$/;
const PARAM_TRANSFORM_SEGMENT_REGEX =
  /^[a-z]{1,4}_[^,/]+(?:,[a-z]{1,4}_[^,/]+)*$/i;
const VERSION_SEGMENT_REGEX = /^v\d{1,12}$/;
const RASTER_EXTENSION_REGEX = /\.(png|jpe?g|webp|gif|avif)$/i;
const SAFE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

const createClaimError = (status, message, code = "CLAIM_ERROR") => {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
};

const isValidClaimTokenFormat = (rawToken) => {
  if (typeof rawToken !== "string") return false;
  const trimmed = rawToken.trim();
  return (
    trimmed.length >= MIN_CLAIM_TOKEN_LENGTH &&
    trimmed.length <= MAX_CLAIM_TOKEN_LENGTH &&
    /^[A-Za-z0-9_-]+$/.test(trimmed)
  );
};

const generateUploadClaimToken = () =>
  crypto.randomBytes(32).toString("base64url");

const hashClaimToken = (rawToken) => {
  if (!isValidClaimTokenFormat(rawToken)) {
    throw createClaimError(400, "Invalid upload claim token format", "INVALID_TOKEN_FORMAT");
  }
  return crypto.createHash("sha256").update(rawToken.trim(), "utf8").digest("hex");
};

const normalizeIdString = (value) => {
  if (value === null || value === undefined) return "";
  return String(value).trim();
};

/**
 * Persists durable upload intent (PendingUpload + AssetCleanupFence) before
 * initiating external Cloudinary upload so interrupted/crashed uploads remain recoverable.
 */
const createUploadIntent = async ({
  publicId,
  purpose,
  ownerUserId = null,
  storageDriver = "cloudinary",
  now = new Date(),
  uploadLeaseMs = DEFAULT_UPLOAD_LEASE_MS,
  claimTtlMs = DEFAULT_CLAIM_TTL_MS,
  PendingUploadModel = PendingUpload,
  AssetCleanupFenceModel = AssetCleanupFence,
} = {}) => {
  if (typeof publicId !== "string" || !publicId.trim()) {
    throw createClaimError(400, "publicId is required", "INVALID_PUBLIC_ID");
  }
  if (purpose !== "signup" && purpose !== "profile_update") {
    throw createClaimError(400, "Invalid upload purpose", "INVALID_PURPOSE");
  }
  if (purpose === "profile_update" && !ownerUserId) {
    throw createClaimError(
      400,
      "ownerUserId is required for profile_update upload intent",
      "OWNER_REQUIRED"
    );
  }
  if (purpose === "signup" && ownerUserId) {
    throw createClaimError(
      400,
      "ownerUserId must be null for signup upload intent",
      "UNEXPECTED_OWNER"
    );
  }

  const trimmedPublicId = publicId.trim();
  const uploadLeaseExpiresAt = new Date(now.getTime() + uploadLeaseMs);
  const expiresAt = new Date(now.getTime() + claimTtlMs);

  const [pendingDoc] = await PendingUploadModel.create(
    [
      {
        publicId: trimmedPublicId,
        purpose,
        ownerUserId: ownerUserId || null,
        storageDriver,
        status: "uploading",
        tokenHash: null,
        imageUrl: null,
        uploadLeaseExpiresAt,
        expiresAt,
        isPurgeable: false,
      },
    ],
    { writeConcern: MAJORITY_WRITE_CONCERN }
  );

  try {
    const [fenceDoc] = await AssetCleanupFenceModel.create(
      [
        {
          publicId: trimmedPublicId,
          state: "uploading_intent",
          ownerUserId: ownerUserId || null,
          referencedByUserId: null,
          fenceEpoch: 1,
          releaseGeneration: 0,
          cleanupRequested: false,
          isPurgeable: false,
        },
      ],
      { writeConcern: MAJORITY_WRITE_CONCERN }
    );
    return { pendingUpload: pendingDoc, fence: fenceDoc };
  } catch (err) {
    // No external upload has run yet; best-effort cleanup of the pre-upload doc
    try {
      await PendingUploadModel.deleteOne({ _id: pendingDoc._id });
    } catch (_) {}
    throw err;
  }
};

/**
 * Transitions a durable uploading intent to pending and mints a single-use
 * claim token whose SHA-256 hash is stored atomically.
 */
const finalizePendingUpload = async ({
  pendingUploadId,
  publicId,
  imageUrl,
  now = new Date(),
  claimTtlMs = DEFAULT_CLAIM_TTL_MS,
  PendingUploadModel = PendingUpload,
} = {}) => {
  if (!pendingUploadId || !publicId || typeof imageUrl !== "string" || !imageUrl.trim()) {
    throw createClaimError(400, "Invalid upload finalization parameters", "INVALID_FINALIZE");
  }

  const rawToken = generateUploadClaimToken();
  const tokenHash = hashClaimToken(rawToken);
  const expiresAt = new Date(now.getTime() + claimTtlMs);

  const updated = await PendingUploadModel.findOneAndUpdate(
    {
      _id: pendingUploadId,
      publicId,
      status: "uploading",
    },
    {
      $set: {
        status: "pending",
        tokenHash,
        imageUrl: imageUrl.trim(),
        expiresAt,
        isPurgeable: false,
      },
    },
    {
      returnDocument: "after",
      writeConcern: MAJORITY_WRITE_CONCERN,
    }
  );

  if (!updated) {
    throw createClaimError(
      409,
      "Upload session expired or is no longer active",
      "UPLOAD_INTENT_NOT_ACTIVE"
    );
  }

  return { pendingUpload: updated, uploadClaimToken: rawToken };
};

/**
 * Marks an aborted in-flight upload so cleanup reconciliation can process it promptly.
 */
const markUploadIntentAborted = async ({
  pendingUploadId,
  publicId,
  now = new Date(),
  PendingUploadModel = PendingUpload,
} = {}) => {
  if (!pendingUploadId || !publicId) return null;
  return await PendingUploadModel.findOneAndUpdate(
    {
      _id: pendingUploadId,
      publicId,
      status: "uploading",
    },
    {
      $set: {
        abortedAt: now,
        uploadLeaseExpiresAt: now,
      },
    },
    {
      returnDocument: "after",
      writeConcern: MAJORITY_WRITE_CONCERN,
    }
  );
};

/**
 * Atomically verifies, consumes a single-use upload claim token, and transitions
 * AssetCleanupFence uploading_intent -> referenced inside an active MongoDB transaction.
 */
const consumeUploadClaimInTransaction = async ({
  rawToken,
  expectedPurpose,
  expectedUserId = null,
  targetUserId,
  submittedImageUrl,
  session,
  now = new Date(),
  PendingUploadModel = PendingUpload,
  AssetCleanupFenceModel = AssetCleanupFence,
} = {}) => {
  if (!session) {
    throw createClaimError(
      500,
      "Active MongoDB transaction session is required",
      "MISSING_TX_SESSION"
    );
  }
  if (!targetUserId) {
    throw createClaimError(400, "targetUserId is required", "MISSING_TARGET_USER");
  }
  if (!isValidClaimTokenFormat(rawToken)) {
    throw createClaimError(400, "Invalid upload claim token", "INVALID_CLAIM_TOKEN");
  }
  if (expectedPurpose === "profile_update" && !expectedUserId) {
    throw createClaimError(
      403,
      "Authenticated user identity required for profile update claim",
      "MISSING_EXPECTED_USER"
    );
  }

  const tokenHash = hashClaimToken(rawToken);
  const existing = await PendingUploadModel.findOne(
    { tokenHash },
    null,
    { session }
  );

  if (!existing) {
    throw createClaimError(
      409,
      "Upload claim token is invalid or expired. Please upload the image again.",
      "CLAIM_NOT_FOUND"
    );
  }

  if (existing.purpose !== expectedPurpose) {
    throw createClaimError(
      403,
      "Upload claim token cannot be used for this operation",
      "CLAIM_PURPOSE_MISMATCH"
    );
  }

  if (expectedPurpose === "profile_update") {
    if (
      !existing.ownerUserId ||
      normalizeIdString(existing.ownerUserId) !== normalizeIdString(expectedUserId)
    ) {
      throw createClaimError(
        403,
        "Upload claim token does not belong to the authenticated user",
        "CLAIM_OWNER_MISMATCH"
      );
    }
  } else if (existing.ownerUserId !== null && existing.ownerUserId !== undefined) {
    throw createClaimError(
      403,
      "Invalid signup claim ownership",
      "CLAIM_OWNER_MISMATCH"
    );
  }

  if (
    submittedImageUrl !== undefined &&
    submittedImageUrl !== null &&
    String(submittedImageUrl).trim() !== "" &&
    String(submittedImageUrl).trim() !== existing.imageUrl
  ) {
    throw createClaimError(
      400,
      "Submitted profile image URL does not match verified upload",
      "CLAIM_URL_MISMATCH"
    );
  }

  if (existing.status !== "pending") {
    throw createClaimError(
      409,
      "Upload claim token has already been consumed or invalidated",
      "CLAIM_NOT_PENDING"
    );
  }

  if (!(existing.expiresAt instanceof Date) || existing.expiresAt.getTime() <= now.getTime()) {
    throw createClaimError(
      409,
      "Upload claim token has expired. Please upload the image again.",
      "CLAIM_EXPIRED"
    );
  }

  const consumed = await PendingUploadModel.findOneAndUpdate(
    {
      _id: existing._id,
      tokenHash,
      purpose: expectedPurpose,
      ...(expectedPurpose === "profile_update"
        ? { ownerUserId: expectedUserId }
        : { ownerUserId: null }),
      status: "pending",
      expiresAt: { $gt: now },
    },
    {
      $set: {
        status: "consumed",
        consumedAt: now,
        consumedByUserId: targetUserId,
      },
    },
    { session, returnDocument: "after" }
  );

  if (!consumed) {
    throw createClaimError(
      409,
      "Upload claim token could not be consumed. Please upload again.",
      "CLAIM_CONSUME_CONFLICT"
    );
  }

  // Strictly require state === "uploading_intent" with upsert: false so fenced/deleting/referenced assets abort cleanly
  const fenced = await AssetCleanupFenceModel.findOneAndUpdate(
    {
      publicId: consumed.publicId,
      state: "uploading_intent",
      $or: [{ ownerUserId: null }, { ownerUserId: targetUserId }],
    },
    {
      $set: {
        state: "referenced",
        referencedByUserId: targetUserId,
        workerId: null,
        leaseExpiresAt: null,
        cleanupRequested: false,
        updatedAt: now,
      },
      $inc: { fenceEpoch: 1 },
    },
    { session, returnDocument: "after" }
  );

  if (!fenced) {
    throw createClaimError(
      409,
      "Uploaded image is no longer available for activation. Please upload again.",
      "FENCE_ACTIVATION_REJECTED"
    );
  }

  return {
    pendingUploadId: consumed._id,
    publicId: consumed.publicId,
    imageUrl: consumed.imageUrl,
    storageDriver: consumed.storageDriver,
  };
};

/**
 * Releases a previous avatar reference inside the profile update transaction using
 * the Phase 1.2.9/1.2.11 shared-write protocol (releaseGeneration++, cleanupRequested: true)
 * so concurrent cleanup workers cannot strand or clobber active leases.
 */
const releasePreviousAssetInTransaction = async ({
  oldPublicId = null,
  oldImageUrl = null,
  userId,
  reason = "replaced_user_avatar",
  txNonce = null,
  session,
  now = new Date(),
  AssetCleanupFenceModel = AssetCleanupFence,
  AssetCleanupOutboxModel = AssetCleanupOutbox,
} = {}) => {
  if (!session) {
    throw createClaimError(
      500,
      "Active MongoDB transaction session is required",
      "MISSING_TX_SESSION"
    );
  }

  const normalizedPublicId =
    typeof oldPublicId === "string" && oldPublicId.trim() ? oldPublicId.trim() : null;
  const normalizedUrl =
    typeof oldImageUrl === "string" && oldImageUrl.trim() ? oldImageUrl.trim() : null;

  if (!normalizedPublicId && (!normalizedUrl || !normalizedUrl.startsWith("/uploads/"))) {
    return null;
  }

  const nonce = txNonce || crypto.randomUUID();

  if (normalizedPublicId) {
    const existingFence = await AssetCleanupFenceModel.findOne(
      { publicId: normalizedPublicId },
      null,
      { session }
    );

    if (!existingFence) {
      await AssetCleanupFenceModel.create(
        [
          {
            publicId: normalizedPublicId,
            state: "cleanup_pending",
            ownerUserId: userId || null,
            referencedByUserId: null,
            cleanupRequested: true,
            unreferencedAt: now,
            fenceEpoch: 1,
            releaseGeneration: 1,
            isPurgeable: false,
          },
        ],
        { session }
      );
    } else if (existingFence.state === "referenced") {
      const res = await AssetCleanupFenceModel.updateOne(
        {
          _id: existingFence._id,
          state: "referenced",
          fenceEpoch: existingFence.fenceEpoch,
        },
        {
          $set: {
            state: "cleanup_pending",
            referencedByUserId: null,
            cleanupRequested: true,
            unreferencedAt: now,
          },
          $inc: { fenceEpoch: 1, releaseGeneration: 1 },
        },
        { session }
      );
      if (!res || res.matchedCount !== 1) {
        const conflictErr = new Error("Fence transition conflict during avatar release");
        conflictErr.code = "FENCE_RELEASE_CONFLICT";
        conflictErr.errorLabels = ["TransientTransactionError"];
        throw conflictErr;
      }
    } else {
      // Preserve active worker fields (state: "fenced"/"deleting", workerId, leaseExpiresAt, fenceEpoch)
      // while incrementing releaseGeneration and flagging cleanupRequested so Tx_worker converges cleanly.
      const res = await AssetCleanupFenceModel.updateOne(
        {
          _id: existingFence._id,
          state: existingFence.state,
          fenceEpoch: existingFence.fenceEpoch,
        },
        {
          $set: {
            cleanupRequested: true,
            referencedByUserId: null,
            unreferencedAt: now,
          },
          $inc: { releaseGeneration: 1 },
        },
        { session }
      );
      if (!res || res.matchedCount !== 1) {
        const conflictErr = new Error("Fence signal conflict during avatar release");
        conflictErr.code = "FENCE_SIGNAL_CONFLICT";
        conflictErr.errorLabels = ["TransientTransactionError"];
        throw conflictErr;
      }
    }

    const [outbox] = await AssetCleanupOutboxModel.create(
      [
        {
          dedupeKey: `release:${normalizeIdString(userId)}:${normalizedPublicId}:${nonce}`,
          assetType: "cloudinary",
          publicId: normalizedPublicId,
          localUrl: normalizedUrl,
          userId: userId || null,
          reason,
          status: "pending",
          nextRetryAt: now,
          isPurgeable: false,
        },
      ],
      { session }
    );
    return outbox;
  }

  // Legacy local /uploads/* file replacement/clear outbox entry
  const localReason =
    reason === "cleared_user_avatar" ? "cleared_legacy_local" : "replaced_legacy_local";
  const [localOutbox] = await AssetCleanupOutboxModel.create(
    [
      {
        dedupeKey: `local:${normalizeIdString(userId)}:${normalizedUrl}:${nonce}`,
        assetType: "local",
        publicId: null,
        localUrl: normalizedUrl,
        userId: userId || null,
        reason: localReason,
        status: "pending",
        nextRetryAt: now,
        isPurgeable: false,
      },
    ],
    { session }
  );
  return localOutbox;
};

const isTransformSegment = (segment) =>
  NAMED_TRANSFORM_REGEX.test(segment) || PARAM_TRANSFORM_SEGMENT_REGEX.test(segment);

/**
 * Strictly parses legacy profileImageUrl strings using the Phase 1.2.9 canonical parser.
 * Any malformed encoding, wrong Cloudinary cloud name, unrecognized delivery type/transform,
 * or ambiguous path returns classification: "legacy_unclassified" (fail-closed).
 */
const parseLegacyCloudinaryProfileUrl = (
  rawUrl,
  configuredCloudName = process.env.CLOUDINARY_CLOUD_NAME,
  allowedCustomHosts = []
) => {
  if (rawUrl === null || rawUrl === undefined) {
    return { classification: null, publicId: null };
  }
  if (typeof rawUrl !== "string") {
    return { classification: "legacy_unclassified", publicId: null };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { classification: null, publicId: null };
  }

  if (trimmed.startsWith("/uploads/")) {
    const seg = trimmed.slice("/uploads/".length);
    if (!seg || seg.includes("/") || trimmed.includes("..") || trimmed.includes("\\")) {
      return { classification: "legacy_unclassified", publicId: null };
    }
    return { classification: "legacy_local", publicId: null };
  }

  if (/^data:/i.test(trimmed)) {
    if (SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
      return { classification: "inline_data", publicId: null };
    }
    return { classification: "legacy_unclassified", publicId: null };
  }

  if (/[\u0000-\u001f]/.test(trimmed) || trimmed.includes("\\")) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { classification: "legacy_unclassified", publicId: null };
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  const host = parsed.hostname.toLowerCase();
  const cloudName =
    typeof configuredCloudName === "string" ? configuredCloudName.trim() : "";
  const customHostSet = new Set(
    Array.isArray(allowedCustomHosts)
      ? allowedCustomHosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
      : []
  );

  const isStandardCloudinaryHost = STANDARD_CLOUDINARY_HOST_REGEX.test(host);
  const isPrivateCloudinaryHost =
    Boolean(cloudName) && host === `${cloudName.toLowerCase()}-res.cloudinary.com`;
  const isCustomCloudinaryHost = customHostSet.has(host);
  const looksLikeCloudinaryDomain =
    host === "cloudinary.com" || host.endsWith(".cloudinary.com");
  const containsManagedPrefix = parsed.pathname.includes(MANAGED_PROFILE_FOLDER);

  if (
    !isStandardCloudinaryHost &&
    !isPrivateCloudinaryHost &&
    !isCustomCloudinaryHost
  ) {
    if (looksLikeCloudinaryDomain || containsManagedPrefix) {
      return { classification: "legacy_unclassified", publicId: null };
    }
    return { classification: "legacy_external", publicId: null };
  }

  // Decode path segments safely
  const rawSegments = parsed.pathname.split("/").filter((s) => s.length > 0);
  const segments = [];
  for (const rawSeg of rawSegments) {
    let decoded;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return { classification: "legacy_unclassified", publicId: null };
    }
    if (
      !decoded ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("\0") ||
      decoded.includes("/") ||
      decoded.includes("\\")
    ) {
      return { classification: "legacy_unclassified", publicId: null };
    }
    segments.push(decoded);
  }

  let idx = 0;
  if (isStandardCloudinaryHost) {
    if (!cloudName || segments.length < 4 || segments[0] !== cloudName) {
      return { classification: "legacy_unclassified", publicId: null };
    }
    idx = 1;
  } else if (segments.length >= 4 && cloudName && segments[0] === cloudName) {
    // Allow private/custom CDN with optional leading cloudName segment
    idx = 1;
  }

  if (segments.length - idx < 3) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  const resourceType = segments[idx];
  const deliveryType = segments[idx + 1];
  if (resourceType !== "image" || !ALLOWED_DELIVERY_TYPES.has(deliveryType)) {
    return { classification: "legacy_unclassified", publicId: null };
  }
  idx += 2;

  // Strip optional leading signature token
  if (idx < segments.length && CLOUDINARY_SIGNATURE_REGEX.test(segments[idx])) {
    idx += 1;
  }

  // Strip contiguous leading transformation segments, never leaving 0 stem segments
  while (idx < segments.length - 1 && isTransformSegment(segments[idx])) {
    idx += 1;
  }

  // Strip at most one optional version segment
  let strippedVersion = false;
  if (idx < segments.length - 1 && VERSION_SEGMENT_REGEX.test(segments[idx])) {
    strippedVersion = true;
    idx += 1;
  }

  if (idx >= segments.length) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  const remaining = segments.slice(idx);
  // If another version-like segment appears right after stripping a version outside our managed folder, fail closed
  if (
    strippedVersion &&
    VERSION_SEGMENT_REGEX.test(remaining[0]) &&
    !remaining.join("/").startsWith(`${MANAGED_PROFILE_FOLDER}/`)
  ) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  const lastIdx = remaining.length - 1;
  const stemLast = remaining[lastIdx].replace(RASTER_EXTENSION_REGEX, "");
  if (!stemLast) {
    return { classification: "legacy_unclassified", publicId: null };
  }
  remaining[lastIdx] = stemLast;

  const publicId = remaining.join("/");
  if (!publicId || publicId.includes("..")) {
    return { classification: "legacy_unclassified", publicId: null };
  }

  return {
    classification: "cloudinary_managed",
    publicId,
  };
};

/**
 * Runtime fail-closed gate verifying zero unmigrated or unclassified legacy
 * profile image URLs exist before any automated deletion or sweep runs.
 */
const assertLegacyMigrationGateOpen = async ({ UserModel = User } = {}) => {
  const filter = {
    profileImageUrl: { $ne: null },
    profileImagePublicId: null,
    profileImageAssetSource: {
      $nin: ["legacy_local", "legacy_external", "inline_data"],
    },
  };

  let query = UserModel.exists(filter);
  if (query && typeof query.read === "function") {
    query = query.read("primary");
  }
  if (query && typeof query.readConcern === "function") {
    query = query.readConcern("majority");
  }

  const blocker = await query;
  if (blocker) {
    throw createClaimError(
      409,
      "Cleanup blocked: unmigrated or unclassified legacy profile image references exist",
      "LEGACY_MIGRATION_BLOCKED"
    );
  }
  return true;
};

module.exports = {
  DURABLE_TX_OPTIONS,
  MAJORITY_WRITE_CONCERN,
  DEFAULT_UPLOAD_LEASE_MS,
  DEFAULT_CLAIM_TTL_MS,
  MIN_CLAIM_TOKEN_LENGTH,
  MAX_CLAIM_TOKEN_LENGTH,
  isValidClaimTokenFormat,
  generateUploadClaimToken,
  hashClaimToken,
  createUploadIntent,
  finalizePendingUpload,
  markUploadIntentAborted,
  consumeUploadClaimInTransaction,
  releasePreviousAssetInTransaction,
  parseLegacyCloudinaryProfileUrl,
  assertLegacyMigrationGateOpen,
};
