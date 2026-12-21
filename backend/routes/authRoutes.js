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

const sendUploadedImageResponse = async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ message: "No file uploaded" });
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

  // Always return a canonical relative upload path; never trust request Host/X-Forwarded-* headers
  return res.status(200).json({ imageUrl: `/uploads/${filename}` });
};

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
  sendUploadedImageResponse
);

// Protected upload for authenticated Profile Settings (rate-limited)
router.post(
  "/upload-profile-image",
  protect,
  protectedUploadLimiter,
  upload.handleImageUpload,
  sendUploadedImageResponse
);

router.limiters = {
  loginLimiter,
  registerLimiter,
  sensitiveAuthLimiter,
  publicUploadLimiter,
  protectedUploadLimiter,
};

module.exports = router;
