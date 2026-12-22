import assert from "node:assert/strict";
import test from "node:test";
import { acknowledgeAfterPersistence } from "../src/domain/mqtt-ack.js";

test("QoS 1 success acknowledgment waits for persistence", async () => {
  let finish!: () => void;
  const persistence = new Promise<void>((resolve) => { finish = resolve; });
  const acknowledgments: Array<Error | number> = [];
  acknowledgeAfterPersistence(() => persistence, () => false, (error) => acknowledgments.push(error));
  await Promise.resolve();
  assert.deepEqual(acknowledgments, []);
  finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(acknowledgments, [0]);
});

test("permanently invalid payloads receive MQTT 5 negative acknowledgment", async () => {
  const invalid = new Error("invalid payload");
  const acknowledgments: Array<Error | number> = [];
  await new Promise<void>((resolve) => {
    acknowledgeAfterPersistence(() => Promise.reject(invalid), (error) => error === invalid, (error) => {
      acknowledgments.push(error);
      resolve();
    });
  });
  assert.deepEqual(acknowledgments, [0x80]);
});

test("unexpected persistence failures are not acknowledged as successful", async () => {
  const failure = new Error("database unavailable");
  let received: Error | number | undefined;
  await new Promise<void>((resolve) => {
    acknowledgeAfterPersistence(() => Promise.reject(failure), () => false, (error) => {
      received = error;
      resolve();
    });
  });
  assert.equal(received, failure);
});
