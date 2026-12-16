import assert from "node:assert/strict";
import test from "node:test";
import { buildStockResultAndRecapSheets, excludeDuplicateScanEvents } from "../src/lib/stockExport.ts";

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
