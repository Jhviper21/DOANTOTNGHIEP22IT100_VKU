import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const serviceWorkerSource = await readFile(resolve(testDirectory, "../public/sw.js"), "utf8");

function createServiceWorkerHarness(
  cachePut: (request: unknown, response: unknown) => Promise<void>,
  fetcher: (request: unknown) => Promise<unknown> = async () => ({ ok: true, clone: () => ({ copy: true }) }),
  cacheMatch: (request: unknown) => Promise<unknown> = async () => undefined,
  windowClients: Array<{ url: string; navigate: (url: string) => Promise<unknown>; focus: () => Promise<unknown> }> = [],
) {
  const handlers = new Map<string, (event: Record<string, unknown>) => void>();
  const deletedCaches: string[] = [];
  const cache = { addAll: async () => undefined, put: cachePut };
  const openedWindowUrls: string[] = [];
  const caches = {
    open: async () => cache,
    keys: async () => ["fallwatch-react-pwa-v2", "another-app-cache", "fallwatch-react-pwa-v3", "fallwatch-react-pwa-v4"],
    match: cacheMatch,
    delete: async (key: string) => { deletedCaches.push(key); return true; },
  };
  const self = {
    location: { origin: "https://fallwatch.test" },
    addEventListener: (name: string, handler: (event: Record<string, unknown>) => void) => handlers.set(name, handler),
    skipWaiting: () => undefined,
    clients: {
      claim: async () => undefined,
      matchAll: async () => windowClients,
      openWindow: async (url: string) => { openedWindowUrls.push(url); },
    },
  };
  runInNewContext(serviceWorkerSource, { self, caches, URL, fetch: fetcher });
  return { handlers, deletedCaches, openedWindowUrls };
}

test("service worker bypasses API and Socket.IO requests", () => {
  const { handlers } = createServiceWorkerHarness(async () => undefined);
  const handleFetch = handlers.get("fetch");
  assert.ok(handleFetch);
  for (const pathname of ["/api", "/api/v1/devices", "/socket.io", "/socket.io/?EIO=4&transport=polling"]) {
    let intercepted = false;
    handleFetch({
      request: { method: "GET", mode: "cors", url: `https://fallwatch.test${pathname}` },
      respondWith: () => { intercepted = true; },
    });
    assert.equal(intercepted, false, `${pathname} should remain network-only`);
  }
});

test("service worker waits for static asset caching before returning a network response", async () => {
  let beginPut!: () => void;
  const putStarted = new Promise<void>((resolve) => { beginPut = resolve; });
  let releasePut!: () => void;
  const putGate = new Promise<void>((resolve) => { releasePut = resolve; });
  const { handlers } = createServiceWorkerHarness(async () => { beginPut(); await putGate; });
  const handleFetch = handlers.get("fetch");
  assert.ok(handleFetch);
  let responsePromise: Promise<unknown> | undefined;
  handleFetch({
    request: { method: "GET", mode: "cors", url: "https://fallwatch.test/assets/app.js" },
    respondWith: (response: Promise<unknown>) => { responsePromise = response; },
  });
  assert.ok(responsePromise);
  let responseReturned = false;
  void responsePromise.then(() => { responseReturned = true; });
  await putStarted;
  await Promise.resolve();
  assert.equal(responseReturned, false);
  releasePut();
  const response = await responsePromise as { ok: boolean };
  assert.equal(response.ok, true);
});

test("successful navigations refresh the cached app shell", async () => {
  const putRequests: unknown[] = [];
  const { handlers } = createServiceWorkerHarness(async (request) => { putRequests.push(request); });
  const handleFetch = handlers.get("fetch");
  assert.ok(handleFetch);
  let responsePromise: Promise<unknown> | undefined;
  handleFetch({
    request: { method: "GET", mode: "navigate", url: "https://fallwatch.test/activity" },
    respondWith: (response: Promise<unknown>) => { responsePromise = response; },
  });
  assert.ok(responsePromise);
  const response = await responsePromise as { ok: boolean };
  assert.equal(response.ok, true);
  assert.deepEqual(putRequests, ["/"]);
});

test("offline navigations return the cached app shell", async () => {
  const cachedShell = { offline: true };
  const { handlers } = createServiceWorkerHarness(
    async () => undefined,
    async () => { throw new Error("offline"); },
    async (request) => request === "/" ? cachedShell : undefined,
  );
  const handleFetch = handlers.get("fetch");
  assert.ok(handleFetch);
  let responsePromise: Promise<unknown> | undefined;
  handleFetch({
    request: { method: "GET", mode: "navigate", url: "https://fallwatch.test/activity" },
    respondWith: (response: Promise<unknown>) => { responsePromise = response; },
  });
  assert.ok(responsePromise);
  assert.equal(await responsePromise, cachedShell);
});

test("service worker activation cleans only the previous FallWatch cache", async () => {
  const { handlers, deletedCaches } = createServiceWorkerHarness(async () => undefined);
  const activate = handlers.get("activate");
  assert.ok(activate);
  let activation: Promise<unknown> | undefined;
  activate({ waitUntil: (promise: Promise<unknown>) => { activation = promise; } });
  assert.ok(activation);
  await activation;
  assert.deepEqual(deletedCaches, ["fallwatch-react-pwa-v2", "fallwatch-react-pwa-v3"]);
});

test("notification click navigates an open app window to alerts", async () => {
  let navigatedTo = "";
  let focused = false;
  const client = {
    url: "https://fallwatch.test/",
    navigate: async (url: string) => { navigatedTo = url; return client; },
    focus: async () => { focused = true; },
  };
  const { handlers, openedWindowUrls } = createServiceWorkerHarness(async () => undefined, undefined, undefined, [client]);
  const notificationClick = handlers.get("notificationclick");
  assert.ok(notificationClick);
  let work: Promise<unknown> | undefined;
  let closed = false;
  notificationClick({
    notification: { data: { url: "/?page=alerts" }, close: () => { closed = true; } },
    waitUntil: (promise: Promise<unknown>) => { work = promise; },
  });
  assert.ok(work);
  await work;
  assert.equal(closed, true);
  assert.equal(navigatedTo, "https://fallwatch.test/?page=alerts");
  assert.equal(focused, true);
  assert.deepEqual(openedWindowUrls, []);
});

test("notification click opens alerts when no app window exists", async () => {
  const { handlers, openedWindowUrls } = createServiceWorkerHarness(async () => undefined);
  const notificationClick = handlers.get("notificationclick");
  assert.ok(notificationClick);
  let work: Promise<unknown> | undefined;
  notificationClick({ notification: { data: {}, close: () => undefined }, waitUntil: (promise: Promise<unknown>) => { work = promise; } });
  assert.ok(work);
  await work;
  assert.deepEqual(openedWindowUrls, ["https://fallwatch.test/?page=alerts"]);
});
