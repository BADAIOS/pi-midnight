// The real-terminal checks, divided among test files. script/test --installed runs those files in the same pool as
// every other test file, so the checks run beside the other tests, several parts at a time, and never more test
// files at once than the run was given cores. node test/visual/run.mjs still runs every scenario in one go.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/temp-dir.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// Each part's scenarios, named as test/visual/run.mjs names them. The parts take about as many screen captures
// each, and dialog-model-catalog-size sits with dialog-model-160, whose capture it reuses. Every scenario is in
// exactly one part, and each part has a part-N.test.mjs beside this file: test/unit/visual-parts.test.mjs checks
// both.
export const PARTS = [
  ["base-220", "base-160", "base-120", "base-100", "base-80", "base-60", "git-160", "git-100"],
  [
    "named-160",
    "named-100",
    "nothink-160",
    "typed-160",
    "typedlong-80",
    "typedscroll-80",
    "slash-160",
    "dialog-login-160",
    "dialog-confirm-160",
  ],
  ["dialog-model-160", "dialog-model-catalog-size", "dialog-model-line"],
  ["notice-cards"],
  ["file-cards", "status-redraw", "reload"],
];

/** The name of a part's test: its number and its scenarios. @param {number} part counted from 1 */
export function partTitle(part) {
  return `real-terminal checks, part ${part} of ${PARTS.length}: ${PARTS[part - 1].join(", ")}`;
}

/**
 * Runs one part's scenarios with test/visual/run.mjs and fails with its output when a check fails. The runner runs
 * in its own process group. When the test is cancelled, the whole group is stopped, and the test waits for the runner
 * to close before its temporary folder is removed.
 * @param {import("node:test").TestContext} t
 * @param {number} part counted from 1
 */
export async function realTerminalPart(t, part) {
  const env = { ...process.env, TMPDIR: tempDir("theme-visual-part-") };
  const child = spawn(process.execPath, [join(here, "run.mjs"), ...PARTS[part - 1]], { env, detached: true });
  // Stop the runner and the pseudo-terminal helper and Pi it started, not just the runner.
  const stop = () => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
    } catch {
      // The group has already ended.
    }
  };
  if (t.signal.aborted) stop();
  else t.signal.addEventListener("abort", stop, { once: true });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  // The exit status once the runner has closed, or the error when it could not start.
  const ended = await new Promise((resolve) => {
    child.on("error", (error) => {
      if (child.pid === undefined) resolve(error);
    });
    child.on("close", (code, signal) => resolve(code ?? signal));
  });
  t.signal.removeEventListener("abort", stop);
  t.diagnostic(output.trimEnd());
  assert.equal(ended, 0, output);
}
