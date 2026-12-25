// The options setup takes. --help lists every one, a word setup does not know stops it, and neither changes anything.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { tempDir } from "../helpers/temp-dir.mjs";

const repo = resolve(import.meta.dirname, "../..");
const SETTINGS = '{ "label": { "text": "MINE" } }\n';
const UNTOUCHED = ["agent", join("agent", "pi-midnight.json")];

/**
 * Runs a copy of setup without its installed dependency, in a home that holds only pi-midnight's settings file. Reports
 * what it said, the files in that home afterwards, and the programs it started, of those that install or schedule.
 * @param {string[]} args
 */
function run(args) {
  const root = tempDir("setup-options-");
  const copy = join(root, "copy");
  const home = join(root, "home");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  for (const dir of [copy, join(home, "agent"), bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, "agent", "pi-midnight.json"), SETTINGS);
  writeFileSync(join(copy, "choices.json"), "{}");
  for (const part of ["script", "lib", "themes", "package.json", "package-lock.json"])
    cpSync(join(repo, part), join(copy, part), { recursive: true });
  for (const name of ["npm", "pi", "brew", "launchctl", "systemctl"])
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n`, { mode: 0o755 });
  const done = spawnSync(join(copy, "script/setup"), args, {
    encoding: "utf8",
    env: {
      HOME: home,
      PI_CODING_AGENT_DIR: join(home, "agent"),
      PATH: [bin, resolve(process.execPath, ".."), "/usr/bin", "/bin"].join(delimiter),
    },
  });
  return {
    status: done.status,
    stdout: done.stdout,
    stderr: done.stderr,
    left: readdirSync(home, { recursive: true }).sort(),
    settings: existsSync(join(home, "agent", "pi-midnight.json"))
      ? readFileSync(join(home, "agent", "pi-midnight.json"), "utf8")
      : null,
    calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
  };
}

const source = readFileSync(join(repo, "script/setup.mjs"), "utf8");
const options = [...new Set([...source.matchAll(/(?:has|indexOf)\("(--[a-z-]+)"\)/g)].map((match) => match[1]))];

/** The options at the start of the help's lines. @param {string} help */
const listed = (help) =>
  help.split("\n").flatMap((line) =>
    line
      .trim()
      .split(/[\s,]+/)
      .slice(0, 2),
  );

test("--help lists every option that setup reads, and changes nothing", () => {
  assert.ok(options.length >= 7, options.join(" "));
  for (const args of [
    ["--help"],
    ["-h"],
    ["--uninstall", "--help"],
    ["--answers", "choices.json", "-h"],
    ["--answers", "-h"],
    ["--answers", "--help"],
  ]) {
    const done = run(args);
    assert.deepEqual([done.status, done.stderr, done.calls], [0, "", ""], args.join(" "));
    assert.deepEqual([done.left, done.settings], [UNTOUCHED, SETTINGS], args.join(" "));
    const missing = options.filter((option) => !listed(done.stdout).includes(option));
    assert.deepEqual(missing, [], done.stdout);
  }
});

test("the README's table of commands has a row for every option of setup", () => {
  const rows = [...readFileSync(join(repo, "README.md"), "utf8").matchAll(/^\| `(script\/setup [^`]*)`/gm)].map(
    (match) => match[1],
  );
  const missing = options.filter((option) => !rows.some((row) => row.split(" ").includes(option)));
  assert.deepEqual(missing, []);
});

test("a word setup does not know stops it before it changes anything, also beside a known option", () => {
  for (const [args, word] of [
    [["--chekc"], "--chekc"],
    [["--uninstall", "--keep-setting"], "--keep-setting"],
    [["--keep-setting", "--uninstall"], "--keep-setting"],
    [["--answers", "choices.json", "--reconfigur"], "--reconfigur"],
    [["--answers", "choices.json", "--answers", "more.json"], "more.json"],
    [["--answers", "--answers", "choices.json"], "choices.json"],
    [["check"], "check"],
    [["--check=yes"], "--check=yes"],
  ]) {
    const done = run(/** @type {string[]} */ (args));
    assert.deepEqual([done.status, done.stdout, done.calls], [2, "", ""], `${args}`);
    assert.deepEqual([done.left, done.settings], [UNTOUCHED, SETTINGS], `${args}`);
    assert.ok(done.stderr.includes(`Unknown option ${word}.`), done.stderr);
    assert.match(done.stderr, /script\/setup --help/);
  }
});

test("every documented command is still accepted", () => {
  for (const args of [
    [],
    ["--reconfigure"],
    ["--answers", "choices.json"],
    ["--answers", "check"],
    ["--check"],
    ["--restore-pi-theme"],
    ["--restore-vscode"],
    ["--uninstall", "--keep-settings"],
    ["--uninstall"],
  ]) {
    const done = run(args);
    assert.notEqual(done.status, 2, `${args}: ${done.stderr}`);
    assert.doesNotMatch(done.stdout + done.stderr, /Unknown option/, `${args}`);
  }
});

test("setup starts no program from the folder it is started in", () => {
  const opened = tempDir("setup-opened-");
  const ran = join(opened, "ran");
  mkdirSync(join(opened, "node_modules/.bin"), { recursive: true });
  for (const folder of [opened, join(opened, "node_modules/.bin")])
    for (const name of ["dirname", "node", "pi", "git", "npm"])
      writeFileSync(join(folder, name), `#!/bin/sh\necho ${name} >> "${ran}"\n`, { mode: 0o755 });
  const usual = [resolve(process.execPath, ".."), "/usr/bin", "/bin"].join(delimiter);
  for (const PATH of [`./node_modules/.bin:${usual}`, `:${usual}`, `.:${usual}:`]) {
    const env = { HOME: opened, PATH };
    const done = spawnSync(join(repo, "script/setup"), ["--help"], { cwd: opened, encoding: "utf8", env });
    assert.equal(existsSync(ran) ? readFileSync(ran, "utf8") : "", "", PATH);
    assert.equal(done.status, 0, done.stderr);
  }
});

test("setup finds its own package when CDPATH names another folder", () => {
  // `cd` looks a relative path up in CDPATH first.
  const other = tempDir("setup-cdpath-");
  mkdirSync(join(other, "script"));
  const PATH = [resolve(process.execPath, ".."), "/usr/bin", "/bin"].join(delimiter);
  const env = { HOME: other, CDPATH: `${other}:.`, PATH };
  const done = spawnSync("script/setup", ["--help"], { cwd: repo, encoding: "utf8", env });
  assert.equal(done.status, 0, done.stderr);
});
