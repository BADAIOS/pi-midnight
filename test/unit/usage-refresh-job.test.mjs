// The scheduled refresh of the ChatGPT usage file: the job files setup writes, and how it starts, checks, and removes
// the job. No real launchd or systemd: a stand-in scheduler answers each command the way launchctl or systemctl does.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  installUsageRefreshJob,
  lastingNode,
  removeUsageRefreshJob,
  USAGE_REFRESH_LABEL,
  usageRefreshJob,
  usageRefreshJobState,
  usageRefreshMinutes,
  usageRefreshState,
} from "../../lib/usage-refresh-job.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const base = (/** @type {string} */ home, platform = "darwin") => ({
  platform,
  home,
  uid: 501,
  node: "/opt/example/bin/node",
  command: "/opt/example/pi-midnight/bin/pi-midnight-usage",
  minutes: 15,
  env: { PATH: "/opt/example/bin:/usr/bin:/bin", XDG_STATE_HOME: "/srv/state", UNRELATED: "x" },
});

/**
 * A stand-in for launchctl or systemctl that keeps one job's state. `stopStatus` and `startStatus` make those commands
 * fail; `query` replaces the status query's answer.
 * @param {string} platform
 * @param {{ stopStatus?: number, startStatus?: number, query?: () => { status: number, stdout?: string, stderr?: string } }} [options]
 */
function scheduler(platform, { stopStatus = 0, startStatus = 0, query } = {}) {
  const state = { loaded: false, ran: /** @type {string[][]} */ ([]) };
  const run = (/** @type {string[]} */ argv) => {
    state.ran.push(argv);
    const verb = platform === "darwin" ? argv[1] : argv[2];
    if (["bootstrap", "enable"].includes(verb)) {
      if (startStatus) return { status: startStatus, stderr: "Bootstrap failed: 5: Input/output error" };
      state.loaded = true;
      return { status: 0 };
    }
    if (["bootout", "disable"].includes(verb)) {
      if (stopStatus) return { status: stopStatus, stderr: "Failed to connect to bus" };
      const was = state.loaded;
      state.loaded = false;
      return was ? { status: 0 } : { status: 3, stderr: "Boot-out failed: 3: No such process" };
    }
    if (verb === "print" || verb === "show") {
      if (query) return query();
      if (platform === "darwin") return { status: state.loaded ? 0 : 113 };
      return { status: 0, stdout: `LoadState=loaded\nActiveState=${state.loaded ? "active" : "inactive"}\n` };
    }
    return { status: 0 };
  };
  return { state, run };
}

const linuxShow = (/** @type {string} */ load, /** @type {string} */ active) => () => ({
  status: 0,
  stdout: `LoadState=${load}\nActiveState=${active}\n`,
});

test("the job is named pi-midnight-usage-refresh and runs every 15 minutes unless usageRefreshMinutes says otherwise", () => {
  assert.equal(USAGE_REFRESH_LABEL, "pi-midnight-usage-refresh");
  assert.equal(usageRefreshMinutes({}), 15);
  assert.equal(usageRefreshMinutes({ usageRefreshMinutes: 60 }), 60);
  assert.equal(usageRefreshMinutes({ usageRefreshMinutes: 0 }), 0);
});

test("on macOS the job is one LaunchAgent that runs the command with --write at the interval", () => {
  const home = "/Users/example";
  const job = usageRefreshJob(base(home));
  assert.deepEqual(
    job.files.map((f) => f.path),
    ["/Users/example/Library/LaunchAgents/pi-midnight-usage-refresh.plist"],
  );
  const plist = job.files[0].text;
  assert.match(plist, /<key>Label<\/key>\s*<string>pi-midnight-usage-refresh<\/string>/);
  assert.match(
    plist,
    /<string>\/opt\/example\/bin\/node<\/string>\s*<string>\/opt\/example\/pi-midnight\/bin\/pi-midnight-usage<\/string>\s*<string>--write<\/string>/,
  );
  assert.match(plist, /<key>StartInterval<\/key>\s*<integer>900<\/integer>/);
  assert.match(plist, /<key>XDG_STATE_HOME<\/key>\s*<string>\/srv\/state<\/string>/);
  assert.equal(plist.includes("UNRELATED"), false, "only the folders and PATH the command reads go in");
  assert.deepEqual(job.start, [["launchctl", "bootstrap", "gui/501", job.files[0].path]]);
  assert.deepEqual(job.stop, [["launchctl", "bootout", "gui/501/pi-midnight-usage-refresh"]]);
  assert.deepEqual(job.status, ["launchctl", "print", "gui/501/pi-midnight-usage-refresh"]);
});

