// "codexUsageFile": false keeps the usage file from being written, whatever else in pi-midnight.json is wrong.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { codexUsageFilePath } from "../../lib/codex-usage-file.mjs";
import { loadSettings } from "../../lib/settings.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const command = resolve(import.meta.dirname, "../../bin/pi-midnight-usage");

test("a usage file that is turned off stays off beside any invalid setting", () => {
  const home = tempDir("usage-off-");
  const agent = join(home, "agent");
  mkdirSync(agent);
  const env = { HOME: home, PI_CODING_AGENT_DIR: agent, PATH: process.env.PATH };
  for (const wrong of [
    { label: { color: "red" } },
    { label: "WORK" },
    { theme: "Noon" },
    { folders: "none" },
    { localProviders: ["ollama"] },
    { activityColors: { "a-package": 1 } },
    { usageRefreshMinutes: -1 },
  ]) {
    const given = JSON.stringify(wrong);
    writeFileSync(join(agent, "pi-midnight.json"), JSON.stringify({ codexUsageFile: false, ...wrong }));
    const loaded = loadSettings(env);
    assert.ok(loaded.problems.length > 0, `${given} is reported`);
    assert.deepEqual(loaded.settings, { codexUsageFile: false }, given);
    assert.equal(codexUsageFilePath(/** @type {any} */ (loaded.settings), env), null, given);
    const run = spawnSync(process.execPath, [command, "--write", "--json"], { env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(run.stdout).outcome, "off", given);
  }
  assert.ok(!existsSync(join(home, ".local")), "nothing was written");
});
