// test/helpers/test-parts.mjs lets one module of tests run as several test files. Each test runs in exactly one of
// them, and every part of the setup tests has the test file that runs it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const root = join(import.meta.dirname, "..", "..");
const run = promisify(execFile);

test("a test of a module divided into parts runs only in the test file that runs its part", async (t) => {
  const dir = tempDir("pi-midnight-parts-");
  const helper = pathToFileURL(join(root, "test/helpers/test-parts.mjs")).href;
  const tests = [
    `import { part, test } from "${helper}";`,
    "part(1);",
    "test('first', () => {});",
    "test('second', { skip: true }, () => {});",
    "part(2);",
    "test('third', async () => {});",
  ];
  writeFileSync(join(dir, "tests.mjs"), `${tests.join("\n")}\n`);
  for (const number of [1, 2]) {
    const text = `import { runPart } from "${helper}";\nrunPart(${number});\nawait import("./tests.mjs");\n`;
    writeFileSync(join(dir, `part-${number}.test.mjs`), text);
  }
  // A fresh test run: without this process's NODE_TEST_CONTEXT, the child reports in TAP on its standard output.
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env;
  /** The tests one file ran, by name. @param {string} file */
  const names = async (file) => {
    const args = ["--test", "--test-reporter=tap", join(dir, file)];
    const r = await run(process.execPath, args, { env, encoding: "utf8", signal: t.signal });
    return [...r.stdout.matchAll(/^ok \d+ - (\w+)/gm)].map((m) => m[1]);
  };
  assert.deepEqual(await names("part-1.test.mjs"), ["first", "second"]);
  assert.deepEqual(await names("part-2.test.mjs"), ["third"]);
});

test("every setup test is in a part, and every part has the test file that runs it", () => {
  const dir = join(root, "test/integration");
  const text = readFileSync(join(dir, "setup-tests.mjs"), "utf8");
  const marks = [...text.matchAll(/^part\((\d+)\);$/gm)];
  const numbers = marks.map((m) => Number(m[1]));
  assert.ok(numbers.length > 1, "the setup tests are in more than one part");
  assert.deepEqual(
    numbers,
    numbers.map((_, index) => index + 1),
    "the parts are numbered from 1 in order",
  );
  assert.ok(marks[0].index < text.search(/^test\(/m), "the first part begins before the first test");
  // Each part holds a test, so no test file runs nothing.
  for (const [index, mark] of marks.entries()) {
    const end = marks[index + 1]?.index ?? text.length;
    assert.match(text.slice(mark.index, end), /^test\(/m, `part ${index + 1}`);
  }
  const files = readdirSync(dir).filter((name) => /^setup-\d+\.test\.mjs$/.test(name));
  assert.deepEqual(
    files.sort(),
    numbers.map((number) => `setup-${number}.test.mjs`),
  );
  for (const number of numbers) {
    const file = readFileSync(join(dir, `setup-${number}.test.mjs`), "utf8");
    assert.ok(file.includes(`runPart(${number});\nawait import("./setup-tests.mjs");`), `setup-${number}.test.mjs`);
  }
});
