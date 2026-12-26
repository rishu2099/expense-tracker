const express = require("express");
const { protect } = require("../middleware/authMiddleware");
const {
  createRateLimiter,
  ipAndUserKeyGenerator,
} = require("../middleware/rateLimitMiddleware");

const {
  registerUser,
  loginUser,
  getUserInfo,
  updateUserProfile,
  changePassword,
  changeEmail,
} = require("../controllers/authController.js");

const upload = require("../middleware/uploadMiddleware");
const imageStorageService = require("../services/imageStorageService");
const uploadClaimService = require("../services/uploadClaimService");

const router = express.Router();

const loginLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: "Too many login attempts. Please try again later.",
});

const registerLimiter = createRateLimiter({
  windowMs: 60 * 60 * 1000,
  max: 15,
  message: "Too many registration attempts. Please try again later.",
});

const sensitiveAuthLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: ipAndUserKeyGenerator,
  message: "Too many security update attempts. Please try again later.",
});

const publicUploadLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many image upload requests. Please try again later.",
});

const protectedUploadLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  keyGenerator: ipAndUserKeyGenerator,
  message: "Too many image upload requests. Please try again later.",
});

const handleUploadedImageResponse = async ({ req, res, purpose }) => {
  if (!req.file) {
    return res.status(400).json({ message: "No file uploaded" });
  }

  const driver = req.imageStorageDriver || upload.getEffectiveStorageDriver();

  if (driver === "cloudinary") {
    const ownerUserId =
      purpose === "profile_update" ? req.user?.id || req.user?._id : null;
    if (purpose === "profile_update" && !ownerUserId) {
      if (req.file?.buffer) req.file.buffer = null;
      return res.status(401).json({ message: "Not authorized" });
    }

    let pendingUpload = null;
    let publicId = null;
    let clientAborted = false;

    const onAborted = () => {
      clientAborted = true;
      if (pendingUpload && publicId) {
        uploadClaimService
          .markUploadIntentAborted({
            pendingUploadId: pendingUpload._id,
            publicId,
          })
          .catch(() => {});
      }
      if (req.file?.buffer) req.file.buffer = null;
    };

    req.on("aborted", onAborted);

    try {
      publicId = imageStorageService.generateManagedPublicId({
        purpose,
        userId: ownerUserId,
      });

      const createdIntent = await uploadClaimService.createUploadIntent({
        publicId,
        purpose,
        ownerUserId,
        storageDriver: "cloudinary",
      });
      pendingUpload = createdIntent.pendingUpload;

      if (clientAborted || (!req.complete && req.destroyed)) {
        await uploadClaimService
          .markUploadIntentAborted({
            pendingUploadId: pendingUpload._id,
            publicId,
          })
          .catch(() => {});
        if (!res.headersSent) {
          return res.status(400).json({ message: "Upload request aborted" });
        }
        return undefined;
      }

      const uploaded = await imageStorageService.uploadProfileImageBuffer({
        buffer: req.file.buffer,
        detectedType: req.detectedImageType,
        publicId,
      });

      if (clientAborted || (!req.complete && req.destroyed)) {
        await uploadClaimService
          .markUploadIntentAborted({
            pendingUploadId: pendingUpload._id,
            publicId,
          })
          .catch(() => {});
        if (!res.headersSent) {
          return res.status(400).json({ message: "Upload request aborted" });
        }
        return undefined;
      }

      const { uploadClaimToken } = await uploadClaimService.finalizePendingUpload({
        pendingUploadId: pendingUpload._id,
        publicId,
        imageUrl: uploaded.imageUrl,
      });

      return res.status(200).json({
        imageUrl: uploaded.imageUrl,
        uploadClaimToken,
      });
    } catch (err) {
      if (pendingUpload && publicId) {
        await uploadClaimService
          .markUploadIntentAborted({
            pendingUploadId: pendingUpload._id,
            publicId,
          })
          .catch(() => {});
      }
      const status =
        err?.status && err.status >= 400 && err.status < 600 ? err.status : 502;
      if (!res.headersSent) {
        return res.status(status).json({
          message: err?.message || "Failed to upload image",
        });
      }
      return undefined;
    } finally {
      req.off("aborted", onAborted);
      if (req.file?.buffer) {
        req.file.buffer = null;
      }
    }
  }

  const filename = String(req.file.filename || "");
  if (
    !upload.SAFE_UPLOAD_FILENAME_REGEX.test(filename) ||
    filename.includes("..") ||
    filename.includes("/") ||
    filename.includes("\\")
  ) {
    await upload.removeFileSafely(req.file.path);
    return res.status(400).json({ message: "Invalid image upload request" });
  }

  const localResult = imageStorageService.buildLocalUploadResult({ filename });
  // Always return a canonical relative upload path; never trust request Host/X-Forwarded-* headers
  return res.status(200).json({ imageUrl: localResult.imageUrl });
};

const sendSignupImageResponse = (req, res) =>
  handleUploadedImageResponse({ req, res, purpose: "signup" });

const sendProfileImageResponse = (req, res) =>
  handleUploadedImageResponse({ req, res, purpose: "profile_update" });

router.post("/register", registerLimiter, registerUser);

router.post("/login", loginLimiter, loginUser);

router.get("/getUser", protect, getUserInfo);

router.put("/update-profile", protect, updateUserProfile);

router.put("/change-password", protect, sensitiveAuthLimiter, changePassword);

router.put("/change-email", protect, sensitiveAuthLimiter, changeEmail);

// Public upload preserved for Signup flow (rate-limited)
router.post(
  "/upload-image",
  publicUploadLimiter,
  upload.handleImageUpload,
  sendSignupImageResponse
);

// Protected upload for authenticated Profile Settings (rate-limited)
router.post(
  "/upload-profile-image",
  protect,
  protectedUploadLimiter,
  upload.handleImageUpload,
  sendProfileImageResponse
);

router.limiters = {
  loginLimiter,
  registerLimiter,
  sensitiveAuthLimiter,
  publicUploadLimiter,
  protectedUploadLimiter,
};

module.exports = router;
