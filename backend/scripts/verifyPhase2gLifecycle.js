#!/usr/bin/env node
/**
 * Deployment Phase 2G — Stage 3 Combined Lifecycle Verification Runner
 *
 * Strictly targets ONLY `backend/.env.sandbox` -> `expense_tracker_sandbox_test`.
 * Exercises real Express routes, Cloudinary upload/destroy/lookup, PendingUpload claim
 * creation/consumption/replay rejection, transactional User updates, AssetCleanupFence,
 * AssetCleanupOutbox, bounded cleanup worker, and cron authorization.
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const zlib = require("zlib");
const assert = require("assert/strict");
const dotenv = require("dotenv");

const EXPECTED_DB_NAME = "expense_tracker_sandbox_test";
const SANDBOX_ENV_PATH = path.resolve(__dirname, "..", ".env.sandbox");

if (!fs.existsSync(SANDBOX_ENV_PATH)) {
  throw new Error("Missing backend/.env.sandbox; aborting without fallback.");
}

// Load ONLY backend/.env.sandbox explicitly before requiring server.js or any project module
const dotenvResult = dotenv.config({ path: SANDBOX_ENV_PATH, override: true });
if (dotenvResult.error) {
  throw new Error("Failed to parse backend/.env.sandbox; aborting.");
}
process.env.DOTENV_CONFIG_PATH = SANDBOX_ENV_PATH;

// Synthetic in-memory JWT secret only if absent in .env.sandbox; never reads backend/.env
if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
  process.env.JWT_SECRET =
    "phase2g-synthetic-in-memory-jwt-secret-key-at-least-64-chars-long";
}

const rawUri = String(process.env.MONGO_URI || "").trim();
if (!rawUri) {
  throw new Error("MONGO_URI missing in backend/.env.sandbox.");
}

// Pre-connection URI database isolation check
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

const mongoose = require("mongoose");
const connectDB = require("../config/db");
const { validateEnv, MIN_JWT_SECRET_LENGTH } = require("../config/env");

// Guard against server.js's top-level require("dotenv").config() reading backend/.env
const originalDotenvConfig = dotenv.config;
let createApp;
try {
  dotenv.config = () => ({ parsed: {} });
  ({ createApp } = require("../server"));
} finally {
  dotenv.config = originalDotenvConfig;
}
const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const ReconciliationState = require("../models/ReconciliationState");
const imageStorageService = require("../services/imageStorageService");
const uploadClaimService = require("../services/uploadClaimService");
const assetCleanupService = require("../services/assetCleanupService");

const HTTP_TIMEOUT_MS = 30_000;
const CLOUDINARY_LOOKUP_TIMEOUT_MS = 15_000;

const sanitizeError = (err) =>
  String(err?.message || err?.error?.message || "Unknown error")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted-uri]")
    .replace(/cloudinary:\/\/\S+/gi, "[redacted-cloudinary-url]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted-token]")
    .replace(/api_(?:key|secret)=[^\s&]+/gi, "[redacted-param]")
    .slice(0, 300);

const awaitWithTimeout = (promise, timeoutMs, label) => {
  let timer = null;
  const timeoutPromise = new Promise((_, rej) => {
    timer = setTimeout(
      () => rej(new Error(`Timeout waiting for ${label} (${timeoutMs}ms)`)),
      timeoutMs
    );
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

// Standard IEEE 802.3 CRC-32 for creating valid minimal PNGs in memory
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const makePngChunk = (type, data) => {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
};

const createValidPngBuffer = (r = 0x87, g = 0x5c, b = 0xf5) => {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x01,
    0x08,
    0x02,
    0x00,
    0x00,
    0x00,
  ]);
  const rawScanline = Buffer.from([0x00, r, g, b]);
  const idatData = zlib.deflateSync(rawScanline);
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdrData),
    makePngChunk("IDAT", idatData),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
};

const buildMultipartImageBody = (pngBuffer, filename = "avatar.png") => {
  const boundary = `----Phase2GLifecycle${crypto.randomBytes(8).toString("hex")}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
      `Content-Type: image/png\r\n\r\n`,
    "utf8"
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([header, pngBuffer, footer]),
  };
};

const requestJson = (baseUrl, method, urlPath, { headers = {}, body = null } = {}) =>
  new Promise((resolve, reject) => {
    const target = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
        timeout: HTTP_TIMEOUT_MS,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const rawText = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = rawText ? JSON.parse(rawText) : null;
          } catch {
            parsed = { rawText };
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );

    req.on("timeout", () => {
      req.destroy(new Error(`HTTP request timeout on ${method} ${urlPath}`));
    });
    req.on("error", reject);

    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });

const checkExactAssetExists = async (sdk, publicId) => {
  try {
    const resource = await awaitWithTimeout(
      sdk.api.resource(publicId, { resource_type: "image", type: "upload" }),
      CLOUDINARY_LOOKUP_TIMEOUT_MS,
      "cloudinary exact resource lookup"
    );
    return { exists: true, httpCode: 200, resource };
  } catch (err) {
    const httpCode = Number(
      err?.http_code || err?.error?.http_code || err?.statusCode || err?.status || 0
    );
    if (httpCode === 404) {
      return { exists: false, httpCode: 404 };
    }
    throw err;
  }
};

const main = async () => {
  const runId = `phase2g-${crypto.randomBytes(6).toString("hex")}`;
  const testEmail = `${runId}@example.test`;
  const replayEmail = `${runId}-replay@example.test`;
  const workerId = `${runId}-cleanup-worker`;

  const results = {
    runId,
    overallPass: false,
    databaseVerified: false,
    ephemeralServerStarted: false,
    testUserId: null,
    generatedPublicIds: {
      initialPublicId: null,
      replacementPublicId: null,
    },
    uploadVerification: {
      initialUploadOk: false,
      replacementUploadOk: false,
      claimHashStoredSafely: false,
      secretsRedactedInResponses: false,
    },
    claimVerification: {
      signupConsumed: false,
      userReferencesInitialAsset: false,
      pendingMarkedConsumed: false,
      signupReplayRejected: false,
      profileUpdateReplayRejected: false,
    },
    profileReplacementVerification: {
      profileUpdatedOk: false,
      userReferencesReplacementAsset: false,
      oldAssetPreservedDuringTx: false,
      oldAssetFencePendingAndOutboxQueued: false,
    },
    cleanupLifecycleVerification: {
      referencedAssetProtected: false,
      unreferencedOldAssetEligible: false,
      workerBatchSummary: null,
      oldFenceDeletedAndOutboxCleaned: false,
      oldAssetPostDeleteHttpStatus: null,
      newAssetStillPresentHttpStatus: null,
    },
    cronAuthVerification: {
      unauthenticatedAuthRouteRejected: false,
      unauthenticatedProfileUploadRejected: false,
      unauthenticatedCronRejected: false,
      invalidCronTokenRejected: false,
      validSandboxCronSecretAccepted: false,
    },
    databaseIntegrityVerification: {
      userVerified: false,
      pendingUploadsVerified: false,
      fencesVerified: false,
      outboxVerified: false,
      reconciliationStateVerified: false,
    },
    cleanupStatus: "not_attempted",
    cleanupVerified: false,
    testOwnedArtifactsVerifiedClean: false,
    reconciliationStateIsolation: {
      preExistingSingletonDetected: false,
      exclusiveOwnershipClaimed: false,
      singletonDeletedInTeardown: false,
      singletonPreserved: false,
      teardownDidNotModifySingleton: true,
      observedGlobalEpoch: null,
      observedMode: null,
      limitation:
        "Exclusive creation/ownership of the shared ReconciliationState singleton cannot be claimed without modifying production code (pre-check TOCTOU, batch summary omits globalEpoch/upsert flag, and releaseGlobalModeLease clears activeWorkerId). Teardown preserves the shared singleton untouched.",
    },
    remainingArtifacts: {
      unresolvedSignupUpload: false,
      cloudinaryPublicIds: [],
      ambiguousCloudinaryPublicIds: [],
      userIds: [],
      pendingUploadIds: [],
      fencePublicIds: [],
      outboxPublicIds: [],
    },
    errors: {
      primary: null,
      cleanup: null,
    },
  };

  let server = null;
  let sdk = null;
  let testUserId = null;
  let hadPreExistingReconciliationState = false;
  let signupUploadAttempted = false;
  let signupUploadTokenReceived = false;
  const trackedPendingIds = [];
  const trackedPublicIds = [];
  const ambiguousUploadPublicIds = [];
  const trackedUserEmails = [testEmail, replayEmail];

  const trackPendingId = (id) => {
    if (id && !trackedPendingIds.some((x) => String(x) === String(id))) {
      trackedPendingIds.push(id);
    }
  };
  const trackPublicId = (publicId) => {
    if (
      typeof publicId === "string" &&
      publicId.startsWith(`${imageStorageService.MANAGED_PROFILE_FOLDER}/`) &&
      !trackedPublicIds.includes(publicId)
    ) {
      trackedPublicIds.push(publicId);
    }
  };

  let primaryError = null;
  let cleanupError = null;

  try {
    // 1. Validate sandbox configuration strictly
    const envConfig = validateEnv(process.env);
    assert.equal(envConfig.imageStorageDriver, "cloudinary");
    assert.equal(envConfig.cloudinaryConfigured, true);
    const rawCronSecret =
      typeof process.env.CRON_SECRET === "string"
        ? process.env.CRON_SECRET.trim()
        : "";
    assert.ok(
      rawCronSecret.length >= MIN_JWT_SECRET_LENGTH,
      "CRON_SECRET must be configured with at least 32 chars in backend/.env.sandbox"
    );
    sdk = imageStorageService.getConfiguredCloudinaryClient(process.env);

    // 2. Connect to MongoDB sandbox and assert exact database name
    await connectDB(rawUri);
    const actualDbName = mongoose.connection.db?.databaseName;
    assert.equal(
      actualDbName,
      EXPECTED_DB_NAME,
      `Connected to unexpected DB '${actualDbName}'`
    );
    results.databaseVerified = true;

    const initialReconState = await ReconciliationState.findById(
      ReconciliationState.DEFAULT_SINGLETON_ID
    );
    hadPreExistingReconciliationState = Boolean(initialReconState);
    results.reconciliationStateIsolation.preExistingSingletonDetected =
      hadPreExistingReconciliationState;

    await Promise.all([
      User.createIndexes(),
      PendingUpload.createIndexes(),
      AssetCleanupFence.createIndexes(),
      AssetCleanupOutbox.createIndexes(),
      ReconciliationState.createIndexes(),
    ]);

    // 3. Start ephemeral Express server bound to loopback on an available port
    const app = createApp(envConfig);
    await new Promise((resolve, reject) => {
      server = app.listen(0, "127.0.0.1", () => resolve());
      server.once("error", reject);
    });
    const addr = server.address();
    assert.ok(addr && typeof addr.port === "number" && addr.port > 0);
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    results.ephemeralServerStarted = true;

    // 4. Scenario E (pre-auth checks): Unauthenticated and invalid/valid cron checks
    const unauthUserRes = await requestJson(baseUrl, "GET", "/api/v1/auth/getUser");
    assert.equal(unauthUserRes.status, 401);
    results.cronAuthVerification.unauthenticatedAuthRouteRejected = true;

    const unauthProfileUpload = buildMultipartImageBody(
      createValidPngBuffer(0x11, 0x22, 0x33),
      "unauth.png"
    );
    const unauthUploadRes = await requestJson(
      baseUrl,
      "POST",
      "/api/v1/auth/upload-profile-image",
      {
        headers: { "Content-Type": unauthProfileUpload.contentType },
        body: unauthProfileUpload.body,
      }
    );
    assert.equal(unauthUploadRes.status, 401);
    results.cronAuthVerification.unauthenticatedProfileUploadRejected = true;

    const unauthCronRes = await requestJson(
      baseUrl,
      "GET",
      "/api/v1/internal/cron/status"
    );
    assert.equal(unauthCronRes.status, 401);
    results.cronAuthVerification.unauthenticatedCronRejected = true;

    const invalidCronRes = await requestJson(
      baseUrl,
      "GET",
      "/api/v1/internal/cron/status",
      {
        headers: {
          Authorization: `Bearer ${runId}-invalid-cron-secret-value`,
        },
      }
    );
    assert.equal(invalidCronRes.status, 401);
    results.cronAuthVerification.invalidCronTokenRejected = true;

    const validCronRes = await requestJson(
      baseUrl,
      "GET",
      "/api/v1/internal/cron/status",
      {
        headers: { Authorization: `Bearer ${rawCronSecret}` },
      }
    );
    assert.equal(validCronRes.status, 200);
    assert.ok(validCronRes.body && typeof validCronRes.body === "object");
    results.cronAuthVerification.validSandboxCronSecretAccepted = true;

    // 5. Scenario A: Initial profile image upload via real public upload route
    const initialPng = createValidPngBuffer(0x87, 0x5c, 0xf5);
    const initialMultipart = buildMultipartImageBody(initialPng, "initial.png");
    signupUploadAttempted = true;
    const uploadInitialRes = await requestJson(
      baseUrl,
      "POST",
      "/api/v1/auth/upload-image",
      {
        headers: { "Content-Type": initialMultipart.contentType },
        body: initialMultipart.body,
      }
    );
    assert.equal(
      uploadInitialRes.status,
      200,
      `Initial upload failed (${uploadInitialRes.status}): ${uploadInitialRes.body?.message || ""}`
    );
    const initialImageUrl = uploadInitialRes.body?.imageUrl;
    const initialClaimToken = uploadInitialRes.body?.uploadClaimToken;
    assert.equal(typeof initialImageUrl, "string");
    assert.ok(initialImageUrl.startsWith("https://"));
    assert.equal(typeof initialClaimToken, "string");
    assert.ok(
      initialClaimToken.length >= uploadClaimService.MIN_CLAIM_TOKEN_LENGTH
    );
    assert.equal(uploadInitialRes.body?.tokenHash, undefined);
    assert.equal(uploadInitialRes.body?.publicId, undefined);
    signupUploadTokenReceived = true;

    // Attribute signup PendingUpload deterministically via SHA-256 hash of returned uploadClaimToken
    const initialTokenHash = uploadClaimService.hashClaimToken(initialClaimToken);
    const initialPending = await PendingUpload.findOne({
      tokenHash: initialTokenHash,
    });
    assert.ok(initialPending, "Initial PendingUpload record missing");
    assert.equal(initialPending.purpose, "signup");
    assert.equal(initialPending.status, "pending");
    assert.equal(initialPending.storageDriver, "cloudinary");
    assert.equal(initialPending.imageUrl, initialImageUrl);
    assert.notEqual(initialPending.tokenHash, initialClaimToken);

    const initialPublicId = initialPending.publicId;
    assert.ok(
      initialPublicId.startsWith(
        `${imageStorageService.MANAGED_PROFILE_FOLDER}/signup-`
      )
    );
    trackPendingId(initialPending._id);
    trackPublicId(initialPublicId);
    results.generatedPublicIds.initialPublicId = initialPublicId;

    const initialFencePre = await AssetCleanupFence.findOne({
      publicId: initialPublicId,
    });
    assert.ok(initialFencePre);
    assert.equal(initialFencePre.state, "uploading_intent");

    const initialCloudCheck = await checkExactAssetExists(sdk, initialPublicId);
    assert.equal(initialCloudCheck.exists, true);
    assert.ok(
      imageStorageService.MANAGED_PROFILE_TAGS.every((t) =>
        (initialCloudCheck.resource?.tags || []).includes(t)
      )
    );

    results.uploadVerification.initialUploadOk = true;
    results.uploadVerification.claimHashStoredSafely = true;
    results.uploadVerification.secretsRedactedInResponses = true;

    // 6. Scenario B: Signup claim consumption + replay rejection via real /register route
    const registerRes = await requestJson(
      baseUrl,
      "POST",
      "/api/v1/auth/register",
      {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: `Phase2G ${runId}`,
          email: testEmail,
          password: "Phase2gLifecycle!1",
          profileImageUrl: initialImageUrl,
          uploadClaimToken: initialClaimToken,
          currency: "USD",
        }),
      }
    );
    assert.equal(
      registerRes.status,
      201,
      `Signup failed (${registerRes.status}): ${registerRes.body?.message || ""}`
    );
    const authToken = registerRes.body?.token;
    testUserId = registerRes.body?.id || registerRes.body?.user?._id;
    assert.ok(testUserId, "Registered user ID missing");
    assert.equal(typeof authToken, "string");
    assert.ok(authToken.length > 20);
    assert.equal(registerRes.body?.user?.password, undefined);
    assert.equal(registerRes.body?.user?.tokenVersion, undefined);
    results.testUserId = String(testUserId);

    const registeredUser = await User.findById(testUserId);
    assert.ok(registeredUser);
    assert.equal(registeredUser.profileImagePublicId, initialPublicId);
    assert.equal(registeredUser.profileImageAssetSource, "cloudinary_managed");
    assert.equal(registeredUser.profileImageUrl, initialImageUrl);

    const consumedInitialPending = await PendingUpload.findById(
      initialPending._id
    );
    assert.equal(consumedInitialPending.status, "consumed");
    assert.equal(
      String(consumedInitialPending.consumedByUserId),
      String(testUserId)
    );

    const referencedInitialFence = await AssetCleanupFence.findOne({
      publicId: initialPublicId,
    });
    assert.equal(referencedInitialFence.state, "referenced");
    assert.equal(
      String(referencedInitialFence.referencedByUserId),
      String(testUserId)
    );

    // Replay consumed signup claim with distinct email -> must reject (409)
    const replaySignupRes = await requestJson(
      baseUrl,
      "POST",
      "/api/v1/auth/register",
      {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName: `Phase2G Replay ${runId}`,
          email: replayEmail,
          password: "Phase2gLifecycle!1",
          profileImageUrl: initialImageUrl,
          uploadClaimToken: initialClaimToken,
          currency: "USD",
        }),
      }
    );
    assert.equal(replaySignupRes.status, 409);
    const replayUserExists = await User.exists({ email: replayEmail });
    assert.equal(Boolean(replayUserExists), false);

    results.claimVerification.signupConsumed = true;
    results.claimVerification.userReferencesInitialAsset = true;
    results.claimVerification.pendingMarkedConsumed = true;
    results.claimVerification.signupReplayRejected = true;

    // Verify cleanup reference protection holds while initial asset is referenced
    const refCheckWhileOwned = await assetCleanupService.findAssetReferenceStatus({
      publicId: initialPublicId,
    });
    assert.equal(refCheckWhileOwned.isReferenced, true);
    assert.equal(String(refCheckWhileOwned.activeUser?._id), String(testUserId));
    results.cleanupLifecycleVerification.referencedAssetProtected = true;

    // 7. Scenario C: Profile image upload & replacement via real protected routes
    const replacementPng = createValidPngBuffer(0x22, 0xc5, 0x5e);
    const replacementMultipart = buildMultipartImageBody(
      replacementPng,
      "replacement.png"
    );
    const uploadReplaceRes = await requestJson(
      baseUrl,
      "POST",
      "/api/v1/auth/upload-profile-image",
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": replacementMultipart.contentType,
        },
        body: replacementMultipart.body,
      }
    );
    if (uploadReplaceRes.status >= 500 && testUserId) {
      const pendingOwned = await PendingUpload.find({
        ownerUserId: testUserId,
        purpose: "profile_update",
      });
      for (const doc of pendingOwned) {
        trackPendingId(doc._id);
        trackPublicId(doc.publicId);
        if (
          doc.status === "uploading" &&
          !ambiguousUploadPublicIds.includes(doc.publicId)
        ) {
          ambiguousUploadPublicIds.push(doc.publicId);
        }
      }
    }
    assert.equal(
      uploadReplaceRes.status,
      200,
      `Replacement upload failed (${uploadReplaceRes.status}): ${uploadReplaceRes.body?.message || ""}`
    );
    const replacementImageUrl = uploadReplaceRes.body?.imageUrl;
    const replacementClaimToken = uploadReplaceRes.body?.uploadClaimToken;
    assert.equal(typeof replacementImageUrl, "string");
    assert.ok(replacementImageUrl.startsWith("https://"));
    assert.equal(typeof replacementClaimToken, "string");

    const replacementTokenHash =
      uploadClaimService.hashClaimToken(replacementClaimToken);
    const replacementPending = await PendingUpload.findOne({
      tokenHash: replacementTokenHash,
    });
    assert.ok(replacementPending);
    assert.equal(replacementPending.purpose, "profile_update");
    assert.equal(
      String(replacementPending.ownerUserId),
      String(testUserId)
    );
    assert.equal(replacementPending.status, "pending");

    const replacementPublicId = replacementPending.publicId;
    assert.ok(
      replacementPublicId.startsWith(
        `${imageStorageService.MANAGED_PROFILE_FOLDER}/user-${String(testUserId).toLowerCase()}-`
      )
    );
    trackPendingId(replacementPending._id);
    trackPublicId(replacementPublicId);
    results.generatedPublicIds.replacementPublicId = replacementPublicId;
    results.uploadVerification.replacementUploadOk = true;

    const updateProfileRes = await requestJson(
      baseUrl,
      "PUT",
      "/api/v1/auth/update-profile",
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          fullName: `Phase2G Updated ${runId}`,
          profileImageUrl: replacementImageUrl,
          uploadClaimToken: replacementClaimToken,
        }),
      }
    );
    assert.equal(
      updateProfileRes.status,
      200,
      `Profile update failed (${updateProfileRes.status}): ${updateProfileRes.body?.message || ""}`
    );
    results.profileReplacementVerification.profileUpdatedOk = true;

    const updatedUser = await User.findById(testUserId);
    assert.equal(updatedUser.profileImagePublicId, replacementPublicId);
    assert.equal(updatedUser.profileImageAssetSource, "cloudinary_managed");
    assert.equal(updatedUser.profileImageUrl, replacementImageUrl);
    results.profileReplacementVerification.userReferencesReplacementAsset = true;

    // Replay consumed profile_update claim -> must reject (409)
    const replayUpdateRes = await requestJson(
      baseUrl,
      "PUT",
      "/api/v1/auth/update-profile",
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          profileImageUrl: replacementImageUrl,
          uploadClaimToken: replacementClaimToken,
        }),
      }
    );
    assert.equal(replayUpdateRes.status, 409);
    results.claimVerification.profileUpdateReplayRejected = true;

    // Verify controller transaction queued cleanup rather than destroying old asset inline
    const oldAssetStillLive = await checkExactAssetExists(sdk, initialPublicId);
    assert.equal(oldAssetStillLive.exists, true);
    results.profileReplacementVerification.oldAssetPreservedDuringTx = true;

    const releasedOldFence = await AssetCleanupFence.findOne({
      publicId: initialPublicId,
    });
    const pendingOldOutbox = await AssetCleanupOutbox.findOne({
      publicId: initialPublicId,
    });
    assert.equal(releasedOldFence.state, "cleanup_pending");
    assert.equal(releasedOldFence.cleanupRequested, true);
    assert.ok(releasedOldFence.releaseGeneration >= 1);
    assert.ok(pendingOldOutbox);
    assert.equal(pendingOldOutbox.status, "pending");
    assert.equal(pendingOldOutbox.reason, "replaced_user_avatar");
    results.profileReplacementVerification.oldAssetFencePendingAndOutboxQueued = true;

    // 8. Scenario D: Cleanup lifecycle — guard against shared ReconciliationState & unrelated records first!
    const refOldAfterUpdate = await assetCleanupService.findAssetReferenceStatus({
      publicId: initialPublicId,
    });
    const refNewAfterUpdate = await assetCleanupService.findAssetReferenceStatus({
      publicId: replacementPublicId,
    });
    assert.equal(refOldAfterUpdate.isReferenced, false);
    assert.equal(refNewAfterUpdate.isReferenced, true);
    results.cleanupLifecycleVerification.unreferencedOldAssetEligible = true;

    const preWorkerReconState = await ReconciliationState.findById(
      ReconciliationState.DEFAULT_SINGLETON_ID
    );
    if (preWorkerReconState) {
      hadPreExistingReconciliationState = true;
      results.reconciliationStateIsolation.preExistingSingletonDetected = true;
      results.reconciliationStateIsolation.observedGlobalEpoch =
        preWorkerReconState.globalEpoch ?? null;
      results.reconciliationStateIsolation.observedMode =
        preWorkerReconState.mode ?? null;
      throw new Error(
        `Refusing to run cleanup worker: pre-existing shared ReconciliationState singleton exists (mode=${preWorkerReconState.mode}, globalEpoch=${preWorkerReconState.globalEpoch}, blockedReason=${preWorkerReconState.blockedReason || "none"})`
      );
    }

    const unrelatedPendingOutboxCount = await AssetCleanupOutbox.countDocuments({
      status: "pending",
      publicId: { $nin: trackedPublicIds },
    });
    assert.equal(
      unrelatedPendingOutboxCount,
      0,
      `Refusing to run cleanup batch: ${unrelatedPendingOutboxCount} unrelated pending outbox record(s) exist in sandbox`
    );

    const batchSummary = await assetCleanupService.runCleanupOutboxBatch({
      maxItems: 5,
      timeBudgetMs: 25_000,
      workerId,
      storageDriver: "cloudinary",
    });
    results.cleanupLifecycleVerification.workerBatchSummary = batchSummary;
    assert.notEqual(
      batchSummary.blocked,
      true,
      `Cleanup batch blocked: ${batchSummary.reason || "unknown"}`
    );
    assert.notEqual(
      batchSummary.skipped,
      true,
      `Cleanup batch skipped: ${batchSummary.reason || "unknown"}`
    );
    assert.equal(batchSummary.deleted, 1);
    assert.equal(batchSummary.processed, 1);

    // 9. Scenario F & post-delete Cloudinary verification
    const deletedOldFence = await AssetCleanupFence.findOne({
      publicId: initialPublicId,
    });
    const cleanedOldOutbox = await AssetCleanupOutbox.findById(
      pendingOldOutbox._id
    );
    const activeNewFence = await AssetCleanupFence.findOne({
      publicId: replacementPublicId,
    });
    const consumedNewPending = await PendingUpload.findById(
      replacementPending._id
    );
    const reconState = await ReconciliationState.findById(
      ReconciliationState.DEFAULT_SINGLETON_ID
    );

    assert.equal(deletedOldFence.state, "deleted");
    assert.equal(cleanedOldOutbox.status, "cleaned");
    assert.equal(cleanedOldOutbox.cloudinaryResult, "ok");
    assert.equal(activeNewFence.state, "referenced");
    assert.equal(consumedNewPending.status, "consumed");
    assert.ok(reconState);
    assert.equal(reconState.mode, "idle");

    results.cleanupLifecycleVerification.oldFenceDeletedAndOutboxCleaned = true;
    results.databaseIntegrityVerification.userVerified = true;
    results.databaseIntegrityVerification.pendingUploadsVerified = true;
    results.databaseIntegrityVerification.fencesVerified = true;
    results.databaseIntegrityVerification.outboxVerified = true;
    results.databaseIntegrityVerification.reconciliationStateVerified = true;

    const oldPostDeleteLookup = await checkExactAssetExists(sdk, initialPublicId);
    results.cleanupLifecycleVerification.oldAssetPostDeleteHttpStatus =
      oldPostDeleteLookup.httpCode;
    assert.equal(oldPostDeleteLookup.exists, false);
    assert.equal(oldPostDeleteLookup.httpCode, 404);

    const newStillPresentLookup = await checkExactAssetExists(
      sdk,
      replacementPublicId
    );
    results.cleanupLifecycleVerification.newAssetStillPresentHttpStatus =
      newStillPresentLookup.httpCode;
    assert.equal(newStillPresentLookup.exists, true);
    assert.equal(newStillPresentLookup.httpCode, 200);
  } catch (err) {
    primaryError = err;
    results.errors.primary = sanitizeError(err);
  } finally {
    // Close ephemeral HTTP server first so no in-flight route handlers remain active during teardown
    if (server) {
      await new Promise((resolve) => server.close(() => resolve()));
    }

    // Strict dependency-ordered teardown:
    // 1) Remove test User reference first
    // 2) Verify no other User or other active PendingUpload references each tracked asset
    // 3) Delete exact tracked Cloudinary assets and verify HTTP 404 via Admin API
    // 4) ONLY after verified HTTP 404 absence, delete corresponding test-owned PendingUpload, Fence, and Outbox records
    // 5) Preserve DB recovery records if any Cloudinary cleanup fails or is ambiguous
    try {
      const unresolvedSignupUpload =
        signupUploadAttempted && !signupUploadTokenReceived;
      if (unresolvedSignupUpload) {
        results.remainingArtifacts.unresolvedSignupUpload = true;
      }

      if (mongoose.connection.readyState === 1) {
        const dbName = mongoose.connection.db?.databaseName;
        if (dbName !== EXPECTED_DB_NAME) {
          throw new Error(
            `Teardown skipped: unexpected DB '${dbName || "unknown"}'`
          );
        }

        // Collect any profile_update PendingUpload rows owned strictly by testUserId
        if (testUserId) {
          const userPendingDocs = await PendingUpload.find({
            ownerUserId: testUserId,
            purpose: "profile_update",
          }).select("_id publicId status");
          for (const doc of userPendingDocs) {
            trackPendingId(doc._id);
            trackPublicId(doc.publicId);
            if (
              doc.status === "uploading" &&
              !ambiguousUploadPublicIds.includes(doc.publicId)
            ) {
              ambiguousUploadPublicIds.push(doc.publicId);
            }
          }
        }

        // Step 1: Remove test User reference first
        if (testUserId) {
          await User.deleteOne({ _id: testUserId });
        }
        await User.deleteMany({ email: { $in: trackedUserEmails } });

        // Step 2 & 3: Verify no external reference, delete exact tracked Cloudinary assets, and verify HTTP 404
        const verifiedCleanedPublicIds = [];
        if (sdk && trackedPublicIds.length > 0) {
          for (const pid of trackedPublicIds) {
            const [otherUserRef, otherActivePendingRef] = await Promise.all([
              User.exists({ profileImagePublicId: pid }),
              PendingUpload.exists({
                publicId: pid,
                _id: { $nin: trackedPendingIds },
                status: { $in: ["uploading", "pending"] },
              }),
            ]);

            if (otherUserRef || otherActivePendingRef) {
              results.remainingArtifacts.cloudinaryPublicIds.push(pid);
              continue;
            }

            let assetVerifiedAbsent = false;
            try {
              const preCheck = await checkExactAssetExists(sdk, pid);
              if (preCheck.exists) {
                const destroyRes =
                  await imageStorageService.destroyProfileImageAsset({
                    publicId: pid,
                    client: sdk,
                  });
                if (
                  destroyRes.outcome === "ok" ||
                  destroyRes.outcome === "not_found"
                ) {
                  const postCheck = await checkExactAssetExists(sdk, pid);
                  if (!postCheck.exists && postCheck.httpCode === 404) {
                    assetVerifiedAbsent = true;
                  } else {
                    results.remainingArtifacts.cloudinaryPublicIds.push(pid);
                  }
                } else {
                  results.remainingArtifacts.cloudinaryPublicIds.push(pid);
                }
              } else if (ambiguousUploadPublicIds.includes(pid)) {
                // Ambiguous 5xx upload with immediate 404 cannot be assumed clean; preserve DB recovery records
                results.remainingArtifacts.ambiguousCloudinaryPublicIds.push(
                  pid
                );
              } else if (preCheck.httpCode === 404) {
                assetVerifiedAbsent = true;
              }
            } catch (_) {
              results.remainingArtifacts.cloudinaryPublicIds.push(pid);
            }

            if (assetVerifiedAbsent) {
              verifiedCleanedPublicIds.push(pid);
            }
          }
        } else if (!sdk && trackedPublicIds.length > 0) {
          results.remainingArtifacts.cloudinaryPublicIds.push(
            ...trackedPublicIds
          );
        }

        // Step 4: Only after verified HTTP 404 absence, delete test-owned PendingUpload, Fence, and Outbox records
        if (verifiedCleanedPublicIds.length > 0) {
          await PendingUpload.deleteMany({
            _id: { $in: trackedPendingIds },
            publicId: { $in: verifiedCleanedPublicIds },
          });
          await AssetCleanupFence.deleteMany({
            publicId: { $in: verifiedCleanedPublicIds },
          });
          await AssetCleanupOutbox.deleteMany({
            publicId: { $in: verifiedCleanedPublicIds },
          });
        }

        // Verify zero remaining DB records for this run (or report preserved recovery records if Cloudinary cleanup failed)
        const [remUsers, remPending, remFences, remOutbox] = await Promise.all([
          User.find({
            $or: [
              ...(testUserId ? [{ _id: testUserId }] : []),
              { email: { $in: trackedUserEmails } },
            ],
          }).select("_id"),
          trackedPendingIds.length > 0
            ? PendingUpload.find({ _id: { $in: trackedPendingIds } }).select(
                "_id"
              )
            : Promise.resolve([]),
          trackedPublicIds.length > 0
            ? AssetCleanupFence.find({
                publicId: { $in: trackedPublicIds },
              }).select("publicId")
            : Promise.resolve([]),
          trackedPublicIds.length > 0
            ? AssetCleanupOutbox.find({
                publicId: { $in: trackedPublicIds },
              }).select("publicId")
            : Promise.resolve([]),
        ]);

        results.remainingArtifacts.userIds = remUsers.map((d) => String(d._id));
        results.remainingArtifacts.pendingUploadIds = remPending.map((d) =>
          String(d._id)
        );
        results.remainingArtifacts.fencePublicIds = remFences.map(
          (d) => d.publicId
        );
        results.remainingArtifacts.outboxPublicIds = remOutbox.map(
          (d) => d.publicId
        );

        const allAssetsClean =
          !unresolvedSignupUpload &&
          verifiedCleanedPublicIds.length === trackedPublicIds.length &&
          results.remainingArtifacts.cloudinaryPublicIds.length === 0 &&
          results.remainingArtifacts.ambiguousCloudinaryPublicIds.length === 0;

        const hasResidue =
          unresolvedSignupUpload ||
          results.remainingArtifacts.userIds.length > 0 ||
          results.remainingArtifacts.pendingUploadIds.length > 0 ||
          results.remainingArtifacts.fencePublicIds.length > 0 ||
          results.remainingArtifacts.outboxPublicIds.length > 0 ||
          results.remainingArtifacts.cloudinaryPublicIds.length > 0 ||
          results.remainingArtifacts.ambiguousCloudinaryPublicIds.length > 0;

        if (hasResidue) {
          throw new Error(
            unresolvedSignupUpload
              ? "Teardown incomplete: initial signup upload failed before returning uploadClaimToken and cannot be safely attributed without broad queries"
              : "Teardown incomplete: remaining tracked artifacts or preserved recovery records reported in remainingArtifacts"
          );
        }

        results.testOwnedArtifactsVerifiedClean = allAssetsClean;

        // Inspect ReconciliationState read-only; NEVER delete, overwrite, or restore the shared singleton.
        const finalReconState = await ReconciliationState.findById(
          ReconciliationState.DEFAULT_SINGLETON_ID
        );
        if (finalReconState) {
          results.reconciliationStateIsolation.singletonPreserved = true;
          results.reconciliationStateIsolation.singletonDeletedInTeardown = false;
          results.reconciliationStateIsolation.teardownDidNotModifySingleton = true;
          results.reconciliationStateIsolation.observedGlobalEpoch =
            finalReconState.globalEpoch ?? null;
          results.reconciliationStateIsolation.observedMode =
            finalReconState.mode ?? null;
          results.cleanupVerified = allAssetsClean;
          results.cleanupStatus = allAssetsClean
            ? "verified_test_artifacts_clean_shared_singleton_preserved"
            : "incomplete_or_failed";
        } else {
          results.reconciliationStateIsolation.singletonPreserved = false;
          results.cleanupVerified = allAssetsClean;
          results.cleanupStatus = allAssetsClean
            ? "verified_clean_no_singleton"
            : "incomplete_or_failed";
        }
      } else if (
        !unresolvedSignupUpload &&
        !testUserId &&
        trackedPendingIds.length === 0 &&
        trackedPublicIds.length === 0
      ) {
        results.testOwnedArtifactsVerifiedClean = true;
        results.cleanupVerified = true;
        results.cleanupStatus = "not_needed";
      } else {
        results.remainingArtifacts.cloudinaryPublicIds.push(...trackedPublicIds);
        throw new Error(
          "Teardown incomplete: MongoDB disconnected before completing cleanup"
        );
      }
    } catch (tdErr) {
      cleanupError = tdErr;
      results.cleanupVerified = false;
      results.cleanupStatus = "incomplete_or_failed";
      results.errors.cleanup = sanitizeError(tdErr);
    } finally {
      await connectDB.closeDB().catch(() => {});
    }
  }

  results.overallPass = Boolean(
    !primaryError &&
      !cleanupError &&
      results.databaseVerified &&
      results.ephemeralServerStarted &&
      results.uploadVerification.initialUploadOk &&
      results.uploadVerification.replacementUploadOk &&
      results.claimVerification.signupConsumed &&
      results.claimVerification.signupReplayRejected &&
      results.claimVerification.profileUpdateReplayRejected &&
      results.profileReplacementVerification.profileUpdatedOk &&
      results.profileReplacementVerification.oldAssetPreservedDuringTx &&
      results.profileReplacementVerification.oldAssetFencePendingAndOutboxQueued &&
      results.cleanupLifecycleVerification.referencedAssetProtected &&
      results.cleanupLifecycleVerification.unreferencedOldAssetEligible &&
      results.cleanupLifecycleVerification.oldFenceDeletedAndOutboxCleaned &&
      results.cleanupLifecycleVerification.oldAssetPostDeleteHttpStatus === 404 &&
      results.cleanupLifecycleVerification.newAssetStillPresentHttpStatus === 200 &&
      results.cronAuthVerification.unauthenticatedAuthRouteRejected &&
      results.cronAuthVerification.unauthenticatedProfileUploadRejected &&
      results.cronAuthVerification.unauthenticatedCronRejected &&
      results.cronAuthVerification.invalidCronTokenRejected &&
      results.cronAuthVerification.validSandboxCronSecretAccepted &&
      results.databaseIntegrityVerification.userVerified &&
      results.databaseIntegrityVerification.pendingUploadsVerified &&
      results.databaseIntegrityVerification.fencesVerified &&
      results.databaseIntegrityVerification.outboxVerified &&
      results.databaseIntegrityVerification.reconciliationStateVerified &&
      results.testOwnedArtifactsVerifiedClean &&
      !results.reconciliationStateIsolation.singletonDeletedInTeardown &&
      results.cleanupVerified
  );

  console.log(JSON.stringify(results, null, 2));

  if (!results.overallPass || primaryError || cleanupError) {
    if (primaryError) {
      console.error(
        "Phase 2G Stage 3 lifecycle verification failed:",
        sanitizeError(primaryError)
      );
    }
    if (cleanupError) {
      console.error(
        "Phase 2G Stage 3 lifecycle cleanup failed:",
        sanitizeError(cleanupError)
      );
    }
    process.exitCode = 1;
  }
};

main();
