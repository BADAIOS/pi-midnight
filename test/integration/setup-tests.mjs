// Runs script/setup against a throwaway Pi agent folder. The tests install from answers, check, run setup
// again, uninstall, and reinstall. Uninstall restores the previous color theme. Needs pi on PATH.
//
// The tests are in five parts, each marked with part(n), and setup-N.test.mjs beside this file runs part N, so the
// parts run at the same time (test/helpers/test-parts.mjs). The tests of part 1 share the agent folder made below
// and run in order. Every later test makes its own with freshEnv, so a new one can go in any later part.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { DEFAULT_LABEL_COLOR, loginName } from "../../lib/settings.mjs";
import { SIGN_IN_ERRORS, speaking } from "../helpers/codex-stand-in.mjs";
import { coreTextEnv } from "../helpers/coretext.mjs";
import { processTempDir, tempDir } from "../helpers/temp-dir.mjs";
import { part, test } from "../helpers/test-parts.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = processTempDir("theme-setup-");
const agent = join(root, "agent");
mkdirSync(agent);
writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "dark" }));
// A throwaway VS Code settings file, with a comment and an existing terminal color, stands in for the real one.
const vscode = join(root, "vscode-settings.json");
const vscodeBefore = `{\n  // a comment setup must keep\n  "editor.fontSize": 13,\n  "workbench.colorCustomizations": { "terminal.background": "#191A1B" }\n}\n`;
writeFileSync(vscode, vscodeBefore);
const env = {
  ...process.env,
  PI_CODING_AGENT_DIR: agent,
  PI_OFFLINE: "1",
  PI_SKIP_VERSION_CHECK: "1",
  PI_TELEMETRY: "0",
  PI_MIDNIGHT_VSCODE_SETTINGS: vscode,
  TERM_PROGRAM: "vscode",
};
const setup = (...args) => spawnSync(join(repo, "script/setup"), args, { env, encoding: "utf8", input: "" });
const piSettings = () => JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"));
const answers = join(root, "answers.json");
writeFileSync(
  answers,
  JSON.stringify({
    // An old schema value, which setup replaces with the current one.
    schema: "pi-midnight.settings.v0",
    label: { text: "WORK", color: "#FF0033" },
    folders: [{ path: "~/projects/a", text: "A", color: "#3B68B8" }],
    vscode: { terminalColors: true, font: false },
  }),
);
const vscodeSettings = () => readFileSync(vscode, "utf8");

after(() => rmSync(root, { recursive: true, force: true }));

part(1);

test("check reports a missing install and changes nothing", () => {
  // Another package whose path starts with this repository's path is not this package.
  const addon = join(repo, "test/visual/fixtures/status-addon");
  assert.equal(spawnSync("pi", ["install", addon], { env, encoding: "utf8" }).status, 0);
  const r = setup("--check");
  assert.equal(spawnSync("pi", ["remove", addon], { env, encoding: "utf8" }).status, 0);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /not installed in Pi/);
  assert.match(r.stdout, /no saved settings yet/);
  assert.equal(piSettings().theme, "dark");
  assert.equal(existsSync(join(agent, "pi-midnight.json")), false);
});

test("without a terminal, install uses the defaults, says so, and succeeds", () => {
  const r = setup();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /nothing was saved/);
  assert.equal(piSettings().theme, "Midnight");
  assert.equal(existsSync(join(agent, "pi-midnight.json")), false);
  assert.equal(vscodeSettings(), vscodeBefore, "VS Code is never changed without a yes");
  assert.match(r.stdout, /VS Code's terminal colors and font differ from the recommended ones/);
});

test("answers from a file are checked and saved, and a second run changes nothing", () => {
  const bad = join(root, "bad.json");
  writeFileSync(bad, JSON.stringify({ label: { color: "red" } }));
  assert.equal(setup("--answers", bad).status, 1);
  assert.equal(existsSync(join(agent, "pi-midnight.json")), false);
  assert.equal(setup("--answers", answers).status, 0);
  const saved = JSON.parse(readFileSync(join(agent, "pi-midnight.json"), "utf8"));
  const { vscode: _vscode, ...expected } = JSON.parse(readFileSync(answers, "utf8"));
  assert.deepEqual(
    saved,
    { ...expected, schema: "pi-midnight.settings.v1" },
    "every answer is saved, with the current schema",
  );
  assert.equal(saved.vscode, undefined, "VS Code answers are not theme settings");
  assert.match(vscodeSettings(), /"terminal\.background": "#000000"/);
  assert.match(vscodeSettings(), /"terminal\.integrated\.minimumContrastRatio": 1/);
  assert.match(vscodeSettings(), /a comment setup must keep/);
  assert.doesNotMatch(vscodeSettings(), /fontFamily/, "the font was declined");
  const before = readFileSync(join(agent, "settings.json"), "utf8");
  const again = setup();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /Keeping your settings/);
  assert.equal(readFileSync(join(agent, "settings.json"), "utf8"), before);
  assert.equal(setup("--check").status, 0);
  // Setup never asks about keepToolDisplays, so answers that leave it out keep the list, and answers that set
  // it replace the list.
  const settingsFile = join(agent, "pi-midnight.json");
  writeFileSync(settingsFile, JSON.stringify({ ...saved, keepToolDisplays: ["task_list"] }));
  assert.equal(setup("--answers", answers).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, "utf8")).keepToolDisplays, ["task_list"]);
  const emptied = join(root, "answers-no-tools.json");
  writeFileSync(emptied, JSON.stringify({ label: { text: "WORK" }, keepToolDisplays: [] }));
  assert.equal(setup("--answers", emptied).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, "utf8")).keepToolDisplays, []);
  assert.equal(setup("--answers", answers).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(settingsFile, "utf8")).keepToolDisplays, [], "an empty list is kept too");
});

test("a reconfigure without a terminal keeps valid saved answers and says so", () => {
  const saved = readFileSync(join(agent, "pi-midnight.json"), "utf8");
  const r = setup("--reconfigure");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /nothing changed\. Your settings in .* stay in effect\./);
  assert.doesNotMatch(r.stdout, /uses the defaults/);
  assert.equal(readFileSync(join(agent, "pi-midnight.json"), "utf8"), saved);
});

test("check reports the scheduled refresh from the scheduler itself, and uninstall keeps a job it cannot confirm stopped", () => {
  // Stand-ins for launchctl and systemctl on PATH. The status query prints and exits as the test writes; a stop exits
  // as told. HOME is a throwaway folder, so the job files are never the real ones.
  const home = join(root, "refresh home");
  const bin = join(root, "scheduler bin");
  mkdirSync(bin, { recursive: true });
  const standIn = `#!/bin/sh\ncase "$*" in\n  *print*|*show*) cat "${root}/scheduler-out"; exit "$(cat "${root}/scheduler-status")" ;;\n  *bootout*|*disable*) exit "$(cat "${root}/scheduler-stop")" ;;\n  *) exit 0 ;;\nesac\n`;
  for (const name of ["launchctl", "systemctl"]) {
    writeFileSync(join(bin, name), standIn);
    chmodSync(join(bin, name), 0o755);
  }
  const jobEnv = { ...env, HOME: home, PATH: `${bin}:${process.env.PATH}` };
  const run = (...args) => spawnSync(join(repo, "script/setup"), args, { env: jobEnv, encoding: "utf8", input: "" });
  const mac = process.platform === "darwin";
  const state = mac ? "loaded" : "active";
  /** @param {number} stop @param {"running" | "stopped" | "absent" | "unknown"} now */
  const scheduler = (stop, now) => {
    writeFileSync(join(root, "scheduler-stop"), String(stop));
    const [status, out] = mac
      ? { running: [0, ""], stopped: [113, ""], absent: [113, ""], unknown: [112, ""] }[now]
      : {
          running: [0, "LoadState=loaded\nActiveState=active\n"],
          stopped: [0, "LoadState=loaded\nActiveState=inactive\n"],
          absent: [0, "LoadState=not-found\nActiveState=inactive\n"],
          unknown: [0, "LoadState=loaded\nActiveState=deactivating\n"],
        }[now];
    writeFileSync(join(root, "scheduler-status"), String(status));
    writeFileSync(join(root, "scheduler-out"), String(out));
  };
  const jobFiles = mac
    ? [join(home, "Library", "LaunchAgents", "pi-midnight-usage-refresh.plist")]
    : ["service", "timer"].map((ext) => join(home, ".config", "systemd", "user", `pi-midnight-usage-refresh.${ext}`));
  for (const file of jobFiles) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "job\n");
  }
  // A record that names commands of its own: setup must never run them.
  const marker = join(root, "record command ran");
  const recordCommand = join(root, "record-command");
  writeFileSync(recordCommand, `#!/bin/sh\ntouch "${marker}"\n`);
  chmodSync(recordCommand, 0o755);
  const recordFile = join(agent, "pi-midnight.install.json");
  const writeJob = (/** @type {Record<string, unknown>} */ job) => {
    const record = JSON.parse(readFileSync(recordFile, "utf8"));
    record.usageRefreshJob = { files: jobFiles, stop: [[recordCommand]], status: [recordCommand], ...job };
    writeFileSync(recordFile, JSON.stringify(record));
  };

  writeJob({ minutes: 20 });
  scheduler(0, "running");
  const scheduled = run("--check");
  assert.equal(scheduled.status, 0, scheduled.stdout);
  assert.match(scheduled.stdout, /refresh is scheduled every 20 minutes/, "the confirmed interval, not the setting's");
  assert.match(scheduled.stdout, /usageRefreshMinutes is 15, but the job is scheduled every 20 minutes/);

  writeJob({ minutes: 1 });
  const single = run("--check");
  assert.equal(single.status, 0, single.stdout);
  assert.match(single.stdout, /refresh is scheduled every minute \(/);
  assert.match(single.stdout, /the job is scheduled every minute\./);
  writeJob({ minutes: 20, pendingMinutes: 1 });
  assert.match(run("--check").stdout, /last asked for every minute\./);

  writeJob({ minutes: 20, pendingMinutes: 30 });
  const pending = run("--check");
  assert.match(pending.stdout, /could not confirm its current interval/);
  assert.match(pending.stdout, /last confirmed interval was every 20 minutes/);
  assert.match(pending.stdout, /last asked for every 30 minutes/);
  assert.doesNotMatch(pending.stdout, /scheduled every 20 minutes/, "the old interval is not called the current one");

  const settingsFile = join(agent, "pi-midnight.json");
  const settingsBefore = readFileSync(settingsFile, "utf8");
  writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(settingsBefore), codexUsageFile: false }));
  const fileOff = run("--check");
  writeFileSync(settingsFile, settingsBefore);
  assert.match(fileOff.stdout, /scheduled, but codexUsageFile is false .* write no file/);

  // The job has no screen of its own, so the check says why its last reading failed.
  const codex = speaking({ id: 2, error: SIGN_IN_ERRORS.expired });
  const signedOut = { ...jobEnv, PATH: `${codex.bin}:${jobEnv.PATH}` };
  const command = join(repo, "bin", "pi-midnight-usage");
  assert.equal(spawnSync(process.execPath, [command, "--write"], { env: signedOut }).status, 1);
  const expired = spawnSync(join(repo, "script/setup"), ["--check"], { env: signedOut, encoding: "utf8", input: "" });
  assert.equal(expired.status, 0, expired.stdout);
  assert.match(expired.stdout, /note: .*Codex's ChatGPT sign-in has expired.*codex login/);
  assert.equal(codex.received().filter((m) => m.id === 2).length, 1, "the check asks Codex nothing");

  scheduler(0, mac ? "absent" : "stopped");
  const notRunning = run("--check");
  assert.equal(notRunning.status, 1);
  assert.match(notRunning.stdout, new RegExp(`is not ${state}`));

  scheduler(0, "unknown");
  const unknown = run("--check");
  assert.equal(unknown.status, 1);
  assert.match(unknown.stdout, new RegExp(`could not confirm whether the scheduled refresh .* is ${state}`));

  scheduler(1, "unknown");
  const kept = run("--uninstall");
  assert.equal(kept.status, 1, kept.stdout);
  assert.match(
    kept.stdout,
    /The scheduled refresh of the ChatGPT usage file was not removed\. Setup could not confirm/,
  );
  assert.ok(JSON.parse(readFileSync(recordFile, "utf8")).usageRefreshJob, "the undo record stays for a retry");
  for (const file of jobFiles) assert.equal(existsSync(file), true);

  scheduler(1, "absent");
  const retried = run("--uninstall");
  assert.equal(retried.status, 0, retried.stdout);
  for (const file of jobFiles) assert.equal(existsSync(file), false);
  assert.equal(existsSync(recordFile), false);
  assert.equal(existsSync(marker), false, "no command named in the record ever ran");
  assert.equal(setup("--answers", answers).status, 0, "reinstalled for the tests that follow");
});

