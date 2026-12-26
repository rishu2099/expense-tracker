#!/usr/bin/env node
/**
 * Deployment Phase 2G — Stage 1 Dedicated MongoDB Sandbox Verification Runner
 *
 * Strictly targets ONLY `backend/.env.sandbox` -> `expense_tracker_sandbox_test`.
 * Verifies replica-set transactions, exact collection index options, DURABLE_TX_OPTIONS
 * commit/rollback, User CAS races, genuine WiredTiger WriteConflict (code 112) retries,
 * and pre-dispatch fence guards WITHOUT calling Cloudinary APIs or loading `backend/.env`.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const assert = require("assert/strict");
const dotenv = require("dotenv");

const EXPECTED_DB_NAME = "expense_tracker_sandbox_test";
const SANDBOX_ENV_PATH = path.resolve(__dirname, "..", ".env.sandbox");

if (!fs.existsSync(SANDBOX_ENV_PATH)) {
  throw new Error("Missing backend/.env.sandbox; aborting without fallback.");
}

// Load ONLY backend/.env.sandbox explicitly before requiring any project modules
const dotenvResult = dotenv.config({ path: SANDBOX_ENV_PATH, override: true });
if (dotenvResult.error) {
  throw new Error("Failed to parse backend/.env.sandbox; aborting.");
}
process.env.DOTENV_CONFIG_PATH = SANDBOX_ENV_PATH;

// Synthetic in-memory JWT secret only; never reads backend/.env
if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
  process.env.JWT_SECRET =
    "phase2g-synthetic-in-memory-jwt-secret-key-at-least-64-chars-long";
}

const rawUri = String(process.env.MONGO_URI || "").trim();
if (!rawUri) {
  throw new Error("MONGO_URI missing in backend/.env.sandbox.");
}

// Pre-connection URI database check
{
  const parsedUrl = new URL(
    rawUri.replace(/^mongodb\+srv:/, "https:").replace(/^mongodb:/, "http:")
  );
  const uriDbName = decodeURIComponent(
    (parsedUrl.pathname || "").replace(/^\//, "")
  );
  if (uriDbName !== EXPECTED_DB_NAME) {
    throw new Error(
      `Refusing to run: sandbox URI database must be '${EXPECTED_DB_NAME}'.`
    );
  }
}

// Only import safe DB, model, and pure DB-coordination service modules (never server.js/api/index.js/assetCleanupOps.js)
const mongoose = require("mongoose");
const connectDB = require("../config/db");
const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const ReconciliationState = require("../models/ReconciliationState");
const Expense = require("../models/Expense");
const RecurringExpense = require("../models/RecurringExpense");
const uploadClaimService = require("../services/uploadClaimService");
const assetCleanupService = require("../services/assetCleanupService");
const { ensureRecurringIndexesReady } = require("../services/recurringExpenseService");

const { DURABLE_TX_OPTIONS } = uploadClaimService;

const makeRunId = () => `phase2g-${crypto.randomBytes(6).toString("hex")}`;

const createDeferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const awaitWithTimeout = (promise, timeoutMs, label) => {
  let timer = null;
  const timeoutPromise = new Promise((_, rej) => {
    timer = setTimeout(
      () => rej(new Error(`Timeout waiting for ${label} (${timeoutMs}ms)`)),
      timeoutMs
    );
    if (typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

const sanitizeError = (err) =>
  String(err?.message || "Unknown error")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted-uri]")
    .slice(0, 300);

const keysEqual = (keyObj, expectedKeys) => {
  if (!keyObj || typeof keyObj !== "object") return false;
  const actualEntries = Object.entries(keyObj);
  const expectedEntries = Object.entries(expectedKeys);
  if (actualEntries.length !== expectedEntries.length) return false;
  return expectedEntries.every(
    ([k, dir], idx) => actualEntries[idx][0] === k && actualEntries[idx][1] === dir
  );
};

const assertPartialPurgeTtlIndex = (indexes, modelName) => {
  assert.ok(
    indexes.some(
      (i) =>
        keysEqual(i.key, { purgeAfter: 1 }) &&
        i.expireAfterSeconds === 0 &&
        i.partialFilterExpression?.isPurgeable === true
    ),
    `${modelName}: expected partial TTL index on purgeAfter with expireAfterSeconds=0 and partialFilterExpression.isPurgeable=true`
  );
  assert.equal(
    indexes.some(
      (i) => typeof i.expireAfterSeconds === "number" && !i.partialFilterExpression
    ),
    false,
    `${modelName}: unexpected unconditional TTL index present`
  );
};

const main = async () => {
  const runId = makeRunId();
  const createdUserIds = [];
  const createdPendingIds = [];
  const createdFencePublicIds = [];
  const createdOutboxKeys = [];

  const trackUserId = (id) => {
    if (id && !createdUserIds.some((x) => String(x) === String(id))) {
      createdUserIds.push(id);
    }
  };
  const trackPendingId = (id) => {
    if (id && !createdPendingIds.some((x) => String(x) === String(id))) {
      createdPendingIds.push(id);
    }
  };
  const trackFencePublicId = (publicId) => {
    if (
      typeof publicId === "string" &&
      publicId.includes(runId) &&
      !createdFencePublicIds.includes(publicId)
    ) {
      createdFencePublicIds.push(publicId);
    }
  };
  const trackOutboxKey = (dedupeKey) => {
    if (
      typeof dedupeKey === "string" &&
      dedupeKey.includes(runId) &&
      !createdOutboxKeys.includes(dedupeKey)
    ) {
      createdOutboxKeys.push(dedupeKey);
    }
  };

  const results = {
    runId,
    databaseVerified: false,
    replicaSetVerified: false,
    indexesVerified: false,
    txCommitRollbackVerified: false,
    userCasRaceVerified: false,
    writeConflictBothOrderingsVerified: false,
    writeConflictEvidence: null,
    preDispatchFenceGuardsVerified: false,
    teardownVerified: false,
    teardownError: null,
  };

  let mainError = null;
  let teardownError = null;

  try {
    await connectDB(rawUri);

    // 1. Strict post-connection database isolation assertion
    const actualDbName = mongoose.connection.db?.databaseName;
    assert.equal(
      actualDbName,
      EXPECTED_DB_NAME,
      `Connected to unexpected database '${actualDbName}'; expected '${EXPECTED_DB_NAME}'.`
    );
    results.databaseVerified = true;

    // 2. Replica-set transaction capability check
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    assert.ok(
      Boolean(hello?.setName) || hello?.msg === "isdbgrid",
      "Target MongoDB deployment must be a replica set or sharded cluster."
    );
    assert.ok(
      hello?.logicalSessionTimeoutMinutes !== undefined &&
        hello?.logicalSessionTimeoutMinutes !== null,
      "Logical sessions must be enabled for transactions."
    );
    results.replicaSetVerified = true;

    // 3. Create & verify model indexes + exact options against model schemas
    await Promise.all([
      User.createIndexes(),
      PendingUpload.createIndexes(),
      AssetCleanupFence.createIndexes(),
      AssetCleanupOutbox.createIndexes(),
      ReconciliationState.createIndexes(),
      ensureRecurringIndexesReady(),
    ]);

    const [
      userIndexes,
      pendingIndexes,
      fenceIndexes,
      outboxIndexes,
      stateIndexes,
      expenseIndexes,
      recurringIndexes,
    ] = await Promise.all([
      User.collection.indexes(),
      PendingUpload.collection.indexes(),
      AssetCleanupFence.collection.indexes(),
      AssetCleanupOutbox.collection.indexes(),
      ReconciliationState.collection.indexes(),
      Expense.collection.indexes(),
      RecurringExpense.collection.indexes(),
    ]);

    assert.ok(
      userIndexes.some((i) => keysEqual(i.key, { email: 1 }) && i.unique === true),
      "User.email unique index missing"
    );
    assert.ok(
      userIndexes.some(
        (i) => keysEqual(i.key, { profileImagePublicId: 1 }) && i.sparse === true
      ),
      "User.profileImagePublicId sparse index missing"
    );

    assert.ok(
      pendingIndexes.some(
        (i) => keysEqual(i.key, { publicId: 1 }) && i.unique === true
      ),
      "PendingUpload.publicId unique index missing"
    );
    assert.ok(
      pendingIndexes.some(
        (i) =>
          keysEqual(i.key, { tokenHash: 1 }) &&
          i.unique === true &&
          i.partialFilterExpression?.tokenHash?.$type === "string"
      ),
      "PendingUpload.tokenHash partial unique index missing"
    );
    assertPartialPurgeTtlIndex(pendingIndexes, "PendingUpload");

    assert.ok(
      fenceIndexes.some(
        (i) => keysEqual(i.key, { publicId: 1 }) && i.unique === true
      ),
      "AssetCleanupFence.publicId unique index missing"
    );
    assertPartialPurgeTtlIndex(fenceIndexes, "AssetCleanupFence");

    assert.ok(
      outboxIndexes.some(
        (i) => keysEqual(i.key, { dedupeKey: 1 }) && i.unique === true
      ),
      "AssetCleanupOutbox.dedupeKey unique index missing"
    );
    assert.ok(
      outboxIndexes.some((i) =>
        keysEqual(i.key, { status: 1, nextRetryAt: 1, lockedUntil: 1 })
      ),
      "AssetCleanupOutbox claim query index missing"
    );
    assertPartialPurgeTtlIndex(outboxIndexes, "AssetCleanupOutbox");

    assert.equal(
      stateIndexes.some((i) => typeof i.expireAfterSeconds === "number"),
      false,
      "ReconciliationState must have zero TTL indexes"
    );

    // Expense recurring partial unique index & all options verified against Expense.js
    const expenseOccIdx = expenseIndexes.find(
      (i) =>
        keysEqual(i.key, { userId: 1, recurringRuleId: 1, occurrenceDate: 1 }) &&
        i.unique === true
    );
    assert.ok(expenseOccIdx, "Expense recurring occurrence unique index missing");
    assert.deepEqual(
      expenseOccIdx.partialFilterExpression,
      {
        recurringRuleId: { $type: "objectId" },
        occurrenceDate: { $type: "date" },
      },
      "Expense recurring partialFilterExpression options mismatch"
    );
    assert.ok(
      expenseIndexes.some((i) => keysEqual(i.key, { userId: 1, date: -1 })),
      "Expense userId+date index missing"
    );

    assert.ok(
      recurringIndexes.some((i) =>
        keysEqual(i.key, { userId: 1, status: 1, nextDueDate: 1 })
      ),
      "RecurringExpense scheduler index missing"
    );
    assert.ok(
      recurringIndexes.some((i) =>
        keysEqual(i.key, { userId: 1, createdAt: -1 })
      ),
      "RecurringExpense list index missing"
    );
    results.indexesVerified = true;

    // 4. Multi-document transaction commit & rollback (DURABLE_TX_OPTIONS)
    const pCommit = `expense-tracker/profiles/signup-${runId}-commit`;
    trackFencePublicId(pCommit);
    const { pendingUpload: pendCommit } =
      await uploadClaimService.createUploadIntent({
        publicId: pCommit,
        purpose: "signup",
        storageDriver: "cloudinary",
      });
    trackPendingId(pendCommit._id);
    const urlCommit = `https://res.cloudinary.com/sandbox/image/upload/v1/${pCommit}.png`;
    const { uploadClaimToken: tokenCommit } =
      await uploadClaimService.finalizePendingUpload({
        pendingUploadId: pendCommit._id,
        publicId: pCommit,
        imageUrl: urlCommit,
      });

    const commitUserId = new mongoose.Types.ObjectId();
    trackUserId(commitUserId);
    const commitSession = await mongoose.startSession();
    try {
      await commitSession.withTransaction(async () => {
        const consumed =
          await uploadClaimService.consumeUploadClaimInTransaction({
            rawToken: tokenCommit,
            expectedPurpose: "signup",
            targetUserId: commitUserId,
            submittedImageUrl: urlCommit,
            session: commitSession,
          });
        await User.create(
          [
            {
              _id: commitUserId,
              fullName: "Phase2G Commit User",
              email: `${runId}-commit@example.test`,
              password: "Phase2gPassword!1",
              profileImageUrl: consumed.imageUrl,
              profileImagePublicId: consumed.publicId,
              profileImageAssetSource: "cloudinary_managed",
            },
          ],
          { session: commitSession }
        );
      }, DURABLE_TX_OPTIONS);
    } finally {
      await commitSession.endSession();
    }

    const savedUser = await User.findById(commitUserId);
    const savedFence = await AssetCleanupFence.findOne({ publicId: pCommit });
    const savedPend = await PendingUpload.findById(pendCommit._id);
    assert.equal(savedUser.profileImagePublicId, pCommit);
    assert.equal(savedFence.state, "referenced");
    assert.equal(savedFence.fenceEpoch, 2);
    assert.equal(savedPend.status, "consumed");

    // Rollback check on duplicate email E11000
    const pRollback = `expense-tracker/profiles/signup-${runId}-rollback`;
    trackFencePublicId(pRollback);
    const { pendingUpload: pendRollback } =
      await uploadClaimService.createUploadIntent({
        publicId: pRollback,
        purpose: "signup",
        storageDriver: "cloudinary",
      });
    trackPendingId(pendRollback._id);
    const urlRollback = `https://res.cloudinary.com/sandbox/image/upload/v1/${pRollback}.png`;
    const { uploadClaimToken: tokenRollback } =
      await uploadClaimService.finalizePendingUpload({
        pendingUploadId: pendRollback._id,
        publicId: pRollback,
        imageUrl: urlRollback,
      });

    const dupUserId = new mongoose.Types.ObjectId();
    trackUserId(dupUserId);
    const rbSession = await mongoose.startSession();
    await assert.rejects(async () => {
      try {
        await rbSession.withTransaction(async () => {
          await uploadClaimService.consumeUploadClaimInTransaction({
            rawToken: tokenRollback,
            expectedPurpose: "signup",
            targetUserId: dupUserId,
            submittedImageUrl: urlRollback,
            session: rbSession,
          });
          await User.create(
            [
              {
                _id: dupUserId,
                fullName: "Phase2G Rollback Dup",
                email: `${runId}-commit@example.test`,
                password: "Phase2gPassword!1",
                profileImageUrl: urlRollback,
                profileImagePublicId: pRollback,
                profileImageAssetSource: "cloudinary_managed",
              },
            ],
            { session: rbSession }
          );
        }, DURABLE_TX_OPTIONS);
      } finally {
        await rbSession.endSession();
      }
    });

    const rolledBackPend = await PendingUpload.findById(pendRollback._id);
    const rolledBackFence = await AssetCleanupFence.findOne({
      publicId: pRollback,
    });
    assert.equal(rolledBackPend.status, "pending");
    assert.equal(rolledBackFence.state, "uploading_intent");
    results.txCommitRollbackVerified = true;

    // 5. User CAS conflict verification
    const pNew = `expense-tracker/profiles/user-${runId}-cas-new`;
    trackFencePublicId(pNew);
    const [casA, casB] = await Promise.all([
      User.findOneAndUpdate(
        { _id: commitUserId, profileImagePublicId: pCommit },
        { $set: { fullName: "CAS Winner", profileImagePublicId: pNew } },
        { returnDocument: "after" }
      ),
      User.findOneAndUpdate(
        { _id: commitUserId, profileImagePublicId: pCommit },
        { $set: { fullName: "CAS Loser", profileImagePublicId: `${pNew}-2` } },
        { returnDocument: "after" }
      ),
    ]);
    assert.equal([Boolean(casA), Boolean(casB)].filter(Boolean).length, 1);
    results.userCasRaceVerified = true;

    // 6. Genuine MongoDB WiredTiger WriteConflict tests (both orderings)
    // Ordering 1: Tx_worker holds uncommitted lock on AssetCleanupFence -> Tx_profile hits WriteConflict (code 112), releases barrier in catch, retries, and converges!
    const pWc1 = `expense-tracker/profiles/user-${runId}-wc1`;
    trackFencePublicId(pWc1);
    const wc1UserId = new mongoose.Types.ObjectId();
    trackUserId(wc1UserId);
    await User.create({
      _id: wc1UserId,
      fullName: "Phase2G WC1 User",
      email: `${runId}-wc1@example.test`,
      password: "Phase2gPassword!1",
      profileImageUrl: `https://res.cloudinary.com/sandbox/image/upload/v1/${pWc1}.png`,
      profileImagePublicId: pWc1,
      profileImageAssetSource: "cloudinary_managed",
    });
    await AssetCleanupFence.create({
      publicId: pWc1,
      state: "fenced",
      workerId: `${runId}-w1`,
      leaseExpiresAt: new Date(Date.now() + 90_000),
      fenceEpoch: 2,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    });

    const wc1WorkerWrote = createDeferred();
    const wc1WorkerCanCommit = createDeferred();
    const outboxKey1 = `release:${wc1UserId}:${pWc1}:${runId}-1`;
    trackOutboxKey(outboxKey1);

    const wc1WorkerSession = await mongoose.startSession();
    const wc1ProfileSession = await mongoose.startSession();
    let wc1ProfileAttempts = 0;
    const wc1Errors = [];
    let wc1SafetyTimer = null;

    try {
      const workerPromise = wc1WorkerSession.withTransaction(async () => {
        await AssetCleanupFence.updateOne(
          { publicId: pWc1, state: "fenced", fenceEpoch: 2 },
          {
            $set: {
              state: "referenced",
              referencedByUserId: wc1UserId,
              workerId: null,
              leaseExpiresAt: null,
            },
            $inc: { fenceEpoch: 1 },
          },
          { session: wc1WorkerSession }
        );
        wc1WorkerWrote.resolve();
        await awaitWithTimeout(
          wc1WorkerCanCommit.promise,
          8_000,
          "wc1 worker commit barrier"
        );
      }, DURABLE_TX_OPTIONS);

      await awaitWithTimeout(
        wc1WorkerWrote.promise,
        8_000,
        "wc1 worker initial write"
      );

      // Independent safety timer guarantees holder releases even if unexpected non-conflict behavior occurs; NEVER cleared on contender failure
      wc1SafetyTimer = setTimeout(() => wc1WorkerCanCommit.resolve(), 1_500);
      if (typeof wc1SafetyTimer.unref === "function") wc1SafetyTimer.unref();

      const profilePromise = wc1ProfileSession.withTransaction(async () => {
        wc1ProfileAttempts += 1;
        try {
          await User.findOneAndUpdate(
            { _id: wc1UserId, profileImagePublicId: pWc1 },
            { $set: { profileImagePublicId: null, profileImageUrl: null } },
            { session: wc1ProfileSession }
          );
          await uploadClaimService.releasePreviousAssetInTransaction({
            oldPublicId: pWc1,
            userId: wc1UserId,
            reason: "cleared_user_avatar",
            txNonce: `${runId}-1`,
            session: wc1ProfileSession,
          });
        } catch (err) {
          wc1Errors.push({
            attempt: wc1ProfileAttempts,
            code: err?.code ?? null,
            codeName: err?.codeName ?? null,
            labels: err?.errorLabels ? Array.from(err.errorLabels) : [],
          });
          // Release holder immediately after conflict is recorded so retry succeeds cleanly
          wc1WorkerCanCommit.resolve();
          throw err;
        }
      }, DURABLE_TX_OPTIONS);

      await Promise.all([workerPromise, profilePromise]);
    } finally {
      if (wc1SafetyTimer) clearTimeout(wc1SafetyTimer);
      wc1WorkerCanCommit.resolve();
      await Promise.all([
        wc1WorkerSession.endSession(),
        wc1ProfileSession.endSession(),
      ]);
    }

    const wc1FinalFence = await AssetCleanupFence.findOne({ publicId: pWc1 });
    const wc1FinalOutbox = await AssetCleanupOutbox.findOne({
      dedupeKey: outboxKey1,
    });
    assert.ok(
      wc1ProfileAttempts >= 2 &&
        wc1Errors.some(
          (e) =>
            e.code === 112 || e.labels.includes("TransientTransactionError")
        ),
      "Ordering 1 did not observe a genuine MongoDB WriteConflict (code 112 / TransientTransactionError) retry"
    );
    assert.equal(wc1FinalFence.state, "cleanup_pending");
    assert.ok(wc1FinalFence.releaseGeneration >= 1);
    assert.equal(wc1FinalOutbox.status, "pending");

    // Ordering 2: Tx_profile holds uncommitted lock on AssetCleanupFence -> Tx_worker hits WriteConflict (code 112), releases barrier in catch, retries, and sees unreferenced!
    const pWc2 = `expense-tracker/profiles/user-${runId}-wc2`;
    trackFencePublicId(pWc2);
    const wc2UserId = new mongoose.Types.ObjectId();
    trackUserId(wc2UserId);
    await User.create({
      _id: wc2UserId,
      fullName: "Phase2G WC2 User",
      email: `${runId}-wc2@example.test`,
      password: "Phase2gPassword!1",
      profileImageUrl: `https://res.cloudinary.com/sandbox/image/upload/v1/${pWc2}.png`,
      profileImagePublicId: pWc2,
      profileImageAssetSource: "cloudinary_managed",
    });
    await AssetCleanupFence.create({
      publicId: pWc2,
      state: "fenced",
      workerId: `${runId}-w2`,
      leaseExpiresAt: new Date(Date.now() + 90_000),
      fenceEpoch: 2,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    });

    const wc2ProfileWrote = createDeferred();
    const wc2ProfileCanCommit = createDeferred();
    const outboxKey2 = `release:${wc2UserId}:${pWc2}:${runId}-2`;
    trackOutboxKey(outboxKey2);

    const wc2ProfileSession = await mongoose.startSession();
    const wc2WorkerSession = await mongoose.startSession();
    let wc2WorkerAttempts = 0;
    const wc2Errors = [];
    let wc2SafetyTimer = null;

    try {
      const profilePromise = wc2ProfileSession.withTransaction(async () => {
        await User.findOneAndUpdate(
          { _id: wc2UserId, profileImagePublicId: pWc2 },
          { $set: { profileImagePublicId: null, profileImageUrl: null } },
          { session: wc2ProfileSession }
        );
        await uploadClaimService.releasePreviousAssetInTransaction({
          oldPublicId: pWc2,
          userId: wc2UserId,
          reason: "cleared_user_avatar",
          txNonce: `${runId}-2`,
          session: wc2ProfileSession,
        });
        wc2ProfileWrote.resolve();
        await awaitWithTimeout(
          wc2ProfileCanCommit.promise,
          8_000,
          "wc2 profile commit barrier"
        );
      }, DURABLE_TX_OPTIONS);

      await awaitWithTimeout(
        wc2ProfileWrote.promise,
        8_000,
        "wc2 profile initial write"
      );

      wc2SafetyTimer = setTimeout(() => wc2ProfileCanCommit.resolve(), 1_500);
      if (typeof wc2SafetyTimer.unref === "function") wc2SafetyTimer.unref();

      const workerPromise = wc2WorkerSession.withTransaction(async () => {
        wc2WorkerAttempts += 1;
        try {
          const refCheck = await assetCleanupService.findAssetReferenceStatus({
            publicId: pWc2,
            session: wc2WorkerSession,
          });
          await AssetCleanupFence.updateOne(
            { publicId: pWc2, state: "fenced", fenceEpoch: 2 },
            {
              $set: {
                state: refCheck.isReferenced ? "referenced" : "cleanup_pending",
                workerId: null,
                leaseExpiresAt: null,
                cleanupRequested: false,
              },
              $inc: { fenceEpoch: 1 },
            },
            { session: wc2WorkerSession }
          );
        } catch (err) {
          wc2Errors.push({
            attempt: wc2WorkerAttempts,
            code: err?.code ?? null,
            codeName: err?.codeName ?? null,
            labels: err?.errorLabels ? Array.from(err.errorLabels) : [],
          });
          wc2ProfileCanCommit.resolve();
          throw err;
        }
      }, DURABLE_TX_OPTIONS);

      await Promise.all([profilePromise, workerPromise]);
    } finally {
      if (wc2SafetyTimer) clearTimeout(wc2SafetyTimer);
      wc2ProfileCanCommit.resolve();
      await Promise.all([
        wc2ProfileSession.endSession(),
        wc2WorkerSession.endSession(),
      ]);
    }

    const wc2FinalFence = await AssetCleanupFence.findOne({ publicId: pWc2 });
    assert.ok(
      wc2WorkerAttempts >= 2 &&
        wc2Errors.some(
          (e) =>
            e.code === 112 || e.labels.includes("TransientTransactionError")
        ),
      "Ordering 2 did not observe a genuine MongoDB WriteConflict (code 112 / TransientTransactionError) retry"
    );
    assert.equal(wc2FinalFence.state, "cleanup_pending");
    results.writeConflictBothOrderingsVerified = true;
    results.writeConflictEvidence = {
      ordering1: { attempts: wc1ProfileAttempts, transientErrors: wc1Errors },
      ordering2: { attempts: wc2WorkerAttempts, transientErrors: wc2Errors },
    };

    // 7. Live Atlas prepareFenceForOutboxDeletion protection vs ready_to_destroy (ZERO Cloudinary calls)
    const pLiveGuard = `expense-tracker/profiles/user-${runId}-liveguard`;
    trackFencePublicId(pLiveGuard);
    const liveUserId = new mongoose.Types.ObjectId();
    trackUserId(liveUserId);
    await User.create({
      _id: liveUserId,
      fullName: "Phase2G LiveGuard User",
      email: `${runId}-live@example.test`,
      password: "Phase2gPassword!1",
      profileImageUrl: `https://res.cloudinary.com/sandbox/image/upload/v1/${pLiveGuard}.png`,
      profileImagePublicId: pLiveGuard,
      profileImageAssetSource: "cloudinary_managed",
    });
    await AssetCleanupFence.create({
      publicId: pLiveGuard,
      state: "cleanup_pending",
      fenceEpoch: 1,
      releaseGeneration: 0,
      cleanupRequested: true,
      isPurgeable: false,
    });

    const guardRes = await assetCleanupService.prepareFenceForOutboxDeletion({
      outbox: { publicId: pLiveGuard },
      workerId: `${runId}-guard-worker`,
    });
    assert.equal(guardRes.action, "abort_referenced");
    const restoredLiveFence = await AssetCleanupFence.findOne({
      publicId: pLiveGuard,
    });
    assert.equal(restoredLiveFence.state, "referenced");

    const pFree = `expense-tracker/profiles/signup-${runId}-free`;
    trackFencePublicId(pFree);
    await AssetCleanupFence.create({
      publicId: pFree,
      state: "cleanup_pending",
      fenceEpoch: 1,
      releaseGeneration: 0,
      cleanupRequested: false,
      isPurgeable: false,
    });
    const freeRes = await assetCleanupService.prepareFenceForOutboxDeletion({
      outbox: { publicId: pFree },
      workerId: `${runId}-free-worker`,
    });
    assert.equal(freeRes.action, "ready_to_destroy");
    assert.equal(freeRes.fence.state, "deleting");
    results.preDispatchFenceGuardsVerified = true;
  } catch (err) {
    mainError = err;
  } finally {
    // Explicit guarded teardown: deletes ONLY tracked IDs/keys created by this run, preserving any mainError
    try {
      if (mongoose.connection.readyState === 1) {
        const dbName = mongoose.connection.db?.databaseName;
        if (dbName === EXPECTED_DB_NAME) {
          if (createdUserIds.length > 0) {
            await User.deleteMany({ _id: { $in: createdUserIds } });
          }
          if (createdPendingIds.length > 0) {
            await PendingUpload.deleteMany({ _id: { $in: createdPendingIds } });
          }
          if (createdFencePublicIds.length > 0) {
            await AssetCleanupFence.deleteMany({
              publicId: { $in: createdFencePublicIds },
            });
          }
          if (createdOutboxKeys.length > 0) {
            await AssetCleanupOutbox.deleteMany({
              dedupeKey: { $in: createdOutboxKeys },
            });
          }

          const [remUsers, remPending, remFences, remOutbox] =
            await Promise.all([
              User.countDocuments({ _id: { $in: createdUserIds } }),
              PendingUpload.countDocuments({ _id: { $in: createdPendingIds } }),
              AssetCleanupFence.countDocuments({
                publicId: { $in: createdFencePublicIds },
              }),
              AssetCleanupOutbox.countDocuments({
                dedupeKey: { $in: createdOutboxKeys },
              }),
            ]);

          if (remUsers !== 0 || remPending !== 0 || remFences !== 0 || remOutbox !== 0) {
            throw new Error(
              `Teardown incomplete (remaining: users=${remUsers}, pending=${remPending}, fences=${remFences}, outbox=${remOutbox})`
            );
          }
          results.teardownVerified = true;
        } else {
          throw new Error(
            `Teardown skipped: unexpected database '${dbName || "unknown"}'`
          );
        }
      } else if (
        createdUserIds.length === 0 &&
        createdPendingIds.length === 0 &&
        createdFencePublicIds.length === 0 &&
        createdOutboxKeys.length === 0
      ) {
        results.teardownVerified = true;
      } else {
        throw new Error(
          "Teardown failed: MongoDB connection closed before deleting tracked test records"
        );
      }
    } catch (tdErr) {
      teardownError = tdErr;
      results.teardownVerified = false;
      results.teardownError = sanitizeError(tdErr);
    } finally {
      await connectDB.closeDB().catch(() => {});
    }
  }

  console.log(JSON.stringify(results, null, 2));

  if (mainError || teardownError) {
    if (mainError) {
      console.error(
        "Phase 2G Stage 1 verification failed:",
        sanitizeError(mainError)
      );
    }
    if (teardownError) {
      console.error(
        "Phase 2G Stage 1 teardown failed:",
        sanitizeError(teardownError)
      );
    }
    process.exitCode = 1;
  }
};

main();
