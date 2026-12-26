// The one way a test makes a temporary folder. tempDir is for inside a test: its folder is removed when that test
// ends, pass or fail, after the test has finished and awaited the processes it started. processTempDir is for a
// whole test file (at top level) or code outside tests, such as the module that loads Pi for the tests or the
// real-terminal runner: its folder is removed when the process exits.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** @type {Set<string>} */
const made = new Set();

/** Removes one folder made here, and forgets it. @param {string} dir */
function remove(dir) {
  made.delete(dir);
  rmSync(dir, { recursive: true, force: true });
}

/** Removes every folder made so far. Runs at exit, after anything a test left. */
export function removeTempDirs() {
  for (const dir of [...made]) remove(dir);
}
process.once("exit", removeTempDirs);

/**
 * A new, empty folder under the system's temporary folder, or under another one, for use inside a test. It is removed
 * when that test ends. Use processTempDir at a test file's top level or outside tests.
 * @param {string} [prefix] @param {string} [parent]
 */
export function tempDir(prefix = "pi-midnight-", parent = tmpdir()) {
  const dir = processTempDir(prefix, parent);
  // node:test attaches the hook to the test running now, or to the file when no test is running.
  after(() => remove(dir));
  return dir;
}

/**
 * A new, empty folder under the system's temporary folder, or under another one, removed when the process exits.
 * @param {string} [prefix] @param {string} [parent]
 */
export function processTempDir(prefix = "pi-midnight-", parent = tmpdir()) {
  const dir = mkdtempSync(join(parent, prefix));
  made.add(dir);
  return dir;
}
