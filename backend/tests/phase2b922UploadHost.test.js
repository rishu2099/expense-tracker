/**
 * Phase 2B.9.2.2 — Upload Host-header Security & Canonical Path Tests
 * Runs strictly in-memory / local loopback with zero live MongoDB Atlas calls
 * and clean upload file teardown.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Types } = mongoose;

const User = require("../models/User");
const { createApp } = require("../server");
const upload = require("../middleware/uploadMiddleware");
const authRoutes = require("../routes/authRoutes");
const aiRoutes = require("../routes/aiRoutes");

const TEST_SECRET = "phase2b922-strong-test-jwt-secret-key-64-chars-long-minimum-check";
const FRONTEND_API_PATHS_FILE = path.resolve(
  __dirname,
  "../../frontend/expense-tracker/src/utils/apiPaths.js"
);

const VALID_PNG_BYTES = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const buildEnvConfig = (overrides = {}) => ({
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

const createIsolatedUploadsDir = (t) => {
  const tempUploadsDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "expense-tracker-2b922-uploads-")
  );
  upload.setUploadsDirForTest(tempUploadsDir);
  t.after(() => {
    upload.setUploadsDirForTest(null);
    fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  });
  return tempUploadsDir;
};

const withServer = async (envConfig, fn) => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const app = createApp(envConfig);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn({ baseUrl, port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  }
};

const installMemoryUsers = (t) => {
  const users = [];
  const originals = {
    findOne: User.findOne,
    find: User.find,
    findById: User.findById,
    create: User.create,
  };

  const applyProjection = (doc, selectStr) => {
    if (!selectStr || typeof selectStr !== "string") return doc;
    const excludes = selectStr
      .split(/\s+/)
      .filter((s) => s.startsWith("-"))
      .map((s) => s.slice(1));
    if (!excludes.length) return doc;
    const copy = { ...doc };
    for (const field of excludes) delete copy[field];
    copy.comparePassword = doc.comparePassword;
    copy.save = doc.save;
    copy.toObject = () => ({ ...copy });
    return copy;
  };

  const makeQuery = (resolver) => {
    let selectStr = "";
    const q = {
      select(str) {
        selectStr = str;
        return q;
      },
      limit() {
        return q;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve()
          .then(resolver)
          .then((res) => {
            if (Array.isArray(res)) return res.map((u) => applyProjection(u, selectStr));
            return res ? applyProjection(res, selectStr) : null;
          })
          .then(onFulfilled, onRejected);
      },
    };
    return q;
  };

  const wrapDoc = (record) => {
    const doc = Object.assign(record, {
      id: String(record._id),
      async comparePassword(candidate) {
        return bcrypt.compare(candidate, record.password);
      },
      async save() {
        if (!String(record.password || "").startsWith("$2")) {
          record.password = await bcrypt.hash(record.password, 10);
        }
        return doc;
      },
      toObject() {
        return { ...record };
      },
    });
    return doc;
  };

  const matchQuery = (record, query = {}) => {
    for (const [k, v] of Object.entries(query)) {
      if (v && typeof v === "object" && v.$regex) {
        const re = new RegExp(v.$regex, v.$options || "");
        if (!re.test(String(record[k] || ""))) return false;
      } else if (String(record[k]) !== String(v)) {
        return false;
      }
    }
    return true;
  };

  User.findOne = (query) =>
    makeQuery(() => users.find((u) => matchQuery(u, query)) || null);
  User.find = (query) =>
    makeQuery(() => users.filter((u) => matchQuery(u, query)));
  User.findById = (id) =>
    makeQuery(() => users.find((u) => String(u._id) === String(id)) || null);
  User.create = async (payload) => {
    const hashedPassword = await bcrypt.hash(payload.password, 10);
    const created = wrapDoc({
      _id: new Types.ObjectId(),
      fullName: payload.fullName,
      email: String(payload.email).toLowerCase(),
      password: hashedPassword,
      profileImageUrl: payload.profileImageUrl ?? null,
      currency: payload.currency || "USD",
      tokenVersion: payload.tokenVersion ?? 0,
    });
    users.push(created);
    return created;
  };

  t.after(() => {
    User.findOne = originals.findOne;
    User.find = originals.find;
    User.findById = originals.findById;
    User.create = originals.create;
  });

  return users;
};

const sendRawMultipartUpload = ({ port, routePath, headers = {}, filename, mimeType, bytes }) =>
  new Promise((resolve, reject) => {
    const boundary = `----Phase2B922Boundary${Date.now()}${Math.random().toString(16).slice(2)}`;
    const pre = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
        `Content-Type: ${mimeType}\r\n\r\n`,
      "utf8"
    );
    const post = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const body = Buffer.concat([pre, bytes, post]);

    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: routePath,
        headers: {
          "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": body.length,
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({ status: res.statusCode, text, json, headers: res.headers });
        });
      }
    );

    req.on("error", reject);
    req.write(body);
    req.end();
  });

test("1. Upload endpoints ignore untrusted Host and X-Forwarded-* headers under TRUST_PROXY=0 and 1", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const testUploadsDir = createIsolatedUploadsDir(t);

  const users = installMemoryUsers(t);
  const authUser = await User.create({
    fullName: "Host Test User",
    email: "hosttest@example.com",
    password: "StrongPassword123!",
  });
  const token = jwt.sign({ id: String(authUser._id), tokenVersion: 0 }, TEST_SECRET, {
    algorithm: "HS256",
  });

  const attackHeadersList = [
    { Host: "evil.attacker.com" },
    { Host: "app.example.com" },
    { Host: "user@evil.com" },
    { Host: "evil.com/path" },
    {
      Host: "evil.attacker.com:8443",
      "X-Forwarded-Host": "evil.attacker.com",
      "X-Forwarded-Proto": "https",
    },
  ];

  for (const trustProxyHops of [0, 1]) {
    resetAllLimiters();
    await withServer(
      buildEnvConfig({ trustProxyHops, uploadsDir: testUploadsDir }),
      async ({ port }) => {
      for (const extraHeaders of attackHeadersList) {
        const pubRes = await sendRawMultipartUpload({
          port,
          routePath: "/api/v1/auth/upload-image",
          headers: extraHeaders,
          filename: "avatar.png",
          mimeType: "image/png",
          bytes: VALID_PNG_BYTES,
        });
        assert.equal(pubRes.status, 200);
        assert.match(pubRes.json.imageUrl, /^\/uploads\/[0-9a-f-]+\.png$/);
        assert.equal(pubRes.json.imageUrl.includes("evil"), false);
        assert.equal(pubRes.json.imageUrl.includes("app.example.com"), false);
        assert.equal(pubRes.json.imageUrl.startsWith("http"), false);

        const authRes = await sendRawMultipartUpload({
          port,
          routePath: "/api/v1/auth/upload-profile-image",
          headers: { Authorization: `Bearer ${token}`, ...extraHeaders },
          filename: "profile.png",
          mimeType: "image/png",
          bytes: VALID_PNG_BYTES,
        });
        assert.equal(authRes.status, 200);
        assert.match(authRes.json.imageUrl, /^\/uploads\/[0-9a-f-]+\.png$/);
        assert.equal(authRes.json.imageUrl.includes("evil"), false);
        assert.equal(authRes.json.imageUrl.includes("app.example.com"), false);
        assert.equal(authRes.json.imageUrl.startsWith("http"), false);
      }

      // Malformed / non-image payload with spoofed Host must be rejected without disk leaks
      const uploadsBeforeBad = new Set(fs.readdirSync(testUploadsDir));
      const badRes = await sendRawMultipartUpload({
        port,
        routePath: "/api/v1/auth/upload-image",
        headers: { Host: "evil.attacker.com" },
        filename: "fake.png",
        mimeType: "image/png",
        bytes: Buffer.from("not-a-valid-image-payload"),
      });
      assert.equal(badRes.status, 400);
      const uploadsAfterBad = new Set(fs.readdirSync(testUploadsDir));
      assert.equal(uploadsAfterBad.size, uploadsBeforeBad.size);
    });
  }

  assert.equal(users.length, 1);
});

test("2. Signup, Profile Settings update, static serving, invalid /uploads paths, and cross-user isolation", async (t) => {
  resetAllLimiters();
  t.after(resetAllLimiters);

  const testUploadsDir = createIsolatedUploadsDir(t);

  const users = installMemoryUsers(t);

  await withServer(buildEnvConfig({ uploadsDir: testUploadsDir }), async ({ baseUrl, port }) => {
    // 1. Signup upload with spoofed Host + registration stores canonical /uploads/<uuid>.png
    const signupUpload = await sendRawMultipartUpload({
      port,
      routePath: "/api/v1/auth/upload-image",
      headers: { Host: "evil.attacker.com", "X-Forwarded-Host": "evil.attacker.com" },
      filename: "signup.png",
      mimeType: "image/png",
      bytes: VALID_PNG_BYTES,
    });
    assert.equal(signupUpload.status, 200);
    const firstPath = signupUpload.json.imageUrl;
    assert.match(firstPath, /^\/uploads\/[0-9a-f-]+\.png$/);

    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "User One",
        email: "user1@example.com",
        password: "Password123!",
        profileImageUrl: firstPath,
      }),
    });
    assert.equal(regRes.status, 201);
    const regData = await regRes.json();
    assert.equal(regData.user.profileImageUrl, firstPath);

    const meRes = await fetch(`${baseUrl}/api/v1/auth/getUser`, {
      headers: { Authorization: `Bearer ${regData.token}` },
    });
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.profileImageUrl, firstPath);

    // Static serving works via baseUrl + canonical path
    const imgRes = await fetch(`${baseUrl}${firstPath}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get("x-content-type-options"), "nosniff");
    await imgRes.arrayBuffer();

    // 2. Profile upload & update replaces canonical /uploads/<uuid>.png and deletes old file
    const firstDiskPath = path.join(testUploadsDir, path.basename(firstPath));
    assert.equal(fs.existsSync(firstDiskPath), true);

    const profUpload = await sendRawMultipartUpload({
      port,
      routePath: "/api/v1/auth/upload-profile-image",
      headers: {
        Authorization: `Bearer ${regData.token}`,
        Host: "evil.attacker.com",
        "X-Forwarded-Proto": "https",
      },
      filename: "updated.png",
      mimeType: "image/png",
      bytes: VALID_PNG_BYTES,
    });
    assert.equal(profUpload.status, 200);
    const secondPath = profUpload.json.imageUrl;
    assert.match(secondPath, /^\/uploads\/[0-9a-f-]+\.png$/);
    assert.notEqual(secondPath, firstPath);

    const updRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regData.token}`,
      },
      body: JSON.stringify({ profileImageUrl: secondPath }),
    });
    assert.equal(updRes.status, 200);
    const updData = await updRes.json();
    assert.equal(updData.user.profileImageUrl, secondPath);
    assert.equal(fs.existsSync(firstDiskPath), false);

    // 3. Reject dangerous or malformed /uploads/* values
    for (const badPath of [
      "/uploads//evil.png",
      "/uploads/..\\secret.png",
      "/uploads/nested/a.png",
      "/uploads/has space.png",
      "/uploads/../package.json",
    ]) {
      const badUpd = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${regData.token}`,
        },
        body: JSON.stringify({ profileImageUrl: badPath }),
      });
      assert.equal(badUpd.status, 400, `Expected 400 for ${badPath}`);
    }

    // 4. Preserve legacy https:// and http://localhost:8000/uploads/... URLs
    const regB = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: "User Two",
        email: "user2@example.com",
        password: "Password123!",
      }),
    });
    assert.equal(regB.status, 201);
    const userBData = await regB.json();

    for (const legacyUrl of [
      "https://cdn.example.com/avatar.png",
      "http://localhost:8000/uploads/legacy-avatar.png",
    ]) {
      const legacyUpd = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${userBData.token}`,
        },
        body: JSON.stringify({ profileImageUrl: legacyUrl }),
      });
      assert.equal(legacyUpd.status, 200);
      const legacyJson = await legacyUpd.json();
      assert.equal(legacyJson.user.profileImageUrl, legacyUrl);
    }

    // 5. Cross-user isolation: User B cannot alter User A's profileImageUrl or disk file
    const secondDiskPath = path.join(testUploadsDir, path.basename(secondPath));
    assert.equal(fs.existsSync(secondDiskPath), true);

    const tamperRes = await fetch(`${baseUrl}/api/v1/auth/update-profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userBData.token}`,
      },
      body: JSON.stringify({
        userId: regData.id,
        _id: regData.id,
        profileImageUrl: "https://cdn.example.com/b-only.png",
      }),
    });
    assert.equal(tamperRes.status, 200);

    const userAAfter = users.find((u) => String(u._id) === String(regData.id));
    assert.equal(userAAfter.profileImageUrl, secondPath);
    assert.equal(fs.existsSync(secondDiskPath), true);
  });
});

test("3. Frontend resolveProfileImageUrl resolves canonical paths and preserves valid URLs safely", async () => {
  const { BASE_URL, resolveProfileImageUrl } = await import(
    pathToFileURL(FRONTEND_API_PATHS_FILE).href
  );

  assert.equal(BASE_URL, "http://localhost:8000");
  assert.equal(
    resolveProfileImageUrl("/uploads/a.png"),
    "http://localhost:8000/uploads/a.png"
  );
  assert.equal(
    resolveProfileImageUrl("  /uploads/b.png  "),
    "http://localhost:8000/uploads/b.png"
  );
  assert.equal(
    resolveProfileImageUrl("https://cdn.example.com/a.png"),
    "https://cdn.example.com/a.png"
  );
  assert.equal(
    resolveProfileImageUrl("http://localhost:8000/uploads/old.png"),
    "http://localhost:8000/uploads/old.png"
  );
  assert.equal(
    resolveProfileImageUrl("blob:http://localhost:5173/1234-5678"),
    "blob:http://localhost:5173/1234-5678"
  );
  assert.equal(
    resolveProfileImageUrl("data:image/png;base64,iVBORw0KGgo="),
    "data:image/png;base64,iVBORw0KGgo="
  );
  assert.equal(resolveProfileImageUrl("javascript:alert(1)"), "");
  assert.equal(resolveProfileImageUrl("data:image/svg+xml;base64,PHN2Zz4="), "");
  assert.equal(resolveProfileImageUrl(null), "");
});
