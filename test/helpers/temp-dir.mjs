// The one way a test makes a temporary folder. tempDir's folder is removed when the test that made it ends, pass or
// fail, after the test has finished and awaited the processes it started; a folder made outside any test, at the top
// of a test file, is removed when the file's tests end. processTempDir is for code that runs outside a test, such as
// the module that loads Pi for the tests or the real-terminal runner: its folder is removed when the process exits.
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
 * A new, empty folder under the system's temporary folder, removed when the test that made it ends, or when the file's
 * tests end for a folder made outside any test.
 * @param {string} [prefix]
 */
export function tempDir(prefix = "pi-midnight-") {
  const dir = processTempDir(prefix);
  // node:test attaches the hook to the test running now, or to the file when no test is running.
  after(() => remove(dir));
  return dir;
}

/**
 * A new, empty folder under the system's temporary folder, removed when the process exits.
 * @param {string} [prefix]
 */
export function processTempDir(prefix = "pi-midnight-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.add(dir);
  return dir;
}
