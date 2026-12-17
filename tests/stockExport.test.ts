import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOpnameMinutesSheet, buildStockResultAndRecapSheets, excludeDuplicateScanEvents, formatOpnameDate
} from "../src/lib/stockExport.ts";

test("result and recap export to separate sheets with matching totals", () => {
  const sheets = buildStockResultAndRecapSheets([
    { imei: "123456789012345", brand: "Brand A", type: "Model A", found: true, method: "Kamera", time: "2026-12-16T00:00:00Z" },
    { imei: "123456789012346", brand: "Brand A", type: "Model A", found: false, method: "", time: "" }
  ], "Toko A", "Opname pagi");

  assert.deepEqual(sheets.map(sheet => sheet.name), ["Hasil", "Rekap"]);
  assert.deepEqual(sheets[0].rows[4], ["123456789012345", "Brand A", "Model A", "Ditemukan", "Kamera", "2026-12-16T00:00:00Z"]);
  assert.deepEqual(sheets[1].rows[1], ["Brand A", "Model A", 2, 1, 1, "50%"]);
  assert.deepEqual(sheets[1].rows[2], ["TOTAL", "", 2, 1, 1, "50%"]);
});

test("duplicate scan events are omitted from downloadable results", () => {
  const events = [
    { id: "found", result: "found" },
    { id: "duplicate", result: "duplicate" },
    { id: "unlisted", result: "unlisted" }
  ];

  assert.deepEqual(excludeDuplicateScanEvents(events).map(event => event.id), ["found", "unlisted"]);
});

test("opname date includes the weekday in Indonesian local time", () => {
  assert.equal(formatOpnameDate("2026-12-17T00:00:00.000Z"), "Kamis, 17 Desember 2026");
});

test("opname minutes sheet follows the PDF sections and signature layout", () => {
  const sheet = buildOpnameMinutesSheet({
    storeName: "ERAFONE AND MORE CIPUTAT",
    storeCode: "M027",
    date: "17 Desember 2026",
    systemSerial: 2080,
    systemNonSerial: 634,
    physicalSerial: 6,
    physicalNonSerial: 0,
    missingSerial: 2074,
    unlistedSerial: 0,
    notes: "Catatan hasil pemeriksaan",
    preparedBy: "Nama Store Leader",
    witness: "Nama Saksi"
  });

  assert.equal(sheet.name, "Berita Acara");
  assert.equal(sheet.rows.length, 19);
  assert.ok(sheet.rows.every(row => row.length === 12));
  assert.equal(sheet.rows[2][0], "Hari & Tanggal");
  assert.equal(sheet.rows[2][5], "17 Desember 2026");
  assert.equal(sheet.rows[14][2], "17 Desember 2026");
  assert.equal(sheet.rows[7][0], "Stock by System Serial");
  assert.equal(sheet.rows[7][5], 2080);
  assert.equal(sheet.rows[12][5], "Catatan hasil pemeriksaan");
  assert.equal(sheet.rows[16].every(cell => cell === ""), true);
  assert.equal(sheet.rows[17][0], "Nama Store Leader");
  assert.equal(sheet.rows[18][8], "TSH");
});
