const mongoose = require("mongoose");

let inFlightConnect = null;
let listenersAttached = false;

const attachConnectionListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on("error", (err) => {
    console.error("MongoDB connection error:", err?.message || "Unknown error");
  });

  mongoose.connection.on("disconnected", () => {
    console.warn("MongoDB disconnected");
  });
};

const connectDB = async (mongoUri = process.env.MONGO_URI) => {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (inFlightConnect) {
    return inFlightConnect;
  }

  const trimmedUri = typeof mongoUri === "string" ? mongoUri.trim() : "";
  if (!trimmedUri) {
    throw new Error("MONGO_URI is required to connect to MongoDB.");
  }

  attachConnectionListeners();

  inFlightConnect = mongoose
    .connect(trimmedUri, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 20,
      minPoolSize: 2,
      maxIdleTimeMS: 60000,
    })
    .then(() => {
      console.log("MongoDB connected");
      return mongoose.connection;
    })
    .catch((err) => {
      console.error("Error connecting to MongoDB:", err?.message || "Connection failed");
      throw err;
    })
    .finally(() => {
      inFlightConnect = null;
    });

  return inFlightConnect;
};

const closeDB = async () => {
  inFlightConnect = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close(false);
  }
};

const getDatabaseStatus = () => {
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    readyState,
  };
};

connectDB.closeDB = closeDB;
connectDB.getDatabaseStatus = getDatabaseStatus;

module.exports = connectDB;
