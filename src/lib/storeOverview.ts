import { isAdminStoreName } from "./storeName.ts";

export type StoreOverviewRow = {
  store_id: string;
  store_name: string;
  session_name: string | null;
  status: "active" | "closed" | "not_started";
  started_at: string | null;
  ended_at: string | null;
  total_expected: number;
  total_found: number;
  total_missing: number;
  total_surplus: number;
  total_uncounted_non_imei: number;
};

export function isStoreOverviewIncomplete(row: StoreOverviewRow) {
  return row.status !== "closed" || row.total_missing > 0 || row.total_uncounted_non_imei > 0;
}

export function storeOverviewStatusLabel(row: StoreOverviewRow) {
  if (row.status === "active") return "Sedang SO";
  if (row.status === "not_started") return "Belum SO";
  return isStoreOverviewIncomplete(row) ? "Belum selesai" : "Selesai 100%";
}

export function prioritizeIncompleteStores(rows: StoreOverviewRow[]) {
  return [...rows].sort((a, b) => Number(isStoreOverviewIncomplete(b)) - Number(isStoreOverviewIncomplete(a))
    || a.store_name.localeCompare(b.store_name));
}

export function excludeAdminStore(rows: StoreOverviewRow[]) {
  return rows.filter(row => !isAdminStoreName(row.store_name));
}