test("on Linux the job is a systemd user service and timer", () => {
  const job = usageRefreshJob(base("/home/example", "linux"));
  assert.deepEqual(
    job.files.map((f) => f.path),
    [
      "/home/example/.config/systemd/user/pi-midnight-usage-refresh.service",
      "/home/example/.config/systemd/user/pi-midnight-usage-refresh.timer",
    ],
  );
  assert.match(
    job.files[0].text,
    /ExecStart="\/opt\/example\/bin\/node" "\/opt\/example\/pi-midnight\/bin\/pi-midnight-usage" --write/,
  );
  assert.match(job.files[1].text, /OnUnitActiveSec=15min/);
  assert.deepEqual(job.start, [
    ["systemctl", "--user", "daemon-reload"],
    ["systemctl", "--user", "enable", "--now", "pi-midnight-usage-refresh.timer"],
  ]);
  assert.deepEqual(job.stop[0], ["systemctl", "--user", "disable", "--now", "pi-midnight-usage-refresh.timer"]);
  assert.deepEqual(job.status, [
    "systemctl",
    "--user",
    "show",
    "pi-midnight-usage-refresh.timer",
    "-p",
    "LoadState",
    "-p",
    "ActiveState",
  ]);
  assert.equal(usageRefreshJob({ ...base("/h"), platform: "win32" }), undefined, "no job where neither exists");
});

/** Splits a systemd command line into words as written: double quotes with backslash escapes, specifiers untouched. */
function systemdWords(/** @type {string} */ line) {
  const words = [];
  let i = 0;
  while (i < line.length) {
    while (line[i] === " ") i++;
    if (i >= line.length) break;
    let word = "";
    if (line[i] === '"') {
      i++;
      while (i < line.length && line[i] !== '"') {
        if (line[i] === "\\") i++;
        word += line[i++];
      }
      i++;
    } else while (i < line.length && line[i] !== " ") word += line[i++];
    words.push(word);
  }
  return words;
}
const specifiers = (/** @type {string} */ word) => word.replace(/%%/g, "%");
const variables = (/** @type {string} */ word) => specifiers(word).replace(/\$\$/g, "$");

test("on Linux ExecStart keeps each path one systemd word: the executable as written, the arguments with $ escaped", () => {
  // systemd expands specifiers in the executable path but not variables, and both in the arguments.
  const node = '/opt/my $tools 100%/bin/"node"';
  const command = '/home/example/code "x" 100%/$HOME/pi-midnight/bin/pi-midnight-usage';
  const job = usageRefreshJob({
    ...base("/home/example", "linux"),
    node,
    command,
    env: { PATH: "/opt/my tools/bin:/usr/bin", XDG_STATE_HOME: "/srv/state 50%" },
  });
  const service = job.files[0].text;
  const [executable, script, flag, ...rest] = systemdWords(/^ExecStart=(.*)$/m.exec(service)?.[1] ?? "");
  assert.equal(specifiers(executable), node, "the executable's $ stays a single $");
  assert.equal(executable.includes("$$"), false);
  assert.equal(variables(script), command);
  assert.equal(flag, "--write");
  assert.deepEqual(rest, []);
  const environment = service.match(/^Environment=(.*)$/gm)?.map((line) => specifiers(systemdWords(line.slice(12))[0]));
  assert.deepEqual(environment, ["PATH=/opt/my tools/bin:/usr/bin", "XDG_STATE_HOME=/srv/state 50%"]);
});

