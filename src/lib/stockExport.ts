export type StockExportRow = {
  imei: string;
  brand: string;
  type: string;
  found: boolean;
  method: string;
  time: string;
};

export type ExportSheet = {
  name: string;
  rows: Array<Array<string | number>>;
};

export function buildStockResultAndRecapSheets(
  stock: StockExportRow[],
  storeName: string,
  sessionName: string
): ExportSheet[] {
  const resultRows: Array<Array<string | number>> = [
    ["Toko", storeName],
    ["Sesi", sessionName],
    [],
    ["IMEI", "Brand", "Tipe", "Status", "Metode", "Waktu Scan"],
    ...stock.map(row => [
      row.imei,
      row.brand,
      row.type,
      row.found ? "Ditemukan" : "Belum ditemukan",
      row.method || "-",
      row.time || "-"
    ])
  ];
  const groups = new Map<string, { brand: string; type: string; total: number; found: number }>();
  for (const row of stock) {
    const key = JSON.stringify([row.brand, row.type]);
    const group = groups.get(key) || { brand: row.brand, type: row.type, total: 0, found: 0 };
    group.total++;
    if (row.found) group.found++;
    groups.set(key, group);
  }
  const foundCount = stock.filter(row => row.found).length;
  const progress = stock.length ? Math.round(foundCount / stock.length * 100) : 0;
  const recapRows: Array<Array<string | number>> = [
    ["Brand", "Tipe", "Total", "Ditemukan", "Belum", "Progress"],
    ...[...groups.values()].map(group => [
      group.brand,
      group.type,
      group.total,
      group.found,
      group.total - group.found,
      `${Math.round(group.found / group.total * 100)}%`
    ]),
    ["TOTAL", "", stock.length, foundCount, stock.length - foundCount, `${progress}%`]
  ];
  return [
    { name: "Hasil", rows: resultRows },
    { name: "Rekap", rows: recapRows }
  ];
}

export function excludeDuplicateScanEvents<T extends { result: string }>(events: T[]): T[] {
  return events.filter(event => event.result !== "duplicate");
}
