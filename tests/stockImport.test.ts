import assert from "node:assert/strict";
import test from "node:test";
import {
  hasImeiMasterHeaders, imeiMatchKey, normalizeImei, parseDelimitedText,
  parseImeiMaster, parseNonImeiMaster
} from "../src/lib/stockImport.ts";

test("IMEI serial falls back in the configured column priority and skips rows with no reference", () => {
  const parsed = parseImeiMaster([
    ["ManufSerialNumber", "SN Fisik", "Serial Number", "Brand Name", "Article Description"],
    ["MANUF/12345", "FISIK/12345", "SERIAL*12345", "Brand A", "Item A"],
    ["", "FISIK23456", "SERIAL23456", "Brand B", "Item B"],
    ["", "", "SERIAL34567", "Brand C", "Item C"],
    ["", "", "", "Brand D", "Item without serial"],
    ["", "", "", "", ""]
  ]);

  assert.deepEqual(parsed.items.map(item => item.imei), ["MANUF/12345", "FISIK23456", "SERIAL34567"]);
  assert.equal(parsed.rowsWithoutSerial, 1);
  assert.equal(parsed.rowsRead, 4);
  assert.equal(parsed.duplicateRows, 0);
});

test("leading Excel apostrophes are removed so imported and scanned serials match", () => {
  const serial = "490154203237518";
  const parsed = parseImeiMaster([
    ["ManufSerialNumber", "SN Fisik", "Serial Number"],
    [`'${serial}`, "", ""]
  ]);

  assert.equal(parsed.items[0].imei, serial);
  assert.equal(normalizeImei(`'${serial}`), normalizeImei(serial));
});

test("numeric IMEI matching ignores leading zeroes without changing alphanumeric serials", () => {
  assert.equal(imeiMatchKey("000861360084193156"), imeiMatchKey("861360084193156"));
  assert.equal(imeiMatchKey("0000"), "0");
  assert.notEqual(imeiMatchKey("000ABC123456"), imeiMatchKey("ABC123456"));
});

test("IMEI parser finds headers after title rows and strips a CSV byte-order mark", () => {
  const rows = [
    ["Stock opname toko M027"],
    ["Kode", "ManufSerialNumber", "Brand Name"],
    ["1", "'861360084193156", "Vivo"]
  ];
  assert.equal(hasImeiMasterHeaders(rows), true);
  assert.deepEqual(parseImeiMaster(rows).items, [
    { imei: "861360084193156", brand: "Vivo", device_type: null }
  ]);
});

test("CSV parser reads semicolon-separated files with quoted delimiters", () => {
  assert.deepEqual(parseDelimitedText("\uFEFFIMEI;Brand;Type\r\n861360084193156;Vivo;\"Y11; Black\""), [
    ["IMEI", "Brand", "Type"],
    ["861360084193156", "Vivo", "Y11; Black"]
  ]);
});

test("IMEI parser reports duplicate source rows after combining them", () => {
  const parsed = parseImeiMaster([
    ["IMEI", "Brand"],
    ["861360084193156", "Vivo"],
    ["861360084193156", "Vivo"]
  ]);
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.rowsRead, 2);
  assert.equal(parsed.duplicateRows, 1);
});

test("non-IMEI materials use Actual Inventory and aggregate duplicate materials", () => {
  const parsed = parseNonImeiMaster([
    ["Material", "Material description", "Unrestricted", "Actual Inventory"],
    ["MAT-01", "Widget", 3, 5],
    ["MAT-01", "", 2, 4],
    ["MAT-02", "Cable", 1, ""],
    ["", "", 0, 9]
  ]);

  assert.deepEqual(parsed, [
    { material: "MAT-01", description: "Widget", expected_quantity: 9 },
    { material: "MAT-02", description: "Cable", expected_quantity: 0 }
  ]);
});

test("template sheets with headers but no rows are valid for one-type-only inventory", () => {
  assert.deepEqual(parseImeiMaster([
    ["ManufSerialNumber", "SN Fisik", "Serial Number"]
  ]).items, []);
  assert.deepEqual(parseNonImeiMaster([
    ["Material", "Material description", "Actual Inventory"]
  ]), []);
});

test("non-IMEI import rejects invalid quantities", () => {
  assert.throws(() => parseNonImeiMaster([
    ["Material", "Material description", "Actual Inventory"],
    ["MAT-01", "Widget", -1]
  ]), /nol atau lebih/);
});
