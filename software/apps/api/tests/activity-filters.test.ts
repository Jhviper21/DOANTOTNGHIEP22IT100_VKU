import assert from "node:assert/strict";
import test from "node:test";
import { parseActivityFilters } from "../src/domain/activity-filters.ts";

test("activity filters accept an optional device and inclusive calendar range", () => {
  assert.deepEqual(parseActivityFilters("esp32s3-01", "2026-10-01", "2026-10-18"), {
    deviceId: "esp32s3-01", fromDate: "2026-10-01", toDate: "2026-10-18",
  });
  assert.deepEqual(parseActivityFilters(undefined, undefined, undefined), {
    deviceId: null, fromDate: null, toDate: null,
  });
});

test("activity filters reject invalid IDs, impossible dates, and reversed ranges", () => {
  assert.equal(parseActivityFilters("bad/device", undefined, undefined), false);
  assert.equal(parseActivityFilters(undefined, "2026-02-30", undefined), false);
  assert.equal(parseActivityFilters(undefined, undefined, "18-10-2026"), false);
  assert.equal(parseActivityFilters(undefined, "2026-10-19", "2026-10-18"), false);
});
