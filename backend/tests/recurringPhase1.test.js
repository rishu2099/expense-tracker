const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const Expense = require("../models/Expense");
const RecurringExpense = require("../models/RecurringExpense");
const scheduler = require("../services/recurringScheduler");

const {
  MAX_GENERATIONS_PER_SYNC,
  toUtcMidnightDate,
  formatUtcDateString,
  getDaysInUtcMonth,
  extractScheduleAnchors,
  computeNextOccurrenceDate,
  computeDueOccurrences,
  computeResumedNextDueDate,
} = scheduler;

const utcDate = (isoYmd) => new Date(`${isoYmd}T00:00:00.000Z`);

test("toUtcMidnightDate & formatUtcDateString: strict UTC semantics and input rejection", () => {
  const fromYmd = toUtcMidnightDate("2026-12-06");
  assert.equal(fromYmd.toISOString(), "2026-12-06T00:00:00.000Z");
  assert.equal(formatUtcDateString(fromYmd), "2026-12-06");

  // Date objects normalize strictly via UTC instant components (00:00:00.000Z)
  const lateUtcInstant = new Date("2026-12-06T23:59:59.999Z");
  assert.equal(
    toUtcMidnightDate(lateUtcInstant).toISOString(),
    "2026-12-06T00:00:00.000Z"
  );

  // Offset-bearing and timestamp strings are rejected cleanly
  for (const badInput of [
    "2026-12-06T22:30:00-05:00",
    "2026-12-06T00:00:00Z",
    "2026-12-06T00:00:00.000Z",
    "12/06/2026",
    "2026-02-29", // 2026 is not a leap year
    "2026-02-30",
    "2026-04-31",
    "2026-13-01",
    "1999-12-31",
    "2101-01-01",
    "",
    "   ",
    new Date("invalid"),
    new Date("1999-12-31T00:00:00.000Z"),
    new Date("2101-01-01T00:00:00.000Z"),
    1700000000000,
    true,
    null,
    undefined,
    {},
    [],
  ]) {
    assert.throws(
      () => toUtcMidnightDate(badInput),
      (err) => err instanceof Error && err.status === 400
    );
  }
});

test("getDaysInUtcMonth & extractScheduleAnchors: leap-year accuracy", () => {
  assert.equal(getDaysInUtcMonth(2024, 2), 29);
  assert.equal(getDaysInUtcMonth(2025, 2), 28);
  assert.equal(getDaysInUtcMonth(2000, 2), 29);
  assert.equal(getDaysInUtcMonth(2100, 2), 28);
  assert.deepEqual(extractScheduleAnchors("2024-02-29"), {
    anchorDay: 29,
    anchorMonth: 2,
  });
});

