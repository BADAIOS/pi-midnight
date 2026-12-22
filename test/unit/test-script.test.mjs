// script/test runs every test with a temporary folder of its own as TMPDIR, and at the end fails when anything is
// left in it, naming what was left, then removes it. script/temp-left is that last check.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { checkPath } from "../helpers/check-path.mjs";
import { exited } from "../helpers/processes.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const root = join(import.meta.dirname, "..", "..");
const run = promisify(execFile);

// Makes a zombie that cannot fail to be one. A keeper process installs a non-ignoring SIGCHLD handler with a wakeup
// pipe (works on Python 3.9+ on macOS and Linux, unlike os.waitid which macOS Python gained only in 3.13), forks a
// child that exits at once, waits for SIGCHLD without reaping the child so it stays a zombie, prints both pids,
// closes its output, and sleeps without ever collecting the child. The first process exits once it has passed the
// pids on.
const ZOMBIE_FIXTURE = `
import os, signal, time
read, write = os.pipe()
if os.fork() == 0:
    os.close(read)
    sig_r, sig_w = os.pipe()
    os.set_blocking(sig_w, False)
    signal.signal(signal.SIGCHLD, lambda *_: None)
    signal.set_wakeup_fd(sig_w)
    child = os.fork()
    if child == 0:
        os._exit(0)
    os.read(sig_r, 1)
    signal.set_wakeup_fd(-1)
    os.close(sig_r)
    os.close(sig_w)
    os.write(write, f"{os.getpid()} {child}".encode())
    os.close(write)
    devnull = os.open(os.devnull, os.O_RDWR)
    for fd in (0, 1, 2):
        os.dup2(devnull, fd)
    while True:
        time.sleep(3600)
os.close(write)
print(os.read(read, 100).decode())
`;

