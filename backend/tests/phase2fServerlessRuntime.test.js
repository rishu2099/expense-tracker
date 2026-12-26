/**
 * Deployment Phase 2F — Vercel Serverless Runtime & MongoDB Caching Tests
 * Runs strictly offline with mocked Mongoose connection/readiness hooks.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const mongoose = require("mongoose");

const connectDB = require("../config/db");
const { createApp, ensureServerlessBackendReady } = require("../server");
const serverlessEntry = require("../api/index");

const TEST_JWT_SECRET =
  "phase2f-strong-test-jwt-secret-key-at-least-64-chars-long-value";

test("Phase 2F: connectDB uses serverless pool bounds, caches via globalThis, shares concurrent attempts, and retries failures", async (t) => {
  const origConnect = mongoose.connect;
  const origReadyStateDesc = Object.getOwnPropertyDescriptor(
    mongoose.connection,
    "readyState"
  );
  const origClose = mongoose.connection.close;

  let mockReadyState = 0;
  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => mockReadyState,
  });

  t.after(async () => {
    mongoose.connect = origConnect;
    mongoose.connection.close = origClose;
    if (origReadyStateDesc) {
      Object.defineProperty(mongoose.connection, "readyState", origReadyStateDesc);
    } else {
      delete mongoose.connection.readyState;
    }
    await connectDB.closeDB();
  });

  assert.equal(connectDB.SERVERLESS_POOL_OPTIONS.maxPoolSize, 5);
  assert.equal(connectDB.SERVERLESS_POOL_OPTIONS.minPoolSize, 0);

  let connectCalls = 0;
  let capturedOptions = null;
  let shouldFail = true;

  mongoose.connect = async (_uri, opts) => {
    connectCalls += 1;
    capturedOptions = opts;
    await new Promise((r) => setTimeout(r, 20));
    if (shouldFail) {
      throw new Error("Transient Atlas handshake failure");
    }
    mockReadyState = 1;
    return mongoose.connection;
  };
  mongoose.connection.close = async () => {
    mockReadyState = 0;
  };

  // 1. Failed connection attempt clears promise so retry is possible
  await assert.rejects(
    () => connectDB("mongodb+srv://cluster/testdb"),
    /Transient Atlas handshake failure/
  );
  assert.equal(connectCalls, 1);
  assert.equal(globalThis.__expenseTrackerMongooseCache.promise, null);

  // 2. Concurrent cold-start calls share one connection attempt
  shouldFail = false;
  const [c1, c2, c3] = await Promise.all([
    connectDB("mongodb+srv://cluster/testdb"),
    connectDB("mongodb+srv://cluster/testdb"),
    connectDB("mongodb+srv://cluster/testdb"),
  ]);
  assert.equal(connectCalls, 2);
  assert.equal(capturedOptions.maxPoolSize, 5);
  assert.equal(capturedOptions.minPoolSize, 0);
  assert.equal(c1, mongoose.connection);
  assert.equal(c2, mongoose.connection);
  assert.equal(c3, mongoose.connection);
  assert.equal(globalThis.__expenseTrackerMongooseCache.conn, mongoose.connection);

  // 3. Warm invocations reuse cached connected state without calling mongoose.connect again
  await connectDB("mongodb+srv://cluster/testdb");
  await connectDB("mongodb+srv://cluster/testdb");
  assert.equal(connectCalls, 2);
});

test("Phase 2F: ensureServerlessBackendReady deduplicates recurring index init, retries failures, and skips when warm", async () => {
  let connectCount = 0;
  let initCalls = 0;
  let recurringReadyState = false;
  let shouldFailInit = true;

  const mockConnect = async () => {
    connectCount += 1;
  };
  const mockEnsureRecurring = async () => {
    initCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    if (shouldFailInit) {
      recurringReadyState = false;
      throw new Error("Temporary index check failure");
    }
    recurringReadyState = true;
    return { ready: true };
  };
  const isReadyFn = () => recurringReadyState;

  // 1. Concurrent calls share one failing init without poisoning future retries
  const [r1, r2] = await Promise.all([
    ensureServerlessBackendReady({
      env: { MONGO_URI: "mongodb+srv://cluster/db" },
      connectFn: mockConnect,
      ensureRecurringFn: mockEnsureRecurring,
      isRecurringReadyFn: isReadyFn,
    }),
    ensureServerlessBackendReady({
      env: { MONGO_URI: "mongodb+srv://cluster/db" },
      connectFn: mockConnect,
      ensureRecurringFn: mockEnsureRecurring,
      isRecurringReadyFn: isReadyFn,
    }),
  ]);
  assert.equal(connectCount, 2);
  assert.equal(initCalls, 1);
  assert.deepEqual(r1, { connected: true, recurringReady: false });
  assert.deepEqual(r2, { connected: true, recurringReady: false });

  // 2. Subsequent invocation retries index init cleanly and succeeds
  shouldFailInit = false;
  const r3 = await ensureServerlessBackendReady({
    env: { MONGO_URI: "mongodb+srv://cluster/db" },
    connectFn: mockConnect,
    ensureRecurringFn: mockEnsureRecurring,
    isRecurringReadyFn: isReadyFn,
  });
  assert.equal(initCalls, 2);
  assert.deepEqual(r3, { connected: true, recurringReady: true });

  // 3. Warm invocations skip recurring index initialization completely
  await ensureServerlessBackendReady({
    env: { MONGO_URI: "mongodb+srv://cluster/db" },
    connectFn: mockConnect,
    ensureRecurringFn: mockEnsureRecurring,
    isRecurringReadyFn: isReadyFn,
  });
  assert.equal(initCalls, 2);
});

test("Phase 2F: Serverless handler awaits DB + index readiness before serving /health and caches Express app", async (t) => {
  const origReadyStateDesc = Object.getOwnPropertyDescriptor(
    mongoose.connection,
    "readyState"
  );
  let dbConnected = false;
  let recurringInitCount = 0;
  let appCreateCount = 0;
  let recurringIsReady = false;

  Object.defineProperty(mongoose.connection, "readyState", {
    configurable: true,
    get: () => (dbConnected ? 1 : 0),
  });
  t.after(() => {
    if (origReadyStateDesc) {
      Object.defineProperty(mongoose.connection, "readyState", origReadyStateDesc);
    } else {
      delete mongoose.connection.readyState;
    }
  });

  // Case A: DB connection fails -> 503 unavailable without crashing
  const failHandler = serverlessEntry.createServerlessHandler({
    env: {
      NODE_ENV: "development",
      MONGO_URI: "mongodb+srv://cluster/db",
      JWT_SECRET: TEST_JWT_SECRET,
    },
    connectFn: async () => {
      dbConnected = false;
      throw new Error("DB unreachable");
    },
    ensureRecurringFn: async () => {
      recurringInitCount += 1;
    },
    isRecurringReadyFn: () => recurringIsReady,
  });

  const failServer = http.createServer(failHandler);
  await new Promise((resolve) => failServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = failServer.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), {
      status: "unavailable",
      database: "disconnected",
    });
    assert.equal(recurringInitCount, 0);
  } finally {
    await new Promise((resolve) => failServer.close(resolve));
  }

  // Case B: Cold start waits for connectDB + recurring init before routing & caches app across warm calls
  const order = [];
  const okHandler = serverlessEntry.createServerlessHandler({
    env: {
      NODE_ENV: "development",
      MONGO_URI: "mongodb+srv://cluster/db",
      JWT_SECRET: TEST_JWT_SECRET,
    },
    connectFn: async () => {
      order.push("db");
      await new Promise((r) => setTimeout(r, 15));
      dbConnected = true;
    },
    ensureRecurringFn: async () => {
      order.push("recurring");
      recurringInitCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      recurringIsReady = true;
    },
    isRecurringReadyFn: () => recurringIsReady,
    createAppFn: (cfg) => {
      appCreateCount += 1;
      return createApp(cfg);
    },
  });

  const okServer = http.createServer(okHandler);
  await new Promise((resolve) => okServer.listen(0, "127.0.0.1", resolve));
  try {
    const port = okServer.address().port;
    const [r1, r2] = await Promise.all([
      fetch(`http://127.0.0.1:${port}/health`),
      fetch(`http://127.0.0.1:${port}/health`),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.deepEqual(order.slice(0, 3), ["db", "db", "recurring"]);
    assert.equal(recurringInitCount, 1);

    // Warm third call reuses cached app and skips recurring init
    const r3 = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(r3.status, 200);
    assert.equal(recurringInitCount, 1);
    assert.equal(appCreateCount, 1);
  } finally {
    await new Promise((resolve) => okServer.close(resolve));
  }
});

test("Phase 2F: Vercel JSON configurations are valid and route API, cron, and SPA properly", () => {
  const backendVercel = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, "../vercel.json"), "utf8")
  );
  assert.deepEqual(backendVercel.rewrites, [
    { source: "/(.*)", destination: "/api/index.js" },
  ]);
  assert.deepEqual(backendVercel.crons, [
    { path: "/api/v1/internal/cron/maintenance", schedule: "0 2 * * *" },
  ]);

  const frontendVercel = JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, "../../frontend/expense-tracker/vercel.json"),
      "utf8"
    )
  );
  assert.deepEqual(frontendVercel.rewrites, [
    {
      source: "/((?!assets/|favicon\\.svg$|icons\\.svg$).*)",
      destination: "/index.html",
    },
  ]);
  const spaRewriteRx = new RegExp(`^${frontendVercel.rewrites[0].source}$`);
  assert.equal(spaRewriteRx.test("/assets/index.js"), false);
  assert.equal(spaRewriteRx.test("/favicon.svg"), false);
  assert.equal(spaRewriteRx.test("/icons.svg"), false);
  assert.equal(spaRewriteRx.test("/dashboard"), true);
  assert.equal(spaRewriteRx.test("/login"), true);
});