test("computeDueOccurrences: all four frequencies, month-end anchoring, and leap years", () => {
  // Daily
  const daily = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "daily",
      startDate: "2026-03-01",
      nextDueDate: utcDate("2026-03-01"),
      anchorDay: 1,
      anchorMonth: 3,
    },
    asOfDate: "2026-03-03",
  });
  assert.deepEqual(daily.dueDates.map(formatUtcDateString), [
    "2026-03-01",
    "2026-03-02",
    "2026-03-03",
  ]);
  assert.equal(formatUtcDateString(daily.nextDueDate), "2026-03-04");
  assert.equal(daily.nextStatus, "active");

  // Weekly
  const weekly = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "weekly",
      startDate: "2026-01-05",
      nextDueDate: utcDate("2026-01-05"),
      anchorDay: 5,
      anchorMonth: 1,
    },
    asOfDate: "2026-01-20",
  });
  assert.deepEqual(weekly.dueDates.map(formatUtcDateString), [
    "2026-01-05",
    "2026-01-12",
    "2026-01-19",
  ]);
  assert.equal(formatUtcDateString(weekly.nextDueDate), "2026-01-26");

  // Monthly non-leap month-end anchoring: Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31
  const monthlyNonLeap = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-01-31",
      nextDueDate: utcDate("2026-01-31"),
      anchorDay: 31,
      anchorMonth: 1,
    },
    asOfDate: "2026-05-31",
  });
  assert.deepEqual(monthlyNonLeap.dueDates.map(formatUtcDateString), [
    "2026-01-31",
    "2026-02-28",
    "2026-03-31",
    "2026-04-30",
    "2026-05-31",
  ]);
  assert.equal(formatUtcDateString(monthlyNonLeap.nextDueDate), "2026-06-30");

  // Monthly leap-year Feb 29 -> Mar 31
  const monthlyLeap = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2024-01-31",
      nextDueDate: utcDate("2024-01-31"),
      anchorDay: 31,
      anchorMonth: 1,
    },
    asOfDate: "2024-03-31",
  });
  assert.deepEqual(monthlyLeap.dueDates.map(formatUtcDateString), [
    "2024-01-31",
    "2024-02-29",
    "2024-03-31",
  ]);

  // Yearly leap-day: 2024-02-29 -> 2025-02-28 -> ... -> 2028-02-29
  const yearlyLeap = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "yearly",
      startDate: "2024-02-29",
      nextDueDate: utcDate("2024-02-29"),
      anchorDay: 29,
      anchorMonth: 2,
    },
    asOfDate: "2028-03-01",
  });
  assert.deepEqual(yearlyLeap.dueDates.map(formatUtcDateString), [
    "2024-02-29",
    "2025-02-28",
    "2026-02-28",
    "2027-02-28",
    "2028-02-29",
  ]);
  assert.equal(formatUtcDateString(yearlyLeap.nextDueDate), "2029-02-28");
});

test("computeDueOccurrences: strict active nextDueDate & anchor validation", () => {
  const baseRule = {
    status: "active",
    frequency: "monthly",
    startDate: "2026-05-10",
    anchorDay: 10,
    anchorMonth: 5,
  };

  // Missing, Invalid Date, non-Date, out-of-range year, non-midnight, pre-start nextDueDate
  for (const badNext of [
    null,
    undefined,
    new Date("invalid"),
    "2026-05-10",
    1778371200000,
    true,
    {},
    new Date("1999-12-31T00:00:00.000Z"),
    new Date("2101-01-01T00:00:00.000Z"),
    new Date("2026-05-10T00:00:00.001Z"),
    new Date("2026-05-10T12:00:00.000Z"),
    new Date("2026-05-09T00:00:00.000Z"), // nextDueDate < startDate
  ]) {
    assert.throws(
      () =>
        computeDueOccurrences({
          rule: { ...baseRule, nextDueDate: badNext },
          asOfDate: "2026-05-10",
        }),
      (err) => err instanceof Error && err.status === 400
    );
  }

  // Monthly/yearly without anchorDay/anchorMonth AND without startDate must reject (never arbitrarily substitute)
  assert.throws(
    () =>
      computeDueOccurrences({
        rule: {
          status: "active",
          frequency: "monthly",
          nextDueDate: utcDate("2026-05-10"),
        },
        asOfDate: "2026-05-10",
      }),
    (err) => err instanceof Error && err.status === 400
  );

  // Valid nextDueDate === startDate on same-day creation generates [2026-05-10]
  const sameDay = computeDueOccurrences({
    rule: { ...baseRule, nextDueDate: utcDate("2026-05-10") },
    asOfDate: "2026-05-10",
  });
  assert.deepEqual(sameDay.dueDates.map(formatUtcDateString), ["2026-05-10"]);
  assert.equal(formatUtcDateString(sameDay.nextDueDate), "2026-06-10");
  assert.equal(sameDay.nextStatus, "active");
});

