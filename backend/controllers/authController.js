const mongoose = require("mongoose");
const User = require("../models/User");
const jwt = require("jsonwebtoken");
const uploadMiddleware = require("../middleware/uploadMiddleware");
const uploadClaimService = require("../services/uploadClaimService");

const { removeUploadedFileByUrl } = uploadMiddleware;

// Consistent supported currency allowlist
const SUPPORTED_CURRENCIES = [
  "USD",
  "INR",
  "EUR",
  "GBP",
  "CAD",
  "AUD",
  "JPY",
  "AED",
  "SGD",
  "CHF",
];

const MAX_FULL_NAME_LENGTH = 100;
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_IMAGE_URL_LENGTH = 2048;
const MAX_DATA_IMAGE_URL_LENGTH = 4096;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_DATA_IMAGE_REGEX =
  /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeTokenVersion = (rawVersion) =>
  Number.isInteger(rawVersion) && rawVersion >= 0 ? rawVersion : 0;

// Generate JWT token with explicit HS256 algorithm and tokenVersion claim
const generateToken = (id, tokenVersion = 0) => {
  const secret = process.env.JWT_SECRET;
  if (typeof secret !== "string" || !secret.trim()) {
    throw new Error("JWT_SECRET is not configured");
  }
  return jwt.sign(
    { id, tokenVersion: normalizeTokenVersion(tokenVersion) },
    secret,
    { algorithm: "HS256", expiresIn: "1h" }
  );
};

// Sanitize user document so password hash and internal tokenVersion never leak
const toSafeUser = (user) => ({
  _id: user._id,
  fullName: user.fullName,
  email: user.email,
  profileImageUrl: user.profileImageUrl ?? null,
  currency: user.currency || "USD",
});

// Validate profileImageUrl safely (accept null/empty, /uploads/*, http(s), or bounded raster data image)
const validateProfileImageUrl = (rawValue) => {
  if (rawValue === null) {
    return { valid: true, value: null };
  }
  if (typeof rawValue !== "string") {
    return {
      valid: false,
      message: "Profile image URL must be a valid string or null",
    };
  }

  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { valid: true, value: null };
  }

  if (trimmed.startsWith("/uploads/")) {
    const filenameSegment = trimmed.slice("/uploads/".length);
    if (
      trimmed.length > MAX_IMAGE_URL_LENGTH ||
      !filenameSegment ||
      filenameSegment.includes("/") ||
      trimmed.includes("..") ||
      trimmed.includes("\\") ||
      /[\s\u0000-\u001f]/.test(trimmed)
    ) {
      return { valid: false, message: "Invalid profile image path" };
    }
    return { valid: true, value: trimmed };
  }

  if (/^data:/i.test(trimmed)) {
    if (trimmed.length > MAX_DATA_IMAGE_URL_LENGTH) {
      return {
        valid: false,
        message: "Inline profile image data URL exceeds maximum allowed size",
      };
    }
    if (!SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
      return {
        valid: false,
        message: "Unsupported or unsafe inline image data format",
      };
    }
    return { valid: true, value: trimmed };
  }

  if (trimmed.length > MAX_IMAGE_URL_LENGTH) {
    return {
      valid: false,
      message: "Profile image URL exceeds maximum length",
    };
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return {
        valid: false,
        message: "Profile image URL must use http, https, or /uploads/",
      };
    }
    return { valid: true, value: trimmed };
  } catch {
    return {
      valid: false,
      message: "Profile image URL must be a valid http(s) URL or /uploads/ path",
    };
  }
};

const createAuthHttpError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const getAllowedCustomHostsFromEnv = () => {
  const raw = process.env.CLOUDINARY_ALLOWED_CUSTOM_HOSTS;
  if (typeof raw !== "string" || !raw.trim()) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
};

