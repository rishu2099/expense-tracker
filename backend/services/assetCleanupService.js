const crypto = require("crypto");
const os = require("os");
const mongoose = require("mongoose");
const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const ReconciliationState = require("../models/ReconciliationState");
const uploadMiddleware = require("../middleware/uploadMiddleware");
const imageStorageService = require("./imageStorageService");
const uploadClaimService = require("./uploadClaimService");

const { DURABLE_TX_OPTIONS, MAJORITY_WRITE_CONCERN } = uploadClaimService;

const FENCE_LEASE_MS = 90_000;
const GLOBAL_LEASE_MS = 90_000;
const MIN_DISPATCH_LEASE_REMAINING_MS = 30_000;
const TAKEOVER_COOLDOWN_MS = 20_000;
const SEARCH_HORIZON_AGE_MS = 15 * 60 * 1000;
const DEFAULT_OUTBOX_BATCH_LIMIT = 15;
const DEFAULT_OUTBOX_TIME_BUDGET_MS = 25_000;
const DEFAULT_RECONCILE_PAGE_BUDGET = 5;
const DEFAULT_RECONCILE_MAX_RESULTS = 500;
const DEFAULT_MAX_OUTBOX_ATTEMPTS = 5;
const DEFAULT_LEGACY_MIGRATION_LIMIT = 500;
const MAX_LEGACY_MIGRATION_LIMIT = 5000;
const DEFAULT_LEGACY_MIGRATION_BATCH_SIZE = 100;
const DEFAULT_TOMBSTONE_COMPACTION_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const PURGE_AUDIT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_UPLOAD_BYTES_BOUND = 2 * 1024 * 1024;

const HEX_CHARS = [
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "a",
  "b",
  "c",
  "d",
  "e",
  "f",
];

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const createOpsError = (status, message, code = "CLEANUP_ERROR") => {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
};

const getAllowedCustomHostsFromEnv = () => {
  const raw = process.env.CLOUDINARY_ALLOWED_CUSTOM_HOSTS;
  if (typeof raw !== "string" || !raw.trim()) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
};

const sanitizeErrorMessage = (err) => {
  const raw = String(err?.message || "Unknown error").trim();
  return raw.slice(0, 240);
};

const applyQueryReadOptions = (query) => {
  let q = query;
  if (q && typeof q.read === "function") {
    q = q.read("primary");
  }
  if (q && typeof q.readConcern === "function") {
    q = q.readConcern("majority");
  }
  return q;
};

const getWorkerHostLabel = () => {
  try {
    return `${os.hostname()}:${process.pid}`;
  } catch {
    return `pid:${process.pid}`;
  }
};

const buildInitialTieWorkQueue = (tieSecondIso) => {
  const shards = [];
  for (const kind of ["signup", "user"]) {
    for (const ch of HEX_CHARS) {
      shards.push({
        type: "prefix",
        prefix: `${kind}-${ch}`,
        depth: 1,
        tieSecondIso,
      });
    }
    shards.push({
      type: "prefix_remainder",
      parentPrefix: `${kind}-`,
      excludedPrefixes: HEX_CHARS.map((ch) => `${kind}-${ch}`),
      depth: 1,
      tieSecondIso,
    });
  }
  shards.push({
    type: "rest_complement",
    tieSecondIso,
  });
  return shards;
};

const buildSearchExpressionForTieNode = (node) => {
  const base = `resource_type:image AND tags="managed-profile" AND created_at:"${node.tieSecondIso}"`;
  const folder = imageStorageService.MANAGED_PROFILE_FOLDER;

  if (node.type === "prefix") {
    return `${base} AND public_id="${folder}/${node.prefix}*"`;
  }
  if (node.type === "prefix_remainder") {
    const excludes = (node.excludedPrefixes || [])
      .map((p) => `public_id="${folder}/${p}*"`)
      .join(" OR ");
    return `${base} AND public_id="${folder}/${node.parentPrefix}*" AND NOT (${excludes})`;
  }
  if (node.type === "rest_complement") {
    return `${base} AND NOT (public_id="${folder}/signup-*" OR public_id="${folder}/user-*")`;
  }
  if (node.type === "bytes_range") {
    const rangeExpr =
      node.high === null
        ? `bytes:{${node.low} TO *}`
        : `${node.inclusiveLow ? "[" : "{"}${node.low} TO ${node.high}]`;
    const byteClause = `bytes:${rangeExpr}`;
    if (node.baseClause) {
      return `${base} AND ${node.baseClause} AND ${byteClause}`;
    }
    return `${base} AND ${byteClause}`;
  }
  throw createOpsError(500, "Unknown tie partition node type", "INVALID_TIE_NODE");
};

const extractBaseClauseForByteSplit = (node) => {
  const folder = imageStorageService.MANAGED_PROFILE_FOLDER;
  if (node.type === "prefix") {
    return `public_id="${folder}/${node.prefix}*"`;
  }
  if (node.type === "prefix_remainder") {
    const excludes = (node.excludedPrefixes || [])
      .map((p) => `public_id="${folder}/${p}*"`)
      .join(" OR ");
    return `public_id="${folder}/${node.parentPrefix}*" AND NOT (${excludes})`;
  }
  if (node.type === "rest_complement") {
    return `NOT (public_id="${folder}/signup-*" OR public_id="${folder}/user-*")`;
  }
  if (node.type === "bytes_range") {
    return node.baseClause || null;
  }
  return null;
};

const subdivideTieNode = (node) => {
  if (node.type === "prefix" && (node.depth || 1) < 3) {
    const nextDepth = (node.depth || 1) + 1;
    const children = HEX_CHARS.map((ch) => ({
      type: "prefix",
      prefix: `${node.prefix}${ch}`,
      depth: nextDepth,
      tieSecondIso: node.tieSecondIso,
    }));
    children.push({
      type: "prefix_remainder",
      parentPrefix: node.prefix,
      excludedPrefixes: HEX_CHARS.map((ch) => `${node.prefix}${ch}`),
      depth: nextDepth,
      tieSecondIso: node.tieSecondIso,
    });
    return children;
  }

  const baseClause = extractBaseClauseForByteSplit(node);
  if (node.type !== "bytes_range") {
    return [
      {
        type: "bytes_range",
        low: 0,
        high: MAX_UPLOAD_BYTES_BOUND,
        inclusiveLow: true,
        baseClause,
        tieSecondIso: node.tieSecondIso,
      },
      {
        type: "bytes_range",
        low: MAX_UPLOAD_BYTES_BOUND,
        high: null,
        inclusiveLow: false,
        baseClause,
        tieSecondIso: node.tieSecondIso,
      },
    ];
  }

  if (node.high === null) {
    const upper = Math.max(node.low + 1, node.low * 2 || MAX_UPLOAD_BYTES_BOUND * 2);
    return [
      {
        type: "bytes_range",
        low: node.low,
        high: upper,
        inclusiveLow: false,
        baseClause,
        tieSecondIso: node.tieSecondIso,
      },
      {
        type: "bytes_range",
        low: upper,
        high: null,
        inclusiveLow: false,
        baseClause,
        tieSecondIso: node.tieSecondIso,
      },
    ];
  }

  const minBound = node.inclusiveLow ? node.low : node.low + 1;
  if (minBound >= node.high) {
    // Cannot split identical-second, identical-prefix, identical-byte bucket further
    return null;
  }

  const mid = Math.floor((minBound + node.high) / 2);
  return [
    {
      type: "bytes_range",
      low: node.low,
      high: mid,
      inclusiveLow: node.inclusiveLow,
      baseClause,
      tieSecondIso: node.tieSecondIso,
    },
    {
      type: "bytes_range",
      low: mid,
      high: node.high,
      inclusiveLow: false,
      baseClause,
      tieSecondIso: node.tieSecondIso,
    },
  ];
};

/**
 * Checks whether any User or unexpired PendingUpload currently owns or claims publicId.
 */
