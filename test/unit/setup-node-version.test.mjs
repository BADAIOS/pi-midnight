// What setup says when Pi does not start: whether Pi is missing, or Node is too old for it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { tempDir } from "../helpers/temp-dir.mjs";

const setup = resolve(import.meta.dirname, "../../script/setup.mjs");

/** Runs setup's check with a Pi that exits as `piStatus` says, or no Pi for null, on a Node that reports `node`. */
function check({ node, piStatus }) {
  const home = tempDir("setup-node-");
  const version = join(home, "version.mjs");
  writeFileSync(
    version,
    `Object.defineProperty(process, "versions", { value: { ...process.versions, node: ${JSON.stringify(node)} } });\n`,
  );
  if (piStatus !== null) writeFileSync(join(home, "pi"), `#!/bin/sh\nexit ${piStatus}\n`, { mode: 0o755 });
  const run = spawnSync(process.execPath, ["--import", pathToFileURL(version).href, setup, "--check"], {
    encoding: "utf8",
    env: { HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PATH: [home, "/usr/bin", "/bin"].join(delimiter) },
  });
  return `${run.stdout}${run.stderr}`;
}

test("when Pi is installed and does not start on an old Node, setup names the Node version Pi needs", () => {
  const said = check({ node: "22.18.0", piStatus: 1 });
  assert.match(said, /Pi needs Node 22\.19 or later \(found 22\.18\.0\)\./);
  assert.doesNotMatch(said, /Pi is not on PATH/);
});

test("when Pi is missing, setup says so, on an old Node too", () => {
  assert.match(check({ node: "22.18.0", piStatus: null }), /Pi is not on PATH/);
  const current = check({ node: "22.19.0", piStatus: null });
  assert.match(current, /Pi is not on PATH/);
  assert.doesNotMatch(current, /Pi needs Node/);
});
