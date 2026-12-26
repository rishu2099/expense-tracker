const crypto = require("crypto");
const cloudinary = require("cloudinary").v2;
const uploadMiddleware = require("../middleware/uploadMiddleware");

const MANAGED_PROFILE_FOLDER = "expense-tracker/profiles";
const MANAGED_PROFILE_TAGS = ["expense-tracker", "managed-profile"];
const CLOUDINARY_UPLOAD_TIMEOUT_MS = 15_000;
const CLOUDINARY_DESTROY_TIMEOUT_MS = 15_000;
const CLOUDINARY_SEARCH_TIMEOUT_MS = 15_000;
const OBJECT_ID_HEX_REGEX = /^[a-fA-F0-9]{24}$/;

const createStorageError = (status, message, code = "STORAGE_ERROR") => {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
};

/**
 * Generates a unique, deterministic managed profile public_id using lowercase UUIDs.
 */
const generateManagedPublicId = ({ purpose, userId = null } = {}) => {
  if (purpose === "signup") {
    return `${MANAGED_PROFILE_FOLDER}/signup-${crypto.randomUUID().toLowerCase()}`;
  }
  if (purpose === "profile_update") {
    const normalizedUserId =
      typeof userId === "string" || typeof userId === "object"
        ? String(userId).trim().toLowerCase()
        : "";
    if (!OBJECT_ID_HEX_REGEX.test(normalizedUserId)) {
      throw createStorageError(
        400,
        "A valid userId is required to generate a profile_update publicId",
        "INVALID_USER_ID"
      );
    }
    return `${MANAGED_PROFILE_FOLDER}/user-${normalizedUserId}-${crypto
      .randomUUID()
      .toLowerCase()}`;
  }
  throw createStorageError(
    400,
    "Invalid upload purpose for publicId generation",
    "INVALID_UPLOAD_PURPOSE"
  );
};

/**
 * Configures and returns the Cloudinary SDK client using server env credentials
 * without logging or returning raw secrets.
 */
const getConfiguredCloudinaryClient = (env = process.env) => {
  const cloudName =
    typeof env.CLOUDINARY_CLOUD_NAME === "string"
      ? env.CLOUDINARY_CLOUD_NAME.trim()
      : "";
  const apiKey =
    typeof env.CLOUDINARY_API_KEY === "string" ? env.CLOUDINARY_API_KEY.trim() : "";
  const apiSecret =
    typeof env.CLOUDINARY_API_SECRET === "string"
      ? env.CLOUDINARY_API_SECRET.trim()
      : "";

  if (!cloudName || !apiKey || !apiSecret) {
    throw createStorageError(
      503,
      "Cloudinary storage is not fully configured",
      "CLOUDINARY_NOT_CONFIGURED"
    );
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
    timeout: CLOUDINARY_UPLOAD_TIMEOUT_MS,
  });

  return cloudinary;
};

/**
 * Streams a magic-byte-validated image buffer to Cloudinary under a server-owned
 * deterministic public_id and managed-profile tags.
 */
