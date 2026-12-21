const jwt = require("jsonwebtoken");
const User = require("../models/User");
const { parseObjectIdStrict } = require("../utils/ledgerHelpers");

const BEARER_HEADER_REGEX = /^Bearer\s+([^\s]+)$/i;

exports.protect = async (req, res, next) => {
  const authHeader = req.headers?.authorization;
  const match =
    typeof authHeader === "string" ? BEARER_HEADER_REGEX.exec(authHeader.trim()) : null;
  const token = match ? match[1] : null;

  if (!token) {
    return res.status(401).json({
      message: "Not authorized, no token",
    });
  }

  const secret = process.env.JWT_SECRET;
  if (typeof secret !== "string" || !secret.trim()) {
    return res.status(500).json({
      message: "Authentication service unavailable",
    });
  }

  try {
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    const userObjectId = parseObjectIdStrict(decoded?.id);
    if (!userObjectId) {
      return res.status(401).json({
        message: "Not authorized, token failed",
      });
    }

    const user = await User.findById(userObjectId).select("-password");

    if (!user) {
      return res.status(401).json({
        message: "Not authorized, user not found",
      });
    }

    const currentTokenVersion =
      Number.isInteger(user.tokenVersion) && user.tokenVersion >= 0
        ? user.tokenVersion
        : 0;

    // Legacy JWTs without tokenVersion remain valid only while tokenVersion === 0
    if (decoded.tokenVersion === undefined) {
      if (currentTokenVersion !== 0) {
        return res.status(401).json({
          message: "Not authorized, token failed",
        });
      }
    } else if (
      !Number.isInteger(decoded.tokenVersion) ||
      decoded.tokenVersion !== currentTokenVersion
    ) {
      return res.status(401).json({
        message: "Not authorized, token failed",
      });
    }

    req.user = user;
    next();
  } catch {
    return res.status(401).json({
      message: "Not authorized, token failed",
    });
  }
};
