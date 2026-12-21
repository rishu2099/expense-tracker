/**
 * Phase 2A Auth, Profile Update, Email/Password Security & Upload Tests
 * Runs against in-memory mocked User model and an ephemeral local Express server
 * (zero live MongoDB Atlas writes, clean per-file upload cleanup).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Types } = mongoose;

const User = require("../models/User");
const authRoutes = require("../routes/authRoutes");

const UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");
const TEST_SECRET = "phase2a-unit-test-jwt-secret-only";

const buildAuthApp = () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", authRoutes);
  app.use(
    "/uploads",
    express.static(UPLOADS_DIR, {
      setHeaders: (res) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
      },
    })
  );
  return app;
};

const withServer = async (fn) => {
  const app = buildAuthApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

// In-memory User store preserving bcrypt hashing & query projection behavior
const createInMemoryUserMock = () => {
  const users = [];
  const createdFiles = [];

  const originals = {
    findOne: User.findOne,
    find: User.find,
    findById: User.findById,
    create: User.create,
  };

  const makeUserInstance = (record) => {
    const doc = {
      ...record,
      id: String(record._id),
      isModified: (field) => {
        if (field === "password") {
          return doc._plainPasswordPending === true;
        }
        return false;
      },
      comparePassword: async (candidate) =>
        bcrypt.compare(candidate, doc.password),
      toObject: () => {
        const clone = { ...doc };
        delete clone.isModified;
        delete clone.comparePassword;
        delete clone.toObject;
        delete clone.save;
        delete clone._plainPasswordPending;
        return clone;
      },
      save: async () => {
        // Simulate Mongoose unique email index check
        const collision = users.find(
          (u) =>
            String(u._id) !== String(doc._id) &&
            u.email === doc.email
        );
        if (collision) {
          const err = new Error("Duplicate key");
          err.code = 11000;
          throw err;
        }
        // Mirror UserSchema pre("save") hashing hook ONLY when password changed
        if (doc._plainPasswordPending) {
          doc.password = await bcrypt.hash(doc.password, 10);
          doc._plainPasswordPending = false;
        }
        const idx = users.findIndex((u) => String(u._id) === String(doc._id));
        const persisted = doc.toObject();
        if (idx >= 0) users[idx] = persisted;
        else users.push(persisted);
        return doc;
      },
    };

    // Detect plaintext assignment to doc.password cleanly
    let backingPassword = record.password;
    Object.defineProperty(doc, "password", {
      enumerable: true,
      configurable: true,
      get: () => backingPassword,
      set: (val) => {
        if (val !== backingPassword) {
          doc._plainPasswordPending = true;
        }
        backingPassword = val;
      },
    });
    doc._plainPasswordPending = false;
    return doc;
  };

  const wrapQuery = (matchedRecord) => {
    let selectSpec = null;
    const exec = async () => {
      if (!matchedRecord) return null;
      const inst = makeUserInstance(matchedRecord);
      if (typeof selectSpec === "string") {
        const excluded = selectSpec
          .split(/\s+/)
          .filter((t) => t.startsWith("-"))
          .map((t) => t.slice(1));
        const plain = inst.toObject();
        for (const f of excluded) delete plain[f];
        plain.id = String(matchedRecord._id);
        plain.toObject = () => ({ ...plain });
        plain.comparePassword = inst.comparePassword;
        plain.save = inst.save;
        return plain;
      }
      return inst;
    };
    return {
      select(spec) {
        selectSpec = spec;
        return this;
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };
  };

  const matchEmailFilter = (rec, filter) => {
    if (!filter) return true;
    if (filter.email && typeof filter.email === "string") {
      return rec.email === filter.email;
    }
    if (filter.email && filter.email.$regex) {
      const rx = new RegExp(
        filter.email.$regex,
        filter.email.$options || ""
      );
      return rx.test(rec.email);
    }
    return false;
  };

  User.findOne = (filter) => {
    const found = users.find((u) => matchEmailFilter(u, filter)) || null;
    return wrapQuery(found);
  };

  User.find = (filter) => {
    let maxResults = Infinity;
    const exec = async () => {
      const matched = users.filter((u) => matchEmailFilter(u, filter));
      return matched.slice(0, maxResults).map((rec) => makeUserInstance(rec));
    };
    return {
      limit(n) {
        maxResults = n;
        return this;
      },
      then(resolve, reject) {
        return exec().then(resolve, reject);
      },
    };
  };

  User.findById = (id) => {
    const found = users.find((u) => String(u._id) === String(id)) || null;
    return wrapQuery(found);
  };

  User.create = async ({
    fullName,
    email,
    password,
    profileImageUrl = null,
    currency = "USD",
    tokenVersion = 0,
  }) => {
    const hashed = await bcrypt.hash(password, 10);
    // Mirror atomic case-sensitive MongoDB unique index email_1 insert
    if (users.some((u) => u.email === email)) {
      const err = new Error("E11000 duplicate key error collection: test.users index: email_1");
      err.code = 11000;
      throw err;
    }
    const rec = {
      _id: new Types.ObjectId(),
      fullName,
      email,
      password: hashed,
      profileImageUrl,
      currency,
      tokenVersion,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    users.push(rec);
    return makeUserInstance(rec);
  };

  const seedRawUser = async ({
    fullName = "Seed User",
    email,
    password,
    currency = "USD",
    profileImageUrl = null,
    tokenVersion,
  }) => {
    const hashed = await bcrypt.hash(password, 10);
    const rec = {
      _id: new Types.ObjectId(),
      fullName,
      email,
      password: hashed,
      profileImageUrl,
      currency,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    if (tokenVersion !== undefined) {
      rec.tokenVersion = tokenVersion;
    }
    users.push(rec);
    return rec;
  };

  const trackUploadUrl = (imageUrl) => {
    if (typeof imageUrl === "string" && imageUrl.includes("/uploads/")) {
      const fname = path.basename(imageUrl);
      const fullPath = path.join(UPLOADS_DIR, fname);
      createdFiles.push(fullPath);
      return fname;
    }
    return null;
  };

  const restore = () => {
    User.findOne = originals.findOne;
    User.find = originals.find;
    User.findById = originals.findById;
    User.create = originals.create;
    for (const f of createdFiles) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch (_) {}
    }
  };

  return { users, seedRawUser, trackUploadUrl, restore };
};

const jsonReq = async (baseUrl, method, route, body, token) => {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
};

test("Phase 2A: Password change validation, hashing, login, and tokenVersion invalidation", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    // Seed a legacy user WITHOUT tokenVersion field (simulating existing Atlas user)
    const legacyUser = await store.seedRawUser({
      fullName: "Legacy Alice",
      email: "alice.legacy@example.com",
      password: "OldPassword!1",
      currency: "INR",
    });

    // Legacy JWT issued WITHOUT tokenVersion claim
    const legacyTokenNoClaim = jwt.sign({ id: legacyUser._id }, TEST_SECRET, {
      expiresIn: "1h",
    });

    await withServer(async (baseUrl) => {
      // 1. Legacy token without tokenVersion remains valid before any password change
      const preGet = await jsonReq(
        baseUrl,
        "GET",
        "/api/v1/auth/getUser",
        undefined,
        legacyTokenNoClaim
      );
      assert.equal(preGet.status, 200);
      assert.equal(preGet.data.email, "alice.legacy@example.com");
      assert.equal("password" in preGet.data, false);
      assert.equal("tokenVersion" in preGet.data, false);

      // Login also returns a new JWT with tokenVersion: 0
      const login0 = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "alice.legacy@example.com",
        password: "OldPassword!1",
      });
      assert.equal(login0.status, 200);
      const tokenV0 = login0.data.token;
      const decoded0 = jwt.verify(tokenV0, TEST_SECRET);
      assert.equal(decoded0.tokenVersion, 0);

      // 2. Reject incorrect current password with 401
      const wrongCur = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-password",
        {
          currentPassword: "WrongPassword!9",
          newPassword: "NewPassword!2",
          confirmPassword: "NewPassword!2",
        },
        tokenV0
      );
      assert.equal(wrongCur.status, 401);

      // 3. Reject new password < 8 characters
      const shortPw = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-password",
        {
          currentPassword: "OldPassword!1",
          newPassword: "short7",
          confirmPassword: "short7",
        },
        tokenV0
      );
      assert.equal(shortPw.status, 400);

      // 4. Reject confirmation mismatch
      const mismatchPw = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-password",
        {
          currentPassword: "OldPassword!1",
          newPassword: "NewPassword!2",
          confirmPassword: "DifferentPassword!2",
        },
        tokenV0
      );
      assert.equal(mismatchPw.status, 400);

      // 5. Reject identical new password
      const samePw = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-password",
        {
          currentPassword: "OldPassword!1",
          newPassword: "OldPassword!1",
          confirmPassword: "OldPassword!1",
        },
        tokenV0
      );
      assert.equal(samePw.status, 400);

      // 6. Valid password change succeeds, returns fresh JWT, never exposes hash/tokenVersion
      const changeOk = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-password",
        {
          currentPassword: "OldPassword!1",
          newPassword: "NewPassword!2",
          confirmPassword: "NewPassword!2",
        },
        tokenV0
      );
      assert.equal(changeOk.status, 200);
      assert(changeOk.data.token, "Fresh token must be returned");
      assert.equal("password" in changeOk.data.user, false);
      assert.equal("tokenVersion" in changeOk.data.user, false);

      const decoded1 = jwt.verify(changeOk.data.token, TEST_SECRET);
      assert.equal(decoded1.tokenVersion, 1);

      // 7. Stored password is a single bcrypt hash matching NewPassword!2 (not plaintext, not double-hashed)
      const persisted = store.users.find(
        (u) => String(u._id) === String(legacyUser._id)
      );
      assert.notEqual(persisted.password, "NewPassword!2");
      assert.equal(
        await bcrypt.compare("NewPassword!2", persisted.password),
        true
      );
      assert.equal(persisted.tokenVersion, 1);

      // 8. Old token (both tokenVersion: 0 and legacy no-claim token) are invalidated (401)
      const staleV0Res = await jsonReq(
        baseUrl,
        "GET",
        "/api/v1/auth/getUser",
        undefined,
        tokenV0
      );
      assert.equal(staleV0Res.status, 401);

      const staleLegacyRes = await jsonReq(
        baseUrl,
        "GET",
        "/api/v1/auth/getUser",
        undefined,
        legacyTokenNoClaim
      );
      assert.equal(staleLegacyRes.status, 401);

      // 9. Fresh token works cleanly
      const freshRes = await jsonReq(
        baseUrl,
        "GET",
        "/api/v1/auth/getUser",
        undefined,
        changeOk.data.token
      );
      assert.equal(freshRes.status, 200);

      // 10. New password works for login; old password returns 401
      const badLogin = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "alice.legacy@example.com",
        password: "OldPassword!1",
      });
      assert.equal(badLogin.status, 401);

      const goodLogin = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "alice.legacy@example.com",
        password: "NewPassword!2",
      });
      assert.equal(goodLogin.status, 200);
      assert.equal("password" in goodLogin.data.user, false);
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});

test("Phase 2A: Email change verification rules, normalization, and legacy mixed-case duplicate checks", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    const userA = await store.seedRawUser({
      fullName: "User A",
      email: "user.a@example.com",
      password: "PasswordA!1",
      tokenVersion: 0,
    });
    // Legacy mixed-case email record preserved untouched
    await store.seedRawUser({
      fullName: "Legacy Mixed",
      email: "MixedCase.Owner@Example.COM",
      password: "PasswordB!1",
      tokenVersion: 0,
    });

    const tokenA = jwt.sign(
      { id: userA._id, tokenVersion: 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );

    await withServer(async (baseUrl) => {
      // Unauthenticated -> 401
      const unauth = await jsonReq(baseUrl, "PUT", "/api/v1/auth/change-email", {
        currentPassword: "PasswordA!1",
        newEmail: "new@example.com",
        confirmEmailChange: true,
      });
      assert.equal(unauth.status, 401);

      // Missing confirmEmailChange -> 400
      const noConfirm = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "PasswordA!1",
          newEmail: "new@example.com",
        },
        tokenA
      );
      assert.equal(noConfirm.status, 400);

      // Missing current password -> 400
      const noPw = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          newEmail: "new@example.com",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(noPw.status, 400);

      // Wrong current password -> 401
      const wrongPw = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "WrongPassword!9",
          newEmail: "new@example.com",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(wrongPw.status, 401);

      // Invalid email -> 400
      const badEmail = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "PasswordA!1",
          newEmail: "not-an-email",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(badEmail.status, 400);

      // Unchanged email (case-insensitive) -> 400
      const sameEmail = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "PasswordA!1",
          newEmail: "  USER.A@example.com ",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(sameEmail.status, 400);

      // Duplicate against legacy mixed-case email -> 409
      const dupMixed = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "PasswordA!1",
          newEmail: "mixedcase.owner@example.com",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(dupMixed.status, 409);

      // Valid normalized email change -> 200, emailVerified: false, no password leak
      const ok = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/change-email",
        {
          currentPassword: "PasswordA!1",
          newEmail: "  Alice.Updated@Example.COM  ",
          confirmEmailChange: true,
        },
        tokenA
      );
      assert.equal(ok.status, 200);
      assert.equal(ok.data.emailVerified, false);
      assert.equal(ok.data.user.email, "alice.updated@example.com");
      assert.equal("password" in ok.data.user, false);
      assert.equal("tokenVersion" in ok.data.user, false);

      // Legacy mixed-case owner can still log in with exact legacy email
      const legacyLogin = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "MixedCase.Owner@Example.COM",
        password: "PasswordB!1",
      });
      assert.equal(legacyLogin.status, 200);
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});

test("Phase 2A: Profile update hardening (fullName, currency, profileImageUrl, partial updates)", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    const user = await store.seedRawUser({
      fullName: "Original Name",
      email: "profile.user@example.com",
      password: "Password!1",
      currency: "USD",
      profileImageUrl: "https://example.com/avatar.png",
      tokenVersion: 0,
    });
    const token = jwt.sign(
      { id: user._id, tokenVersion: 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );

    await withServer(async (baseUrl) => {
      // Invalid currency rejected
      const badCur = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { currency: "XYZ" },
        token
      );
      assert.equal(badCur.status, 400);

      // Empty fullName rejected
      const emptyName = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { fullName: "   " },
        token
      );
      assert.equal(emptyName.status, 400);

      // Dangerous javascript: image URL rejected
      const jsUrl = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { profileImageUrl: "javascript:alert(1)" },
        token
      );
      assert.equal(jsUrl.status, 400);

      // Unsafe data:image/svg+xml & oversized data URL rejected
      const svgData = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { profileImageUrl: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
        token
      );
      assert.equal(svgData.status, 400);

      const hugeData = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        {
          profileImageUrl: `data:image/png;base64,${"A".repeat(8000)}`,
        },
        token
      );
      assert.equal(hugeData.status, 400);

      // Path traversal inside /uploads/ rejected
      const traversalUrl = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { profileImageUrl: "/uploads/../secret.png" },
        token
      );
      assert.equal(traversalUrl.status, 400);

      // Partial update preserves untouched fields & ignores injected email/password/tokenVersion
      const partialRes = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        {
          fullName: "  Updated Name  ",
          currency: "inr",
          email: "hacked@example.com",
          password: "HackedPassword!1",
          tokenVersion: 99,
        },
        token
      );
      assert.equal(partialRes.status, 200);
      assert.equal(partialRes.data.user.fullName, "Updated Name");
      assert.equal(partialRes.data.user.currency, "INR");
      assert.equal(
        partialRes.data.user.profileImageUrl,
        "https://example.com/avatar.png"
      );
      assert.equal(partialRes.data.user.email, "profile.user@example.com");
      assert.equal("password" in partialRes.data.user, false);
      assert.equal("tokenVersion" in partialRes.data.user, false);

      // Safe /uploads/ path and clearing image with null both work
      const uploadsOk = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { profileImageUrl: "/uploads/safe-uuid.png" },
        token
      );
      assert.equal(uploadsOk.status, 200);
      assert.equal(uploadsOk.data.user.profileImageUrl, "/uploads/safe-uuid.png");

      const clearOk = await jsonReq(
        baseUrl,
        "PUT",
        "/api/v1/auth/update-profile",
        { profileImageUrl: null },
        token
      );
      assert.equal(clearOk.status, 200);
      assert.equal(clearOk.data.user.profileImageUrl, null);
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});

test("Phase 2A: Profile & Signup image upload hardening (auth separation, random names, 2MB cap, 400 Multer errors)", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    const user = await store.seedRawUser({
      fullName: "Uploader",
      email: "uploader@example.com",
      password: "Password!1",
      tokenVersion: 0,
    });
    const token = jwt.sign(
      { id: user._id, tokenVersion: 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );

    const postMultipart = async (baseUrl, route, fieldName, filename, mimeType, bytes, bearerToken) => {
      const form = new FormData();
      form.append(fieldName, new Blob([bytes], { type: mimeType }), filename);
      const headers = {};
      if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
      const res = await fetch(`${baseUrl}${route}`, {
        method: "POST",
        headers,
        body: form,
      });
      const data = await res.json();
      return { status: res.status, data };
    };

    const tinyPngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const tinyJpgBytes = Buffer.from([255, 216, 255, 224]);

    await withServer(async (baseUrl) => {
      // 1. Public signup upload still works (and uses randomized filename, ignoring evil originalname)
      const signupRes = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-image",
        "image",
        "../../evil-signup-avatar.png",
        "image/png",
        tinyPngBytes
      );
      assert.equal(signupRes.status, 200);
      const signupFname = store.trackUploadUrl(signupRes.data.imageUrl);
      assert(signupFname);
      assert.equal(signupFname.includes("evil-signup-avatar"), false);
      assert.match(signupFname, /^\d+-[0-9a-f-]{36}\.png$/);

      // 2. Protected profile upload rejects unauthenticated requests with 401
      const unauthProf = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "image",
        "avatar.jpg",
        "image/jpeg",
        tinyJpgBytes
      );
      assert.equal(unauthProf.status, 401);

      // 3. Protected profile upload accepts valid JPEG when authenticated & uses random filename
      const authProf = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "image",
        "my-secret-custom-name.jpg",
        "image/jpeg",
        tinyJpgBytes,
        token
      );
      assert.equal(authProf.status, 200);
      const profFname = store.trackUploadUrl(authProf.data.imageUrl);
      assert(profFname);
      assert.equal(profFname.includes("my-secret-custom-name"), false);
      assert.match(profFname, /^\d+-[0-9a-f-]{36}\.jpg$/);

      // 4. Unsupported format (.gif / .svg / spoofed mime) returns clean 400
      const badExt = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "image",
        "anim.gif",
        "image/gif",
        Buffer.from("GIF89a"),
        token
      );
      assert.equal(badExt.status, 400);
      assert.match(badExt.data.message, /Only \.jpeg, \.jpg and \.png/i);

      const spoofedMime = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "image",
        "script.png",
        "text/plain",
        Buffer.from("alert(1)"),
        token
      );
      assert.equal(spoofedMime.status, 400);

      // 5. File larger than 2 MB returns clean HTTP 400
      const over2Mb = Buffer.alloc(2 * 1024 * 1024 + 1024, 1);
      const tooBigRes = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "image",
        "huge.png",
        "image/png",
        over2Mb,
        token
      );
      assert.equal(tooBigRes.status, 400);
      assert.match(tooBigRes.data.message, /2 MB/i);

      // 6. Unexpected field name returns clean HTTP 400 Multer error
      const wrongFieldRes = await postMultipart(
        baseUrl,
        "/api/v1/auth/upload-profile-image",
        "wrongField",
        "avatar.png",
        "image/png",
        tinyPngBytes,
        token
      );
      assert.equal(wrongFieldRes.status, 400);

      // 7. Existing registration also sanitizes profileImageUrl and never leaks password hash
      const regRes = await jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
        fullName: "New Registrant",
        email: "new.reg@example.com",
        password: "Password!9",
        profileImageUrl: authProf.data.imageUrl,
        currency: "INR",
      });
      assert.equal(regRes.status, 201);
      assert.equal("password" in regRes.data.user, false);
      assert.equal("tokenVersion" in regRes.data.user, false);
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});


test("Phase 2A.2: Registration email normalization, legacy collision, concurrency races, and legacy login compatibility", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    // Seed a legacy mixed-case account that must remain able to log in untouched
    await store.seedRawUser({
      fullName: "Legacy Mixed Owner",
      email: "LegacyMixed@Example.COM",
      password: "LegacyPass!1",
      tokenVersion: 0,
    });

    // Seed an account that will attempt concurrent changeEmail
    const existingChanger = await store.seedRawUser({
      fullName: "Concurrent Changer",
      email: "changer.start@example.com",
      password: "ChangerPass!1",
      tokenVersion: 0,
    });
    const changerToken = jwt.sign(
      { id: existingChanger._id, tokenVersion: 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );

    await withServer(async (baseUrl) => {
      // 1. Whitespace & mixed-case normalized to lowercase
      const normRes = await jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
        fullName: "  Alice Normalized  ",
        email: "  Alice.MixedCase@Example.COM  ",
        password: "Password!1",
        currency: "INR",
      });
      assert.equal(normRes.status, 201);
      assert.equal(normRes.data.user.fullName, "Alice Normalized");
      assert.equal(normRes.data.user.email, "alice.mixedcase@example.com");

      // Can log in with either exact lowercase or mixed-case input
      const loginMixed = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "Alice.MixedCase@Example.COM",
        password: "Password!1",
      });
      assert.equal(loginMixed.status, 200);

      // 2. Duplicate normalized registration -> 409
      const dupRes = await jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
        fullName: "Dup User",
        email: "ALICE.MIXEDCASE@example.com",
        password: "Password!2",
      });
      assert.equal(dupRes.status, 409);

      // 3. Legacy mixed-case email collision blocked -> 409; legacy login still works
      const legacyDupRes = await jsonReq(
        baseUrl,
        "POST",
        "/api/v1/auth/register",
        {
          fullName: "Impersonator",
          email: "legacymixed@example.com",
          password: "Password!3",
        }
      );
      assert.equal(legacyDupRes.status, 409);

      const legacyLogin = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
        email: "LegacyMixed@Example.COM",
        password: "LegacyPass!1",
      });
      assert.equal(legacyLogin.status, 200);

      // 4. Direct E11000 handling on User.create -> 409 (not 500)
      const origCreate = User.create;
      User.create = async () => {
        const err = new Error("E11000 duplicate key");
        err.code = 11000;
        throw err;
      };
      const dupKeyRes = await jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
        fullName: "Race E11000",
        email: "fresh.e11000@example.com",
        password: "Password!4",
      });
      User.create = origCreate;
      assert.equal(dupKeyRes.status, 409);

      // 5. Concurrent registrations with different casing -> barrier causes both findOne calls to pass, E11000 catches one as 409
      const origFindOne = User.findOne;
      let findCalls = 0;
      let releaseBarrier;
      const barrier = new Promise((r) => {
        releaseBarrier = r;
      });
      User.findOne = (filter) => {
        const q = origFindOne(filter);
        const origThen = q.then.bind(q);
        q.then = (res, rej) => {
          findCalls += 1;
          if (findCalls === 2) releaseBarrier();
          return barrier.then(() => origThen(res, rej));
        };
        return q;
      };

      const [c1, c2] = await Promise.all([
        jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
          fullName: "Concurrent One",
          email: "Concurrent.Race@Example.com",
          password: "Password!5",
        }),
        jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
          fullName: "Concurrent Two",
          email: "concurrent.race@example.com",
          password: "Password!6",
        }),
      ]);
      User.findOne = origFindOne;
      const regStatuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(regStatuses, [201, 409]);

      // 6. Concurrent registerUser (mixed-case) vs changeEmail (lowercase) -> both normalize to lowercase and collide atomically on email_1
      findCalls = 0;
      let releaseRace2;
      const barrier2 = new Promise((r) => {
        releaseRace2 = r;
      });
      User.findOne = (filter) => {
        const q = origFindOne(filter);
        const origThen = q.then.bind(q);
        q.then = (res, rej) => {
          findCalls += 1;
          if (findCalls === 2) releaseRace2();
          return barrier2.then(() => origThen(res, rej));
        };
        return q;
      };

      const [regMixed, chgLower] = await Promise.all([
        jsonReq(baseUrl, "POST", "/api/v1/auth/register", {
          fullName: "Mixed New",
          email: "MixedVsLower@Example.com",
          password: "Password!7",
        }),
        jsonReq(
          baseUrl,
          "PUT",
          "/api/v1/auth/change-email",
          {
            currentPassword: "ChangerPass!1",
            newEmail: "mixedvslower@example.com",
            confirmEmailChange: true,
          },
          changerToken
        ),
      ]);
      User.findOne = origFindOne;

      const mixStatuses = [regMixed.status, chgLower.status].sort(
        (a, b) => a - b
      );
      assert.ok(
        (mixStatuses[0] === 200 && mixStatuses[1] === 409) ||
          (mixStatuses[0] === 201 && mixStatuses[1] === 409),
        `Expected one winner and one 409 conflict, got ${JSON.stringify(mixStatuses)}`
      );
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});

test("Phase 2A.2: Magic-byte image content checks, cleanup of rejected files, and /uploads nosniff header", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    const user = await store.seedRawUser({
      fullName: "Content Verifier",
      email: "content.verifier@example.com",
      password: "Password!1",
      tokenVersion: 0,
    });
    const token = jwt.sign(
      { id: user._id, tokenVersion: 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );

    const postFile = async (baseUrl, route, filename, mimeType, bytes, bearer) => {
      const form = new FormData();
      form.append("image", new Blob([bytes], { type: mimeType }), filename);
      const headers = {};
      if (bearer) headers.Authorization = `Bearer ${bearer}`;
      const res = await fetch(`${baseUrl}${route}`, {
        method: "POST",
        headers,
        body: form,
      });
      return { status: res.status, data: await res.json() };
    };

    const validPng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    const validJpg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]);

    const snapshotUploads = () =>
      new Set(fs.existsSync(UPLOADS_DIR) ? fs.readdirSync(UPLOADS_DIR) : []);

    await withServer(async (baseUrl) => {
      const baselineFiles = snapshotUploads();

      // Reject text renamed to .jpg, HTML renamed to .png, mismatched PNG-as-JPG / JPG-as-PNG, and 0-byte file on BOTH routes
      const badPayloads = [
        { name: "text.jpg", mime: "image/jpeg", bytes: Buffer.from("plain text pretending to be jpeg") },
        { name: "xss.png", mime: "image/png", bytes: Buffer.from("<html><script>alert(1)</script></html>") },
        { name: "png-as-jpg.jpg", mime: "image/jpeg", bytes: validPng },
        { name: "jpg-as-png.png", mime: "image/png", bytes: validJpg },
        { name: "empty.png", mime: "image/png", bytes: Buffer.alloc(0) },
      ];

      for (const p of badPayloads) {
        const pubRes = await postFile(baseUrl, "/api/v1/auth/upload-image", p.name, p.mime, p.bytes);
        assert.equal(pubRes.status, 400, `Public route should reject ${p.name}`);

        const privRes = await postFile(baseUrl, "/api/v1/auth/upload-profile-image", p.name, p.mime, p.bytes, token);
        assert.equal(privRes.status, 400, `Protected route should reject ${p.name}`);
      }

      // Missing file returns 400
      const noFileForm = new FormData();
      const missingPub = await fetch(`${baseUrl}/api/v1/auth/upload-image`, { method: "POST", body: noFileForm });
      assert.equal(missingPub.status, 400);
      const missingPriv = await fetch(`${baseUrl}/api/v1/auth/upload-profile-image`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: new FormData(),
      });
      assert.equal(missingPriv.status, 400);

      // Confirm zero rejected files remain on disk
      const afterRejectedFiles = snapshotUploads();
      assert.deepEqual([...afterRejectedFiles], [...baselineFiles], "Rejected upload files must be deleted from disk");

      // Valid PNG & JPEG succeed on both routes and /uploads serves them with X-Content-Type-Options: nosniff
      const okPng = await postFile(baseUrl, "/api/v1/auth/upload-image", "valid.png", "image/png", validPng);
      assert.equal(okPng.status, 200);
      assert.equal(okPng.data.imageUrl.startsWith("/uploads/"), true);
      store.trackUploadUrl(okPng.data.imageUrl);

      const okJpg = await postFile(baseUrl, "/api/v1/auth/upload-profile-image", "valid.jpg", "image/jpeg", validJpg, token);
      assert.equal(okJpg.status, 200);
      assert.equal(okJpg.data.imageUrl.startsWith("/uploads/"), true);
      store.trackUploadUrl(okJpg.data.imageUrl);

      const staticGet = await fetch(`${baseUrl}${okPng.data.imageUrl}`);
      assert.equal(staticGet.status, 200);
      assert.equal(staticGet.headers.get("x-content-type-options"), "nosniff");
      await staticGet.arrayBuffer();
    });
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});


test("Phase 2A.4: Safe legacy case-insensitive login, ambiguity rejection, whitespace, and regex escaping", async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  const store = createInMemoryUserMock();

  try {
    await store.seedRawUser({
      fullName: "Legacy OldUser",
      email: "OldUser@Gmail.com",
      password: "Password!1",
      currency: "INR",
      tokenVersion: 0,
    });
    await store.seedRawUser({
      fullName: "New NormalizedUser",
      email: "newuser@gmail.com",
      password: "Password!2",
      currency: "USD",
      tokenVersion: 0,
    });
    // Two legacy accounts differing only by casing -> ambiguous case-insensitive fallback must be rejected
    await store.seedRawUser({
      fullName: "Ambig Upper",
      email: "AmbigUser@Gmail.com",
      password: "Password!3",
      tokenVersion: 0,
    });
    await store.seedRawUser({
      fullName: "Ambig Lower",
      email: "ambig.conflict@Gmail.com",
      password: "Password!4",
      tokenVersion: 0,
    });
    await store.seedRawUser({
      fullName: "Ambig Lower Two",
      email: "Ambig.Conflict@gmail.com",
      password: "Password!5",
      tokenVersion: 0,
    });
    // Account with regex-special characters
    await store.seedRawUser({
      fullName: "Regex Special",
      email: "regex.user+tag[1].(test)@example.com",
      password: "Password!6",
      tokenVersion: 0,
    });

    // Instrument comparePassword counts cleanly without modifying User schema
    let compareCalls = 0;
    const origCompare = bcrypt.compare;
    bcrypt.compare = async (...args) => {
      compareCalls += 1;
      return origCompare(...args);
    };

    try {
      await withServer(async (baseUrl) => {
        // 1. Legacy OldUser@Gmail.com with exact-case login
        compareCalls = 0;
        const r1 = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "OldUser@Gmail.com",
          password: "Password!1",
        });
        assert.equal(r1.status, 200);
        assert.equal(r1.data.user.email, "OldUser@Gmail.com");
        assert.equal(compareCalls, 1);

        // 2. Legacy OldUser@Gmail.com with lowercase login
        compareCalls = 0;
        const r2 = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "olduser@gmail.com",
          password: "Password!1",
        });
        assert.equal(r2.status, 200);
        assert.equal(r2.data.user.email, "OldUser@Gmail.com");
        assert.equal(compareCalls, 1);

        // 3. New lowercase account with uppercase login
        compareCalls = 0;
        const r3 = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "NEWUSER@GMAIL.COM",
          password: "Password!2",
        });
        assert.equal(r3.status, 200);
        assert.equal(r3.data.user.email, "newuser@gmail.com");
        assert.equal(compareCalls, 1);

        // 4. Leading/trailing whitespace (both legacy & lowercase)
        compareCalls = 0;
        const r4a = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "  olduser@gmail.com  ",
          password: "Password!1",
        });
        assert.equal(r4a.status, 200);
        assert.equal(compareCalls, 1);

        compareCalls = 0;
        const r4b = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "  NEWUSER@GMAIL.COM  ",
          password: "Password!2",
        });
        assert.equal(r4b.status, 200);
        assert.equal(compareCalls, 1);

        // 5. Whitespace-only & non-string/NoSQL injection & invalid email
        compareCalls = 0;
        const rWhite = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "   ",
          password: "Password!1",
        });
        assert.equal(rWhite.status, 400);
        assert.equal(compareCalls, 0);

        const rObj = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: { $ne: "" },
          password: "Password!1",
        });
        assert.equal(rObj.status, 400);
        assert.equal(compareCalls, 0);

        const rInvalid = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "not-an-email",
          password: "Password!1",
        });
        assert.equal(rInvalid.status, 401);
        assert.equal(compareCalls, 0);

        // 6. No matching account -> 401, no password comparison
        compareCalls = 0;
        const rMissing = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "nobody@example.com",
          password: "Password!1",
        });
        assert.equal(rMissing.status, 401);
        assert.equal(compareCalls, 0);

        // 7. Two legacy accounts differing only by casing -> AMBIG.CONFLICT@GMAIL.COM rejected as 401 without calling comparePassword!
        compareCalls = 0;
        const rAmbig = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "AMBIG.CONFLICT@GMAIL.COM",
          password: "Password!4",
        });
        assert.equal(rAmbig.status, 401);
        assert.equal(compareCalls, 0);

        // Exact casing still matches unambiguous exact record
        compareCalls = 0;
        const rExactAmbig = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "ambig.conflict@Gmail.com",
          password: "Password!4",
        });
        assert.equal(rExactAmbig.status, 200);
        assert.equal(compareCalls, 1);

        // 8. Regex-special characters safely escaped (wildcard payload must NOT match seeded regex account; literal upper/lower match succeeds)
        compareCalls = 0;
        const rWildcard = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: ".*@example.com",
          password: "Password!6",
        });
        assert.equal(rWildcard.status, 401);
        assert.equal(compareCalls, 0);

        compareCalls = 0;
        const rRegexLiteral = await jsonReq(baseUrl, "POST", "/api/v1/auth/login", {
          email: "REGEX.USER+TAG[1].(TEST)@EXAMPLE.COM",
          password: "Password!6",
        });
        assert.equal(rRegexLiteral.status, 200);
        assert.equal(compareCalls, 1);
      });
    } finally {
      bcrypt.compare = origCompare;
    }
  } finally {
    store.restore();
    process.env.JWT_SECRET = prevSecret;
  }
});