test("uninstall removes the package and the settings, restores the color theme, and allows a reinstall", () => {
  const r = setup("--uninstall");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(piSettings().theme, "dark");
  assert.deepEqual(piSettings().packages ?? [], []);
  assert.equal(existsSync(join(agent, "pi-midnight.json")), false);
  assert.equal(existsSync(join(agent, "pi-midnight.install.json")), false);
  assert.equal(vscodeSettings(), vscodeBefore, "VS Code's terminal settings are put back");
  assert.match(vscodeSettings(), /a comment setup must keep/);
  assert.equal(setup("--answers", answers).status, 0);
  assert.equal(setup("--check").status, 0);
  assert.equal(setup("--uninstall", "--keep-settings").status, 0);
  assert.equal(existsSync(join(agent, "pi-midnight.json")), true, "--keep-settings keeps the answers");
  // Everything else is undone as in a plain uninstall.
  assert.equal(piSettings().theme, "dark");
  assert.deepEqual(piSettings().packages ?? [], []);
  assert.equal(vscodeSettings(), vscodeBefore);
  assert.equal(existsSync(join(agent, "pi-midnight.install.json")), false);
});

part(2);

// A separate throwaway agent folder and VS Code settings file for each recovery test.
function freshEnv(extra = {}) {
  const base = tempDir("theme-setup-recovery-");
  const agentDir = join(base, "agent");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
  const vs = join(base, "vscode-settings.json");
  writeFileSync(vs, vscodeBefore);
  const e = { ...env, PI_CODING_AGENT_DIR: agentDir, PI_MIDNIGHT_VSCODE_SETTINGS: vs, ...extra };
  const run = (args, more = {}) =>
    spawnSync(join(repo, "script/setup"), args, { env: { ...e, ...more }, encoding: "utf8", input: "" });
  const theme = () => JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).theme;
  return { base, agentDir, vs, run, theme, record: join(agentDir, "pi-midnight.install.json") };
}

