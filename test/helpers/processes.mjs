// Whether a process a test started has exited.
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** @param {number} pid */
const statusArgs = (pid) => ["-o", "stat=", "-p", String(pid)];

/** @param {string} state */
const ended = (state) => state === "" || state.startsWith("Z");

/**
 * Whether a process has exited: ps no longer lists it, or lists it as ended and waiting for its parent to collect it
 * (state Z). Signal 0 still reaches such a process, so it cannot tell. Whether the parent ever collects it is up to
 * that parent, so a test waits for this and never for the process to leave the list.
 * @param {number} pid
 */
export function exited(pid) {
  return ended(spawnSync("ps", statusArgs(pid), { encoding: "utf8" }).stdout.trim());
}

/** Wait for the kernel to finish ending a signalled child, not for its new parent to collect it.
 * @param {number} pid @param {AbortSignal} signal
 */
export async function waitForExit(pid, signal) {
  for (;;) {
    try {
      const { stdout } = await run("ps", statusArgs(pid), { signal });
      if (ended(stdout.trim())) return;
    } catch (error) {
      const e = /** @type {import("node:child_process").ExecFileException} */ (error);
      if (e.code === 1 && !e.stdout && !e.stderr) return; // No matching process.
      throw error;
    }
  }
}
