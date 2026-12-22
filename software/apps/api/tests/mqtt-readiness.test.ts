import assert from "node:assert/strict";
import test from "node:test";
import { mqttSubscriptionsReady } from "../src/domain/mqtt-readiness.js";

const expectedTopics = ["eldercare/+/telemetry", "eldercare/+/alert", "eldercare/+/status"];
const grants = expectedTopics.map((topic) => ({ topic, qos: 1 }));

test("MQTT is ready only when every required topic is granted reliable QoS", () => {
  assert.equal(mqttSubscriptionsReady(null, grants, expectedTopics), true);
  assert.equal(mqttSubscriptionsReady(new Error("broker unavailable"), grants, expectedTopics), false);
  assert.equal(mqttSubscriptionsReady(null, grants.slice(0, 2), expectedTopics), false);
  assert.equal(mqttSubscriptionsReady(null, [{ ...grants[0]!, qos: 0 }, ...grants.slice(1)], expectedTopics), false);
  assert.equal(mqttSubscriptionsReady(null, [{ ...grants[0]!, qos: 128 }, ...grants.slice(1)], expectedTopics), false);
  assert.equal(mqttSubscriptionsReady(null, [{ ...grants[0]!, topic: "wrong/topic" }, ...grants.slice(1)], expectedTopics), false);
});
