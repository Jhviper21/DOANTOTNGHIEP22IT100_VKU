import assert from "node:assert/strict";
import test from "node:test";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "fallwatch-test-jwt-secret-that-is-long-enough";
process.env.DEVICE_API_KEY = "fallwatch-test-device-key-that-is-long-enough";
process.env.DATABASE_URL = "postgres://fallwatch:test@127.0.0.1:5432/fallwatch_test";
process.env.MQTT_URL = "mqtt://127.0.0.1:1883";
process.env.MQTT_USERNAME = "fallwatch-test-mqtt-user";
process.env.MQTT_PASSWORD = "fallwatch-test-mqtt-password";

const { app } = await import("../src/app.js");

test("REST telemetry rejects mismatched or missing simulation source before persistence", async () => {
  const route = app.router.stack.find((layer) => layer.route?.path === "/api/v1/telemetry" && layer.route.methods.post)?.route;
  assert.ok(route);
  const handler = route.stack.at(-1)!.handle;
  async function invoke(body: Record<string, unknown>) {
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; },
    };
    await handler({ body } as never, response as never, (() => undefined) as never);
    return response;
  }

  for (const body of [
    { device_id: "demo-preview", source: "DEVICE" },
    { device_id: "demo-preview" }, // The schema default is DEVICE, which cannot be used on a demo ID.
    { device_id: "esp32s3-preview", source: "SIMULATION" },
  ]) {
    const response = await invoke(body);
    assert.equal(response.statusCode, 400);
    assert.match((response.body as { error: string }).error, /source|namespace/);
  }
});
