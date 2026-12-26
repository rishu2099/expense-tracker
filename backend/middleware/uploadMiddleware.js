const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { parseImageStorageDriver } = require("../config/env");

const DEFAULT_UPLOADS_DIR = path.resolve(__dirname, "..", "uploads");
let uploadsDirOverride = null;
let storageDriverOverride = null;

const getUploadsDir = () => uploadsDirOverride || DEFAULT_UPLOADS_DIR;

const setUploadsDirForTest = (dirPath) => {
  uploadsDirOverride =
    typeof dirPath === "string" && dirPath.trim()
      ? path.resolve(dirPath.trim())
      : null;
};

const setImageStorageDriverForTest = (driver) => {
  if (driver === null || driver === undefined || driver === "") {
    storageDriverOverride = null;
    return;
  }
  storageDriverOverride = parseImageStorageDriver(driver);
};

const getEffectiveStorageDriver = () => {
  if (storageDriverOverride) {
    return storageDriverOverride;
  }
  try {
    return parseImageStorageDriver(process.env.IMAGE_STORAGE_DRIVER);
  } catch {
    return "local";
  }
};

const MAX_IMAGE_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB
const ALLOWED_EXTENSIONS = [".jpg", ".jpeg", ".png"];
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/jpg", "image/png"];
const UPLOAD_LIMITS = {
  fileSize: MAX_IMAGE_FILE_SIZE_BYTES,
  files: 1,
  fields: 5,
  parts: 6,
  headerPairs: 50,
};

// Configure storage with random filenames (never trust client originalname)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      const targetDir = getUploadsDir();
      fs.mkdirSync(targetDir, { recursive: true });
      cb(null, targetDir);
    } catch (err) {
      cb(err);
    }
  },

  filename: (req, file, cb) => {
    const rawExt = path.extname(String(file.originalname || "")).toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.includes(rawExt) ? rawExt : ".png";
    cb(null, `${Date.now()}-${crypto.randomUUID()}${safeExt}`);
  },
});

// File filter validating extension and MIME type
const fileFilter = (req, file, cb) => {
  const extension = path.extname(String(file.originalname || "")).toLowerCase();
  const mimeType = String(file.mimetype || "").toLowerCase();

  if (
    ALLOWED_EXTENSIONS.includes(extension) &&
    ALLOWED_MIME_TYPES.includes(mimeType)
  ) {
    cb(null, true);
  } else {
    cb(new Error("Only .jpeg, .jpg and .png formats are allowed"), false);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: UPLOAD_LIMITS,
});

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter,
  limits: UPLOAD_LIMITS,
});

const SAFE_UPLOAD_FILENAME_REGEX = /^\d+-[0-9a-f-]{36}\.(png|jpe?g)$/i;

const removeFileSafely = async (filePath) => {
  if (!filePath) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (_) {}
};

// Shared PNG/JPEG magic-byte validator for both memory buffers and disk files
const detectValidImageBuffer = (buffer, totalSize = buffer?.length ?? 0) => {
  if (!Buffer.isBuffer(buffer) || totalSize <= 0) {
    return { valid: false, message: "Uploaded image file cannot be empty" };
  }

  if (totalSize > MAX_IMAGE_FILE_SIZE_BYTES) {
    return {
      valid: false,
      message: "Image file size must not exceed 2 MB",
    };
  }

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { valid: true, detectedType: "png" };
  }

  // JPEG signature: FF D8 FF
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return { valid: true, detectedType: "jpeg" };
  }

  return {
    valid: false,
    message:
      "Invalid image file content. Only valid JPEG and PNG files are allowed",
  };
};

// Inspect saved file magic bytes against expected PNG/JPEG signatures and extension/MIME
const detectValidImageType = async (filePath) => {
  let handle = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const stat = await handle.stat();
    if (!stat || stat.size === 0) {
      return { valid: false, message: "Uploaded image file cannot be empty" };
    }

    const header = Buffer.alloc(8);
    const { bytesRead } = await handle.read(header, 0, 8, 0);
    return detectValidImageBuffer(header.subarray(0, bytesRead), stat.size);
  } catch {
    return {
      valid: false,
      message: "Unable to read uploaded image file",
    };
  } finally {
    if (handle) {
      try {
        await handle.close();
      } catch (_) {}
    }
  }
};