const uploadProfileImageBuffer = async ({
  buffer,
  detectedType = null,
  publicId,
  client = null,
  timeoutMs = CLOUDINARY_UPLOAD_TIMEOUT_MS,
} = {}) => {
  if (
    typeof publicId !== "string" ||
    !publicId.startsWith(`${MANAGED_PROFILE_FOLDER}/`)
  ) {
    throw createStorageError(
      400,
      "Invalid managed profile publicId",
      "INVALID_PUBLIC_ID"
    );
  }

  const bufferCheck = uploadMiddleware.detectValidImageBuffer(buffer);
  if (!bufferCheck.valid) {
    throw createStorageError(400, bufferCheck.message, "INVALID_IMAGE_BUFFER");
  }
  if (detectedType && detectedType !== bufferCheck.detectedType) {
    throw createStorageError(
      400,
      "Detected image format mismatch",
      "IMAGE_TYPE_MISMATCH"
    );
  }

  const sdk = client || getConfiguredCloudinaryClient();
  const uploadOptions = {
    public_id: publicId,
    resource_type: "image",
    overwrite: false,
    unique_filename: false,
    tags: [...MANAGED_PROFILE_TAGS],
    format: bufferCheck.detectedType === "jpeg" ? "jpg" : "png",
    timeout: timeoutMs,
  };

  return await new Promise((resolve, reject) => {
    let settled = false;
    let stream = null;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (stream && typeof stream.destroy === "function") {
        try {
          stream.destroy(new Error("Cloudinary upload timed out"));
        } catch (_) {}
      }
      reject(
        createStorageError(
          504,
          "Image upload timed out. Please try again.",
          "CLOUDINARY_UPLOAD_TIMEOUT"
        )
      );
    }, timeoutMs);

    if (typeof timer.unref === "function") {
      timer.unref();
    }

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (err) {
        const status =
          err?.http_code && Number(err.http_code) >= 400 && Number(err.http_code) < 500
            ? 400
            : 502;
        reject(
          createStorageError(
            status,
            "Failed to upload image to remote storage",
            err?.name || "CLOUDINARY_UPLOAD_FAILED"
          )
        );
        return;
      }

      if (
        !result ||
        typeof result.secure_url !== "string" ||
        !result.secure_url.startsWith("https://") ||
        typeof result.public_id !== "string" ||
        !result.public_id
      ) {
        reject(
          createStorageError(
            502,
            "Image storage returned an invalid upload response",
            "CLOUDINARY_INVALID_RESPONSE"
          )
        );
        return;
      }

      resolve({
        storageDriver: "cloudinary",
        publicId: result.public_id,
        imageUrl: result.secure_url,
        bytes: typeof result.bytes === "number" ? result.bytes : buffer.length,
        format: result.format || uploadOptions.format,
      });
    };

    try {
      stream = sdk.uploader.upload_stream(uploadOptions, finish);
      stream.on("error", (streamErr) => finish(streamErr));
      stream.end(buffer);
    } catch (invokeErr) {
      finish(invokeErr);
    }
  });
};

const buildLocalUploadResult = ({ filename } = {}) => {
  const safeName = typeof filename === "string" ? filename.trim() : "";
  if (
    !safeName ||
    !uploadMiddleware.SAFE_UPLOAD_FILENAME_REGEX.test(safeName) ||
    safeName.includes("..") ||
    safeName.includes("/") ||
    safeName.includes("\\")
  ) {
    throw createStorageError(
      400,
      "Invalid local upload filename",
      "INVALID_LOCAL_FILENAME"
    );
  }
  return {
    storageDriver: "local",
    publicId: null,
    imageUrl: `/uploads/${safeName}`,
  };
};

const parseRetryAfterMs = (err) => {
  const rawRetryAfter =
    err?.headers?.["retry-after"] ||
    err?.response?.headers?.["retry-after"] ||
    err?.retryAfter;
  if (rawRetryAfter !== undefined && rawRetryAfter !== null) {
    const asNum = Number(rawRetryAfter);
    if (Number.isFinite(asNum) && asNum > 0) {
      return Math.ceil(asNum * 1000);
    }
    const asDate = Date.parse(String(rawRetryAfter));
    if (Number.isFinite(asDate) && asDate > Date.now()) {
      return asDate - Date.now();
    }
  }
  return 15 * 60 * 1000;
};

/**
 * Deletes an unreferenced managed Cloudinary asset with a hard 15s timeout and AbortController.
 * Note: Client-side timeout does NOT prove Cloudinary cancelled execution server-side.
 */
