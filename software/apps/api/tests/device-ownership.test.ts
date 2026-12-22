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

test("device ownership is assigned and scoped by role", async () => {
  const users = new Map([
    ["2", { id: "2", active: true }],
    ["3", { id: "3", active: true }],
    ["4", { id: "4", active: false }],
  ]);
  const devices = new Map<string, { device_id: string; display_name: string | null; user_id: string | null; source: "DEVICE" | "SIMULATION" }>();
  const poolForTest = pool as unknown as { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number }> };
  const originalQuery = poolForTest.query;
  poolForTest.query = async (sql, values = []) => {
    if (sql.includes("SELECT 1 FROM users WHERE id=$1 AND active=TRUE")) {
      const user = users.get(String(values[0]));
      return { rows: user?.active ? [{ "?column?": 1 }] : [], rowCount: user?.active ? 1 : 0 };
    }
    if (sql.includes("INSERT INTO devices(device_id,display_name,user_id,source)")) {
      const [deviceId, displayName, ownerId, source] = values.map((value) => value == null ? null : String(value));
      const existing = devices.get(deviceId!);
      if (existing && existing.user_id !== null && existing.user_id !== ownerId) return { rows: [], rowCount: 0 };
      const device = {
        device_id: deviceId!,
        display_name: displayName ?? existing?.display_name ?? null,
        user_id: existing?.user_id ?? ownerId,
        source: source as "DEVICE" | "SIMULATION",
      };
      devices.set(deviceId!, device);
      return { rows: [device], rowCount: 1 };
    }
    if (sql.includes("FROM devices d") && sql.includes("ORDER BY d.created_at DESC")) {
      const [role, userId] = values.map(String);
      const rows = [...devices.values()].filter((device) => role === "ADMIN" || device.user_id === userId);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`Unexpected database query in ownership test: ${sql}`);
  };

  const getRoute = app.router.stack.find((layer) => layer.route?.path === "/api/v1/devices" && layer.route.methods.get)?.route;
  const postRoute = app.router.stack.find((layer) => layer.route?.path === "/api/v1/devices" && layer.route.methods.post)?.route;
  assert.ok(getRoute && postRoute);
  const getHandler = getRoute.stack.at(-1)!.handle;
  const postHandler = postRoute.stack.at(-1)!.handle;
  async function invoke(handler: typeof getHandler, role: "ADMIN" | "CAREGIVER", id: string, body?: Record<string, unknown>) {
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; },
    };
    await handler({ user: { id, name: `User ${id}`, email: `${id}@test.local`, role }, body } as never, response as never, (() => undefined) as never);
    return response as typeof response & { body: { devices?: Array<{ device_id: string }>; device?: { user_id: string | null; source?: string }; error?: string } };
  }

  try {
    const assigned = await invoke(postHandler, "ADMIN", "1", { device_id: "esp32-owner-test", display_name: "Wearable", user_id: "2" });
    assert.equal(assigned.statusCode, 201);
    assert.equal(assigned.body.device?.user_id, "2");
    assert.equal(assigned.body.device?.source, "DEVICE");

    const caregiverOneDevices = await invoke(getHandler, "CAREGIVER", "2");
    assert.deepEqual(caregiverOneDevices.body.devices?.map((device) => device.device_id), ["esp32-owner-test"]);
    const caregiverTwoDevices = await invoke(getHandler, "CAREGIVER", "3");
    assert.deepEqual(caregiverTwoDevices.body.devices, []);

    const crossAssignment = await invoke(postHandler, "CAREGIVER", "2", { device_id: "esp32-cross-test", display_name: "Forbidden", user_id: "3" });
    assert.equal(crossAssignment.statusCode, 403);
    const inactiveAssignment = await invoke(postHandler, "ADMIN", "1", { device_id: "esp32-inactive-test", display_name: "Inactive", user_id: "4" });
    assert.equal(inactiveAssignment.statusCode, 400);

    const conflictingClaim = await invoke(postHandler, "CAREGIVER", "3", { device_id: "esp32-owner-test", display_name: "Claim attempt" });
    assert.equal(conflictingClaim.statusCode, 409);

    const selfEnrollment = await invoke(postHandler, "CAREGIVER", "2", { device_id: "esp32-self-test", display_name: "Self enrolled" });
    assert.equal(selfEnrollment.statusCode, 201);
    assert.equal(selfEnrollment.body.device?.user_id, "2");

    const demoEnrollment = await invoke(postHandler, "ADMIN", "1", { device_id: "demo-enrollment-test", display_name: "Demo device" });
    assert.equal(demoEnrollment.statusCode, 201);
    assert.equal(demoEnrollment.body.device?.source, "SIMULATION");
    const demoRefresh = await invoke(postHandler, "ADMIN", "1", { device_id: "demo-enrollment-test" });
    assert.equal(demoRefresh.statusCode, 201);
    assert.equal(demoRefresh.body.device?.source, "SIMULATION", "registration must not flip a demo device back to DEVICE");
  } finally {
    poolForTest.query = originalQuery;
  }
});