const doesFileMetadataMatchDetected = (file, detectedType) => {
  const ext = path.extname(String(file.originalname || "")).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();

  if (detectedType === "png") {
    return ext === ".png" && mime === "image/png";
  }
  if (detectedType === "jpeg") {
    return (
      (ext === ".jpg" || ext === ".jpeg") &&
      (mime === "image/jpeg" || mime === "image/jpg")
    );
  }
  return false;
};

const removeUploadedFileByUrl = async (rawUrl) => {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return;
  let pathname = rawUrl.trim();
  if (/^https?:\/\//i.test(pathname)) {
    try {
      pathname = new URL(pathname).pathname;
    } catch {
      return;
    }
  }
  if (!pathname.startsWith("/uploads/")) return;

  const baseName = path.basename(pathname);
  if (
    pathname !== `/uploads/${baseName}` ||
    !SAFE_UPLOAD_FILENAME_REGEX.test(baseName)
  ) {
    return;
  }

  const uploadsDir = getUploadsDir();
  const resolvedPath = path.resolve(uploadsDir, baseName);
  if (!resolvedPath.startsWith(`${uploadsDir}${path.sep}`)) {
    return;
  }

  await removeFileSafely(resolvedPath);
};

const cleanupUploadedFileArtifact = async (file) => {
  if (!file) return;
  if (file.path) {
    await removeFileSafely(file.path);
  }
  if (file.buffer) {
    file.buffer = null;
  }
};

// Express wrapper converting Multer/content errors into clean HTTP 400 responses
const handleImageUpload = (req, res, next) => {
  const driver = getEffectiveStorageDriver();
  const activeUpload = driver === "cloudinary" ? memoryUpload : upload;

  let clientAborted = false;
  const onAborted = () => {
    clientAborted = true;
    cleanupUploadedFileArtifact(req.file);
  };
  req.on("aborted", onAborted);

  activeUpload.single("image")(req, res, async (err) => {
    req.off("aborted", onAborted);

    if (clientAborted) {
      await cleanupUploadedFileArtifact(req.file);
      if (!res.headersSent) {
        return res.status(400).json({ message: "Upload request aborted" });
      }
      return;
    }

    if (err) {
      await cleanupUploadedFileArtifact(req.file);
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
          message: "Image file size must not exceed 2 MB",
        });
      }
      if (err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE") {
        return res.status(400).json({
          message: "Please upload a single image using field 'image'",
        });
      }
      if (err.code && err.code.startsWith("LIMIT_")) {
        return res.status(400).json({
          message: "Upload request exceeds allowed limits",
        });
      }
      return res.status(400).json({
        message:
          err.message === "Only .jpeg, .jpg and .png formats are allowed"
            ? err.message
            : "Invalid image upload",
      });
    }

    if (!req.file) {
      return next();
    }

    const contentCheck =
      driver === "cloudinary"
        ? detectValidImageBuffer(req.file.buffer)
        : await detectValidImageType(req.file.path);

    if (
      !contentCheck.valid ||
      !doesFileMetadataMatchDetected(req.file, contentCheck.detectedType)
    ) {
      await cleanupUploadedFileArtifact(req.file);
      return res.status(400).json({
        message: contentCheck.valid
          ? "Uploaded file content does not match its declared image extension or MIME type"
          : contentCheck.message,
      });
    }

    req.detectedImageType = contentCheck.detectedType;
    req.imageStorageDriver = driver;
    next();
  });
};

upload.handleImageUpload = handleImageUpload;
upload.MAX_IMAGE_FILE_SIZE_BYTES = MAX_IMAGE_FILE_SIZE_BYTES;
upload.SAFE_UPLOAD_FILENAME_REGEX = SAFE_UPLOAD_FILENAME_REGEX;
upload.removeUploadedFileByUrl = removeUploadedFileByUrl;
upload.removeFileSafely = removeFileSafely;
upload.getUploadsDir = getUploadsDir;
upload.setUploadsDirForTest = setUploadsDirForTest;
upload.setImageStorageDriverForTest = setImageStorageDriverForTest;
upload.getEffectiveStorageDriver = getEffectiveStorageDriver;
upload.detectValidImageBuffer = detectValidImageBuffer;
upload.doesFileMetadataMatchDetected = doesFileMetadataMatchDetected;

module.exports = upload;
