/**
 * Deployment Phase 2A — Env Config & Memory/Buffer Upload Validation Tests
 * Runs cleanly offline with zero database connections or Cloudinary API calls.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const { validateEnv, parseImageStorageDriver } = require("../config/env");
const upload = require("../middleware/uploadMiddleware");

const TEST_SECRET =
  "phase2a-strong-test-jwt-secret-key-at-least-64-chars-long-value";
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

const buildMultipartBody = ({ fieldName = "image", filename, mimeType, bytes }) => {
  const boundary = `----Phase2ATestBoundary${Date.now()}${Math.random().toString(16).slice(2)}`;
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    "utf8"
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat([header, bytes, footer]),
  };
};

const withUploadMiddlewareServer = async (fn) => {
  const app = express();
  app.post("/test-upload", upload.handleImageUpload, (req, res) => {
    if (!req.file) {
      return res.status(400).json({ message: "No file uploaded" });
    }
    return res.status(200).json({
      hasBuffer: Buffer.isBuffer(req.file.buffer),
      bufferLength: req.file.buffer ? req.file.buffer.length : 0,
      hasPath: Boolean(req.file.path),
      detectedImageType: req.detectedImageType || null,
      imageStorageDriver: req.imageStorageDriver || null,
    });
  });

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test("Phase 2A: validateEnv handles IMAGE_STORAGE_DRIVER=local|cloudinary without exposing secrets", () => {
  assert.equal(parseImageStorageDriver(undefined), "local");
  assert.equal(parseImageStorageDriver(""), "local");
  assert.equal(parseImageStorageDriver("CLOUDINARY"), "cloudinary");
  assert.throws(() => parseImageStorageDriver("s3"), /'local' or 'cloudinary'/);

  const localCfg = validateEnv({
    MONGO_URI: "mongodb+srv://cluster/db",
    JWT_SECRET: TEST_SECRET,
  });
  assert.equal(localCfg.imageStorageDriver, "local");
  assert.equal(localCfg.cloudinaryConfigured, false);
  assert.equal(localCfg.cloudinaryCloudName, null);

  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://cluster/db",
        JWT_SECRET: TEST_SECRET,
        IMAGE_STORAGE_DRIVER: "cloudinary",
      }),
    /CLOUDINARY_CLOUD_NAME/
  );

  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://cluster/db",
        JWT_SECRET: TEST_SECRET,
        IMAGE_STORAGE_DRIVER: "cloudinary",
        CLOUDINARY_CLOUD_NAME: "demo-cloud",
        CLOUDINARY_API_KEY: "dummy-key-value",
      }),
    /CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET/
  );

  const cloudCfg = validateEnv({
    NODE_ENV: "production",
    MONGO_URI: "mongodb+srv://cluster/db",
    JWT_SECRET: TEST_SECRET,
    CLIENT_URL: "https://app.example.com",
    TRUST_PROXY: "1",
    IMAGE_STORAGE_DRIVER: "cloudinary",
    CLOUDINARY_CLOUD_NAME: "demo-cloud",
    CLOUDINARY_API_KEY: "secret-key-not-returned",
    CLOUDINARY_API_SECRET: "secret-val-not-returned",
    CLOUDINARY_ALLOWED_CUSTOM_HOSTS: "CDN.Example.com, media.example.com",
    CLEANUP_ALERT_WEBHOOK_URL: "https://alerts.example.com/hook",
  });

  assert.equal(cloudCfg.imageStorageDriver, "cloudinary");
  assert.equal(cloudCfg.cloudinaryConfigured, true);
  assert.equal(cloudCfg.cloudinaryCloudName, "demo-cloud");
  assert.deepEqual(cloudCfg.cloudinaryCustomHosts, [
    "cdn.example.com",
    "media.example.com",
  ]);
  assert.equal(cloudCfg.hasCleanupAlertWebhook, true);

  const serialized = JSON.stringify(cloudCfg);
  assert.equal(serialized.includes("secret-key-not-returned"), false);
  assert.equal(serialized.includes("secret-val-not-returned"), false);
  assert.equal(serialized.includes("alerts.example.com"), false);

  assert.throws(
    () =>
      validateEnv({
        MONGO_URI: "mongodb+srv://cluster/db",
        JWT_SECRET: TEST_SECRET,
        CLOUDINARY_ALLOWED_CUSTOM_HOSTS: "*.example.com",
      }),
    /CLOUDINARY_ALLOWED_CUSTOM_HOSTS/
  );

  assert.throws(
    () =>
      validateEnv({
        NODE_ENV: "production",
        MONGO_URI: "mongodb+srv://cluster/db",
        JWT_SECRET: TEST_SECRET,
        CLIENT_URL: "https://app.example.com",
        CLEANUP_ALERT_WEBHOOK_URL: "http://alerts.example.com/hook",
      }),
    /https in production/
  );
});

test("Phase 2A: handleImageUpload uses memoryStorage in cloudinary mode and enforces limits/magic bytes", async (t) => {
  const tempUploadsDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "expense-tracker-phase2a-")
  );
  upload.setUploadsDirForTest(tempUploadsDir);
  upload.setImageStorageDriverForTest("cloudinary");
  t.after(() => {
    upload.setImageStorageDriverForTest(null);
    upload.setUploadsDirForTest(null);
    fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  });

  await withUploadMiddlewareServer(async (baseUrl) => {
    // 1. Valid PNG stored purely in memory
    const pngReq = buildMultipartBody({
      filename: "avatar.png",
      mimeType: "image/png",
      bytes: VALID_PNG,
    });
    const pngRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": pngReq.contentType },
      body: pngReq.body,
    });
    assert.equal(pngRes.status, 200);
    const pngJson = await pngRes.json();
    assert.deepEqual(pngJson, {
      hasBuffer: true,
      bufferLength: VALID_PNG.length,
      hasPath: false,
      detectedImageType: "png",
      imageStorageDriver: "cloudinary",
    });
    assert.deepEqual(fs.readdirSync(tempUploadsDir), []);

    // 2. Valid JPEG stored purely in memory
    const jpgReq = buildMultipartBody({
      filename: "photo.jpg",
      mimeType: "image/jpeg",
      bytes: VALID_JPEG,
    });
    const jpgRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": jpgReq.contentType },
      body: jpgReq.body,
    });
    assert.equal(jpgRes.status, 200);
    const jpgJson = await jpgRes.json();
    assert.equal(jpgJson.hasBuffer, true);
    assert.equal(jpgJson.hasPath, false);
    assert.equal(jpgJson.detectedImageType, "jpeg");

    // 3. Spoofed MIME/extension (text pretending to be PNG) rejected
    const spoofTextReq = buildMultipartBody({
      filename: "evil.png",
      mimeType: "image/png",
      bytes: Buffer.from("not-really-a-png"),
    });
    const spoofTextRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": spoofTextReq.contentType },
      body: spoofTextReq.body,
    });
    assert.equal(spoofTextRes.status, 400);

    // 4. Polyglot/mismatch (JPEG magic bytes with .png extension/MIME) rejected
    const mismatchReq = buildMultipartBody({
      filename: "fake.png",
      mimeType: "image/png",
      bytes: VALID_JPEG,
    });
    const mismatchRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": mismatchReq.contentType },
      body: mismatchReq.body,
    });
    assert.equal(mismatchRes.status, 400);
    const mismatchJson = await mismatchRes.json();
    assert.match(mismatchJson.message, /does not match/i);

    // 5. Empty buffer rejected
    const emptyReq = buildMultipartBody({
      filename: "empty.png",
      mimeType: "image/png",
      bytes: Buffer.alloc(0),
    });
    const emptyRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": emptyReq.contentType },
      body: emptyReq.body,
    });
    assert.equal(emptyRes.status, 400);

    // 6. Oversize (> 2 MB) rejected
    const oversizeBytes = Buffer.concat([
      VALID_PNG,
      Buffer.alloc(upload.MAX_IMAGE_FILE_SIZE_BYTES + 10),
    ]);
    const bigReq = buildMultipartBody({
      filename: "huge.png",
      mimeType: "image/png",
      bytes: oversizeBytes,
    });
    const bigRes = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": bigReq.contentType },
      body: bigReq.body,
    });
    assert.equal(bigRes.status, 400);
    const bigJson = await bigRes.json();
    assert.match(bigJson.message, /2 MB/i);

    assert.deepEqual(fs.readdirSync(tempUploadsDir), []);
  });
});

test("Phase 2A: handleImageUpload preserves local disk storage mode cleanly", async (t) => {
  const tempUploadsDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "expense-tracker-phase2a-local-")
  );
  upload.setUploadsDirForTest(tempUploadsDir);
  upload.setImageStorageDriverForTest("local");
  t.after(() => {
    upload.setImageStorageDriverForTest(null);
    upload.setUploadsDirForTest(null);
    fs.rmSync(tempUploadsDir, { recursive: true, force: true });
  });

  await withUploadMiddlewareServer(async (baseUrl) => {
    const pngReq = buildMultipartBody({
      filename: "avatar.png",
      mimeType: "image/png",
      bytes: VALID_PNG,
    });
    const res = await fetch(`${baseUrl}/test-upload`, {
      method: "POST",
      headers: { "Content-Type": pngReq.contentType },
      body: pngReq.body,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.hasBuffer, false);
    assert.equal(body.hasPath, true);
    assert.equal(body.detectedImageType, "png");
    assert.equal(body.imageStorageDriver, "local");
    assert.equal(fs.readdirSync(tempUploadsDir).length, 1);
  });
});
