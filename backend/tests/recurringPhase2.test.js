/**
 * Phase 2B Mocked Unit & Express API Tests (mocked MongoDB/Mongoose/session stubs).
 * Note: These tests run against in-memory mocked Mongoose models, sessions, and
 * Express HTTP servers rather than a live MongoDB Atlas / mongod replica set.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const mongoose = require("mongoose");
const { Types } = mongoose;

const RecurringExpense = require("../models/RecurringExpense");
const Expense = require("../models/Expense");
const Budget = require("../models/Budget");
const Income = require("../models/Income");
const AIInsight = require("../models/AIInsight");

const recurringService = require("../services/recurringExpenseService");
const budgetService = require("../services/budgetService");
const aiService = require("../services/aiService");
const expenseController = require("../controllers/expenseController");
const dashboardController = require("../controllers/dashboardController");
const recurringRoutes = require("../routes/recurringExpenseRoutes");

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
      const anyMatched = expected.some((subFilter) => matchesFilter(doc, subFilter));
      if (!anyMatched) return false;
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
        const rhs = expected.$lte;
        if (!(actual instanceof Date) || actual.getTime() > rhs.getTime()) return false;
      }
      if ("$gte" in expected) {
        const rhs = expected.$gte;
        if (!(actual instanceof Date) || actual.getTime() < rhs.getTime()) return false;
      }
      if ("$gt" in expected) {
        const rhs = expected.$gt;
        if (!(actual instanceof Date) || actual.getTime() <= rhs.getTime()) return false;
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

const wrapDoc = (plain) => {
  if (!plain) return null;
  const copy = cloneVal(plain);
  copy.toObject = () => {
    const out = cloneVal(copy);
    delete out.toObject;
    return out;
  };
  return copy;
};

/**
 * Installs isolated mocked Mongoose/model/session state for one test and automatically restores originals.
 */
