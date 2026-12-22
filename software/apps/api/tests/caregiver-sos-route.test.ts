import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "fallwatch-test-jwt-secret-that-is-long-enough";
process.env.DEVICE_API_KEY = "fallwatch-test-device-key-that-is-long-enough";
process.env.DATABASE_URL = "postgres://fallwatch:test@127.0.0.1:5432/fallwatch_test";
process.env.MQTT_URL = "mqtt://127.0.0.1:1883";

const { app } = await import("../src/app.js");

test("caregiver SOS route requires an idempotency event_id", async () => {
  const route = app.router.stack.find((layer) => layer.route?.path === "/api/v1/events/sos" && layer.route.methods.post)?.route;
  assert.ok(route);
  const handler = route.stack.at(-1)!.handle;
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(value: unknown) { this.body = value; return this; },
  };

  await handler({ body: { device_id: "esp32s3-owned" } } as never, response as never, (() => undefined) as never);

  assert.equal(response.statusCode, 400);
  assert.match((response.body as { error: string }).error, /event_id/);
});
