const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const UserSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
    },

    password: {
      type: String,
      required: true,
    },

    profileImageUrl: {
      type: String,
      default: null,
    },

    profileImagePublicId: {
      type: String,
      default: null,
      trim: true,
    },

    profileImageAssetSource: {
      type: String,
      enum: [
        "cloudinary_managed",
        "legacy_local",
        "legacy_external",
        "inline_data",
        "legacy_unclassified",
        null,
      ],
      default: null,
    },

    currency: {
      type: String,
      default: "USD",
      trim: true,
    },

    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  },
);

UserSchema.index({ profileImagePublicId: 1 }, { sparse: true });

// Hash password before saving
UserSchema.pre("save", async function () {
  if (!this.isModified("password")) return;

  this.password = await bcrypt.hash(this.password, 10);
});

// Compare passwords
UserSchema.methods.comparePassword = async function (candidatePassword) {
  return await bcrypt.compare(candidatePassword, this.password);
};

module.exports = mongoose.model("User", UserSchema);
