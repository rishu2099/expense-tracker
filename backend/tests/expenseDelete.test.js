/**
 * Phase 2C.2 Expense Delete Ownership Security Tests (mocked Mongoose/auth stubs).
 * Note: These tests run against in-memory mocked Mongoose models, sessions, and
 * a local Express server rather than a live MongoDB Atlas / mongod replica set.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const { Types } = mongoose;

const Expense = require("../models/Expense");
const RecurringExpense = require("../models/RecurringExpense");
const User = require("../models/User");
const expenseController = require("../controllers/expenseController");
const expenseRoutes = require("../routes/expenseRoutes");
const recurringService = require("../services/recurringExpenseService");

const makeObjectId = () => new Types.ObjectId();

const cloneVal = (val) => {
  if (val instanceof Types.ObjectId) return new Types.ObjectId(val.toHexString());
  if (val instanceof Date) return new Date(val.getTime());
  if (Array.isArray(val)) return val.map(cloneVal);
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      out[k] = cloneVal(v);
    }
    return out;
  }
  return val;
};

const VALID_EXPENSE_INDEXES = [
  { key: { _id: 1 }, name: "_id_" },
  { key: { userId: 1, date: -1 }, name: "userId_1_date_-1" },
  {
    key: { userId: 1, recurringRuleId: 1, occurrenceDate: 1 },
    unique: true,
    name: "userId_1_recurringRuleId_1_occurrenceDate_1",
    partialFilterExpression: {
      recurringRuleId: { $type: "objectId" },
      occurrenceDate: { $type: "date" },
    },
  },
];

const VALID_RECURRING_INDEXES = [
  { key: { _id: 1 }, name: "_id_" },
  { key: { userId: 1, status: 1, nextDueDate: 1 }, name: "userId_1_status_1_nextDueDate_1" },
  { key: { userId: 1, createdAt: -1 }, name: "userId_1_createdAt_-1" },
];

const matchesFilter = (doc, filter) => {
  if (!filter || typeof filter !== "object") return true;
  for (const [key, expected] of Object.entries(filter)) {
    if (key === "$or") {
      if (!expected.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const actual = doc[key];
    if (expected instanceof Types.ObjectId) {
      if (!actual || String(actual) !== String(expected)) return false;
      continue;
    }
    if (actual instanceof Types.ObjectId && typeof expected === "string") {
      if (String(actual) !== expected) return false;
      continue;
    }
    if (expected instanceof Date) {
      if (!(actual instanceof Date) || actual.getTime() !== expected.getTime()) {
        return false;
      }
      continue;
    }
    if (expected && typeof expected === "object" && !Array.isArray(expected)) {
      if ("$lte" in expected) {
        if (!(actual instanceof Date) || actual.getTime() > expected.$lte.getTime()) {
          return false;
        }
      }
      if ("$gt" in expected) {
        if (!(actual instanceof Date) || actual.getTime() <= expected.$gt.getTime()) {
          return false;
        }
      }
      continue;
    }
    if (expected === null) {
      if (actual !== null && actual !== undefined) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
};

const setupExpenseDeleteHarness = (t, options = {}) => {
  let expenses = (options.initialExpenses || []).map(cloneVal);
  let rules = (options.initialRules || []).map(cloneVal);
  const recordedDeleteFilters = [];

  const original = {
    expenseFindOneAndDelete: Expense.findOneAndDelete,
    expenseCreate: Expense.create,
    expenseFindOne: Expense.findOne,
    expenseCreateIndexes: Expense.createIndexes,
    expenseCollection: Expense.collection,
    recurringCreateIndexes: RecurringExpense.createIndexes,
    recurringCollection: RecurringExpense.collection,
    recurringFind: RecurringExpense.find,
    recurringFindOne: RecurringExpense.findOne,
    recurringFindOneAndUpdate: RecurringExpense.findOneAndUpdate,
    recurringUpdateOne: RecurringExpense.updateOne,
    connectionDb: mongoose.connection.db,
    startSession: mongoose.startSession,
    userFindById: User.findById,
    jwtSecret: process.env.JWT_SECRET,
  };

  t.after(() => {
    Expense.findOneAndDelete = original.expenseFindOneAndDelete;
    Expense.create = original.expenseCreate;
    Expense.findOne = original.expenseFindOne;
    Expense.createIndexes = original.expenseCreateIndexes;
    Expense.collection = original.expenseCollection;
    RecurringExpense.createIndexes = original.recurringCreateIndexes;
    RecurringExpense.collection = original.recurringCollection;
    RecurringExpense.find = original.recurringFind;
    RecurringExpense.findOne = original.recurringFindOne;
    RecurringExpense.findOneAndUpdate = original.recurringFindOneAndUpdate;
    RecurringExpense.updateOne = original.recurringUpdateOne;
    mongoose.connection.db = original.connectionDb;
    mongoose.startSession = original.startSession;
    User.findById = original.userFindById;
    if (original.jwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = original.jwtSecret;
    }
    recurringService._resetRecurringServiceStateForTest();
  });

  recurringService._resetRecurringServiceStateForTest();
  process.env.JWT_SECRET = "phase2c-delete-secret";

  const usersById = options.usersById || new Map();
  User.findById = (id) => ({
    select: async () => usersById.get(String(id)) || null,
  });

  Expense.findOneAndDelete = async (filter) => {
    recordedDeleteFilters.push(cloneVal(filter));
    if (options.onFindOneAndDelete) {
      await options.onFindOneAndDelete(filter);
    }
    const idx = expenses.findIndex((e) => matchesFilter(e, filter));
    if (idx === -1) return null;
    const [removed] = expenses.splice(idx, 1);
    return cloneVal(removed);
  };

  Expense.createIndexes = async () => {};
  RecurringExpense.createIndexes = async () => {};
  Expense.collection = { indexes: async () => cloneVal(VALID_EXPENSE_INDEXES) };
  RecurringExpense.collection = { indexes: async () => cloneVal(VALID_RECURRING_INDEXES) };
  mongoose.connection.db = {
    admin: () => ({
      command: async (cmd) =>
        cmd?.hello === 1
          ? { ok: 1, setName: "rs0", logicalSessionTimeoutMinutes: 30 }
          : { ok: 1 },
    }),
  };

  mongoose.startSession = async () => ({
    withTransaction: async (fn) => {
      const rulesSnap = rules.map(cloneVal);
      const expSnap = expenses.map(cloneVal);
      try {
        return await fn();
      } catch (err) {
        rules = rulesSnap;
        expenses = expSnap;
        throw err;
      }
    },
    endSession: async () => {},
  });

  RecurringExpense.find = (filter) => {
    let working = rules.filter((r) => matchesFilter(r, filter)).map(cloneVal);
    const chain = {
      sort(sortObj) {
        if (sortObj?.nextDueDate) {
          working.sort((a, b) => (a.nextDueDate?.getTime() || 0) - (b.nextDueDate?.getTime() || 0));
        }
        return chain;
      },
      select() {
        return chain;
      },
      lean() {
        return Promise.resolve(working.map(cloneVal));
      },
    };
    return chain;
  };

  RecurringExpense.findOne = (filter) => {
    const found = rules.find((r) => matchesFilter(r, filter)) || null;
    return {
      lean: async () => (found ? cloneVal(found) : null),
      then: (res, rej) => Promise.resolve(found ? cloneVal(found) : null).then(res, rej),
    };
  };

  RecurringExpense.findOneAndUpdate = async (filter, update) => {
    const idx = rules.findIndex((r) => matchesFilter(r, filter));
    if (idx === -1) return null;
    const current = cloneVal(rules[idx]);
    if (update?.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        current[k] = cloneVal(v);
      }
    }
    if (update?.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        current[k] = (current[k] || 0) + v;
      }
    }
    rules[idx] = current;
    return cloneVal(current);
  };

  RecurringExpense.updateOne = async (filter, update) => {
    for (let i = 0; i < rules.length; i += 1) {
      if (matchesFilter(rules[i], filter)) {
        if (update?.$set) {
          for (const [k, v] of Object.entries(update.$set)) {
            rules[i][k] = cloneVal(v);
          }
        }
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
    return { matchedCount: 0, modifiedCount: 0 };
  };

  Expense.create = async (docs) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const created = [];
    for (const raw of arr) {
      const doc = cloneVal({ _id: makeObjectId(), ...raw });
      expenses.push(doc);
      created.push(cloneVal(doc));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  Expense.findOne = async (filter) => {
    const found = expenses.find((e) => matchesFilter(e, filter)) || null;
    return found ? cloneVal(found) : null;
  };

  const app = express();
  app.use(express.json());
  app.use("/api/v1/expense", expenseRoutes);
  const server = app.listen(0);
  t.after(() => server.close());
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1/expense`;

  const requestDelete = (path, token = null) =>
    new Promise((resolve, reject) => {
      const headers = {};
      if (token !== null) {
        headers.Authorization = `Bearer ${token}`;
      }
      const req = http.request(
        `${baseUrl}${path}`,
        { method: "DELETE", headers },
        (res) => {
          let raw = "";
          res.on("data", (chunk) => {
            raw += chunk;
          });
          res.on("end", () => {
            resolve({
              status: res.statusCode,
              body: raw ? JSON.parse(raw) : null,
            });
          });
        }
      );
      req.on("error", reject);
      req.end();
    });

  return {
    requestDelete,
    getExpenses: () => expenses.map(cloneVal),
    getRules: () => rules.map(cloneVal),
    getDeleteFilters: () => recordedDeleteFilters.map(cloneVal),
  };
};

test("1. Missing or invalid JWT returns 401 and never queries Expense.findOneAndDelete", async (t) => {
  const userId = makeObjectId();
  const expenseId = makeObjectId();
  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(userId), { _id: userId, id: String(userId) }]]),
    initialExpenses: [{ _id: expenseId, userId, category: "Food", amount: 12 }],
  });

  const noTokenRes = await harness.requestDelete(`/${expenseId}`);
  assert.equal(noTokenRes.status, 401);

  const badTokenRes = await harness.requestDelete(`/${expenseId}`, "invalid.jwt.token");
  assert.equal(badTokenRes.status, 401);

  assert.equal(harness.getDeleteFilters().length, 0);
  assert.equal(harness.getExpenses().length, 1);
});

test("2. Missing authenticated user identity returns 401 without calling database", async (t) => {
  const expenseId = makeObjectId();
  const harness = setupExpenseDeleteHarness(t, {
    initialExpenses: [{ _id: expenseId, userId: makeObjectId(), category: "Food", amount: 12 }],
  });

  const makeRes = () => {
    let statusCode = 200;
    let body = null;
    return {
      status(code) {
        statusCode = code;
        return this;
      },
      json(data) {
        body = data;
        return data;
      },
      snapshot: () => ({ statusCode, body }),
    };
  };

  for (const badReq of [
    { params: { id: String(expenseId) } },
    { user: {}, params: { id: String(expenseId) } },
    { user: { id: "not-an-object-id" }, params: { id: String(expenseId) } },
  ]) {
    const res = makeRes();
    await expenseController.deleteExpense(badReq, res);
    assert.equal(res.snapshot().statusCode, 401);
    assert.deepEqual(res.snapshot().body, { message: "Not authorized" });
  }

  assert.equal(harness.getDeleteFilters().length, 0);
});

test("3. Malformed expense IDs ('bad-id', '123456789012') return 400 and never call database", async (t) => {
  const userId = makeObjectId();
  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(userId), { _id: userId, id: String(userId) }]]),
  });
  const token = jwt.sign({ id: String(userId) }, process.env.JWT_SECRET);

  for (const malformed of ["bad-id", "123456789012"]) {
    const res = await harness.requestDelete(`/${malformed}`, token);
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { message: "Invalid expense ID" });
  }

  assert.equal(harness.getDeleteFilters().length, 0);
});

test("4. Valid ObjectId with no matching Expense returns 404", async (t) => {
  const userId = makeObjectId();
  const missingId = makeObjectId();
  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(userId), { _id: userId, id: String(userId) }]]),
  });
  const token = jwt.sign({ id: String(userId) }, process.env.JWT_SECRET);

  const res = await harness.requestDelete(`/${missingId}`, token);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { message: "Expense not found" });

  const filters = harness.getDeleteFilters();
  assert.equal(filters.length, 1);
  assert.equal(String(filters[0]._id), String(missingId));
  assert.equal(String(filters[0].userId), String(userId));
});

test("5. Cross-user deletion is blocked with 404, query scopes to User A, and User B Expense remains intact", async (t) => {
  const userA = makeObjectId();
  const userB = makeObjectId();
  const userBExpenseId = makeObjectId();

  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([
      [String(userA), { _id: userA, id: String(userA) }],
      [String(userB), { _id: userB, id: String(userB) }],
    ]),
    initialExpenses: [
      {
        _id: userBExpenseId,
        userId: userB,
        category: "Rent",
        amount: 1500,
        date: new Date(Date.UTC(2026, 1, 1)),
      },
    ],
  });
  const tokenA = jwt.sign({ id: String(userA) }, process.env.JWT_SECRET);

  const res = await harness.requestDelete(`/${userBExpenseId}`, tokenA);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { message: "Expense not found" });

  const filters = harness.getDeleteFilters();
  assert.equal(filters.length, 1);
  assert.equal(filters[0]._id instanceof Types.ObjectId, true);
  assert.equal(filters[0].userId instanceof Types.ObjectId, true);
  assert.equal(String(filters[0]._id), String(userBExpenseId));
  assert.equal(String(filters[0].userId), String(userA));
  assert.notEqual(String(filters[0].userId), String(userB));

  assert.equal(harness.getExpenses().length, 1);
  assert.equal(String(harness.getExpenses()[0]._id), String(userBExpenseId));
});

test("6. Owner deletes own manual Expense -> 200 and only that record is deleted", async (t) => {
  const ownerId = makeObjectId();
  const targetId = makeObjectId();
  const siblingId = makeObjectId();

  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(ownerId), { _id: ownerId, id: String(ownerId) }]]),
    initialExpenses: [
      {
        _id: targetId,
        userId: ownerId,
        category: "Coffee",
        amount: 6.5,
        recurringRuleId: null,
        occurrenceDate: null,
      },
      {
        _id: siblingId,
        userId: ownerId,
        category: "Groceries",
        amount: 75,
        recurringRuleId: null,
        occurrenceDate: null,
      },
    ],
  });
  const token = jwt.sign({ id: String(ownerId) }, process.env.JWT_SECRET);

  const res = await harness.requestDelete(`/${targetId}`, token);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { message: "Expense deleted successfully" });

  const remaining = harness.getExpenses();
  assert.equal(remaining.length, 1);
  assert.equal(String(remaining[0]._id), String(siblingId));
});

test("7. Owner deletes recurring-generated Expense -> 200 & linked RecurringExpense stays unchanged", async (t) => {
  const ownerId = makeObjectId();
  const ruleId = makeObjectId();
  const genExpenseId = makeObjectId();
  const jan1 = new Date(Date.UTC(2026, 0, 1));
  const feb1 = new Date(Date.UTC(2026, 1, 1));

  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(ownerId), { _id: ownerId, id: String(ownerId) }]]),
    initialRules: [
      {
        _id: ruleId,
        userId: ownerId,
        title: "Internet",
        category: "Utilities",
        amount: 55,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: jan1,
        endDate: null,
        nextDueDate: feb1,
        lastGeneratedDate: jan1,
        generatedCount: 1,
        status: "active",
        __v: 1,
      },
    ],
    initialExpenses: [
      {
        _id: genExpenseId,
        userId: ownerId,
        title: "Internet",
        category: "Utilities",
        amount: 55,
        date: jan1,
        recurringRuleId: ruleId,
        occurrenceDate: jan1,
      },
    ],
  });
  const token = jwt.sign({ id: String(ownerId) }, process.env.JWT_SECRET);

  const res = await harness.requestDelete(`/${genExpenseId}`, token);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { message: "Expense deleted successfully" });
  assert.equal(harness.getExpenses().length, 0);

  const [rule] = harness.getRules();
  assert.equal(rule.status, "active");
  assert.equal(rule.nextDueDate.getTime(), feb1.getTime());
  assert.equal(rule.lastGeneratedDate.getTime(), jan1.getTime());
  assert.equal(rule.generatedCount, 1);
  assert.equal(rule.__v, 1);
});

test("8. Deleting a recurring-generated Expense does not cause historical regeneration on subsequent sync (mocked DB)", async (t) => {
  const ownerId = makeObjectId();
  const ruleId = makeObjectId();
  // Yearly rule anchored in current year -> 1st sync generates current-year occurrence & advances nextDueDate to next year (future)
  const currentYear = new Date().getUTCFullYear();
  const occThisYear = new Date(Date.UTC(currentYear, 0, 1));
  const occNextYear = new Date(Date.UTC(currentYear + 1, 0, 1));

  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(ownerId), { _id: ownerId, id: String(ownerId) }]]),
    initialRules: [
      {
        _id: ruleId,
        userId: ownerId,
        title: "Annual License",
        category: "Software",
        amount: 120,
        frequency: "yearly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: occThisYear,
        endDate: null,
        nextDueDate: occThisYear,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
  });
  const token = jwt.sign({ id: String(ownerId) }, process.env.JWT_SECRET);

  await recurringService.ensureRecurringIndexesReady();
  const firstSync = await recurringService.syncDueRecurringExpensesForUser(ownerId);
  assert.equal(firstSync.generatedCount, 1);
  assert.equal(harness.getExpenses().length, 1);

  const generatedExpenseId = harness.getExpenses()[0]._id;
  const delRes = await harness.requestDelete(`/${generatedExpenseId}`, token);
  assert.equal(delRes.status, 200);
  assert.equal(harness.getExpenses().length, 0);

  // Subsequent sync must not regenerate the deleted historical occurrence
  const secondSync = await recurringService.syncDueRecurringExpensesForUser(ownerId);
  assert.equal(secondSync.generatedCount, 0);
  assert.equal(secondSync.processedRules, 0);
  assert.equal(harness.getExpenses().length, 0);

  const [ruleAfter] = harness.getRules();
  assert.equal(ruleAfter.nextDueDate.getTime(), occNextYear.getTime());
  assert.equal(ruleAfter.lastGeneratedDate.getTime(), occThisYear.getTime());
  assert.equal(ruleAfter.generatedCount, 1);
});

test("9. Unexpected database error returns 500 without leaking internal error details", async (t) => {
  const userId = makeObjectId();
  const expenseId = makeObjectId();
  const harness = setupExpenseDeleteHarness(t, {
    usersById: new Map([[String(userId), { _id: userId, id: String(userId) }]]),
    onFindOneAndDelete: async () => {
      throw new Error("MongoServerError: internal-primary-shard-02 timeout on collection expenses");
    },
  });
  const token = jwt.sign({ id: String(userId) }, process.env.JWT_SECRET);

  const res = await harness.requestDelete(`/${expenseId}`, token);
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { message: "Server Error" });
});