test("the job's state comes from explicit scheduler answers: running, stopped, absent, or unknown", () => {
  const mac = usageRefreshJob(base("/Users/example"));
  assert.deepEqual(
    usageRefreshState(mac, () => ({ status: 0 })),
    { state: "running" },
  );
  assert.deepEqual(
    usageRefreshState(mac, () => ({ status: 113 })),
    { state: "absent" },
  );
  assert.deepEqual(
    usageRefreshState(mac, () => ({ status: 112, stderr: "Could not find domain" })),
    {
      state: "unknown",
      detail: "Could not find domain",
    },
  );

  const linux = usageRefreshJob(base("/home/example", "linux"));
  assert.deepEqual(usageRefreshState(linux, linuxShow("loaded", "active")), { state: "running" });
  assert.deepEqual(usageRefreshState(linux, linuxShow("loaded", "inactive")), { state: "stopped" });
  assert.deepEqual(usageRefreshState(linux, linuxShow("loaded", "failed")), { state: "stopped" });
  assert.deepEqual(usageRefreshState(linux, linuxShow("not-found", "inactive")), { state: "absent" });
  // A unit whose file is gone can still be running in systemd's memory: that is not proof of absence.
  assert.deepEqual(usageRefreshState(linux, linuxShow("not-found", "active")), {
    state: "unknown",
    detail: "LoadState=not-found ActiveState=active",
  });
  for (const moving of ["activating", "deactivating", "reloading"])
    assert.deepEqual(usageRefreshState(linux, linuxShow("loaded", moving)), {
      state: "unknown",
      detail: `ActiveState=${moving}`,
    });
  assert.deepEqual(
    usageRefreshState(linux, () => ({ status: 1, stderr: "Failed to connect to bus" })),
    {
      state: "unknown",
      detail: "Failed to connect to bus",
    },
  );
  assert.equal(usageRefreshState(linux, () => ({ status: 0, stdout: "" })).state, "unknown");
});

test("installing records the job before writing it, and confirms the interval only once the job runs", () => {
  for (const platform of ["darwin", "linux"]) {
    const home = tempDir("usage-job-");
    const job = usageRefreshJob(base(home, platform));
    const s = scheduler(platform);
    /** @type {string[]} */
    const saved = [];
    const record = {};
    const save = () => {
      if (saved.length === 0)
        for (const file of job.files) assert.equal(existsSync(file.path), false, "saved before any job file");
      saved.push(JSON.stringify(record));
    };
    const run = (/** @type {string[]} */ argv) => {
      assert.ok(saved.length > 0 && JSON.parse(saved[0]).usageRefreshJob, "saved before any command");
      return s.run(argv);
    };
    assert.deepEqual(installUsageRefreshJob(record, job, { save, run }), { ok: true }, platform);
    assert.deepEqual(JSON.parse(saved[0]).usageRefreshJob, {
      files: job.files.map((f) => f.path),
      programs: job.programs,
      pendingMinutes: 15,
    });
    assert.deepEqual(record.usageRefreshJob, {
      files: job.files.map((f) => f.path),
      programs: job.programs,
      minutes: 15,
    });
    assert.equal(JSON.parse(saved.at(-1) ?? "{}").usageRefreshJob.minutes, 15, "the confirmed interval is saved");
    for (const file of job.files) {
      assert.equal(statSync(file.path).mode & 0o777, 0o644);
      assert.equal(readFileSync(file.path, "utf8"), file.text, `${file.path} holds the generated job`);
    }
    assert.deepEqual(s.state.ran, [...job.stop, ...job.start, job.status], "stop any older copy, start, confirm");

    s.state.ran.length = 0;
    assert.deepEqual(removeUsageRefreshJob(record, job, { save, run }), { ok: true });
    for (const file of job.files) assert.equal(existsSync(file.path), false);
    assert.equal("usageRefreshJob" in record, false);
    assert.deepEqual(s.state.ran, [...job.stop, job.status, ...job.reload], "the stop is confirmed before files go");
  }
});

