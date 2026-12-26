require("dotenv").config();

const express = require("express");
const cors = require("cors");
const fs = require("fs");
const path = require("path");

const connectDB = require("./config/db");
const { validateEnv } = require("./config/env");
const { securityHeadersMiddleware } = require("./middleware/securityHeadersMiddleware");
const authRoutes = require("./routes/authRoutes");
const incomeRoutes = require("./routes/incomeRoutes");
const expenseRoutes = require("./routes/expenseRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const aiRoutes = require("./routes/aiRoutes");
const budgetRoutes = require("./routes/budgetRoutes");
const recurringExpenseRoutes = require("./routes/recurringExpenseRoutes");
const cronRoutes = require("./routes/cronRoutes");
const {
  ensureRecurringIndexesReady,
  isRecurringReady,
} = require("./services/recurringExpenseService");

const RASTER_UPLOAD_EXTS = new Set([".png", ".jpg", ".jpeg"]);

const createCorsOriginValidator = (allowedOrigins) => {
  const allowSet = new Set(allowedOrigins || []);
  return (origin, callback) => {
    // Allow non-browser / same-server clients that do not transmit an Origin header
    if (!origin) {
      return callback(null, true);
    }
    if (allowSet.has(origin)) {
      return callback(null, true);
    }
    const err = new Error("Not allowed by CORS");
    err.status = 403;
    return callback(err);
  };
};

const createApp = (envConfig) => {
  const app = express();
  const resolvedConfig = envConfig || validateEnv(process.env);

  app.disable("x-powered-by");
  app.set("trust proxy", resolvedConfig.trustProxyHops);
  app.use(securityHeadersMiddleware(resolvedConfig.isProduction));

  app.use(
    cors({
      origin: createCorsOriginValidator(resolvedConfig.allowedOrigins),
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      allowedHeaders: ["Content-Type", "Authorization"],
      exposedHeaders: ["Content-Disposition"],
      credentials: false,
      optionsSuccessStatus: 204,
    })
  );

  app.use(express.json({ limit: "100kb" }));

  // Safe readiness/health check exposing zero internal details or credentials
  app.get("/health", (req, res) => {
    const dbStatus = connectDB.getDatabaseStatus();
    if (!dbStatus.connected) {
      return res.status(503).json({
        status: "unavailable",
        database: "disconnected",
      });
    }

    return res.status(200).json({
      status: "ok",
      database: "connected",
      recurring: isRecurringReady() ? "ready" : "degraded",
    });
  });

  app.use("/api/v1/auth", authRoutes);
  app.use("/api/v1/income", incomeRoutes);
  app.use("/api/v1/expense", expenseRoutes);
  app.use("/api/v1/dashboard", dashboardRoutes);
  app.use("/api/v1/ai", aiRoutes);
  app.use("/api/v1/budgets", budgetRoutes);
  app.use("/api/v1/recurring-expenses", recurringExpenseRoutes);
  app.use("/api/v1/internal/cron", cronRoutes);

  // Serve raster uploaded images safely; in cloudinary mode never assume persistent local uploads directory
  const uploadsDir = resolvedConfig?.uploadsDir || path.join(__dirname, "uploads");
  const staticUploads = express.static(uploadsDir, {
    dotfiles: "ignore",
    fallthrough: false,
    index: false,
    setHeaders: (res) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "public, max-age=86400");
    },
  });

  app.use("/uploads", (req, res, next) => {
    const ext = path.extname(String(req.path || "")).toLowerCase();
    if (!RASTER_UPLOAD_EXTS.has(ext)) {
      return res.status(404).json({ message: "Not found" });
    }
    if (
      resolvedConfig?.imageStorageDriver === "cloudinary" &&
      !fs.existsSync(uploadsDir)
    ) {
      return res.status(404).json({ message: "Not found" });
    }
    return staticUploads(req, res, (err) => {
      if (err) {
        return res.status(err.statusCode === 404 || err.code === "ENOENT" ? 404 : 400).json({
          message: "Not found",
        });
      }
      return next();
    });
  });

  // Safe JSON 404 fallback
  app.use((req, res) => {
    return res.status(404).json({ message: "Route not found" });
  });

  // Centralized error handler preventing internal stack or path disclosure
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.message === "Not allowed by CORS") {
      return res.status(403).json({ message: "Origin not allowed" });
    }
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
      return res.status(400).json({ message: "Invalid JSON request body" });
    }
    if (err && err.type === "entity.too.large") {
      return res.status(413).json({ message: "Request payload too large" });
    }
    console.error("Unhandled Express error:", err?.message || "Unknown error");
    return res.status(500).json({ message: "Server Error" });
  });

  return app;
};