test("a process counts as exited once it has ended, whether or not its parent has collected it", () => {
  const made = spawnSync("python3", ["-c", ZOMBIE_FIXTURE], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const [keeper, zombie] = made.stdout.trim().split(" ").map(Number);
  assert.ok(keeper > 0 && zombie > 0, `${made.stdout}${made.stderr}`);
  try {
    let signalled = true;
    try {
      process.kill(zombie, 0);
    } catch {
      signalled = false;
    }
    assert.equal(signalled, true, "signal 0 still reaches the zombie, so it cannot say whether the process exited");
    assert.equal(exited(zombie), true, "an ended process waiting to be collected has exited");
    assert.equal(exited(keeper), false, "the running keeper has not");
  } finally {
    process.kill(keeper, "SIGKILL");
    // The test ends once the keeper has exited. Whether the process that adopts it ever collects it is up to that
    // process, so the test does not wait for it.
    while (!exited(keeper)) {}
  }
});

const check = (dir) => spawnSync(join(root, "script", "temp-left"), [dir], { encoding: "utf8" });

test("script/temp-left passes on an empty folder and fails naming each thing left in it", () => {
  const empty = tempDir("pi-midnight-left-empty-");
  const clean = check(empty);
  assert.equal(clean.status, 0, clean.stderr);
  const dirty = tempDir("pi-midnight-left-dirty-");
  mkdirSync(join(dirty, "theme-test-AbC123"));
  writeFileSync(join(dirty, "stray.raw"), "x");
  const left = check(dirty);
  assert.equal(left.status, 1);
  assert.match(left.stderr, /2 left in the tests' temporary folder/);
  assert.match(left.stderr, /theme-test-AbC123/);
  assert.match(left.stderr, /stray\.raw/);
});

test("script/temp-left --jobs checks each job and names leftovers by job", () => {
  const jobs = tempDir("pi-midnight-jobs-");
  const env = { ...process.env, MIDNIGHT_TEST_JOBS: jobs };
  const sweep = () => spawnSync(join(root, "script", "temp-left"), ["--jobs"], { env, encoding: "utf8" });
  for (const job of ["2", "11"]) mkdirSync(join(jobs, job, "tmp"), { recursive: true });
  const clean = sweep();
  assert.equal(clean.status, 0, clean.stderr);
  for (const job of ["2", "11"]) writeFileSync(join(jobs, job, "tmp", "stray"), "x");
  const dirty = sweep();
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /2 left in the tests' temporary folder/);
  assert.match(dirty.stderr, /^ {2}2\/tmp\/stray$/m);
  assert.match(dirty.stderr, /^ {2}11\/tmp\/stray$/m);
});

test("script/temp-left --jobs reports a missing jobs folder setting", () => {
  const env = { ...process.env };
  delete env.MIDNIGHT_TEST_JOBS;
  const result = spawnSync(join(root, "script", "temp-left"), ["--jobs"], { env, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MIDNIGHT_TEST_JOBS/);
});

test("script/test makes its own TMPDIR, keeps the checkers' and runtime caches out of it, checks it and removes it", () => {
  const script = readFileSync(join(root, "script", "test"), "utf8");
  assert.match(script, /exec node .*script\/test-pool\.mjs.*--run-root "\$run_root" --own "\$run_root"/);
  assert.match(script, /NODE_COMPILE_CACHE=/);
  assert.match(script, /MIDNIGHT_TEST_CACHE="\$run_root\/cache"/);
  assert.match(script, /trap cleanup_setup EXIT/);
  assert.match(script, /rm -rf "\$run_root"/);
  const { jobs } = JSON.parse(readFileSync(join(root, "script", "test-plan.json"), "utf8"));
  assert.deepEqual(jobs[0].command, ["sh", "-c", 'TMPDIR="$MIDNIGHT_TEST_CACHE" exec script/check']);
  assert.deepEqual(jobs.at(-1), { name: "leftovers", command: ["script/temp-left", "--jobs"], finally: true });
  assert.ok(process.env.PI_MIDNIGHT_TEST_CODEX_GUARD, "the unit fixture must load before the test");
  assert.ok(!process.env.NODE_OPTIONS?.includes("test-runtime.mjs"), "nested programs do not load the fixture");
});

function documentTablesFixture() {
  const fixture = tempDir("pi-midnight-doc-tables-");
  for (const name of ["script", "test/helpers", "lib", "themes", "docs"])
    cpSync(join(root, name), join(fixture, name), { recursive: true });
  for (const name of ["README.md", "repo.json", "tsconfig.json", "tsconfig.mjs.json", "tsconfig.test.json"])
    cpSync(join(root, name), join(fixture, name));
  const tables = join(root, "test/unit/document-tables.mjs");
  if (existsSync(tables)) {
    mkdirSync(join(fixture, "test/unit"), { recursive: true });
    cpSync(tables, join(fixture, "test/unit/document-tables.mjs"));
  }
  const modules = join(fixture, "node_modules");
  mkdirSync(join(modules, ".bin"), { recursive: true });
  for (const tool of ["biome", "tsc"])
    writeFileSync(join(modules, ".bin", tool), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(fixture, "script/check-package.mjs"), "process.exit(0);\n");
  const sdk = join(modules, "@earendil-works/pi-coding-agent");
  mkdirSync(join(sdk, "dist"), { recursive: true });
  writeFileSync(join(sdk, "package.json"), JSON.stringify({ name: "@earendil-works/pi-coding-agent" }));
  writeFileSync(join(sdk, "dist/index.d.ts"), "export {};\n");
  const tui = join(modules, "@earendil-works/pi-tui");
  mkdirSync(join(tui, "dist"), { recursive: true });
  writeFileSync(join(tui, "package.json"), JSON.stringify({ name: "@earendil-works/pi-tui" }));
  writeFileSync(join(tui, "dist/index.d.ts"), "export {};\n");
  const env = {
    PATH: checkPath(),
    HOME: tempDir("pi-midnight-doc-tables-home-"),
    TMPDIR: tempDir("pi-midnight-doc-tables-tmp-"),
    PI_TEST_PACKAGE_DIR: sdk,
  };
  return {
    fixture,
    env,
    run: () => spawnSync("sh", [join(fixture, "script/check")], { cwd: fixture, env, encoding: "utf8" }),
  };
}

test("script/check fails when a document table disagrees with the code", () => {
  const { fixture, env, run } = documentTablesFixture();
  assert.equal(env.PATH.split(":").length, 1, "the fixture exposes only its own executables");
  const clean = run();
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  const reference = join(fixture, "docs/reference.md");
  writeFileSync(reference, readFileSync(reference, "utf8").replace("Grok (`xai`)", "Grok (`xai-drifted`)"));
  const drifted = run();
  const out = `${drifted.stdout}\n${drifted.stderr}`;
  assert.notEqual(drifted.status, 0, out);
  assert.match(out, /Reference has no row for xai/, out);
});

test("script/check fails when script/check-package.mjs reports a package problem", () => {
  const { fixture, run } = documentTablesFixture();
  writeFileSync(
    join(fixture, "script/check-package.mjs"),
    'console.error("check-package: synthetic problem");\nprocess.exit(1);\n',
  );
  const failed = run();
  const out = `${failed.stdout}\n${failed.stderr}`;
  assert.notEqual(failed.status, 0, out);
  assert.match(out, /check-package: synthetic problem/, out);
});

test("script/temp-left fails, saying so, when it cannot list the folder", { skip: process.getuid?.() === 0 }, () => {
  const locked = tempDir("pi-midnight-left-locked-");
  mkdirSync(join(locked, "theme-test-AbC123"));
  chmodSync(locked, 0o000);
  let r;
  try {
    r = check(locked);
  } finally {
    // Readable again before the test ends, so the helper can remove it.
    chmodSync(locked, 0o700);
  }
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /cannot list the tests' temporary folder/);
});

test("the Pi that the real-terminal helper starts gets the run's TMPDIR and cache settings", () => {
  const dir = tempDir("pi-midnight-pty-env-");
  const standIn = join(dir, "pi");
  writeFileSync(
    standIn,
    `#!/bin/sh\nprintf 'TMPDIR=%s|NODE_COMPILE_CACHE=%s|JITI_FS_CACHE=%s|\\n' "$TMPDIR" "$NODE_COMPILE_CACHE" "$JITI_FS_CACHE"\nsleep 1\n`,
    { mode: 0o755 },
  );
  const session = join(dir, "s.jsonl");
  writeFileSync(session, "");
  const out = join(dir, "screen.raw");
  const runTmp = join(dir, "run(tmp)[a]+b");
  const cache = join(dir, "run[cache]+(c)", "node-compile-cache");
  const r = spawnSync(
    "python3",
    [join(root, "test/visual/pty-run.py"), join(dir, "agent"), dir, session, "80", "10", out, "0.5"],
    {
      encoding: "utf8",
      env: { ...process.env, PI_BIN: standIn, TMPDIR: runTmp, NODE_COMPILE_CACHE: cache, JITI_FS_CACHE: "false" },
    },
  );
  assert.equal(r.status, 0, r.stderr);
  const seen = readFileSync(out, "utf8");
  // Plain string comparison: the folder names hold ( ) [ ] and +, which a regular expression would read as syntax.
  assert.ok(seen.includes(`TMPDIR=${runTmp}|`), seen);
  assert.ok(seen.includes(`NODE_COMPILE_CACHE=${cache}|`), seen);
  assert.ok(seen.includes("JITI_FS_CACHE=false|"), seen);
});

test("the real-terminal helper ends Pi and every process Pi started before it removes its folder", () => {
  const dir = tempDir("pi-midnight-pty-exit-");
  const standIn = join(dir, "pi");
  // A Pi that ignores Ctrl-C and leaves a process behind in its group that ignores Ctrl-C and the hang-up too. The
  // process records its pid, then keeps running until it is killed.
  writeFileSync(
    standIn,
    `#!/bin/sh\ntrap "" INT\n(trap "" INT HUP; exec sh -c 'echo $$ > "$0"; exec sleep 600' "${join(dir, "child.pid")}") &\necho started\nwhile :; do sleep 1; done\n`,
    { mode: 0o755 },
  );
  const session = join(dir, "s.jsonl");
  writeFileSync(session, "");
  const out = join(dir, "screen.raw");
  const r = spawnSync(
    "python3",
    [join(root, "test/visual/pty-run.py"), join(dir, "agent"), dir, session, "80", "10", out, "0.5"],
    { encoding: "utf8", env: { ...process.env, PI_BIN: standIn } },
  );
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(out, "utf8"), /started/);
  const child = Number(readFileSync(join(dir, "child.pid"), "utf8"));
  assert.ok(child > 0);
  const ended = exited(child);
  if (!ended) process.kill(child, "SIGKILL");
  assert.equal(ended, true, "the process Pi started was ended with Pi");
  assert.equal(existsSync(`${out}.d`), false, "the helper's folder is gone");
});

test("the real-terminal helper ends a step once its texts are drawn, and names a step that never drew them", async (t) => {
  const dir = tempDir("pi-midnight-pty-until-");
  const standIn = join(dir, "pi");
  // A Pi that draws a text with a color change inside it, and five seconds later one more word.
  const script = "#!/bin/sh\nprintf 'ready \\033[1mnow\\033[0m\\n'\nsleep 5\necho afterwards\nsleep 600\n";
  writeFileSync(standIn, script, { mode: 0o755 });
  const session = join(dir, "s.jsonl");
  writeFileSync(session, "");
  const env = { ...process.env, PI_BIN: standIn };
  /** @param {string} name @param {string} wait @param {string[][]} until */
  const capture = async (name, wait, until) => {
    const out = join(dir, name);
    const args = [join(root, "test/visual/pty-run.py"), join(dir, "agent"), dir, session, "80", "10", out, wait, ""];
    const r = await run("python3", [...args, JSON.stringify(until)], { env, encoding: "utf8", signal: t.signal });
    return { stdout: r.stdout, seen: readFileSync(out, "utf8") };
  };
  // The text is found across the color change, and the capture ends long before the 60 seconds it may wait: it holds
  // nothing the stand-in drew five seconds later.
  const early = await capture("early.raw", "60", [["ready now"]]);
  assert.match(early.seen, /ready /);
  assert.doesNotMatch(early.seen, /afterwards/);
  assert.doesNotMatch(early.stdout, /waited/);
  // A text that is never drawn: the step waits its full time, the capture still holds what was drawn, and the
  // helper names the step and the text.
  const late = await capture("late.raw", "1", [["never drawn"]]);
  assert.match(late.seen, /ready /);
  assert.match(late.stdout, /step 0 waited its full 1 s and never drew 'never drawn'/);
  const { lateReport } = await import("../visual/screen.mjs");
  const report = await lateReport(late.stdout, Buffer.from(late.seen), 80, 10);
  assert.match(report, /step 0 waited its full 1 s/);
  assert.match(report, /Last screen:\nready now/);
  assert.equal(await lateReport(early.stdout, Buffer.from(early.seen), 80, 10), "");
});