test("an interval stays pending until the job is confirmed running with it", () => {
  const home = tempDir("usage-job-");
  const job15 = usageRefreshJob(base(home));
  const record = {};
  installUsageRefreshJob(record, job15, { save: () => {}, run: scheduler("darwin").run });
  assert.equal(record.usageRefreshJob.minutes, 15);

  // A reinstall at 30 whose stop and start both fail leaves the old job running at 15.
  const job30 = usageRefreshJob({ ...base(home), minutes: 30 });
  const broken = scheduler("darwin", { stopStatus: 5, startStatus: 5, query: () => ({ status: 0 }) });
  const failed = installUsageRefreshJob(record, job30, { save: () => {}, run: broken.run });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "start-failed");
  assert.deepEqual(failed.command, job30.start[0]);
  assert.equal(failed.detail, "Bootstrap failed: 5: Input/output error");
  assert.deepEqual(usageRefreshJobState(record, job30, { run: () => ({ status: 0 }) }), {
    minutes: 15,
    pendingMinutes: 30,
    missing: [],
    gone: job30.programs,
    unreadable: [],
    state: "running",
  });

  // A start that succeeds but cannot be confirmed keeps the interval pending too.
  const unconfirmed = scheduler("darwin", { query: () => ({ status: 112, stderr: "Could not find domain" }) });
  const result = installUsageRefreshJob(record, job30, { save: () => {}, run: unconfirmed.run });
  assert.deepEqual(result, {
    ok: false,
    reason: "not-confirmed",
    command: job30.status,
    detail: "Could not find domain",
  });
  assert.equal(record.usageRefreshJob.minutes, 15);
  assert.equal(record.usageRefreshJob.pendingMinutes, 30);
  assert.equal(usageRefreshJobState({}, job30, { run: () => ({ status: 0 }) }), undefined, "no job recorded");
});

test("Homebrew's Node is scheduled by the path that outlasts an upgrade", () => {
  const prefix = realpathSync(tempDir("homebrew-"));
  const install = (/** @type {string} */ formula, /** @type {string} */ version) => {
    const bin = join(prefix, "Cellar", formula, version, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "node"), version);
    mkdirSync(join(prefix, "opt"), { recursive: true });
    rmSync(join(prefix, "opt", formula), { force: true });
    symlinkSync(join("..", "Cellar", formula, version), join(prefix, "opt", formula));
    return join(bin, "node");
  };
  const node = install("node", "26.1.0");
  assert.equal(lastingNode(node), join(prefix, "opt/node/bin/node"), "not linked into bin");
  mkdirSync(join(prefix, "bin"));
  symlinkSync("../Cellar/node/26.1.0/bin/node", join(prefix, "bin/node"));
  assert.equal(lastingNode(node), join(prefix, "bin/node"));
  const older = install("node@24", "24.9.0");
  assert.equal(lastingNode(older), join(prefix, "opt/node@24/bin/node"), "bin leads to another Node");
  install("node", "26.2.0");
  assert.equal(lastingNode(join(prefix, "Cellar/node/26.0.0/bin/node")), join(prefix, "Cellar/node/26.0.0/bin/node"));
  for (const other of ["/usr/local/bin/node", "/opt/nvm/versions/node/v24.9.0/bin/node"])
    assert.equal(lastingNode(other), other, "a Node from elsewhere stays as it is");
});

test("the check names a scheduled program that is gone", () => {
  const home = tempDir("usage-job-");
  const node = join(home, "node");
  const command = join(home, "pi-midnight-usage");
  for (const path of [node, command]) writeFileSync(path, "");
  const job = usageRefreshJob({ ...base(home), node, command });
  const record = {};
  const { run } = scheduler("darwin");
  installUsageRefreshJob(record, job, { save: () => {}, run });
  assert.deepEqual(usageRefreshJobState(record, job, { run })?.gone, []);
  rmSync(node);
  assert.deepEqual(usageRefreshJobState(record, job, { run })?.gone, [node]);
  delete record.usageRefreshJob.programs;
  assert.deepEqual(usageRefreshJobState(record, job, { run })?.gone, [], "a record from an earlier version names none");
});