test("computeDueOccurrences: hard 60-occurrence cap cannot be bypassed and backlog continues cleanly", () => {
  const dailyRule = {
    status: "active",
    frequency: "daily",
    startDate: "2026-01-01",
    nextDueDate: utcDate("2026-01-01"),
    anchorDay: 1,
    anchorMonth: 1,
  };

  for (const badMax of [61, 100, Infinity, -Infinity, 0, -1, 1.5, NaN, "60", true, null]) {
    assert.throws(
      () =>
        computeDueOccurrences({
          rule: dailyRule,
          asOfDate: "2026-03-16",
          maxOccurrences: badMax,
        }),
      (err) => err instanceof Error && err.status === 400
    );
  }

  // 75 due daily days: 2026-01-01 through 2026-03-16 (31 + 28 + 16 = 75 days)
  const run1 = computeDueOccurrences({
    rule: dailyRule,
    asOfDate: "2026-03-16",
  });
  assert.equal(run1.dueDates.length, MAX_GENERATIONS_PER_SYNC);
  assert.equal(formatUtcDateString(run1.dueDates[0]), "2026-01-01");
  assert.equal(formatUtcDateString(run1.dueDates[59]), "2026-03-01");
  assert.equal(formatUtcDateString(run1.nextDueDate), "2026-03-02");
  assert.equal(run1.nextStatus, "active");
  assert.equal(run1.hasMoreBacklog, true);

  const run2 = computeDueOccurrences({
    rule: { ...dailyRule, nextDueDate: run1.nextDueDate },
    asOfDate: "2026-03-16",
  });
  assert.equal(run2.dueDates.length, 15);
  assert.equal(formatUtcDateString(run2.dueDates[0]), "2026-03-02");
  assert.equal(formatUtcDateString(run2.dueDates[14]), "2026-03-16");
  assert.equal(formatUtcDateString(run2.nextDueDate), "2026-03-17");
  assert.equal(run2.nextStatus, "active");
  assert.equal(run2.hasMoreBacklog, false);

  // endDate + 60-cap interaction: >60 due occurrences before endDate with asOfDate > endDate
  const cappedWithEnd = {
    ...dailyRule,
    endDate: "2026-03-16",
  };
  const endRun1 = computeDueOccurrences({
    rule: cappedWithEnd,
    asOfDate: "2026-06-01",
  });
  assert.equal(endRun1.dueDates.length, MAX_GENERATIONS_PER_SYNC);
  assert.equal(formatUtcDateString(endRun1.nextDueDate), "2026-03-02");
  assert.equal(endRun1.nextStatus, "active");
  assert.equal(endRun1.hasMoreBacklog, true);

  const endRun2 = computeDueOccurrences({
    rule: { ...cappedWithEnd, nextDueDate: endRun1.nextDueDate },
    asOfDate: "2026-06-01",
  });
  assert.equal(endRun2.dueDates.length, 15);
  assert.equal(formatUtcDateString(endRun2.dueDates[0]), "2026-03-02");
  assert.equal(formatUtcDateString(endRun2.dueDates[14]), "2026-03-16");
  assert.equal(endRun2.nextDueDate, null);
  assert.equal(endRun2.nextStatus, "completed");
  assert.equal(endRun2.hasMoreBacklog, false);
});

