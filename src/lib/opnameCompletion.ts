export type OpnameCompletionState = {
  status: "active" | "closed";
  total_expected: number;
  total_found: number;
  uncounted_non_imei?: number;
  missing_non_imei?: number;
};

export function isOpnameComplete(row: OpnameCompletionState) {
  return row.status === "closed"
    && row.total_expected <= row.total_found
    && (row.uncounted_non_imei ?? 0) === 0
    && (row.missing_non_imei ?? 0) === 0;
}
