import assert from "node:assert/strict";
import test from "node:test";
import { mqttSourceForDevice, mqttSourceMatchesDevice } from "../src/domain/mqtt-source.js";

test("MQTT source is tied to the reserved demo device namespace", () => {
  assert.equal(mqttSourceForDevice("demo-sim-01"), "SIMULATION");
  assert.equal(mqttSourceForDevice("esp32s3-01"), "DEVICE");
  assert.equal(mqttSourceMatchesDevice("demo-e2e-01", "SIMULATION"), true);
  assert.equal(mqttSourceMatchesDevice("esp32s3-01", "DEVICE"), true);
  assert.equal(mqttSourceMatchesDevice("demo-sim-01", "DEVICE"), false);
  assert.equal(mqttSourceMatchesDevice("esp32s3-01", "SIMULATION"), false);
});
