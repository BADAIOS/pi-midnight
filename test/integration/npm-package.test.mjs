// Setup, --check, theme filter edits and --uninstall when pi-midnight is registered from npm in Pi's user
// settings. The npm copy is a synthetic folder under the throwaway agent folder; the real pi CLI lists it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const exec = promisify(execFile);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const COLORS = { "example-cards": "#168a7a" };
const baseEnv = {
  ...process.env,
  PI_OFFLINE: "1",
  PI_SKIP_VERSION_CHECK: "1",
  PI_TELEMETRY: "0",
  TERM_PROGRAM: "other",
};

function copyPackage(destination) {
  for (const name of ["script", "lib", "themes", "bin"]) {
    cpSync(join(repo, name), join(destination, name), { recursive: true });
  }
  chmodSync(join(destination, "script/setup"), 0o755);
  symlinkSync(join(repo, "node_modules"), join(destination, "node_modules"), "dir");
}

/** @param {AbortSignal} signal
 * @param {{packages?: (string | {source:string, themes:string[]})[], packageFiles?: boolean}} [options] */
function npmFixture(signal, { packages, packageFiles = false } = {}) {
  const base = tempDir("npm-package-");
  const agent = join(base, "agent");
  const pkg = join(agent, "npm", "node_modules", "pi-midnight");
  mkdirSync(join(pkg, "bin"), { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "pi-midnight", version: "1.0.0" }));
  writeFileSync(join(pkg, "bin", "pi-midnight-usage"), "#!/bin/sh\n", { mode: 0o755 });
  if (packageFiles) copyPackage(pkg);
  const entries = packages ?? [{ source: "npm:pi-midnight@1.0.0", themes: ["themes/Midnight.json"] }];
  const settingsPath = join(agent, "settings.json");
  writeFileSync(settingsPath, `${JSON.stringify({ theme: "dark", packages: entries }, null, 2)}\n`);
  const home = join(base, "home");
  mkdirSync(home, { recursive: true });
  const env = {
    ...baseEnv,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    PI_CODING_AGENT_DIR: agent,
    PI_MIDNIGHT_VSCODE_SETTINGS: join(base, "no-vscode.json"),
  };
  const answers = (value) => {
    const path = join(base, `answers-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(
      path,
      JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: false, font: false }, ...value }),
    );
    return path;
  };
  const run = (args, { from = repo, envExtra = {} } = {}) =>
    exec(join(from, "script/setup"), args, { env: { ...env, ...envExtra }, encoding: "utf8", signal });
  const settings = () => JSON.parse(readFileSync(settingsPath, "utf8"));
  const text = () => readFileSync(settingsPath, "utf8");
  return { base, agent, pkg, home, env, answers, run, settings, text };
}

test("setup does not add a checkout when the npm source is registered but its folder is missing", async (t) => {
  const f = npmFixture(t.signal, { packages: ["npm:pi-midnight@1.0.0"] });
  renameSync(f.pkg, join(f.base, "moved-package"));
  await assert.rejects(f.run(["--answers", f.answers({})]), { code: 1, stdout: /not installed in Pi/ });
  assert.deepEqual(f.settings().packages, ["npm:pi-midnight@1.0.0"]);
});

test("setup from a separate checkout keeps one npm registration and --check accepts it", async (t) => {
  const f = npmFixture(t.signal);
  await f.run(["--answers", f.answers({})]);

  assert.deepEqual(f.settings().packages, [{ source: "npm:pi-midnight@1.0.0", themes: ["themes/Midnight.json"] }]);
  const checked = await f.run(["--check"]);

  assert.match(checked.stdout, /ok: installed in /);
});

test("string, versioned, pinned and filtered npm entries keep one registration and restore on uninstall", async (t) => {
  const cases = [
    { entry: "npm:pi-midnight", source: "npm:pi-midnight" },
    { entry: "npm:pi-midnight@1.0.0", source: "npm:pi-midnight@1.0.0" },
    { entry: { source: "npm:pi-midnight@1.2.3", themes: ["themes/Midnight.json"] }, source: "npm:pi-midnight@1.2.3" },
    { entry: { source: "npm:pi-midnight@^1.0.0", themes: ["themes/Zenith.json"] }, source: "npm:pi-midnight@^1.0.0" },
    { entry: { source: "npm:pi-midnight", themes: ["themes/Midnight.json"] }, source: "npm:pi-midnight" },
  ];
  for (const { entry, source } of cases) {
    const lookalike = { source: "npm:pi-midnight-extra", themes: ["themes/Midnight.json"] };
    const f = npmFixture(t.signal, { packages: [lookalike, entry] });
    await f.run(["--answers", f.answers({ activityColors: COLORS })]);

    const afterInstall = f.settings().packages;
    assert.equal(afterInstall.length, 2, `${source}: no second registration was added`);
    assert.deepEqual(afterInstall[0], lookalike, `${source}: the lookalike entry is untouched`);
    assert.deepEqual(afterInstall[1], { source, themes: [] }, `${source}: the exact npm entry is filtered`);
    await f.run(["--check"]);

    const undo = await f.run(["--uninstall"]);

    assert.deepEqual(f.settings().packages, [lookalike, entry], `${source}: only setup's edits are reverted`);
    assert.ok(undo.stdout.includes(source));
    assert.match(undo.stdout, /pi remove npm:pi-midnight\./);
    assert.equal(existsSync(join(f.agent, "themes", "Midnight.json")), false);
    assert.equal(existsSync(join(f.agent, "pi-midnight.install.json")), false);
  }
});