const setupMockMongoHarness = (t, options = {}) => {
  let rules = (options.initialRules || []).map(cloneVal);
  let expenses = (options.initialExpenses || []).map(cloneVal);
  let createIndexesCalls = [];
  let syncIndexesCalled = false;

  const original = {
    expenseCreateIndexes: Expense.createIndexes,
    recurringCreateIndexes: RecurringExpense.createIndexes,
    expenseSyncIndexes: Expense.syncIndexes,
    recurringSyncIndexes: RecurringExpense.syncIndexes,
    expenseCollection: Expense.collection,
    recurringCollection: RecurringExpense.collection,
    connectionDb: mongoose.connection.db,
    startSession: mongoose.startSession,
    recurringCreate: RecurringExpense.create,
    recurringFind: RecurringExpense.find,
    recurringFindOne: RecurringExpense.findOne,
    recurringFindOneAndUpdate: RecurringExpense.findOneAndUpdate,
    recurringFindOneAndDelete: RecurringExpense.findOneAndDelete,
    recurringUpdateOne: RecurringExpense.updateOne,
    expenseCreate: Expense.create,
    expenseFind: Expense.find,
    expenseFindOne: Expense.findOne,
  };

  t.after(() => {
    Expense.createIndexes = original.expenseCreateIndexes;
    RecurringExpense.createIndexes = original.recurringCreateIndexes;
    Expense.syncIndexes = original.expenseSyncIndexes;
    RecurringExpense.syncIndexes = original.recurringSyncIndexes;
    Expense.collection = original.expenseCollection;
    RecurringExpense.collection = original.recurringCollection;
    mongoose.connection.db = original.connectionDb;
    mongoose.startSession = original.startSession;
    RecurringExpense.create = original.recurringCreate;
    RecurringExpense.find = original.recurringFind;
    RecurringExpense.findOne = original.recurringFindOne;
    RecurringExpense.findOneAndUpdate = original.recurringFindOneAndUpdate;
    RecurringExpense.findOneAndDelete = original.recurringFindOneAndDelete;
    RecurringExpense.updateOne = original.recurringUpdateOne;
    Expense.create = original.expenseCreate;
    Expense.find = original.expenseFind;
    Expense.findOne = original.expenseFindOne;
    recurringService._resetRecurringServiceStateForTest();
  });

  recurringService._resetRecurringServiceStateForTest();

  let helloResponse = options.helloResponse ?? {
    ok: 1,
    setName: "atlas-rs0",
    logicalSessionTimeoutMinutes: 30,
  };
  let expenseIndexes = options.expenseIndexes ?? cloneVal(VALID_EXPENSE_INDEXES);
  let recurringIndexes = options.recurringIndexes ?? cloneVal(VALID_RECURRING_INDEXES);
  let adminHelloCalls = 0;

  Expense.createIndexes = async () => {
    createIndexesCalls.push("Expense");
  };
  RecurringExpense.createIndexes = async () => {
    createIndexesCalls.push("RecurringExpense");
  };
  Expense.syncIndexes = async () => {
    syncIndexesCalled = true;
  };
  RecurringExpense.syncIndexes = async () => {
    syncIndexesCalled = true;
  };

  Expense.collection = {
    indexes: async () => cloneVal(expenseIndexes),
  };
  RecurringExpense.collection = {
    indexes: async () => cloneVal(recurringIndexes),
  };

  mongoose.connection.db = {
    admin: () => ({
      command: async (cmd) => {
        if (cmd?.hello === 1) {
          adminHelloCalls += 1;
          return cloneVal(helloResponse);
        }
        return { ok: 1 };
      },
    }),
  };

  let transactionCalls = 0;
  let transactionAborts = 0;
  let txDirty = false;

  mongoose.startSession = async () => ({
    withTransaction: async (fn) => {
      transactionCalls += 1;
      txDirty = false;
      const rulesSnapshot = rules.map(cloneVal);
      const expensesSnapshot = expenses.map(cloneVal);
      try {
        return await fn();
      } catch (err) {
        transactionAborts += 1;
        if (txDirty) {
          rules = rulesSnapshot;
          expenses = expensesSnapshot;
        }
        throw err;
      } finally {
        txDirty = false;
      }
    },
    endSession: async () => {},
  });

  RecurringExpense.create = async (doc) => {
    const newDoc = cloneVal({
      _id: makeObjectId(),
      __v: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...doc,
    });
    rules.push(newDoc);
    return wrapDoc(newDoc);
  };

  const makeQueryChain = (items) => {
    let working = items.map(cloneVal);
    const chain = {
      sort(sortObj) {
        if (sortObj?.nextDueDate) {
          working.sort((a, b) => (a.nextDueDate?.getTime() || 0) - (b.nextDueDate?.getTime() || 0));
        } else if (sortObj?.createdAt === -1) {
          working.sort((a, b) => (b.createdAt?.getTime() || 0) - (a.createdAt?.getTime() || 0));
        } else if (sortObj?.occurrenceDate === -1 || sortObj?.date === -1) {
          working.sort(
            (a, b) =>
              (b.occurrenceDate?.getTime() || b.date?.getTime() || 0) -
              (a.occurrenceDate?.getTime() || a.date?.getTime() || 0)
          );
        }
        return chain;
      },
      select() {
        return chain;
      },
      limit(n) {
        working = working.slice(0, n);
        return chain;
      },
      lean() {
        return Promise.resolve(working.map(cloneVal));
      },
      then(resolve, reject) {
        return Promise.resolve(working.map(wrapDoc)).then(resolve, reject);
      },
    };
    return chain;
  };

  RecurringExpense.find = (filter) => makeQueryChain(rules.filter((r) => matchesFilter(r, filter)));

  RecurringExpense.findOne = (filter) => {
    if (options.onFindOneRule) {
      const hookResult = options.onFindOneRule(filter, rules);
      if (hookResult !== undefined) {
        return hookResult;
      }
    }
    const found = rules.find((r) => matchesFilter(r, filter)) || null;
    return {
      lean: async () => (found ? cloneVal(found) : null),
      then: (resolve, reject) => Promise.resolve(found ? wrapDoc(found) : null).then(resolve, reject),
    };
  };

  RecurringExpense.findOneAndUpdate = async (filter, update, opts = {}) => {
    if (options.beforeRuleUpdate) {
      await options.beforeRuleUpdate({ filter, update, opts, rules, expenses });
    }

    const idx = rules.findIndex((r) => matchesFilter(r, filter));
    if (idx === -1) return null;

    if (opts?.session) {
      txDirty = true;
    }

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
    current.updatedAt = new Date();
    rules[idx] = current;
    return wrapDoc(current);
  };

  RecurringExpense.findOneAndDelete = async (filter) => {
    const idx = rules.findIndex((r) => matchesFilter(r, filter));
    if (idx === -1) return null;
    const [removed] = rules.splice(idx, 1);
    return wrapDoc(removed);
  };

  RecurringExpense.updateOne = async (filter, update) => {
    let modifiedCount = 0;
    for (let i = 0; i < rules.length; i += 1) {
      if (matchesFilter(rules[i], filter)) {
        if (update?.$set) {
          for (const [k, v] of Object.entries(update.$set)) {
            rules[i][k] = cloneVal(v);
          }
        }
        modifiedCount += 1;
        break;
      }
    }
    return { matchedCount: modifiedCount, modifiedCount };
  };

  Expense.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const created = [];
    for (const raw of arr) {
      if (options.onExpenseCreate) {
        await options.onExpenseCreate(raw, opts, { rules, expenses });
      }
      if (raw.recurringRuleId && raw.occurrenceDate instanceof Date) {
        const dup = expenses.find(
          (e) =>
            String(e.userId) === String(raw.userId) &&
            String(e.recurringRuleId) === String(raw.recurringRuleId) &&
            e.occurrenceDate instanceof Date &&
            e.occurrenceDate.getTime() === raw.occurrenceDate.getTime()
        );
        if (dup) {
          const err = new Error(
            "E11000 duplicate key error collection: expense userId_1_recurringRuleId_1_occurrenceDate_1"
          );
          err.code = 11000;
          err.keyPattern = { userId: 1, recurringRuleId: 1, occurrenceDate: 1 };
          throw err;
        }
      }
      if (opts?.session) {
        txDirty = true;
      }
      const doc = cloneVal({
        _id: makeObjectId(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...raw,
      });
      expenses.push(doc);
      created.push(wrapDoc(doc));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  Expense.find = (filter) => makeQueryChain(expenses.filter((e) => matchesFilter(e, filter)));

  Expense.findOne = async (filter) => {
    const found = expenses.find((e) => matchesFilter(e, filter)) || null;
    return found ? wrapDoc(found) : null;
  };

  return {
    getRules: () => rules.map(cloneVal),
    setRules: (next) => {
      rules = next.map(cloneVal);
    },
    getExpenses: () => expenses.map(cloneVal),
    setExpenses: (next) => {
      expenses = next.map(cloneVal);
    },
    setHelloResponse: (next) => {
      helloResponse = next;
    },
    setExpenseIndexes: (next) => {
      expenseIndexes = next;
    },
    getStats: () => ({
      createIndexesCalls: [...createIndexesCalls],
      syncIndexesCalled,
      adminHelloCalls,
      transactionCalls,
      transactionAborts,
    }),
  };
};

const requestJson = (baseUrl, method, path, body = null) =>
  new Promise((resolve, reject) => {
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request(
      `${baseUrl}${path}`,
      {
        method,
        headers: payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch (_) {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });

test("1. Fail-closed readiness: missing unique index or non-replica topology yields HTTP 503 and throttled recovery works", async (t) => {
  const harness = setupMockMongoHarness(t, {
    expenseIndexes: [{ key: { userId: 1, date: -1 }, name: "userId_1_date_-1" }],
  });
  const userId = makeObjectId();

  await assert.rejects(() => recurringService.ensureRecurringIndexesReady(), {
    status: 503,
  });
  assert.equal(recurringService.isRecurringReady(), false);
  assert.equal(harness.getStats().syncIndexesCalled, false);
  assert.deepEqual(harness.getStats().createIndexesCalls, [
    "Expense",
    "RecurringExpense",
  ]);

  // Within cooldown, subsequent endpoint call fails closed with 503 without hammering admin.hello
  await assert.rejects(
    () =>
      recurringService.createRecurringExpenseForUser(userId, {
        title: "Rent",
        category: "Housing",
        amount: 1000,
        frequency: "monthly",
        startDate: "2026-01-01",
      }),
    { status: 503 }
  );

  // Best-effort sync skips silently when not ready
  const bestEffort = await recurringService.syncDueRecurringExpensesBestEffort(userId);
  assert.equal(bestEffort.skipped, true);

  // Non-replica-set Mongo hello fails transaction capability check
  harness.setExpenseIndexes(VALID_EXPENSE_INDEXES);
  harness.setHelloResponse({ ok: 1, logicalSessionTimeoutMinutes: 30 });
  await assert.rejects(() => recurringService.ensureRecurringIndexesReady(), {
    status: 503,
  });
  assert.equal(recurringService.isRecurringReady(), false);

  // Disconnection event resets readiness even if previously ready
  harness.setHelloResponse({
    ok: 1,
    setName: "rs0",
    logicalSessionTimeoutMinutes: 30,
  });
  await recurringService.ensureRecurringIndexesReady();
  assert.equal(recurringService.isRecurringReady(), true);

  mongoose.connection.emit("disconnected");
  assert.equal(recurringService.isRecurringReady(), false);

  // Throttled lazy recovery kicks in once cooldown expires
  const realNow = Date.now;
  const futureOffset = recurringService.READINESS_RECOVERY_COOLDOWN_MS + 100;
  Date.now = () => realNow() + futureOffset;
  t.after(() => {
    Date.now = realNow;
  });

  const created = await recurringService.createRecurringExpenseForUser(userId, {
    title: "Rent",
    category: "Housing",
    amount: 1000,
    frequency: "monthly",
    startDate: "2026-01-01",
  });
  assert.equal(recurringService.isRecurringReady(), true);
  assert.equal(created.status, "active");
});

test("2. Stale worker race: expired/lost lock token is fenced cleanly with zero Expense creation", async (t) => {
  const userId = makeObjectId();
  const dueDate = new Date(Date.UTC(2026, 0, 1));
  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: makeObjectId(),
        userId,
        title: "Cloud Host",
        category: "Software",
        amount: 50,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: null,
        startDate: dueDate,
        endDate: dueDate,
        nextDueDate: dueDate,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
    // Simulate Worker B stealing the lock right before Worker A commits inside transaction
    beforeRuleUpdate: async ({ filter, rules }) => {
      if (filter.__v !== undefined && filter.processingLockToken) {
        rules[0].processingLockToken = "worker-b-token";
        rules[0].processingLockUntil = new Date(Date.now() + 30_000);
      }
    },
  });

  await recurringService.ensureRecurringIndexesReady();
  const result = await recurringService.syncDueRecurringExpensesForUser(userId);

  assert.equal(result.generatedCount, 0);
  assert.equal(harness.getExpenses().length, 0);
  assert.equal(harness.getRules()[0].generatedCount, 0);
  assert.equal(harness.getStats().transactionAborts >= 1, true);
  // Worker B's lock must NOT be cleared by Worker A's finally block (token mismatch)
  assert.equal(harness.getRules()[0].processingLockToken, "worker-b-token");
});

test("3. Transaction atomicity: Expense.create failure rolls back RecurringExpense cursor and __v", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const dueDate = new Date(Date.UTC(2026, 0, 1));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Gym",
        category: "Health",
        amount: 45,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: null,
        startDate: dueDate,
        endDate: null,
        nextDueDate: dueDate,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 2,
      },
    ],
    onExpenseCreate: async () => {
      throw new Error("Simulated write failure after cursor update");
    },
  });

  await recurringService.ensureRecurringIndexesReady();
  await assert.rejects(
    () => recurringService.syncDueRecurringExpensesForUser(userId),
    /Simulated write failure/
  );

  const [rule] = harness.getRules();
  assert.equal(rule.nextDueDate.getTime(), dueDate.getTime());
  assert.equal(rule.lastGeneratedDate, null);
  assert.equal(rule.generatedCount, 0);
  assert.equal(rule.__v, 2);
  // Lock is still released cleanly in finally despite transaction error
  assert.equal(rule.processingLockToken, null);
  assert.equal(rule.processingLockUntil, null);
  assert.equal(harness.getExpenses().length, 0);
});

