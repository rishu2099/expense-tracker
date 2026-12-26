const mongoose = require("mongoose");

const GLOBAL_CACHE_KEY = "__expenseTrackerMongooseCache";
const SERVERLESS_POOL_OPTIONS = {
  serverSelectionTimeoutMS: 5000,
  connectTimeoutMS: 10000,
  socketTimeoutMS: 45000,
  maxPoolSize: 5,
  minPoolSize: 0,
  maxIdleTimeMS: 30000,
};

const getConnectionCache = () => {
  if (!globalThis[GLOBAL_CACHE_KEY]) {
    globalThis[GLOBAL_CACHE_KEY] = {
      conn: null,
      promise: null,
      listenersAttached: false,
    };
  }
  return globalThis[GLOBAL_CACHE_KEY];
};

const attachConnectionListeners = () => {
  const cache = getConnectionCache();
  if (cache.listenersAttached) return;
  cache.listenersAttached = true;

  mongoose.connection.on("error", (err) => {
    console.error("MongoDB connection error:", err?.message || "Unknown error");
  });

  mongoose.connection.on("disconnected", () => {
    cache.conn = null;
    console.warn("MongoDB disconnected");
  });
};

const connectDB = async (mongoUri = process.env.MONGO_URI) => {
  const cache = getConnectionCache();

  if (mongoose.connection.readyState === 1) {
    cache.conn = mongoose.connection;
    return mongoose.connection;
  }

  if (cache.promise) {
    return cache.promise;
  }

  const trimmedUri = typeof mongoUri === "string" ? mongoUri.trim() : "";
  if (!trimmedUri) {
    throw new Error("MONGO_URI is required to connect to MongoDB.");
  }

  attachConnectionListeners();

  cache.promise = mongoose
    .connect(trimmedUri, SERVERLESS_POOL_OPTIONS)
    .then(() => {
      console.log("MongoDB connected");
      cache.conn = mongoose.connection;
      return mongoose.connection;
    })
    .catch((err) => {
      cache.conn = null;
      cache.promise = null;
      console.error("Error connecting to MongoDB:", err?.message || "Connection failed");
      throw err;
    })
    .finally(() => {
      cache.promise = null;
    });

  return cache.promise;
};

const closeDB = async () => {
  const cache = getConnectionCache();
  cache.promise = null;
  cache.conn = null;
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
connectDB.SERVERLESS_POOL_OPTIONS = SERVERLESS_POOL_OPTIONS;

module.exports = connectDB;