test("computeDueOccurrences: endDate edge cases, future startDate, paused/completed, and 2100 boundary", () => {
  // Future startDate -> no generations, stays active
  const future = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-12-20",
      nextDueDate: utcDate("2026-12-20"),
    },
    asOfDate: "2026-12-06",
  });
  assert.deepEqual(future.dueDates, []);
  assert.equal(formatUtcDateString(future.nextDueDate), "2026-12-20");
  assert.equal(future.nextStatus, "active");

  // Case A: nextDueDate > endDate immediately completes with zero generations
  const alreadyPastEnd = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-01-15",
      endDate: "2026-03-15",
      nextDueDate: utcDate("2026-04-15"),
      anchorDay: 15,
      anchorMonth: 1,
    },
    asOfDate: "2026-02-01",
  });
  assert.deepEqual(alreadyPastEnd.dueDates, []);
  assert.equal(alreadyPastEnd.nextDueDate, null);
  assert.equal(alreadyPastEnd.nextStatus, "completed");
  assert.equal(alreadyPastEnd.hasMoreBacklog, false);

  // Case B1: nextDueDate === endDate while asOfDate < endDate -> waits actively
  const exactEndFuture = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-01-15",
      endDate: "2026-03-15",
      nextDueDate: utcDate("2026-03-15"),
    },
    asOfDate: "2026-03-14",
  });
  assert.deepEqual(exactEndFuture.dueDates, []);
  assert.equal(formatUtcDateString(exactEndFuture.nextDueDate), "2026-03-15");
  assert.equal(exactEndFuture.nextStatus, "active");

  // Case B2: nextDueDate === endDate and asOfDate >= endDate -> generates final occurrence and completes
  const exactEndDue = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-01-15",
      endDate: "2026-03-15",
      nextDueDate: utcDate("2026-03-15"),
    },
    asOfDate: "2026-03-15",
  });
  assert.deepEqual(exactEndDue.dueDates.map(formatUtcDateString), ["2026-03-15"]);
  assert.equal(exactEndDue.nextDueDate, null);
  assert.equal(exactEndDue.nextStatus, "completed");

  // Case C: nextDueDate < endDate && asOfDate > endDate -> stops at endDate and completes
  const beforeEndAsOfAfter = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2026-01-15",
      endDate: "2026-03-15",
      nextDueDate: utcDate("2026-01-15"),
    },
    asOfDate: "2026-06-01",
  });
  assert.deepEqual(beforeEndAsOfAfter.dueDates.map(formatUtcDateString), [
    "2026-01-15",
    "2026-02-15",
    "2026-03-15",
  ]);
  assert.equal(beforeEndAsOfAfter.nextDueDate, null);
  assert.equal(beforeEndAsOfAfter.nextStatus, "completed");

  // Paused and completed rules produce zero occurrences, return cloned/null nextDueDate, and reject malformed dates
  const pausedNextRef = utcDate("2026-01-01");
  const pausedRes = computeDueOccurrences({
    rule: {
      status: "paused",
      frequency: "daily",
      startDate: "2026-01-01",
      nextDueDate: pausedNextRef,
    },
    asOfDate: "2026-05-01",
  });
  assert.deepEqual(pausedRes.dueDates, []);
  assert.equal(pausedRes.nextStatus, "paused");
  assert.equal(pausedRes.nextDueDate.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.notEqual(pausedRes.nextDueDate, pausedNextRef);

  for (const badPausedNext of [
    null,
    undefined,
    new Date("invalid"),
    new Date("2026-01-01T12:00:00.000Z"),
    new Date("2025-12-31T00:00:00.000Z"), // < startDate
  ]) {
    assert.throws(
      () =>
        computeDueOccurrences({
          rule: {
            status: "paused",
            frequency: "daily",
            startDate: "2026-01-01",
            nextDueDate: badPausedNext,
          },
          asOfDate: "2026-05-01",
        }),
      (err) => err instanceof Error && err.status === 400
    );
  }

  const completedRes = computeDueOccurrences({
    rule: {
      status: "completed",
      frequency: "daily",
      startDate: "2026-01-01",
      nextDueDate: null,
    },
    asOfDate: "2026-05-01",
  });
  assert.deepEqual(completedRes.dueDates, []);
  assert.equal(completedRes.nextDueDate, null);
  assert.equal(completedRes.nextStatus, "completed");

  assert.throws(
    () =>
      computeDueOccurrences({
        rule: {
          status: "completed",
          frequency: "daily",
          startDate: "2026-01-01",
          nextDueDate: utcDate("2026-02-01"),
        },
        asOfDate: "2026-05-01",
      }),
    (err) => err instanceof Error && err.status === 400
  );

  // Max year 2100 boundary: computeNextOccurrenceDate throws SCHEDULE_YEAR_LIMIT; computeDueOccurrences completes cleanly
  assert.throws(
    () =>
      computeNextOccurrenceDate({
        currentDueDate: "2100-12-31",
        frequency: "daily",
        anchorDay: 31,
        anchorMonth: 12,
      }),
    (err) => err.status === 400 && err.code === "SCHEDULE_YEAR_LIMIT"
  );

  const year2100Monthly = computeDueOccurrences({
    rule: {
      status: "active",
      frequency: "monthly",
      startDate: "2100-11-30",
      nextDueDate: utcDate("2100-11-30"),
      anchorDay: 31,
      anchorMonth: 11,
    },
    asOfDate: "2100-12-31",
  });
  assert.deepEqual(year2100Monthly.dueDates.map(formatUtcDateString), [
    "2100-11-30",
    "2100-12-31",
  ]);
  assert.equal(year2100Monthly.nextDueDate, null);
  assert.equal(year2100Monthly.nextStatus, "completed");
});