const startServer = async () => {
  let server = null;
  let shuttingDown = false;

  const envConfig = validateEnv(process.env);
  console.log(
    `Starting backend (env=${envConfig.nodeEnv}, port=${envConfig.port}, allowedOrigins=${envConfig.allowedOrigins.length}, trustProxyHops=${envConfig.trustProxyHops}, aiConfigured=${envConfig.hasGeminiKey})`
  );

  try {
    await connectDB(process.env.MONGO_URI);

    try {
      await ensureRecurringIndexesReady();
    } catch (readinessError) {
      console.error(
        "Recurring expenses initialization error:",
        readinessError?.message || "Readiness check failed"
      );
    }

    const app = createApp(envConfig);
    server = app.listen(envConfig.port, () => {
      console.log(`Server running on port ${envConfig.port}`);
    });

    const shutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`Received ${signal}, shutting down gracefully...`);

      const forceTimer = setTimeout(() => {
        console.error("Forced shutdown after timeout");
        process.exit(1);
      }, 10000);
      if (typeof forceTimer.unref === "function") {
        forceTimer.unref();
      }

      try {
        if (server) {
          await new Promise((resolve) => server.close(resolve));
        }
        await connectDB.closeDB();
        clearTimeout(forceTimer);
        console.log("Graceful shutdown complete");
        process.exit(0);
      } catch (err) {
        clearTimeout(forceTimer);
        console.error("Error during shutdown:", err?.message || "Shutdown failure");
        process.exit(1);
      }
    };

    process.once("SIGINT", () => shutdown("SIGINT"));
    process.once("SIGTERM", () => shutdown("SIGTERM"));

    return { app, server, shutdown };
  } catch (error) {
    console.error("Server startup error:", error?.message || "Startup failure");
    process.exit(1);
  }
};

if (require.main === module) {
  startServer();
}

let inFlightServerlessRecurringInit = null;

/**
 * Connects MongoDB and lazily initializes recurring indexes once per warm
 * serverless container while deduplicating concurrent cold-start calls and
 * allowing safe retries if index initialization transiently fails.
 */
const ensureServerlessBackendReady = async ({
  env = process.env,
  connectFn = connectDB,
  ensureRecurringFn = ensureRecurringIndexesReady,
  isRecurringReadyFn = isRecurringReady,
} = {}) => {
  await connectFn(env.MONGO_URI);

  if (isRecurringReadyFn()) {
    return { connected: true, recurringReady: true };
  }

  if (!inFlightServerlessRecurringInit) {
    inFlightServerlessRecurringInit = Promise.resolve()
      .then(() => ensureRecurringFn())
      .catch((readinessError) => {
        console.error(
          "Recurring expenses initialization error:",
          readinessError?.message || "Readiness check failed"
        );
        return { ready: false };
      })
      .finally(() => {
        inFlightServerlessRecurringInit = null;
      });
  }

  await inFlightServerlessRecurringInit;
  return { connected: true, recurringReady: Boolean(isRecurringReadyFn()) };
};

module.exports = {
  createApp,
  startServer,
  ensureServerlessBackendReady,
  createCorsOriginValidator,
};