const findAssetReferenceStatus = async ({
  publicId,
  session = null,
  now = new Date(),
  UserModel = User,
  PendingUploadModel = PendingUpload,
} = {}) => {
  const normalizedPublicId = typeof publicId === "string" ? publicId.trim() : "";
  if (!normalizedPublicId) {
    throw createOpsError(400, "publicId is required for reference check");
  }

  const sessionOpts = session ? { session } : {};
  let userQuery = UserModel.findOne(
    { profileImagePublicId: normalizedPublicId },
    { _id: 1, profileImageUrl: 1, profileImagePublicId: 1 },
    sessionOpts
  );
  if (!session) userQuery = applyQueryReadOptions(userQuery);
  let activeUser = await userQuery;

  // Defensive fallback for legacy URLs referencing this publicId without backfilled field
  if (!activeUser && typeof UserModel.find === "function") {
    let urlCandidatesQuery = UserModel.find(
      {
        profileImageUrl: {
          $regex: escapeRegex(normalizedPublicId),
          $options: "i",
        },
      },
      { _id: 1, profileImageUrl: 1, profileImagePublicId: 1 },
      sessionOpts
    );
    if (!session) urlCandidatesQuery = applyQueryReadOptions(urlCandidatesQuery);
    const candidates = await urlCandidatesQuery;
    const customHosts = getAllowedCustomHostsFromEnv();
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    for (const candidate of candidates || []) {
      const parsed = uploadClaimService.parseLegacyCloudinaryProfileUrl(
        candidate.profileImageUrl,
        cloudName,
        customHosts
      );
      if (parsed.publicId === normalizedPublicId) {
        activeUser = candidate;
        break;
      }
    }
  }

  let pendingQuery = PendingUploadModel.findOne(
    {
      publicId: normalizedPublicId,
      $or: [
        { status: "pending", expiresAt: { $gt: now } },
        { status: "uploading", uploadLeaseExpiresAt: { $gt: now } },
      ],
    },
    { _id: 1, status: 1, ownerUserId: 1 },
    sessionOpts
  );
  if (!session) pendingQuery = applyQueryReadOptions(pendingQuery);
  const activePending = await pendingQuery;

  return {
    isReferenced: Boolean(activeUser || activePending),
    activeUser: activeUser || null,
    activePending: activePending || null,
  };
};

const emitAlertWebhook = async ({ event, payload, fetchFn = global.fetch } = {}) => {
  const url =
    typeof process.env.CLEANUP_ALERT_WEBHOOK_URL === "string"
      ? process.env.CLEANUP_ALERT_WEBHOOK_URL.trim()
      : "";
  if (!url || typeof fetchFn !== "function") {
    return false;
  }
  try {
    await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, at: new Date().toISOString(), ...payload }),
    });
    return true;
  } catch {
    return false;
  }
};

const fetchLegacyMigrationPage = async ({
  UserModel,
  filter,
  projection,
  fetchSize,
}) => {
  let query = UserModel.find(filter, projection);
  if (query && typeof query.sort === "function") {
    query = query.sort({ _id: 1 });
  }
  if (query && typeof query.limit === "function") {
    query = query.limit(fetchSize);
  }
  query = applyQueryReadOptions(query);
  const rows = await query;
  return Array.isArray(rows) ? rows : [];
};

/**
 * Classifies and optionally backfills profileImagePublicId + profileImageAssetSource
 * + AssetCleanupFence for existing User records before enabling automated cleanup.
 * Uses bounded _id keyset pagination so mutations during --apply never skip or re-scan records.
 */
