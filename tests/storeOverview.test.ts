import assert from "node:assert/strict";
import test from "node:test";
import {
  excludeAdminStore,
  isStoreOverviewIncomplete,
  prioritizeIncompleteStores,
  storeOverviewStatusLabel,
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
