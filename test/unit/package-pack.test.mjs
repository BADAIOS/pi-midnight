// Test the tarball itself. npm can install the parser beside the package rather than inside it.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const run = promisify(execFile);
const repo = resolve(import.meta.dirname, "../..");
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

test("the npm metadata matches the repository and the license in the lockfile", () => {
  const manifest = JSON.parse(readFileSync(join(repo, "repo.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8"));
  if (manifest.visibility === "private") assert.equal(pkg.private, true);
  assert.equal(pkg.license, manifest.license === "proprietary" ? "SEE LICENSE IN LICENSE" : manifest.license);
  assert.equal(lock.packages[""].license, pkg.license);
  assert.equal(pkg.repository.url, "git+https://github.com/benjamindubin/pi-midnight.git");
  assert.ok(pkg.keywords.includes("pi-package"));
  assert.equal(pkg.bin["pi-midnight-usage"], "bin/pi-midnight-usage");
  for (const host of ["@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"]) {
    assert.equal(pkg.peerDependencies[host], "*", host);
    assert.equal(pkg.dependencies[host], undefined, host);
    assert.match(pkg.devDependencies[host], /^\d+\.\d+\.\d+$/, host);
    assert.equal(lock.packages[`node_modules/${host}`].version, pkg.devDependencies[host], host);
    assert.equal(lock.packages[`node_modules/${host}`].dev, true, host);
  }
});

/** @param {AbortSignal} signal */
async function unpack(signal) {
  const home = realpathSync(tempDir("midnight-pack-"));
  const env = { ...process.env, HOME: home, npm_config_cache: join(home, "cache"), NODE_OPTIONS: "" };
  const { stdout } = await run("npm", ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", home], {
    cwd: repo,
    env,
    signal,
  });
  const result = JSON.parse(stdout);
  const pack = Array.isArray(result) ? result[0] : Object.values(result)[0];
  const dir = join(home, "node_modules", pkg.name);
  mkdirSync(dir, { recursive: true });
  await run("tar", ["-xzf", join(home, pack.filename), "--strip-components=1", "-C", dir], { signal });
  return { home, dir, files: pack.files.map((/** @type {{path: string}} */ f) => f.path).sort() };
}

test("npm ships the runtime, setup and user documentation, not development files", async (t) => {
  const { dir, files } = await unpack(t.signal);
  const { stdout } = await run("git", ["ls-files", "lib", "themes", "extensions", "docs"], {
    cwd: repo,
    signal: t.signal,
  });
  const expected = [
    "package.json",
    "CHANGELOG.md",
    "README.md",
    "LICENSE",
    "script/setup",
    "script/setup.mjs",
    pkg.bin["pi-midnight-usage"],
    ...stdout.trim().split("\n"),
  ];
  assert.deepEqual(files, expected.sort());
  for (const file of ["bin/pi-midnight-usage", "script/setup", "script/setup.mjs"]) {
    assert.ok(statSync(join(dir, file)).mode & 0o111, file);
  }
  const help = await run(join(dir, "bin/pi-midnight-usage"), ["--help"], { cwd: dir, signal: t.signal });
  assert.match(help.stdout, /--write/);
});

/** Simulate Pi listing this installation. Only the cold clone should ever call npm.
 * @param {AbortSignal} signal */
async function setupFixture(signal) {
  const { dir, home } = await unpack(signal);
  const agent = join(home, "agent");
  const answers = join(home, "answers.json");
  const settings = join(agent, "settings.json");
  const log = join(home, "npm.log");
  mkdirSync(agent);
  writeFileSync(settings, JSON.stringify({ theme: "dark", packages: [dir] }));
  writeFileSync(answers, JSON.stringify({ theme: "Midnight", usageRefreshJob: false }));
  writeFileSync(
    join(home, "pi"),
    '#!/bin/sh\ncase "$1" in --version) echo 1.10.0;; list) pwd -P;; *) exit 1;; esac\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(home, "npm"),
    `#!/bin/sh
set -e
echo "$*" >> "$HOME/npm.log"
mkdir -p node_modules
cp -R "$PARSER" node_modules/jsonc-parser
`,
    { mode: 0o755 },
  );
  const parser = join(repo, "node_modules/jsonc-parser");
  const env = {
    HOME: home,
    PATH: [home, process.env.PATH].join(delimiter),
    PARSER: parser,
    PI_CODING_AGENT_DIR: agent,
    PI_MIDNIGHT_VSCODE_SETTINGS: join(home, "settings.json"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_STATE_HOME: join(home, "state"),
    XDG_CACHE_HOME: join(home, "cache"),
  };
  const setup = (/** @type {string[]} */ args) => run(join(dir, "script/setup"), args, { cwd: dir, env, signal });
  return {
    dir,
    home,
    parser,
    log,
    setup,
    install: () => setup(["--answers", answers]),
    theme: () => JSON.parse(readFileSync(settings, "utf8")).theme,
  };
}

test("setup uses a hoisted parser with or without a local lockfile", async (t) => {
  const f = await setupFixture(t.signal);
  cpSync(f.parser, join(f.home, "node_modules/jsonc-parser"), { recursive: true });
  await f.install();
  assert.equal(f.theme(), "Midnight");
  await f.setup(["--check"]);
  cpSync(join(repo, "package-lock.json"), join(f.dir, "package-lock.json"));
  await f.setup(["--restore-pi-theme"]);
  assert.equal(f.theme(), "dark");
  assert.ok(!existsSync(f.log));
  assert.ok(!existsSync(join(f.dir, "node_modules")));
});

test("only setup from a cold clone bootstraps a missing parser", async (t) => {
  const f = await setupFixture(t.signal);
  const missing = { code: 1, stdout: /jsonc-parser is not installed.*Reinstall/ };
  await assert.rejects(f.install(), missing);
  await assert.rejects(f.setup(["--check"]), missing);
  cpSync(join(repo, "package-lock.json"), join(f.dir, "package-lock.json"));
  await assert.rejects(f.setup(["--check"]), { code: 1, stdout: /jsonc-parser is not installed.*script\/setup/ });
  assert.ok(!existsSync(f.log));
  await f.install();
  assert.equal(f.theme(), "Midnight");
  assert.match(readFileSync(f.log, "utf8").trim(), /^ci --omit=dev --ignore-scripts --no-audit --no-fund --silent$/);
});
