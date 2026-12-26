/**
 * Deployment Phase 2D — Cleanup Workers, Reconciliation & Vercel Cron Tests
 * Runs strictly offline with mocked MongoDB stores/sessions & mocked Cloudinary storageService.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const mongoose = require("mongoose");

const { createApp } = require("../server");
const cronRoutes = require("../routes/cronRoutes");
const assetCleanupService = require("../services/assetCleanupService");
const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const ReconciliationState = require("../models/ReconciliationState");

const TEST_JWT_SECRET =
  "phase2d-strong-test-jwt-secret-key-at-least-64-chars-long-value";
const TEST_CRON_SECRET =
  "phase2d-strong-cron-secret-key-at-least-64-characters-long-valid";

const clone = (v) => {
  if (v === null || v === undefined) return v;
  if (v instanceof Date) return new Date(v.getTime());
  if (v instanceof mongoose.Types.ObjectId) {
    return new mongoose.Types.ObjectId(v.toString());
  }
  if (Array.isArray(v)) return v.map(clone);
  if (typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (typeof val !== "function") out[k] = clone(val);
    }
    return out;
  }
  return v;
};

const matchesFilter = (doc, filter = {}) => {
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$or") {
      if (!v.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date) &&
      !(v instanceof mongoose.Types.ObjectId)
    ) {
      if ("$in" in v) {
        if (!v.$in.some((item) => String(item ?? "") === String(doc[k] ?? ""))) {
          return false;
        }
        continue;
      }
      if ("$nin" in v) {
        if (v.$nin.some((item) => String(item ?? "") === String(doc[k] ?? ""))) {
          return false;
        }
        continue;
      }
      if ("$ne" in v) {
        if (String(doc[k] ?? "") === String(v.$ne ?? "")) return false;
        continue;
      }
      if ("$gt" in v) {
        if (!(doc[k] instanceof Date) || doc[k].getTime() <= v.$gt.getTime()) {
          return false;
        }
        continue;
      }
      if ("$lte" in v) {
        if (!(doc[k] instanceof Date) || doc[k].getTime() > v.$lte.getTime()) {
          return false;
        }
        continue;
      }
      if ("$regex" in v) {
        const rx = new RegExp(v.$regex, v.$options || "");
        if (!rx.test(String(doc[k] ?? ""))) return false;
        continue;
      }
    }
    if (String(doc[k] ?? "") !== String(v ?? "")) {
      return false;
    }
  }
  return true;
};

const applyUpdateDoc = (doc, update = {}) => {
  if (update.$set) {
    for (const [k, val] of Object.entries(update.$set)) {
      doc[k] = clone(val);
    }
  }
  if (update.$inc) {
    for (const [k, delta] of Object.entries(update.$inc)) {
      doc[k] = (doc[k] || 0) + delta;
    }
  }
  if (update.$push) {
    for (const [k, val] of Object.entries(update.$push)) {
      if (!Array.isArray(doc[k])) doc[k] = [];
      doc[k].push(clone(val));
    }
  }
};

const buildInMemoryCleanupDb = () => {
  const tables = {
    users: [],
    pending: [],
    fences: [],
    outbox: [],
    state: [],
  };

  let txSnapshot = null;
  const getTable = (name) => (txSnapshot ? txSnapshot[name] : tables[name]);

  const makeChainable = (execFn) => {
    const q = {
      limit(n) {
        q._limit = n;
        return q;
      },
      sort() {
        return q;
      },
      read() {
        return q;
      },
      readConcern() {
        return q;
      },
      session() {
        return q;
      },
      then(onFulfilled, onRejected) {
        return execFn(q).then(onFulfilled, onRejected);
      },
    };
    return q;
  };

  const makeModel = (tableName, uniqueField = null) => ({
    find(filter = {}) {
      return makeChainable(async (q) => {
        const res = getTable(tableName).filter((d) => matchesFilter(d, filter));
        return typeof q._limit === "number" ? res.slice(0, q._limit) : res;
      });
    },
    findOne(filter = {}) {
      return makeChainable(async () => {
        return getTable(tableName).find((d) => matchesFilter(d, filter)) || null;
      });
    },
    exists(filter = {}) {
      return makeChainable(async () => {
        const found = getTable(tableName).find((d) => matchesFilter(d, filter));
        return found ? { _id: found._id } : null;
      });
    },
    async countDocuments(filter = {}) {
      return getTable(tableName).filter((d) => matchesFilter(d, filter)).length;
    },
    async create(docs) {
      const list = Array.isArray(docs) ? docs : [docs];
      const table = getTable(tableName);
      const created = [];
      for (const item of list) {
        if (
          uniqueField &&
          item[uniqueField] !== null &&
          item[uniqueField] !== undefined &&
          table.some((d) => String(d[uniqueField]) === String(item[uniqueField]))
        ) {
          const err = new Error(`E11000 duplicate ${uniqueField}`);
          err.code = 11000;
          throw err;
        }
        const copy = {
          _id:
            item._id ||
            (tableName === "state"
              ? ReconciliationState.DEFAULT_SINGLETON_ID
              : new mongoose.Types.ObjectId()),
          createdAt: item.createdAt || new Date(),
          ...clone(item),
        };
        table.push(copy);
        created.push(copy);
      }
      return Array.isArray(docs) ? created : created[0];
    },
    async findOneAndUpdate(filter, update, options = {}) {
      const table = getTable(tableName);
      let found = table.find((d) => matchesFilter(d, filter));
      if (!found) {
        if (!options.upsert) return null;
        if (
          uniqueField &&
          filter[uniqueField] !== undefined &&
          table.some((d) => String(d[uniqueField]) === String(filter[uniqueField]))
        ) {
          const err = new Error(`E11000 duplicate ${uniqueField}`);
          err.code = 11000;
          throw err;
        }
        if (
          tableName === "state" &&
          table.some((d) => String(d._id) === String(filter._id))
        ) {
          const err = new Error("E11000 duplicate _id");
          err.code = 11000;
          throw err;
        }
        found = {
          _id:
            filter._id ||
            (tableName === "state"
              ? ReconciliationState.DEFAULT_SINGLETON_ID
              : new mongoose.Types.ObjectId()),
          createdAt: new Date(),
        };
        if (update.$setOnInsert) {
          Object.assign(found, clone(update.$setOnInsert));
        }
        applyUpdateDoc(found, update);
        table.push(found);
        return clone(found);
      }
      applyUpdateDoc(found, update);
      return clone(found);
    },
    async updateOne(filter, update, options = {}) {
      const table = getTable(tableName);
      let found = table.find((d) => matchesFilter(d, filter));
      if (!found) {
        if (!options.upsert) return { matchedCount: 0, modifiedCount: 0 };
        found = {
          _id: filter._id || new mongoose.Types.ObjectId(),
          createdAt: new Date(),
        };
        if (update.$setOnInsert) Object.assign(found, clone(update.$setOnInsert));
        applyUpdateDoc(found, update);
        table.push(found);
        return { matchedCount: 0, modifiedCount: 1, upsertedCount: 1 };
      }
      applyUpdateDoc(found, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(filter, update) {
      const matching = getTable(tableName).filter((d) => matchesFilter(d, filter));
      for (const doc of matching) {
        applyUpdateDoc(doc, update);
      }
      return { matchedCount: matching.length, modifiedCount: matching.length };
    },
  });

  const fakeMongoose = {
    async startSession() {
      return {
        async withTransaction(fn) {
          txSnapshot = {
            users: clone(tables.users),
            pending: clone(tables.pending),
            fences: clone(tables.fences),
            outbox: clone(tables.outbox),
            state: clone(tables.state),
          };
          try {
            await fn();
            tables.users = txSnapshot.users;
            tables.pending = txSnapshot.pending;
            tables.fences = txSnapshot.fences;
            tables.outbox = txSnapshot.outbox;
            tables.state = txSnapshot.state;
          } finally {
            txSnapshot = null;
          }
        },
        async endSession() {},
      };
    },
  };

  return {
    tables,
    models: {
      User: makeModel("users"),
      PendingUpload: makeModel("pending", "publicId"),
      AssetCleanupFence: makeModel("fences", "publicId"),
      AssetCleanupOutbox: makeModel("outbox", "dedupeKey"),
      ReconciliationState: makeModel("state"),
      mongoose: fakeMongoose,
    },
  };
};

test("Phase 2D: Outbox deletion handles success, referenced protection, stale locks/fences, and unverified lifecycle", async () => {
  const { tables, models } = buildInMemoryCleanupDb();
  const baseNow = new Date("2026-12-22T12:00:00.000Z");

  const refPublicId = "expense-tracker/profiles/user-live-1";
  const delPublicId = "expense-tracker/profiles/signup-del-1";
  const notFoundPublicId = "expense-tracker/profiles/signup-nf-1";
  const staleLockedPublicId = "expense-tracker/profiles/signup-locked-1";

  tables.users.push({
    _id: new mongoose.Types.ObjectId(),
    email: "live@example.com",
    profileImageUrl: `https://res.cloudinary.com/demo/image/upload/v1/${refPublicId}.png`,
    profileImagePublicId: refPublicId,
    profileImageAssetSource: "cloudinary_managed",
  });

  tables.fences.push(
    {
      _id: new mongoose.Types.ObjectId(),
      publicId: refPublicId,
      state: "cleanup_pending",
      fenceEpoch: 1,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      publicId: delPublicId,
      state: "cleanup_pending",
      fenceEpoch: 1,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      publicId: notFoundPublicId,
      state: "cleanup_pending",
      fenceEpoch: 1,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      publicId: staleLockedPublicId,
      state: "deleting",
      workerId: "active-worker",
      fenceEpoch: 3,
      leaseExpiresAt: new Date(baseNow.getTime() + 60_000),
      isPurgeable: false,
    }
  );

  tables.outbox.push(
    {
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "k-ref",
      assetType: "cloudinary",
      publicId: refPublicId,
      reason: "untracked_tag_sweep",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "k-del",
      assetType: "cloudinary",
      publicId: delPublicId,
      reason: "replaced_user_avatar",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "k-nf",
      assetType: "cloudinary",
      publicId: notFoundPublicId,
      reason: "aborted_upload",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    },
    {
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "k-contended",
      assetType: "cloudinary",
      publicId: staleLockedPublicId,
      reason: "expired_uploading",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    }
  );

  const destroyCalls = [];
  const mockStorage = {
    async destroyProfileImageAsset({ publicId }) {
      destroyCalls.push(publicId);
      if (publicId === delPublicId) return { outcome: "ok" };
      if (publicId === notFoundPublicId) return { outcome: "not_found" };
      throw new Error(`Unexpected destroy on ${publicId}`);
    },
  };

  const res = await assetCleanupService.runCleanupOutboxBatch({
    maxItems: 10,
    nowFn: () => baseNow,
    models,
    storageService: mockStorage,
  });

  assert.equal(res.deleted, 1);
  assert.equal(res.abortedReferenced, 1);
  assert.equal(res.unverified, 1);
  assert.equal(res.skippedContended, 1);
  assert.deepEqual(destroyCalls, [delPublicId, notFoundPublicId]);
  assert.equal(destroyCalls.includes(refPublicId), false);

  // Referenced asset fence restored to referenced & protected
  const refFence = tables.fences.find((f) => f.publicId === refPublicId);
  assert.equal(refFence.state, "referenced");
  assert.equal(
    tables.outbox.find((o) => o.publicId === refPublicId).status,
    "aborted_still_referenced"
  );

  // Successful destroy marks deleted & purgeable
  const delFence = tables.fences.find((f) => f.publicId === delPublicId);
  assert.equal(delFence.state, "deleted");
  assert.equal(delFence.isPurgeable, true);
  assert.equal(tables.outbox.find((o) => o.publicId === delPublicId).status, "cleaned");

  // Not found marks deleting_unverified & non-purgeable tombstone
  const nfFence = tables.fences.find((f) => f.publicId === notFoundPublicId);
  assert.equal(nfFence.state, "deleting_unverified");
  assert.equal(nfFence.isPurgeable, false);
  const nfOutbox = tables.outbox.find((o) => o.publicId === notFoundPublicId);
  assert.equal(nfOutbox.status, "tombstone_unverified");
  assert.equal(nfOutbox.isPurgeable, false);

  // Expired deleting fence lease can be taken over safely by another worker
  const laterNow = new Date(baseNow.getTime() + 120_000);
  const prevLockEpoch = tables.fences.find(
    (f) => f.publicId === staleLockedPublicId
  ).fenceEpoch;
  const mockStorageRecover = {
    async destroyProfileImageAsset({ publicId }) {
      assert.equal(publicId, staleLockedPublicId);
      return { outcome: "ok" };
    },
  };
  const resTakeover = await assetCleanupService.runCleanupOutboxBatch({
    maxItems: 5,
    nowFn: () => laterNow,
    models,
    storageService: mockStorageRecover,
  });
  assert.equal(resTakeover.deleted, 1);
  const tookFence = tables.fences.find((f) => f.publicId === staleLockedPublicId);
  assert.equal(tookFence.state, "deleted");
  assert.ok(tookFence.fenceEpoch > prevLockEpoch);
});

test("Phase 2D: Timeout, 429, 5xx transitions use deleting_retry_wait and dead-letter recovery works", async () => {
  const { tables, models } = buildInMemoryCleanupDb();
  let clock = new Date("2026-12-22T12:00:00.000Z");
  const publicId = "expense-tracker/profiles/signup-retry-1";

  tables.fences.push({
    _id: new mongoose.Types.ObjectId(),
    publicId,
    state: "cleanup_pending",
    fenceEpoch: 1,
    releaseGeneration: 0,
    cleanupRequested: false,
    isPurgeable: false,
  });

  const outboxId = new mongoose.Types.ObjectId();
  tables.outbox.push({
    _id: outboxId,
    dedupeKey: "k-retry",
    assetType: "cloudinary",
    publicId,
    reason: "expired_pending",
    status: "pending",
    attempts: 0,
    lockEpoch: 0,
    nextRetryAt: new Date(clock.getTime() - 1000),
    lockedUntil: null,
    isPurgeable: false,
  });

  // 1. Timeout (504) -> deleting_retry_wait + outbox retry scheduled
  const timeoutErr = Object.assign(new Error("timed out"), {
    status: 504,
    code: "CLOUDINARY_DESTROY_TIMEOUT",
  });
  const r1 = await assetCleanupService.runCleanupOutboxBatch({
    maxAttempts: 3,
    nowFn: () => clock,
    models,
    storageService: {
      async destroyProfileImageAsset() {
        throw timeoutErr;
      },
    },
  });
  assert.equal(r1.retried, 1);
  assert.equal(tables.fences[0].state, "deleting_retry_wait");
  assert.equal(tables.fences[0].leaseExpiresAt, null);
  assert.equal(tables.outbox[0].status, "pending");
  assert.equal(tables.outbox[0].attempts, 1);

  // 2. 429 rate limit -> respects Retry-After
  clock = new Date(tables.outbox[0].nextRetryAt.getTime() + 1000);
  const r2 = await assetCleanupService.runCleanupOutboxBatch({
    maxAttempts: 3,
    nowFn: () => clock,
    models,
    storageService: {
      async destroyProfileImageAsset() {
        throw Object.assign(new Error("rate limit"), {
          status: 429,
          code: "CLOUDINARY_RATE_LIMITED",
          retryAfterMs: 120_000,
        });
      },
    },
  });
  assert.equal(r2.retried, 1);
  assert.equal(tables.fences[0].state, "deleting_retry_wait");
  assert.equal(
    tables.outbox[0].nextRetryAt.getTime(),
    clock.getTime() + 120_000
  );

  // 3. 5xx at maxAttempts=3 -> dead_letter while keeping fence deleting_retry_wait
  clock = new Date(tables.outbox[0].nextRetryAt.getTime() + 1000);
  const r3 = await assetCleanupService.runCleanupOutboxBatch({
    maxAttempts: 3,
    nowFn: () => clock,
    models,
    storageService: {
      async destroyProfileImageAsset() {
        throw Object.assign(new Error("upstream 502"), {
          status: 502,
          code: "CLOUDINARY_DESTROY_FAILED",
        });
      },
    },
  });
  assert.equal(r3.deadLettered, 1);
  assert.equal(tables.outbox[0].status, "dead_letter");
  assert.equal(tables.outbox[0].isPurgeable, false);
  assert.equal(tables.fences[0].state, "deleting_retry_wait");

  // 4. Operator manual retry resets dead_letter -> pending & next worker succeeds
  await assetCleanupService.retryDeadLetterOutbox({
    outboxId,
    operator: "ops-admin",
    now: clock,
    OutboxModel: models.AssetCleanupOutbox,
  });
  assert.equal(tables.outbox[0].status, "pending");
  assert.equal(tables.outbox[0].auditLog.length, 1);

  const r4 = await assetCleanupService.runCleanupOutboxBatch({
    maxAttempts: 3,
    nowFn: () => clock,
    models,
    storageService: {
      async destroyProfileImageAsset() {
        return { outcome: "ok" };
      },
    },
  });
  assert.equal(r4.deleted, 1);
  assert.equal(tables.fences[0].state, "deleted");
  assert.equal(tables.outbox[0].status, "cleaned");
});

test("Phase 2D: Bounded reconciliation resumes cursors, preserves REST/bytes partitions, and reactivates tombstones", async () => {
  const { tables, models } = buildInMemoryCleanupDb();
  const baseNow = new Date("2026-12-22T12:00:00.000Z");

  const latePublicId = "expense-tracker/profiles/signup-late-1";
  const liveUserPublicId = "expense-tracker/profiles/user-live-2";

  tables.users.push({
    _id: new mongoose.Types.ObjectId(),
    email: "active@example.com",
    profileImageUrl: `https://res.cloudinary.com/demo/image/upload/v1/${liveUserPublicId}.png`,
    profileImagePublicId: liveUserPublicId,
    profileImageAssetSource: "cloudinary_managed",
  });

  tables.fences.push({
    _id: new mongoose.Types.ObjectId(),
    publicId: latePublicId,
    state: "deleting_unverified",
    fenceEpoch: 4,
    isPurgeable: false,
  });

  tables.outbox.push({
    _id: new mongoose.Types.ObjectId(),
    dedupeKey: "k-late",
    assetType: "cloudinary",
    publicId: latePublicId,
    reason: "aborted_upload",
    status: "tombstone_unverified",
    attempts: 2,
    reactivationCount: 0,
    isPurgeable: false,
  });

  // Fail page 2 after page 1 -> cursorCreatedAtIso must NOT advance past initial EPOCH
  let searchCall = 0;
  const failingPage2Storage = {
    async searchManagedProfileAssets() {
      searchCall += 1;
      if (searchCall === 1) {
        return {
          totalCount: 4,
          resources: [
            { public_id: liveUserPublicId, created_at: "2026-12-01T00:00:00Z" },
          ],
          nextCursor: "c1",
        };
      }
      throw Object.assign(new Error("Search 429"), {
        status: 429,
        retryAfterMs: 60_000,
      });
    },
  };

  const failRun = await assetCleanupService.reconcileCloudinaryAssets({
    pageBudget: 2,
    maxResults: 1,
    nowFn: () => baseNow,
    models,
    storageService: failingPage2Storage,
  });
  assert.equal(failRun.outcome, "rate_limited");
  assert.equal(tables.state[0].cursorCreatedAtIso, ReconciliationState.EPOCH_ISO);
  assert.equal(tables.state[0].fullScanCount, 0);

  // Cooldown active -> skipped cleanly
  const cooldownRun = await assetCleanupService.reconcileCloudinaryAssets({
    nowFn: () => new Date(baseNow.getTime() + 5000),
    models,
    storageService: failingPage2Storage,
  });
  assert.equal(cooldownRun.skipped, true);
  assert.equal(cooldownRun.reason, "rate_limited_cooldown");

  // After cooldown: Run 1 processes bounded page budget & advances cursorCreatedAtIso without next_cursor persistence
  const afterCooldown = new Date(baseNow.getTime() + 65_000);
  const run1Storage = {
    async searchManagedProfileAssets() {
      return {
        totalCount: 2,
        resources: [
          {
            public_id: "expense-tracker/profiles/signup-orphan-a",
            created_at: "2026-12-05T10:00:00Z",
          },
        ],
        nextCursor: "c-more",
      };
    },
  };

  const boundedRun1 = await assetCleanupService.reconcileCloudinaryAssets({
    pageBudget: 1,
    maxResults: 1,
    nowFn: () => afterCooldown,
    models,
    storageService: run1Storage,
  });
  assert.equal(boundedRun1.outcome, "bounded_progress");
  assert.equal(boundedRun1.enqueued, 1);
  assert.equal(tables.state[0].cursorCreatedAtIso, "2026-12-05T10:00:00Z");
  assert.equal(tables.state[0].fullScanCount, 0);

  // Concurrent Run blocked cleanly while Phase A lease held
  tables.state[0].mode = "phase_a_listing";
  tables.state[0].activeWorkerId = "other-worker";
  tables.state[0].leaseExpiresAt = new Date(afterCooldown.getTime() + 60_000);
  const busyRun = await assetCleanupService.reconcileCloudinaryAssets({
    nowFn: () => afterCooldown,
    models,
    storageService: run1Storage,
  });
  assert.equal(busyRun.skipped, true);
  assert.equal(busyRun.reason, "global_lease_held");

  // Clear lock and finish full scan discovering latePublicId -> reactivates tombstone!
  tables.state[0].mode = "idle";
  tables.state[0].leaseExpiresAt = null;
  const finishRun = await assetCleanupService.reconcileCloudinaryAssets({
    pageBudget: 2,
    maxResults: 50,
    nowFn: () => afterCooldown,
    models,
    storageService: {
      async searchManagedProfileAssets() {
        return {
          totalCount: 2,
          resources: [
            { public_id: liveUserPublicId, created_at: "2026-12-05T10:00:00Z" },
            { public_id: latePublicId, created_at: "2026-12-10T10:00:00Z" },
          ],
          nextCursor: null,
        };
      },
    },
  });
  assert.equal(finishRun.fullScanCompleted, true);
  assert.equal(finishRun.reactivated, 1);
  assert.equal(finishRun.skippedReferenced, 1);
  assert.equal(tables.state[0].fullScanCount, 1);
  assert.equal(
    tables.outbox.find((o) => o.publicId === latePublicId).status,
    "pending"
  );

  // Phase B consumes both enqueued orphan-a and reactivated latePublicId (deleting_unverified -> deleting -> deleted)
  const cleanLate = await assetCleanupService.runCleanupOutboxBatch({
    maxItems: 5,
    nowFn: () => afterCooldown,
    models,
    storageService: {
      async destroyProfileImageAsset() {
        return { outcome: "ok" };
      },
    },
  });
  assert.equal(cleanLate.deleted, 2);
  assert.equal(
    tables.fences.find((f) => f.publicId === latePublicId).state,
    "deleted"
  );
  assert.equal(
    tables.fences.find(
      (f) => f.publicId === "expense-tracker/profiles/signup-orphan-a"
    ).state,
    "deleted"
  );

  // Verify exhaustive tie-shard queue includes REST complement and non-hex remainder + byte split
  const tieQueue = assetCleanupService.buildInitialTieWorkQueue("2026-12-10T00:00:00Z");
  assert.equal(
    tieQueue.some((n) => n.type === "rest_complement"),
    true
  );
  assert.equal(
    tieQueue.filter((n) => n.type === "prefix_remainder").length,
    2
  );
  const restExpr = assetCleanupService.buildSearchExpressionForTieNode(
    tieQueue.find((n) => n.type === "rest_complement")
  );
  assert.match(restExpr, /AND NOT \(public_id=/);

  const byteSplit = assetCleanupService.subdivideTieNode({
    type: "rest_complement",
    tieSecondIso: "2026-12-10T00:00:00Z",
  });
  assert.equal(byteSplit.length, 2);
  assert.equal(byteSplit[0].type, "bytes_range");
  // Exhausted single-byte leaf returns null -> fails closed
  assert.equal(
    assetCleanupService.subdivideTieNode({
      type: "bytes_range",
      low: 1024,
      high: 1024,
      inclusiveLow: true,
      tieSecondIso: "2026-12-10T00:00:00Z",
    }),
    null
  );
});

test("Phase 2D: Cron endpoints enforce timing-safe CRON_SECRET and bounded execution", async () => {
  assert.equal(
    cronRoutes.isValidCronSecret(TEST_CRON_SECRET, TEST_CRON_SECRET),
    true
  );
  assert.equal(cronRoutes.isValidCronSecret("short", TEST_CRON_SECRET), false);
  assert.equal(
    cronRoutes.isValidCronSecret(
      "wrong-length-matches-but-bad-secret-value-at-least-64-chars-long!",
      TEST_CRON_SECRET
    ),
    false
  );

  const prevEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    CRON_SECRET: process.env.CRON_SECRET,
  };
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  delete process.env.CRON_SECRET;

  const app = createApp({
    nodeEnv: "development",
    isProduction: false,
    port: 0,
    trustProxyHops: 0,
    allowedOrigins: ["http://localhost:5173"],
    hasGeminiKey: false,
    imageStorageDriver: "local",
    cloudinaryConfigured: false,
    cloudinaryCloudName: null,
    cloudinaryCustomHosts: [],
    hasCleanupAlertWebhook: false,
    hasCronSecret: false,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Missing CRON_SECRET -> 503 fail closed
    const unconfiguredRes = await fetch(`${baseUrl}/api/v1/internal/cron/status`, {
      headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
    });
    assert.equal(unconfiguredRes.status, 503);

    // 2. Configured CRON_SECRET: missing / invalid Bearer -> 401
    process.env.CRON_SECRET = TEST_CRON_SECRET;
    const noAuth = await fetch(`${baseUrl}/api/v1/internal/cron/cleanup`);
    assert.equal(noAuth.status, 401);

    const badAuth = await fetch(`${baseUrl}/api/v1/internal/cron/reconcile`, {
      method: "POST",
      headers: { Authorization: "Bearer invalid-secret" },
    });
    assert.equal(badAuth.status, 401);

    // 3. Valid CRON_SECRET executes bounded status & cleanup via mocked service methods
    const origStatus = assetCleanupService.getCleanupOperationalStatus;
    const origReap = assetCleanupService.reapExpiredPendingUploads;
    const origCleanup = assetCleanupService.runCleanupOutboxBatch;
    const origReconcile = assetCleanupService.reconcileCloudinaryAssets;
    const origCompact = assetCleanupService.compactUnverifiedTombstones;

    assetCleanupService.getCleanupOperationalStatus = async () => ({
      outbox: { pending: 1, deadLetter: 0, tombstoneUnverified: 2, cleaned: 3 },
      reconciliation: { mode: "idle", fullScanCount: 1 },
    });
    assetCleanupService.reapExpiredPendingUploads = async (opts) => ({
      scanned: opts.maxItems,
      queued: 1,
    });
    assetCleanupService.runCleanupOutboxBatch = async (opts) => ({
      processed: 1,
      deleted: 1,
      maxItemsUsed: opts.maxItems,
    });
    assetCleanupService.reconcileCloudinaryAssets = async (opts) => ({
      pagesProcessed: opts.pageBudget,
      enqueued: 0,
      fullScanCompleted: true,
    });
    assetCleanupService.compactUnverifiedTombstones = async () => ({
      compacted: 1,
    });

    try {
      const okStatus = await fetch(`${baseUrl}/api/v1/internal/cron/status`, {
        headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
      });
      assert.equal(okStatus.status, 200);
      const statusJson = await okStatus.json();
      assert.equal(statusJson.outbox.tombstoneUnverified, 2);

      const okMaint = await fetch(
        `${baseUrl}/api/v1/internal/cron/maintenance`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }
      );
      assert.equal(okMaint.status, 200);
      const maintJson = await okMaint.json();
      assert.equal(maintJson.status, "ok");
      assert.equal(maintJson.cleanup.maxItemsUsed, 15);
      assert.equal(maintJson.reconcile.pagesProcessed, 5);
      assert.equal(maintJson.compaction.compacted, 1);
      // Ensure response exposes zero secrets
      assert.equal(JSON.stringify(maintJson).includes(TEST_CRON_SECRET), false);
    } finally {
      assetCleanupService.getCleanupOperationalStatus = origStatus;
      assetCleanupService.reapExpiredPendingUploads = origReap;
      assetCleanupService.runCleanupOutboxBatch = origCleanup;
      assetCleanupService.reconcileCloudinaryAssets = origReconcile;
      assetCleanupService.compactUnverifiedTombstones = origCompact;
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("Phase 2E.1: Fence create race guards against concurrent referenced/worker inserts & protects active PendingUpload/User", async () => {
  const baseNow = new Date("2026-12-22T14:00:00.000Z");

  // 1. Concurrent fence insertion with state: "referenced" (between findOne==null and create)
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const publicId = "expense-tracker/profiles/signup-race-ref";
    const ownerUserId = new mongoose.Types.ObjectId();

    tables.outbox.push({
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "race-ref",
      assetType: "cloudinary",
      publicId,
      reason: "untracked_tag_sweep",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    });

    const origCreate = models.AssetCleanupFence.create;
    let racedOnce = false;
    models.AssetCleanupFence.create = async (docs) => {
      if (!racedOnce) {
        racedOnce = true;
        // Simulate concurrent Tx inserting "referenced" right before create executes
        tables.fences.push({
          _id: new mongoose.Types.ObjectId(),
          publicId,
          state: "referenced",
          referencedByUserId: ownerUserId,
          workerId: null,
          leaseExpiresAt: null,
          fenceEpoch: 1,
          releaseGeneration: 0,
          cleanupRequested: false,
          isPurgeable: false,
        });
      }
      return origCreate(docs);
    };

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "worker-a",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.skippedContended, 1);
    assert.equal(res.deleted, 0);
    assert.equal(destroyCalls.length, 0);
    assert.equal(tables.fences[0].state, "referenced");
    assert.equal(String(tables.fences[0].referencedByUserId), String(ownerUserId));
  }

  // 2. Concurrent fence insertion owned by another worker (state: "fenced", workerId: "worker-other")
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const publicId = "expense-tracker/profiles/signup-race-worker";

    tables.outbox.push({
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "race-worker",
      assetType: "cloudinary",
      publicId,
      reason: "expired_pending",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    });

    const origCreate = models.AssetCleanupFence.create;
    let racedOnce = false;
    models.AssetCleanupFence.create = async (docs) => {
      if (!racedOnce) {
        racedOnce = true;
        tables.fences.push({
          _id: new mongoose.Types.ObjectId(),
          publicId,
          state: "fenced",
          workerId: "worker-other",
          leaseExpiresAt: new Date(baseNow.getTime() + 90_000),
          fenceEpoch: 1,
          releaseGeneration: 0,
          cleanupRequested: false,
          isPurgeable: false,
        });
      }
      return origCreate(docs);
    };

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "worker-b",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.skippedContended, 1);
    assert.equal(res.deleted, 0);
    assert.equal(destroyCalls.length, 0);
    assert.equal(tables.fences[0].state, "fenced");
    assert.equal(tables.fences[0].workerId, "worker-other");
  }

  // 3. Legitimate same-worker deletion recovery (deleting_retry_wait and expired deleting)
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const retryPid = "expense-tracker/profiles/signup-same-retry";
    const crashPid = "expense-tracker/profiles/signup-same-crash";

    tables.fences.push(
      {
        _id: new mongoose.Types.ObjectId(),
        publicId: retryPid,
        state: "deleting_retry_wait",
        workerId: null,
        leaseExpiresAt: null,
        fenceEpoch: 3,
        isPurgeable: false,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        publicId: crashPid,
        state: "deleting",
        workerId: "same-worker",
        leaseExpiresAt: new Date(baseNow.getTime() - 10_000), // expired lease
        fenceEpoch: 5,
        isPurgeable: false,
      }
    );

    tables.outbox.push(
      {
        _id: new mongoose.Types.ObjectId(),
        dedupeKey: "same-retry",
        assetType: "cloudinary",
        publicId: retryPid,
        reason: "expired_uploading",
        status: "pending",
        attempts: 1,
        lockEpoch: 1,
        nextRetryAt: new Date(baseNow.getTime() - 1000),
        lockedUntil: null,
        isPurgeable: false,
      },
      {
        _id: new mongoose.Types.ObjectId(),
        dedupeKey: "same-crash",
        assetType: "cloudinary",
        publicId: crashPid,
        reason: "replaced_user_avatar",
        status: "pending",
        attempts: 1,
        lockEpoch: 1,
        nextRetryAt: new Date(baseNow.getTime() - 1000),
        lockedUntil: null,
        isPurgeable: false,
      }
    );

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "same-worker",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.deleted, 2);
    assert.deepEqual(destroyCalls, [retryPid, crashPid]);
    const retryFence = tables.fences.find((f) => f.publicId === retryPid);
    const crashFence = tables.fences.find((f) => f.publicId === crashPid);
    assert.equal(retryFence.state, "deleted");
    assert.equal(retryFence.fenceEpoch, 5); // 3 -> 4 (deleting) -> 5 (deleted)
    assert.equal(crashFence.state, "deleted");
    assert.equal(crashFence.fenceEpoch, 7); // 5 -> 6 (deleting) -> 7 (deleted)
  }

  // 4. Active PendingUpload (status: "pending", unexpired) with cleanupRequested: true -> aborts & restores "uploading_intent"
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const publicId = "expense-tracker/profiles/user-pending-flag";
    const userId = new mongoose.Types.ObjectId();

    tables.pending.push({
      _id: new mongoose.Types.ObjectId(),
      publicId,
      purpose: "profile_update",
      ownerUserId: userId,
      status: "pending",
      expiresAt: new Date(baseNow.getTime() + 15 * 60_000),
      uploadLeaseExpiresAt: new Date(baseNow.getTime() + 60_000),
    });

    tables.fences.push({
      _id: new mongoose.Types.ObjectId(),
      publicId,
      state: "cleanup_pending",
      ownerUserId: userId,
      cleanupRequested: true,
      releaseGeneration: 2,
      fenceEpoch: 2,
      isPurgeable: false,
    });

    tables.outbox.push({
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "active-pending-cleanup-requested",
      assetType: "cloudinary",
      publicId,
      reason: "untracked_tag_sweep",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    });

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "worker-p1",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.abortedReferenced, 1);
    assert.equal(res.deleted, 0);
    assert.equal(destroyCalls.length, 0);
    assert.equal(tables.fences[0].state, "uploading_intent");
    assert.equal(tables.fences[0].cleanupRequested, false);
    assert.equal(tables.fences[0].workerId, null);
    assert.equal(tables.fences[0].leaseExpiresAt, null);
    assert.equal(tables.fences[0].fenceEpoch, 4); // 2 -> 3 (fenced) -> 4 (uploading_intent)
    assert.equal(tables.outbox[0].status, "aborted_still_referenced");
  }

  // 5. Active PendingUpload (status: "uploading", unexpired) with changed releaseGeneration during Tx_pre_dispatch
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const publicId = "expense-tracker/profiles/signup-pending-relgen";

    tables.pending.push({
      _id: new mongoose.Types.ObjectId(),
      publicId,
      purpose: "signup",
      ownerUserId: null,
      status: "uploading",
      expiresAt: new Date(baseNow.getTime() + 15 * 60_000),
      uploadLeaseExpiresAt: new Date(baseNow.getTime() + 60_000),
    });

    tables.fences.push({
      _id: new mongoose.Types.ObjectId(),
      publicId,
      state: "cleanup_pending",
      ownerUserId: null,
      cleanupRequested: false,
      releaseGeneration: 0,
      fenceEpoch: 1,
      isPurgeable: false,
    });

    tables.outbox.push({
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "active-pending-relgen",
      assetType: "cloudinary",
      publicId,
      reason: "aborted_upload",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    });

    // Mutate releaseGeneration mid-Tx_pre_dispatch when PendingUpload is checked
    const origPendingFindOne = models.PendingUpload.findOne;
    let bumped = false;
    models.PendingUpload.findOne = (filter) => {
      if (!bumped && filter && filter.$or) {
        bumped = true;
        // Increment inside active snapshot or live table via updateOne
        models.AssetCleanupFence.updateOne(
          { publicId },
          { $inc: { releaseGeneration: 1 } }
        );
      }
      return origPendingFindOne(filter);
    };

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "worker-p2",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.abortedReferenced, 1);
    assert.equal(res.deleted, 0);
    assert.equal(destroyCalls.length, 0);
    assert.equal(tables.fences[0].state, "uploading_intent");
    assert.equal(tables.fences[0].fenceEpoch, 3);
    assert.equal(tables.outbox[0].status, "aborted_still_referenced");
  }

  // 6. Active User reference protection (even with cleanupRequested: true)
  {
    const { tables, models } = buildInMemoryCleanupDb();
    const publicId = "expense-tracker/profiles/user-live-flag";
    const userId = new mongoose.Types.ObjectId();

    tables.users.push({
      _id: userId,
      email: "liveflag@example.com",
      profileImageUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.png`,
      profileImagePublicId: publicId,
      profileImageAssetSource: "cloudinary_managed",
    });

    tables.fences.push({
      _id: new mongoose.Types.ObjectId(),
      publicId,
      state: "cleanup_pending",
      cleanupRequested: true,
      releaseGeneration: 4,
      fenceEpoch: 4,
      isPurgeable: false,
    });

    tables.outbox.push({
      _id: new mongoose.Types.ObjectId(),
      dedupeKey: "active-user-flag",
      assetType: "cloudinary",
      publicId,
      reason: "replaced_user_avatar",
      status: "pending",
      attempts: 0,
      lockEpoch: 0,
      nextRetryAt: new Date(baseNow.getTime() - 1000),
      lockedUntil: null,
      isPurgeable: false,
    });

    const destroyCalls = [];
    const res = await assetCleanupService.runCleanupOutboxBatch({
      workerId: "worker-u1",
      maxItems: 5,
      nowFn: () => baseNow,
      models,
      storageService: {
        async destroyProfileImageAsset({ publicId: pid }) {
          destroyCalls.push(pid);
          return { outcome: "ok" };
        },
      },
    });

    assert.equal(res.abortedReferenced, 1);
    assert.equal(res.deleted, 0);
    assert.equal(destroyCalls.length, 0);
    assert.equal(tables.fences[0].state, "referenced");
    assert.equal(String(tables.fences[0].referencedByUserId), String(userId));
    assert.equal(tables.fences[0].cleanupRequested, false);
    assert.equal(tables.fences[0].fenceEpoch, 6);
    assert.equal(tables.outbox[0].status, "aborted_still_referenced");
  }
});
