import assert from "node:assert/strict";
import test from "node:test";
import { aiModelStatus, alertConfidence, createRequestGuard, imuSignalStatus, isSimulationData, loadDashboardData, notificationContent } from "../src/dashboard-data.ts";
import type { Device, Telemetry } from "../src/types.ts";

const device = (id: string): Device => ({
  device_id: id, display_name: id, last_seen: null, online: false,
  activity: null, fall_detected: null, heart_rate: null, spo2: null,
  battery_percent: null, rssi: null,
});
function fixture(ids: string[]) {
  const requested: Array<string | undefined> = [];
  return {
    requested,
    client: {
      devices: async () => ({ devices: ids.map(device) }),
      telemetry: async (id?: string) => {
        requested.push(id);
        return { readings: [{ device_id: id }] as Telemetry[] };
      },
      events: async () => ({ events: [] }),
      health: async () => ({ status: "ok" as const, database: "connected" as const, mqtt: { configured: true, connected: true } }),
    },
  };
}

test("initial load fetches only the first device's readings", async () => {
  const { client, requested } = fixture(["demo-a", "demo-b"]);
  const result = await loadDashboardData(client, "");
  assert.deepEqual(requested, ["demo-a"]);
  assert.equal(result.device?.device_id, "demo-a");
  assert.equal(result.readings[0].device_id, "demo-a");
});

test("saved selection is respected", async () => {
  const { client, requested } = fixture(["demo-a", "demo-b"]);
  const result = await loadDashboardData(client, "demo-b");
  assert.deepEqual(requested, ["demo-b"]);
  assert.equal(result.device?.device_id, "demo-b");
});

test("removed or inaccessible selection falls back before fetching telemetry", async () => {
  const { client, requested } = fixture(["demo-a"]);
  const result = await loadDashboardData(client, "removed-device");
  assert.deepEqual(requested, ["demo-a"]);
  assert.equal(result.readings[0].device_id, result.device?.device_id);
});

test("empty device list does not fetch unfiltered telemetry", async () => {
  const { client, requested } = fixture([]);
  const result = await loadDashboardData(client, "old-device");
  assert.deepEqual(requested, []);
  assert.equal(result.device, null);
  assert.deepEqual(result.readings, []);
});

test("telemetry failure rejects the snapshot instead of mixing old readings with a new device", async () => {
  const { client } = fixture(["demo-a"]);
  client.telemetry = async () => { throw new Error("Unavailable"); };
  await assert.rejects(loadDashboardData(client, "demo-a"), /Unavailable/);
});

test("a slow earlier response cannot overwrite a newer refresh", async () => {
  const guard = createRequestGuard();
  const { client } = fixture(["demo-a", "demo-b"]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const telemetry = client.telemetry;
  client.telemetry = async (id) => {
    if (id === "demo-a") await gate;
    return telemetry(id);
  };
  let displayed = "";
  async function refresh(id: string) {
    const isCurrent = guard.begin();
    const snapshot = await loadDashboardData(client, id);
    if (isCurrent()) displayed = snapshot.device!.device_id;
  }
  const first = refresh("demo-a");
  await refresh("demo-b");
  release();
  await first;
  assert.equal(displayed, "demo-b");
});

test("logout or selection change invalidates pending success and error handlers", () => {
  const guard = createRequestGuard();
  const isCurrent = guard.begin();
  assert.equal(isCurrent(), true);
  guard.invalidate();
  assert.equal(isCurrent(), false);
  assert.equal(guard.begin()(), true);
});

test("custom device IDs are marked simulated from the device source", () => {
  assert.equal(isSimulationData({ ...device("wearable-17"), source: "SIMULATION" }), true);
});

test("demo-prefixed IDs remain marked simulated when source metadata is absent", () => {
  assert.equal(isSimulationData(device("demo-wearable")), true);
});

test("simulation telemetry marks a device as simulated even with a custom ID", () => {
  assert.equal(isSimulationData(device("wearable-17"), { source: "SIMULATION" }), true);
  assert.equal(isSimulationData(device("wearable-17"), { source: "DEVICE" }), false);
});

test("IMU status distinguishes transport availability from sensor quality", () => {
  const physical = { ...device("esp32s3-01"), online: true, source: "DEVICE" as const };
  assert.deepEqual(imuSignalStatus(physical, { source: "DEVICE", signal_quality: "GOOD" }), {
    label: "MPU6050 signal detected", tone: "good",
  });
  assert.deepEqual(imuSignalStatus(physical, { source: "DEVICE", signal_quality: "INVALID" }), {
    label: "Could not read an MPU6050 sample", tone: "invalid",
  });
  assert.deepEqual(imuSignalStatus(physical, { source: "DEVICE", signal_quality: null }), {
    label: "Device has not reported IMU quality", tone: "unknown",
  });
  assert.deepEqual(imuSignalStatus({ ...physical, online: false }, { source: "DEVICE", signal_quality: "GOOD" }), {
    label: "Device offline", tone: "offline",
  });
});

test("IMU status never presents demo readings as physical sensor data", () => {
  assert.deepEqual(imuSignalStatus(device("esp32s3-01"), { source: "SIMULATION", signal_quality: "GOOD" }), {
    label: "Simulated · not a physical sensor", tone: "simulated",
  });
});

test("AI status exposes device output but does not invent absent metrics", () => {
  const physical = device("esp32s3-01");
  assert.deepEqual(aiModelStatus(physical, {
    source: "DEVICE", prediction: "FALL", model_version: "fallwatch-v1",
    confidence: 0.92, inference_ms: 18, recorded_at: "2026-10-18T12:00:00Z",
  }), {
    state: "Device output received", tone: "received", prediction: "FALL",
    modelVersion: "fallwatch-v1", confidence: 0.92, inferenceMs: 18,
    recordedAt: "2026-10-18T12:00:00Z",
  });
  assert.deepEqual(aiModelStatus(physical, {
    source: "DEVICE", prediction: null, model_version: null,
    confidence: null, inference_ms: null, recorded_at: "2026-10-18T12:00:00Z",
  }), {
    state: "No model output", tone: "unknown", prediction: null,
    modelVersion: null, confidence: null, inferenceMs: null,
    recordedAt: "2026-10-18T12:00:00Z",
  });
});

test("AI status suppresses all demo model values", () => {
  assert.equal(aiModelStatus(device("demo-wearable"), {
    source: "SIMULATION", prediction: "FALL", model_version: "synthetic-v1",
    confidence: 0.99, inference_ms: 1, recorded_at: "2026-10-18T12:00:00Z",
  }).prediction, null);
  assert.equal(aiModelStatus(device("demo-wearable"), {
    source: "SIMULATION", prediction: "FALL", model_version: "synthetic-v1",
    confidence: 0.99, inference_ms: 1, recorded_at: "2026-10-18T12:00:00Z",
  }).confidence, null);
});

test("alert confidence is hidden for simulation events only", () => {
  assert.equal(alertConfidence({ source: "SIMULATION", confidence: 0.99 }), null);
  assert.equal(alertConfidence({ source: "DEVICE", confidence: 0.82 }), 0.82);
  assert.equal(alertConfidence({ source: "CAREGIVER", confidence: null }), null);
});

test("system notifications clearly label simulator events", () => {
  assert.deepEqual(notificationContent({ event_type: "FALL", source: "SIMULATION" }), {
    title: "SIMULATED · Fall detected",
    body: "Simulated event, not an alert from a physical device.",
  });
  assert.deepEqual(notificationContent({ event_type: "SOS", source: "DEVICE" }), {
    title: "FallWatch · SOS alert",
    body: "",
  });
});
