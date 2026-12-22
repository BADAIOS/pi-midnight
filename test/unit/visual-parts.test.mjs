// The real-terminal checks run as test files, one per part (test/visual/parts.mjs). Every scenario the runner
// knows is in exactly one part, and every part has its test file, so no check is left out or run twice.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { PARTS } from "../visual/parts.mjs";

const visual = join(import.meta.dirname, "..", "visual");
const run = promisify(execFile);

test("every real-terminal scenario is in exactly one part", async (t) => {
  const args = [join(visual, "run.mjs"), "--list"];
  const listed = await run(process.execPath, args, { encoding: "utf8", signal: t.signal });
  const known = listed.stdout.trim().split("\n");
  assert.ok(known.includes("base-160") && known.includes("reload"), listed.stdout);
  assert.deepEqual(PARTS.flat().sort(), known.sort());
});

test("every part has a test file that runs it, and no test file runs a part that does not exist", () => {
  const files = readdirSync(visual).filter((name) => name.endsWith(".test.mjs"));
  assert.deepEqual(files.sort(), PARTS.map((_, index) => `part-${index + 1}.test.mjs`).sort());
  for (const [index, name] of files.entries()) {
    const text = readFileSync(join(visual, name), "utf8");
    assert.ok(text.includes(`test(partTitle(${index + 1}), (t) => realTerminalPart(t, ${index + 1}));`), name);
  }
});
