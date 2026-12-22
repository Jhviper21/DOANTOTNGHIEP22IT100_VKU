import assert from "node:assert/strict";
import test from "node:test";
import { triggerCaregiverSos } from "../src/domain/sos-trigger.js";

const payload = { device_id: "esp32s3-owned", event_id: "button-boot1-1", message: "SOS button pressed" };
const caregiver = { id: "22", name: "Caregiver", email: "caregiver@example.test", role: "CAREGIVER" as const };
const admin = { id: "1", name: "Admin", email: "admin@example.test", role: "ADMIN" as const };

test("caregiver SOS is scoped to the caregiver's assigned device", async () => {
  let saveCalls = 0;
  const result = await triggerCaregiverSos(payload, caregiver, {
    canAccessDevice: async () => false,
    save: async () => { saveCalls += 1; return { id: "1", duplicate: false }; },
  });

  assert.deepEqual(result, { status: 404 });
  assert.equal(saveCalls, 0, "unauthorized SOS must not create an alert");
});

test("authorized SOS returns its realtime event once", async () => {
  const result = await triggerCaregiverSos(payload, caregiver, {
    canAccessDevice: async (deviceId, userId) => deviceId === payload.device_id && userId === caregiver.id,
    save: async () => ({ id: "91", duplicate: false }),
  });

  assert.equal(result.status, 201);
  assert.equal(result.shouldBroadcast, true);
  if (result.status !== 404) {
    assert.deepEqual(result.realtimeAlert, {
      ...payload,
      type: "SOS",
      source: "CAREGIVER",
      id: "91",
      status: "UNRESOLVED",
    });
  }
});

test("repeated SOS event IDs are idempotent and are not rebroadcast", async () => {
  let accessChecks = 0;
  const result = await triggerCaregiverSos(payload, admin, {
    canAccessDevice: async () => { accessChecks += 1; return false; },
    save: async () => ({ id: "91", duplicate: true }),
  });

  assert.equal(result.status, 200);
  assert.equal(accessChecks, 0, "admin access does not depend on caregiver ownership");
  assert.equal(result.shouldBroadcast, false);
  if (result.status !== 404) assert.equal(result.realtimeAlert, null);
});
