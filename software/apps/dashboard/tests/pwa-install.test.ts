import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pwaInstallGuidance } from "../src/pwa-install.ts";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const publicDirectory = resolve(testDirectory, "../public");

test("PWA install guidance explains when HTTPS is required", () => {
  assert.match(pwaInstallGuidance(false, false), /HTTPS/);
  assert.match(pwaInstallGuidance(true, false), /Safari/);
  assert.match(pwaInstallGuidance(true, true), /app installation/);
});

test("PWA manifest, install icons, and HTML links agree", async () => {
  const [manifestText, html] = await Promise.all([
    readFile(resolve(publicDirectory, "manifest.webmanifest"), "utf8"),
    readFile(resolve(testDirectory, "../index.html"), "utf8"),
  ]);
  const manifest = JSON.parse(manifestText) as {
    lang: string;
    start_url: string;
    scope: string;
    display: string;
    orientation: string;
    icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
  };

  assert.equal(manifest.lang, "en");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.orientation, "any", "installed dashboard must remain usable in portrait and landscape");
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"\s*\/>/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/fallwatch-180\.png"\s*\/>/);

  for (const icon of manifest.icons) {
    assert.equal(icon.type, "image/png");
    const bytes = await readFile(resolve(publicDirectory, icon.src.slice(1)));
    assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a", `${icon.src} must be a PNG`);
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    assert.equal(`${width}x${height}`, icon.sizes, `${icon.src} dimensions must match the manifest`);
  }
});