test("computeResumedNextDueDate: upfront validation, O(1) multi-decade pauses, and explicit boundaries", () => {
  // Invalid resume inputs rejected predictably with status 400
  for (const badCall of [
    () => computeResumedNextDueDate({ rule: null, resumeDate: "2026-05-01" }),
    () =>
      computeResumedNextDueDate({
        rule: { frequency: "hourly", startDate: "2026-01-01" },
        resumeDate: "2026-05-01",
      }),
    () =>
      computeResumedNextDueDate({
        rule: { frequency: "monthly", startDate: "2026-01-01", anchorDay: 32 },
        resumeDate: "2026-05-01",
      }),
    () =>
      computeResumedNextDueDate({
        rule: { frequency: "yearly", startDate: "2026-01-01", anchorMonth: 13 },
        resumeDate: "2026-05-01",
      }),
    () =>
      computeResumedNextDueDate({
        rule: { frequency: "daily" }, // missing both startDate and nextDueDate
        resumeDate: "2026-05-01",
      }),
    () =>
      computeResumedNextDueDate({
        rule: { frequency: "daily", startDate: "2026-01-01" },
        resumeDate: "2026-02-30",
      }),
    () =>
      computeResumedNextDueDate({
        rule: {
          frequency: "daily",
          startDate: "2026-05-10",
          nextDueDate: utcDate("2026-05-09"),
        },
        resumeDate: "2026-05-15",
      }),
    () =>
      computeResumedNextDueDate({
        rule: {
          frequency: "daily",
          startDate: "2026-05-10",
          endDate: "2026-05-09",
        },
        resumeDate: "2026-05-15",
      }),
    () =>
      computeResumedNextDueDate({
        rule: {
          status: "completed",
          frequency: "daily",
          startDate: "2026-01-01",
          nextDueDate: null,
        },
        resumeDate: "2026-05-15",
      }),
  ]) {
    assert.throws(badCall, (err) => err instanceof Error && err.status === 400);
  }

  // Resume exactly on endDate -> active on endDate
  const onEnd = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2026-01-15",
      nextDueDate: utcDate("2026-02-15"),
      endDate: "2026-05-15",
    },
    resumeDate: "2026-05-15",
  });
  assert.equal(formatUtcDateString(onEnd.nextDueDate), "2026-05-15");
  assert.equal(onEnd.nextStatus, "active");

  // Resume one day after endDate -> completed / null
  const afterEnd = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2026-01-15",
      nextDueDate: utcDate("2026-02-15"),
      endDate: "2026-05-15",
    },
    resumeDate: "2026-05-16",
  });
  assert.equal(afterEnd.nextDueDate, null);
  assert.equal(afterEnd.nextStatus, "completed");

  // Resume date earlier than nextDueDate preserves nextDueDate
  const earlierResume = computeResumedNextDueDate({
    rule: {
      status: "paused",
      frequency: "monthly",
      startDate: "2026-01-15",
      nextDueDate: utcDate("2026-06-15"),
    },
    resumeDate: "2026-04-01",
  });
  assert.equal(formatUtcDateString(earlierResume.nextDueDate), "2026-06-15");
  assert.equal(earlierResume.nextStatus, "active");

  // Resume date equal to nextDueDate -> preserved cleanly
  const sameAsNext = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2026-01-15",
      nextDueDate: utcDate("2026-06-15"),
    },
    resumeDate: "2026-06-15",
  });
  assert.equal(formatUtcDateString(sameAsNext.nextDueDate), "2026-06-15");
  assert.equal(sameAsNext.nextStatus, "active");

  // Monthly Dec 31, 2100 boundary
  const dec2100Anchored31 = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2090-01-31",
      nextDueDate: utcDate("2100-11-30"),
      anchorDay: 31,
      anchorMonth: 1,
    },
    resumeDate: "2100-12-31",
  });
  assert.equal(formatUtcDateString(dec2100Anchored31.nextDueDate), "2100-12-31");
  assert.equal(dec2100Anchored31.nextStatus, "active");

  const dec2100Overflow = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2090-01-15",
      nextDueDate: utcDate("2100-11-15"),
      anchorDay: 15,
      anchorMonth: 1,
    },
    resumeDate: "2100-12-20",
  });
  assert.equal(dec2100Overflow.nextDueDate, null);
  assert.equal(dec2100Overflow.nextStatus, "completed");

  // Yearly December anchor near 2100
  const yearlyDecActive = computeResumedNextDueDate({
    rule: {
      frequency: "yearly",
      startDate: "2090-12-20",
      nextDueDate: utcDate("2095-12-20"),
      anchorDay: 20,
      anchorMonth: 12,
    },
    resumeDate: "2100-12-20",
  });
  assert.equal(formatUtcDateString(yearlyDecActive.nextDueDate), "2100-12-20");
  assert.equal(yearlyDecActive.nextStatus, "active");

  const yearlyDecOverflow = computeResumedNextDueDate({
    rule: {
      frequency: "yearly",
      startDate: "2090-12-20",
      nextDueDate: utcDate("2095-12-20"),
      anchorDay: 20,
      anchorMonth: 12,
    },
    resumeDate: "2100-12-21",
  });
  assert.equal(yearlyDecOverflow.nextDueDate, null);
  assert.equal(yearlyDecOverflow.nextStatus, "completed");

  // Resume after final supported weekly occurrence in 2100
  const weeklyEnd2100 = computeResumedNextDueDate({
    rule: {
      frequency: "weekly",
      startDate: "2100-12-04",
      nextDueDate: utcDate("2100-12-25"),
    },
    resumeDate: "2100-12-28",
  });
  assert.equal(weeklyEnd2100.nextDueDate, null);
  assert.equal(weeklyEnd2100.nextStatus, "completed");

  // Multi-decade O(1) pause tests (50-year monthly, 16-year leap yearly, 20-year daily & weekly)
  const fiftyYrMonthly = computeResumedNextDueDate({
    rule: {
      frequency: "monthly",
      startDate: "2026-01-31",
      nextDueDate: utcDate("2026-02-28"),
      anchorDay: 31,
      anchorMonth: 1,
    },
    resumeDate: "2076-04-10",
  });
  assert.equal(formatUtcDateString(fiftyYrMonthly.nextDueDate), "2076-04-30");

  const sixteenYrLeap = computeResumedNextDueDate({
    rule: {
      frequency: "yearly",
      startDate: "2024-02-29",
      nextDueDate: utcDate("2025-02-28"),
      anchorDay: 29,
      anchorMonth: 2,
    },
    resumeDate: "2040-01-01",
  });
  assert.equal(formatUtcDateString(sixteenYrLeap.nextDueDate), "2040-02-29");

  // Yearly leap-day 2024-02-29 resumed on 2025-03-01 produces 2026-02-28
  const nonLeapResume = computeResumedNextDueDate({
    rule: {
      status: "paused",
      frequency: "yearly",
      startDate: "2024-02-29",
      nextDueDate: utcDate("2025-02-28"),
      anchorDay: 29,
      anchorMonth: 2,
    },
    resumeDate: "2025-03-01",
  });
  assert.equal(formatUtcDateString(nonLeapResume.nextDueDate), "2026-02-28");
  assert.equal(nonLeapResume.nextStatus, "active");

  const twentyYrDaily = computeResumedNextDueDate({
    rule: {
      status: "paused",
      frequency: "daily",
      startDate: "2026-01-01",
      nextDueDate: utcDate("2026-01-05"),
    },
    resumeDate: "2046-06-15",
  });
  assert.equal(formatUtcDateString(twentyYrDaily.nextDueDate), "2046-06-15");
  assert.equal(twentyYrDaily.nextStatus, "active");

  const twentyYrWeekly = computeResumedNextDueDate({
    rule: {
      frequency: "weekly",
      startDate: "2026-01-05", // Monday
      nextDueDate: utcDate("2026-01-12"),
    },
    resumeDate: "2046-01-10", // Wednesday -> next Monday 2046-01-15
  });
  assert.equal(formatUtcDateString(twentyYrWeekly.nextDueDate), "2046-01-15");
  assert.equal(twentyYrWeekly.nextDueDate.getUTCDay(), 1);
});

