import assert from "node:assert/strict";
import test from "node:test";
import { parseTelemetryCursor } from "../src/domain/telemetry-cursor.ts";

test("telemetry cursor is optional when both components are absent", () => {
  assert.equal(parseTelemetryCursor(undefined, undefined), null);
});

test("telemetry cursor normalizes an ISO timestamp and preserves the row ID", () => {
  assert.deepEqual(parseTelemetryCursor("2026-10-15T03:15:30.000Z", "42"), {
    recorded_at: "2026-10-15T03:15:30.000Z",
    id: "42",
  });
});

test("partial, invalid, or non-positive telemetry cursors are rejected", () => {
  assert.equal(parseTelemetryCursor("2026-10-15T03:15:30.000Z", undefined), false);
  assert.equal(parseTelemetryCursor("bad-date", "42"), false);
  assert.equal(parseTelemetryCursor("2026-10-15T03:15:30.000Z", "0"), false);
  assert.equal(parseTelemetryCursor("2026-10-15T03:15:30.000Z", "42x"), false);
  assert.equal(parseTelemetryCursor("2026-10-15T03:15:30.000Z", "9223372036854775808"), false);
});
