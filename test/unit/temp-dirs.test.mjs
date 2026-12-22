// Every temporary folder a test makes comes from test/helpers/temp-dir.mjs, which removes it when the test's process exits.
// No test calls a temporary-folder function directly.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { tempDir } from "../helpers/temp-dir.mjs";

const root = join(import.meta.dirname, "..", "..");
const HELPER = "test/helpers/temp-dir.mjs";
const DIRECT = /\bmkdtemp(?:Sync)?\b|\bmktemp\s+-d\b|\bTemporaryDirectory\b|\btempfile\.mkdtemp\b/;

/** Every file under a folder. @param {string} dir @returns {string[]} */
function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("no test file calls a temporary-folder function directly; the helper is the only one", () => {
  const offenders = files(join(root, "test"))
    .filter((path) => /\.(mjs|ts|py|sh)$/.test(path))
    .map((path) => relative(root, path))
    .filter((path) => path !== HELPER && path !== "test/unit/temp-dirs.test.mjs")
    .filter((path) => DIRECT.test(readFileSync(join(root, path), "utf8")));
  assert.deepEqual(offenders, []);
});

test("the helper's folders are gone once the process exits, whether its test passed or failed", () => {
  for (const outcome of ["pass", "fail"]) {
    const code = `
      import { tempDir } from ${JSON.stringify(join(root, HELPER))};
      const dir = tempDir("pi-midnight-helper-check-");
      console.log(dir);
      process.exitCode = ${outcome === "fail" ? 1 : 0};
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
    const dir = run.stdout.trim();
    assert.ok(dir.includes("pi-midnight-helper-check-"), run.stderr);
    assert.equal(existsSync(dir), false, `${outcome}: ${dir} was removed`);
  }
});

test("under node --test, a folder a test makes is gone when that test ends, passed or failed", () => {
  const dir = tempDir("pi-midnight-helper-per-test-");
  const file = join(dir, "fixture.test.mjs");
  writeFileSync(
    file,
    `import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { processTempDir, tempDir } from ${JSON.stringify(join(root, HELPER))};
const shared = processTempDir("pi-midnight-helper-file-");
let passed;
let failed;
test("a passing test", () => { passed = tempDir("pi-midnight-helper-a-"); });
test("a failing test", () => { failed = tempDir("pi-midnight-helper-b-"); throw new Error("expected"); });
test("the next test", () => {
  assert.equal(existsSync(passed), false, "the passing test's folder is gone");
  assert.equal(existsSync(failed), false, "the failing test's folder is gone");
  assert.equal(existsSync(shared), true, "a folder made for the whole file stays until its process ends");
});
`,
  );
  // A fresh test run: without this process's NODE_TEST_CONTEXT, the child reports in TAP on its standard output.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", file], { encoding: "utf8", env });
  assert.match(run.stdout, /^not ok 2 - a failing test/m, run.stdout);
  assert.match(run.stdout, /^ok 3 - the next test/m, run.stdout);
});

test("a test file makes a folder for the whole file with processTempDir, never with tempDir at its top level", () => {
  const offenders = files(join(root, "test"))
    .filter((path) => path.endsWith(".test.mjs") && !path.endsWith("temp-dirs.test.mjs"))
    .filter((path) => /^(?:const|let|var) [^=]+= tempDir\(/m.test(readFileSync(path, "utf8")))
    .map((path) => relative(root, path));
  assert.deepEqual(offenders, []);
});