test("4. E11000 duplicate key recovery: recovers exact occurrence index conflict outside aborted tx & rejects mismatches", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const occ1 = new Date(Date.UTC(2026, 0, 1));
  const occ2 = new Date(Date.UTC(2026, 1, 1));

  // Pre-existing Expense from an earlier crash before cursor advanced
  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Internet",
        category: "Utilities",
        amount: 60,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: null,
        startDate: occ1,
        endDate: occ2,
        nextDueDate: occ1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
    initialExpenses: [
      {
        _id: makeObjectId(),
        userId,
        title: "Internet",
        category: "Utilities",
        amount: 60,
        date: occ1,
        recurringRuleId: ruleId,
        occurrenceDate: occ1,
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();
  const syncResult = await recurringService.syncDueRecurringExpensesForUser(userId);

  assert.equal(syncResult.recoveredDuplicates, 1);
  assert.equal(syncResult.generatedCount, 2); // occ1 recovered + occ2 inserted normally
  assert.equal(harness.getExpenses().length, 2);

  const [rule] = harness.getRules();
  assert.equal(rule.status, "completed");
  assert.equal(rule.nextDueDate, null);
  assert.equal(rule.generatedCount, 2);
  assert.equal(rule.lastGeneratedDate.getTime(), occ2.getTime());

  // Unrelated E11000 must NOT trigger cursor advance
  const unrelatedErr = new Error("E11000 other unique index");
  unrelatedErr.code = 11000;
  unrelatedErr.keyPattern = { slug: 1 };
  assert.equal(recurringService.isOccurrenceDuplicateKeyError(unrelatedErr), false);
});

test("5. Non-schedule edit preserves nextDueDate/generatedCount/lastGeneratedDate & CAS retries handle concurrency (up to 409)", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const startDate = new Date(Date.UTC(2026, 0, 15));
  const nextDue = new Date(Date.UTC(2026, 2, 15));
  const lastGen = new Date(Date.UTC(2026, 1, 15));

  let failFirstCasOnly = true;
  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Phone Plan",
        category: "Utilities",
        amount: 35,
        frequency: "monthly",
        anchorDay: 15,
        anchorMonth: null,
        startDate,
        endDate: null,
        nextDueDate: nextDue,
        lastGeneratedDate: lastGen,
        generatedCount: 2,
        status: "active",
        processingLockToken: "stale-token",
        processingLockUntil: new Date(Date.now() + 20_000),
        __v: 4,
      },
    ],
    beforeRuleUpdate: async ({ filter, rules }) => {
      if (failFirstCasOnly && filter.__v === 4) {
        failFirstCasOnly = false;
        rules[0].__v = 5; // simulate concurrent increment before CAS write
      }
    },
  });

  await recurringService.ensureRecurringIndexesReady();
  const updated = await recurringService.updateRecurringExpenseForUser(
    userId,
    ruleId,
    { title: "Phone Plan Plus", amount: 42.5 }
  );

  assert.equal(updated.title, "Phone Plan Plus");
  assert.equal(updated.amount, 42.5);
  assert.equal(updated.generatedCount, 2);
  assert.equal(updated.nextDueDate.getTime(), nextDue.getTime());
  assert.equal(updated.lastGeneratedDate.getTime(), lastGen.getTime());
  assert.equal("processingLockToken" in updated, false);
  assert.equal("processingLockUntil" in updated, false);

  // Always failing CAS hits MAX_CAS_RETRIES and throws 409 Conflict
  const realUpdate = RecurringExpense.findOneAndUpdate;
  RecurringExpense.findOneAndUpdate = async () => null;
  t.after(() => {
    RecurringExpense.findOneAndUpdate = realUpdate;
  });

  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseForUser(userId, ruleId, {
        amount: 99,
      }),
    { status: 409 }
  );
  assert.equal(harness.getRules()[0].amount, 42.5);
});

