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

export type StoreOverviewHistoryRow = Omit<StoreOverviewRow, "started_at" | "status"> & {
  session_id: string;
  status: "active" | "closed";
  started_at: string;
};

export type StoreOverviewHistorySummary = {
  sessionCount: number;
  storeCount: number;
  completedCount: number;
  activeCount: number;
  incompleteCount: number;
  totalExpected: number;
  totalFound: number;
  totalMissing: number;
  totalSurplus: number;
  totalUncountedNonImei: number;
  progressPercent: number;
};

export type StoreOverviewTrendPoint = {
  weekStart: string;
  sessionCount: number;
  completedCount: number;
};

export type StoreOverviewWeeklyStore = {
  store_id: string;
  store_name: string;
  sessionCount: number;
  completedCount: number;
  activeCount: number;
  incompleteCount: number;
};

export type StoreOverviewWeeklyReport = {
  monthKey: string;
  weekStart: string;
  weekEnd: string;
  sessionCount: number;
  stores: StoreOverviewWeeklyStore[];
};

function jakartaCalendarDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const year = Number(parts.find(part => part.type === "year")?.value);
  const month = Number(parts.find(part => part.type === "month")?.value);
  const day = Number(parts.find(part => part.type === "day")?.value);
  return new Date(Date.UTC(year, month - 1, day));
}

function mondayStart(date: Date) {
  const start = new Date(date);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return start;
}

function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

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

export function summarizeStoreOverviewHistory(rows: StoreOverviewHistoryRow[]): StoreOverviewHistorySummary {
  const summary = rows.reduce((totals, row) => {
    if (row.status === "active") totals.activeCount += 1;
    else if (isStoreOverviewIncomplete(row)) totals.incompleteCount += 1;
    else totals.completedCount += 1;

    totals.totalExpected += row.total_expected;
    totals.totalFound += row.total_found;
    totals.totalMissing += row.total_missing;
    totals.totalSurplus += row.total_surplus;
    totals.totalUncountedNonImei += row.total_uncounted_non_imei;
    return totals;
  }, {
    activeCount: 0,
    incompleteCount: 0,
    completedCount: 0,
    totalExpected: 0,
    totalFound: 0,
    totalMissing: 0,
    totalSurplus: 0,
    totalUncountedNonImei: 0
  });
  const totalExpected = summary.totalExpected;

  return {
    sessionCount: rows.length,
    storeCount: new Set(rows.map(row => row.store_id)).size,
    ...summary,
    progressPercent: totalExpected
      ? Math.min(Math.round(summary.totalFound / totalExpected * 100), 100)
      : 0
  };
}

export function buildStoreOverviewTrend(rows: StoreOverviewHistoryRow[]): StoreOverviewTrendPoint[] {
  const weeklyTotals = new Map<string, StoreOverviewTrendPoint>();

  for (const row of rows) {
    const calendarDate = jakartaCalendarDate(row.started_at);
    if (!calendarDate) continue;

    const weekStart = dateKey(mondayStart(calendarDate));
    const point = weeklyTotals.get(weekStart) ?? {
      weekStart,
      sessionCount: 0,
      completedCount: 0
    };
    point.sessionCount += 1;
    if (row.status === "closed" && !isStoreOverviewIncomplete(row)) point.completedCount += 1;
    weeklyTotals.set(weekStart, point);
  }

  return [...weeklyTotals.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
}

export function buildStoreOverviewWeeklyReports(rows: StoreOverviewHistoryRow[]): StoreOverviewWeeklyReport[] {
  const weeklyReports = new Map<string, {
    monthKey: string;
    weekStart: string;
    weekEnd: string;
    sessionCount: number;
    stores: Map<string, StoreOverviewWeeklyStore>;
  }>();

  for (const row of rows) {
    const calendarDate = jakartaCalendarDate(row.started_at);
    if (!calendarDate) continue;

    const monthKey = dateKey(calendarDate).slice(0, 7);
    const weekStartDate = mondayStart(calendarDate);
    const weekStart = dateKey(weekStartDate);
    const weekEndDate = new Date(weekStartDate);
    weekEndDate.setUTCDate(weekEndDate.getUTCDate() + 6);
    const reportKey = `${monthKey}:${weekStart}`;
    const report = weeklyReports.get(reportKey) ?? {
      monthKey,
      weekStart,
      weekEnd: dateKey(weekEndDate),
      sessionCount: 0,
      stores: new Map<string, StoreOverviewWeeklyStore>()
    };
    report.sessionCount += 1;

    const store = report.stores.get(row.store_id) ?? {
      store_id: row.store_id,
      store_name: row.store_name,
      sessionCount: 0,
      completedCount: 0,
      activeCount: 0,
      incompleteCount: 0
    };
    store.sessionCount += 1;
    if (row.status === "active") store.activeCount += 1;
    else if (isStoreOverviewIncomplete(row)) store.incompleteCount += 1;
    else store.completedCount += 1;
    report.stores.set(row.store_id, store);
    weeklyReports.set(reportKey, report);
  }

  return [...weeklyReports.values()]
    .map(report => ({
      monthKey: report.monthKey,
      weekStart: report.weekStart,
      weekEnd: report.weekEnd,
      sessionCount: report.sessionCount,
      stores: [...report.stores.values()].sort((a, b) => a.store_name.localeCompare(b.store_name))
    }))
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey) || a.weekStart.localeCompare(b.weekStart));
}

export function excludeAdminStore<T extends { store_name: string }>(rows: T[]): T[] {
  return rows.filter(row => !isAdminStoreName(row.store_name));
}
