#!/usr/bin/env node
/**
 * Deployment Phase 2G — Stage 2 Dedicated Cloudinary Sandbox Verification Runner
 *
 * Strictly targets ONLY `backend/.env.sandbox` with IMAGE_STORAGE_DRIVER=cloudinary.
 * Verifies real Cloudinary upload_stream, managed-profile tags, narrowly scoped
 * Search API discovery, exact-asset destroy, and post-deletion 404 verification
 * WITHOUT calling MongoDB, loading `backend/.env`, or touching any other asset.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const zlib = require("zlib");
const assert = require("assert/strict");
const dotenv = require("dotenv");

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

// Synthetic in-memory JWT secret only for validateEnv(); never reads backend/.env
if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
  process.env.JWT_SECRET =
    "phase2g-synthetic-in-memory-jwt-secret-key-at-least-64-chars-long";
}

const { validateEnv } = require("../config/env");
const uploadMiddleware = require("../middleware/uploadMiddleware");
const imageStorageService = require("../services/imageStorageService");

const EXACT_LOOKUP_TIMEOUT_MS = 15_000;
const SEARCH_MAX_ATTEMPTS = 5;
const SEARCH_RETRY_DELAY_MS = 1_500;
const POST_DELETE_VERIFY_ATTEMPTS = 2;
const POST_DELETE_RETRY_DELAY_MS = 1_000;
const AMBIGUOUS_TIMEOUT_CHECK_ATTEMPTS = 4;
const AMBIGUOUS_TIMEOUT_CHECK_DELAY_MS = 2_000;

const DETERMINISTIC_NON_AMBIGUOUS_UPLOAD_CODES = new Set([
  "INVALID_PUBLIC_ID",
  "INVALID_IMAGE_BUFFER",
  "IMAGE_TYPE_MISMATCH",
  "CLOUDINARY_NOT_CONFIGURED",
]);

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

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
  String(err?.message || err?.error?.message || "Unknown error")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted-uri]")
    .replace(/cloudinary:\/\/\S+/gi, "[redacted-cloudinary-url]")
    .replace(/api_(?:key|secret)=[^\s&]+/gi, "[redacted-param]")
    .slice(0, 300);

const classifyUploadError = (err) => {
  const code = String(err?.code || "");
  const status = Number(err?.status || err?.statusCode || err?.http_code || 0);

  if (code === "CLOUDINARY_UPLOAD_TIMEOUT") {
    return {
      outcome: "ambiguous_timeout",
      ambiguous: true,
      timeoutCodeDetected: true,
    };
  }
  if (code === "TimeoutError" || status === 499 || status === 504) {
    return {
      outcome: "ambiguous_timeout",
      ambiguous: true,
      timeoutCodeDetected: false,
    };
  }
  if (
    DETERMINISTIC_NON_AMBIGUOUS_UPLOAD_CODES.has(code) ||
    (status === 400 && code !== "CLOUDINARY_INVALID_RESPONSE")
  ) {
    return {
      outcome: "confirmed_failed",
      ambiguous: false,
      timeoutCodeDetected: false,
    };
  }
  return {
    outcome: "failed_uncertain",
    ambiguous: true,
    timeoutCodeDetected: false,
  };
};

// Standard IEEE 802.3 CRC-32 for generating a valid minimal 1x1 PNG buffer locally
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

const createMinimalValidPngBuffer = () => {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  // 1x1 8-bit RGB image
  const ihdrData = Buffer.from([
    0x00, 0x00, 0x00, 0x01, // width: 1
    0x00, 0x00, 0x00, 0x01, // height: 1
    0x08, // bit depth: 8
    0x02, // color type: 2 (RGB)
    0x00, // compression method: 0
    0x00, // filter method: 0
    0x00, // interlace method: 0
  ]);
  // Scanline filter byte (0) + single RGB pixel (#875cf5)
  const rawScanline = Buffer.from([0x00, 0x87, 0x5c, 0xf5]);
  const idatData = zlib.deflateSync(rawScanline);
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdrData),
    makePngChunk("IDAT", idatData),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
};

/**
 * Performs a narrowly scoped single-asset lookup via Cloudinary Admin API resource().
 * Returns { exists: true, resource } or { exists: false, httpCode: 404 }.
 * Throws on any non-404 API or network error so ambiguous errors are never treated as absent.
 */