test("6. Pause / Resume / Delete semantics: O(1) resume, completed rule 400 rejection, delete preserves Expenses", async (t) => {
  const userId = makeObjectId();
  const activeId = makeObjectId();
  const completedId = makeObjectId();

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: activeId,
        userId,
        title: "Streaming",
        category: "Entertainment",
        amount: 15,
        frequency: "monthly",
        anchorDay: 10,
        anchorMonth: null,
        startDate: new Date(Date.UTC(2024, 0, 10)),
        endDate: null,
        nextDueDate: new Date(Date.UTC(2024, 1, 10)),
        lastGeneratedDate: new Date(Date.UTC(2024, 0, 10)),
        generatedCount: 1,
        status: "active",
        processingLockToken: "active-lock",
        processingLockUntil: new Date(Date.now() + 20_000),
        __v: 1,
      },
      {
        _id: completedId,
        userId,
        title: "Finished Promo",
        category: "Software",
        amount: 10,
        frequency: "monthly",
        anchorDay: 5,
        anchorMonth: null,
        startDate: new Date(Date.UTC(2025, 0, 5)),
        endDate: new Date(Date.UTC(2025, 1, 5)),
        nextDueDate: null,
        lastGeneratedDate: new Date(Date.UTC(2025, 1, 5)),
        generatedCount: 2,
        status: "completed",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 2,
      },
    ],
    initialExpenses: [
      {
        _id: makeObjectId(),
        userId,
        title: "Streaming",
        category: "Entertainment",
        amount: 15,
        date: new Date(Date.UTC(2024, 0, 10)),
        recurringRuleId: activeId,
        occurrenceDate: new Date(Date.UTC(2024, 0, 10)),
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();

  // Pause clears active lock
  const paused = await recurringService.updateRecurringExpenseStatusForUser(
    userId,
    activeId,
    { status: "paused" }
  );
  assert.equal(paused.status, "paused");
  assert.equal(harness.getRules().find((r) => String(r._id) === String(activeId)).processingLockToken, null);

  // Resume jumps O(1) forward >= todayUtc instead of backfilling 2024..today
  const resumed = await recurringService.updateRecurringExpenseStatusForUser(
    userId,
    activeId,
    { status: "active" }
  );
  const now = new Date();
  const todayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  assert.equal(resumed.status, "active");
  assert.equal(resumed.nextDueDate.getTime() >= todayUtc.getTime(), true);
  assert.equal(resumed.generatedCount, 1);

  // Completed rule cannot be resumed
  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseStatusForUser(
        userId,
        completedId,
        { status: "active" }
      ),
    { status: 400 }
  );

  // Delete rule removes RecurringExpense only and leaves Expense history intact
  await recurringService.deleteRecurringExpenseForUser(userId, activeId);
  assert.equal(harness.getRules().some((r) => String(r._id) === String(activeId)), false);
  assert.equal(harness.getExpenses().length, 1);
});

