import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStoreOverviewTrend,
  buildStoreOverviewWeeklyReports,
  excludeAdminStore,
  isStoreOverviewIncomplete,
  prioritizeIncompleteStores,
  summarizeStoreOverviewHistory,
  storeOverviewStatusLabel,
  type StoreOverviewHistoryRow,
  type StoreOverviewRow
} from "../src/lib/storeOverview.ts";

const row = (overrides: Partial<StoreOverviewRow>): StoreOverviewRow => ({
  store_id: "M001",
  store_name: "Store",
  session_name: null,
  status: "closed",
  started_at: null,
  ended_at: null,
  total_expected: 10,
  total_found: 10,
  total_missing: 0,
  total_surplus: 0,
  total_uncounted_non_imei: 0,
  ...overrides
});

const historyRow = (overrides: Partial<StoreOverviewHistoryRow>): StoreOverviewHistoryRow => ({
  ...row({}),
  session_id: "session-1",
  status: "closed",
  started_at: "2026-12-17T10:00:00.000Z",
  ...overrides
});

test("closed sessions with missing serial or uncounted non-IMEI remain incomplete", () => {
  const missingSerials = row({ total_missing: 1 });
  const uncountedNonImei = row({ total_uncounted_non_imei: 2 });
  assert.equal(isStoreOverviewIncomplete(missingSerials), true);
  assert.equal(storeOverviewStatusLabel(missingSerials), "Belum selesai");
  assert.equal(isStoreOverviewIncomplete(uncountedNonImei), true);
  assert.equal(storeOverviewStatusLabel(uncountedNonImei), "Belum selesai");
  assert.equal(storeOverviewStatusLabel(row({})), "Selesai 100%");
});

test("incomplete and not-started stores sort before completed stores", () => {
  const completed = row({ store_id: "M003", store_name: "Complete" });
  const incomplete = row({ store_id: "M002", store_name: "Incomplete", total_missing: 1 });
  const notStarted = row({ store_id: "M001", store_name: "Not started", status: "not_started" });
  assert.deepEqual(prioritizeIncompleteStores([completed, incomplete, notStarted]), [incomplete, notStarted, completed]);
  assert.equal(storeOverviewStatusLabel(notStarted), "Belum SO");
});

test("admin store is excluded from the TSH overview regardless of name casing", () => {
  const admin = row({ store_name: " Admin " });
  const regularStore = row({ store_id: "M002", store_name: "Erafone" });
  assert.deepEqual(excludeAdminStore([admin, regularStore]), [regularStore]);
});

test("history summary aggregates sessions, stores, status, and stock counts", () => {
  const completed = historyRow({
    session_id: "session-complete",
    store_id: "M001",
    total_expected: 20,
    total_found: 20
  });
  const active = historyRow({
    session_id: "session-active",
    store_id: "M001",
    status: "active",
    total_expected: 10,
    total_found: 4,
    total_missing: 6,
    total_uncounted_non_imei: 2,
    total_surplus: 1
  });
  const incomplete = historyRow({
    session_id: "session-incomplete",
    store_id: "M002",
    total_expected: 5,
    total_found: 4,
    total_missing: 1,
    total_surplus: 2
  });

  assert.deepEqual(summarizeStoreOverviewHistory([completed, active, incomplete]), {
    sessionCount: 3,
    storeCount: 2,
    completedCount: 1,
    activeCount: 1,
    incompleteCount: 1,
    totalExpected: 35,
    totalFound: 28,
    totalMissing: 7,
    totalSurplus: 3,
    totalUncountedNonImei: 2,
    progressPercent: 80
  });
  assert.equal(summarizeStoreOverviewHistory([]).progressPercent, 0);
});

test("history trend groups sessions by Jakarta week and marks completed sessions", () => {
  const rows = [
    historyRow({ session_id: "session-later", started_at: "2026-12-17T10:00:00.000Z" }),
    historyRow({ session_id: "session-earlier", started_at: "2026-12-15T10:00:00.000Z" }),
    historyRow({
      session_id: "session-incomplete",
      started_at: "2026-12-09T10:00:00.000Z",
      total_missing: 1
    })
  ];

  assert.deepEqual(buildStoreOverviewTrend(rows), [
    { weekStart: "2026-12-07", sessionCount: 1, completedCount: 0 },
    { weekStart: "2026-12-14", sessionCount: 2, completedCount: 2 }
  ]);
});

test("weekly reports group by Jakarta month and Monday-to-Sunday week", () => {
  const rows = [
    historyRow({
      session_id: "december-first",
      started_at: "2026-11-30T17:30:00.000Z",
      status: "closed"
    }),
    historyRow({
      session_id: "december-second",
      started_at: "2026-12-02T00:00:00.000Z",
      status: "active"
    }),
    historyRow({
      session_id: "january-session",
      store_id: "M002",
      store_name: "Another Store",
      started_at: "2027-01-03T17:30:00.000Z"
    })
  ];

  assert.deepEqual(buildStoreOverviewWeeklyReports(rows), [
    {
      monthKey: "2026-12",
      weekStart: "2026-11-30",
      weekEnd: "2026-12-06",
      sessionCount: 2,
      stores: [{
        store_id: "M001",
        store_name: "Store",
        sessionCount: 2,
        completedCount: 1,
        activeCount: 1,
        incompleteCount: 0
      }]
    },
    {
      monthKey: "2027-01",
      weekStart: "2027-01-04",
      weekEnd: "2027-01-10",
      sessionCount: 1,
      stores: [{
        store_id: "M002",
        store_name: "Another Store",
        sessionCount: 1,
        completedCount: 1,
        activeCount: 0,
        incompleteCount: 0
      }]
    }
  ]);
});