const isBlockedCloudinaryDirectUrl = (sanitizedUrl) => {
  if (!sanitizedUrl) return false;
  const parsed = uploadClaimService.parseLegacyCloudinaryProfileUrl(
    sanitizedUrl,
    process.env.CLOUDINARY_CLOUD_NAME,
    getAllowedCustomHostsFromEnv()
  );
  if (parsed.classification === "cloudinary_managed") {
    return true;
  }
  const activeDriver = uploadMiddleware.getEffectiveStorageDriver();
  if (activeDriver === "cloudinary" && parsed.classification === "legacy_unclassified") {
    return true;
  }
  return false;
};

// Register User
exports.registerUser = async (req, res) => {
  const {
    fullName,
    email,
    password,
    profileImageUrl,
    uploadClaimToken,
    currency,
  } = req.body || {};

  // Validation: Check for missing non-empty string fields
  if (
    typeof fullName !== "string" ||
    !fullName.trim() ||
    typeof email !== "string" ||
    !email.trim() ||
    typeof password !== "string" ||
    !password
  ) {
    return res.status(400).json({
      message: "All fields are required",
    });
  }

  const trimmedFullName = fullName.trim();
  if (trimmedFullName.length > MAX_FULL_NAME_LENGTH) {
    return res.status(400).json({
      message: `Full name cannot exceed ${MAX_FULL_NAME_LENGTH} characters`,
    });
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (
    normalizedEmail.length > MAX_EMAIL_LENGTH ||
    !EMAIL_REGEX.test(normalizedEmail)
  ) {
    return res.status(400).json({
      message: "Please enter a valid email address",
    });
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
    });
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({
      message: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters`,
    });
  }

  // Validate currency if provided, otherwise default to USD
  let selectedCurrency = "USD";
  if (currency !== undefined && currency !== null && currency !== "") {
    if (
      typeof currency !== "string" ||
      !SUPPORTED_CURRENCIES.includes(currency.trim().toUpperCase())
    ) {
      return res.status(400).json({
        message: `Invalid or unsupported currency. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`,
      });
    }
    selectedCurrency = currency.trim().toUpperCase();
  }

  const hasClaimToken =
    typeof uploadClaimToken === "string" && uploadClaimToken.trim().length > 0;
  if (
    uploadClaimToken !== undefined &&
    uploadClaimToken !== null &&
    typeof uploadClaimToken !== "string"
  ) {
    return res.status(400).json({ message: "Invalid upload claim token" });
  }

  let sanitizedImageUrl = null;
  if (profileImageUrl !== undefined) {
    const imageCheck = validateProfileImageUrl(profileImageUrl);
    if (!imageCheck.valid) {
      return res.status(400).json({ message: imageCheck.message });
    }
    sanitizedImageUrl = imageCheck.value;
  }

  const activeDriver = uploadMiddleware.getEffectiveStorageDriver();
  if (!hasClaimToken) {
    if (isBlockedCloudinaryDirectUrl(sanitizedImageUrl)) {
      return res.status(403).json({
        message: "Profile image upload claim token is required",
      });
    }
    if (activeDriver === "cloudinary" && sanitizedImageUrl !== null) {
      return res.status(403).json({
        message: "Profile image upload claim token is required",
      });
    }
  }

  try {
    if (hasClaimToken) {
      const session = await mongoose.startSession();
      let createdUser = null;
      const preAllocatedUserId = new mongoose.Types.ObjectId();

      try {
        await session.withTransaction(async () => {
          const existingUser = await User.findOne(
            {
              email: { $regex: `^${escapeRegex(normalizedEmail)}$`, $options: "i" },
            },
            null,
            { session }
          );

          if (existingUser) {
            throw createAuthHttpError(409, "Email already in use");
          }

          const consumed = await uploadClaimService.consumeUploadClaimInTransaction({
            rawToken: uploadClaimToken.trim(),
            expectedPurpose: "signup",
            expectedUserId: null,
            targetUserId: preAllocatedUserId,
            submittedImageUrl: sanitizedImageUrl,
            session,
          });

          const createdDocs = await User.create(
            [
              {
                _id: preAllocatedUserId,
                fullName: trimmedFullName,
                email: normalizedEmail,
                password,
                profileImageUrl: consumed.imageUrl,
                profileImagePublicId: consumed.publicId,
                profileImageAssetSource: "cloudinary_managed",
                currency: selectedCurrency,
              },
            ],
            { session }
          );
          createdUser = Array.isArray(createdDocs) ? createdDocs[0] : createdDocs;
        }, uploadClaimService.DURABLE_TX_OPTIONS);
      } finally {
        await session.endSession();
      }

      return res.status(201).json({
        id: createdUser._id,
        user: toSafeUser(createdUser),
        token: generateToken(createdUser._id, createdUser.tokenVersion),
      });
    }

    // Legacy / no-image registration path (preserves existing tests & non-image signups)
    const existingUser = await User.findOne({
      email: { $regex: `^${escapeRegex(normalizedEmail)}$`, $options: "i" },
    });

    if (existingUser) {
      return res.status(409).json({
        message: "Email already in use",
      });
    }

    const legacyParsed = sanitizedImageUrl
      ? uploadClaimService.parseLegacyCloudinaryProfileUrl(
          sanitizedImageUrl,
          process.env.CLOUDINARY_CLOUD_NAME,
          getAllowedCustomHostsFromEnv()
        )
      : { classification: null };

    const user = await User.create({
      fullName: trimmedFullName,
      email: normalizedEmail,
      password,
      profileImageUrl: sanitizedImageUrl,
      profileImagePublicId: null,
      profileImageAssetSource: legacyParsed.classification,
      currency: selectedCurrency,
    });

    return res.status(201).json({
      id: user._id,
      user: toSafeUser(user),
      token: generateToken(user._id, user.tokenVersion),
    });
  } catch (err) {
    if (err && err.status && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ message: err.message });
    }
    if (err && err.code === 11000) {
      return res.status(409).json({
        message: "Email already in use",
      });
    }
    console.error("Register user error:", err?.message || "Unknown error");
    return res.status(500).json({
      message: "Error registering user",
    });
  }
};

// Login User
exports.loginUser = async (req, res) => {
  const { email, password } = req.body || {};

  // Validate non-empty string email and password
  if (
    typeof email !== "string" ||
    !email.trim() ||
    typeof password !== "string" ||
    !password
  ) {
    return res.status(400).json({
      message: "Email and password are required",
    });
  }

  try {
    const trimmedInput = email.trim();
    const normalizedEmail = trimmedInput.toLowerCase();

    // 1. Exact lookup
    let user = await User.findOne({ email: trimmedInput });

    // 2. Lowercase lookup
    if (!user && normalizedEmail !== trimmedInput) {
      user = await User.findOne({ email: normalizedEmail });
    }

    // 3. Unambiguous case-insensitive fallback for legacy mixed-case accounts
    if (!user) {
      const escapedEmail = `^${escapeRegex(normalizedEmail)}$`;
      const matches = await User.find({
        email: { $regex: escapedEmail, $options: "i" },
      }).limit(2);

      if (Array.isArray(matches) && matches.length === 1) {
        user = matches[0];
      }
    }

    if (!user) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    // Compare password
    const isMatch = await user.comparePassword(password);

    if (!isMatch) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    // Login successful
    res.status(200).json({
      id: user._id,
      user: toSafeUser(user),
      token: generateToken(user._id, user.tokenVersion),
    });
  } catch (err) {
    console.error("Login error:", err?.message || "Unknown error");
    res.status(500).json({
      message: "Error logging in",
    });
  }
};

// Get User Info
exports.getUserInfo = async (req, res) => {
  try {
    const user = await User.findById(req.user.id || req.user._id).select(
      "-password -tokenVersion"
    );

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const userObj = user.toObject ? user.toObject() : { ...user };
    delete userObj.password;
    delete userObj.tokenVersion;
    userObj.currency = userObj.currency || "USD";

    res.status(200).json(userObj);
  } catch (err) {
    console.error("Get user info error:", err?.message || "Unknown error");
    res.status(500).json({
      message: "Error getting user info",
    });
  }
};

// Update User Profile (fullName, profileImageUrl/uploadClaimToken, currency only)
exports.updateUserProfile = async (req, res) => {
  try {
    const authUserId = req.user.id || req.user._id;
    const {
      fullName,
      profileImageUrl,
      uploadClaimToken,
      currency,
    } = req.body || {};

    let nextFullName;
    if (fullName !== undefined) {
      if (typeof fullName !== "string" || !fullName.trim()) {
        return res.status(400).json({
          message: "Full name cannot be empty",
        });
      }
      const trimmedName = fullName.trim();
      if (trimmedName.length > MAX_FULL_NAME_LENGTH) {
        return res.status(400).json({
          message: `Full name cannot exceed ${MAX_FULL_NAME_LENGTH} characters`,
        });
      }
      nextFullName = trimmedName;
    }

    let nextCurrency;
    if (currency !== undefined) {
      if (
        typeof currency !== "string" ||
        !SUPPORTED_CURRENCIES.includes(currency.trim().toUpperCase())
      ) {
        return res.status(400).json({
          message: `Invalid or unsupported currency. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`,
        });
      }
      nextCurrency = currency.trim().toUpperCase();
    }

    const hasClaimToken =
      typeof uploadClaimToken === "string" && uploadClaimToken.trim().length > 0;
    if (
      uploadClaimToken !== undefined &&
      uploadClaimToken !== null &&
      typeof uploadClaimToken !== "string"
    ) {
      return res.status(400).json({ message: "Invalid upload claim token" });
    }

    let sanitizedRequestedUrl;
    if (profileImageUrl !== undefined) {
      const imageCheck = validateProfileImageUrl(profileImageUrl);
      if (!imageCheck.valid) {
        return res.status(400).json({
          message: imageCheck.message,
        });
      }
      sanitizedRequestedUrl = imageCheck.value;
    }

    const initialUser = await User.findById(authUserId);
    if (!initialUser) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const initialOldPublicId = initialUser.profileImagePublicId || null;
    const initialOldUrl = initialUser.profileImageUrl ?? null;
    const activeDriver = uploadMiddleware.getEffectiveStorageDriver();

    const imageChangedWithoutClear =
      profileImageUrl !== undefined &&
      sanitizedRequestedUrl !== null &&
      sanitizedRequestedUrl !== initialOldUrl;

    if (!hasClaimToken && imageChangedWithoutClear) {
      if (isBlockedCloudinaryDirectUrl(sanitizedRequestedUrl)) {
        return res.status(403).json({
          message: "Profile image upload claim token is required",
        });
      }
      if (activeDriver === "cloudinary") {
        return res.status(403).json({
          message: "Profile image upload claim token is required",
        });
      }
    }

    const isChangingImage =
      hasClaimToken ||
      (profileImageUrl !== undefined && sanitizedRequestedUrl !== initialOldUrl);
    const needsTransaction =
      hasClaimToken ||
      (isChangingImage && Boolean(initialOldPublicId)) ||
      (isChangingImage &&
        activeDriver === "cloudinary" &&
        Boolean(initialOldUrl && initialOldUrl.startsWith("/uploads/")));

    if (needsTransaction) {
      const session = await mongoose.startSession();
      let updatedUser = null;

      try {
        await session.withTransaction(async () => {
          const currentUser = await User.findById(authUserId, null, { session });
          if (!currentUser) {
            throw createAuthHttpError(404, "User not found");
          }

          const oldPublicId = currentUser.profileImagePublicId || null;
          const oldImageUrl = currentUser.profileImageUrl ?? null;
          const oldAssetSource = currentUser.profileImageAssetSource ?? null;

          const updateSet = {};
          if (nextFullName !== undefined) {
            updateSet.fullName = nextFullName;
          }
          if (nextCurrency !== undefined) {
            updateSet.currency = nextCurrency;
          }

          let nextPublicId = oldPublicId;
          let nextImageUrl = oldImageUrl;
          let nextAssetSource = oldAssetSource;

          if (hasClaimToken) {
            const consumed =
              await uploadClaimService.consumeUploadClaimInTransaction({
                rawToken: uploadClaimToken.trim(),
                expectedPurpose: "profile_update",
                expectedUserId: currentUser._id,
                targetUserId: currentUser._id,
                submittedImageUrl: sanitizedRequestedUrl,
                session,
              });
            nextImageUrl = consumed.imageUrl;
            nextPublicId = consumed.publicId;
            nextAssetSource = "cloudinary_managed";
          } else if (profileImageUrl !== undefined) {
            if (sanitizedRequestedUrl === null) {
              nextImageUrl = null;
              nextPublicId = null;
              nextAssetSource = null;
            } else if (sanitizedRequestedUrl !== oldImageUrl) {
              const legacyParsed =
                uploadClaimService.parseLegacyCloudinaryProfileUrl(
                  sanitizedRequestedUrl,
                  process.env.CLOUDINARY_CLOUD_NAME,
                  getAllowedCustomHostsFromEnv()
                );
              nextImageUrl = sanitizedRequestedUrl;
              nextPublicId = null;
              nextAssetSource = legacyParsed.classification;
            }
          }

          updateSet.profileImageUrl = nextImageUrl;
          updateSet.profileImagePublicId = nextPublicId;
          updateSet.profileImageAssetSource = nextAssetSource;

          const casUpdated = await User.findOneAndUpdate(
            {
              _id: currentUser._id,
              profileImagePublicId: oldPublicId,
              profileImageUrl: oldImageUrl,
            },
            { $set: updateSet },
            { session, returnDocument: "after" }
          );

          if (!casUpdated) {
            throw createAuthHttpError(
              409,
              "Profile was updated concurrently. Please refresh and try again."
            );
          }

          const shouldQueuePreviousAsset =
            (oldPublicId && oldPublicId !== nextPublicId) ||
            (oldImageUrl &&
              oldImageUrl.startsWith("/uploads/") &&
              oldImageUrl !== nextImageUrl);

          if (shouldQueuePreviousAsset) {
            await uploadClaimService.releasePreviousAssetInTransaction({
              oldPublicId,
              oldImageUrl,
              userId: currentUser._id,
              reason:
                nextImageUrl === null
                  ? "cleared_user_avatar"
                  : "replaced_user_avatar",
              session,
            });
          }

          updatedUser = casUpdated;
        }, uploadClaimService.DURABLE_TX_OPTIONS);
      } finally {
        await session.endSession();
      }

      return res.status(200).json({
        message: "Profile updated successfully",
        user: toSafeUser(updatedUser),
      });
    }

    // Legacy local non-transactional path (preserves existing offline unit tests)
    if (nextFullName !== undefined) {
      initialUser.fullName = nextFullName;
    }
    if (profileImageUrl !== undefined) {
      initialUser.profileImageUrl = sanitizedRequestedUrl;
      if (sanitizedRequestedUrl === null) {
        initialUser.profileImagePublicId = null;
        initialUser.profileImageAssetSource = null;
      } else if (sanitizedRequestedUrl !== initialOldUrl) {
        const legacyParsed = uploadClaimService.parseLegacyCloudinaryProfileUrl(
          sanitizedRequestedUrl,
          process.env.CLOUDINARY_CLOUD_NAME,
          getAllowedCustomHostsFromEnv()
        );
        initialUser.profileImagePublicId = null;
        initialUser.profileImageAssetSource = legacyParsed.classification;
      }
    }
    if (nextCurrency !== undefined) {
      initialUser.currency = nextCurrency;
    }

    await initialUser.save();

    if (
      activeDriver === "local" &&
      profileImageUrl !== undefined &&
      initialOldUrl &&
      initialOldUrl !== initialUser.profileImageUrl
    ) {
      await removeUploadedFileByUrl(initialOldUrl);
    }

    return res.status(200).json({
      message: "Profile updated successfully",
      user: toSafeUser(initialUser),
    });
  } catch (err) {
    if (err && err.status && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({
        message: err.message,
      });
    }
    console.error("Update profile error:", err?.message || "Unknown error");
    return res.status(500).json({
      message: "Error updating profile",
    });
  }
};

// Change Password (authenticated + currentPassword + tokenVersion rotation)
exports.changePassword = async (req, res) => {
  const { currentPassword, newPassword, confirmPassword } = req.body || {};

  if (typeof currentPassword !== "string" || !currentPassword) {
    return res.status(400).json({
      message: "Current password is required",
    });
  }

  if (
    typeof newPassword !== "string" ||
    newPassword.length < MIN_PASSWORD_LENGTH
  ) {
    return res.status(400).json({
      message: `New password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
    });
  }

  if (newPassword.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({
      message: `New password cannot exceed ${MAX_PASSWORD_LENGTH} characters`,
    });
  }

  if (confirmPassword !== undefined) {
    if (typeof confirmPassword !== "string" || confirmPassword !== newPassword) {
      return res.status(400).json({
        message: "New password and confirmation do not match",
      });
    }
  }

  try {
    const user = await User.findById(req.user.id || req.user._id);

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const isCurrentValid = await user.comparePassword(currentPassword);
    if (!isCurrentValid) {
      return res.status(401).json({
        message: "Current password is incorrect",
      });
    }

    if (newPassword === currentPassword) {
      return res.status(400).json({
        message: "New password must be different from your current password",
      });
    }

    // Rely on UserSchema pre("save") hook to hash password exactly once
    user.password = newPassword;
    user.tokenVersion = normalizeTokenVersion(user.tokenVersion) + 1;
    await user.save();

    const freshToken = generateToken(user._id, user.tokenVersion);

    res.status(200).json({
      message: "Password updated successfully",
      token: freshToken,
      user: toSafeUser(user),
    });
  } catch (err) {
    console.error("Change password error:", err?.message || "Unknown error");
    res.status(500).json({
      message: "Error changing password",
    });
  }
};