test("uninstall preserves the npm entry and restores the user's settings byte for byte", async (t) => {
  const f = npmFixture(t.signal);
  const before =
    `{\n` +
    `  "theme": "dark",\n` +
    `  "note": "caf\\u00e9",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  "npm:pi-midnight@1.0.0",\n` +
    `      "themes": [\n` +
    `        "themes\\/Midnight.json"\n` +
    `      ],\n` +
    `      "extensions": [  "extensions/theme.ts"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(join(f.agent, "settings.json"), before);
  await f.run(["--answers", f.answers({ activityColors: COLORS })]);

  assert.match(f.text(), /"themes": \[\]/);
  assert.match(f.text(), /"extensions": \[ {2}"extensions\/theme\.ts" {2}\]/);
  const undo = await f.run(["--uninstall"]);

  assert.equal(f.text(), before, "settings.json is back byte for byte");
  assert.match(undo.stdout, /pi remove npm:pi-midnight\./);
});

test("a user edit to the npm entry's themes filter is kept when setup runs again and when it undoes", async (t) => {
  const f = npmFixture(t.signal);
  await f.run(["--answers", f.answers({ activityColors: COLORS })]);
  const edited = f.text().replace(/"themes":\s*\[\s*\]/, '"themes": [  "themes\\/Midnight.json"  ]');
  assert.notEqual(edited, f.text(), "the setup filter was there to edit");
  writeFileSync(join(f.agent, "settings.json"), edited);

  const rerun = await f.run(["--answers", f.answers({ activityColors: COLORS })]);

  assert.equal(f.text(), edited);
  assert.match(rerun.stdout, /Kept the themes filter you set/);
  const checked = await f.run(["--check"]);

  assert.match(checked.stdout, /note: kept the themes filter you set/);

  const undo = await f.run(["--answers", f.answers({ activityColors: {} })]);

  assert.equal(f.text(), edited);
  assert.match(undo.stdout, /Kept the themes filter you set/);
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
});

test("running setup from the installed npm folder keeps one registration and check accepts it", async (t) => {
  const f = npmFixture(t.signal, { packageFiles: true });
  await f.run(["--answers", f.answers({ activityColors: COLORS })], { from: f.pkg });

  assert.deepEqual(f.settings().packages, [{ source: "npm:pi-midnight@1.0.0", themes: [] }]);
  await f.run(["--check"], { from: f.pkg });

  const undo = await f.run(["--uninstall"], { from: f.pkg });

  assert.deepEqual(f.settings().packages, [{ source: "npm:pi-midnight@1.0.0", themes: ["themes/Midnight.json"] }]);
  assert.match(undo.stdout, /pi remove npm:pi-midnight\./);
});

test("the scheduled refresh from a separate checkout runs the installed npm package's bin and uninstall removes it", async (t) => {
  const f = npmFixture(t.signal);
  const checkout = tempDir("npm-checkout-");
  copyPackage(checkout);
  const bin = join(f.base, "bin");
  const state = join(f.base, "scheduler-state");
  mkdirSync(bin, { recursive: true });
  const standIn = `#!/bin/sh
case "$*" in
  *bootout*|*disable*) touch "${state}"; exit 0 ;;
  *bootstrap*|*enable*) rm -f "${state}"; exit 0 ;;
  *print*) [ -f "${state}" ] && exit 113; exit 0 ;;
  *show*) if [ -f "${state}" ]; then printf 'LoadState=loaded\\nActiveState=inactive\\n'; else printf 'LoadState=loaded\\nActiveState=active\\n'; fi; exit 0 ;;
esac
exit 0
`;
  for (const name of ["launchctl", "systemctl"]) {
    writeFileSync(join(bin, name), standIn);
    chmodSync(join(bin, name), 0o755);
  }
  const envExtra = { PATH: `${bin}:${process.env.PATH}` };
  await f.run(["--answers", f.answers({ usageRefreshJob: true })], { from: checkout, envExtra });

  const jobFile =
    process.platform === "darwin"
      ? join(f.home, "Library", "LaunchAgents", "pi-midnight-usage-refresh.plist")
      : join(f.home, ".config", "systemd", "user", "pi-midnight-usage-refresh.service");
  const jobText = readFileSync(jobFile, "utf8");
  assert.ok(jobText.includes(join(f.pkg, "bin", "pi-midnight-usage")), jobText);
  assert.ok(!jobText.includes(join(checkout, "bin", "pi-midnight-usage")), "the disposable checkout is not used");

  const undo = await f.run(["--uninstall"], { from: checkout, envExtra });

  assert.equal(existsSync(jobFile), false, "uninstall removes the job it installed");
  assert.deepEqual(f.settings().packages, [{ source: "npm:pi-midnight@1.0.0", themes: ["themes/Midnight.json"] }]);
  assert.match(undo.stdout, /pi remove npm:pi-midnight\./);
});
