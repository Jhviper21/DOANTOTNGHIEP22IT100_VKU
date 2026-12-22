import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
test("telemetry cursor pagination works against PostgreSQL", { skip: !testDatabaseUrl }, async () => {
  process.env.NODE_ENV = "test";
  process.env.JWT_SECRET = "fallwatch-test-jwt-secret-that-is-long-enough";
  process.env.DEVICE_API_KEY = "fallwatch-test-device-key-that-is-long-enough";
  process.env.DATABASE_URL = testDatabaseUrl!;
  process.env.MQTT_URL = "mqtt://127.0.0.1:1883";
  process.env.MQTT_USERNAME = "fallwatch-test-mqtt-user";
  process.env.MQTT_PASSWORD = "fallwatch-test-mqtt-password";

  const [{ app }, { pool }] = await Promise.all([import("../src/app.js"), import("../src/db/pool.js")]);
  const route = app.router.stack.find((layer) => layer.route?.path === "/api/v1/telemetry" && layer.route.methods.get)?.route;
  assert.ok(route);
  const handler = route.stack.at(-1)!.handle;
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const deviceId = `page-test-${suffix}`;
  const otherDeviceId = `page-other-${suffix}`;
  const email = `page-${suffix}@test.local`;
  const otherEmail = `other-${suffix}@test.local`;
  let ownerId: string | undefined;
  let otherOwnerId: string | undefined;

  async function invoke(userId: string, device: string, cursor?: { recorded_at: string; id: string }) {
    const query = { device_id: device, limit: "2", ...(cursor ? { before_recorded_at: cursor.recorded_at, before_id: cursor.id } : {}) };
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) { this.statusCode = code; return this; },
      json(value: unknown) { this.body = value; return this; },
    };
    await handler({ query, user: { id: userId, role: "CAREGIVER" } } as never, response as never, (() => undefined) as never);
    return response as typeof response & {
      body: { readings: Array<{ id: string; device_id: string }>; has_more: boolean; next_cursor: { recorded_at: string | Date; id: string } | null };
    };
  }

  try {
    const owner = await pool.query<{ id: string }>(
      "INSERT INTO users(name,email,password_hash) VALUES ('Pagination test',$1,'test') RETURNING id", [email],
    );
    ownerId = owner.rows[0]!.id;
    const otherOwner = await pool.query<{ id: string }>(
      "INSERT INTO users(name,email,password_hash) VALUES ('Other pagination test',$1,'test') RETURNING id", [otherEmail],
    );
    otherOwnerId = otherOwner.rows[0]!.id;
    await pool.query("INSERT INTO devices(device_id,user_id,status) VALUES ($1,$2,'ONLINE'),($3,$4,'ONLINE')", [deviceId, ownerId, otherDeviceId, otherOwnerId]);
    const timestamp = new Date("2026-10-15T03:02:00.000Z");
    await pool.query(
      `INSERT INTO telemetry(device_id,recorded_at,activity,source)
       VALUES ($1,$2,'WALKING','DEVICE'),($1,$2,'SITTING','DEVICE'),($1,$2,'STANDING','DEVICE')`,
      [deviceId, timestamp],
    );
    await pool.query("INSERT INTO telemetry(device_id,recorded_at,activity,source) VALUES ($1,$2,'UNKNOWN','DEVICE')", [otherDeviceId, timestamp]);

    const first = await invoke(ownerId, deviceId);
    assert.equal(first.statusCode, 200);
    assert.deepEqual(first.body.readings.map((row) => row.device_id), [deviceId, deviceId]);
    assert.equal(first.body.has_more, true);
    assert.ok(first.body.next_cursor);

    const rawCursor = first.body.next_cursor!;
    const cursor = { recorded_at: new Date(rawCursor.recorded_at).toISOString(), id: rawCursor.id };
    const second = await invoke(ownerId, deviceId, cursor);
    assert.equal(second.statusCode, 200);
    assert.deepEqual(second.body.readings.map((row) => row.device_id), [deviceId]);
    assert.equal(second.body.has_more, false);
    assert.equal(second.body.next_cursor, null);

    const inaccessible = await invoke(ownerId, otherDeviceId);
    assert.deepEqual(inaccessible.body.readings, []);
  } finally {
    await pool.query("DELETE FROM devices WHERE device_id IN ($1,$2)", [deviceId, otherDeviceId]);
    if (ownerId) await pool.query("DELETE FROM users WHERE id=$1", [ownerId]);
    if (otherOwnerId) await pool.query("DELETE FROM users WHERE id=$1", [otherOwnerId]);
    await pool.end();
  }
});
