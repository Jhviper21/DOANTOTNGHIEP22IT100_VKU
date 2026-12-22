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

test("overview online count excludes timestamps in the future", async () => {
  const route = app.router.stack.find((layer) => layer.route?.path === "/api/v1/statistics/overview" && layer.route.methods.get)?.route;
  assert.ok(route);
  const handler = route.stack.at(-1)!.handle;
  const poolForTest = pool as unknown as { query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
  const originalQuery = poolForTest.query;
  let query = "";
  poolForTest.query = async (sql) => { query = sql; return { rows: [{ devices_online: 0 }] }; };
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; },
  };
  try {
    await handler({ query: {}, user: { id: "1", role: "ADMIN" } } as never, response as never, (() => undefined) as never);
    assert.equal(response.statusCode, 200);
    assert.match(query, /d\.last_seen <= NOW\(\) AND d\.last_seen >= NOW\(\)-INTERVAL '30 seconds'/);
  } finally {
    poolForTest.query = originalQuery;
  }
});
