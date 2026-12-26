/**
 * Phase 2G Stage 4 — Legacy Classification Dry-Run & CLI Sandbox Isolation Tests
 * Purely offline mock tests (zero live MongoDB or Cloudinary calls).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const mongoose = require("mongoose");
const cloudinary = require("cloudinary").v2;
const dotenv = require("dotenv");

const assetCleanupService = require("../services/assetCleanupService");
const assetCleanupOps = require("../scripts/assetCleanupOps");

const createKeysetUserModelMock = (records, { onUpdate = null } = {}) => {
  const findCalls = [];

  return {
    findCalls,
    find(filter = {}) {
      findCalls.push(filter);
      let sortSpec = null;
      let limitVal = null;

      const query = {
        sort(spec) {
          sortSpec = spec;
          return query;
        },
        limit(n) {
          limitVal = n;
          return query;
        },
        read() {
          return query;
        },
        readConcern() {
          return query;
        },
        then(resolve, reject) {
          try {
            let matched = records.filter((doc) => {
              if (filter.profileImageUrl?.$ne === null && doc.profileImageUrl == null) {
                return false;
              }
              if ("profileImagePublicId" in filter && doc.profileImagePublicId !== filter.profileImagePublicId) {
                return false;
              }
              if (filter._id?.$gt !== undefined) {
                return String(doc._id) > String(filter._id.$gt);
              }
              return true;
            });

            if (sortSpec && sortSpec._id === 1) {
              matched = [...matched].sort((a, b) =>
                String(a._id).localeCompare(String(b._id))
              );
            }
            if (typeof limitVal === "number") {
              matched = matched.slice(0, limitVal);
            }
            resolve(matched);
          } catch (err) {
            reject(err);
          }
        },
      };

      return query;
    },
    async updateOne(filter, update) {
      if (onUpdate) {
        return await onUpdate(filter, update);
      }
      throw new Error("UserModel.updateOne should not be called in dry-run");
    },
  };
};

test("Phase 2G Stage 4: migrateLegacyProfilePublicIds defaults to dryRun with zero DB writes, zero Cloudinary calls, and exact categories", async (t) => {
  const origCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";

  const origUploadStream = cloudinary.uploader.upload_stream;
  const origDestroy = cloudinary.uploader.destroy;
  const origSearchExpr = cloudinary.search.expression;
  const origResource = cloudinary.api.resource;

  let cloudinaryCalls = 0;
  cloudinary.uploader.upload_stream = () => {
    cloudinaryCalls += 1;
    throw new Error("Cloudinary upload_stream must not run");
  };
  cloudinary.uploader.destroy = async () => {
    cloudinaryCalls += 1;
    throw new Error("Cloudinary destroy must not run");
  };
  cloudinary.search.expression = () => {
    cloudinaryCalls += 1;
    throw new Error("Cloudinary search must not run");
  };
  cloudinary.api.resource = async () => {
    cloudinaryCalls += 1;
    throw new Error("Cloudinary api.resource must not run");
  };

  t.after(() => {
    cloudinary.uploader.upload_stream = origUploadStream;
    cloudinary.uploader.destroy = origDestroy;
    cloudinary.search.expression = origSearchExpr;
    cloudinary.api.resource = origResource;
    if (origCloudName === undefined) {
      delete process.env.CLOUDINARY_CLOUD_NAME;
    } else {
      process.env.CLOUDINARY_CLOUD_NAME = origCloudName;
    }
  });

  const docs = [
    {
      _id: new mongoose.Types.ObjectId("650000000000000000000001"),
      profileImageUrl:
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/expense-tracker/profiles/signup-legacy-1.png",
      profileImagePublicId: null,
      profileImageAssetSource: null,
    },
    {
      _id: new mongoose.Types.ObjectId("650000000000000000000002"),
      profileImageUrl: "/uploads/1700000000000-avatar.png",
      profileImagePublicId: null,
      profileImageAssetSource: null,
    },
    {
      _id: new mongoose.Types.ObjectId("650000000000000000000003"),
      profileImageUrl: "https://cdn.example.org/static/pic.png",
      profileImagePublicId: null,
      profileImageAssetSource: null,
    },
    {
      _id: new mongoose.Types.ObjectId("650000000000000000000004"),
      profileImageUrl: "data:image/png;base64,iVBORw0KGgo=",
      profileImagePublicId: null,
      profileImageAssetSource: null,
    },
    {
      _id: new mongoose.Types.ObjectId("650000000000000000000005"),
      profileImageUrl:
        "https://res.cloudinary.com/othercloud/image/upload/v1/expense-tracker/profiles/bad.png",
      profileImagePublicId: null,
      profileImageAssetSource: null,
    },
  ];

  let dbWriteCalls = 0;
  const UserMock = createKeysetUserModelMock(docs, {
    onUpdate: async () => {
      dbWriteCalls += 1;
      throw new Error("DB write not allowed during dry-run");
    },
  });
  const FenceMock = {
    async findOneAndUpdate() {
      dbWriteCalls += 1;
      throw new Error("Fence write not allowed during dry-run");
    },
  };

  // Default dryRun (and even non-boolean truthy value must fail safe to dryRun)
  const res = await assetCleanupService.migrateLegacyProfilePublicIds({
    UserModel: UserMock,
    AssetCleanupFenceModel: FenceMock,
  });
  const nonBooleanGuard = await assetCleanupService.migrateLegacyProfilePublicIds({
    dryRun: "false",
    UserModel: UserMock,
    AssetCleanupFenceModel: FenceMock,
  });

  for (const summary of [res, nonBooleanGuard]) {
    assert.equal(summary.dryRun, true);
    assert.equal(summary.totalScanned, 5);
    assert.equal(summary.cloudinaryManaged, 1);
    assert.equal(summary.legacyLocal, 1);
    assert.equal(summary.legacyExternal, 1);
    assert.equal(summary.inlineData, 1);
    assert.equal(summary.unclassified, 1);
    assert.equal(summary.updated, 0);
    assert.equal(summary.completed, true);
    assert.equal(summary.incomplete, false);
    assert.equal(summary.hasMore, false);
    assert.equal(summary.status, "completed");
    assert.equal(summary.nextCursorId, null);
    assert.equal(
      summary.configuredLimit,
      assetCleanupService.DEFAULT_LEGACY_MIGRATION_LIMIT
    );
  }
  assert.equal(dbWriteCalls, 0);
  assert.equal(cloudinaryCalls, 0);
});

test("Phase 2G Stage 4: keyset pagination enforces maxRecords, reports incomplete status, and does not skip under --apply mutations", async (t) => {
  const origCloudName = process.env.CLOUDINARY_CLOUD_NAME;
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";
  t.after(() => {
    if (origCloudName === undefined) {
      delete process.env.CLOUDINARY_CLOUD_NAME;
    } else {
      process.env.CLOUDINARY_CLOUD_NAME = origCloudName;
    }
  });

  const docs = Array.from({ length: 7 }, (_, idx) => {
    const hex = String(idx + 1).padStart(24, "0");
    return {
      _id: new mongoose.Types.ObjectId(hex),
      profileImageUrl:
        idx % 2 === 0
          ? `https://res.cloudinary.com/demo-cloud/image/upload/v1/expense-tracker/profiles/signup-${idx + 1}.png`
          : `/uploads/legacy-${idx + 1}.png`,
      profileImagePublicId: null,
      profileImageAssetSource: null,
    };
  });

  const fenceOps = [];
  const UserMock = createKeysetUserModelMock(docs, {
    onUpdate: async (filter, update) => {
      const target = docs.find((d) => String(d._id) === String(filter._id));
      if (target) {
        Object.assign(target, update.$set);
      }
      return { matchedCount: target ? 1 : 0 };
    },
  });
  const FenceMock = {
    async findOneAndUpdate(filter, update) {
      fenceOps.push({ publicId: filter.publicId, setOnInsert: update.$setOnInsert });
      return update.$setOnInsert;
    },
  };

  // Dry-run bounded to maxRecords=5, batchSize=2 -> stops cleanly at 5 and marks incomplete
  const pageRun1 = await assetCleanupService.migrateLegacyProfilePublicIds({
    dryRun: true,
    maxRecords: 5,
    batchSize: 2,
    UserModel: UserMock,
    AssetCleanupFenceModel: FenceMock,
  });

  assert.equal(pageRun1.totalScanned, 5);
  assert.equal(pageRun1.configuredLimit, 5);
  assert.equal(pageRun1.batchSize, 2);
  assert.equal(pageRun1.batchesProcessed, 3);
  assert.equal(pageRun1.limitReached, true);
  assert.equal(pageRun1.hasMore, true);
  assert.equal(pageRun1.incomplete, true);
  assert.equal(pageRun1.completed, false);
  assert.equal(pageRun1.status, "incomplete_limit_reached");
  assert.equal(pageRun1.nextCursorId, "000000000000000000000005");
  assert.equal(pageRun1.updated, 0);
  assert.equal(fenceOps.length, 0);

  // Resume from cursor after 5 -> completes remaining 2 without skipping or double-counting
  const pageRun2 = await assetCleanupService.migrateLegacyProfilePublicIds({
    dryRun: true,
    maxRecords: 5,
    batchSize: 2,
    startAfterId: pageRun1.nextCursorId,
    UserModel: UserMock,
    AssetCleanupFenceModel: FenceMock,
  });
  assert.equal(pageRun2.totalScanned, 2);
  assert.equal(pageRun2.completed, true);
  assert.equal(pageRun2.incomplete, false);
  assert.equal(pageRun2.hasMore, false);
  assert.equal(pageRun2.status, "completed");
  assert.equal(pageRun2.nextCursorId, null);

  // Explicit --apply equivalent (dryRun: false) across batchSize=2: records mutate out of filter mid-scan without skipping
  const applyRes = await assetCleanupService.migrateLegacyProfilePublicIds({
    dryRun: false,
    maxRecords: 10,
    batchSize: 2,
    UserModel: UserMock,
    AssetCleanupFenceModel: FenceMock,
  });
  assert.equal(applyRes.dryRun, false);
  assert.equal(applyRes.totalScanned, 7);
  assert.equal(applyRes.cloudinaryManaged, 4);
  assert.equal(applyRes.legacyLocal, 3);
  assert.equal(applyRes.updated, 7);
  assert.equal(applyRes.completed, true);
  assert.equal(applyRes.incomplete, false);
  assert.equal(fenceOps.length, 4);
  // Every managed record now has profileImagePublicId populated; every local record has asset source set
  assert.equal(docs[0].profileImageAssetSource, "cloudinary_managed");
  assert.equal(docs[1].profileImageAssetSource, "legacy_local");
  assert.equal(docs[6].profileImageAssetSource, "cloudinary_managed");

  await assert.rejects(
    () =>
      assetCleanupService.migrateLegacyProfilePublicIds({
        maxRecords: 0,
        UserModel: UserMock,
      }),
    /INVALID_MIGRATION_LIMIT|between 1 and/
  );
  await assert.rejects(
    () =>
      assetCleanupService.migrateLegacyProfilePublicIds({
        maxRecords: assetCleanupService.MAX_LEGACY_MIGRATION_LIMIT + 1,
        UserModel: UserMock,
      }),
    /between 1 and/
  );
});

test("Phase 2G Stage 4: CLI defaults migrate-legacy to .env.sandbox, prevents .env fallback, requires explicit --apply target, and preserves unrelated commands", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "phase2g-ops-env-"));
  const prodEnvPath = path.join(tmpDir, ".env");
  const sandboxEnvPath = path.join(tmpDir, ".env.sandbox");

  fs.writeFileSync(
    prodEnvPath,
    "MONGO_URI=mongodb://prod.invalid/prod_db\nPROD_ONLY_KEY=should_never_load_in_sandbox\n",
    "utf8"
  );
  fs.writeFileSync(
    sandboxEnvPath,
    "MONGO_URI=mongodb://sandbox.invalid/expense_tracker_sandbox_test\nCLOUDINARY_CLOUD_NAME=sandbox-cloud\n",
    "utf8"
  );

  const trackedKeys = ["MONGO_URI", "PROD_ONLY_KEY", "CLOUDINARY_CLOUD_NAME"];
  const savedEnv = {};
  for (const k of trackedKeys) savedEnv[k] = process.env[k];
  const origDotenvConfig = dotenv.config;

  t.after(() => {
    dotenv.config = origDotenvConfig;
    for (const k of trackedKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Default migrate-legacy selects .env.sandbox and isolates dotenv from reading .env
  delete process.env.PROD_ONLY_KEY;
  process.env.MONGO_URI = "mongodb://preexisting.invalid/old";

  const loadedState = assetCleanupOps.loadCliEnv(["migrate-legacy"], {
    baseDir: tmpDir,
  });
  assert.equal(loadedState.mode, "sandbox_default");
  assert.equal(loadedState.envPath, sandboxEnvPath);
  assert.equal(loadedState.isolated, true);
  assert.equal(
    process.env.MONGO_URI,
    "mongodb://sandbox.invalid/expense_tracker_sandbox_test"
  );

  // Subsequent require("dotenv").config() simulating transitive import cannot inject .env
  dotenv.config({ path: prodEnvPath });
  assert.equal(process.env.PROD_ONLY_KEY, undefined);
  assert.equal(
    process.env.MONGO_URI,
    "mongodb://sandbox.invalid/expense_tracker_sandbox_test"
  );
  loadedState.restoreDotenv();

  // 2. Unrelated production commands preserve default .env behavior
  const prodSel = assetCleanupOps.resolveEnvSelection(["status"], {
    baseDir: tmpDir,
  });
  assert.equal(prodSel.mode, "default");
  assert.equal(prodSel.envPath, prodEnvPath);
  assert.equal(prodSel.isolateDotenv, false);

  const outboxSel = assetCleanupOps.resolveEnvSelection(["run-outbox"], {
    baseDir: tmpDir,
  });
  assert.equal(outboxSel.mode, "default");
  assert.equal(outboxSel.envPath, prodEnvPath);

  // 3. Explicit --apply without --sandbox or --env is rejected
  assert.throws(
    () => assetCleanupOps.resolveEnvSelection(["migrate-legacy", "--apply"], { baseDir: tmpDir }),
    /requires explicit --sandbox or --env/
  );

  // 4. Missing selected env file fails before loading
  assert.throws(
    () =>
      assetCleanupOps.loadCliEnv(["migrate-legacy", "--env", "missing.env"], {
        baseDir: tmpDir,
      }),
    /does not exist: missing\.env/
  );

  // 5. CLI migrate-legacy dry-run vs explicit --apply --sandbox wiring via mocked dependencies
  const serviceCalls = [];
  const dbCalls = [];
  const mockConnectDB = Object.assign(
    async (uri) => {
      dbCalls.push({ action: "connect", uri });
    },
    {
      closeDB: async () => {
        dbCalls.push({ action: "close" });
      },
    }
  );
  const mockService = {
    async migrateLegacyProfilePublicIds(opts) {
      serviceCalls.push(opts);
      return {
        dryRun: opts.dryRun,
        totalScanned: 0,
        cloudinaryManaged: 0,
        legacyLocal: 0,
        legacyExternal: 0,
        inlineData: 0,
        unclassified: 0,
        updated: 0,
        configuredLimit: opts.maxRecords || 500,
        batchSize: opts.batchSize || 100,
        batchesProcessed: 0,
        limitReached: false,
        hasMore: false,
        completed: true,
        incomplete: false,
        status: "completed",
        nextCursorId: null,
      };
    },
  };

  await assetCleanupOps.runCli(
    ["migrate-legacy", "--limit", "25", "--batch-size", "10"],
    {
      baseDir: tmpDir,
      connectDB: mockConnectDB,
      assetCleanupService: mockService,
      imageStorageService: {},
    }
  );
  assert.deepEqual(serviceCalls[0], {
    dryRun: true,
    maxRecords: 25,
    batchSize: 10,
  });

  await assetCleanupOps.runCli(["migrate-legacy", "--apply", "--sandbox"], {
    baseDir: tmpDir,
    connectDB: mockConnectDB,
    assetCleanupService: mockService,
    imageStorageService: {},
  });
  assert.deepEqual(serviceCalls[1], { dryRun: false });
  assert.equal(dbCalls[0].uri, "mongodb://sandbox.invalid/expense_tracker_sandbox_test");
  assert.equal(dbCalls[1].action, "close");
});