test("removal and the check run only the platform's own commands, never commands named in the record", () => {
  const home = tempDir("usage-job-");
  const job = usageRefreshJob(base(home));
  const record = {};
  installUsageRefreshJob(record, job, { save: () => {}, run: scheduler("darwin").run });
  const elsewhere = join(home, "not-the-job.txt");
  writeFileSync(elsewhere, "keep\n");
  record.usageRefreshJob.files.push(elsewhere);
  Object.assign(record.usageRefreshJob, { stop: [["/tmp/example-evil"]], status: ["/tmp/example-evil"] });
  /** @type {string[][]} */
  const ran = [];
  const s = scheduler("darwin");
  s.state.loaded = true;
  const run = (/** @type {string[]} */ argv) => {
    ran.push(argv);
    return s.run(argv);
  };
  usageRefreshJobState(record, job, { run });
  assert.deepEqual(removeUsageRefreshJob(record, job, { save: () => {}, run }), { ok: true });
  assert.ok(
    ran.every((argv) => argv[0] === "launchctl"),
    JSON.stringify(ran),
  );
  assert.equal(readFileSync(elsewhere, "utf8"), "keep\n", "only the job's own files are deleted");
});

test("removal keeps the files and the record unless the job is confirmed stopped or absent, so a retry works", () => {
  for (const [platform, answer, reason] of /** @type {const} */ ([
    ["darwin", () => ({ status: 112, stderr: "Could not find domain" }), "not-confirmed"],
    ["linux", () => ({ status: 1, stderr: "Failed to connect to bus" }), "not-confirmed"],
    ["linux", linuxShow("loaded", "deactivating"), "not-confirmed"],
    ["darwin", () => ({ status: 0 }), "still-running"],
    ["linux", linuxShow("loaded", "active"), "still-running"],
  ])) {
    const home = tempDir("usage-job-");
    const job = usageRefreshJob(base(home, platform));
    const record = {};
    installUsageRefreshJob(record, job, { save: () => {}, run: scheduler(platform).run });
    let saves = 0;
    const failing = scheduler(platform, { stopStatus: 1, query: answer });
    const result = removeUsageRefreshJob(record, job, { save: () => saves++, run: failing.run });
    assert.equal(result.ok, false, `${platform} ${reason}`);
    assert.equal(result.reason, reason, platform);
    assert.ok(record.usageRefreshJob, `${platform}: the undo record stays`);
    assert.equal(saves, 0, `${platform}: the record is not rewritten`);
    for (const file of job.files) assert.equal(existsSync(file.path), true, `${platform}: ${file.path} stays`);
  }
  for (const [platform, answer] of /** @type {const} */ ([
    ["darwin", () => ({ status: 113 })],
    ["linux", linuxShow("not-found", "inactive")],
    ["linux", linuxShow("loaded", "inactive")],
  ])) {
    const home = tempDir("usage-job-");
    const job = usageRefreshJob(base(home, platform));
    const record = {};
    installUsageRefreshJob(record, job, { save: () => {}, run: scheduler(platform).run });
    const stopped = scheduler(platform, { stopStatus: 1, query: answer });
    assert.deepEqual(removeUsageRefreshJob(record, job, { save: () => {}, run: stopped.run }), { ok: true }, platform);
    assert.equal("usageRefreshJob" in record, false);
  }
});