test("Determinism and input immutability", () => {
  const inputRule = Object.freeze({
    status: "active",
    frequency: "monthly",
    startDate: "2026-01-31",
    nextDueDate: utcDate("2026-01-31"),
    endDate: "2026-04-30",
    anchorDay: 31,
    anchorMonth: 1,
  });

  const first = computeDueOccurrences({ rule: inputRule, asOfDate: "2026-04-30" });
  const second = computeDueOccurrences({ rule: inputRule, asOfDate: "2026-04-30" });

  assert.deepEqual(first, second);
  assert.equal(first.dueDates.length, 4);
  assert.equal(first.nextStatus, "completed");
});

test("Expense model: manual compatibility, both-or-neither validation, safe cast handling, and partial index", async () => {
  const userId = new mongoose.Types.ObjectId();
  const ruleId = new mongoose.Types.ObjectId();

  // Existing manual expense pattern validates cleanly without new fields
  const manual = new Expense({
    userId,
    category: "Food",
    amount: 25.5,
    date: new Date("2026-12-06"),
  });
  await manual.validate();
  assert.equal(manual.recurringRuleId, null);
  assert.equal(manual.occurrenceDate, null);

  // Generated recurring expense validates and UTC-normalizes occurrenceDate
  const generated = new Expense({
    userId,
    title: "Netflix",
    description: "Monthly plan",
    category: "Entertainment",
    amount: 15.99,
    date: utcDate("2026-12-06"),
    recurringRuleId: ruleId,
    occurrenceDate: new Date("2026-12-06T18:30:00.000Z"),
  });
  await generated.validate();
  assert.equal(generated.occurrenceDate.toISOString(), "2026-12-06T00:00:00.000Z");

  // Half-set recurring metadata rejected
  await assert.rejects(() =>
    new Expense({ userId, category: "Food", amount: 10, recurringRuleId: ruleId }).validate()
  );
  await assert.rejects(() =>
    new Expense({
      userId,
      category: "Food",
      amount: 10,
      occurrenceDate: utcDate("2026-12-06"),
    }).validate()
  );

  // Invalid Date / cast error reports Mongoose ValidationError cleanly (no uncaught TypeError)
  await assert.rejects(
    () =>
      new Expense({
        userId,
        category: "Food",
        amount: 10,
        recurringRuleId: ruleId,
        occurrenceDate: new Date("invalid"),
      }).validate(),
    (err) => err instanceof mongoose.Error.ValidationError
  );
  await assert.rejects(
    () =>
      new Expense({
        userId,
        category: "Food",
        amount: 10,
        recurringRuleId: ruleId,
        occurrenceDate: "not-a-date",
      }).validate(),
    (err) => err instanceof mongoose.Error.ValidationError
  );

  // Verify existing fields, existing index, and partial unique index metadata
  assert.ok(Expense.schema.path("userId"));
  assert.ok(Expense.schema.path("icon"));
  assert.ok(Expense.schema.path("category"));
  assert.ok(Expense.schema.path("amount"));
  assert.ok(Expense.schema.path("date"));

  const indexes = Expense.schema.indexes();
  assert.ok(
    indexes.some(([spec]) => spec.userId === 1 && spec.date === -1),
    "Existing { userId: 1, date: -1 } index must be preserved"
  );
  const partialIdx = indexes.find(
    ([spec]) =>
      spec.userId === 1 &&
      spec.recurringRuleId === 1 &&
      spec.occurrenceDate === 1
  );
  assert.ok(partialIdx, "Partial unique index must be defined on ExpenseSchema");
  assert.equal(partialIdx[1].unique, true);
  assert.deepEqual(partialIdx[1].partialFilterExpression, {
    recurringRuleId: { $type: "objectId" },
    occurrenceDate: { $type: "date" },
  });
});