const migrateLegacyProfilePublicIds = async ({
  dryRun = true,
  maxRecords = DEFAULT_LEGACY_MIGRATION_LIMIT,
  batchSize = DEFAULT_LEGACY_MIGRATION_BATCH_SIZE,
  startAfterId = null,
  UserModel = User,
  AssetCleanupFenceModel = AssetCleanupFence,
} = {}) => {
  const isDryRun = dryRun !== false;
  const parsedLimit = Number(maxRecords);
  if (
    !Number.isInteger(parsedLimit) ||
    parsedLimit < 1 ||
    parsedLimit > MAX_LEGACY_MIGRATION_LIMIT
  ) {
    throw createOpsError(
      400,
      `maxRecords must be an integer between 1 and ${MAX_LEGACY_MIGRATION_LIMIT}`,
      "INVALID_MIGRATION_LIMIT"
    );
  }

  const parsedBatchSize = Number(batchSize);
  if (
    !Number.isInteger(parsedBatchSize) ||
    parsedBatchSize < 1 ||
    parsedBatchSize > MAX_LEGACY_MIGRATION_LIMIT
  ) {
    throw createOpsError(
      400,
      `batchSize must be an integer between 1 and ${MAX_LEGACY_MIGRATION_LIMIT}`,
      "INVALID_MIGRATION_BATCH_SIZE"
    );
  }

  let cursorId = null;
  if (startAfterId !== null && startAfterId !== undefined && startAfterId !== "") {
    if (
      typeof mongoose.Types?.ObjectId?.isValid === "function" &&
      !mongoose.Types.ObjectId.isValid(String(startAfterId))
    ) {
      throw createOpsError(400, "startAfterId must be a valid ObjectId", "INVALID_CURSOR_ID");
    }
    cursorId =
      typeof startAfterId === "string"
        ? new mongoose.Types.ObjectId(startAfterId)
        : startAfterId;
  }

  const effectiveBatchSize = Math.min(parsedBatchSize, parsedLimit);
  const projection = {
    _id: 1,
    profileImageUrl: 1,
    profileImagePublicId: 1,
    profileImageAssetSource: 1,
  };

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const customHosts = getAllowedCustomHostsFromEnv();
  const counts = {
    totalScanned: 0,
    cloudinaryManaged: 0,
    legacyLocal: 0,
    legacyExternal: 0,
    inlineData: 0,
    unclassified: 0,
    updated: 0,
  };

  let batchesProcessed = 0;
  let hasMore = false;
  let lastScannedId = cursorId;

  while (counts.totalScanned < parsedLimit) {
    const remainingBudget = parsedLimit - counts.totalScanned;
    const take = Math.min(effectiveBatchSize, remainingBudget);
    const filter = {
      profileImageUrl: { $ne: null },
      profileImagePublicId: null,
      ...(lastScannedId !== null && lastScannedId !== undefined
        ? { _id: { $gt: lastScannedId } }
        : {}),
    };

    const rawPage = await fetchLegacyMigrationPage({
      UserModel,
      filter,
      projection,
      fetchSize: take + 1,
    });

    if (rawPage.length === 0) {
      hasMore = false;
      break;
    }

    const pageHasExtra = rawPage.length > take;
    const pageDocs = pageHasExtra ? rawPage.slice(0, take) : rawPage;
    batchesProcessed += 1;

    for (const user of pageDocs) {
      lastScannedId = user._id;
      counts.totalScanned += 1;
      const parsed = uploadClaimService.parseLegacyCloudinaryProfileUrl(
        user.profileImageUrl,
        cloudName,
        customHosts
      );

      if (parsed.classification === "cloudinary_managed" && parsed.publicId) {
        counts.cloudinaryManaged += 1;
        if (!isDryRun) {
          await UserModel.updateOne(
            { _id: user._id, profileImageUrl: user.profileImageUrl },
            {
              $set: {
                profileImagePublicId: parsed.publicId,
                profileImageAssetSource: "cloudinary_managed",
              },
            },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          await AssetCleanupFenceModel.findOneAndUpdate(
            { publicId: parsed.publicId },
            {
              $setOnInsert: {
                publicId: parsed.publicId,
                state: "referenced",
                ownerUserId: user._id,
                referencedByUserId: user._id,
                fenceEpoch: 1,
                releaseGeneration: 0,
                cleanupRequested: false,
                isPurgeable: false,
              },
            },
            { upsert: true, writeConcern: MAJORITY_WRITE_CONCERN }
          );
          counts.updated += 1;
        }
      } else if (parsed.classification === "legacy_local") {
        counts.legacyLocal += 1;
        if (!isDryRun) {
          await UserModel.updateOne(
            { _id: user._id },
            { $set: { profileImageAssetSource: "legacy_local" } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          counts.updated += 1;
        }
      } else if (parsed.classification === "legacy_external") {
        counts.legacyExternal += 1;
        if (!isDryRun) {
          await UserModel.updateOne(
            { _id: user._id },
            { $set: { profileImageAssetSource: "legacy_external" } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          counts.updated += 1;
        }
      } else if (parsed.classification === "inline_data") {
        counts.inlineData += 1;
        if (!isDryRun) {
          await UserModel.updateOne(
            { _id: user._id },
            { $set: { profileImageAssetSource: "inline_data" } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          counts.updated += 1;
        }
      } else {
        counts.unclassified += 1;
        if (!isDryRun) {
          await UserModel.updateOne(
            { _id: user._id },
            { $set: { profileImageAssetSource: "legacy_unclassified" } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
        }
      }
    }

    if (!pageHasExtra) {
      hasMore = false;
      break;
    }

    if (counts.totalScanned >= parsedLimit) {
      hasMore = true;
      break;
    }
  }

  const limitReached = counts.totalScanned >= parsedLimit;
  const incomplete = Boolean(hasMore);
  const completed = !incomplete;

  return {
    dryRun: isDryRun,
    ...counts,
    configuredLimit: parsedLimit,
    batchSize: effectiveBatchSize,
    batchesProcessed,
    limitReached,
    hasMore: incomplete,
    completed,
    incomplete,
    status: incomplete ? "incomplete_limit_reached" : "completed",
    nextCursorId:
      incomplete && lastScannedId !== null && lastScannedId !== undefined
        ? String(lastScannedId)
        : null,
  };
};

/**
 * Transitions expired PendingUpload records (uploading/pending) into Outbox cleanly.
 */
const reapExpiredPendingUploads = async ({
  maxItems = 25,
  now = new Date(),
  PendingUploadModel = PendingUpload,
  AssetCleanupFenceModel = AssetCleanupFence,
  AssetCleanupOutboxModel = AssetCleanupOutbox,
} = {}) => {
  const candidates = await PendingUploadModel.find({
    $or: [
      { status: "uploading", uploadLeaseExpiresAt: { $lte: now } },
      { status: "pending", expiresAt: { $lte: now } },
    ],
  })
    .limit(maxItems);

  let queued = 0;

  for (const doc of candidates || []) {
    const claimed = await PendingUploadModel.findOneAndUpdate(
      { _id: doc._id, status: doc.status },
      { $set: { status: "cleanup_queued" } },
      { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
    );
    if (!claimed) continue;

    await AssetCleanupFenceModel.updateOne(
      { publicId: doc.publicId, state: "uploading_intent" },
      {
        $set: {
          state: "cleanup_pending",
          cleanupRequested: true,
          unreferencedAt: now,
        },
        $inc: { fenceEpoch: 1 },
      },
      { writeConcern: MAJORITY_WRITE_CONCERN }
    );

    const reason =
      doc.status === "uploading"
        ? doc.abortedAt
          ? "aborted_upload"
          : "expired_uploading"
        : "expired_pending";

    try {
      await AssetCleanupOutboxModel.create(
        [
          {
            dedupeKey: `pending_expired:${String(doc._id)}`,
            assetType: doc.storageDriver === "local" ? "local" : "cloudinary",
            publicId: doc.storageDriver === "cloudinary" ? doc.publicId : null,
            localUrl: doc.storageDriver === "local" ? doc.imageUrl : null,
            userId: doc.ownerUserId || null,
            reason,
            status: "pending",
            nextRetryAt: now,
            isPurgeable: false,
          },
        ],
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      queued += 1;
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }

  return { scanned: (candidates || []).length, queued };
};

const acquireGlobalModeLease = async ({
  targetMode,
  workerId,
  now = new Date(),
  ReconciliationStateModel = ReconciliationState,
} = {}) => {
  const id = ReconciliationState.DEFAULT_SINGLETON_ID;

  if (targetMode === "phase_a_listing") {
    await ReconciliationStateModel.updateOne(
      {
        _id: id,
        mode: "phase_b_deleting",
        leaseExpiresAt: { $gt: now },
        phaseARequestedAt: null,
      },
      { $set: { phaseARequestedAt: now } },
      { writeConcern: MAJORITY_WRITE_CONCERN }
    );
  }

  const preExisting = await ReconciliationStateModel.findOne({ _id: id });
  const stealingExpiredPhaseB = Boolean(
    targetMode === "phase_a_listing" &&
      preExisting &&
      preExisting.mode === "phase_b_deleting" &&
      preExisting.leaseExpiresAt &&
      preExisting.leaseExpiresAt.getTime() <= now.getTime()
  );

  try {
    const acquired = await ReconciliationStateModel.findOneAndUpdate(
      {
        _id: id,
        $or: [
          { mode: "idle" },
          {
            mode: { $in: ["phase_a_listing", "phase_b_deleting"] },
            leaseExpiresAt: { $lte: now },
          },
        ],
      },
      {
        $set: {
          mode: targetMode,
          activeWorkerId: workerId,
          leaseOwnerHost: getWorkerHostLabel(),
          leaseExpiresAt: new Date(now.getTime() + GLOBAL_LEASE_MS),
          lastAttemptAt: now,
          ...(targetMode === "phase_a_listing" ? { phaseARequestedAt: null } : {}),
          ...(stealingExpiredPhaseB
            ? {
                takeoverCooldownUntil: new Date(
                  now.getTime() + TAKEOVER_COOLDOWN_MS
                ),
              }
            : {}),
        },
        $inc: { globalEpoch: 1 },
        $setOnInsert: {
          _id: id,
          fullScanCount: 0,
          cursorCreatedAtIso: ReconciliationState.EPOCH_ISO,
        },
      },
      {
        upsert: true,
        returnDocument: "after",
        writeConcern: MAJORITY_WRITE_CONCERN,
      }
    );
    return acquired;
  } catch (err) {
    if (err?.code === 11000) {
      return null;
    }
    throw err;
  }
};

const renewGlobalModeLease = async ({
  expectedMode,
  workerId,
  globalEpoch,
  now = new Date(),
  ReconciliationStateModel = ReconciliationState,
} = {}) => {
  return await ReconciliationStateModel.findOneAndUpdate(
    {
      _id: ReconciliationState.DEFAULT_SINGLETON_ID,
      mode: expectedMode,
      activeWorkerId: workerId,
      globalEpoch,
    },
    {
      $set: {
        leaseExpiresAt: new Date(now.getTime() + GLOBAL_LEASE_MS),
      },
    },
    { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
  );
};

const releaseGlobalModeLease = async ({
  expectedMode,
  workerId,
  globalEpoch,
  extraSet = {},
  ReconciliationStateModel = ReconciliationState,
} = {}) => {
  return await ReconciliationStateModel.updateOne(
    {
      _id: ReconciliationState.DEFAULT_SINGLETON_ID,
      mode: expectedMode,
      activeWorkerId: workerId,
      globalEpoch,
    },
    {
      $set: {
        mode: "idle",
        activeWorkerId: null,
        leaseExpiresAt: null,
        ...extraSet,
      },
    },
    { writeConcern: MAJORITY_WRITE_CONCERN }
  );
};

/**
 * Transitions a fenced or stale-referenced asset safely prior to external destroy.
 */
const prepareFenceForOutboxDeletion = async ({
  outbox,
  workerId,
  nowFn = () => new Date(),
  models = {},
} = {}) => {
  const UserModel = models.User || User;
  const PendingUploadModel = models.PendingUpload || PendingUpload;
  const AssetCleanupFenceModel = models.AssetCleanupFence || AssetCleanupFence;
  const mongooseRef = models.mongoose || mongoose;

  const publicId = outbox.publicId;
  const now = nowFn();

  // Attempt direct acquisition from cleanup_pending, expired fenced, deleting_retry_wait, deleting_unverified, or expired deleting
  let fence = null;

  const existing = await AssetCleanupFenceModel.findOne({ publicId });

  if (!existing) {
    try {
      const createdDocs = await AssetCleanupFenceModel.create(
        [
          {
            publicId,
            state: "fenced",
            workerId,
            leaseExpiresAt: new Date(now.getTime() + FENCE_LEASE_MS),
            fenceEpoch: 1,
            releaseGeneration: 0,
            cleanupRequested: false,
            isPurgeable: false,
          },
        ],
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      fence = Array.isArray(createdDocs) ? createdDocs[0] : createdDocs;
    } catch (err) {
      if (err?.code === 11000) {
        return { action: "skip_contended" };
      }
      throw err;
    }
  } else if (
    existing.state === "cleanup_pending" ||
    (existing.state === "fenced" &&
      existing.leaseExpiresAt &&
      existing.leaseExpiresAt.getTime() <= now.getTime())
  ) {
    fence = await AssetCleanupFenceModel.findOneAndUpdate(
      {
        _id: existing._id,
        publicId,
        state: existing.state,
        fenceEpoch: existing.fenceEpoch,
      },
      {
        $set: {
          state: "fenced",
          workerId,
          leaseExpiresAt: new Date(now.getTime() + FENCE_LEASE_MS),
        },
        $inc: { fenceEpoch: 1 },
      },
      { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
    );
  } else if (
    existing.state === "deleting_retry_wait" ||
    existing.state === "deleting_unverified" ||
    (existing.state === "deleting" &&
      existing.leaseExpiresAt &&
      existing.leaseExpiresAt.getTime() <= now.getTime())
  ) {
    // Re-verify non-reference before moving into active deleting lease
    const refCheck = await findAssetReferenceStatus({
      publicId,
      now,
      UserModel,
      PendingUploadModel,
    });
    if (refCheck.isReferenced) {
      return { action: "abort_referenced", refCheck };
    }

    fence = await AssetCleanupFenceModel.findOneAndUpdate(
      {
        _id: existing._id,
        publicId,
        state: existing.state,
        fenceEpoch: existing.fenceEpoch,
      },
      {
        $set: {
          state: "deleting",
          workerId,
          leaseExpiresAt: new Date(now.getTime() + FENCE_LEASE_MS),
          deletingStartedAt: existing.deletingStartedAt || now,
        },
        $inc: { fenceEpoch: 1 },
      },
      { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
    );
    return fence && fence.state === "deleting" && fence.workerId === workerId
      ? { action: "ready_to_destroy", fence }
      : { action: "skip_contended" };
  } else if (existing.state === "deleted") {
    const refCheck = await findAssetReferenceStatus({
      publicId,
      now,
      UserModel,
      PendingUploadModel,
    });
    if (refCheck.isReferenced) {
      return { action: "abort_referenced", refCheck };
    }
    return { action: "already_deleted", fence: existing };
  } else if (existing.state === "referenced") {
    // Self-healing transactional check for stale "referenced" fence with pending outbox
    const session = await mongooseRef.startSession();
    let healedFence = null;
    let isLive = false;
    try {
      await session.withTransaction(async () => {
        const refCheck = await findAssetReferenceStatus({
          publicId,
          session,
          now: nowFn(),
          UserModel,
          PendingUploadModel,
        });
        if (refCheck.isReferenced) {
          isLive = true;
          return;
        }
        healedFence = await AssetCleanupFenceModel.findOneAndUpdate(
          {
            publicId,
            state: "referenced",
            fenceEpoch: existing.fenceEpoch,
          },
          {
            $set: {
              state: "fenced",
              workerId,
              leaseExpiresAt: new Date(nowFn().getTime() + FENCE_LEASE_MS),
              referencedByUserId: null,
            },
            $inc: { fenceEpoch: 1 },
          },
          { session, returnDocument: "after" }
        );
      }, DURABLE_TX_OPTIONS);
    } finally {
      await session.endSession();
    }

    if (isLive) return { action: "abort_referenced" };
    if (!healedFence) return { action: "skip_contended" };
    fence = healedFence;
  } else {
    return { action: "skip_contended" };
  }

  // Must hold an active "fenced" lease owned by this worker to enter Tx_pre_dispatch
  if (!fence || fence.state !== "fenced" || fence.workerId !== workerId) {
    return { action: "skip_contended" };
  }

  // Tx_pre_dispatch: atomically check User/PendingUpload and move fenced -> deleting (or restore)
  const capturedFenceEpoch = fence.fenceEpoch;
  const session = await mongooseRef.startSession();
  let outcome = { action: "skip_contended" };

  try {
    await session.withTransaction(async () => {
      const txNow = nowFn();
      const freshFence = await AssetCleanupFenceModel.findOne(
        { publicId },
        null,
        { session }
      );
      if (
        !freshFence ||
        freshFence.state !== "fenced" ||
        freshFence.workerId !== workerId ||
        freshFence.fenceEpoch !== capturedFenceEpoch
      ) {
        outcome = { action: "skip_contended" };
        return;
      }

      const refCheck = await findAssetReferenceStatus({
        publicId,
        session,
        now: txNow,
        UserModel,
        PendingUploadModel,
      });

      if (refCheck.isReferenced) {
        // Any active User or unexpired PendingUpload MUST abort deletion and restore safely; never fall through to "deleting".
        const isUserOwned = Boolean(refCheck.activeUser);
        const targetState = isUserOwned ? "referenced" : "uploading_intent";
        const restored = await AssetCleanupFenceModel.updateOne(
          {
            _id: freshFence._id,
            state: "fenced",
            workerId,
            fenceEpoch: capturedFenceEpoch,
          },
          {
            $set: {
              state: targetState,
              referencedByUserId: refCheck.activeUser?._id || null,
              ownerUserId: isUserOwned
                ? refCheck.activeUser._id
                : refCheck.activePending?.ownerUserId ||
                  freshFence.ownerUserId ||
                  null,
              cleanupRequested: false,
              workerId: null,
              leaseExpiresAt: null,
            },
            $inc: { fenceEpoch: 1 },
          },
          { session }
        );
        outcome =
          restored.matchedCount === 1
            ? { action: "abort_referenced", refCheck }
            : { action: "skip_contended" };
        return;
      }

      // Unreferenced -> enter irreversible deletion window (state: "deleting")
      const moved = await AssetCleanupFenceModel.findOneAndUpdate(
        {
          _id: freshFence._id,
          state: "fenced",
          workerId,
          fenceEpoch: capturedFenceEpoch,
        },
        {
          $set: {
            state: "deleting",
            workerId,
            leaseExpiresAt: new Date(txNow.getTime() + FENCE_LEASE_MS),
            deletingStartedAt: txNow,
            cleanupRequested: false,
          },
          $inc: { fenceEpoch: 1 },
        },
        { session, returnDocument: "after" }
      );

      outcome = moved
        ? { action: "ready_to_destroy", fence: moved }
        : { action: "skip_contended" };
    }, DURABLE_TX_OPTIONS);
  } finally {
    await session.endSession();
  }

  return outcome;
};

/**
 * Runs a bounded Phase B cleanup batch over eligible AssetCleanupOutbox items.
 */
const runCleanupOutboxBatch = async ({
  maxItems = DEFAULT_OUTBOX_BATCH_LIMIT,
  timeBudgetMs = DEFAULT_OUTBOX_TIME_BUDGET_MS,
  maxAttempts = DEFAULT_MAX_OUTBOX_ATTEMPTS,
  workerId = crypto.randomUUID(),
  nowFn = () => new Date(),
  cloudinaryClient = null,
  storageDriver = null,
  models = {},
  storageService = imageStorageService,
} = {}) => {
  const UserModel = models.User || User;
  const OutboxModel = models.AssetCleanupOutbox || AssetCleanupOutbox;
  const FenceModel = models.AssetCleanupFence || AssetCleanupFence;
  const StateModel = models.ReconciliationState || ReconciliationState;

  try {
    await uploadClaimService.assertLegacyMigrationGateOpen({ UserModel });
  } catch (err) {
    await StateModel.updateOne(
      { _id: ReconciliationState.DEFAULT_SINGLETON_ID },
      { $set: { blockedReason: "unmigrated_or_unclassified_legacy_urls" } },
      { upsert: true, writeConcern: MAJORITY_WRITE_CONCERN }
    ).catch(() => {});
    return {
      blocked: true,
      reason: err?.code || "LEGACY_MIGRATION_BLOCKED",
      processed: 0,
      deleted: 0,
      unverified: 0,
      retried: 0,
      deadLettered: 0,
      abortedReferenced: 0,
    };
  }

  const startMs = nowFn().getTime();
  const globalLease = await acquireGlobalModeLease({
    targetMode: "phase_b_deleting",
    workerId,
    now: nowFn(),
    ReconciliationStateModel: StateModel,
  });

  if (!globalLease) {
    return {
      skipped: true,
      reason: "global_lease_held",
      processed: 0,
      deleted: 0,
      unverified: 0,
      retried: 0,
      deadLettered: 0,
      abortedReferenced: 0,
    };
  }

  const myGlobalEpoch = globalLease.globalEpoch;
  const summary = {
    processed: 0,
    deleted: 0,
    unverified: 0,
    retried: 0,
    deadLettered: 0,
    abortedReferenced: 0,
    skippedContended: 0,
    yieldedToPhaseA: false,
  };

  const attemptedOutboxIdsThisBatch = [];

  try {
    for (let i = 0; i < maxItems; i += 1) {
      const now = nowFn();
      if (now.getTime() - startMs >= timeBudgetMs) {
        break;
      }

      // Renew & check global Phase B lease and Phase A priority request
      const renewedGlobal = await renewGlobalModeLease({
        expectedMode: "phase_b_deleting",
        workerId,
        globalEpoch: myGlobalEpoch,
        now,
        ReconciliationStateModel: StateModel,
      });

      if (!renewedGlobal) {
        break;
      }
      if (renewedGlobal.phaseARequestedAt) {
        summary.yieldedToPhaseA = true;
        break;
      }
      const remainingMs =
        renewedGlobal.leaseExpiresAt instanceof Date
          ? renewedGlobal.leaseExpiresAt.getTime() - now.getTime()
          : 0;
      if (remainingMs < MIN_DISPATCH_LEASE_REMAINING_MS) {
        break;
      }

      const outbox = await OutboxModel.findOneAndUpdate(
        {
          status: "pending",
          nextRetryAt: { $lte: now },
          $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }],
          ...(attemptedOutboxIdsThisBatch.length > 0
            ? { _id: { $nin: attemptedOutboxIdsThisBatch } }
            : {}),
        },
        {
          $set: {
            lockedByWorkerId: workerId,
            lockedUntil: new Date(now.getTime() + FENCE_LEASE_MS),
          },
          $inc: { lockEpoch: 1 },
        },
        {
          sort: { nextRetryAt: 1 },
          returnDocument: "after",
          writeConcern: MAJORITY_WRITE_CONCERN,
        }
      );

      if (!outbox) {
        break;
      }

      attemptedOutboxIdsThisBatch.push(outbox._id);
      summary.processed += 1;
      const myLockEpoch = outbox.lockEpoch;

      // Legacy local asset branch
      if (outbox.assetType === "local") {
        const effectiveDriver =
          storageDriver || uploadMiddleware.getEffectiveStorageDriver();
        if (effectiveDriver === "local" && outbox.localUrl) {
          await uploadMiddleware.removeUploadedFileByUrl(outbox.localUrl);
        }
        await OutboxModel.updateOne(
          { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
          {
            $set: {
              status: "cleaned",
              cleanedReason:
                effectiveDriver === "local"
                  ? "local_file_removed"
                  : "non_persistent_cloudinary_mode",
              lockedByWorkerId: null,
              lockedUntil: null,
              isPurgeable: true,
              purgeAfter: new Date(now.getTime() + PURGE_AUDIT_RETENTION_MS),
            },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        summary.deleted += 1;
        continue;
      }

      const prep = await prepareFenceForOutboxDeletion({
        outbox,
        workerId,
        nowFn,
        models: { ...models, AssetCleanupFence: FenceModel, User: UserModel },
      });

      if (prep.action === "skip_contended") {
        await OutboxModel.updateOne(
          { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
          { $set: { lockedByWorkerId: null, lockedUntil: null } },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        summary.skippedContended += 1;
        continue;
      }

      if (prep.action === "abort_referenced") {
        await OutboxModel.updateOne(
          { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
          {
            $set: {
              status: "aborted_still_referenced",
              cleanedReason: "still_referenced_at_pre_dispatch",
              lockedByWorkerId: null,
              lockedUntil: null,
            },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        summary.abortedReferenced += 1;
        continue;
      }

      if (prep.action === "already_deleted") {
        await OutboxModel.updateOne(
          { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
          {
            $set: {
              status: "cleaned",
              cleanedReason: "already_deleted_fence",
              lockedByWorkerId: null,
              lockedUntil: null,
              isPurgeable: true,
              purgeAfter: new Date(now.getTime() + PURGE_AUDIT_RETENTION_MS),
            },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        summary.deleted += 1;
        continue;
      }

      const activeFence = prep.fence;
      const myFenceEpoch = activeFence.fenceEpoch;

      // Final pre-dispatch lease check right before issuing external HTTP destroy
      const dispatchNow = nowFn();
      const preDispatchGlobal = await StateModel.findOne({
        _id: ReconciliationState.DEFAULT_SINGLETON_ID,
        mode: "phase_b_deleting",
        activeWorkerId: workerId,
        globalEpoch: myGlobalEpoch,
      });
      const dispatchRemainingMs =
        preDispatchGlobal?.leaseExpiresAt instanceof Date
          ? preDispatchGlobal.leaseExpiresAt.getTime() - dispatchNow.getTime()
          : 0;
      if (!preDispatchGlobal || dispatchRemainingMs < MIN_DISPATCH_LEASE_REMAINING_MS) {
        // Release fence cleanly back to deleting_retry_wait before aborting
        await FenceModel.updateOne(
          {
            publicId: outbox.publicId,
            state: "deleting",
            workerId,
            fenceEpoch: myFenceEpoch,
          },
          {
            $set: {
              state: "deleting_retry_wait",
              workerId: null,
              leaseExpiresAt: null,
            },
            $inc: { fenceEpoch: 1 },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        await OutboxModel.updateOne(
          { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
          { $set: { lockedByWorkerId: null, lockedUntil: null } },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        break;
      }

      try {
        const destroyRes = await storageService.destroyProfileImageAsset({
          publicId: outbox.publicId,
          client: cloudinaryClient,
        });
        const doneAt = nowFn();
        const purgeAfter = new Date(doneAt.getTime() + PURGE_AUDIT_RETENTION_MS);

        if (destroyRes.outcome === "ok") {
          const fenceUpd = await FenceModel.updateOne(
            {
              publicId: outbox.publicId,
              state: "deleting",
              workerId,
              fenceEpoch: myFenceEpoch,
            },
            {
              $set: {
                state: "deleted",
                workerId: null,
                leaseExpiresAt: null,
                deletedAt: doneAt,
                isPurgeable: true,
                purgeAfter,
              },
              $inc: { fenceEpoch: 1 },
            },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );

          if (fenceUpd.matchedCount === 1) {
            await OutboxModel.updateOne(
              { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
              {
                $set: {
                  status: "cleaned",
                  cloudinaryResult: "ok",
                  cleanedReason: "deleted",
                  lockedByWorkerId: null,
                  lockedUntil: null,
                  isPurgeable: true,
                  purgeAfter,
                },
              },
              { writeConcern: MAJORITY_WRITE_CONCERN }
            );
            summary.deleted += 1;
          }
        } else {
          // "not found" -> NEVER discard tombstone or re-enable referenceability
          const fenceUpd = await FenceModel.updateOne(
            {
              publicId: outbox.publicId,
              state: "deleting",
              workerId,
              fenceEpoch: myFenceEpoch,
            },
            {
              $set: {
                state: "deleting_unverified",
                workerId: null,
                leaseExpiresAt: null,
              },
              $inc: { fenceEpoch: 1 },
            },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );

          if (fenceUpd.matchedCount === 1) {
            await OutboxModel.updateOne(
              { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
              {
                $set: {
                  status: "tombstone_unverified",
                  cloudinaryResult: "not_found",
                  cleanedReason: "not_found_after_destroy",
                  lockedByWorkerId: null,
                  lockedUntil: null,
                  isPurgeable: false,
                  purgeAfter: null,
                },
              },
              { writeConcern: MAJORITY_WRITE_CONCERN }
            );
            summary.unverified += 1;
          }
        }
      } catch (destroyErr) {
        const failAt = nowFn();
        const nextAttempts = (outbox.attempts || 0) + 1;
        const isDeadLetter = nextAttempts >= maxAttempts;
        const backoffMs =
          destroyErr?.status === 429 && destroyErr?.retryAfterMs
            ? destroyErr.retryAfterMs
            : Math.min(60_000 * 2 ** (nextAttempts - 1), 6 * 60 * 60 * 1000);

        const fenceUpd = await FenceModel.updateOne(
          {
            publicId: outbox.publicId,
            state: "deleting",
            workerId,
            fenceEpoch: myFenceEpoch,
          },
          {
            $set: {
              state: "deleting_retry_wait",
              workerId: null,
              leaseExpiresAt: null,
            },
            $inc: { fenceEpoch: 1 },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );

        if (fenceUpd.matchedCount === 1) {
          await OutboxModel.updateOne(
            { _id: outbox._id, lockedByWorkerId: workerId, lockEpoch: myLockEpoch },
            {
              $set: {
                status: isDeadLetter ? "dead_letter" : "pending",
                attempts: nextAttempts,
                nextRetryAt: new Date(failAt.getTime() + backoffMs),
                lastErrorCode: String(destroyErr?.code || "CLOUDINARY_ERROR"),
                lastErrorMessage: sanitizeErrorMessage(destroyErr),
                lockedByWorkerId: null,
                lockedUntil: null,
                isPurgeable: false,
              },
            },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );

          if (isDeadLetter) {
            summary.deadLettered += 1;
            await emitAlertWebhook({
              event: "asset_cleanup_dead_letter",
              payload: {
                reason: outbox.reason,
                attempts: nextAttempts,
                errorCode: String(destroyErr?.code || "CLOUDINARY_ERROR"),
              },
            });
          } else {
            summary.retried += 1;
          }
        }
      }
    }
  } finally {
    await releaseGlobalModeLease({
      expectedMode: "phase_b_deleting",
      workerId,
      globalEpoch: myGlobalEpoch,
      ReconciliationStateModel: StateModel,
    }).catch(() => {});
  }

  return summary;
};

/**
 * Enqueues or reactivates an unreferenced asset discovered during Phase A Search sweep.
 */
const enqueueOrReactivateDiscoveredAsset = async ({
  publicId,
  sweepId,
  now = new Date(),
  UserModel = User,
  PendingUploadModel = PendingUpload,
  OutboxModel = AssetCleanupOutbox,
} = {}) => {
  const refCheck = await findAssetReferenceStatus({
    publicId,
    now,
    UserModel,
    PendingUploadModel,
  });

  if (refCheck.isReferenced) {
    return "skipped_referenced";
  }

  // Late discovery reactivation path for existing tombstone_unverified outbox
  const reactivated = await OutboxModel.findOneAndUpdate(
    { publicId, status: "tombstone_unverified" },
    {
      $set: {
        status: "pending",
        attempts: 0,
        nextRetryAt: now,
        reactivatedAt: now,
        reactivatedBySweepId: sweepId,
        lockedByWorkerId: null,
        lockedUntil: null,
        isPurgeable: false,
      },
      $inc: { reactivationCount: 1 },
    },
    { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
  );

  if (reactivated) {
    return "reactivated_tombstone";
  }

  try {
    await OutboxModel.create(
      [
        {
          dedupeKey: `tag_sweep:${sweepId}:${publicId}`,
          assetType: "cloudinary",
          publicId,
          reason: "late_discovered_asset",
          status: "pending",
          nextRetryAt: now,
          isPurgeable: false,
        },
      ],
      { writeConcern: MAJORITY_WRITE_CONCERN }
    );
    return "enqueued";
  } catch (err) {
    if (err?.code === 11000) {
      return "deduped";
    }
    throw err;
  }
};

/**
 * Runs a strictly bounded Phase A Cloudinary Search reconciliation sweep (PAGE_BUDGET <= 5).
 */
const reconcileCloudinaryAssets = async ({
  pageBudget = DEFAULT_RECONCILE_PAGE_BUDGET,
  maxResults = DEFAULT_RECONCILE_MAX_RESULTS,
  timeBudgetMs = DEFAULT_OUTBOX_TIME_BUDGET_MS,
  workerId = crypto.randomUUID(),
  nowFn = () => new Date(),
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  cloudinaryClient = null,
  models = {},
  storageService = imageStorageService,
} = {}) => {
  const UserModel = models.User || User;
  const PendingUploadModel = models.PendingUpload || PendingUpload;
  const OutboxModel = models.AssetCleanupOutbox || AssetCleanupOutbox;
  const StateModel = models.ReconciliationState || ReconciliationState;

  try {
    await uploadClaimService.assertLegacyMigrationGateOpen({ UserModel });
  } catch (err) {
    await StateModel.updateOne(
      { _id: ReconciliationState.DEFAULT_SINGLETON_ID },
      { $set: { blockedReason: "unmigrated_or_unclassified_legacy_urls" } },
      { upsert: true, writeConcern: MAJORITY_WRITE_CONCERN }
    ).catch(() => {});
    return {
      blocked: true,
      reason: err?.code || "LEGACY_MIGRATION_BLOCKED",
      pagesProcessed: 0,
      enqueued: 0,
      reactivated: 0,
      fullScanCompleted: false,
    };
  }

  const startTime = nowFn();
  const existingPreCheck = await StateModel.findOne({
    _id: ReconciliationState.DEFAULT_SINGLETON_ID,
  });
  if (
    existingPreCheck?.rateLimitedUntil &&
    existingPreCheck.rateLimitedUntil.getTime() > startTime.getTime()
  ) {
    return {
      skipped: true,
      reason: "rate_limited_cooldown",
      pagesProcessed: 0,
      enqueued: 0,
      reactivated: 0,
      fullScanCompleted: false,
    };
  }

  const globalLease = await acquireGlobalModeLease({
    targetMode: "phase_a_listing",
    workerId,
    now: startTime,
    ReconciliationStateModel: StateModel,
  });

  if (!globalLease) {
    return {
      skipped: true,
      reason: "global_lease_held",
      pagesProcessed: 0,
      enqueued: 0,
      reactivated: 0,
      fullScanCompleted: false,
    };
  }

  const myGlobalEpoch = globalLease.globalEpoch;
  const summary = {
    pagesProcessed: 0,
    scannedResources: 0,
    enqueued: 0,
    reactivated: 0,
    skippedReferenced: 0,
    fullScanCompleted: false,
    tieOverflowBlocked: false,
    outcome: "bounded_progress",
  };

  try {
    // Honor expired-Phase-B takeover cooldown cleanly
    if (
      globalLease.takeoverCooldownUntil &&
      globalLease.takeoverCooldownUntil.getTime() > nowFn().getTime()
    ) {
      const waitMs =
        globalLease.takeoverCooldownUntil.getTime() - nowFn().getTime();
      if (waitMs > Math.min(timeBudgetMs, TAKEOVER_COOLDOWN_MS + 1000)) {
        summary.outcome = "cooldown_pending";
        return summary;
      }
      await sleepFn(waitMs);
    }

    const sweepId = globalLease.sweepId || crypto.randomUUID();
    const sweepHorizonIso =
      globalLease.sweepHorizonIso ||
      new Date(nowFn().getTime() - SEARCH_HORIZON_AGE_MS).toISOString();
    let cursorCreatedAtIso =
      globalLease.cursorCreatedAtIso || ReconciliationState.EPOCH_ISO;
    let tieSecondIso = globalLease.tieSecondIso || null;
    let tieQueue = Array.isArray(globalLease.tieShardPrefixList)
      ? [...globalLease.tieShardPrefixList]
      : [];

    if (!globalLease.sweepId || !globalLease.sweepHorizonIso) {
      const initUpd = await StateModel.updateOne(
        {
          _id: ReconciliationState.DEFAULT_SINGLETON_ID,
          mode: "phase_a_listing",
          activeWorkerId: workerId,
          globalEpoch: myGlobalEpoch,
        },
        {
          $set: {
            sweepId,
            sweepHorizonIso,
            cursorCreatedAtIso,
            blockedReason: null,
          },
        },
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      if (initUpd.matchedCount !== 1) {
        summary.outcome = "lost_lease";
        return summary;
      }
    }

    let callsUsed = 0;

    // Mode 1: Tie-shard drainage (<= pageBudget total calls/run)
    if (tieSecondIso) {
      while (callsUsed < pageBudget && tieQueue.length > 0) {
        if (nowFn().getTime() - startTime.getTime() >= timeBudgetMs) break;

        const currentNode = tieQueue[0];
        const expression = buildSearchExpressionForTieNode(currentNode);
        const page1 = await storageService.searchManagedProfileAssets({
          expression,
          maxResults,
          client: cloudinaryClient,
        });
        callsUsed += 1;
        summary.pagesProcessed += 1;

        if (page1.totalCount > maxResults * pageBudget) {
          const children = subdivideTieNode(currentNode);
          if (!children) {
            // Degenerate tie: identical second + prefix + bytes > 5 pages -> fail closed cleanly
            summary.tieOverflowBlocked = true;
            summary.outcome = "tie_overflow_blocked";
            await StateModel.updateOne(
              {
                _id: ReconciliationState.DEFAULT_SINGLETON_ID,
                mode: "phase_a_listing",
                activeWorkerId: workerId,
                globalEpoch: myGlobalEpoch,
              },
              {
                $set: {
                  tieOverflowBlocked: true,
                  lastRunOutcome: "tie_overflow_blocked",
                  lastError: "Shard exceeds page budget after maximum subdivision",
                },
              },
              { writeConcern: MAJORITY_WRITE_CONCERN }
            );
            await emitAlertWebhook({
              event: "reconciliation_tie_overflow_blocked",
              payload: { tieSecondIso, nodeType: currentNode.type },
            });
            return summary;
          }

          tieQueue = [...children, ...tieQueue.slice(1)];
          await StateModel.updateOne(
            {
              _id: ReconciliationState.DEFAULT_SINGLETON_ID,
              mode: "phase_a_listing",
              activeWorkerId: workerId,
              globalEpoch: myGlobalEpoch,
            },
            { $set: { tieShardPrefixList: tieQueue } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          continue;
        }

        const remainingForShard = pageBudget - callsUsed;
        const collectedPages = [page1];
        let nextCursor = page1.nextCursor;
        let exhaustedWithinBudget = !nextCursor;

        while (nextCursor && collectedPages.length - 1 < remainingForShard) {
          const nextPage = await storageService.searchManagedProfileAssets({
            expression,
            maxResults,
            nextCursor,
            client: cloudinaryClient,
          });
          callsUsed += 1;
          summary.pagesProcessed += 1;
          collectedPages.push(nextPage);
          nextCursor = nextPage.nextCursor;
          if (!nextCursor) exhaustedWithinBudget = true;
        }

        if (!exhaustedWithinBudget) {
          // Stop safely without discarding unfinished shard so next bounded run finishes it cleanly
          await StateModel.updateOne(
            {
              _id: ReconciliationState.DEFAULT_SINGLETON_ID,
              mode: "phase_a_listing",
              activeWorkerId: workerId,
              globalEpoch: myGlobalEpoch,
            },
            { $set: { lastRunOutcome: "bounded_progress" } },
            { writeConcern: MAJORITY_WRITE_CONCERN }
          );
          return summary;
        }

        for (const p of collectedPages) {
          for (const res of p.resources) {
            summary.scannedResources += 1;
            if (!res?.public_id) continue;
            const action = await enqueueOrReactivateDiscoveredAsset({
              publicId: res.public_id,
              sweepId,
              now: nowFn(),
              UserModel,
              PendingUploadModel,
              OutboxModel,
            });
            if (action === "enqueued") summary.enqueued += 1;
            else if (action === "reactivated_tombstone") summary.reactivated += 1;
            else if (action === "skipped_referenced") summary.skippedReferenced += 1;
          }
        }

        tieQueue = tieQueue.slice(1);
        const tieFinished = tieQueue.length === 0;
        let nextCursorIso = cursorCreatedAtIso;
        if (tieFinished) {
          const plusOneSec = new Date(Date.parse(tieSecondIso) + 1000).toISOString();
          nextCursorIso = plusOneSec;
          tieSecondIso = null;
        }

        const chkUpd = await StateModel.updateOne(
          {
            _id: ReconciliationState.DEFAULT_SINGLETON_ID,
            mode: "phase_a_listing",
            activeWorkerId: workerId,
            globalEpoch: myGlobalEpoch,
          },
          {
            $set: {
              tieSecondIso,
              tieShardPrefixList: tieQueue,
              cursorCreatedAtIso: nextCursorIso,
              lastRunOutcome: tieFinished ? "bounded_progress" : "tie_shard_progress",
            },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        if (chkUpd.matchedCount !== 1) {
          summary.outcome = "lost_lease";
          return summary;
        }
        cursorCreatedAtIso = nextCursorIso;
      }

      if (!tieSecondIso && Date.parse(cursorCreatedAtIso) > Date.parse(sweepHorizonIso)) {
        await StateModel.updateOne(
          {
            _id: ReconciliationState.DEFAULT_SINGLETON_ID,
            mode: "phase_a_listing",
            activeWorkerId: workerId,
            globalEpoch: myGlobalEpoch,
          },
          {
            $set: {
              sweepId: null,
              sweepHorizonIso: null,
              cursorCreatedAtIso: ReconciliationState.EPOCH_ISO,
              lastFullScanCompletedAt: nowFn(),
              lastRunOutcome: "full_scan_completed",
              consecutiveFailures: 0,
              lastError: null,
            },
            $inc: { fullScanCount: 1 },
          },
          { writeConcern: MAJORITY_WRITE_CONCERN }
        );
        summary.fullScanCompleted = true;
        summary.outcome = "full_scan_completed";
      }
      return summary;
    }

    // Mode 2: Normal chronological sweep up to pageBudget pages
    const expression = `resource_type:image AND tags="managed-profile" AND created_at:["${cursorCreatedAtIso}" TO "${sweepHorizonIso}"]`;
    let nextCursor = null;
    let lastTimestampSeen = null;
    let exhausted = false;

    while (callsUsed < pageBudget) {
      if (nowFn().getTime() - startTime.getTime() >= timeBudgetMs) break;

      const renewed = await renewGlobalModeLease({
        expectedMode: "phase_a_listing",
        workerId,
        globalEpoch: myGlobalEpoch,
        now: nowFn(),
        ReconciliationStateModel: StateModel,
      });
      if (!renewed) {
        summary.outcome = "lost_lease";
        return summary;
      }

      const page = await storageService.searchManagedProfileAssets({
        expression,
        maxResults,
        nextCursor,
        client: cloudinaryClient,
      });
      callsUsed += 1;
      summary.pagesProcessed += 1;

      for (const res of page.resources) {
        summary.scannedResources += 1;
        if (res?.created_at) {
          lastTimestampSeen = res.created_at;
        }
        if (!res?.public_id) continue;
        if (
          res.created_at &&
          Date.parse(res.created_at) > Date.parse(sweepHorizonIso)
        ) {
          continue;
        }

        const action = await enqueueOrReactivateDiscoveredAsset({
          publicId: res.public_id,
          sweepId,
          now: nowFn(),
          UserModel,
          PendingUploadModel,
          OutboxModel,
        });
        if (action === "enqueued") summary.enqueued += 1;
        else if (action === "reactivated_tombstone") summary.reactivated += 1;
        else if (action === "skipped_referenced") summary.skippedReferenced += 1;
      }

      nextCursor = page.nextCursor;
      if (!nextCursor) {
        exhausted = true;
        break;
      }
    }

    if (exhausted) {
      const doneUpd = await StateModel.updateOne(
        {
          _id: ReconciliationState.DEFAULT_SINGLETON_ID,
          mode: "phase_a_listing",
          activeWorkerId: workerId,
          globalEpoch: myGlobalEpoch,
        },
        {
          $set: {
            sweepId: null,
            sweepHorizonIso: null,
            cursorCreatedAtIso: ReconciliationState.EPOCH_ISO,
            tieSecondIso: null,
            tieShardPrefixList: [],
            lastFullScanCompletedAt: nowFn(),
            lastRunOutcome: "full_scan_completed",
            consecutiveFailures: 0,
            lastError: null,
          },
          $inc: { fullScanCount: 1 },
        },
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      if (doneUpd.matchedCount === 1) {
        summary.fullScanCompleted = true;
        summary.outcome = "full_scan_completed";
      }
    } else if (
      lastTimestampSeen &&
      Date.parse(lastTimestampSeen) > Date.parse(cursorCreatedAtIso)
    ) {
      await StateModel.updateOne(
        {
          _id: ReconciliationState.DEFAULT_SINGLETON_ID,
          mode: "phase_a_listing",
          activeWorkerId: workerId,
          globalEpoch: myGlobalEpoch,
        },
        {
          $set: {
            cursorCreatedAtIso: lastTimestampSeen,
            lastRunOutcome: "bounded_progress",
            consecutiveFailures: 0,
            lastError: null,
          },
        },
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      summary.outcome = "bounded_progress";
    } else if (nextCursor && lastTimestampSeen) {
      // Page budget hit within single timestamp bucket -> initialize exhaustive tie queue
      const initialQueue = buildInitialTieWorkQueue(lastTimestampSeen);
      await StateModel.updateOne(
        {
          _id: ReconciliationState.DEFAULT_SINGLETON_ID,
          mode: "phase_a_listing",
          activeWorkerId: workerId,
          globalEpoch: myGlobalEpoch,
        },
        {
          $set: {
            tieSecondIso: lastTimestampSeen,
            tieShardPrefixList: initialQueue,
            lastRunOutcome: "entered_tie_shard_mode",
            consecutiveFailures: 0,
            lastError: null,
          },
        },
        { writeConcern: MAJORITY_WRITE_CONCERN }
      );
      summary.outcome = "entered_tie_shard_mode";
    }

    return summary;
  } catch (err) {
    const errNow = nowFn();
    const isRateLimited = err?.status === 429;
    const rateUntil = isRateLimited
      ? new Date(errNow.getTime() + (err.retryAfterMs || 15 * 60 * 1000))
      : null;

    await StateModel.updateOne(
      {
        _id: ReconciliationState.DEFAULT_SINGLETON_ID,
        mode: "phase_a_listing",
        activeWorkerId: workerId,
        globalEpoch: myGlobalEpoch,
      },
      {
        $set: {
          lastRunOutcome: isRateLimited ? "rate_limited" : "partial_failed",
          lastError: sanitizeErrorMessage(err),
          ...(rateUntil ? { rateLimitedUntil: rateUntil } : {}),
        },
        $inc: { consecutiveFailures: 1 },
      },
      { writeConcern: MAJORITY_WRITE_CONCERN }
    ).catch(() => {});

    summary.outcome = isRateLimited ? "rate_limited" : "partial_failed";
    summary.error = sanitizeErrorMessage(err);
    return summary;
  } finally {
    await releaseGlobalModeLease({
      expectedMode: "phase_a_listing",
      workerId,
      globalEpoch: myGlobalEpoch,
      ReconciliationStateModel: StateModel,
    }).catch(() => {});
  }
};

/**
 * Compacts verbose logs/messages from old tombstone_unverified entries while
 * keeping the tombstone record permanently retained (isPurgeable stays false).
 */
const compactUnverifiedTombstones = async ({
  olderThanMs = DEFAULT_TOMBSTONE_COMPACTION_AGE_MS,
  now = new Date(),
  OutboxModel = AssetCleanupOutbox,
} = {}) => {
  const cutoff = new Date(now.getTime() - olderThanMs);
  const res = await OutboxModel.updateMany(
    {
      status: "tombstone_unverified",
      isPurgeable: false,
      compactedAt: null,
      createdAt: { $lte: cutoff },
    },
    {
      $set: {
        auditLog: [],
        lastErrorMessage: null,
        localUrl: null,
        compactedAt: now,
      },
    },
    { writeConcern: MAJORITY_WRITE_CONCERN }
  );
  return { compacted: Number(res?.modifiedCount || 0) };
};

/**
 * Manually moves a dead_letter outbox item back to pending for operator recovery.
 */
const retryDeadLetterOutbox = async ({
  outboxId,
  operator = "cli-operator",
  now = new Date(),
  OutboxModel = AssetCleanupOutbox,
} = {}) => {
  if (!outboxId) {
    throw createOpsError(400, "outboxId is required");
  }
  const safeOperator = String(operator || "cli-operator").trim().slice(0, 80);
  const updated = await OutboxModel.findOneAndUpdate(
    { _id: outboxId, status: "dead_letter" },
    {
      $set: {
        status: "pending",
        attempts: 0,
        nextRetryAt: now,
        lockedByWorkerId: null,
        lockedUntil: null,
        isPurgeable: false,
      },
      $push: {
        auditLog: {
          at: now,
          action: "manual_dead_letter_retry",
          operator: `${safeOperator} (${getWorkerHostLabel()})`,
          note: "Reset dead_letter to pending",
        },
      },
    },
    { returnDocument: "after", writeConcern: MAJORITY_WRITE_CONCERN }
  );
  if (!updated) {
    throw createOpsError(404, "Dead-letter outbox record not found");
  }
  return updated;
};

/**
 * Returns aggregate operational status without exposing PII, URLs, publicIds, or credentials.
 */
const getCleanupOperationalStatus = async ({
  OutboxModel = AssetCleanupOutbox,
  FenceModel = AssetCleanupFence,
  PendingUploadModel = PendingUpload,
  StateModel = ReconciliationState,
} = {}) => {
  const [
    pendingOutbox,
    deadLetterOutbox,
    tombstoneUnverified,
    cleanedOutbox,
    activeFences,
    uploadingOrPendingIntents,
    reconcilerState,
  ] = await Promise.all([
    OutboxModel.countDocuments({ status: "pending" }),
    OutboxModel.countDocuments({ status: "dead_letter" }),
    OutboxModel.countDocuments({ status: "tombstone_unverified" }),
    OutboxModel.countDocuments({ status: "cleaned" }),
    FenceModel.countDocuments({
      state: { $in: ["fenced", "deleting", "deleting_retry_wait"] },
    }),
    PendingUploadModel.countDocuments({
      status: { $in: ["uploading", "pending"] },
    }),
    StateModel.findOne({ _id: ReconciliationState.DEFAULT_SINGLETON_ID }),
  ]);

  return {
    outbox: {
      pending: pendingOutbox,
      deadLetter: deadLetterOutbox,
      tombstoneUnverified,
      cleaned: cleanedOutbox,
    },
    fences: {
      activeOrDeleting: activeFences,
    },
    pendingUploads: {
      uploadingOrPending: uploadingOrPendingIntents,
    },
    reconciliation: reconcilerState
      ? {
          mode: reconcilerState.mode,
          globalEpoch: reconcilerState.globalEpoch,
          fullScanCount: reconcilerState.fullScanCount,
          lastFullScanCompletedAt: reconcilerState.lastFullScanCompletedAt,
          lastRunOutcome: reconcilerState.lastRunOutcome,
          consecutiveFailures: reconcilerState.consecutiveFailures,
          blockedReason: reconcilerState.blockedReason || null,
          tieOverflowBlocked: Boolean(reconcilerState.tieOverflowBlocked),
        }
      : null,
  };
};

module.exports = {
  FENCE_LEASE_MS,
  GLOBAL_LEASE_MS,
  MIN_DISPATCH_LEASE_REMAINING_MS,
  TAKEOVER_COOLDOWN_MS,
  DEFAULT_OUTBOX_BATCH_LIMIT,
  DEFAULT_OUTBOX_TIME_BUDGET_MS,
  DEFAULT_RECONCILE_PAGE_BUDGET,
  DEFAULT_RECONCILE_MAX_RESULTS,
  DEFAULT_MAX_OUTBOX_ATTEMPTS,
  DEFAULT_LEGACY_MIGRATION_LIMIT,
  MAX_LEGACY_MIGRATION_LIMIT,
  DEFAULT_LEGACY_MIGRATION_BATCH_SIZE,
  buildInitialTieWorkQueue,
  buildSearchExpressionForTieNode,
  subdivideTieNode,
  findAssetReferenceStatus,
  prepareFenceForOutboxDeletion,
  migrateLegacyProfilePublicIds,
  reapExpiredPendingUploads,
  runCleanupOutboxBatch,
  reconcileCloudinaryAssets,
  compactUnverifiedTombstones,
  retryDeadLetterOutbox,
  getCleanupOperationalStatus,
};