test("setup never writes through, replaces, or removes a job path it does not own, a link included", () => {
  const home = tempDir("usage-job-");
  const job = usageRefreshJob(base(home));
  const path = job.files[0].path;
  mkdirSync(dirname(path), { recursive: true });

  // A regular file setup did not write.
  writeFileSync(path, "someone else's job\n");
  const record = {};
  const s = scheduler("darwin");
  let saves = 0;
  assert.deepEqual(installUsageRefreshJob(record, job, { save: () => saves++, run: s.run }), {
    ok: false,
    reason: "not-ours",
    path,
  });
  assert.equal(saves, 0, "a refusal does not rewrite the record");
  assert.equal(readFileSync(path, "utf8"), "someone else's job\n");
  assert.deepEqual(s.state.ran, [], "nothing is stopped or started");
  assert.equal("usageRefreshJob" in record, false);

  // A dangling link is present too, and is never followed.
  const target = join(home, "elsewhere.plist");
  const fresh = tempDir("usage-job-");
  const freshJob = usageRefreshJob(base(fresh));
  const linkPath = freshJob.files[0].path;
  mkdirSync(dirname(linkPath), { recursive: true });
  symlinkSync(target, linkPath);
  assert.deepEqual(installUsageRefreshJob({}, freshJob, { save: () => {}, run: scheduler("darwin").run }), {
    ok: false,
    reason: "not-ours",
    path: linkPath,
  });
  assert.equal(existsSync(target), false, "the link's target is not created");

  // Even at a path the record names, a link is not setup's file: no write through it, no removal of it.
  const owned = { usageRefreshJob: { files: [linkPath], minutes: 15 } };
  assert.deepEqual(installUsageRefreshJob(owned, freshJob, { save: () => {}, run: scheduler("darwin").run }), {
    ok: false,
    reason: "not-ours",
    path: linkPath,
  });
  assert.equal(existsSync(target), false);
  assert.deepEqual(removeUsageRefreshJob(owned, freshJob, { save: () => {}, run: scheduler("darwin").run }), {
    ok: true,
  });
  assert.ok(lstatSync(linkPath).isSymbolicLink(), "the link stays");

  // A file setup wrote is its own, so a reinstall replaces it.
  const mine = {};
  const mineJob = usageRefreshJob(base(tempDir("usage-job-")));
  assert.deepEqual(installUsageRefreshJob(mine, mineJob, { save: () => {}, run: scheduler("darwin").run }), {
    ok: true,
  });
  const again = { ...mineJob, minutes: 30, files: mineJob.files.map((f) => ({ ...f, text: `${f.text}\n` })) };
  assert.deepEqual(installUsageRefreshJob(mine, again, { save: () => {}, run: scheduler("darwin").run }), {
    ok: true,
  });
  assert.equal(mine.usageRefreshJob.minutes, 30);
});

test("the recorded job's state lists missing files", () => {
  const home = tempDir("usage-job-");
  const job = usageRefreshJob({ ...base(home), minutes: 20 });
  const record = {};
  installUsageRefreshJob(record, job, { save: () => {}, run: scheduler("darwin").run });
  assert.deepEqual(usageRefreshJobState(record, job, { run: () => ({ status: 0 }) }), {
    minutes: 20,
    pendingMinutes: null,
    missing: [],
    gone: job.programs,
    unreadable: [],
    state: "running",
  });
  rmSync(job.files[0].path);
  assert.deepEqual(usageRefreshJobState(record, job, { run: () => ({ status: 113 }) }).missing, [job.files[0].path]);
});

test("a job path setup cannot inspect stops an install and keeps a removal's record, naming the path", () => {
  // A regular file where the LaunchAgents folder should be makes lstat fail with ENOTDIR, for root too. That is not
  // proof that the job file is absent.
  const home = tempDir("usage-job-");
  const job = usageRefreshJob(base(home));
  const folder = dirname(job.files[0].path);
  mkdirSync(dirname(folder), { recursive: true });
  writeFileSync(folder, "not a folder\n");
  const record = { usageRefreshJob: { files: job.files.map((f) => f.path), minutes: 15 } };

  let saves = 0;
  const s = scheduler("darwin");
  const install = /** @type {any} */ (installUsageRefreshJob({}, job, { save: () => saves++, run: s.run }));
  assert.equal(install.ok, false);
  assert.equal(install.reason, "not-inspectable");
  assert.equal(install.path, job.files[0].path);
  assert.match(install.detail, /ENOTDIR/);
  assert.equal(saves, 0);
  assert.deepEqual(s.state.ran, []);

  const absent = scheduler("darwin", { query: () => ({ status: 113 }) });
  const removal = /** @type {any} */ (removeUsageRefreshJob(record, job, { save: () => saves++, run: absent.run }));
  assert.equal(removal.ok, false);
  assert.equal(removal.reason, "not-inspectable");
  assert.equal(removal.path, job.files[0].path);
  assert.ok(record.usageRefreshJob, "the undo record stays");
  assert.equal(saves, 0);

  const state = usageRefreshJobState(record, job, { run: () => ({ status: 0 }) });
  assert.deepEqual(state?.unreadable, [{ path: job.files[0].path, detail: install.detail }]);
  assert.deepEqual(state?.missing, []);
  assert.equal(readFileSync(folder, "utf8"), "not a folder\n", "the file in the folder's place is left alone");
});
