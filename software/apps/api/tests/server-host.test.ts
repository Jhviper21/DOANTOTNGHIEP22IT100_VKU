import assert from "node:assert/strict";
import test from "node:test";
import { apiListenHost } from "../src/server-host.js";

test("development and test APIs listen on loopback only", () => {
  assert.equal(apiListenHost("development"), "127.0.0.1");
  assert.equal(apiListenHost("test"), "127.0.0.1");
});

test("production API listens on the container interface", () => {
  assert.equal(apiListenHost("production"), "0.0.0.0");
});
