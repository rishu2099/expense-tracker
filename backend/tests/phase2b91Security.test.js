/**
 * Phase 2B.9.1 Critical Backend Security & Data Isolation Tests
 * Runs strictly in-memory against mocked Mongoose models/stubs and an ephemeral
 * Express server (zero live MongoDB Atlas calls, zero shared disk writes).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const jwt = require("jsonwebtoken");
const { readSheet } = require("read-excel-file/node");
const { Types } = require("mongoose");
const {
  buildXlsxBuffer,
  EXPENSE_EXPORT_COLUMNS,
  INCOME_EXPORT_COLUMNS,
} = require("../utils/ledgerHelpers");

const User = require("../models/User");
const Income = require("../models/Income");
const Expense = require("../models/Expense");
const authRoutes = require("../routes/authRoutes");
const incomeRoutes = require("../routes/incomeRoutes");
const expenseRoutes = require("../routes/expenseRoutes");
const dashboardController = require("../controllers/dashboardController");
const aiController = require("../controllers/aiController");
const aiService = require("../services/aiService");
const recurringService = require("../services/recurringExpenseService");

const TEST_SECRET = "phase2b91-test-jwt-secret-key-only";

const buildTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", authRoutes);
  app.use("/api/v1/income", incomeRoutes);
  app.use("/api/v1/expense", expenseRoutes);
  return app;
};

const withServer = async (fn) => {
  const app = buildTestApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

const reqJson = async (baseUrl, method, urlPath, body, token = null) => {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, headers: res.headers, data };
};

const reqBinary = async (baseUrl, urlPath, token = null) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, { method: "GET", headers });
  const arrayBuf = await res.arrayBuffer();
  return {
    status: res.status,
    headers: res.headers,
    buffer: Buffer.from(arrayBuf),
  };
};

const setupUserAuthStub = (t, usersMap) => {
  const prevSecret = process.env.JWT_SECRET;
  const origFindById = User.findById;
  process.env.JWT_SECRET = TEST_SECRET;

  User.findById = (id) => {
    const user = usersMap.get(String(id)) || null;
    return {
      select: async () => user,
      then: (res, rej) => Promise.resolve(user).then(res, rej),
    };
  };

  t.after(() => {
    User.findById = origFindById;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  });

  return (user) =>
    jwt.sign(
      { id: String(user._id), tokenVersion: user.tokenVersion ?? 0 },
      TEST_SECRET,
      { expiresIn: "1h" }
    );
};

test("1. Income deletion enforces auth, ObjectId validation, and strict ownership scoping", async (t) => {
  const userA = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const userB = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const signFor = setupUserAuthStub(
    t,
    new Map([
      [String(userA._id), userA],
      [String(userB._id), userB],
    ])
  );
  const tokenA = signFor(userA);

  const incomeAId = new Types.ObjectId();
  const incomeBId = new Types.ObjectId();
  const incomes = [
    { _id: incomeAId, userId: userA._id, source: "Salary", amount: 3000, date: new Date("2026-12-01T00:00:00Z") },
    { _id: incomeBId, userId: userB._id, source: "Bonus", amount: 900, date: new Date("2026-12-02T00:00:00Z") },
  ];

  const origFindOneAndDelete = Income.findOneAndDelete;
  const origFindByIdAndDelete = Income.findByIdAndDelete;
  let queryFilters = [];
  let unsafeDeleteCalled = false;

  Income.findByIdAndDelete = async () => {
    unsafeDeleteCalled = true;
    throw new Error("findByIdAndDelete must never be called");
  };
  Income.findOneAndDelete = async (filter) => {
    queryFilters.push(filter);
    const idx = incomes.findIndex(
      (i) =>
        String(i._id) === String(filter._id) &&
        String(i.userId) === String(filter.userId)
    );
    if (idx === -1) return null;
    const [removed] = incomes.splice(idx, 1);
    return removed;
  };
  t.after(() => {
    Income.findOneAndDelete = origFindOneAndDelete;
    Income.findByIdAndDelete = origFindByIdAndDelete;
  });

  await withServer(async (baseUrl) => {
    // Unauthenticated blocked
    const noAuth = await reqJson(baseUrl, "DELETE", `/api/v1/income/${incomeAId}`);
    assert.equal(noAuth.status, 401);

    // Malformed ObjectIds rejected with 400 before DB query
    for (const badId of ["not-an-id", "123456789012"]) {
      const prevLen = queryFilters.length;
      const badRes = await reqJson(baseUrl, "DELETE", `/api/v1/income/${badId}`, undefined, tokenA);
      assert.equal(badRes.status, 400);
      assert.equal(queryFilters.length, prevLen);
    }

    // Cross-user IDOR blocked with 404; User B record remains untouched
    const crossRes = await reqJson(baseUrl, "DELETE", `/api/v1/income/${incomeBId}`, undefined, tokenA);
    assert.equal(crossRes.status, 404);
    assert.equal(crossRes.data.message, "Income not found");
    assert.equal(incomes.some((i) => String(i._id) === String(incomeBId)), true);

    // Non-existent valid ObjectId -> 404
    const missingId = new Types.ObjectId();
    const missingRes = await reqJson(baseUrl, "DELETE", `/api/v1/income/${missingId}`, undefined, tokenA);
    assert.equal(missingRes.status, 404);

    // Owner deletes own income -> 200 and only own record deleted
    const ownRes = await reqJson(baseUrl, "DELETE", `/api/v1/income/${incomeAId}`, undefined, tokenA);
    assert.equal(ownRes.status, 200);
    assert.equal(ownRes.data.message, "Income deleted successfully");
    assert.equal(incomes.length, 1);
    assert.equal(String(incomes[0]._id), String(incomeBId));
    assert.equal(unsafeDeleteCalled, false);
  });
});

test("2. Excel exports isolate users concurrently, neutralize formula injection, preserve types, and write zero disk files", async (t) => {
  const userA = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const userB = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const signFor = setupUserAuthStub(
    t,
    new Map([
      [String(userA._id), userA],
      [String(userB._id), userB],
    ])
  );
  const tokenA = signFor(userA);
  const tokenB = signFor(userB);

  let incomes = [
    { _id: new Types.ObjectId(), userId: userA._id, source: "=CMD|' /C calc'!A0", amount: 1500.25, date: new Date("2026-12-10T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userA._id, source: " +1+1", amount: 250, date: new Date("2026-12-09T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userA._id, source: "\t@SUM(1,2)", amount: 100, date: new Date("2026-12-08T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userA._id, source: "Consulting - Q4", amount: 800, date: new Date("2026-12-07T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userB._id, source: "UserB Secret Income", amount: 99999, date: new Date("2026-12-11T00:00:00Z") },
  ];
  let expenses = [
    { _id: new Types.ObjectId(), userId: userA._id, category: "-2+3", amount: 42.5, date: new Date("2026-12-10T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userA._id, category: "\r=1+1", amount: 15, date: new Date("2026-12-09T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userA._id, category: "Home - Rent", amount: 1200, date: new Date("2026-12-01T00:00:00Z") },
    { _id: new Types.ObjectId(), userId: userB._id, category: "UserB Secret Expense", amount: 8888, date: new Date("2026-12-12T00:00:00Z") },
  ];

  const origIncomeFind = Income.find;
  const origExpenseFind = Expense.find;
  const origSync = recurringService.syncDueRecurringExpensesBestEffort;

  // Introduce slight async overlap so concurrent requests truly interleave
  Income.find = (filter) => ({
    sort: async () => {
      await new Promise((r) => setTimeout(r, String(filter.userId) === String(userA._id) ? 35 : 10));
      return incomes
        .filter((i) => String(i.userId) === String(filter.userId))
        .sort((a, b) => b.date - a.date);
    },
  });
  Expense.find = (filter) => ({
    sort: async () => {
      await new Promise((r) => setTimeout(r, String(filter.userId) === String(userA._id) ? 35 : 10));
      return expenses
        .filter((e) => String(e.userId) === String(filter.userId))
        .sort((a, b) => b.date - a.date);
    },
  });
  // Keep note: expenseController imported destructured fn; wait let's verify clean default empty state

  t.after(() => {
    Income.find = origIncomeFind;
    Expense.find = origExpenseFind;
    recurringService.syncDueRecurringExpensesBestEffort = origSync;
  });

  const cwdIncomeFile = path.resolve(process.cwd(), "income_details.xlsx");
  const cwdExpenseFile = path.resolve(process.cwd(), "expense_details.xlsx");
  const preExistingInc = fs.existsSync(cwdIncomeFile);
  const preExistingExp = fs.existsSync(cwdExpenseFile);

  await withServer(async (baseUrl) => {
    // Concurrent Income exports for User A & User B
    const [incResA, incResB] = await Promise.all([
      reqBinary(baseUrl, "/api/v1/income/downloadexcel", tokenA),
      reqBinary(baseUrl, "/api/v1/income/downloadexcel", tokenB),
    ]);

    assert.equal(incResA.status, 200);
    assert.equal(incResB.status, 200);
    assert.match(incResA.headers.get("content-type"), /spreadsheetml\.sheet/);
    assert.equal(
      incResA.headers.get("content-disposition"),
      'attachment; filename="income_details.xlsx"'
    );

    const incomeSchema = {
      Source: { column: "Source", type: String },
      Amount: { column: "Amount", type: Number },
      Date: { column: "Date", type: Date },
    };
    const expenseSchema = {
      category: { column: "category", type: String },
      Amount: { column: "Amount", type: Number },
      Date: { column: "Date", type: Date },
    };

    const rawIncA = await readSheet(incResA.buffer, "Income");
    assert.deepEqual(rawIncA[0], ["Source", "Amount", "Date"]);
    const { objects: rowsIncA } = await readSheet(incResA.buffer, "Income", {
      schema: incomeSchema,
    });
    assert.equal(rowsIncA.length, 4);
    assert.equal(rowsIncA[0].Source, "'=CMD|' /C calc'!A0");
    assert.equal(typeof rowsIncA[0].Amount, "number");
    assert.equal(rowsIncA[0].Amount, 1500.25);
    assert.equal(rowsIncA[0].Date instanceof Date, true);
    assert.equal(rowsIncA[0].Date.toISOString(), "2026-12-10T00:00:00.000Z");
    assert.equal(rowsIncA[1].Source, "' +1+1");
    assert.equal(rowsIncA[2].Source, "'\t@SUM(1,2)");
    assert.equal(rowsIncA[3].Source, "Consulting - Q4");
    assert.equal(rowsIncA.some((r) => String(r.Source).includes("UserB")), false);

    const { objects: rowsIncB } = await readSheet(incResB.buffer, "Income", {
      schema: incomeSchema,
    });
    assert.equal(rowsIncB.length, 1);
    assert.equal(rowsIncB[0].Source, "UserB Secret Income");

    // Concurrent Expense exports for User A & User B
    const [expResA, expResB] = await Promise.all([
      reqBinary(baseUrl, "/api/v1/expense/downloadexcel", tokenA),
      reqBinary(baseUrl, "/api/v1/expense/downloadexcel", tokenB),
    ]);
    assert.equal(expResA.status, 200);
    assert.equal(expResB.status, 200);
    assert.equal(
      expResA.headers.get("content-disposition"),
      'attachment; filename="expense_details.xlsx"'
    );

    const rawExpA = await readSheet(expResA.buffer, "Expenses");
    assert.deepEqual(rawExpA[0], ["category", "Amount", "Date"]);
    const { objects: rowsExpA } = await readSheet(expResA.buffer, "Expenses", {
      schema: expenseSchema,
    });
    assert.equal(rowsExpA.length, 3);
    assert.equal(rowsExpA[0].category, "'-2+3");
    assert.equal(typeof rowsExpA[0].Amount, "number");
    assert.equal(rowsExpA[0].Amount, 42.5);
    assert.equal(rowsExpA[0].Date instanceof Date, true);
    assert.equal(rowsExpA[0].Date.toISOString(), "2026-12-10T00:00:00.000Z");
    assert.equal(rowsExpA[1].category, "'\r=1+1");
    assert.equal(rowsExpA[2].category, "Home - Rent");
    assert.equal(rowsExpA.some((r) => String(r.category).includes("UserB")), false);

    const { objects: rowsExpB } = await readSheet(expResB.buffer, "Expenses", {
      schema: expenseSchema,
    });
    assert.equal(rowsExpB.length, 1);
    assert.equal(rowsExpB[0].category, "UserB Secret Expense");

    // Empty exports preserve explicit column headers and yield zero data rows
    incomes = [];
    expenses = [];
    const emptyInc = await reqBinary(baseUrl, "/api/v1/income/downloadexcel", tokenA);
    const emptyExp = await reqBinary(baseUrl, "/api/v1/expense/downloadexcel", tokenA);
    assert.equal(emptyInc.status, 200);
    assert.equal(emptyExp.status, 200);
    assert.deepEqual(await readSheet(emptyInc.buffer, "Income"), [["Source", "Amount", "Date"]]);
    assert.deepEqual(await readSheet(emptyExp.buffer, "Expenses"), [["category", "Amount", "Date"]]);
    assert.deepEqual(
      (await readSheet(emptyInc.buffer, "Income", { schema: incomeSchema })).objects,
      []
    );
    assert.deepEqual(
      (await readSheet(emptyExp.buffer, "Expenses", { schema: expenseSchema })).objects,
      []
    );
    await assert.rejects(
      () => buildXlsxBuffer([], "Expenses"),
      /Explicit export columns schema is required/
    );
    const directBuf = await buildXlsxBuffer([], "Income", INCOME_EXPORT_COLUMNS);
    assert.equal(Buffer.isBuffer(directBuf), true);
    const directExpBuf = await buildXlsxBuffer([], "Expenses", EXPENSE_EXPORT_COLUMNS);
    assert.equal(Buffer.isBuffer(directExpBuf), true);

    // Safe error response when DB fails during export (no paths or internal message leaked)
    Income.find = () => ({
      sort: async () => {
        throw new Error("/secret/internal/path EACCES");
      },
    });
    const errExpRes = await reqJson(baseUrl, "GET", "/api/v1/income/downloadexcel", undefined, tokenA);
    assert.equal(errExpRes.status, 500);
    assert.deepEqual(errExpRes.data, { message: "Server Error" });
  });

  // Assert zero shared export files created on disk
  assert.equal(fs.existsSync(cwdIncomeFile), preExistingInc);
  assert.equal(fs.existsSync(cwdExpenseFile), preExistingExp);
});

test("3. Income and Expense creation validate inputs strictly, reject mass assignment, and preserve frontend payloads", async (t) => {
  const userA = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const signFor = setupUserAuthStub(t, new Map([[String(userA._id), userA]]));
  const tokenA = signFor(userA);

  const origExpSave = Expense.prototype.save;
  const origIncSave = Income.prototype.save;
  let savedExpenses = [];
  let savedIncomes = [];

  Expense.prototype.save = async function () {
    savedExpenses.push(this.toObject());
    return this;
  };
  Income.prototype.save = async function () {
    savedIncomes.push(this.toObject());
    return this;
  };
  t.after(() => {
    Expense.prototype.save = origExpSave;
    Income.prototype.save = origIncSave;
  });

  await withServer(async (baseUrl) => {
    // Valid frontend payloads succeed
    const okExp = await reqJson(
      baseUrl,
      "POST",
      "/api/v1/expense/add",
      { category: " Groceries ", amount: 125.678, date: "2026-12-10", icon: "" },
      tokenA
    );
    assert.equal(okExp.status, 200);
    assert.equal(okExp.data.category, "Groceries");
    assert.equal(okExp.data.amount, 125.678);
    assert.equal(okExp.data.date, "2026-12-10T00:00:00.000Z");

    const okInc = await reqJson(
      baseUrl,
      "POST",
      "/api/v1/income/add",
      { source: " Salary ", amount: 5000, date: "2026-12-01", icon: "https://cdn.example.com/icon.png" },
      tokenA
    );
    assert.equal(okInc.status, 200);
    assert.equal(okInc.data.source, "Salary");
    assert.equal(okInc.data.amount, 5000);

    // Invalid Expense inputs return 400 (never 500)
    const invalidExpenses = [
      [],
      { category: "   ", amount: 10, date: "2026-12-10" },
      { category: 123, amount: 10, date: "2026-12-10" },
      { category: "__overall__", amount: 10, date: "2026-12-10" },
      { category: "a".repeat(81), amount: 10, date: "2026-12-10" },
      { category: "Food", amount: -10, date: "2026-12-10" },
      { category: "Food", amount: 0, date: "2026-12-10" },
      { category: "Food", amount: 0.009, date: "2026-12-10" },
      { category: "Food", amount: "10.50", date: "2026-12-10" },
      { category: "Food", amount: { $gt: 0 }, date: "2026-12-10" },
      { category: "Food", amount: 10, date: "2026-02-30" },
      { category: "Food", amount: 10, date: "not-a-date" },
      { category: "Food", amount: 10, date: { $gt: "2020-01-01" } },
      { category: "Food", amount: 10, date: "2026-12-10", recurringRuleId: String(new Types.ObjectId()) },
      { category: "Food", amount: 10, date: "2026-12-10", userId: String(new Types.ObjectId()) },
      { category: "Food", amount: 10, date: "2026-12-10", icon: "javascript:alert(1)" },
    ];
    for (const bad of invalidExpenses) {
      const r = await reqJson(baseUrl, "POST", "/api/v1/expense/add", bad, tokenA);
      assert.equal(r.status, 400, `Expected 400 for payload ${JSON.stringify(bad)}, got ${r.status}`);
    }

    // Invalid Income inputs return 400
    const invalidIncomes = [
      { source: "  ", amount: 100, date: "2026-12-01" },
      { source: "Bonus", amount: -500, date: "2026-12-01" },
      { source: "Bonus", amount: 0, date: "2026-12-01" },
      { source: "Bonus", amount: "100", date: "2026-12-01" },
      { source: "Bonus", amount: 100, date: "2026-13-01" },
      { source: "Bonus", amount: 100, date: "2026-12-01", userId: String(new Types.ObjectId()) },
    ];
    for (const bad of invalidIncomes) {
      const r = await reqJson(baseUrl, "POST", "/api/v1/income/add", bad, tokenA);
      assert.equal(r.status, 400, `Expected 400 for payload ${JSON.stringify(bad)}, got ${r.status}`);
    }
    assert.equal(savedExpenses.length, 1);
    assert.equal(savedIncomes.length, 1);
  });
});

test("4. Signup enforces 8-128 password length bounds before hashing (7, 8, 128, 129)", async (t) => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;

  const origFindOne = User.findOne;
  const origCreate = User.create;
  let createCalls = 0;

  User.findOne = async () => null;
  User.create = async (doc) => {
    createCalls += 1;
    return {
      _id: new Types.ObjectId(),
      fullName: doc.fullName,
      email: doc.email,
      profileImageUrl: doc.profileImageUrl ?? null,
      currency: doc.currency || "USD",
      tokenVersion: 0,
    };
  };
  t.after(() => {
    User.findOne = origFindOne;
    User.create = origCreate;
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  });

  await withServer(async (baseUrl) => {
    // 7 chars -> 400 (User.create never called)
    const r7 = await reqJson(baseUrl, "POST", "/api/v1/auth/register", {
      fullName: "Test User",
      email: "b7@example.com",
      password: "a".repeat(7),
    });
    assert.equal(r7.status, 400);
    assert.equal(createCalls, 0);

    // 129 chars -> 400 (User.create never called)
    const r129 = await reqJson(baseUrl, "POST", "/api/v1/auth/register", {
      fullName: "Test User",
      email: "b129@example.com",
      password: "a".repeat(129),
    });
    assert.equal(r129.status, 400);
    assert.equal(createCalls, 0);

    // Non-string password -> 400
    const rNonStr = await reqJson(baseUrl, "POST", "/api/v1/auth/register", {
      fullName: "Test User",
      email: "bad@example.com",
      password: { $ne: "" },
    });
    assert.equal(rNonStr.status, 400);
    assert.equal(createCalls, 0);

    // 8 chars -> 201
    const r8 = await reqJson(baseUrl, "POST", "/api/v1/auth/register", {
      fullName: "Test User",
      email: "b8@example.com",
      password: "a".repeat(8),
    });
    assert.equal(r8.status, 201);
    assert.equal("password" in r8.data.user, false);

    // 128 chars -> 201
    const r128 = await reqJson(baseUrl, "POST", "/api/v1/auth/register", {
      fullName: "Test User",
      email: "b128@example.com",
      password: "a".repeat(128),
    });
    assert.equal(r128.status, 201);
    assert.equal("password" in r128.data.user, false);
  });
});

test("5. Unexpected errors in dashboard, auth, and AI never leak internal error details or backend/.env paths", async (t) => {
  const userA = { _id: new Types.ObjectId(), currency: "USD", tokenVersion: 0 };
  const signFor = setupUserAuthStub(t, new Map([[String(userA._id), userA]]));
  const tokenA = signFor(userA);

  const origIncAgg = Income.aggregate;
  const origUserFindOne = User.findOne;
  const origGetAI = aiService.getAIInsightsForUser;

  Income.aggregate = async () => {
    throw new Error("mongodb+srv://user:secret@cluster.mongodb.net failure");
  };
  User.findOne = async () => {
    throw new Error("ECONNREFUSED 10.0.0.5:27017 internal stack detail");
  };
  aiService.getAIInsightsForUser = async () => {
    const err = new Error("missing");
    err.code = "MISSING_API_KEY";
    throw err;
  };
  t.after(() => {
    Income.aggregate = origIncAgg;
    User.findOne = origUserFindOne;
    aiService.getAIInsightsForUser = origGetAI;
  });

  // Dashboard 500 does not leak raw error object
  const dashApp = express();
  dashApp.get("/api/v1/dashboard", (req, res) => {
    req.user = { id: String(userA._id) };
    return dashboardController.getDashboardData(req, res);
  });
  dashApp.get("/api/v1/ai/insights", (req, res) => {
    req.user = { id: String(userA._id), currency: "USD" };
    return aiController.getAIInsights(req, res);
  });

  const dashServer = http.createServer(dashApp);
  await new Promise((resolve) => dashServer.listen(0, "127.0.0.1", resolve));
  const dashBaseUrl = `http://127.0.0.1:${dashServer.address().port}`;
  try {
    const dashRes = await reqJson(dashBaseUrl, "GET", "/api/v1/dashboard");
    assert.equal(dashRes.status, 500);
    assert.deepEqual(dashRes.data, { message: "Server Error" });
    assert.equal(JSON.stringify(dashRes.data).includes("secret"), false);

    const aiRes = await reqJson(dashBaseUrl, "GET", "/api/v1/ai/insights");
    assert.equal(aiRes.status, 503);
    assert.equal(aiRes.data.configured, false);
    assert.equal(aiRes.data.message.includes("backend/.env"), false);
    assert.equal(aiRes.data.message.includes("GEMINI_API_KEY"), false);
  } finally {
    await new Promise((resolve) => dashServer.close(resolve));
  }

  // Auth 500s do not return error.message
  await withServer(async (baseUrl) => {
    const loginErr = await reqJson(baseUrl, "POST", "/api/v1/auth/login", {
      email: "x@example.com",
      password: "Password!1",
    });
    assert.equal(loginErr.status, 500);
    assert.deepEqual(loginErr.data, { message: "Error logging in" });

    // Force User.findById failure for protected auth route
    User.findById = (id) => ({
      select: async () => userA,
    });
    // First protect middleware succeeds, controller call to User.findById triggers DB throw on 2nd call
    let callCount = 0;
    User.findById = () => {
      callCount += 1;
      if (callCount === 1) {
        return { select: async () => userA };
      }
      return {
        select: async () => {
          throw new Error("internal socket hang up 10.0.0.5");
        },
      };
    };

    const infoErr = await reqJson(baseUrl, "GET", "/api/v1/auth/getUser", undefined, tokenA);
    assert.equal(infoErr.status, 500);
    assert.deepEqual(infoErr.data, { message: "Error getting user info" });
  });
});