// Change Email (authenticated + currentPassword + explicit local-mode confirmation; unverified)
exports.changeEmail = async (req, res) => {
  const { currentPassword, newEmail, confirmEmailChange } = req.body || {};

  if (confirmEmailChange !== true) {
    return res.status(400).json({
      message:
        "Explicit confirmation (confirmEmailChange: true) is required to update email",
    });
  }

  if (typeof currentPassword !== "string" || !currentPassword) {
    return res.status(400).json({
      message: "Current password is required",
    });
  }

  if (typeof newEmail !== "string" || !newEmail.trim()) {
    return res.status(400).json({
      message: "A valid new email address is required",
    });
  }

  const normalizedEmail = newEmail.trim().toLowerCase();
  if (
    normalizedEmail.length > MAX_EMAIL_LENGTH ||
    !EMAIL_REGEX.test(normalizedEmail)
  ) {
    return res.status(400).json({
      message: "Please enter a valid email address",
    });
  }

  try {
    const user = await User.findById(req.user.id || req.user._id);

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const isCurrentValid = await user.comparePassword(currentPassword);
    if (!isCurrentValid) {
      return res.status(401).json({
        message: "Current password is incorrect",
      });
    }

    if (String(user.email || "").trim().toLowerCase() === normalizedEmail) {
      return res.status(400).json({
        message: "New email address must be different from your current email",
      });
    }

    const existingUser = await User.findOne({
      email: { $regex: `^${escapeRegex(normalizedEmail)}$`, $options: "i" },
    });

    if (existingUser && String(existingUser._id) !== String(user._id)) {
      return res.status(409).json({
        message: "Email address is already in use",
      });
    }

    user.email = normalizedEmail;
    user.tokenVersion = normalizeTokenVersion(user.tokenVersion) + 1;
    await user.save();

    const freshToken = generateToken(user._id, user.tokenVersion);

    res.status(200).json({
      message: "Email updated successfully (unverified)",
      emailVerified: false,
      token: freshToken,
      user: toSafeUser(user),
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({
        message: "Email address is already in use",
      });
    }
    console.error("Change email error:", err?.message || "Unknown error");
    res.status(500).json({
      message: "Error changing email",
    });
  }
};