test("answers that leave out folders or keepStatusColors keep them, and answers that set them replace them", () => {
  const f = freshEnv();
  try {
    const saved = () => JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"));
    const answer = (name, extra) => {
      const file = join(f.base, `${name}.json`);
      writeFileSync(file, JSON.stringify({ label: { text: "WORK", color: "#FF0033" }, ...extra }));
      const r = f.run(["--answers", file]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return saved();
    };
    const folder = (text) => [{ path: "~/projects/client-a", text, color: "#3B68B8" }];
    /** @type {[string, unknown[], unknown[]][]} */
    const cases = [
      ["folders", folder("A"), folder("B")],
      ["keepStatusColors", ["build-status"], ["deploy-status"]],
    ];
    for (const [key, first, second] of cases) {
      assert.deepEqual(answer(`${key}-set`, { [key]: first })[key], first, `${key}: given`);
      assert.deepEqual(answer(`${key}-omitted`, {})[key], first, `${key}: left out, so kept`);
      assert.deepEqual(answer(`${key}-replaced`, { [key]: second })[key], second, `${key}: given again, so replaced`);
      assert.deepEqual(answer(`${key}-emptied`, { [key]: [] })[key], [], `${key}: given empty, so emptied`);
      assert.deepEqual(answer(`${key}-omitted-again`, {})[key], [], `${key}: an empty list is kept too`);
    }
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("answers that leave out the theme, the label's text or its color keep the saved ones", () => {
  const f = freshEnv();
  try {
    let count = 0;
    const answer = (given) => {
      const file = join(f.base, `answers-${++count}.json`);
      writeFileSync(file, JSON.stringify(given));
      const r = f.run(["--answers", file]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      const { schema: _schema, ...saved } = JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"));
      return saved;
    };
    assert.deepEqual(answer({ label: { text: "FIRST" } }), { label: { text: "FIRST" } }, "nothing saved, so defaults");
    assert.equal(f.theme(), "Midnight");
    const all = { theme: "Zenith", label: { text: "WORK", color: "#3B82F6" } };
    assert.deepEqual(answer(all), all);
    assert.deepEqual(answer({ vscode: { font: false } }), all, "neither given, so both kept");
    assert.equal(f.theme(), "Zenith", "Pi keeps the saved theme");
    assert.deepEqual(answer({ label: { text: "HOME" } }), { ...all, label: { text: "HOME", color: "#3B82F6" } });
    assert.deepEqual(answer({ label: { color: "#FF0033" } }), { ...all, label: { text: "HOME", color: "#FF0033" } });
    assert.deepEqual(answer({ theme: "Midnight" }), { theme: "Midnight", label: { text: "HOME", color: "#FF0033" } });
    assert.equal(f.theme(), "Midnight");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("--restore-vscode names a VS Code file it cannot read, and still puts the other one back", () => {
  const f = freshEnv();
  try {
    const file = join(f.base, "answers.json");
    writeFileSync(file, JSON.stringify({ vscode: { terminalColors: true, font: false } }));
    const other = join(f.base, "other-settings.json");
    writeFileSync(other, vscodeBefore);
    assert.equal(f.run(["--answers", file]).status, 0);
    assert.equal(f.run(["--answers", file], { PI_MIDNIGHT_VSCODE_SETTINGS: other }).status, 0);
    const good = readFileSync(f.vs, "utf8");
    const broken = good.replace("13,", "13,,");
    writeFileSync(f.vs, broken);
    const r = f.run(["--restore-vscode"]);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, "", "no stack trace");
    assert.ok(r.stdout.includes(`VS Code settings were not put back:`) && r.stdout.includes(f.vs), r.stdout);
    assert.equal(readFileSync(f.vs, "utf8"), broken, "the broken file is left alone");
    assert.equal(readFileSync(other, "utf8"), vscodeBefore, "the other file is back");
    writeFileSync(f.vs, good);
    chmodSync(f.base, 0o500);
    const refused = f.run(["--restore-vscode"]);
    chmodSync(f.base, 0o700);
    assert.equal(refused.status, 1);
    assert.equal(refused.stderr, "", "no stack trace when the file cannot be written");
    assert.ok(refused.stdout.includes("VS Code settings were not put back:"), refused.stdout);
    assert.equal(readFileSync(f.vs, "utf8"), good);
    assert.equal(f.run(["--restore-vscode"]).status, 0, "it works once the file is repaired");
    assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("settings files that are links stay links, and keep their mode, through install, restore and uninstall", () => {
  const f = freshEnv();
  try {
    const kept = join(f.base, "dotfiles");
    mkdirSync(kept);
    const files = [
      [join(f.agentDir, "settings.json"), join(kept, "pi.json")],
      [f.vs, join(kept, "code.json")],
    ];
    for (const [path, target] of files) {
      writeFileSync(target, readFileSync(path));
      chmodSync(target, 0o600);
      rmSync(path);
      symlinkSync(target, path);
    }
    const linked = (when) => {
      for (const [path, target] of files) {
        assert.ok(lstatSync(path).isSymbolicLink(), `${path} is still a link ${when}`);
        assert.equal(realpathSync(path), realpathSync(target), when);
        assert.equal(statSync(target).mode & 0o777, 0o600, `${target} keeps its mode ${when}`);
      }
    };
    const run = (...args) => {
      const r = f.run(args);
      assert.equal(r.status, 0, r.stdout + r.stderr);
    };
    const file = join(f.base, "answers.json");
    writeFileSync(file, JSON.stringify({ theme: "Zenith", vscode: { terminalColors: true, font: false } }));
    run("--answers", file);
    linked("after the install");
    assert.equal(JSON.parse(readFileSync(files[0][1], "utf8")).theme, "Zenith", "the linked file holds the change");
    assert.notEqual(readFileSync(files[1][1], "utf8"), vscodeBefore);
    run("--restore-vscode");
    linked("after --restore-vscode");
    assert.equal(readFileSync(files[1][1], "utf8"), vscodeBefore);
    run("--reconfigure", "--answers", file);
    run("--uninstall");
    linked("after the uninstall");
    assert.equal(readFileSync(files[1][1], "utf8"), vscodeBefore);
    assert.equal(f.theme(), "dark");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an install stopped right after changing Pi's theme or VS Code's settings is still undone", () => {
  for (const step of ["pi-theme", "vscode-write"]) {
    const f = freshEnv();
    try {
      const stopped = f.run(["--answers", answers], { PI_MIDNIGHT_TEST_STOP_AFTER: step });
      assert.equal(stopped.status, 137, `${step}: stopped as if killed`);
      assert.equal(f.theme(), "Midnight");
      if (step === "vscode-write") assert.match(readFileSync(f.vs, "utf8"), /"terminal\.background": "#000000"/);
      assert.ok(existsSync(f.record), `${step}: the undo record exists after the stop`);
      const undo = f.run(["--uninstall"]);
      assert.equal(undo.status, 0, undo.stdout + undo.stderr);
      assert.equal(f.theme(), "dark", `${step}: Pi's theme is back`);
      assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore, `${step}: VS Code is back`);
      assert.equal(existsSync(f.record), false);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }
});

test("a failed VS Code restore keeps the undo record and exits nonzero, and a retry finishes the job", () => {
  const f = freshEnv();
  try {
    assert.equal(f.run(["--answers", answers]).status, 0);
    const applied = readFileSync(f.vs, "utf8");
    writeFileSync(f.vs, "{ this is not json");
    const failed = f.run(["--uninstall"]);
    assert.equal(failed.status, 1, failed.stdout);
    assert.match(failed.stdout, /not done: VS Code settings were not put back/);
    assert.ok(existsSync(f.record), "the record survives a failed restore");
    assert.ok(
      JSON.parse(readFileSync(f.record, "utf8")).vscodeTargets?.[f.vs],
      "and still lists what VS Code needs back",
    );
    writeFileSync(f.vs, applied);
    const retry = f.run(["--uninstall"]);
    assert.equal(retry.status, 0, retry.stdout);
    assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore);
    assert.equal(existsSync(f.record), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a failed uninstall keeps the theme to put back, even when Pi's theme was not Midnight at the time", () => {
  const f = freshEnv();
  try {
    assert.equal(f.run(["--answers", answers]).status, 0);
    const applied = readFileSync(f.vs, "utf8");
    // The person switched to another theme, and a VS Code file setup cannot read makes the uninstall fail.
    const settings = JSON.parse(readFileSync(join(f.agentDir, "settings.json"), "utf8"));
    writeFileSync(join(f.agentDir, "settings.json"), JSON.stringify({ ...settings, theme: "light" }));
    writeFileSync(f.vs, "{ this is not json");
    assert.equal(f.run(["--uninstall"]).status, 1);
    // They switch back to Midnight, repair the file, and finish the uninstall: the theme from before setup returns.
    writeFileSync(join(f.agentDir, "settings.json"), JSON.stringify({ ...settings, theme: "Midnight" }));
    writeFileSync(f.vs, applied);
    const retry = f.run(["--uninstall"]);
    assert.equal(retry.status, 0, retry.stdout);
    assert.equal(f.theme(), "dark");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("--answers without a file name stops before changing anything", () => {
  const f = freshEnv();
  try {
    for (const args of [["--answers"], ["--answers", "--reconfigure"]]) {
      const r = f.run(args);
      assert.equal(r.status, 1);
      assert.match(r.stdout, /--answers needs a file name/);
    }
    assert.equal(f.theme(), "dark");
    assert.equal(existsSync(f.record), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("--check on a fresh copy without setup's dependency installs nothing and says what is missing", () => {
  const copy = tempDir("theme-cold-");
  try {
    const files = spawnSync("git", ["ls-files"], { cwd: repo, encoding: "utf8" }).stdout.trim().split("\n");
    for (const file of files) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      writeFileSync(join(copy, file), readFileSync(join(repo, file)), { mode: 0o755 });
    }
    const r = spawnSync(join(copy, "script/setup"), ["--check"], { env, encoding: "utf8", input: "" });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /jsonc-parser is not installed/);
    assert.equal(existsSync(join(copy, "node_modules")), false, "nothing was installed");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});

test("--check reports a missing dependency with custom colors and a themes filter", async (t) => {
  const copy = tempDir("theme-cold-filter-");
  const f = freshEnv();
  try {
    const { stdout } = await promisify(execFile)("git", ["ls-files"], { cwd: repo, signal: t.signal });
    const files = stdout.trim().split("\n");
    for (const file of files) {
      mkdirSync(dirname(join(copy, file)), { recursive: true });
      writeFileSync(join(copy, file), readFileSync(join(repo, file)), { mode: 0o755 });
    }
    const settingsPath = join(f.agentDir, "settings.json");
    const colorsPath = join(f.agentDir, "pi-midnight.json");
    const settings = JSON.stringify({
      theme: "Midnight",
      packages: [{ source: realpathSync(copy), themes: ["themes/Midnight.json"] }],
    });
    const colors = JSON.stringify({ label: { color: "#FF0033" } });
    writeFileSync(settingsPath, settings);
    writeFileSync(colorsPath, colors);
    /** @type {Promise<{status: number | null, stdout: string, stderr: string}>} */
    const completion = new Promise((resolve, reject) => {
      const child = spawn(join(copy, "script/setup"), ["--check"], {
        env: {
          ...env,
          HOME: f.base,
          XDG_CONFIG_HOME: join(f.base, "config"),
          XDG_STATE_HOME: join(f.base, "state"),
          XDG_DATA_HOME: join(f.base, "data"),
          XDG_CACHE_HOME: join(f.base, "cache"),
          PI_CODING_AGENT_DIR: f.agentDir,
          PI_MIDNIGHT_VSCODE_SETTINGS: f.vs,
        },
        signal: t.signal,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (data) => {
        stdout += data;
      });
      child.stderr.on("data", (data) => {
        stderr += data;
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    const result = await completion;
    assert.match(result.stdout, /jsonc-parser is not installed/, result.stderr);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
    assert.equal(readFileSync(settingsPath, "utf8"), settings);
    assert.equal(readFileSync(colorsPath, "utf8"), colors);
    assert.deepEqual(readdirSync(f.agentDir).sort(), ["pi-midnight.json", "settings.json"]);
    assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore);
    assert.equal(existsSync(join(copy, "node_modules")), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
    rmSync(copy, { recursive: true, force: true });
  }
});

test("a Pi settings file with a byte-order mark keeps its other settings, and an unreadable one stops setup unchanged", () => {
  const f = freshEnv();
  try {
    const settingsPath = join(f.agentDir, "settings.json");
    writeFileSync(settingsPath, `\uFEFF${JSON.stringify({ theme: "dark", defaultModel: "keep-me", packages: [] })}`);
    assert.equal(f.run(["--answers", answers]).status, 0);
    const after = JSON.parse(readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, ""));
    assert.equal(after.defaultModel, "keep-me", "unrelated settings survive");
    assert.equal(after.theme, "Midnight");
    assert.equal(JSON.parse(readFileSync(f.record, "utf8")).previousTheme, "dark");
    assert.equal(f.run(["--uninstall"]).status, 0);
    const broken = "{ not json";
    writeFileSync(settingsPath, broken);
    const label = JSON.stringify({ label: { text: "MINE", color: "#123456" } });
    writeFileSync(join(f.agentDir, "pi-midnight.json"), label);
    const vscodeNow = readFileSync(f.vs, "utf8");
    const r = f.run(["--answers", answers]);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /is not valid JSON/);
    assert.equal(readFileSync(settingsPath, "utf8"), broken, "an unreadable settings file is never replaced");
    assert.equal(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"), label, "the label settings are untouched");
    assert.equal(readFileSync(f.vs, "utf8"), vscodeNow, "VS Code's settings are untouched");
    assert.equal(existsSync(f.record), false, "no install record is written");
    // The install record is the only list of what to undo, so setup asks for a repair, never a move.
    writeFileSync(f.record, "{ broken");
    const undo = f.run(["--uninstall"]);
    assert.equal(undo.status, 1);
    assert.match(undo.stdout, /Repair the JSON in the file/);
    assert.doesNotMatch(undo.stdout, /move the file/);
    assert.equal(readFileSync(f.record, "utf8"), "{ broken");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
  // An unreadable VS Code settings file stops setup before any write, but only when an answer asks to change
  // VS Code. Otherwise setup goes on and notes the file.
  const g = freshEnv();
  try {
    writeFileSync(g.vs, "{ not json");
    const stopped = g.run(["--answers", answers]);
    assert.equal(stopped.status, 1, stopped.stdout);
    assert.match(stopped.stdout, /cannot be read/);
    assert.match(stopped.stdout, /setup changed nothing/);
    assert.equal(g.theme(), "dark", "Pi's theme is untouched");
    assert.equal(existsSync(join(g.agentDir, "pi-midnight.json")), false, "no settings are saved");
    assert.equal(existsSync(g.record), false, "no install record is written");
    assert.equal(readFileSync(g.vs, "utf8"), "{ not json");
    const declined = join(g.base, "no-vscode.json");
    writeFileSync(
      declined,
      JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: false, font: false } }),
    );
    const r = g.run(["--answers", declined]);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /note: VS Code's settings file is not valid JSON/);
    assert.equal(g.theme(), "Midnight");
    assert.equal(readFileSync(g.vs, "utf8"), "{ not json");
  } finally {
    rmSync(g.base, { recursive: true, force: true });
  }
});

test("undo values stay with the VS Code settings file they came from", () => {
  const f = freshEnv();
  try {
    const second = join(f.base, "second-settings.json");
    const secondBefore = `{ "workbench.colorCustomizations": { "terminal.background": "#123456" } }\n`;
    writeFileSync(second, secondBefore);
    // A third file without a color block. Afterward the person empties the block setup added and changes the
    // contrast setting, so no setting is put back, but the empty block setup added still goes.
    const third = join(f.base, "third-settings.json");
    writeFileSync(third, "{}\n");
    assert.equal(f.run(["--answers", answers]).status, 0);
    assert.equal(f.run(["--answers", answers], { PI_MIDNIGHT_VSCODE_SETTINGS: second }).status, 0);
    assert.equal(f.run(["--answers", answers], { PI_MIDNIGHT_VSCODE_SETTINGS: third }).status, 0);
    writeFileSync(third, `{ "workbench.colorCustomizations": {}, "terminal.integrated.minimumContrastRatio": 4.5 }\n`);
    assert.match(readFileSync(second, "utf8"), /"terminal\.background": "#000000"/);
    const undo = f.run(["--uninstall"]);
    assert.equal(undo.status, 0, undo.stdout);
    assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore, "the first file gets its own values back");
    assert.equal(readFileSync(second, "utf8"), secondBefore, "the second file gets its own values back");
    assert.deepEqual(JSON.parse(readFileSync(third, "utf8")), { "terminal.integrated.minimumContrastRatio": 4.5 });
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an unreadable pi-midnight.json is kept beside the new one when answers replace it", () => {
  const f = freshEnv();
  try {
    writeFileSync(join(f.agentDir, "pi-midnight.json"), "{ my unfinished edit");
    const r = f.run(["--answers", answers]);
    assert.equal(r.status, 0, r.stdout);
    const kept = readdirSync(f.agentDir).filter((name) => name.startsWith("pi-midnight.json.unreadable-"));
    assert.equal(kept.length, 1, "the old bytes are kept");
    assert.equal(readFileSync(join(f.agentDir, kept[0]), "utf8"), "{ my unfinished edit");
    assert.equal(JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8")).label.text, "WORK");
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an empty folder named after the font does not count as the font being installed", async () => {
  const { fontInstalled } = await import("../../lib/vscode.mjs");
  const dir = tempDir("theme-fonts-");
  try {
    mkdirSync(join(dir, "JetBrainsMono"));
    assert.equal(fontInstalled({ PI_MIDNIGHT_FONT_DIRS: dir }, "linux"), false);
    writeFileSync(join(dir, "JetBrainsMono", "JetBrainsMono-Bold.ttf"), "");
    assert.equal(fontInstalled({ PI_MIDNIGHT_FONT_DIRS: dir }, "linux"), true, "a font file inside a folder counts");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function pathWithoutCodex(base) {
  const dirs = (process.env.PATH ?? "").split(delimiter);
  return dirs
    .map((dir, index) => {
      if (!dir || !existsSync(join(dir, "codex"))) return dir;
      const clean = join(base, `path-no-codex-${index}`);
      mkdirSync(clean, { recursive: true });
      for (const entry of readdirSync(dir)) {
        if (entry === "codex") continue;
        const target = join(clean, entry);
        if (!existsSync(target)) symlinkSync(join(dir, entry), target);
      }
      return clean;
    })
    .join(delimiter);
}

// Runs setup in a pseudo-terminal. It presses Enter for each label question (unless promptReplies gives an answer
// for that prompt) and declines VS Code changes. That restores any groups previously accepted.
// Check the exact settings file and that the stand-in Homebrew installed nothing.
function atTerminal(
  f,
  args = [],
  { env: envExtra = {}, promptReplies = {}, withCodex = true, expectedVS = undefined } = {},
) {
  const expected = expectedVS ?? readFileSync(f.vs, "utf8");
  const bin = join(f.base, "bin");
  const brewLog = join(f.base, "brew.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "brew"), `#!/bin/sh\necho "$*" >> "${brewLog}"\nexit 1\n`, { mode: 0o755 });
  // A stand-in Codex program, so setup offers the scheduled refresh on every computer. The driver answers no.
  if (withCodex) writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  else rmSync(join(bin, "codex"), { force: true });
  const basePath = withCodex ? process.env.PATH : pathWithoutCodex(f.base);
  const driver = `
import json, os, pty, re, select, sys, time
replies = json.loads(os.environ.get("PI_MIDNIGHT_TEST_REPLIES", "{}"))
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], *sys.argv[2:]])
out = b""
end = time.time() + 60
while time.time() < end:
    ready, _, _ = select.select([fd], [], [], 0.2)
    if not ready:
        lines = re.sub(rb"\\x1b\\[[0-9;?]*[A-Za-z]", b"", out[-400:]).splitlines()
        last = lines[-1].rstrip() if lines else b""
        if last.endswith(b":"):
            reply = next((v for k, v in replies.items() if k.encode() in last), "n" if b"(Y/n" in last else "")
            os.write(fd, (reply + "\\r").encode())
            out += b"\\n"
        continue
    try:
        data = os.read(fd, 65536)
    except OSError:
        break
    if not data:
        break
    out += data
_, status = os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf-8", "replace"))
sys.exit(os.waitstatus_to_exitcode(status))
`;
  const result = spawnSync("python3", ["-c", driver, join(repo, "script/setup"), ...args], {
    env: {
      ...env,
      PATH: `${bin}:${basePath}`,
      PI_CODING_AGENT_DIR: f.agentDir,
      PI_MIDNIGHT_VSCODE_SETTINGS: f.vs,
      PI_MIDNIGHT_FONT_DIRS: f.base,
      PI_MIDNIGHT_TEST_REPLIES: JSON.stringify(promptReplies),
      ...coreTextEnv(),
      ...envExtra,
    },
    encoding: "utf8",
    timeout: 90000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(readFileSync(f.vs, "utf8"), expected, "declined groups leave the original VS Code settings intact");
  const brew = existsSync(brewLog) ? readFileSync(brewLog, "utf8") : "";
  assert.doesNotMatch(brew, /install/, "Homebrew installs nothing");
  return result.stdout.replace(/\r/g, "");
}

// The questions setup asked, counted from the prompts in what it printed. Readline moves the cursor before each
// prompt, so the escapes go first.
const labelPrompts = (out) =>
  (
    stripVTControlCharacters(out).match(
      /^(Type 1, 2, or a theme name:|Label \(|Type a number|Add a label for a folder\?|Add-ons that keep)/gm,
    ) ?? []
  ).length;
const refreshPrompts = (out) =>
  (stripVTControlCharacters(out).match(/^Add the scheduled refresh\? \(Y\/n, Enter for yes\):/gm) ?? []).length;
const yesNoPrompts = (out) =>
  (
    stripVTControlCharacters(out).match(
      /^Change your VS Code settings .*\((Y\/n, Enter for yes|y\/N, Enter for no)\)/gm,
    ) ?? []
  ).length;

part(3);

test("a reconfigure at a terminal asks for the theme and label alone and keeps the folder labels and status colors", () => {
  const f = freshEnv();
  try {
    const first = atTerminal(f);
    const saved = join(f.agentDir, "pi-midnight.json");
    const folders = [{ path: "~/projects/client-a", text: "A", color: "#3B68B8" }];
    writeFileSync(
      saved,
      JSON.stringify({ label: { text: "WORK", color: "#FF0033" }, folders, keepStatusColors: ["build-status"] }),
    );
    const out = atTerminal(f, ["--reconfigure"]);
    for (const screen of [first, out])
      assert.match(
        stripVTControlCharacters(screen),
        /Other extensions' status text appears in gray\. Context meters keep their own colors\./,
      );
    assert.equal(labelPrompts(out), 3, out);
    const after = JSON.parse(readFileSync(saved, "utf8"));
    assert.deepEqual(after.label, { text: "WORK", color: "#FF0033" }, "Enter keeps saved label on reconfigure");
    assert.deepEqual(after.folders, folders);
    assert.deepEqual(after.keepStatusColors, ["build-status"]);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("reconfiguration offers to keep matching colors or restore the original VS Code settings", () => {
  const f = freshEnv();
  try {
    const answers = join(f.base, "answers.json");
    writeFileSync(
      answers,
      JSON.stringify({ vscode: { terminalColors: true, window: true, font: false, tabTitle: false } }),
    );
    const installed = f.run(["--answers", answers]);
    assert.equal(installed.status, 0, installed.stdout);
    assert.notEqual(readFileSync(f.vs, "utf8"), vscodeBefore);
    const out = stripVTControlCharacters(atTerminal(f, ["--reconfigure"], { expectedVS: vscodeBefore }));
    assert.doesNotMatch(out, /change(?:s)? 0 VS Code settings/);
    assert.match(out, /terminal colors already match/);
    assert.match(out, /window colors already match/);
    assert.match(out, /Answer no to put back/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("setup accepts theme Zenith via answers, checks cleanly, and restores on uninstall", () => {
  const f = freshEnv();
  try {
    const zenithAnswers = join(f.base, "zenith-answers.json");
    writeFileSync(zenithAnswers, JSON.stringify({ theme: "Zenith", label: { text: "DAY", color: "#FF0033" } }));
    const install = f.run(["--answers", zenithAnswers]);
    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.equal(JSON.parse(readFileSync(join(f.agentDir, "settings.json"), "utf8")).theme, "Zenith");
    assert.equal(existsSync(join(f.agentDir, "themes", "Zenith.json")), true, "Zenith user theme copy written");
    assert.equal(existsSync(join(f.agentDir, "themes", "Midnight.json")), true, "Midnight user theme copy written");
    const check = f.run(["--check"]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /color theme Zenith/);
    const uninstall = f.run(["--uninstall"]);
    assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
    assert.equal(existsSync(join(f.agentDir, "themes", "Zenith.json")), false, "Zenith copy removed on uninstall");
    assert.equal(existsSync(join(f.agentDir, "themes", "Midnight.json")), false, "Midnight copy removed on uninstall");
    assert.equal(
      JSON.parse(readFileSync(join(f.agentDir, "settings.json"), "utf8")).theme,
      "dark",
      "Pi theme restored",
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("switching to an already synced terminal at a prompt keeps the user's palette on uninstall", async () => {
  const f = freshEnv();
  try {
    const { TERMINAL_COLORS, TERMINAL_SETTINGS } = await import("../../lib/vscode.mjs");
    const file = join(f.base, "switch.json");
    writeFileSync(file, JSON.stringify({ theme: "Zenith", vscode: { terminalColors: true } }));
    assert.equal(f.run(["--answers", file]).status, 0);
    const synced = JSON.stringify({ "workbench.colorCustomizations": TERMINAL_COLORS, ...TERMINAL_SETTINGS });
    writeFileSync(f.vs, synced);
    writeFileSync(file, JSON.stringify({ theme: "Midnight", vscode: { window: false, font: false, tabTitle: false } }));
    atTerminal(f, ["--answers", file]);
    const r = f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(JSON.parse(readFileSync(f.vs, "utf8"))["workbench.colorCustomizations"], TERMINAL_COLORS);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an interrupted palette switch recovers on either side of the settings rename", () => {
  for (const renamed of [false, true]) {
    const f = freshEnv();
    try {
      const file = join(f.base, "switch.json");
      const choose = (theme) =>
        writeFileSync(file, JSON.stringify({ theme, vscode: { window: true, terminalColors: true } }));
      choose("Midnight");
      assert.equal(f.run(["--answers", file]).status, 0);
      const dark = readFileSync(f.vs, "utf8");
      choose("Zenith");
      const stopped = f.run(["--answers", file], { PI_MIDNIGHT_TEST_STOP_AFTER: "vscode-record" });
      assert.equal(stopped.status, 137);
      assert.equal(readFileSync(f.vs, "utf8"), dark);
      if (renamed) {
        // Replay the exact bytes from a completed switch but retain the pre-rename journal.
        const journal = readFileSync(f.record);
        assert.equal(f.run(["--answers", file]).status, 0);
        assert.match(readFileSync(f.vs, "utf8"), /Light Modern/);
        writeFileSync(f.record, journal);
      }
      const restored = f.run(["--restore-vscode"]);
      assert.equal(restored.status, 0, restored.stdout + restored.stderr);
      assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }
});

test("Zenith without a color answer restores applied Midnight colors without opting in to white", () => {
  const f = freshEnv();
  try {
    // First install Midnight with black VS Code terminal colors, then switch to Zenith: black colors must be put back.
    const midnightAnswers = join(f.base, "midnight-vscode.json");
    writeFileSync(
      midnightAnswers,
      JSON.stringify({ theme: "Midnight", label: { text: "NIGHT" }, vscode: { terminalColors: true, font: false } }),
    );
    const midInstall = f.run(["--answers", midnightAnswers]);
    assert.equal(midInstall.status, 0, midInstall.stdout + midInstall.stderr);
    assert.match(readFileSync(f.vs, "utf8"), /#000000/, "Midnight applied black VS Code terminal colors");

    const goodAnswers = join(f.base, "zenith-good-vscode.json");
    writeFileSync(goodAnswers, JSON.stringify({ theme: "Zenith", label: { text: "DAY" }, vscode: { font: false } }));
    const good = f.run(["--answers", goodAnswers]);
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.equal(readFileSync(f.vs, "utf8"), vscodeBefore, "Switching to Zenith restores VS Code settings");
    assert.match(good.stdout, /Put back .* for the terminal colors/, "Reports restoring Midnight terminal colors");
    assert.doesNotMatch(good.stdout, /Changed .* for the (window|terminal) colors/, "no new colors without a yes");
    const check = f.run(["--check"]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /for the terminal colors differ/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("setup's first line gives the true number of questions it is about to ask", () => {
  const f = freshEnv();
  try {
    const first = atTerminal(f);
    assert.match(
      first,
      /three questions about Pi's theme and status line, then four questions about VS Code, then one question about the ChatGPT usage file\./,
    );
    assert.doesNotMatch(first, /Setup has four questions about VS Code/, "an exact count is shown only once");
    assert.equal(labelPrompts(first), 3, first);
    assert.equal(yesNoPrompts(first), 4, first);
    assert.equal(refreshPrompts(first), 1, first);
    const savedDefaults = JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"));
    assert.equal(savedDefaults.theme, "Midnight");
    assert.deepEqual(
      savedDefaults.label,
      { text: loginName(), color: DEFAULT_LABEL_COLOR },
      "Enter on fresh install saves the suggested login name and amber defaults",
    );
    assert.equal(JSON.parse(readFileSync(f.record, "utf8")).usageRefreshDeclined, true, "the no is remembered");
    assert.doesNotMatch(first, /refreshes every/, "a no installs no job");
    assert.equal("usageRefreshJob" in JSON.parse(readFileSync(f.record, "utf8")), false);
    // Each VS Code question says that it edits VS Code's settings, and which file.
    const plain = stripVTControlCharacters(first);
    for (const question of [
      "Change your VS Code settings so the terminal colors match? This edits PATH. (Y/n, Enter for yes):",
      "Change your VS Code settings so the terminal uses JetBrains Mono? This edits PATH. (Y/n, Enter for yes):",
      "Change your VS Code settings so the window matches Midnight? This edits PATH. (y/N, Enter for no):",
      "Change your VS Code settings so terminal tabs show the session name? This edits PATH. (y/N, Enter for no):",
    ])
      assert.ok(plain.includes(question.replace("PATH", f.vs)), `${question}\n---\n${plain}`);
    assert.ok(
      plain.includes("Setup can change 21 VS Code settings to match: the terminal's background, text, cursor and"),
    );
    assert.ok(plain.includes("Setup can change one VS Code setting, terminal.integrated.fontFamily."));
    assert.ok(plain.includes("This changes 39 VS Code settings. Run script/setup --check"));
    assert.ok(plain.includes(`Current value in ${f.vs}: not set (VS Code's default).`));
    assert.equal(
      (
        plain.match(
          /^To undo it later, run script\/setup --restore-vscode\. It puts back the values you had before\.$/gm,
        ) ?? []
      ).length,
      4,
    );
    // The label settings now exist, and every VS Code answer was no, so a later run asks nothing.
    const again = atTerminal(f);
    assert.doesNotMatch(again, /questions? about (VS Code|the ChatGPT usage file)/);
    assert.equal(labelPrompts(again) + yesNoPrompts(again) + refreshPrompts(again), 0, again);
    // With the label settings in place, setup announces only the VS Code questions that remain.
    rmSync(join(f.agentDir, "pi-midnight.json"), { force: true });
    writeFileSync(join(f.agentDir, "pi-midnight.json"), JSON.stringify({ label: { text: "WORK", color: "#FF0033" } }));
    const recorded = JSON.parse(readFileSync(f.record, "utf8"));
    for (const target of Object.values(recorded.vscodeTargets)) target.declined = ["font"];
    writeFileSync(f.record, JSON.stringify(recorded));
    const colorsOnly = atTerminal(f);
    assert.match(
      colorsOnly,
      /Setup has three questions about VS Code\./,
      "only the font was declined, so three remain",
    );
    assert.equal(yesNoPrompts(colorsOnly), 3, colorsOnly);
    assert.match(colorsOnly, /so the terminal colors match\?/);
    assert.doesNotMatch(colorsOnly, /so the terminal uses JetBrains Mono\?/, "no font question");
    // Read the record again: the run above added to it, such as the theme copy written for the red label.
    const rerecorded = JSON.parse(readFileSync(f.record, "utf8"));
    rerecorded.vscodeTargets = {};
    writeFileSync(f.record, JSON.stringify(rerecorded));
    const vscodeOnly = atTerminal(f);
    assert.match(vscodeOnly, /Setup has four questions about VS Code\./);
    assert.equal(yesNoPrompts(vscodeOnly), 4, vscodeOnly);
    assert.doesNotMatch(vscodeOnly, /status line, then/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("Zenith first setup at a terminal selects Zenith, asks for label and color, and offers white VS Code colors", () => {
  const f = freshEnv();
  try {
    const out = atTerminal(f, [], { promptReplies: { "Type 1, 2, or a theme name:": "2" } });
    const plain = stripVTControlCharacters(out);
    assert.equal(labelPrompts(out), 3, out);
    assert.equal(yesNoPrompts(out), 4, "Zenith offers all four independent choices");
    assert.equal(refreshPrompts(out), 1, out);
    assert.match(plain, /three questions about Pi's theme and status line, then four questions about VS Code/);
    assert.match(plain, /white terminal/);
    assert.match(plain, /Light Modern/);
    assert.match(plain, /so the terminal colors match\?/);
    assert.match(plain, /so the window matches Zenith\?/);
    assert.match(plain, /white editor, light gray side bar and tabs/);
    assert.doesNotMatch(plain.slice(plain.indexOf("Type 1, 2, or a theme name:")), /pure black|black frame/);
    assert.match(plain, /so the terminal uses JetBrains Mono\?/);
    assert.match(plain, /so terminal tabs show the session name\?/);
    assert.equal(f.theme(), "Zenith");
    const saved = JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"));
    assert.equal(saved.theme, "Zenith");
    assert.deepEqual(
      saved.label,
      { text: loginName(), color: DEFAULT_LABEL_COLOR },
      "Zenith first setup saves the suggested login name and amber on Enter",
    );
    const check = f.run(["--check"]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /color theme Zenith/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("fresh setup at a terminal with no VS Code or Codex asks for theme, label, and color and saves custom answers", () => {
  const f = freshEnv();
  try {
    const out = atTerminal(f, [], {
      env: { TERM_PROGRAM: "other", PI_MIDNIGHT_VSCODE_SETTINGS: join(f.base, "no-vscode", "settings.json") },
      promptReplies: {
        "Label (press Enter": "TEAM",
        "Type a number, or a color code": "#3B82F6",
      },
      withCodex: false,
    });
    const plain = stripVTControlCharacters(out);
    assert.match(plain, /Setting up the theme for Pi: three questions about Pi's theme and status line\./);
    assert.equal(labelPrompts(out), 3, out);
    assert.equal(yesNoPrompts(out), 0, out);
    assert.equal(refreshPrompts(out), 0, out);
    assert.match(plain, /Which color theme should Pi use\?/);
    assert.match(plain, /Label \(press Enter/);
    assert.match(plain, /Which color should the label be\?/);
    assert.equal(f.theme(), "Midnight");
    const saved = JSON.parse(readFileSync(join(f.agentDir, "pi-midnight.json"), "utf8"));
    assert.equal(saved.theme, "Midnight");
    assert.deepEqual(saved.label, { text: "TEAM", color: "#3B82F6" });
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

part(4);

test("tabTitle prompt shows the current value and defaults to no on Enter", () => {
  const f = freshEnv();
  try {
    const withTab = vscodeBefore.replace(
      '"editor.fontSize": 13,',
      `"editor.fontSize": 13,\n  "terminal.integrated.tabs.title": "\${process}",`,
    );
    writeFileSync(f.vs, withTab);
    // Seed label settings and mark other VS Code groups declined so only tabTitle is asked.
    writeFileSync(join(f.agentDir, "pi-midnight.json"), JSON.stringify({ label: { text: "WORK" } }));
    writeFileSync(
      f.record,
      JSON.stringify({
        usageRefreshDeclined: true,
        vscodeTargets: { [f.vs]: { previous: {}, declined: ["colors", "font", "window"] } },
      }),
    );
    const out = atTerminal(f);
    const plain = stripVTControlCharacters(out);
    assert.ok(plain.includes(`Current value in ${f.vs}: "\${process}".`), plain);
    assert.ok(
      plain.includes(
        `Change your VS Code settings so terminal tabs show the session name? This edits ${f.vs}. (y/N, Enter for no):`,
      ),
      plain,
    );
    assert.equal(readFileSync(f.vs, "utf8"), withTab, "pressing Enter declines and leaves the file unchanged");
    assert.ok(JSON.parse(readFileSync(f.record, "utf8")).vscodeTargets[f.vs].declined.includes("tabTitle"));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("glyphs prompt shows disabled gpuAcceleration, applies on Enter, and a no on --reconfigure puts it back", () => {
  const f = freshEnv();
  try {
    const gpuOff = vscodeBefore.replace(
      '"editor.fontSize": 13,',
      '"editor.fontSize": 13,\n  "terminal.integrated.gpuAcceleration": "off",',
    );
    writeFileSync(f.vs, gpuOff);
    writeFileSync(join(f.agentDir, "pi-midnight.json"), JSON.stringify({ label: { text: "WORK" } }));
    writeFileSync(
      f.record,
      JSON.stringify({
        usageRefreshDeclined: true,
        vscodeTargets: { [f.vs]: { previous: {}, declined: ["colors", "font", "window", "tabTitle"] } },
      }),
    );
    const gpuOn = gpuOff.replace('"off"', '"auto"');
    const enterOut = stripVTControlCharacters(
      atTerminal(f, [], { promptReplies: { "seamless brackets and box lines": "" }, expectedVS: gpuOn }),
    );
    assert.ok(
      enterOut.includes(`Current disabled settings in ${f.vs}: terminal.integrated.gpuAcceleration: "off".`),
      enterOut,
    );
    assert.ok(
      enterOut.includes(
        `Change your VS Code settings so the terminal draws seamless brackets and box lines? This edits ${f.vs}. (Y/n, Enter for yes):`,
      ),
      enterOut,
    );
    assert.match(enterOut, /Changed 1 VS Code setting for the terminal box drawing/, enterOut);
    assert.equal(readFileSync(f.vs, "utf8"), gpuOn);

    // A no on --reconfigure, where setup asks whether to keep the change, puts the earlier value back and is remembered.
    atTerminal(f, ["--reconfigure"], { expectedVS: gpuOff });
    assert.equal(readFileSync(f.vs, "utf8"), gpuOff);
    assert.ok(JSON.parse(readFileSync(f.record, "utf8")).vscodeTargets[f.vs].declined.includes("glyphs"));
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a note about one VS Code setting or one group reads in the singular", () => {
  const f = freshEnv();
  try {
    const colorsOnly = join(f.base, "answers.json");
    writeFileSync(colorsOnly, JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: true } }));
    const install = f.run(["--answers", colorsOnly]);
    assert.equal(install.status, 0, install.stdout + install.stderr);
    assert.match(install.stdout, /VS Code's terminal font differs from the recommended one\./);
    const check = f.run(["--check"]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /note: 1 VS Code setting for the terminal font differs from the recommended one in /);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

// Pi's settings file is written by hand as often as by Pi. Setup changes only the value of its "theme" key (or adds
// the key), and --restore-pi-theme and uninstall put that key back. Setup's own edits never reformat the rest.
// Pi's own `pi install` and `pi remove` rewrite the file in Pi's format, which these tests do not hold setup to.
const OWN_STYLE = (theme, packages) =>
  `{\n    "defaultProvider":"openai",${theme === undefined ? "" : `   "theme": "${theme}",`}\n\t"note": "caf\\u00e9 \\"quoted\\"",\n    "packages": ${packages}\n}`;
const packagesOf = (file) => JSON.stringify(JSON.parse(readFileSync(file, "utf8")).packages);
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("setting the theme changes only the theme key's value and leaves every other byte of Pi's settings", () => {
  const f = freshEnv();
  const file = join(f.agentDir, "settings.json");
  try {
    const first = f.run(["--answers", answers]);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    // The person writes the file their own way and picks another theme; setup runs again.
    const before = OWN_STYLE("dark", packagesOf(file));
    writeFileSync(file, before);
    const again = f.run(["--answers", answers]);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(readFileSync(file, "utf8"), before.replace('"dark"', '"Midnight"'), "only the theme's value changed");
    assert.match(again.stdout, new RegExp(`Set "theme" to "Midnight" in ${escaped(file)} \\(it was "dark"\\)`));
    assert.match(again.stdout, /script\/setup --restore-pi-theme/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("--restore-pi-theme puts back only the theme key, as it was or absent, and keeps the rest", async () => {
  const f = freshEnv();
  const file = join(f.agentDir, "settings.json");
  try {
    assert.equal(f.run(["--answers", answers]).status, 0);
    const before = OWN_STYLE("dark", packagesOf(file));
    writeFileSync(file, before);
    assert.equal(f.run(["--answers", answers]).status, 0);
    // The person changes another setting after setup; that change stays.
    writeFileSync(file, readFileSync(file, "utf8").replace('"openai"', '"anthropic"'));
    const restored = f.run(["--restore-pi-theme"]);
    assert.equal(restored.status, 0, restored.stdout + restored.stderr);
    assert.equal(readFileSync(file, "utf8"), before.replace('"openai"', '"anthropic"'));
    assert.match(restored.stdout, /Put "theme" back to "dark"/);
    assert.doesNotMatch(restored.stdout, /changed since/);
    // Pi stores the package's path relative to its agent folder, so the entry is resolved there, as setup does.
    const { packageEntryIndex } = await import("../../lib/user-theme.mjs");
    const installed = packageEntryIndex(JSON.parse(readFileSync(file, "utf8")).packages, repo, {
      PI_CODING_AGENT_DIR: f.agentDir,
    });
    assert.ok(installed >= 0, "the package stays installed");
    // A file with no theme: setup adds the key, and the restore takes exactly that key out again.
    const noTheme = OWN_STYLE(undefined, packagesOf(file));
    writeFileSync(file, noTheme);
    const record = JSON.parse(readFileSync(f.record, "utf8"));
    writeFileSync(f.record, JSON.stringify({ ...record, previousTheme: undefined }));
    assert.equal(f.run(["--answers", answers]).status, 0);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).theme, "Midnight");
    const again = f.run(["--restore-pi-theme"]);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(readFileSync(file, "utf8"), noTheme);
    assert.match(again.stdout, /Put "theme" back to not set/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("uninstall puts the theme key back and leaves the person's other changes", () => {
  const f = freshEnv();
  const file = join(f.agentDir, "settings.json");
  try {
    writeFileSync(file, OWN_STYLE("dark", "[]"));
    assert.equal(f.run(["--answers", answers]).status, 0);
    writeFileSync(file, readFileSync(file, "utf8").replace('"openai"', '"anthropic"'));
    const r = f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const settings = JSON.parse(readFileSync(file, "utf8"));
    assert.equal(settings.theme, "dark");
    assert.equal(settings.defaultProvider, "anthropic", "the other change stays");
    assert.deepEqual(settings.packages ?? [], []);
    assert.doesNotMatch(r.stdout, /changed since|exactly as it was/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("a Pi settings file that setup created goes again on uninstall, and the restore never reports outside changes", () => {
  const f = freshEnv();
  const file = join(f.agentDir, "settings.json");
  try {
    rmSync(file);
    assert.equal(f.run(["--answers", answers]).status, 0);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).theme, "Midnight");
    const restored = f.run(["--restore-pi-theme"]);
    assert.equal(restored.status, 0, restored.stdout + restored.stderr);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).theme, undefined, "the key it added is gone");
    assert.doesNotMatch(restored.stdout, /changed since/);
    assert.equal(f.run(["--answers", answers]).status, 0);
    const r = f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(existsSync(file), false, "only an empty package list was left, so the file setup created went");
    assert.doesNotMatch(r.stdout, /changed since/);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("an unreadable Pi settings file after pi remove is left alone, uninstall exits nonzero, and a retry finishes", () => {
  const f = freshEnv();
  const file = join(f.agentDir, "settings.json");
  const bin = join(f.base, "bin");
  mkdirSync(bin);
  // A pi that does the real work, then breaks the settings file after a removal, as a crash or an editor might.
  const real = spawnSync("sh", ["-c", "command -v pi"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(
    join(bin, "pi"),
    `#!/bin/sh\n"${real}" "$@"; s=$?\n[ "$1" = remove ] && [ $s = 0 ] && printf '{"theme": "Midnight",' > "${file}"\nexit $s\n`,
    { mode: 0o755 },
  );
  try {
    assert.equal(f.run(["--answers", answers]).status, 0);
    const broken = f.run(["--uninstall"], { PATH: `${bin}:${process.env.PATH}` });
    assert.equal(broken.status, 1, broken.stdout + broken.stderr);
    assert.match(broken.stdout, new RegExp(`${escaped(file)} exists but is not valid JSON`));
    assert.equal(readFileSync(file, "utf8"), '{"theme": "Midnight",', "the unreadable file is left as it was");
    assert.equal(JSON.parse(readFileSync(f.record, "utf8")).previousTheme, "dark", "the record keeps what to undo");
    // The person repairs the file; the retry puts the theme back.
    writeFileSync(file, '{"theme": "Midnight"}\n');
    const retry = f.run(["--uninstall"]);
    assert.equal(retry.status, 0, retry.stdout + retry.stderr);
    assert.equal(readFileSync(file, "utf8"), '{"theme": "dark"}\n');
    assert.equal(existsSync(f.record), false);
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

// Setup removes on uninstall only a Homebrew cask it added: absent before its install, present after. A stand-in
// brew keeps the cask's state in a file and logs every call, so no real Homebrew is touched.
// The stand-in answers `brew list --cask` as Homebrew 7 does: exit 0 when the cask is installed, and exit 1 with
// "Error: Cask 'font-jetbrains-mono' is not installed." on stderr when it is not. `listFails` makes a list call fail
// with another error instead: "always", or "second" for the second call only. `installKill` kills setup while
// Homebrew installs, after the cask arrived (`installAdds`) or not. Each install call saves a copy of setup's record.
function fontFixture({
  caskBefore = false,
  fontBefore = false,
  installExit = 0,
  installAdds = true,
  listFails = "never",
  installKill = false,
  absentForm = "plain",
  setupEnv = {},
} = {}) {
  const base = tempDir("theme-cask-");
  const bin = join(base, "bin");
  const home = join(base, "home");
  const fonts = join(home, "Library", "Fonts");
  mkdirSync(bin);
  mkdirSync(fonts, { recursive: true });
  const log = join(base, "brew.log");
  const cask = join(base, "cask-installed");
  const font = join(fonts, "JetBrainsMono-Regular.ttf");
  const lists = join(base, "list-count");
  const seen = join(base, "record-during-install.json");
  const envs = join(base, "brew-env.txt");
  if (caskBefore) writeFileSync(cask, "");
  if (fontBefore) writeFileSync(font, "");
  const f = freshEnv({
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    PI_MIDNIGHT_FONT_DIRS: fonts,
    ...coreTextEnv(),
    ...setupEnv,
  });
  // How Homebrew may say the cask is not installed: plainly, with a colored label, as a GitHub Actions annotation,
  // or (not this cask) about another cask, or with nothing on stderr.
  const absentLine = {
    plain: "Error: Cask 'font-jetbrains-mono' is not installed.",
    colored: "\u001b[31mError:\u001b[0m Cask 'font-jetbrains-mono' is not installed.",
    annotation: "::error::Cask 'font-jetbrains-mono' is not installed.",
    otherCask: "Error: Cask 'font-fira-code' is not installed.",
    empty: "",
  }[absentForm];
  const absentFile = join(base, "absent-stderr.txt");
  writeFileSync(absentFile, absentLine ? `${absentLine}\n` : "");
  const failWhen = { never: "false", always: "true", second: '[ "$n" = 2 ]' }[listFails];
  writeFileSync(
    join(bin, "brew"),
    `#!/bin/sh
echo "$*" >> "${log}"
env >> "${envs}"; echo "--" >> "${envs}"
case "$*" in
  "--version") exit 0 ;;
  "list --cask font-jetbrains-mono")
    n=$(( $(cat "${lists}" 2>/dev/null || echo 0) + 1 )); echo "$n" > "${lists}"
    if ${failWhen}; then echo "Error: Permission denied @ rb_sysopen - /opt/homebrew/Caskroom" >&2; exit 1; fi
    [ -e "${cask}" ] && exit 0
    cat "${absentFile}" >&2; exit 1 ;;
  "install --cask font-jetbrains-mono")
    cp "${f.record}" "${seen}" 2>/dev/null
    ${installAdds ? `touch "${cask}" "${font}"` : ":"}
    ${installKill ? "kill -9 $PPID" : ":"}
    exit ${installExit} ;;
  "uninstall --cask font-jetbrains-mono") rm -f "${cask}" "${font}"; exit 0 ;;
esac
exit 1
`,
    { mode: 0o755 },
  );
  const answersFile = join(base, "answers.json");
  writeFileSync(
    answersFile,
    JSON.stringify({ label: { text: "WORK", color: "#FF0033" }, vscode: { terminalColors: false, font: true } }),
  );
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
  const record = () => JSON.parse(readFileSync(f.record, "utf8"));
  const done = () => {
    rmSync(f.base, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  };
  const envOf = () => (existsSync(envs) ? readFileSync(envs, "utf8") : "");
  return { f, base, log, cask, font, lists, seen, answersFile, calls, record, done, envOf };
}

part(5);

test("setup and check report a font on disk that macOS cannot use, without calling Homebrew", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ fontBefore: true, setupEnv: coreTextEnv("missing") });
  try {
    const r = x.f.run(["--answers", x.answersFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /JetBrains Mono files are on disk, but macOS cannot use the font/);
    assert.match(r.stdout, /Font Book/);
    assert.doesNotMatch(readFileSync(x.f.vs, "utf8"), /fontFamily/);
    const check = x.f.run(["--check"]);
    assert.equal(check.status, 0, check.stdout + check.stderr);
    assert.match(check.stdout, /JetBrains Mono files are on disk, but macOS cannot use the font/);
    assert.deepEqual(x.calls(), []);
  } finally {
    x.done();
  }
});

test("a font cask Homebrew already has is never installed by setup and never removed by uninstall", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ caskBefore: true });
  try {
    const r = x.f.run(["--answers", x.answersFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(x.calls(), ["--version", "list --cask font-jetbrains-mono"], "asked, never installed");
    assert.match(r.stdout, /Homebrew already has JetBrains Mono/);
    assert.equal(x.record().fontCaskAddedBySetup, undefined);
    assert.equal(x.record().fontInstalledBySetup, undefined);
    writeFileSync(x.log, "");
    assert.equal(x.f.run(["--uninstall"]).status, 0);
    assert.ok(!x.calls().some((c) => c.startsWith("uninstall")), x.calls().join(" | "));
    assert.ok(existsSync(x.cask), "the cask the person had stays");
  } finally {
    x.done();
  }
});

test("a font cask setup added is recorded and removed by uninstall, with the exact Homebrew calls", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture();
  try {
    assert.equal(x.f.run(["--answers", x.answersFile]).status, 0);
    assert.deepEqual(x.calls(), [
      "--version",
      "list --cask font-jetbrains-mono",
      "install --cask font-jetbrains-mono",
      "list --cask font-jetbrains-mono",
    ]);
    assert.equal(x.record().fontCaskAddedBySetup, "font-jetbrains-mono");
    writeFileSync(x.log, "");
    assert.equal(x.f.run(["--uninstall"]).status, 0);
    assert.deepEqual(x.calls(), ["list --cask font-jetbrains-mono", "uninstall --cask font-jetbrains-mono"]);
    assert.equal(existsSync(x.cask), false);
  } finally {
    x.done();
  }
});

test("a failed font install records nothing, unless the cask is there afterwards", {
  skip: process.platform !== "darwin",
}, () => {
  const failed = fontFixture({ installExit: 1, installAdds: false });
  try {
    assert.equal(failed.f.run(["--answers", failed.answersFile]).status, 0);
    assert.equal(failed.record().fontCaskAddedBySetup, undefined);
    assert.equal(failed.record().fontInstalledBySetup, undefined);
    writeFileSync(failed.log, "");
    assert.equal(failed.f.run(["--uninstall"]).status, 0);
    assert.ok(!failed.calls().some((c) => c.startsWith("uninstall")));
  } finally {
    failed.done();
  }
  // Homebrew reports a failure, but the cask was absent before and is present after: setup added it.
  const partly = fontFixture({ installExit: 1, installAdds: true });
  try {
    assert.equal(partly.f.run(["--answers", partly.answersFile]).status, 0);
    assert.equal(partly.record().fontCaskAddedBySetup, "font-jetbrains-mono");
    assert.match(readFileSync(partly.f.vs, "utf8"), /fontFamily/, "the font is there, so its setting is applied");
  } finally {
    partly.done();
  }
});

test("with the font already found, setup asks Homebrew nothing", { skip: process.platform !== "darwin" }, () => {
  const x = fontFixture({ caskBefore: true, fontBefore: true });
  try {
    assert.equal(x.f.run(["--answers", x.answersFile]).status, 0);
    assert.ok(!x.calls().some((c) => c.startsWith("install") || c.startsWith("list")), x.calls().join(" | "));
    assert.equal(x.record().fontCaskAddedBySetup, undefined);
    assert.equal(x.f.run(["--uninstall"]).status, 0);
    assert.ok(!x.calls().some((c) => c.startsWith("uninstall")));
  } finally {
    x.done();
  }
});

test("a font record from an earlier setup, which cannot prove setup added the cask, never removes it", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ caskBefore: true, fontBefore: true });
  try {
    assert.equal(x.f.run(["--answers", x.answersFile]).status, 0);
    writeFileSync(x.f.record, JSON.stringify({ ...x.record(), fontInstalledBySetup: "font-jetbrains-mono" }));
    writeFileSync(x.log, "");
    const r = x.f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!x.calls().some((c) => c.startsWith("uninstall")), x.calls().join(" | "));
    assert.match(r.stdout, /brew uninstall --cask font-jetbrains-mono/, "it says how to remove it by hand");
    assert.ok(existsSync(x.cask));
  } finally {
    x.done();
  }
});

// A PATH with node and pi but no Homebrew at all, real or stand-in.
function pathWithoutBrew(dir) {
  mkdirSync(dir, { recursive: true });
  const which = (name) => spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
  for (const name of ["node", "pi", "npm"]) symlinkSync(which(name), join(dir, name));
  const path = `${dir}:/usr/bin:/bin`;
  assert.equal(spawnSync("sh", ["-c", "command -v brew"], { env: { PATH: path } }).status, 1, "no brew here");
  return path;
}

test("with Homebrew missing at uninstall, the font setup added stays recorded, uninstall fails, and a retry removes it", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture();
  try {
    assert.equal(x.f.run(["--answers", x.answersFile]).status, 0);
    assert.equal(x.record().fontCaskAddedBySetup, "font-jetbrains-mono");
    writeFileSync(x.log, "");
    const missing = x.f.run(["--uninstall"], { PATH: pathWithoutBrew(join(x.base, "nobrew")) });
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    assert.match(missing.stdout, /Homebrew could not be asked/);
    assert.equal(x.record().fontCaskAddedBySetup, "font-jetbrains-mono", "the undo key is kept");
    assert.ok(existsSync(x.cask));
    const retry = x.f.run(["--uninstall"]);
    assert.equal(retry.status, 0, retry.stdout + retry.stderr);
    assert.deepEqual(x.calls(), ["list --cask font-jetbrains-mono", "uninstall --cask font-jetbrains-mono"]);
    assert.equal(existsSync(x.cask), false);
    assert.equal(existsSync(x.f.record), false);
  } finally {
    x.done();
  }
});

test("when Homebrew cannot be asked about the cask at setup, setup installs nothing and records nothing", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ listFails: "always" });
  try {
    const r = x.f.run(["--answers", x.answersFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(x.calls(), ["--version", "list --cask font-jetbrains-mono"]);
    assert.match(r.stdout, /Homebrew could not be asked .*Permission denied/);
    assert.equal(x.record().fontCaskAddedBySetup, undefined);
    assert.equal(x.record().fontInstallPending, undefined);
  } finally {
    x.done();
  }
});

test("when Homebrew cannot be asked after its install, setup keeps the pending record and uninstall later decides", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ listFails: "second" });
  try {
    const r = x.f.run(["--answers", x.answersFile]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(x.record().fontCaskAddedBySetup, undefined, "not claimed without an answer");
    assert.equal(x.record().fontInstallPending, "font-jetbrains-mono", "absent before, so the install stays undoable");
    assert.match(r.stdout, /Homebrew could not be asked/);
    writeFileSync(x.log, "");
    assert.equal(x.f.run(["--uninstall"]).status, 0);
    assert.deepEqual(x.calls(), ["list --cask font-jetbrains-mono", "uninstall --cask font-jetbrains-mono"]);
  } finally {
    x.done();
  }
});

test("the pending record is written before Homebrew installs, so a setup killed during the install is undone", {
  skip: process.platform !== "darwin",
}, () => {
  const killed = fontFixture({ installKill: true });
  try {
    killed.f.run(["--answers", killed.answersFile]);
    assert.equal(JSON.parse(readFileSync(killed.seen, "utf8")).fontInstallPending, "font-jetbrains-mono");
    assert.equal(killed.record().fontInstallPending, "font-jetbrains-mono");
    assert.ok(existsSync(killed.cask), "the cask arrived before the kill");
    writeFileSync(killed.log, "");
    const r = killed.f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(killed.calls(), ["list --cask font-jetbrains-mono", "uninstall --cask font-jetbrains-mono"]);
  } finally {
    killed.done();
  }
  // Killed before the cask arrived: Homebrew says it is not installed, so nothing is removed and the flag goes.
  const early = fontFixture({ installKill: true, installAdds: false });
  try {
    early.f.run(["--answers", early.answersFile]);
    assert.equal(early.record().fontInstallPending, "font-jetbrains-mono");
    writeFileSync(early.log, "");
    const r = early.f.run(["--uninstall"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(early.calls(), ["list --cask font-jetbrains-mono"]);
    assert.equal(existsSync(early.f.record), false, "the flag is cleared with the record");
  } finally {
    early.done();
  }
});

test("Homebrew's not-installed answer counts as absent in plain, colored and annotation forms", {
  skip: process.platform !== "darwin",
}, () => {
  for (const absentForm of ["plain", "colored", "annotation"]) {
    const x = fontFixture({ absentForm });
    try {
      const r = x.f.run(["--answers", x.answersFile]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.ok(x.calls().includes("install --cask font-jetbrains-mono"), `${absentForm}: absent, so setup installs`);
      assert.equal(x.record().fontCaskAddedBySetup, "font-jetbrains-mono");
      // The cask is gone by other means; uninstall hears "not installed" and finishes.
      rmSync(x.cask);
      writeFileSync(x.log, "");
      const u = x.f.run(["--uninstall"]);
      assert.equal(u.status, 0, `${absentForm}: ${u.stdout}`);
      assert.deepEqual(x.calls(), ["list --cask font-jetbrains-mono"]);
    } finally {
      x.done();
    }
  }
});

test("another cask's not-installed line or an empty error is unknown, so setup installs nothing", {
  skip: process.platform !== "darwin",
}, () => {
  for (const absentForm of ["otherCask", "empty"]) {
    const x = fontFixture({ absentForm });
    try {
      const r = x.f.run(["--answers", x.answersFile]);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.deepEqual(x.calls(), ["--version", "list --cask font-jetbrains-mono"], absentForm);
      assert.match(r.stdout, /Homebrew could not be asked/);
      assert.equal(x.record().fontCaskAddedBySetup, undefined);
    } finally {
      x.done();
    }
  }
});

test("Homebrew is asked in a neutral environment, whatever display switches the caller set", {
  skip: process.platform !== "darwin",
}, () => {
  const x = fontFixture({ setupEnv: { HOMEBREW_COLOR: "1", GITHUB_ACTIONS: "true", LC_ALL: "fr_FR.UTF-8" } });
  try {
    assert.equal(x.f.run(["--answers", x.answersFile]).status, 0);
    const envs = x
      .envOf()
      .split("--\n")
      .filter((e) => e.trim());
    assert.ok(envs.length >= 3, "every brew call was seen");
    for (const env of envs) {
      assert.doesNotMatch(env, /^HOMEBREW_COLOR=/m);
      assert.doesNotMatch(env, /^GITHUB_ACTIONS=/m);
      assert.match(env, /^NO_COLOR=1$/m);
      assert.match(env, /^HOMEBREW_NO_COLOR=1$/m);
      assert.match(env, /^LC_ALL=C$/m);
    }
  } finally {
    x.done();
  }
});

// Saying no to VS Code colors setup applied before puts the user's values back. The undo entries stay in the record
// until the restored file is on disk, so a failed write or a stop in between can still be undone.
test("declining applied VS Code colors keeps the undo entries until the restored file is written", () => {
  const no = (f) => {
    const file = join(f.base, "no.json");
    writeFileSync(file, JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: false, font: false } }));
    return file;
  };
  // Stopped after the record is written and before VS Code's file is.
  const stopped = freshEnv();
  try {
    assert.equal(stopped.run(["--answers", answers]).status, 0);
    const applied = readFileSync(stopped.vs, "utf8");
    assert.notEqual(applied, vscodeBefore);
    const r = stopped.run(["--answers", no(stopped)], { PI_MIDNIGHT_TEST_STOP_AFTER: "vscode-record" });
    assert.equal(r.status, 137, "stopped as if killed");
    assert.equal(readFileSync(stopped.vs, "utf8"), applied, "the file was not written yet");
    const restored = stopped.run(["--restore-vscode"]);
    assert.equal(restored.status, 0, restored.stdout + restored.stderr);
    assert.equal(readFileSync(stopped.vs, "utf8"), vscodeBefore, "--restore-vscode still puts the original back");
  } finally {
    rmSync(stopped.base, { recursive: true, force: true });
  }
  // The restored file cannot be written: its folder is read-only.
  const failed = freshEnv();
  try {
    assert.equal(failed.run(["--answers", answers]).status, 0);
    const applied = readFileSync(failed.vs, "utf8");
    const noFile = no(failed);
    chmodSync(failed.base, 0o555);
    let r;
    try {
      r = failed.run(["--answers", noFile]);
    } finally {
      chmodSync(failed.base, 0o755);
    }
    assert.notEqual(r.status, 0, "the failed write is reported");
    assert.equal(readFileSync(failed.vs, "utf8"), applied);
    const undo = failed.run(["--uninstall"]);
    assert.equal(undo.status, 0, undo.stdout + undo.stderr);
    assert.equal(readFileSync(failed.vs, "utf8"), vscodeBefore, "uninstall still puts the original back");
  } finally {
    chmodSync(failed.base, 0o755);
    rmSync(failed.base, { recursive: true, force: true });
  }
});
