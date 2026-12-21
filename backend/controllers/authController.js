const User = require("../models/User");
const jwt = require("jsonwebtoken");
const { removeUploadedFileByUrl } = require("../middleware/uploadMiddleware");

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

// Register User
exports.registerUser = async (req, res) => {
  const { fullName, email, password, profileImageUrl, currency } =
    req.body || {};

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

  try {
    // Case-insensitive check protects against legacy mixed-case email collisions
    const existingUser = await User.findOne({
      email: { $regex: `^${escapeRegex(normalizedEmail)}$`, $options: "i" },
    });

    if (existingUser) {
      return res.status(409).json({
        message: "Email already in use",
      });
    }

    let sanitizedImageUrl = null;
    if (profileImageUrl !== undefined) {
      const imageCheck = validateProfileImageUrl(profileImageUrl);
      if (!imageCheck.valid) {
        return res.status(400).json({ message: imageCheck.message });
      }
      sanitizedImageUrl = imageCheck.value;
    }

    // Create the user with normalized lowercase email
    const user = await User.create({
      fullName: trimmedFullName,
      email: normalizedEmail,
      password,
      profileImageUrl: sanitizedImageUrl,
      currency: selectedCurrency,
    });

    res.status(201).json({
      id: user._id,
      user: toSafeUser(user),
      token: generateToken(user._id, user.tokenVersion),
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({
        message: "Email already in use",
      });
    }
    console.error("Register user error:", err?.message || "Unknown error");
    res.status(500).json({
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

// Update User Profile (fullName, profileImageUrl, currency only)
exports.updateUserProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user.id || req.user._id);

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    const { fullName, profileImageUrl, currency } = req.body || {};

    // Validate and update fullName if provided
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
      user.fullName = trimmedName;
    }

    const previousImageUrl = user.profileImageUrl;

    // Validate and update profileImageUrl if provided
    if (profileImageUrl !== undefined) {
      const imageCheck = validateProfileImageUrl(profileImageUrl);
      if (!imageCheck.valid) {
        return res.status(400).json({
          message: imageCheck.message,
        });
      }
      user.profileImageUrl = imageCheck.value;
    }

    // Validate and update currency if provided
    if (currency !== undefined) {
      if (
        typeof currency !== "string" ||
        !SUPPORTED_CURRENCIES.includes(currency.trim().toUpperCase())
      ) {
        return res.status(400).json({
          message: `Invalid or unsupported currency. Supported currencies: ${SUPPORTED_CURRENCIES.join(", ")}`,
        });
      }
      user.currency = currency.trim().toUpperCase();
    }

    // Save updated user (pre-save hook will not rehash password since password was not modified)
    await user.save();

    if (
      profileImageUrl !== undefined &&
      previousImageUrl &&
      previousImageUrl !== user.profileImageUrl
    ) {
      await removeUploadedFileByUrl(previousImageUrl);
    }

    res.status(200).json({
      message: "Profile updated successfully",
      user: toSafeUser(user),
    });
  } catch (err) {
    console.error("Update profile error:", err?.message || "Unknown error");
    res.status(500).json({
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
