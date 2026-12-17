import assert from "node:assert/strict";
import test from "node:test";
import { parseAccountTemplate } from "../src/lib/accountImport.ts";

test("account template resolves store roles and permits TSH without a store", () => {
  const parsed = parseAccountTemplate([
    ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"],
    ["Leader", "leader@example.com", 123456, "BDG01", "Bandung", "STORE_LEADER"],
    ["Supervisor", "tsh@example.com", "001234", "", "", "TSH"]
  ], [{ id: "BDG01", name: "Bandung" }]);

  assert.deepEqual(parsed.map(account => ({
    email: account.email,
    default_password: account.default_password,
    store_id: account.store_id,
    role: account.role
  })), [
    { email: "leader@example.com", default_password: "123456", store_id: "BDG01", role: "store_leader" },
    { email: "tsh@example.com", default_password: "001234", store_id: null, role: "tsh" }
  ]);
});

test("account template rejects store mismatches and duplicate emails", () => {
  const header = ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"];
  const stores = [{ id: "BDG01", name: "Bandung" }, { id: "JKT01", name: "Jakarta" }];
  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "BDG01", "Jakarta", "Store Leader"]
  ], stores), /berbeda/);
  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "BDG01", "Bandung", "Store Leader"],
    ["Duplicate", "LEADER@example.com", "abcdef", "BDG01", "Bandung", "Store Leader"]
  ], stores), /duplikat/);
});

test("account template rejects Admin as a store", () => {
  const header = ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"];
  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "ADM", "Admin", "Store Leader"]
  ], []), /bukan nama toko/);
  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "ADM", "", "Store Leader"]
  ], [{ id: "ADM", name: "Admin" }]), /bukan nama toko/);
});

test("duplicate store names are resolved by CODE_STORE and require it when ambiguous", () => {
  const header = ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"];
  const stores = [{ id: "BDG01", name: "Central" }, { id: "JKT01", name: "Central" }];

  const [account] = parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "JKT01", "Central", "Store Leader"]
  ], stores);
  assert.equal(account.store_id, "JKT01");

  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "", "Central", "Store Leader"]
  ], stores), /Isi CODE_STORE/);
});

test("unknown store codes are created from the template name", () => {
  const header = ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"];
  const [account] = parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "M027", "Cabang Baru", "Store Leader"]
  ], [{ id: "JKT001", name: "Toko Jakarta 001" }]);

  assert.equal(account.store_id, "M027");
  assert.equal(account.store_name, "Cabang Baru");
});

test("new store codes require one consistent store name in the template", () => {
  const header = ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"];
  const stores = [{ id: "JKT001", name: "Toko Jakarta 001" }];

  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "M027", "", "Store Leader"]
  ], stores), /STORE_NAME wajib diisi/);

  assert.throws(() => parseAccountTemplate([
    header,
    ["Leader", "leader@example.com", "abcdef", "M027", "Cabang A", "Store Leader"],
    ["Staff", "staff@example.com", "abcdef", "M027", "Cabang B", "Karyawan"]
  ], stores), /STORE_NAME berbeda/);
});
