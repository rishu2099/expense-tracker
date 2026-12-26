/**
 * Deployment Phase 2B — Models, Image Storage & Upload Claim Service Tests
 * Runs strictly offline with mocked Cloudinary SDK / in-memory transaction stubs.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const mongoose = require("mongoose");

const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const ReconciliationState = require("../models/ReconciliationState");
const imageStorageService = require("../services/imageStorageService");
const uploadClaimService = require("../services/uploadClaimService");

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const hasPartialPurgeTtlIndex = (schema) =>
  schema.indexes().some(
    ([fields, opts]) =>
      fields.purgeAfter === 1 &&
      opts.expireAfterSeconds === 0 &&
      opts.partialFilterExpression?.isPurgeable === true
  );

const hasUnconditionalTtlIndex = (schema) =>
  schema.indexes().some(
    ([, opts]) =>
      typeof opts.expireAfterSeconds === "number" &&
      !opts.partialFilterExpression
  );

test("Phase 2B: Schemas enforce expected fields, unique keys, and safe partial TTL indexes", () => {
  assert.ok(User.schema.path("profileImagePublicId"));
  assert.ok(User.schema.path("profileImageAssetSource"));
  assert.ok(
    User.schema
      .indexes()
      .some(([fields, opts]) => fields.profileImagePublicId === 1 && opts.sparse === true)
  );

  // PendingUpload
  assert.ok(
    PendingUpload.schema
      .indexes()
      .some(([fields, opts]) => fields.publicId === 1 && opts.unique === true)
  );
  assert.ok(
    PendingUpload.schema
      .indexes()
      .some(
        ([fields, opts]) =>
          fields.tokenHash === 1 &&
          opts.unique === true &&
          opts.partialFilterExpression?.tokenHash?.$type === "string"
      )
  );
  assert.equal(hasPartialPurgeTtlIndex(PendingUpload.schema), true);
  assert.equal(hasUnconditionalTtlIndex(PendingUpload.schema), false);

  // AssetCleanupFence
  assert.deepEqual(AssetCleanupFence.ASSET_FENCE_STATES, [
    "uploading_intent",
    "referenced",
    "cleanup_pending",
    "fenced",
    "deleting",
    "deleting_retry_wait",
    "deleting_unverified",
    "deleted",
  ]);
  assert.ok(
    AssetCleanupFence.schema
      .indexes()
      .some(([fields, opts]) => fields.publicId === 1 && opts.unique === true)
  );
  assert.equal(hasPartialPurgeTtlIndex(AssetCleanupFence.schema), true);
  assert.equal(hasUnconditionalTtlIndex(AssetCleanupFence.schema), false);

  // AssetCleanupOutbox
  assert.ok(
    AssetCleanupOutbox.schema
      .indexes()
      .some(([fields, opts]) => fields.dedupeKey === 1 && opts.unique === true)
  );
  assert.equal(hasPartialPurgeTtlIndex(AssetCleanupOutbox.schema), true);
  assert.equal(hasUnconditionalTtlIndex(AssetCleanupOutbox.schema), false);

  // ReconciliationState has zero TTL indexes
  assert.equal(
    ReconciliationState.schema
      .indexes()
      .some(([, opts]) => typeof opts.expireAfterSeconds === "number"),
    false
  );
});

test("Phase 2B: imageStorageService generates deterministic IDs, validates buffers, and streams safely", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const signupId = imageStorageService.generateManagedPublicId({ purpose: "signup" });
  const profileId = imageStorageService.generateManagedPublicId({
    purpose: "profile_update",
    userId,
  });

  assert.match(
    signupId,
    /^expense-tracker\/profiles\/signup-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  );
  assert.match(
    profileId,
    new RegExp(
      `^expense-tracker/profiles/user-${userId}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`
    )
  );
  assert.throws(
    () => imageStorageService.generateManagedPublicId({ purpose: "profile_update" }),
    /userId/
  );

  // Mock Cloudinary uploader stream
  let capturedOptions = null;
  let streamedBytes = null;
  const mockClient = {
    uploader: {
      upload_stream(options, cb) {
        capturedOptions = options;
        const chunks = [];
        const stream = new EventEmitter();
        stream.end = (buf) => {
          chunks.push(buf);
          streamedBytes = Buffer.concat(chunks);
          cb(null, {
            public_id: options.public_id,
            secure_url: `https://res.cloudinary.com/demo/image/upload/v1/${options.public_id}.${options.format}`,
            bytes: streamedBytes.length,
            format: options.format,
          });
        };
        return stream;
      },
    },
  };

  const uploaded = await imageStorageService.uploadProfileImageBuffer({
    buffer: VALID_PNG,
    detectedType: "png",
    publicId: signupId,
    client: mockClient,
  });

  assert.equal(uploaded.storageDriver, "cloudinary");
  assert.equal(uploaded.publicId, signupId);
  assert.equal(
    uploaded.imageUrl,
    `https://res.cloudinary.com/demo/image/upload/v1/${signupId}.png`
  );
  assert.deepEqual(capturedOptions.tags, ["expense-tracker", "managed-profile"]);
  assert.equal(capturedOptions.overwrite, false);
  assert.equal(capturedOptions.unique_filename, false);
  assert.deepEqual(streamedBytes, VALID_PNG);

  // Rejects invalid buffer before touching Cloudinary client
  let calledOnBadBuffer = false;
  const failIfCalledClient = {
    uploader: {
      upload_stream() {
        calledOnBadBuffer = true;
        throw new Error("should not run");
      },
    },
  };
  await assert.rejects(
    () =>
      imageStorageService.uploadProfileImageBuffer({
        buffer: Buffer.from("not-an-image"),
        publicId: signupId,
        client: failIfCalledClient,
      }),
    /Invalid image file content/
  );
  assert.equal(calledOnBadBuffer, false);

  // Rejects mismatched detectedType
  await assert.rejects(
    () =>
      imageStorageService.uploadProfileImageBuffer({
        buffer: VALID_JPEG,
        detectedType: "png",
        publicId: signupId,
        client: failIfCalledClient,
      }),
    /format mismatch/
  );

  // Timeout enforcement
  const hangingClient = {
    uploader: {
      upload_stream() {
        const s = new EventEmitter();
        s.end = () => {};
        s.destroy = () => {};
        return s;
      },
    },
  };
  await assert.rejects(
    () =>
      imageStorageService.uploadProfileImageBuffer({
        buffer: VALID_PNG,
        publicId: signupId,
        client: hangingClient,
        timeoutMs: 25,
      }),
    /timed out/
  );

  // Local helper preserves canonical path behavior
  const localRes = imageStorageService.buildLocalUploadResult({
    filename: "1700000000000-123e4567-e89b-12d3-a456-426614174000.png",
  });
  assert.equal(
    localRes.imageUrl,
    "/uploads/1700000000000-123e4567-e89b-12d3-a456-426614174000.png"
  );
  assert.equal(localRes.publicId, null);
});

test("Phase 2B: uploadClaimService secures tokens, enforces expiry/ownership/fences, and releases safely", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const baseNow = new Date("2026-12-22T10:00:00.000Z");

  const pendingStore = [];
  const fenceStore = [];
  const outboxStore = [];

  const matches = (doc, filter) => {
    for (const [k, v] of Object.entries(filter || {})) {
      if (k === "$or") {
        if (!v.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof mongoose.Types.ObjectId)) {
        if ("$gt" in v) {
          if (!(doc[k] instanceof Date) || doc[k].getTime() <= v.$gt.getTime()) {
            return false;
          }
          continue;
        }
      }
      if (String(doc[k] ?? "") !== String(v ?? "")) {
        return false;
      }
    }
    return true;
  };

  const applyUpdate = (doc, update) => {
    if (update.$set) Object.assign(doc, update.$set);
    if (update.$inc) {
      for (const [k, delta] of Object.entries(update.$inc)) {
        doc[k] = (doc[k] || 0) + delta;
      }
    }
  };

  const PendingMock = {
    async create(docs) {
      const created = docs.map((d) => ({
        _id: new mongoose.Types.ObjectId(),
        ...d,
      }));
      pendingStore.push(...created);
      return created;
    },
    async findOne(filter) {
      return pendingStore.find((d) => matches(d, filter)) || null;
    },
    async findOneAndUpdate(filter, update) {
      const found = pendingStore.find((d) => matches(d, filter));
      if (!found) return null;
      applyUpdate(found, update);
      return found;
    },
    async deleteOne(filter) {
      const idx = pendingStore.findIndex((d) => matches(d, filter));
      if (idx >= 0) pendingStore.splice(idx, 1);
    },
  };

  const FenceMock = {
    async create(docs) {
      const created = docs.map((d) => ({
        _id: new mongoose.Types.ObjectId(),
        ...d,
      }));
      fenceStore.push(...created);
      return created;
    },
    async findOne(filter) {
      return fenceStore.find((d) => matches(d, filter)) || null;
    },
    async findOneAndUpdate(filter, update) {
      const found = fenceStore.find((d) => matches(d, filter));
      if (!found) return null;
      applyUpdate(found, update);
      return found;
    },
    async updateOne(filter, update) {
      const found = fenceStore.find((d) => matches(d, filter));
      if (!found) return { matchedCount: 0 };
      applyUpdate(found, update);
      return { matchedCount: 1 };
    },
  };

  const OutboxMock = {
    async create(docs) {
      const created = docs.map((d) => ({
        _id: new mongoose.Types.ObjectId(),
        ...d,
      }));
      outboxStore.push(...created);
      return created;
    },
  };

  const fakeSession = { inTransaction: () => true };

  // 1. Create intent -> finalize -> verify only hash persisted
  const p1 = "expense-tracker/profiles/user-a-1";
  const { pendingUpload } = await uploadClaimService.createUploadIntent({
    publicId: p1,
    purpose: "profile_update",
    ownerUserId: userA,
    now: baseNow,
    PendingUploadModel: PendingMock,
    AssetCleanupFenceModel: FenceMock,
  });

  const url1 = `https://res.cloudinary.com/demo/image/upload/v1/${p1}.png`;
  const { uploadClaimToken: token1 } = await uploadClaimService.finalizePendingUpload({
    pendingUploadId: pendingUpload._id,
    publicId: p1,
    imageUrl: url1,
    now: baseNow,
    PendingUploadModel: PendingMock,
  });

  assert.equal(pendingStore[0].tokenHash.length, 64);
  assert.notEqual(pendingStore[0].tokenHash, token1);
  assert.equal(pendingStore[0].tokenHash, uploadClaimService.hashClaimToken(token1));

  // Cross-user hijack rejected
  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token1,
        expectedPurpose: "profile_update",
        expectedUserId: userB,
        targetUserId: userB,
        submittedImageUrl: url1,
        session: fakeSession,
        now: baseNow,
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /does not belong/
  );

  // Purpose mismatch rejected
  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token1,
        expectedPurpose: "signup",
        targetUserId: userA,
        submittedImageUrl: url1,
        session: fakeSession,
        now: baseNow,
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /cannot be used for this operation/
  );

  // URL tampering rejected
  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token1,
        expectedPurpose: "profile_update",
        expectedUserId: userA,
        targetUserId: userA,
        submittedImageUrl: "https://evil.example.com/spoof.png",
        session: fakeSession,
        now: baseNow,
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /does not match verified upload/
  );

  // Expired token rejected
  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token1,
        expectedPurpose: "profile_update",
        expectedUserId: userA,
        targetUserId: userA,
        submittedImageUrl: url1,
        session: fakeSession,
        now: new Date(baseNow.getTime() + 31 * 60 * 1000),
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /expired/
  );

  // Valid consumption succeeds once, replay fails
  const consumed = await uploadClaimService.consumeUploadClaimInTransaction({
    rawToken: token1,
    expectedPurpose: "profile_update",
    expectedUserId: userA,
    targetUserId: userA,
    submittedImageUrl: url1,
    session: fakeSession,
    now: baseNow,
    PendingUploadModel: PendingMock,
    AssetCleanupFenceModel: FenceMock,
  });
  assert.equal(consumed.publicId, p1);
  assert.equal(fenceStore[0].state, "referenced");
  assert.equal(fenceStore[0].fenceEpoch, 2);

  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token1,
        expectedPurpose: "profile_update",
        expectedUserId: userA,
        targetUserId: userA,
        submittedImageUrl: url1,
        session: fakeSession,
        now: baseNow,
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /already been consumed/
  );

  // Fenced upload rejected even if PendingUpload were pending
  const p2 = "expense-tracker/profiles/signup-fenced";
  const { pendingUpload: pend2 } = await uploadClaimService.createUploadIntent({
    publicId: p2,
    purpose: "signup",
    now: baseNow,
    PendingUploadModel: PendingMock,
    AssetCleanupFenceModel: FenceMock,
  });
  const url2 = `https://res.cloudinary.com/demo/image/upload/v1/${p2}.png`;
  const { uploadClaimToken: token2 } = await uploadClaimService.finalizePendingUpload({
    pendingUploadId: pend2._id,
    publicId: p2,
    imageUrl: url2,
    now: baseNow,
    PendingUploadModel: PendingMock,
  });
  fenceStore[1].state = "fenced";
  await assert.rejects(
    () =>
      uploadClaimService.consumeUploadClaimInTransaction({
        rawToken: token2,
        expectedPurpose: "signup",
        targetUserId: userA,
        submittedImageUrl: url2,
        session: fakeSession,
        now: baseNow,
        PendingUploadModel: PendingMock,
        AssetCleanupFenceModel: FenceMock,
      }),
    /no longer available/
  );

  // releasePreviousAssetInTransaction preserves active fenced worker fields while incrementing releaseGeneration
  const workerLeaseExpiry = new Date("2026-12-22T11:00:00.000Z");
  fenceStore[1].workerId = "worker-99";
  fenceStore[1].leaseExpiresAt = workerLeaseExpiry;
  fenceStore[1].fenceEpoch = 7;

  await uploadClaimService.releasePreviousAssetInTransaction({
    oldPublicId: p2,
    oldImageUrl: url2,
    userId: userA,
    reason: "replaced_user_avatar",
    txNonce: "nonce-1",
    session: fakeSession,
    now: baseNow,
    AssetCleanupFenceModel: FenceMock,
    AssetCleanupOutboxModel: OutboxMock,
  });

  assert.equal(fenceStore[1].state, "fenced");
  assert.equal(fenceStore[1].workerId, "worker-99");
  assert.equal(fenceStore[1].leaseExpiresAt.getTime(), workerLeaseExpiry.getTime());
  assert.equal(fenceStore[1].fenceEpoch, 7);
  assert.equal(fenceStore[1].cleanupRequested, true);
  assert.equal(fenceStore[1].releaseGeneration, 1);
  assert.equal(outboxStore.length, 1);
  assert.equal(outboxStore[0].publicId, p2);
});

test("Phase 2B: parseLegacyCloudinaryProfileUrl & assertLegacyMigrationGateOpen fail closed", async () => {
  const cloud = "mycloud";
  const customHosts = ["cdn.example.org"];

  assert.deepEqual(
    uploadClaimService.parseLegacyCloudinaryProfileUrl(
      "https://res.cloudinary.com/mycloud/image/upload/c_fill,w_200,h_200/f_auto,q_auto/v1700000000/expense-tracker/profiles/user-1-abc.webp?v=2",
      cloud,
      customHosts
    ),
    {
      classification: "cloudinary_managed",
      publicId: "expense-tracker/profiles/user-1-abc",
    }
  );

  assert.deepEqual(
    uploadClaimService.parseLegacyCloudinaryProfileUrl(
      "https://res-2.cloudinary.com/mycloud/image/authenticated/s--AbCdEf12--/t_avatar/expense-tracker/profiles/signup-xyz",
      cloud,
      customHosts
    ),
    {
      classification: "cloudinary_managed",
      publicId: "expense-tracker/profiles/signup-xyz",
    }
  );

  assert.deepEqual(
    uploadClaimService.parseLegacyCloudinaryProfileUrl(
      "https://cdn.example.org/image/upload/v1/expense-tracker/profiles/my%20avatar.png",
      cloud,
      customHosts
    ),
    {
      classification: "cloudinary_managed",
      publicId: "expense-tracker/profiles/my avatar",
    }
  );

  assert.deepEqual(
    uploadClaimService.parseLegacyCloudinaryProfileUrl("/uploads/old-avatar.png", cloud),
    { classification: "legacy_local", publicId: null }
  );

  assert.deepEqual(
    uploadClaimService.parseLegacyCloudinaryProfileUrl(
      "https://example.com/static/avatar.png",
      cloud
    ),
    { classification: "legacy_external", publicId: null }
  );

  // Fail-closed cases -> legacy_unclassified
  const unsafeUrls = [
    "https://res.cloudinary.com/othercloud/image/upload/v1/expense-tracker/profiles/a.png",
    "https://res.cloudinary.com/mycloud/raw/upload/v1/file.png",
    "https://res.cloudinary.com/mycloud/image/fetch/https://evil.com/a.png",
    "https://res.cloudinary.com/mycloud/image/upload/expense-tracker%2Fprofiles/evil.png",
    "https://res.cloudinary.com/mycloud/image/upload/%ZZ/bad.png",
    "https://untrusted.example.com/expense-tracker/profiles/signup-1.png",
    "javascript:alert(1)",
  ];
  for (const bad of unsafeUrls) {
    assert.deepEqual(
      uploadClaimService.parseLegacyCloudinaryProfileUrl(bad, cloud, customHosts),
      { classification: "legacy_unclassified", publicId: null },
      `Expected legacy_unclassified for ${bad}`
    );
  }

  // Migration gate blocks when exists() returns truthy and opens when null
  await assert.doesNotReject(() =>
    uploadClaimService.assertLegacyMigrationGateOpen({
      UserModel: { exists: async () => null },
    })
  );
  await assert.rejects(
    () =>
      uploadClaimService.assertLegacyMigrationGateOpen({
        UserModel: { exists: async () => ({ _id: "u1" }) },
      }),
    /LEGACY_MIGRATION_BLOCKED|unmigrated/
  );
});
