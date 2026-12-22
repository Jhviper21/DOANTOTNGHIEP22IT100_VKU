import assert from "node:assert/strict";
import test from "node:test";
import { buildChartSegments } from "../src/chart-data.ts";

test("valid samples form one chart segment", () => {
  const segments = buildChartSegments([1, 2, 3], 100, 80, 10);
  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0].map((point) => point.value), [1, 2, 3]);
});

test("missing and non-finite samples split the chart instead of bridging gaps", () => {
  const segments = buildChartSegments([1, 2, null, 4, Number.NaN, 6, 7], 100, 80, 10);
  assert.deepEqual(segments.map((segment) => segment.map((point) => point.value)), [[1, 2], [4], [6, 7]]);
  assert.ok(segments[0][1].x < segments[1][0].x);
  assert.ok(segments[1][0].x < segments[2][0].x);
});

test("fewer than two valid samples produce no trend segment", () => {
  assert.deepEqual(buildChartSegments([null, 3, null], 100, 80, 10), []);
});
