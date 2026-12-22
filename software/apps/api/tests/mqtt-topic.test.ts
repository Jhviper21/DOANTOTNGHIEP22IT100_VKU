import assert from "node:assert/strict";
import test from "node:test";
import { parseMqttDeviceTopic } from "../src/domain/mqtt-topic.js";

test("MQTT topics require the configured prefix, one valid device ID, and a known message kind", () => {
  assert.deepEqual(parseMqttDeviceTopic("eldercare/esp32s3-01/status", "eldercare"), {
    deviceId: "esp32s3-01", kind: "status",
  });
  assert.deepEqual(parseMqttDeviceTopic("iot/ward-2/device_4/alert", "iot/ward-2"), {
    deviceId: "device_4", kind: "alert",
  });
  for (const topic of [
    "wrong/esp32s3-01/status",
    "eldercare/bad device/status",
    "eldercare/device/unknown",
    "eldercare/device/status/extra",
    "eldercare//alert",
  ]) {
    assert.equal(parseMqttDeviceTopic(topic, "eldercare"), null, topic);
  }
});
