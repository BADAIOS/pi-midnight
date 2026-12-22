// test/helpers/pi-runtime.mjs and script/check resolve @earendil-works/pi-tui from the selected SDK in both
// nested and side-by-side node_modules layouts, and report a genuinely missing package accurately.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkPath } from "../helpers/check-path.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const runtimeUrl = pathToFileURL(join(repo, "test/helpers/pi-runtime.mjs")).href;

/**
 * Create a synthetic @earendil-works/pi-coding-agent SDK folder with optional nested and/or side-by-side pi-tui.
 * Uses plain directories and files only (no symlinks).
 */
function makeSdkFixture(root, { nested = false, sideBySide = false, tuiTypes = true } = {}) {
  const sdk = join(root, "node_modules/@earendil-works/pi-coding-agent");
  mkdirSync(join(sdk, "dist"), { recursive: true });
  writeFileSync(
    join(sdk, "package.json"),
    JSON.stringify({ name: "@earendil-works/pi-coding-agent", main: "dist/index.js" }),
  );
  writeFileSync(join(sdk, "dist/index.js"), "export const sdk = true;\n");
  writeFileSync(join(sdk, "dist/index.d.ts"), "export declare const sdk: true;\n");

  const writeTui = (pkgDir, marker) => {
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "@earendil-works/pi-tui",
        type: "module",
        main: "dist/index.js",
        types: "./dist/index.d.ts",
      }),
    );
    writeFileSync(join(pkgDir, "dist/index.js"), `export const layout = ${JSON.stringify(marker)};\n`);
    if (tuiTypes)
      writeFileSync(join(pkgDir, "dist/index.d.ts"), `export declare const layout: ${JSON.stringify(marker)};\n`);
  };

  if (nested) writeTui(join(sdk, "node_modules/@earendil-works/pi-tui"), "nested");
  if (sideBySide) writeTui(join(root, "node_modules/@earendil-works/pi-tui"), "side-by-side");
  return sdk;
}

function importTui(sdk) {
  const { NODE_OPTIONS: _nodeOptions, MIDNIGHT_TEST_NODE_OPTIONS: _testNodeOptions, ...rest } = process.env;
  const env = { ...rest, PI_TEST_PACKAGE_DIR: sdk };
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `await import(${JSON.stringify(runtimeUrl)}); const tui = await import("@earendil-works/pi-tui"); console.log(tui.layout);`,
    ],
    { env, encoding: "utf8" },
  );
}

function runCheck(sdk) {
  const env = {
    PATH: checkPath(),
    HOME: tempDir("pi-runtime-check-home-"),
    TMPDIR: tempDir("pi-runtime-check-tmp-"),
    PI_TEST_PACKAGE_DIR: sdk,
  };
  return spawnSync("sh", [join(repo, "script/check")], { cwd: repo, env, encoding: "utf8" });
}

test("pi-runtime resolves @earendil-works/pi-tui when nested under the SDK", () => {
  const sdk = makeSdkFixture(tempDir("pi-runtime-nested-"), { nested: true });
  const r = importTui(sdk);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "nested");
});

test("pi-runtime resolves @earendil-works/pi-tui when installed beside the SDK", () => {
  const sdk = makeSdkFixture(tempDir("pi-runtime-sibling-"), { sideBySide: true });
  const r = importTui(sdk);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "side-by-side");
});

test("pi-runtime prefers a nested @earendil-works/pi-tui over a side-by-side copy", () => {
  const sdk = makeSdkFixture(tempDir("pi-runtime-both-"), { nested: true, sideBySide: true });
  const r = importTui(sdk);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "nested");
});

test("pi-runtime reports a missing @earendil-works/pi-tui and names the selected SDK", () => {
  const sdk = makeSdkFixture(tempDir("pi-runtime-missing-"));
  const r = importTui(sdk);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /@earendil-works\/pi-tui/);
  assert.ok(r.stderr.includes(sdk), r.stderr);
});

test("script/check resolves @earendil-works/pi-tui when nested under the SDK", () => {
  const sdk = makeSdkFixture(tempDir("check-nested-"), { nested: true });
  const r = runCheck(sdk);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.doesNotMatch(out, /TS2307: Cannot find module '@earendil-works\/pi-tui'/);
  assert.match(out, /TS2305: Module '"@earendil-works\/pi-tui"' has no exported member/);
});

test("script/check resolves @earendil-works/pi-tui when installed beside the SDK", () => {
  const sdk = makeSdkFixture(tempDir("check-sibling-"), { sideBySide: true });
  const r = runCheck(sdk);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.doesNotMatch(out, /TS2307: Cannot find module '@earendil-works\/pi-tui'/);
  assert.match(out, /TS2305: Module '"@earendil-works\/pi-tui"' has no exported member/);
});

test("script/check reports a missing @earendil-works/pi-tui before invoking tsc", () => {
  const sdk = makeSdkFixture(tempDir("check-missing-"));
  const r = runCheck(sdk);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /@earendil-works\/pi-tui/);
  assert.ok(r.stderr.includes(sdk), r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /TS2307/);
});

test("script/check reports missing @earendil-works/pi-tui type declarations", () => {
  const sdk = makeSdkFixture(tempDir("check-missing-types-"), { sideBySide: true, tuiTypes: false });
  const r = runCheck(sdk);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /@earendil-works\/pi-tui/);
  assert.match(r.stderr, /index\.d\.ts/);
});
