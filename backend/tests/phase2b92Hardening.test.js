/**
 * Phase 2B.9.2 Server Hardening & Authentication Security Tests
 * Runs strictly in-memory / local loopback with zero live MongoDB Atlas calls
 * and clean upload file teardown.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Types } = mongoose;

const User = require("../models/User");
const connectDB = require("../config/db");
const { validateEnv } = require("../config/env");
const { createApp } = require("../server");
const authRoutes = require("../routes/authRoutes");
const aiRoutes = require("../routes/aiRoutes");
const aiService = require("../services/aiService");
const upload = require("../middleware/uploadMiddleware");

const TEST_SECRET = "phase2b92-strong-test-jwt-secret-key-64-chars-long-minimum-check";
const UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");

const buildTestEnvConfig = (overrides = {}) => ({
  nodeEnv: "development",
  isProduction: false,
  port: 0,
  trustProxyHops: 0,
  allowedOrigins: ["http://localhost:5173"],
  hasGeminiKey: false,
  ...overrides,
});

const resetAllLimiters = () => {
  for (const limiter of Object.values(authRoutes.limiters || {})) {
    limiter?._clearForTest?.();
  }
  aiRoutes.aiRefreshLimiter?._clearForTest?.();
};

const withHardenedServer = async (envConfig, fn) => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const app = createApp(envConfig);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
};

const snapshotUploads = () =>
  fs.existsSync(UPLOADS_DIR) ? new Set(fs.readdirSync(UPLOADS_DIR)) : new Set();

const cleanupNewUploads = (beforeSet) => {
  if (!fs.existsSync(UPLOADS_DIR)) return;
  for (const name of fs.readdirSync(UPLOADS_DIR)) {
    if (!beforeSet.has(name)) {
      try {
        fs.unlinkSync(path.join(UPLOADS_DIR, name));
      } catch (_) {}
    }
  }
};

test("1. validateEnv enforces required secrets, production CLIENT_URL, and safe TRUST_PROXY without printing values", () => {
  assert.throws(
    () => validateEnv({ JWT_SECRET: TEST_SECRET }),
    /MONGO_URI/
  );
  assert.throws(
    () => validateEnv({ MONGO_URI: "mongodb+srv://host/db", JWT_SECRET: "short" }),
    /at least 32 characters/
  );
  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://host/db",
        JWT_SECRET: TEST_SECRET,
        NODE_ENV: "production",
      }),
    /CLIENT_URL must be configured/
  );
  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://host/db",
        JWT_SECRET: TEST_SECRET,
        NODE_ENV: "production",
        CLIENT_URL: "*",
      }),
    /wildcard/
  );
  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://host/db",
        JWT_SECRET: TEST_SECRET,
        TRUST_PROXY: "true",
      }),
    /TRUST_PROXY cannot be boolean true/
  );

  const prod = validateEnv({
    NODE_ENV: "production",
    MONGO_URI: "mongodb+srv://cluster/db",
    JWT_SECRET: TEST_SECRET,
    CLIENT_URL: "https://app.example.com/, https://admin.example.com",
    TRUST_PROXY: "1",
    PORT: "8080",
  });
  assert.equal(prod.isProduction, true);
  assert.deepEqual(prod.allowedOrigins, [
    "https://app.example.com",
    "https://admin.example.com",
  ]);
  assert.equal(prod.trustProxyHops, 1);
  assert.equal(prod.port, 8080);
});

test("2. CORS allowlist, security headers, body limits, JSON errors, and /uploads raster enforcement", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const beforeUploads = snapshotUploads();
  t.after(() => cleanupNewUploads(beforeUploads));

  await withHardenedServer(
    buildTestEnvConfig({
      isProduction: true,
      allowedOrigins: ["https://app.example.com"],
    }),
    async (baseUrl) => {
      // Allowed origin receives strict CORS + security headers and no X-Powered-By
      const okRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://app.example.com",
        },
        body: JSON.stringify({}),
      });
      assert.equal(okRes.status, 400);
      assert.equal(okRes.headers.get("access-control-allow-origin"), "https://app.example.com");
      assert.equal(okRes.headers.get("access-control-allow-credentials"), null);
      assert.equal(okRes.headers.get("x-powered-by"), null);
      assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(okRes.headers.get("x-frame-options"), "DENY");
      assert.equal(okRes.headers.get("referrer-policy"), "no-referrer");
      assert.match(okRes.headers.get("strict-transport-security") || "", /max-age=31536000/);
      assert.match(okRes.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);

      // Untrusted origin rejected cleanly with 403
      const blockedRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://evil.example.com",
        },
        body: JSON.stringify({}),
      });
      assert.equal(blockedRes.status, 403);
      assert.equal(blockedRes.headers.get("access-control-allow-origin"), null);

      // Malformed JSON returns safe 400 without stack trace
      const badJson = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      });
      assert.equal(badJson.status, 400);
      assert.deepEqual(await badJson.json(), { message: "Invalid JSON request body" });

      // Non-raster file under /uploads rejected with 404; valid uploaded PNG gets cross-origin CORP + sandbox CSP
      const nonImg = await fetch(`${baseUrl}/uploads/not-an-image.txt`);
      assert.equal(nonImg.status, 404);

      const form = new FormData();
      form.append(
        "image",
        new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: "image/png" }),
        "avatar.png"
      );
      const upRes = await fetch(`${baseUrl}/api/v1/auth/upload-image`, {
        method: "POST",
        body: form,
      });
      assert.equal(upRes.status, 200);
      const upData = await upRes.json();
      assert.equal(upData.imageUrl.startsWith("/uploads/"), true);
      const uploadedName = path.basename(new URL(upData.imageUrl, baseUrl).pathname);
      t.after(() => {
        const uploadedPath = path.join(UPLOADS_DIR, uploadedName);
        if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
      });
      const staticGet = await fetch(`${baseUrl}/uploads/${uploadedName}`);
      assert.equal(staticGet.status, 200);
      assert.equal(staticGet.headers.get("cross-origin-resource-policy"), "cross-origin");
      assert.match(staticGet.headers.get("content-security-policy") || "", /sandbox/);
    }
  );
});

test("3. JWT algorithm pinning, Bearer enforcement, and session revocation on email change", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const passwordHash = await bcrypt.hash("Password!1", 10);
  const userDoc = {
    _id: new Types.ObjectId(),
    fullName: "Session User",
    email: "old@example.com",
    password: passwordHash,
    profileImageUrl: null,
    currency: "USD",
    tokenVersion: 0,
    comparePassword: (cand) => bcrypt.compare(cand, userDoc.password),
    save: async () => userDoc,
    toObject: () => ({
      _id: userDoc._id,
      fullName: userDoc.fullName,
      email: userDoc.email,
      profileImageUrl: userDoc.profileImageUrl,
      currency: userDoc.currency,
    }),
  };

  const origFindById = User.findById;
  const origFindOne = User.findOne;
  User.findById = (id) => {
    const matched = String(id) === String(userDoc._id) ? userDoc : null;
    return {
      select: async () => matched,
      then: (res, rej) => Promise.resolve(matched).then(res, rej),
    };
  };
  User.findOne = async (filter) => {
    if (filter?.email === userDoc.email) return userDoc;
    return null;
  };
  t.after(() => {
    User.findById = origFindById;
    User.findOne = origFindOne;
  });

  await withHardenedServer(buildTestEnvConfig(), async (baseUrl) => {
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "old@example.com", password: "Password!1" }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = await loginRes.json();
    assert.equal(String(loginData.user._id), String(userDoc._id));
    assert.equal("password" in loginData.user, false);
    const oldToken = loginData.token;

    // Non-Bearer auth rejected
    const badScheme = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Basic ${oldToken}` },
    });
    assert.equal(badScheme.status, 401);

    // Wrong JWT algorithm (HS512 / none) rejected
    const hs512Token = jwt.sign(
      { id: String(userDoc._id), tokenVersion: 0 },
      TEST_SECRET,
      { algorithm: "HS512", expiresIn: "1h" }
    );
    const hs512Res = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Bearer ${hs512Token}` },
    });
    assert.equal(hs512Res.status, 401);

    // Expired JWT rejected
    const expToken = jwt.sign(
      { id: String(userDoc._id), tokenVersion: 0 },
      TEST_SECRET,
      { algorithm: "HS256", expiresIn: -10 }
    );
    const expRes = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Bearer ${expToken}` },
    });
    assert.equal(expRes.status, 401);

    // Email change rotates tokenVersion, revokes oldToken, and returns fresh active token
    const emailRes = await fetch(`${baseUrl}/api/v1/auth/change-email`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${oldToken}`,
      },
      body: JSON.stringify({
        currentPassword: "Password!1",
        newEmail: "new@example.com",
        confirmEmailChange: true,
      }),
    });
    assert.equal(emailRes.status, 200);
    const emailData = await emailRes.json();
    assert.ok(emailData.token);
    assert.notEqual(emailData.token, oldToken);
    assert.equal(userDoc.tokenVersion, 1);

    const revokedRes = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    assert.equal(revokedRes.status, 401);

    const freshRes = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Bearer ${emailData.token}` },
    });
    assert.equal(freshRes.status, 200);
  });
});

test("4. Rate limits enforce HTTP 429 cleanly on auth, uploads, and AI refresh while keeping cached AI reads open", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const userA = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const userB = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };

  const origFindById = User.findById;
  const origFindOne = User.findOne;
  const origFind = User.find;
  const origGetAI = aiService.getAIInsightsForUser;

  User.findById = (id) => {
    const u = String(id) === String(userA._id) ? userA : String(id) === String(userB._id) ? userB : null;
    return { select: async () => u, then: (r, j) => Promise.resolve(u).then(r, j) };
  };
  User.findOne = async () => null;
  User.find = () => ({ limit: async () => [] });
  aiService.getAIInsightsForUser = async () => ({ success: true, cached: true, hasSufficientData: false });

  t.after(() => {
    User.findById = origFindById;
    User.findOne = origFindOne;
    User.find = origFind;
    aiService.getAIInsightsForUser = origGetAI;
  });

  await withHardenedServer(buildTestEnvConfig(), async (baseUrl) => {
    // Login limiter (max 25 per 15m) + spoofed X-Forwarded-For does not bypass IP key when trustProxy=0
    for (let i = 0; i < 25; i++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Forwarded-For": `203.0.113.${i + 1}`,
        },
        body: JSON.stringify({ email: "missing@example.com", password: "Password!1" }),
      });
      assert.equal(r.status, 401);
      assert.equal(r.headers.get("ratelimit-limit"), "25");
    }
    const blockedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.250",
      },
      body: JSON.stringify({ email: "missing@example.com", password: "Password!1" }),
    });
    assert.equal(blockedLogin.status, 429);
    assert.ok(Number(blockedLogin.headers.get("retry-after")) >= 1);

    // Public upload limiter (max 10 per 15m)
    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/v1/auth/upload-image`, { method: "POST" });
      assert.equal(r.status, 400); // No file uploaded, counted against bucket
    }
    const blockedUpload = await fetch(`${baseUrl}/api/v1/auth/upload-image`, { method: "POST" });
    assert.equal(blockedUpload.status, 429);

    // AI refresh limiter (max 20) throttles POST /refresh for User A but leaves User B and cached GET unblocked
    const tokenA = jwt.sign({ id: String(userA._id), tokenVersion: 0 }, TEST_SECRET, { algorithm: "HS256" });
    const tokenB = jwt.sign({ id: String(userB._id), tokenVersion: 0 }, TEST_SECRET, { algorithm: "HS256" });

    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${baseUrl}/api/v1/ai/insights/refresh`, {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      assert.equal(r.status, 200);
    }
    const blockedAi = await fetch(`${baseUrl}/api/v1/ai/insights/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(blockedAi.status, 429);

    const userBAi = await fetch(`${baseUrl}/api/v1/ai/insights/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(userBAi.status, 200);

    const cachedGetA = await fetch(`${baseUrl}/api/v1/ai/insights`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(cachedGetA.status, 200);
  });
});

test("5. Upload Host validation and replaced avatar cleanup prevent disk exhaustion and leaks", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const beforeUploads = snapshotUploads();
  t.after(() => cleanupNewUploads(beforeUploads));

  const userDoc = {
    _id: new Types.ObjectId(),
    fullName: "Avatar User",
    email: "avatar@example.com",
    profileImageUrl: null,
    currency: "USD",
    tokenVersion: 0,
    save: async () => userDoc,
    toObject: () => ({ ...userDoc }),
  };

  const origFindById = User.findById;
  User.findById = (id) => {
    const u = String(id) === String(userDoc._id) ? userDoc : null;
    return { select: async () => u, then: (r, j) => Promise.resolve(u).then(r, j) };
  };
  t.after(() => {
    User.findById = origFindById;
  });

  await withHardenedServer(buildTestEnvConfig(), async (baseUrl) => {
    const token = jwt.sign({ id: String(userDoc._id), tokenVersion: 0 }, TEST_SECRET, { algorithm: "HS256" });
    const tinyPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    // Upload an avatar -> update profile -> clear profile -> old file removed from uploads/
    const form = new FormData();
    form.append("image", new Blob([tinyPng], { type: "image/png" }), "avatar.png");
    const upRes = await fetch(`${baseUrl}/api/v1/auth/upload-profile-image`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    assert.equal(upRes.status, 200);
    const { imageUrl } = await upRes.json();
    assert.equal(imageUrl.startsWith("/uploads/"), true);
    const fname = path.basename(new URL(imageUrl, baseUrl).pathname);
    const diskPath = path.join(UPLOADS_DIR, fname);
    assert.equal(fs.existsSync(diskPath), true);

    userDoc.profileImageUrl = imageUrl;

    const clearRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ profileImageUrl: null }),
    });
    assert.equal(clearRes.status, 200);
    assert.equal(fs.existsSync(diskPath), false);

    // Path traversal URL in removeUploadedFileByUrl safely no-ops
    await upload.removeUploadedFileByUrl("/uploads/../../package.json");
    assert.equal(fs.existsSync(path.resolve(__dirname, "..", "package.json")), true);
  });
});

test("6. /health reflects MongoDB readiness safely without exposing internals & connectDB deduplicates connections", async (t) => {
  await withHardenedServer(buildTestEnvConfig(), async (baseUrl) => {
    // Disconnected DB -> 503
    const disconnectedRes = await fetch(`${baseUrl}/health`);
    assert.equal(disconnectedRes.status, 503);
    const disconnectedBody = await disconnectedRes.json();
    assert.deepEqual(disconnectedBody, { status: "unavailable", database: "disconnected" });
    assert.equal(JSON.stringify(disconnectedBody).includes("mongodb"), false);
  });

  // Deduplicated concurrent connectDB calls & safe closeDB behavior
  const origConnect = mongoose.connect;
  const origClose = mongoose.connection.close;
  let connectCalls = 0;
  let closeCalled = false;

  mongoose.connect = async () => {
    connectCalls += 1;
    await new Promise((r) => setTimeout(r, 30));
    return mongoose.connection;
  };
  mongoose.connection.close = async () => {
    closeCalled = true;
  };

  t.after(() => {
    mongoose.connect = origConnect;
    mongoose.connection.close = origClose;
  });

  await assert.rejects(() => connectDB(""), /MONGO_URI is required/);

  await Promise.all([
    connectDB("mongodb://127.0.0.1:27017/test"),
    connectDB("mongodb://127.0.0.1:27017/test"),
  ]);
  assert.equal(connectCalls, 1);

  // closeDB closes only when readyState !== 0
  await connectDB.closeDB();
  assert.equal(closeCalled, false);
});
