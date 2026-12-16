import assert from "node:assert/strict";
import test from "node:test";
import { parseAccountTemplate } from "../src/lib/accountImport.ts";

test("account template resolves store roles and permits TSH without a store", () => {
  const parsed = parseAccountTemplate([
    ["NAMA", "EMAIL", "PASSWORD DEFAULT", "CODE_STORE", "STORE_NAME", "ROLE"],
    ["Leader", "leader@example.com", 123456, "BDG01", "Bandung", "Store Leader"],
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
