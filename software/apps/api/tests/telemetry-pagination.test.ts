import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "fallwatch-test-jwt-secret-that-is-long-enough";
process.env.DEVICE_API_KEY = "fallwatch-test-device-key-that-is-long-enough";
process.env.DATABASE_URL = "postgres://fallwatch:test@127.0.0.1:5432/fallwatch_test";
process.env.MQTT_URL = "mqtt://127.0.0.1:1883";
process.env.MQTT_USERNAME = "fallwatch-test-mqtt-user";
process.env.MQTT_PASSWORD = "fallwatch-test-mqtt-password";

const [{ app }, { pool }] = await Promise.all([import("../src/app.js"), import("../src/db/pool.js")]);

test("telemetry pagination applies scope, stable tuple cursors, and rejects partial cursors", async () => {
  const route = app.router.stack.find((layer) => layer.route?.path === "/api/v1/telemetry" && layer.route.methods.get)?.route;
  assert.ok(route);
  const handler = route.stack.at(-1)!.handle;
  const poolForTest = pool as unknown as { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  const originalQuery = poolForTest.query;
  let queries = 0;
  const queryValues: unknown[][] = [];
  poolForTest.query = async (sql, values = []) => {
    queries++;
    queryValues.push(values);
    assert.match(sql, /\(t\.recorded_at,t\.id\) < \(\$4::timestamptz,\$5::bigint\)/);
    if (queries === 1) return { rows: [
      { id: "3", recorded_at: "2026-10-15T03:03:00.000Z" },
      { id: "2", recorded_at: "2026-10-15T03:02:00.000Z" },
      { id: "1", recorded_at: "2026-10-15T03:01:00.000Z" },
    ] };
    return { rows: [{ id: "1", recorded_at: "2026-10-15T03:01:00.000Z" }] };
  };

  async function invoke(query: Record<string, unknown>) {
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; },
    };
    await handler({ query, user: { id: "caregiver-7", role: "CAREGIVER" } } as never, response as never, (() => undefined) as never);
    return response as typeof response & { body: { readings?: Array<{ id: string }>; has_more?: boolean; next_cursor?: { id: string; recorded_at: string } | null; error?: string } };
  }

  try {
    const first = await invoke({ device_id: "esp32s3-01", limit: "2" });
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.body.readings?.map((item) => item.id), ["2", "3"]);
    assert.equal(first.body.has_more, true);
    assert.deepEqual(first.body.next_cursor, { id: "2", recorded_at: "2026-10-15T03:02:00.000Z" });
    assert.deepEqual(queryValues[0], ["CAREGIVER", "caregiver-7", "esp32s3-01", null, null, 3]);

    const second = await invoke({
      device_id: "esp32s3-01", limit: "2",
      before_recorded_at: "2026-10-15T03:02:00.000Z", before_id: "2",
    });
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.body.readings?.map((item) => item.id), ["1"]);
    assert.equal(second.body.has_more, false);
    assert.equal(second.body.next_cursor, null);
    assert.deepEqual(queryValues[1]?.slice(0, 5), ["CAREGIVER", "caregiver-7", "esp32s3-01", "2026-10-15T03:02:00.000Z", "2"]);

    const beforeInvalid = queries;
    const invalid = await invoke({ before_id: "2" });
    assert.equal(invalid.statusCode, 400);
    assert.match(invalid.body.error ?? "", /Cursor/);
    assert.equal(queries, beforeInvalid, "invalid cursors must be rejected before database access");
  } finally {
    poolForTest.query = originalQuery;
  }
});
