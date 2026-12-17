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

export function formatOpnameDate(value: string): string {
  return new Date(value).toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric"
  });
}

export type OpnameMinutesData = {
  storeName: string;
  storeCode: string;
  date: string;
  systemSerial: number;
  systemNonSerial: number;
  physicalSerial: number;
  physicalNonSerial: number;
  missingSerial: number;
  unlistedSerial: number;
  notes: string;
  preparedBy: string;
  witness: string;
};

export function buildOpnameMinutesSheet(data: OpnameMinutesData): ExportSheet {
  const row = (...cells: Array<string | number>) => [
    ...cells,
    ...Array.from({ length: Math.max(0, 12 - cells.length) }, () => "")
  ];
  const labelValue = (label: string, value: string | number) => {
    const cells: Array<string | number> = Array.from({ length: 12 }, () => "");
    cells[0] = label;
    cells[4] = ":";
    cells[5] = value;
    return cells;
  };

  return {
    name: "Berita Acara",
    rows: [
      row("BERITA ACARA STOCK OPNAME ERAFONE"),
      row(),
      labelValue("Hari & Tanggal", data.date),
      labelValue("Kode Outlet", data.storeCode),
      labelValue("Nama Outlet", data.storeName),
      row(),
      row("Hasil Stock Opname Stock Serial dan Stock Non Serial dengan detail sebagai berikut :"),
      labelValue("Stock by System Serial", data.systemSerial),
      labelValue("Stock by System Non Serial", data.systemNonSerial),
      labelValue("Stock fisik Serial", data.physicalSerial),
      labelValue("Stock fisik Non Serial", data.physicalNonSerial),
      labelValue("Selisih Serial / Tidak terdaftar", `${data.missingSerial} / ${data.unlistedSerial}`),
      labelValue("Remark / Keterangan", data.notes || "-"),
      row(),
      row("Tanggal,", "", data.date, "", "", "", "", "", "Mengetahui"),
      row(),
      row(),
      row(data.preparedBy || "-", "", "", "", data.witness || "-", "", "", "", ""),
      row("Store Leader", "", "", "", "ERO PIC", "", "", "", "TSH")
    ]
  };
}