const checkExactAssetExists = async (sdk, publicId) => {
  try {
    const resource = await awaitWithTimeout(
      sdk.api.resource(publicId, { resource_type: "image", type: "upload" }),
      EXACT_LOOKUP_TIMEOUT_MS,
      "cloudinary exact resource lookup"
    );
    return { exists: true, resource };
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

const verifyExactAssetAbsent = async (sdk, publicId) => {
  for (let attempt = 1; attempt <= POST_DELETE_VERIFY_ATTEMPTS; attempt += 1) {
    const lookup = await checkExactAssetExists(sdk, publicId);
    if (!lookup.exists) {
      return { absent: true, httpCode: lookup.httpCode, attempts: attempt };
    }
    if (attempt < POST_DELETE_VERIFY_ATTEMPTS) {
      await sleep(POST_DELETE_RETRY_DELAY_MS);
    }
  }
  return {
    absent: false,
    httpCode: 200,
    attempts: POST_DELETE_VERIFY_ATTEMPTS,
  };
};

/**
 * Bounded exact-public-ID recovery check used when an upload rejects ambiguously
 * (e.g., CLOUDINARY_UPLOAD_TIMEOUT) where the HTTP request may still complete remotely.
 * Never marks cleanup verified solely from a 404 when the upload outcome was ambiguous.
 */
const reconcileAmbiguousUploadAsset = async (sdk, publicId) => {
  let checksPerformed = 0;
  let observedRemoteAsset = false;

  for (
    let attempt = 1;
    attempt <= AMBIGUOUS_TIMEOUT_CHECK_ATTEMPTS;
    attempt += 1
  ) {
    checksPerformed = attempt;
    const lookup = await checkExactAssetExists(sdk, publicId);
    if (lookup.exists) {
      observedRemoteAsset = true;
      break;
    }
    if (attempt < AMBIGUOUS_TIMEOUT_CHECK_ATTEMPTS) {
      await sleep(AMBIGUOUS_TIMEOUT_CHECK_DELAY_MS);
    }
  }

  if (!observedRemoteAsset) {
    return {
      cleanupVerified: false,
      postDeleteAbsentVerified: false,
      cleanupStatus: "inconclusive_ambiguous_upload",
      lateAssetObserved: false,
      checksPerformed,
      destroyOutcome: null,
      postDeleteHttpCode: 404,
    };
  }

  const cleanupDestroy = await imageStorageService.destroyProfileImageAsset({
    publicId,
    client: sdk,
  });
  assert.ok(
    cleanupDestroy.outcome === "ok" || cleanupDestroy.outcome === "not_found",
    `Unexpected cleanup destroy outcome '${cleanupDestroy.outcome}'`
  );

  const absence = await verifyExactAssetAbsent(sdk, publicId);
  if (!absence.absent) {
    throw new Error(
      `Cleanup incomplete: late asset '${publicId}' still exists on Cloudinary (HTTP ${absence.httpCode})`
    );
  }

  return {
    cleanupVerified: true,
    postDeleteAbsentVerified: true,
    cleanupStatus: "verified_deleted_late_asset",
    lateAssetObserved: true,
    checksPerformed,
    destroyOutcome: cleanupDestroy.outcome,
    postDeleteHttpCode: absence.httpCode,
  };
};

const main = async () => {
  const runId = `phase2g-${crypto.randomBytes(6).toString("hex")}`;
  const targetPublicId = `${imageStorageService.MANAGED_PROFILE_FOLDER}/${runId}`;
  assert.ok(
    targetPublicId.startsWith(
      `${imageStorageService.MANAGED_PROFILE_FOLDER}/phase2g-`
    ),
    "Generated publicId does not match expected Phase 2G prefix"
  );

  const results = {
    runId,
    targetPublicId,
    expectedTags: [...imageStorageService.MANAGED_PROFILE_TAGS],
    overallPass: false,
    configVerified: false,
    uploadOutcome: "not_attempted",
    uploadAmbiguous: false,
    uploadTimeoutDetected: false,
    uploadVerified: false,
    searchVerified: false,
    deleteVerified: false,
    postDeleteAbsentVerified: false,
    cleanupAttempted: false,
    cleanupVerified: false,
    cleanupStatus: "not_attempted",
    uploadDetails: null,
    searchDetails: null,
    deleteDetails: null,
    ambiguousCleanupDetails: null,
    errors: {
      config: null,
      upload: null,
      search: null,
      delete: null,
      postDeleteVerification: null,
      cleanup: null,
    },
  };

  let sdk = null;
  let uploadAttempted = false;
  let primaryError = null;
  let cleanupError = null;

  try {
    // 1. Validate Cloudinary configuration strictly from .env.sandbox without printing credentials
    try {
      const envConfig = validateEnv(process.env);
      assert.equal(
        envConfig.imageStorageDriver,
        "cloudinary",
        "IMAGE_STORAGE_DRIVER must be 'cloudinary' in backend/.env.sandbox"
      );
      assert.equal(
        envConfig.cloudinaryConfigured,
        true,
        "Cloudinary configuration incomplete in backend/.env.sandbox"
      );
      sdk = imageStorageService.getConfiguredCloudinaryClient(process.env);
      results.configVerified = true;
    } catch (err) {
      results.errors.config = sanitizeError(err);
      throw err;
    }

    // 2. Generate minimal valid local PNG buffer and verify magic bytes
    const pngBuffer = createMinimalValidPngBuffer();
    const magicCheck = uploadMiddleware.detectValidImageBuffer(pngBuffer);
    assert.equal(magicCheck.valid, true, "Generated PNG buffer failed magic check");
    assert.equal(magicCheck.detectedType, "png");

    // 3. Upload exactly one disposable image under targetPublicId with managed-profile tags
    console.log(
      JSON.stringify({
        phase: "phase2g_stage2_start",
        runId,
        targetPublicId,
      })
    );

    let uploadResult;
    try {
      uploadAttempted = true;
      uploadResult = await imageStorageService.uploadProfileImageBuffer({
        buffer: pngBuffer,
        detectedType: "png",
        publicId: targetPublicId,
        client: sdk,
      });

      assert.equal(uploadResult.storageDriver, "cloudinary");
      assert.equal(uploadResult.publicId, targetPublicId);
      assert.equal(typeof uploadResult.imageUrl, "string");
      assert.ok(
        uploadResult.imageUrl.startsWith("https://"),
        "Upload secure_url must start with https://"
      );
      const parsedImageUrl = new URL(uploadResult.imageUrl);
      assert.ok(
        parsedImageUrl.pathname.includes(targetPublicId),
        "Returned imageUrl path must contain exact targetPublicId"
      );
      assert.equal(uploadResult.format, "png");
      assert.ok(
        typeof uploadResult.bytes === "number" && uploadResult.bytes > 0,
        "Uploaded asset bytes must be > 0"
      );

      results.uploadOutcome = "confirmed_success";
      results.uploadAmbiguous = false;
      results.uploadVerified = true;
      results.uploadDetails = {
        storageDriver: uploadResult.storageDriver,
        publicId: uploadResult.publicId,
        bytes: uploadResult.bytes,
        format: uploadResult.format,
        hasHttpsUrl: true,
      };
    } catch (err) {
      const classification = classifyUploadError(err);
      results.uploadOutcome = classification.outcome;
      results.uploadAmbiguous = classification.ambiguous;
      results.uploadTimeoutDetected = classification.timeoutCodeDetected;
      results.errors.upload = sanitizeError(err);
      throw err;
    }

    // 4. Narrowly scoped Search API discovery for the exact public_id only
    try {
      const exactExpression = `resource_type:image AND public_id="${targetPublicId}"`;
      let searchResult = null;
      let searchAttempts = 0;

      for (let attempt = 1; attempt <= SEARCH_MAX_ATTEMPTS; attempt += 1) {
        searchAttempts = attempt;
        searchResult = await imageStorageService.searchManagedProfileAssets({
          expression: exactExpression,
          maxResults: 5,
          client: sdk,
        });
        if (searchResult.resources.length > 0) {
          break;
        }
        if (attempt < SEARCH_MAX_ATTEMPTS) {
          await sleep(SEARCH_RETRY_DELAY_MS);
        }
      }

      assert.equal(
        searchResult.totalCount,
        1,
        `Expected totalCount=1 for exact publicId search, got ${searchResult.totalCount}`
      );
      assert.equal(
        searchResult.resources.length,
        1,
        `Expected 1 resource for exact publicId search, got ${searchResult.resources.length}`
      );

      const discovered = searchResult.resources[0];
      assert.equal(discovered.public_id, targetPublicId);
      assert.ok(
        Array.isArray(discovered.tags),
        "Discovered Search API resource must include tags array"
      );
      for (const expectedTag of imageStorageService.MANAGED_PROFILE_TAGS) {
        assert.ok(
          discovered.tags.includes(expectedTag),
          `Expected tag '${expectedTag}' missing on discovered Cloudinary asset`
        );
      }

      results.searchVerified = true;
      results.searchDetails = {
        totalCount: searchResult.totalCount,
        matchedPublicId: discovered.public_id,
        tags: [...discovered.tags],
        attempts: searchAttempts,
      };
    } catch (err) {
      results.errors.search = sanitizeError(err);
      throw err;
    }

    // 5. Delete only the exact asset created by this run
    try {
      const destroyResult = await imageStorageService.destroyProfileImageAsset({
        publicId: targetPublicId,
        client: sdk,
      });
      assert.equal(
        destroyResult.outcome,
        "ok",
        `Expected destroy outcome 'ok', got '${destroyResult.outcome}'`
      );
      results.deleteVerified = true;
      results.deleteDetails = { outcome: destroyResult.outcome };
    } catch (err) {
      results.errors.delete = sanitizeError(err);
      throw err;
    }

    // 6. Verify deletion via exact single-asset Admin API lookup
    try {
      const absence = await verifyExactAssetAbsent(sdk, targetPublicId);
      assert.equal(
        absence.absent,
        true,
        `Asset '${targetPublicId}' still present after deletion (HTTP ${absence.httpCode})`
      );
      results.postDeleteAbsentVerified = true;
      results.cleanupVerified = true;
      results.cleanupStatus = "verified_absent";
    } catch (err) {
      results.errors.postDeleteVerification = sanitizeError(err);
      throw err;
    }
  } catch (err) {
    primaryError = err;
  } finally {
    // Failure-safe cleanup: operates ONLY on exact targetPublicId; never uses broad search/bulk delete.
    if (!uploadAttempted) {
      results.cleanupStatus = "not_needed_no_upload";
    } else if (results.uploadOutcome === "confirmed_failed") {
      results.cleanupStatus = "not_needed_confirmed_upload_failure";
    } else if (results.uploadAmbiguous) {
      if (!sdk) {
        cleanupError = new Error(
          "Ambiguous upload cleanup skipped: Cloudinary client unavailable"
        );
        results.cleanupAttempted = false;
        results.cleanupVerified = false;
        results.cleanupStatus = "failed";
        results.errors.cleanup = sanitizeError(cleanupError);
      } else {
        results.cleanupAttempted = true;
        try {
          const outcome = await reconcileAmbiguousUploadAsset(
            sdk,
            targetPublicId
          );
          results.ambiguousCleanupDetails = {
            checksPerformed: outcome.checksPerformed,
            windowMs:
              (AMBIGUOUS_TIMEOUT_CHECK_ATTEMPTS - 1) *
              AMBIGUOUS_TIMEOUT_CHECK_DELAY_MS,
            lateAssetObserved: outcome.lateAssetObserved,
            destroyOutcome: outcome.destroyOutcome,
            postDeleteHttpCode: outcome.postDeleteHttpCode,
          };
          if (outcome.destroyOutcome) {
            results.deleteDetails = { outcome: outcome.destroyOutcome };
            results.deleteVerified = true;
          }
          results.postDeleteAbsentVerified = outcome.postDeleteAbsentVerified;
          results.cleanupVerified = outcome.cleanupVerified;
          results.cleanupStatus = outcome.cleanupStatus;

          if (!outcome.cleanupVerified) {
            cleanupError = new Error(
              `Inconclusive cleanup after ${results.uploadOutcome}: '${targetPublicId}' was not observed in ${outcome.checksPerformed} bounded exact-ID checks; late remote creation cannot be ruled out`
            );
            results.errors.cleanup = sanitizeError(cleanupError);
          }
        } catch (tdErr) {
          cleanupError = tdErr;
          results.cleanupVerified = false;
          results.cleanupStatus = "failed";
          results.errors.cleanup = sanitizeError(tdErr);
        }
      }
    } else if (!results.postDeleteAbsentVerified) {
      if (!sdk) {
        cleanupError = new Error(
          "Cleanup skipped: Cloudinary client unavailable"
        );
        results.cleanupVerified = false;
        results.cleanupStatus = "failed";
        results.errors.cleanup = sanitizeError(cleanupError);
      } else {
        results.cleanupAttempted = true;
        try {
          if (!results.deleteVerified) {
            const cleanupDestroy =
              await imageStorageService.destroyProfileImageAsset({
                publicId: targetPublicId,
                client: sdk,
              });
            assert.ok(
              cleanupDestroy.outcome === "ok" ||
                cleanupDestroy.outcome === "not_found",
              `Unexpected cleanup destroy outcome '${cleanupDestroy.outcome}'`
            );
            results.deleteDetails = { outcome: cleanupDestroy.outcome };
          }

          const absence = await verifyExactAssetAbsent(sdk, targetPublicId);
          if (!absence.absent) {
            throw new Error(
              `Cleanup incomplete: '${targetPublicId}' still exists on Cloudinary (HTTP ${absence.httpCode})`
            );
          }
          results.postDeleteAbsentVerified = true;
          results.cleanupVerified = true;
          results.cleanupStatus = "verified_absent";
        } catch (tdErr) {
          cleanupError = tdErr;
          results.cleanupVerified = false;
          results.cleanupStatus = "failed";
          results.errors.cleanup = sanitizeError(tdErr);
        }
      }
    }
  }

  results.overallPass = Boolean(
    !primaryError &&
      !cleanupError &&
      results.configVerified &&
      results.uploadVerified &&
      results.uploadOutcome === "confirmed_success" &&
      !results.uploadAmbiguous &&
      results.searchVerified &&
      results.deleteVerified &&
      results.postDeleteAbsentVerified &&
      results.cleanupVerified
  );

  console.log(JSON.stringify(results, null, 2));

  if (!results.overallPass || primaryError || cleanupError) {
    if (primaryError) {
      console.error(
        "Phase 2G Stage 2 Cloudinary verification failed:",
        sanitizeError(primaryError)
      );
    }
    if (cleanupError) {
      console.error(
        "Phase 2G Stage 2 Cloudinary cleanup failed:",
        sanitizeError(cleanupError)
      );
    }
    process.exitCode = 1;
  }
};

main();
