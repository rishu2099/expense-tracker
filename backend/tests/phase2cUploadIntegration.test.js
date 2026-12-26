/**
 * Deployment Phase 2C — End-to-End Upload & Auth Claim Integration Tests
 * Uses Express HTTP server with mocked Mongoose session/models & imageStorageService
 * (zero live Cloudinary API or Atlas network writes).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

const { createApp } = require("../server");
const upload = require("../middleware/uploadMiddleware");
const authRoutes = require("../routes/authRoutes");
const User = require("../models/User");
const PendingUpload = require("../models/PendingUpload");
const AssetCleanupFence = require("../models/AssetCleanupFence");
const AssetCleanupOutbox = require("../models/AssetCleanupOutbox");
const imageStorageService = require("../services/imageStorageService");
const uploadClaimService = require("../services/uploadClaimService");

const TEST_SECRET =
  "phase2c-strong-test-jwt-secret-key-at-least-64-chars-long-value";
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

const resetAllLimiters = () => {
  for (const limiter of Object.values(authRoutes.limiters || {})) {
    limiter?._clearForTest?.();
  }
};

const buildMultipartPng = (filename = "avatar.png") => {
  const boundary = `----Phase2CBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
      `Content-Type: image/png\r\n\r\n`,
    "utf8"
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([header, VALID_PNG, footer]),
  };
};

const clone = (val) => {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return new Date(val.getTime());
  if (val instanceof mongoose.Types.ObjectId) {
    return new mongoose.Types.ObjectId(val.toString());
  }
  if (Array.isArray(val)) return val.map(clone);
  if (typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (typeof v !== "function") out[k] = clone(v);
    }
    return out;
  }
  return val;
};

const matches = (doc, filter = {}) => {
  for (const [k, v] of Object.entries(filter)) {
    if (k === "$or") {
      if (!v.some((sub) => matches(doc, sub))) return false;
      continue;
    }
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      !(v instanceof Date) &&
      !(v instanceof mongoose.Types.ObjectId)
    ) {
      if ("$regex" in v) {
        const rx = new RegExp(v.$regex, v.$options || "");
        if (!rx.test(String(doc[k] ?? ""))) return false;
        continue;
      }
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

const installTransactionalStores = (t) => {
  const db = {
    users: [],
    pending: [],
    fences: [],
    outbox: [],
    txOptionsSeen: [],
    simulateUserCasRace: false,
  };

  let activeSnapshot = null;

  const currentTable = (name) => (activeSnapshot ? activeSnapshot[name] : db[name]);

  const makeModelStub = (tableName, extras = {}) => ({
    async create(docsOrSingle, options) {
      const table = currentTable(tableName);
      const isArray = Array.isArray(docsOrSingle);
      const list = isArray ? docsOrSingle : [docsOrSingle];
      const created = [];
      for (const raw of list) {
        const copy = {
          _id: raw._id || new mongoose.Types.ObjectId(),
          tokenVersion: 0,
          ...raw,
        };
        if (tableName === "users") {
          if (table.some((u) => u.email === copy.email)) {
            const err = new Error("Duplicate email");
            err.code = 11000;
            throw err;
          }
          if (copy.password && !String(copy.password).startsWith("$2")) {
            copy.password = await bcrypt.hash(copy.password, 10);
          }
        }
        table.push(copy);
        created.push({
          ...copy,
          async save() {
            return this;
          },
          async comparePassword(pw) {
            return bcrypt.compare(pw, this.password);
          },
          toObject() {
            return { ...this };
          },
        });
      }
      return isArray ? created : created[0];
    },
    findOne(filter) {
      const exec = async () => {
        const found = currentTable(tableName).find((d) => matches(d, filter));
        if (!found) return null;
        return {
          ...found,
          async save() {
            Object.assign(found, this);
            return this;
          },
          toObject() {
            return { ...found };
          },
        };
      };
      const query = {
        select() {
          return query;
        },
        read() {
          return query;
        },
        readConcern() {
          return query;
        },
        session() {
          return query;
        },
        then(onFulfilled, onRejected) {
          return exec().then(onFulfilled, onRejected);
        },
      };
      return query;
    },
    findById(id) {
      const exec = async () => {
        const found = currentTable(tableName).find(
          (d) => String(d._id) === String(id)
        );
        if (!found) return null;
        return {
          ...found,
          async save() {
            Object.assign(found, this);
            return this;
          },
          toObject() {
            return { ...found };
          },
        };
      };
      const query = {
        select() {
          return query;
        },
        read() {
          return query;
        },
        readConcern() {
          return query;
        },
        session() {
          return query;
        },
        then(onFulfilled, onRejected) {
          return exec().then(onFulfilled, onRejected);
        },
      };
      return query;
    },
    async findOneAndUpdate(filter, update) {
      if (tableName === "users" && db.simulateUserCasRace) {
        db.simulateUserCasRace = false;
        return null;
      }
      const found = currentTable(tableName).find((d) => matches(d, filter));
      if (!found) return null;
      applyUpdate(found, update);
      return { ...found };
    },
    async updateOne(filter, update) {
      const found = currentTable(tableName).find((d) => matches(d, filter));
      if (!found) return { matchedCount: 0 };
      applyUpdate(found, update);
      return { matchedCount: 1 };
    },
    async deleteOne(filter) {
      const table = currentTable(tableName);
      const idx = table.findIndex((d) => matches(d, filter));
      if (idx >= 0) table.splice(idx, 1);
    },
    ...extras,
  });

  const userStub = makeModelStub("users");
  const pendingStub = makeModelStub("pending");
  const fenceStub = makeModelStub("fences");
  const outboxStub = makeModelStub("outbox");

  const originals = {
    startSession: mongoose.startSession,
    User: {
      create: User.create,
      findOne: User.findOne,
      findById: User.findById,
      findOneAndUpdate: User.findOneAndUpdate,
    },
    PendingUpload: {
      create: PendingUpload.create,
      findOne: PendingUpload.findOne,
      findOneAndUpdate: PendingUpload.findOneAndUpdate,
      deleteOne: PendingUpload.deleteOne,
    },
    AssetCleanupFence: {
      create: AssetCleanupFence.create,
      findOne: AssetCleanupFence.findOne,
      findOneAndUpdate: AssetCleanupFence.findOneAndUpdate,
      updateOne: AssetCleanupFence.updateOne,
    },
    AssetCleanupOutbox: {
      create: AssetCleanupOutbox.create,
    },
  };

  Object.assign(User, userStub);
  Object.assign(PendingUpload, pendingStub);
  Object.assign(AssetCleanupFence, fenceStub);
  Object.assign(AssetCleanupOutbox, outboxStub);

  mongoose.startSession = async () => ({
    async withTransaction(fn, txOptions) {
      db.txOptionsSeen.push(txOptions);
      activeSnapshot = {
        users: clone(db.users),
        pending: clone(db.pending),
        fences: clone(db.fences),
        outbox: clone(db.outbox),
      };
      try {
        await fn();
        db.users = activeSnapshot.users;
        db.pending = activeSnapshot.pending;
        db.fences = activeSnapshot.fences;
        db.outbox = activeSnapshot.outbox;
      } finally {
        activeSnapshot = null;
      }
    },
    async endSession() {},
  });

  t.after(() => {
    mongoose.startSession = originals.startSession;
    Object.assign(User, originals.User);
    Object.assign(PendingUpload, originals.PendingUpload);
    Object.assign(AssetCleanupFence, originals.AssetCleanupFence);
    Object.assign(AssetCleanupOutbox, originals.AssetCleanupOutbox);
  });

  return db;
};

const withAppServer = async (envOverrides, fn) => {
  const prevEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME,
    CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY,
    CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET,
  };
  process.env.JWT_SECRET = TEST_SECRET;
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";
  process.env.CLOUDINARY_API_KEY = "dummy-api-key";
  process.env.CLOUDINARY_API_SECRET = "dummy-api-secret";

  const app = createApp({
    nodeEnv: "development",
    isProduction: false,
    port: 0,
    trustProxyHops: 0,
    allowedOrigins: ["http://localhost:5173"],
    hasGeminiKey: false,
    imageStorageDriver: "cloudinary",
    cloudinaryConfigured: true,
    cloudinaryCloudName: "demo-cloud",
    cloudinaryCustomHosts: [],
    hasCleanupAlertWebhook: false,
    ...envOverrides,
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

test("Phase 2C: Cloudinary signup, profile update/clear, claim security, CAS races, and failed uploads", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const db = installTransactionalStores(t);
  upload.setImageStorageDriverForTest("cloudinary");
  t.after(() => upload.setImageStorageDriverForTest(null));

  let uploadShouldFail = false;
  const origUploadFn = imageStorageService.uploadProfileImageBuffer;
  imageStorageService.uploadProfileImageBuffer = async ({ publicId }) => {
    if (uploadShouldFail) {
      const err = new Error("Simulated upload timeout");
      err.status = 504;
      throw err;
    }
    return {
      storageDriver: "cloudinary",
      publicId,
      imageUrl: `https://res.cloudinary.com/demo-cloud/image/upload/v1/${publicId}.png`,
      bytes: VALID_PNG.length,
      format: "png",
    };
  };
  t.after(() => {
    imageStorageService.uploadProfileImageBuffer = origUploadFn;
  });

  await withAppServer({}, async (baseUrl) => {
    // 1. Failed upload marks intent aborted cleanly without issuing claim token
    uploadShouldFail = true;
    const failMp = buildMultipartPng();
    const failUpRes = await fetch(`${baseUrl}/api/v1/auth/upload-image`, {
      method: "POST",
      headers: { "Content-Type": failMp.contentType },
      body: failMp.body,
    });
    assert.equal(failUpRes.status, 504);
    const failJson = await failUpRes.json();
    assert.equal(failJson.uploadClaimToken, undefined);
    assert.equal(db.pending.length, 1);
    assert.equal(db.pending[0].status, "uploading");
    assert.ok(db.pending[0].abortedAt instanceof Date);
    uploadShouldFail = false;

    // 2. Signup WITH Cloudinary image upload + claim token
    const mp1 = buildMultipartPng();
    const upRes1 = await fetch(`${baseUrl}/api/v1/auth/upload-image`, {
      method: "POST",
      headers: { "Content-Type": mp1.contentType },
      body: mp1.body,
    });
    assert.equal(upRes1.status, 200);
    const upJson1 = await upRes1.json();
    assert.match(
      upJson1.imageUrl,
      /^https:\/\/res\.cloudinary\.com\/demo-cloud\/image\/upload\/v1\/expense-tracker\/profiles\/signup-/
    );
    assert.ok(upJson1.uploadClaimToken);
    assert.equal("publicId" in upJson1, false);

    // Reject spoofed Cloudinary URL without claim token
    const spoofReg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Attacker",
        email: "attacker@example.com",
        password: "Password!1",
        profileImageUrl: upJson1.imageUrl,
      }),
    });
    assert.equal(spoofReg.status, 403);

    // Complete legitimate signup with claim token
    const regResA = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Alice Cloud",
        email: "alice.cloud@example.com",
        password: "Password!1",
        profileImageUrl: upJson1.imageUrl,
        uploadClaimToken: upJson1.uploadClaimToken,
        currency: "INR",
      }),
    });
    assert.equal(regResA.status, 201);
    const regDataA = await regResA.json();
    assert.equal(regDataA.user.profileImageUrl, upJson1.imageUrl);
    assert.equal(db.txOptionsSeen.length, 1);
    assert.deepEqual(db.txOptionsSeen[0], uploadClaimService.DURABLE_TX_OPTIONS);

    const userAInDb = db.users.find((u) => u.email === "alice.cloud@example.com");
    assert.ok(userAInDb.profileImagePublicId.includes("signup-"));
    assert.equal(userAInDb.profileImageAssetSource, "cloudinary_managed");
    const firstPublicId = userAInDb.profileImagePublicId;

    // Replay same signup claim token -> rejected 409
    const replayReg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Replay User",
        email: "replay@example.com",
        password: "Password!1",
        profileImageUrl: upJson1.imageUrl,
        uploadClaimToken: upJson1.uploadClaimToken,
      }),
    });
    assert.equal(replayReg.status, 409);

    // 3. Signup WITHOUT profile image
    const regResB = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "Bob NoPic",
        email: "bob.nopic@example.com",
        password: "Password!1",
      }),
    });
    assert.equal(regResB.status, 201);
    const regDataB = await regResB.json();
    assert.equal(regDataB.user.profileImageUrl, null);

    // 4. User A uploads replacement profile image -> User B cross-user hijack rejected 403
    const mp2 = buildMultipartPng();
    const upProfA = await fetch(`${baseUrl}/api/v1/auth/upload-profile-image`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${regDataA.token}`,
        "Content-Type": mp2.contentType,
      },
      body: mp2.body,
    });
    assert.equal(upProfA.status, 200);
    const upProfAJson = await upProfA.json();

    const hijackRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${regDataB.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        profileImageUrl: upProfAJson.imageUrl,
        uploadClaimToken: upProfAJson.uploadClaimToken,
      }),
    });
    assert.equal(hijackRes.status, 403);

    // 5. Concurrent profile update CAS conflict rolls back without consuming claim
    db.simulateUserCasRace = true;
    const raceRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${regDataA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fullName: "Alice Renamed",
        profileImageUrl: upProfAJson.imageUrl,
        uploadClaimToken: upProfAJson.uploadClaimToken,
      }),
    });
    assert.equal(raceRes.status, 409);

    // Retry cleanly after conflict -> replaces avatar & transactionally enqueues previous asset
    const updResA = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${regDataA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fullName: "Alice Replaced",
        profileImageUrl: upProfAJson.imageUrl,
        uploadClaimToken: upProfAJson.uploadClaimToken,
      }),
    });
    assert.equal(updResA.status, 200);
    const updDataA = await updResA.json();
    assert.equal(updDataA.user.profileImageUrl, upProfAJson.imageUrl);
    let latestUserA = db.users.find((u) => u.email === "alice.cloud@example.com");
    assert.equal(latestUserA.fullName, "Alice Replaced");
    assert.notEqual(latestUserA.profileImagePublicId, firstPublicId);
    const secondPublicId = latestUserA.profileImagePublicId;

    assert.equal(db.outbox.length, 1);
    assert.equal(db.outbox[0].publicId, firstPublicId);
    assert.equal(db.outbox[0].reason, "replaced_user_avatar");
    assert.equal(db.outbox[0].status, "pending");

    const oldFence = db.fences.find((f) => f.publicId === firstPublicId);
    assert.equal(oldFence.state, "cleanup_pending");
    assert.equal(oldFence.cleanupRequested, true);
    assert.equal(oldFence.releaseGeneration, 1);

    // 6. Partial update without touching image preserves secondPublicId
    const partialRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${regDataA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ currency: "USD" }),
    });
    assert.equal(partialRes.status, 200);
    latestUserA = db.users.find((u) => u.email === "alice.cloud@example.com");
    assert.equal(latestUserA.profileImagePublicId, secondPublicId);

    // 7. Clear avatar -> sets null & enqueues cleared_user_avatar in outbox
    const clearRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${regDataA.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ profileImageUrl: null }),
    });
    assert.equal(clearRes.status, 200);
    latestUserA = db.users.find((u) => u.email === "alice.cloud@example.com");
    assert.equal(latestUserA.profileImageUrl, null);
    assert.equal(latestUserA.profileImagePublicId, null);
    assert.equal(db.outbox.length, 2);
    assert.equal(db.outbox[1].publicId, secondPublicId);
    assert.equal(db.outbox[1].reason, "cleared_user_avatar");

    // 8. Non-existent /uploads directory in Cloudinary mode returns clean 404 JSON
    const missingDir = path.join(os.tmpdir(), `missing-uploads-${Date.now()}`);
    assert.equal(fs.existsSync(missingDir), false);
  });
});

test("Phase 2C: Server /uploads serving does not assume disk dir in cloudinary mode and works in local mode", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const missingUploadsDir = path.join(
    os.tmpdir(),
    `nonexistent-uploads-dir-${Date.now()}`
  );

  await withAppServer(
    { imageStorageDriver: "cloudinary", uploadsDir: missingUploadsDir },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/uploads/legacy.png`);
      assert.equal(res.status, 404);
      const body = await res.json();
      assert.equal(body.message, "Not found");
    }
  );
});
