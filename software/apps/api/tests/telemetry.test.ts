import assert from "node:assert/strict";
import test from "node:test";
import { alertSchema, deviceStatusSchema, sanitizeSimulationAlert, sanitizeSimulationTelemetry, telemetrySchema } from "../src/domain/telemetry.js";

test("accepts an ESP32 device payload when optional sensors are unavailable", () => {
  const result = telemetrySchema.safeParse({
    device_id: "esp32s3-01",
    message_id: "esp32s3-01-1a2b3c4d-T-42",
    source: "DEVICE",
    activity: "UNKNOWN",
    prediction: null,
    confidence: null,
    model_version: null,
    inference_ms: null,
    signal_quality: "INVALID",
    fall_detected: false,
    ax: null,
    ay: null,
    az: null,
    gx: null,
    gy: null,
    gz: null,
    heart_rate: null,
    spo2: null,
    battery_percent: null,
    rssi: -61,
    firmware_version: "0.4.0",
  });

  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(result.data.source, "DEVICE");
    assert.equal(result.data.fall_detected, false);
    assert.equal(result.data.prediction, null);
    assert.equal(result.data.heart_rate, null);
    assert.equal(result.data.spo2, null);
  }
});

test("keeps demo telemetry explicitly marked as simulation", () => {
  const result = telemetrySchema.safeParse({
    device_id: "demo-fallwatch",
    source: "SIMULATION",
    activity: "UNKNOWN",
    fall_detected: false,
  });

  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.source, "SIMULATION");
});

test("simulation telemetry cannot carry AI prediction metrics", () => {
  const parsed = telemetrySchema.parse({
    device_id: "demo-fallwatch",
    source: "SIMULATION",
    activity: "FALL",
    fall_detected: true,
    prediction: "FALL",
    confidence: 0.99,
    model_version: "fake-model",
    inference_ms: 2,
  });
  const sanitized = sanitizeSimulationTelemetry(parsed);
  assert.equal(sanitized.activity, "FALL");
  assert.equal(sanitized.fall_detected, true);
  assert.equal(sanitized.prediction, null);
  assert.equal(sanitized.confidence, null);
  assert.equal(sanitized.model_version, null);
  assert.equal(sanitized.inference_ms, null);
});

test("simulation alerts cannot carry model confidence", () => {
  assert.equal(sanitizeSimulationAlert({ type: "FALL", confidence: 0.99 }, "SIMULATION").confidence, null);
  assert.equal(sanitizeSimulationAlert({ type: "FALL", confidence: 0.99 }, "DEVICE").confidence, 0.99);
});

test("rejects invalid model metrics and unrecognized telemetry fields", () => {
  const invalidConfidence = telemetrySchema.safeParse({
    device_id: "esp32s3-01",
    confidence: 1.2,
  });
  const unexpectedField = telemetrySchema.safeParse({
    device_id: "esp32s3-01",
    heart_rate_estimate: 72,
  });

  assert.equal(invalidConfidence.success, false);
  assert.equal(unexpectedField.success, false);
});

test("validates alert IDs and device status payloads used by firmware", () => {
  assert.equal(alertSchema.safeParse({
    event_id: "esp32s3-01-1a2b3c4d-S-3",
    type: "SOS",
    message: "SOS button pressed",
  }).success, true);
  assert.equal(deviceStatusSchema.safeParse({ status: "ONLINE", firmware_version: "0.4.0" }).success, true);
  assert.equal(deviceStatusSchema.safeParse({ status: "UNKNOWN" }).success, false);
});
