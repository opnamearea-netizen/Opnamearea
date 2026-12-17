import assert from "node:assert/strict";
import test from "node:test";
import { isOpnameComplete } from "../src/lib/opnameCompletion.ts";

test("an opname is complete only when it is closed and all stock counts are complete", () => {
  assert.equal(isOpnameComplete({
    status: "closed",
    total_expected: 2081,
    total_found: 2081,
    uncounted_non_imei: 0,
    missing_non_imei: 0
  }), true);
  assert.equal(isOpnameComplete({
    status: "closed",
    total_expected: 2081,
    total_found: 2080,
    uncounted_non_imei: 0,
    missing_non_imei: 0
  }), false);
  assert.equal(isOpnameComplete({
    status: "closed",
    total_expected: 2081,
    total_found: 2081,
    uncounted_non_imei: 1,
    missing_non_imei: 0
  }), false);
  assert.equal(isOpnameComplete({
    status: "active",
    total_expected: 1,
    total_found: 1
  }), false);
});