const destroyProfileImageAsset = async ({
  publicId,
  client = null,
  timeoutMs = CLOUDINARY_DESTROY_TIMEOUT_MS,
} = {}) => {
  if (typeof publicId !== "string" || !publicId.trim()) {
    throw createStorageError(400, "publicId is required for deletion", "INVALID_PUBLIC_ID");
  }

  const sdk = client || getConfiguredCloudinaryClient();
  const controller = new AbortController();

  return await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      reject(
        createStorageError(
          504,
          "Cloudinary asset deletion timed out",
          "CLOUDINARY_DESTROY_TIMEOUT"
        )
      );
    }, timeoutMs);

    if (typeof timer.unref === "function") {
      timer.unref();
    }

    Promise.resolve()
      .then(() =>
        sdk.uploader.destroy(publicId.trim(), {
          resource_type: "image",
          invalidate: true,
          timeout: timeoutMs,
          signal: controller.signal,
        })
      )
      .then((res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const resultStr = String(res?.result || "").toLowerCase();
        if (resultStr === "ok") {
          resolve({ outcome: "ok", rawResult: resultStr });
          return;
        }
        if (resultStr === "not found") {
          resolve({ outcome: "not_found", rawResult: resultStr });
          return;
        }
        reject(
          createStorageError(
            502,
            `Unexpected Cloudinary destroy response: ${resultStr || "unknown"}`,
            "CLOUDINARY_DESTROY_UNEXPECTED"
          )
        );
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const httpCode = Number(err?.http_code || err?.statusCode || err?.status || 0);
        if (httpCode === 429) {
          const rateErr = createStorageError(
            429,
            "Cloudinary rate limit exceeded",
            "CLOUDINARY_RATE_LIMITED"
          );
          rateErr.retryAfterMs = parseRetryAfterMs(err);
          reject(rateErr);
          return;
        }
        if (err?.name === "AbortError" || err?.code === "ETIMEDOUT") {
          reject(
            createStorageError(
              504,
              "Cloudinary asset deletion timed out",
              "CLOUDINARY_DESTROY_TIMEOUT"
            )
          );
          return;
        }
        reject(
          createStorageError(
            httpCode >= 400 && httpCode < 600 ? httpCode : 502,
            err?.message || "Cloudinary asset deletion failed",
            err?.code || "CLOUDINARY_DESTROY_FAILED"
          )
        );
      });
  });
};

/**
 * Executes a bounded Cloudinary Search API query with deterministic (created_at, public_id) ordering.
 */
const searchManagedProfileAssets = async ({
  expression,
  maxResults = 500,
  nextCursor = null,
  client = null,
  timeoutMs = CLOUDINARY_SEARCH_TIMEOUT_MS,
} = {}) => {
  if (typeof expression !== "string" || !expression.trim()) {
    throw createStorageError(400, "Search expression is required", "INVALID_SEARCH_EXPRESSION");
  }

  const sdk = client || getConfiguredCloudinaryClient();
  let timer = null;

  try {
    const queryPromise = (async () => {
      let query = sdk.search
        .expression(expression.trim())
        .sort_by("created_at", "asc")
        .sort_by("public_id", "asc")
        .max_results(maxResults)
        .with_field("tags");

      if (typeof nextCursor === "string" && nextCursor.trim()) {
        query = query.next_cursor(nextCursor.trim());
      }

      return await query.execute();
    })();

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(
          createStorageError(
            504,
            "Cloudinary Search query timed out",
            "CLOUDINARY_SEARCH_TIMEOUT"
          )
        );
      }, timeoutMs);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    });

    const result = await Promise.race([queryPromise, timeoutPromise]);
    return {
      totalCount: Number(result?.total_count || 0),
      resources: Array.isArray(result?.resources) ? result.resources : [],
      nextCursor: result?.next_cursor || null,
    };
  } catch (err) {
    const httpCode = Number(err?.http_code || err?.statusCode || err?.status || 0);
    if (httpCode === 429) {
      const rateErr = createStorageError(
        429,
        "Cloudinary Search API rate limit exceeded",
        "CLOUDINARY_RATE_LIMITED"
      );
      rateErr.retryAfterMs = parseRetryAfterMs(err);
      throw rateErr;
    }
    if (httpCode === 400) {
      throw createStorageError(
        400,
        err?.message || "Invalid Cloudinary Search query or cursor",
        "CLOUDINARY_SEARCH_BAD_REQUEST"
      );
    }
    if (err?.status) {
      throw err;
    }
    throw createStorageError(
      httpCode >= 400 && httpCode < 600 ? httpCode : 502,
      err?.message || "Cloudinary Search query failed",
      "CLOUDINARY_SEARCH_FAILED"
    );
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
};

module.exports = {
  MANAGED_PROFILE_FOLDER,
  MANAGED_PROFILE_TAGS,
  CLOUDINARY_UPLOAD_TIMEOUT_MS,
  CLOUDINARY_DESTROY_TIMEOUT_MS,
  CLOUDINARY_SEARCH_TIMEOUT_MS,
  generateManagedPublicId,
  getConfiguredCloudinaryClient,
  uploadProfileImageBuffer,
  buildLocalUploadResult,
  destroyProfileImageAsset,
  searchManagedProfileAssets,
};
