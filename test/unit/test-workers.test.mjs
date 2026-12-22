// The standard pool reads the worker count from script/test-workers. A positive lease gives one worker per core.
// An empty result leaves the choice to the pool.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const run = promisify(execFile);

/** @param {import("node:test").TestContext} t @param {string | undefined} cores */
async function workers(t, cores) {
  const env = { ...process.env };
  delete env.FLEET_CONTROL_LEASE_CORES;
  if (cores !== undefined) env.FLEET_CONTROL_LEASE_CORES = cores;
  const { stdout } = await run("script/test-workers", [], { cwd: repo, env, encoding: "utf8", signal: t.signal });
  return stdout;
}

test("a positive whole number of cores is the worker count", async (t) => {
  assert.equal(await workers(t, "3"), "3\n");
  assert.equal(await workers(t, "12"), "12\n");
});

test("no lease, or a value that is not a positive whole number, prints nothing", async (t) => {
  for (const cores of [undefined, "", "0", "03", "-2", "2.5", "two", "3 "]) {
    assert.equal(await workers(t, cores), "", `FLEET_CONTROL_LEASE_CORES=${JSON.stringify(cores)}`);
  }
});