test("RecurringExpense model: server-derived anchors, status/history invariants, and safe pre-validate error handling", async () => {
  const userId = new mongoose.Types.ObjectId();

  // Client-supplied anchorDay/anchorMonth are overridden deterministically from UTC startDate
  const activeRule = new RecurringExpense({
    userId,
    title: "Rent",
    category: "Housing",
    amount: 1200,
    frequency: "monthly",
    startDate: new Date("2026-01-31T14:20:00.000Z"),
    anchorDay: 1,
    anchorMonth: 12,
  });
  await activeRule.validate();
  assert.equal(activeRule.startDate.toISOString(), "2026-01-31T00:00:00.000Z");
  assert.equal(activeRule.nextDueDate.toISOString(), "2026-01-31T00:00:00.000Z");
  assert.equal(activeRule.anchorDay, 31);
  assert.equal(activeRule.anchorMonth, 1);

  // Valid paused rule with 0 generations and completed rule with 0 generations (paused past endDate)
  await new RecurringExpense({
    userId,
    title: "Gym",
    category: "Fitness",
    amount: 50,
    frequency: "monthly",
    startDate: utcDate("2026-01-10"),
    status: "paused",
    generatedCount: 0,
    lastGeneratedDate: null,
  }).validate();

  await new RecurringExpense({
    userId,
    title: "Temporary Pass",
    category: "Travel",
    amount: 40,
    frequency: "weekly",
    startDate: utcDate("2026-01-01"),
    endDate: utcDate("2026-01-15"),
    status: "completed",
    nextDueDate: null,
    generatedCount: 0,
    lastGeneratedDate: null,
  }).validate();

  // Valid rule with generatedCount > 0 and consistent lastGeneratedDate
  await new RecurringExpense({
    userId,
    title: "Netflix",
    category: "Entertainment",
    amount: 15,
    frequency: "monthly",
    startDate: utcDate("2026-01-01"),
    nextDueDate: utcDate("2026-02-01"),
    generatedCount: 1,
    lastGeneratedDate: utcDate("2026-01-01"),
  }).validate();

  // Reject reserved __overall__ category, invalid status/nextDueDate/lastGeneratedDate combinations
  for (const invalidData of [
    { category: "__overall__" },
    { amount: 0 },
    { endDate: utcDate("2025-12-31") },
    { status: "completed", nextDueDate: utcDate("2026-02-01") },
    { generatedCount: 0, lastGeneratedDate: utcDate("2026-01-01") },
    { generatedCount: 1, lastGeneratedDate: null },
    { generatedCount: 1, lastGeneratedDate: utcDate("2026-02-01"), nextDueDate: utcDate("2026-02-01") },
    { generatedCount: 1, lastGeneratedDate: utcDate("2025-12-31") },
    { startDate: new Date("invalid") },
    { startDate: "not-a-date" },
    { endDate: "not-a-date" },
  ]) {
    const doc = new RecurringExpense({
      userId,
      title: "Test Rule",
      category: "Utilities",
      amount: 100,
      frequency: "monthly",
      startDate: utcDate("2026-01-01"),
      ...invalidData,
    });
    await assert.rejects(
      () => doc.validate(),
      (err) => err instanceof mongoose.Error.ValidationError
    );
  }

  // Existing document (isNew === false) with active status and null nextDueDate must reject
  const existingActiveNullNext = new RecurringExpense({
    userId,
    title: "Existing Rule",
    category: "Utilities",
    amount: 100,
    frequency: "monthly",
    startDate: utcDate("2026-01-01"),
    nextDueDate: utcDate("2026-02-01"),
  });
  existingActiveNullNext.isNew = false;
  existingActiveNullNext.nextDueDate = null;
  await assert.rejects(
    () => existingActiveNullNext.validate(),
    (err) => err instanceof mongoose.Error.ValidationError
  );
});