test("7. Per-user sync isolation, in-flight coalescing, 60-cap, and 4s time budget", async (t) => {
  const userA = makeObjectId();
  const userB = makeObjectId();
  const ruleA = makeObjectId();
  const ruleB = makeObjectId();

  // 80 overdue daily occurrences -> capped at 60 per sync
  const overdueStart = new Date(Date.UTC(2025, 0, 1));
  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleA,
        userId: userA,
        title: "Daily Coffee",
        category: "Food",
        amount: 5,
        frequency: "daily",
        anchorDay: 1,
        anchorMonth: null,
        startDate: overdueStart,
        endDate: null,
        nextDueDate: overdueStart,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
      {
        _id: ruleB,
        userId: userB,
        title: "Other User Rule",
        category: "Food",
        amount: 9,
        frequency: "daily",
        anchorDay: 1,
        anchorMonth: null,
        startDate: overdueStart,
        endDate: null,
        nextDueDate: overdueStart,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();

  // Concurrent calls for userA coalesce cleanly
  const [res1, res2] = await Promise.all([
    recurringService.syncDueRecurringExpensesForUser(userA),
    recurringService.syncDueRecurringExpensesForUser(userA),
  ]);

  assert.strictEqual(res1, res2);
  assert.equal(res1.generatedCount, 60);
  assert.equal(harness.getExpenses().length, 60);
  // userB's due rule untouched
  const userBRule = harness.getRules().find((r) => String(r._id) === String(ruleB));
  assert.equal(userBRule.generatedCount, 0);

  // Verify 4-second time budget stops mid-sync cleanly
  let fakeClock = 10_000;
  const realNow = Date.now;
  Date.now = () => fakeClock;
  t.after(() => {
    Date.now = realNow;
  });

  let createdInTimedRun = 0;
  const origTx = mongoose.startSession;
  mongoose.startSession = async () => {
    const s = await origTx();
    const origWith = s.withTransaction;
    s.withTransaction = async (fn) => {
      const out = await origWith(fn);
      createdInTimedRun += 1;
      if (createdInTimedRun >= 2) {
        fakeClock += recurringService.SYNC_TIME_BUDGET_MS + 100;
      }
      return out;
    };
    return s;
  };

  const timedResult = await recurringService.syncDueRecurringExpensesForUser(userB);
  assert.equal(timedResult.hitTimeBudget, true);
  assert.equal(timedResult.generatedCount, 2);
});

test("8. Express 5 CRUD & history endpoints enforce auth/ownership, validation, and lock sanitization", async (t) => {
  const userA = makeObjectId();
  const userB = makeObjectId();

  setupMockMongoHarness(t);
  await recurringService.ensureRecurringIndexesReady();

  const app = express();
  app.use(express.json());
  app.use("/api/v1/recurring-expenses", recurringRoutes);

  // Override protect auth middleware is avoided by injecting valid JWT? No: routes import protect!
  // Let's test protect enforcement too AND test authenticated calls using a real signed JWT token!
  const jwt = require("jsonwebtoken");
  const User = require("../models/User");
  const prevSecret = process.env.JWT_SECRET;
  const prevFindById = User.findById;
  process.env.JWT_SECRET = "phase2-test-secret";
  User.findById = (id) => ({
    select: async () =>
      String(id) === String(userA)
        ? { _id: userA, id: String(userA), currency: "USD" }
        : { _id: userB, id: String(userB), currency: "USD" },
  });
  t.after(() => {
    process.env.JWT_SECRET = prevSecret;
    User.findById = prevFindById;
  });

  const tokenA = jwt.sign({ id: String(userA) }, process.env.JWT_SECRET);
  const tokenB = jwt.sign({ id: String(userB) }, process.env.JWT_SECRET);

  const server = app.listen(0);
  t.after(() => server.close());
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1/recurring-expenses`;

  const reqWithAuth = (method, path, token, body = null) =>
    new Promise((resolve, reject) => {
      const payload = body === null ? null : JSON.stringify(body);
      const headers = {};
      if (token) headers.Authorization = `Bearer ${token}`;
      if (payload) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = Buffer.byteLength(payload);
      }
      const req = http.request(`${baseUrl}${path}`, { method, headers }, (res) => {
        let raw = "";
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            body: raw ? JSON.parse(raw) : null,
          });
        });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  // Unauthenticated request -> 401
  const unauth = await requestJson(baseUrl, "GET", "/");
  assert.equal(unauth.status, 401);

  // Reject reserved __overall__ category or internal protected fields
  const badPayload = await reqWithAuth("POST", "/", tokenA, {
    title: "Test",
    category: "__overall__",
    amount: 10,
    frequency: "monthly",
    startDate: "2026-01-01",
  });
  assert.equal(badPayload.status, 400);

  const injectedLock = await reqWithAuth("POST", "/", tokenA, {
    title: "Test",
    category: "Bills",
    amount: 10,
    frequency: "monthly",
    startDate: "2026-01-01",
    processingLockToken: "evil",
  });
  assert.equal(injectedLock.status, 400);

  // Create valid rule
  const created = await reqWithAuth("POST", "/", tokenA, {
    title: "Water",
    category: "Utilities",
    amount: 30,
    frequency: "monthly",
    startDate: "2026-01-01",
    endDate: "2026-01-01",
  });
  assert.equal(created.status, 201);
  assert.equal("processingLockToken" in created.body, false);
  const ruleId = created.body._id;

  // Listing syncs due occurrence automatically and completes rule
  const listed = await reqWithAuth("GET", "/", tokenA);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].status, "completed");
  assert.equal(listed.body[0].generatedCount, 1);

  // History returns rule and 1 generated expense
  const history = await reqWithAuth("GET", `/${ruleId}/history`, tokenA);
  assert.equal(history.status, 200);
  assert.equal(history.body.expenses.length, 1);

  // Cross-user isolation -> 404 for userB
  const crossUser = await reqWithAuth("GET", `/${ruleId}/history`, tokenB);
  assert.equal(crossUser.status, 404);
  const crossDelete = await reqWithAuth("DELETE", `/${ruleId}`, tokenB);
  assert.equal(crossDelete.status, 404);

  // Owner delete succeeds and keeps Expense
  const delRes = await reqWithAuth("DELETE", `/${ruleId}`, tokenA);
  assert.equal(delRes.status, 200);
});

test("9. Existing read endpoints degrade gracefully if recurring sync fails", async (t) => {
  const userId = makeObjectId();
  setupMockMongoHarness(t, {
    // Missing unique index -> recurringReady stays false
    expenseIndexes: [{ key: { userId: 1, date: -1 }, name: "userId_1_date_-1" }],
    initialExpenses: [
      {
        _id: makeObjectId(),
        userId,
        category: "Food",
        amount: 25,
        date: new Date(Date.UTC(2026, 2, 10)),
      },
    ],
  });

  // 1. expenseController.getAllExpense still succeeds
  let jsonPayload = null;
  let statusCode = 200;
  const mockRes = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(data) {
      jsonPayload = data;
      return data;
    },
  };
  await expenseController.getAllExpense({ user: { id: String(userId) } }, mockRes);
  assert.equal(statusCode, 200);
  assert.equal(jsonPayload.length, 1);

  // 2. expenseController.downloadExpenseExcel still succeeds via in-memory buffer
  let downloadStatus = 200;
  let downloadedBuffer = null;
  const downloadHeaders = {};
  await expenseController.downloadExpenseExcel(
    { user: { id: String(userId) } },
    {
      status(code) {
        downloadStatus = code;
        return this;
      },
      setHeader(name, value) {
        downloadHeaders[String(name).toLowerCase()] = value;
        return this;
      },
      json() {
        return this;
      },
      send(payload) {
        downloadedBuffer = payload;
        return this;
      },
    }
  );
  assert.equal(downloadStatus, 200);
  assert.equal(Buffer.isBuffer(downloadedBuffer), true);
  assert.match(
    downloadHeaders["content-disposition"] || "",
    /expense_details\.xlsx/
  );

  // 3. dashboardController.getDashboardData still succeeds
  const prevIncomeAgg = Income.aggregate;
  const prevExpenseAgg = Expense.aggregate;
  const prevExpenseDistinct = Expense.distinct;
  const prevIncomeFind = Income.find;
  const prevBudgetFind = Budget.find;
  const prevAiFindOne = AIInsight.findOne;
  const prevAiFindOneAndUpdate = AIInsight.findOneAndUpdate;
  const prevGeminiKey = process.env.GEMINI_API_KEY;

  Income.aggregate = async () => [{ total: 100 }];
  Expense.aggregate = async () => [{ total: 25, totalSpent: 25, count: 1 }];
  Expense.distinct = async () => ["Food"];
  Income.find = () => ({
    sort: () => ({
      limit: async () => [],
      then: (resolve, reject) => Promise.resolve([]).then(resolve, reject),
    }),
  });
  Budget.find = () => ({ sort: () => ({ lean: async () => [] }) });
  AIInsight.findOne = () => ({ sort: async () => null });
  AIInsight.findOneAndUpdate = async (_filter, update) => ({
    ...update?.$set,
    _id: makeObjectId(),
  });
  delete process.env.GEMINI_API_KEY;

  t.after(() => {
    Income.aggregate = prevIncomeAgg;
    Expense.aggregate = prevExpenseAgg;
    Expense.distinct = prevExpenseDistinct;
    Income.find = prevIncomeFind;
    Budget.find = prevBudgetFind;
    AIInsight.findOne = prevAiFindOne;
    AIInsight.findOneAndUpdate = prevAiFindOneAndUpdate;
    if (prevGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
  });

  let dashPayload = null;
  let dashStatus = 200;
  await dashboardController.getDashboardData(
    { user: { id: String(userId) } },
    {
      status(c) {
        dashStatus = c;
        return this;
      },
      json(d) {
        dashPayload = d;
        return d;
      },
    }
  );
  assert.equal(dashStatus, 200);
  assert.equal(dashPayload.totalIncome, 100);

  // 4. budgetService.getBudgetsWithProgress still succeeds
  const budgetProgress = await budgetService.getBudgetsWithProgress(userId, 3, 2026, "USD");
  assert.equal(budgetProgress.month, 3);
  assert.equal(budgetProgress.year, 2026);

  // 5. aiService.getAIInsightsForUser skips broken sync cleanly and resolves fallback insights
  const aiResult = await aiService.getAIInsightsForUser(userId, "USD", false);
  assert.equal(typeof aiResult, "object");
  assert.equal(Boolean(aiResult), true);
});

test("10. Schedule update invariant: rejects startDate > lastGeneratedDate, allows === and empty-history edits", async (t) => {
  const userId = makeObjectId();
  const withHistoryId = makeObjectId();
  const noHistoryId = makeObjectId();
  const jan1 = new Date(Date.UTC(2026, 0, 1));
  const feb1 = new Date(Date.UTC(2026, 1, 1));
  const mar1 = new Date(Date.UTC(2026, 2, 1));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: withHistoryId,
        userId,
        title: "Rent",
        category: "Housing",
        amount: 1200,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: jan1,
        endDate: null,
        nextDueDate: mar1,
        lastGeneratedDate: feb1,
        generatedCount: 2,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 3,
      },
      {
        _id: noHistoryId,
        userId,
        title: "Future Sub",
        category: "Software",
        amount: 20,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: jan1,
        endDate: null,
        nextDueDate: jan1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();

  // Reject moving startDate later than lastGeneratedDate without mutating persisted state
  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseForUser(userId, withHistoryId, {
        startDate: "2026-02-02",
      }),
    { status: 400 }
  );
  let storedWithHistory = harness
    .getRules()
    .find((r) => String(r._id) === String(withHistoryId));
  assert.equal(storedWithHistory.startDate.getTime(), jan1.getTime());
  assert.equal(storedWithHistory.nextDueDate.getTime(), mar1.getTime());
  assert.equal(storedWithHistory.lastGeneratedDate.getTime(), feb1.getTime());
  assert.equal(storedWithHistory.generatedCount, 2);
  assert.equal(storedWithHistory.__v, 3);

  // Allow startDate === lastGeneratedDate while preserving generated history
  const equalUpdated = await recurringService.updateRecurringExpenseForUser(
    userId,
    withHistoryId,
    { startDate: "2026-02-01" }
  );
  assert.equal(equalUpdated.startDate.getTime(), feb1.getTime());
  assert.equal(equalUpdated.lastGeneratedDate.getTime(), feb1.getTime());
  assert.equal(equalUpdated.generatedCount, 2);
  assert.equal(equalUpdated.nextDueDate.getTime(), mar1.getTime());
  storedWithHistory = harness
    .getRules()
    .find((r) => String(r._id) === String(withHistoryId));
  assert.equal(storedWithHistory.__v, 4);

  // Allow valid schedule edit when generatedCount === 0 (lastGeneratedDate === null)
  const noHistoryUpdated = await recurringService.updateRecurringExpenseForUser(
    userId,
    noHistoryId,
    { startDate: "2026-04-05", frequency: "weekly" }
  );
  assert.equal(
    noHistoryUpdated.startDate.getTime(),
    Date.UTC(2026, 3, 5)
  );
  assert.equal(
    noHistoryUpdated.nextDueDate.getTime(),
    Date.UTC(2026, 3, 5)
  );
  assert.equal(noHistoryUpdated.frequency, "weekly");
  assert.equal(noHistoryUpdated.generatedCount, 0);
  assert.equal(noHistoryUpdated.lastGeneratedDate, null);
});

test("11. Create and update enforce aligned RecurringExpenseSchema length limits (100/80/300)", async (t) => {
  const userId = makeObjectId();
  const harness = setupMockMongoHarness(t);
  await recurringService.ensureRecurringIndexesReady();

  const cat65 = "C".repeat(65);
  const cat80 = "D".repeat(80);
  const cat81 = "E".repeat(81);
  const title100 = "T".repeat(100);
  const title101 = "T".repeat(101);
  const desc300 = "B".repeat(300);
  const desc301 = "B".repeat(301);

  // Create rejects 101-char title, 81-char category, 301-char description
  await assert.rejects(
    () =>
      recurringService.createRecurringExpenseForUser(userId, {
        title: title101,
        category: "Bills",
        amount: 10,
        frequency: "monthly",
        startDate: "2026-01-01",
      }),
    { status: 400 }
  );
  await assert.rejects(
    () =>
      recurringService.createRecurringExpenseForUser(userId, {
        title: "Valid",
        category: cat81,
        amount: 10,
        frequency: "monthly",
        startDate: "2026-01-01",
      }),
    { status: 400 }
  );
  await assert.rejects(
    () =>
      recurringService.createRecurringExpenseForUser(userId, {
        title: "Valid",
        category: "Bills",
        description: desc301,
        amount: 10,
        frequency: "monthly",
        startDate: "2026-01-01",
      }),
    { status: 400 }
  );

  // Create accepts 65-char category, 100-char title, 300-char description
  const created = await recurringService.createRecurringExpenseForUser(userId, {
    title: title100,
    category: cat65,
    description: desc300,
    amount: 25,
    frequency: "monthly",
    startDate: "2026-01-01",
  });
  assert.equal(created.category, cat65);
  assert.equal(created.title, title100);
  assert.equal(created.description, desc300);

  // Update rejects 101-char title, 81-char category, 301-char description without mutating persisted rule
  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseForUser(userId, created._id, {
        title: title101,
      }),
    { status: 400 }
  );
  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseForUser(userId, created._id, {
        category: cat81,
      }),
    { status: 400 }
  );
  await assert.rejects(
    () =>
      recurringService.updateRecurringExpenseForUser(userId, created._id, {
        description: desc301,
      }),
    { status: 400 }
  );
  assert.equal(harness.getRules()[0].title, title100);
  assert.equal(harness.getRules()[0].category, cat65);
  assert.equal(harness.getRules()[0].description, desc300);

  // Update accepts 80-char category
  const updated = await recurringService.updateRecurringExpenseForUser(
    userId,
    created._id,
    { category: cat80 }
  );
  assert.equal(updated.category, cat80);
  assert.equal(harness.getRules()[0].category, cat80);
});

test("12. isOccurrenceDuplicateKeyError validates boundary-aware index matching and rejects non-matching errors", () => {
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      keyPattern: { userId: 1, recurringRuleId: 1, occurrenceDate: 1 },
    }),
    true
  );
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      message:
        "E11000 duplicate key error collection: db.expenses index: userId_1_recurringRuleId_1_occurrenceDate_1 dup key: { : ObjectId('...') }",
    }),
    true
  );

  // Reject unrelated or subtly similar index names / wrong codes
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11001,
      keyPattern: { userId: 1, recurringRuleId: 1, occurrenceDate: 1 },
    }),
    false
  );
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      keyPattern: { userId: 1, category: 1 },
      message: "index: userId_1_recurringRuleId_1_occurrenceDate_1",
    }),
    false
  );
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      message:
        "E11000 duplicate key error index: userId_1_recurringRuleId_1_occurrenceDate_1_extra dup key",
    }),
    false
  );
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      message:
        "E11000 duplicate key error index: prefix_userId_1_recurringRuleId_1_occurrenceDate_1 dup key",
    }),
    false
  );
  assert.equal(
    recurringService.isOccurrenceDuplicateKeyError({
      code: 11000,
      message: "E11000 duplicate key error index: email_1 dup key",
    }),
    false
  );
});

test("13. Lease renewal extends processingLockUntil when remaining lease falls below threshold", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const occ1 = new Date(Date.UTC(2026, 0, 1));
  const occ3 = new Date(Date.UTC(2026, 0, 3));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Daily Transit",
        category: "Transport",
        amount: 4,
        frequency: "daily",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: occ1,
        endDate: occ3,
        nextDueDate: occ1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();

  // Advance clock by 25s inside first transaction so remaining lease (~5s) < LEASE_RENEWAL_THRESHOLD_MS (10s)
  // while keeping sync elapsed time (Date.now() - syncStartedAt) < SYNC_TIME_BUDGET_MS by resetting syncStartedAt delta via monotonic steps:
  // Actually processClaimedRule checks (Date.now() - syncStartedAt >= SYNC_TIME_BUDGET_MS) and (lockUntil - Date.now() < 10_000).
  // Use real clock for elapsed (< 4s) and short pre-expiring lease or simulated renewal by shrinking lockUntil on rule before 2nd occurrence!
  let observedRenewalUntil = null;
  let txNumber = 0;
  const origStartSession = mongoose.startSession;
  mongoose.startSession = async () => {
    const session = await origStartSession();
    const origWith = session.withTransaction;
    session.withTransaction = async (fn) => {
      const out = await origWith(fn);
      txNumber += 1;
      if (txNumber === 1) {
        // Simulate time passing near end of 30s lease (e.g. external stall after first commit but remaining < threshold)
        const currentRules = harness.getRules();
        currentRules[0].processingLockUntil = new Date(Date.now() + 2_000);
        harness.setRules(currentRules);
      }
      return out;
    };
    return session;
  };

  const origFindOneAndUpdate = RecurringExpense.findOneAndUpdate;
  RecurringExpense.findOneAndUpdate = async (filter, update, opts) => {
    const res = await origFindOneAndUpdate(filter, update, opts);
    if (
      res &&
      update?.$set?.processingLockUntil &&
      update?.$inc?.__v === 1
    ) {
      observedRenewalUntil = update.$set.processingLockUntil;
    }
    return res;
  };

  const result = await recurringService.syncDueRecurringExpensesForUser(userId);
  assert.equal(result.generatedCount, 3);
  assert.equal(harness.getExpenses().length, 3);
  assert.equal(observedRenewalUntil instanceof Date, true);
  assert.equal(
    observedRenewalUntil.getTime() > Date.now() + 20_000,
    true
  );

  const [finalRule] = harness.getRules();
  assert.equal(finalRule.status, "completed");
  assert.equal(finalRule.generatedCount, 3);
  assert.equal(finalRule.__v, 4); // 3 occurrence commits + 1 lease renewal
  assert.equal(finalRule.processingLockToken, null);
  assert.equal(finalRule.processingLockUntil, null);
});

test("14. Unrelated E11000 error during full sync propagates and rolls back cursor without recovery", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const occ1 = new Date(Date.UTC(2026, 0, 1));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Subscription",
        category: "Bills",
        amount: 12,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: occ1,
        endDate: null,
        nextDueDate: occ1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 1,
      },
    ],
    onExpenseCreate: async () => {
      const err = new Error("E11000 duplicate key error index: slug_1 dup key");
      err.code = 11000;
      err.keyPattern = { slug: 1 };
      throw err;
    },
  });

  await recurringService.ensureRecurringIndexesReady();
  await assert.rejects(
    () => recurringService.syncDueRecurringExpensesForUser(userId),
    /slug_1/
  );

  const [rule] = harness.getRules();
  assert.equal(rule.generatedCount, 0);
  assert.equal(rule.lastGeneratedDate, null);
  assert.equal(rule.nextDueDate.getTime(), occ1.getTime());
  assert.equal(rule.__v, 1);
  assert.equal(rule.processingLockToken, null);
  assert.equal(rule.processingLockUntil, null);
  assert.equal(harness.getExpenses().length, 0);
});

test("15. Duplicate recovery aborts without double-increment if freshly-read cursor already advanced", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const occ1 = new Date(Date.UTC(2026, 0, 1));
  const occ2 = new Date(Date.UTC(2026, 1, 1));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Phone",
        category: "Utilities",
        amount: 40,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: occ1,
        endDate: null,
        nextDueDate: occ1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
    initialExpenses: [
      {
        _id: makeObjectId(),
        userId,
        title: "Phone",
        category: "Utilities",
        amount: 40,
        date: occ1,
        recurringRuleId: ruleId,
        occurrenceDate: occ1,
      },
    ],
    onFindOneRule: (_filter, rules) => {
      // Simulate another process advancing the rule past occ1 after tx abort and before recovery's fresh read
      if (rules[0].nextDueDate?.getTime() === occ1.getTime()) {
        rules[0].nextDueDate = occ2;
        rules[0].lastGeneratedDate = occ1;
        rules[0].generatedCount = 1;
        rules[0].__v = 1;
      }
      return undefined;
    },
  });

  await recurringService.ensureRecurringIndexesReady();
  const syncResult = await recurringService.syncDueRecurringExpensesForUser(userId);

  assert.equal(syncResult.recoveredDuplicates, 0);
  assert.equal(syncResult.generatedCount, 0);

  const [rule] = harness.getRules();
  assert.equal(rule.generatedCount, 1);
  assert.equal(rule.nextDueDate.getTime(), occ2.getTime());
  assert.equal(rule.lastGeneratedDate.getTime(), occ1.getTime());
  assert.equal(rule.__v, 1);
  assert.equal(harness.getExpenses().length, 1);
});

test("16. Duplicate recovery rejects pre-existing Expense with mismatched date and preserves rule state", async (t) => {
  const userId = makeObjectId();
  const ruleId = makeObjectId();
  const occ1 = new Date(Date.UTC(2026, 0, 1));
  const wrongDate = new Date(Date.UTC(2025, 11, 31));

  const harness = setupMockMongoHarness(t, {
    initialRules: [
      {
        _id: ruleId,
        userId,
        title: "Insurance",
        category: "Bills",
        amount: 100,
        frequency: "monthly",
        anchorDay: 1,
        anchorMonth: 1,
        startDate: occ1,
        endDate: null,
        nextDueDate: occ1,
        lastGeneratedDate: null,
        generatedCount: 0,
        status: "active",
        processingLockToken: null,
        processingLockUntil: null,
        __v: 0,
      },
    ],
    initialExpenses: [
      {
        _id: makeObjectId(),
        userId,
        title: "Insurance",
        category: "Bills",
        amount: 100,
        date: wrongDate,
        recurringRuleId: ruleId,
        occurrenceDate: occ1,
      },
    ],
  });

  await recurringService.ensureRecurringIndexesReady();
  await assert.rejects(
    () => recurringService.syncDueRecurringExpensesForUser(userId),
    (err) => err && err.code === 11000
  );

  const [rule] = harness.getRules();
  assert.equal(rule.generatedCount, 0);
  assert.equal(rule.lastGeneratedDate, null);
  assert.equal(rule.nextDueDate.getTime(), occ1.getTime());
  assert.equal(rule.__v, 0);
  assert.equal(rule.processingLockToken, null);
  assert.equal(rule.processingLockUntil, null);
});
