require("dotenv").config();

const connectDB = require("../config/db");
const { validateEnv } = require("../config/env");
const { createApp, ensureServerlessBackendReady } = require("../server");

const createServerlessHandler = ({
  env = process.env,
  connectFn = connectDB,
  ensureRecurringFn,
  isRecurringReadyFn,
  validateEnvFn = validateEnv,
  createAppFn = createApp,
} = {}) => {
  let cachedApp = null;

  return async (req, res) => {
    try {
      await ensureServerlessBackendReady({
        env,
        connectFn,
        ...(ensureRecurringFn ? { ensureRecurringFn } : {}),
        ...(isRecurringReadyFn ? { isRecurringReadyFn } : {}),
      });
    } catch (err) {
      console.error(
        "Serverless database init error:",
        err?.message || "Connection failed"
      );
      if (!res.headersSent) {
        res.statusCode = 503;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(
          JSON.stringify({
            status: "unavailable",
            database: "disconnected",
          })
        );
      }
      return undefined;
    }

    if (!cachedApp) {
      try {
        const envConfig = validateEnvFn(env);
        cachedApp = createAppFn(envConfig);
      } catch (err) {
        console.error(
          "Serverless startup config error:",
          err?.message || "Configuration failed"
        );
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ message: "Server configuration error" }));
        }
        return undefined;
      }
    }

    return cachedApp(req, res);
  };
};

const handler = createServerlessHandler();
handler.createServerlessHandler = createServerlessHandler;

module.exports = handler;
