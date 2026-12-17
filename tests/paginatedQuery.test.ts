import assert from "node:assert/strict";
import test from "node:test";
import { fetchAllPages } from "../src/lib/paginatedQuery.ts";

test("fetchAllPages reads all rows across 1,000-row API limits", async () => {
  const rows = Array.from({ length: 2081 }, (_, index) => index);
  const ranges: Array<[number, number]> = [];
  const result = await fetchAllPages(async (from, to) => {
    ranges.push([from, to]);
    return { data: rows.slice(from, to + 1), error: null };
  });

  assert.equal(result.error, null);
  assert.deepEqual(result.data, rows);
  assert.deepEqual(ranges, [[0, 999], [1000, 1999], [2000, 2999]]);
});

test("fetchAllPages returns the first page error", async () => {
  const error = { message: "query failed" };
  const result = await fetchAllPages(async () => ({ data: null, error }));
  assert.deepEqual(result, { data: null, error });
});
