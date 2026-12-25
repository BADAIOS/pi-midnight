// The scheduled refresh of the ChatGPT usage file: a LaunchAgent on macOS, or a systemd user timer on Linux, that runs
// `pi-midnight-usage --write` every usageRefreshMinutes minutes. Setup asks before it installs the job, records it in
// pi-midnight.install.json first, and --uninstall removes it.
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const USAGE_REFRESH_LABEL = "pi-midnight-usage-refresh";
export const DEFAULT_REFRESH_MINUTES = 15;
/** The environment the command reads: where Pi's settings, the state folder, and the cache live, and PATH. */
const PASSED_ENV = ["PATH", "PI_CODING_AGENT_DIR", "XDG_STATE_HOME", "XDG_CACHE_HOME"];

/** The interval from pi-midnight.json, in minutes. 0 means no scheduled refresh. @param {any} settings */
export function usageRefreshMinutes(settings = {}) {
  return Number.isInteger(settings.usageRefreshMinutes) && settings.usageRefreshMinutes >= 0
    ? settings.usageRefreshMinutes
    : DEFAULT_REFRESH_MINUTES;
}

/**
 * The path to schedule for the Node at `path`. Homebrew keeps each version in a folder of its own and deletes the old one
 * after an upgrade, so its Node is scheduled by the link that Homebrew moves to the new version, when that link leads
 * to the same Node now.
 * @param {string} path
 */
export function lastingNode(path) {
  const [, prefix, formula] = /^(.*)\/Cellar\/(node(?:@[^/]+)?)\/[^/]+\/bin\/node$/.exec(path) ?? [];
  if (!formula || !existsSync(path)) return path;
  const links = [join(prefix, "bin", "node"), join(prefix, "opt", formula, "bin", "node")];
  return links.find((link) => existsSync(link) && realpathSync(link) === realpathSync(path)) ?? path;
}

const xml = (/** @type {string} */ text) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Quoted for systemd, with backslashes and quotes escaped and `%%` for a percent sign, so no specifier expands. */
const systemdQuoted = (/** @type {string} */ text) =>
  `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
/**
 * The executable in `ExecStart=`. systemd expands specifiers in it but not variables, so a `$` stays as written.
 */
const systemdExecutable = systemdQuoted;
/** An argument in `ExecStart=`, where systemd also expands variables, so a `$` is written `$$`. */
const systemdArgument = (/** @type {string} */ text) => systemdQuoted(text.replace(/\$/g, "$$$$"));
/** One `Environment=` assignment. systemd expands specifiers there but not variables. */
const systemdAssignment = systemdQuoted;

/**
 * The job for this computer: the files to write, the commands that start it, the commands that stop it, on Linux the
 * command that makes systemd forget removed files, and the query that asks for its state. Every command is built here
 * from the platform and the fixed label, never read from a record. Undefined where neither launchd nor systemd applies.
 * @param {{ platform: string, home: string, uid: number, node: string, command: string, minutes: number,
 *   env: Record<string, string | undefined> }} options
 */
export function usageRefreshJob({ platform, home, uid, node, command, minutes, env }) {
  const passed = PASSED_ENV.filter((key) => env[key]).map((key) => [key, /** @type {string} */ (env[key])]);
  if (platform === "darwin") {
    const path = join(home, "Library", "LaunchAgents", `${USAGE_REFRESH_LABEL}.plist`);
    const variables = passed.map(([key, value]) => `    <key>${xml(key)}</key>\n    <string>${xml(value)}</string>`);
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${USAGE_REFRESH_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(node)}</string>
    <string>${xml(command)}</string>
    <string>--write</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${variables.join("\n")}
  </dict>
  <key>StartInterval</key>
  <integer>${minutes * 60}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
</dict>
</plist>
`;
    return {
      files: [{ path, text }],
      start: [["launchctl", "bootstrap", `gui/${uid}`, path]],
      stop: [["launchctl", "bootout", `gui/${uid}/${USAGE_REFRESH_LABEL}`]],
      reload: [],
      status: ["launchctl", "print", `gui/${uid}/${USAGE_REFRESH_LABEL}`],
      platform,
      minutes,
      programs: [node, command],
    };
  }
  if (platform === "linux") {
    const folder = join(home, ".config", "systemd", "user");
    const environment = passed.map(([key, value]) => `Environment=${systemdAssignment(`${key}=${value}`)}`);
    const service = `[Unit]
Description=Refresh pi-midnight's ChatGPT usage file

[Service]
Type=oneshot
${environment.join("\n")}
ExecStart=${systemdExecutable(node)} ${systemdArgument(command)} --write
`;
    const timer = `[Unit]
Description=Refresh pi-midnight's ChatGPT usage file every ${minutes} minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=${minutes}min

[Install]
WantedBy=timers.target
`;
    return {
      files: [
        { path: join(folder, `${USAGE_REFRESH_LABEL}.service`), text: service },
        { path: join(folder, `${USAGE_REFRESH_LABEL}.timer`), text: timer },
      ],
      start: [
        ["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", `${USAGE_REFRESH_LABEL}.timer`],
      ],
      stop: [["systemctl", "--user", "disable", "--now", `${USAGE_REFRESH_LABEL}.timer`]],
      reload: [["systemctl", "--user", "daemon-reload"]],
      status: ["systemctl", "--user", "show", `${USAGE_REFRESH_LABEL}.timer`, "-p", "LoadState", "-p", "ActiveState"],
      platform,
      minutes,
      programs: [node, command],
    };
  }
  return undefined;
}

/**
 * @typedef {{ status: number | null, stdout?: string, stderr?: string }} RunResult
 * @typedef {{ save: () => void, run: (argv: string[]) => RunResult }} JobHooks
 * @typedef {NonNullable<ReturnType<typeof usageRefreshJob>>} Job
 * @typedef {{ state: "running" | "stopped" | "absent" | "unknown", detail?: string }} JobState
 * @typedef {{ ok: true } | { ok: false, reason: "not-ours", path: string }
 *   | { ok: false, reason: "not-inspectable", path: string, detail: string }
 *   | { ok: false, reason: "start-failed" | "not-confirmed", command: string[], detail: string }
 *   | { ok: false, reason: "still-running", command: string[] | null, detail: string | null }
 *   | { ok: false, reason: "files-not-removed", detail: string }} JobResult
 */

const detailOf = (/** @type {RunResult} */ result) => String(result.stderr ?? "").trim() || `exit ${result.status}`;

/** The systemd states in which a timer neither runs nor is changing. */
const SYSTEMD_STOPPED = new Set(["inactive", "failed"]);

/**
 * The job's state from the scheduler's own answer. On macOS, `running` means launchd has it loaded, and `absent` that
 * launchd has no such service (exit 113). On Linux, `running` means the timer is active, `stopped` that it is loaded
 * and inactive or failed, and `absent` that systemd has no such unit. A query that fails, or a timer that is starting,
 * stopping, or reloading, is `unknown`.
 * @param {Job} job @param {JobHooks["run"]} run
 * @returns {JobState}
 */
export function usageRefreshState(job, run) {
  const result = run(job.status);
  if (job.platform === "darwin") {
    if (result.status === 0) return { state: "running" };
    if (result.status === 113) return { state: "absent" };
    return { state: "unknown", detail: detailOf(result) };
  }
  if (result.status !== 0) return { state: "unknown", detail: detailOf(result) };
  const fields = Object.fromEntries(
    String(result.stdout ?? "")
      .split("\n")
      .map((line) => line.trim().split("="))
      .filter((pair) => pair.length === 2),
  );
  // A unit whose file is gone can still run in systemd's memory, so not-found proves absence only when inactive too.
  if (fields.LoadState === "not-found" && fields.ActiveState === "inactive") return { state: "absent" };
  if (fields.LoadState === "not-found")
    return { state: "unknown", detail: `LoadState=not-found ActiveState=${fields.ActiveState ?? "unreported"}` };
  if (fields.LoadState === "loaded" && fields.ActiveState === "active") return { state: "running" };
  if (fields.LoadState === "loaded" && SYSTEMD_STOPPED.has(fields.ActiveState)) return { state: "stopped" };
  return {
    state: "unknown",
    detail: fields.ActiveState ? `ActiveState=${fields.ActiveState}` : String(result.stdout ?? "").trim() || "no state",
  };
}

/**
 * What is at `path`, a link that points nowhere included: `missing` only when lstat reports ENOENT. Any other lstat
 * error, such as a folder setup cannot search, is `error`, since it proves neither that a file is there nor that none is.
 * @param {string} path
 * @returns {{ status: "missing" } | { status: "present", stat: import("node:fs").Stats } | { status: "error", detail: string }}
 */
function inspect(path) {
  try {
    return { status: "present", stat: lstatSync(path) };
  } catch (error) {
    const failure = /** @type {NodeJS.ErrnoException} */ (error);
    if (failure.code === "ENOENT") return { status: "missing" };
    return { status: "error", detail: failure.message };
  }
}

/**
 * Installs the job. Setup writes only regular files it owns: when anything is at a job file's path that the record does
 * not name as setup's, or a link is there, the install stops before changing anything and names it. Otherwise the
 * record names the job's files and the requested interval as pending, and is saved before anything is written, so an
 * interrupted install is still undone. An older copy is stopped first, so a changed interval takes effect. The interval
 * becomes the confirmed one only when the scheduler then reports the job running.
 * @param {any} record @param {Job} job @param {JobHooks} hooks
 * @returns {JobResult}
 */
export function installUsageRefreshJob(record, job, { save, run }) {
  const owned = new Set(record.usageRefreshJob?.files ?? []);
  for (const file of job.files) {
    const found = inspect(file.path);
    if (found.status === "error")
      return { ok: false, reason: "not-inspectable", path: file.path, detail: found.detail };
    if (found.status === "present" && (!owned.has(file.path) || !found.stat.isFile()))
      return { ok: false, reason: "not-ours", path: file.path };
  }
  const confirmed = record.usageRefreshJob?.minutes;
  record.usageRefreshJob = {
    files: job.files.map((f) => f.path),
    programs: job.programs,
    ...(Number.isInteger(confirmed) ? { minutes: confirmed } : {}),
    pendingMinutes: job.minutes,
  };
  save();
  for (const argv of job.stop) run(argv);
  for (const file of job.files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.text, { mode: 0o644 });
  }
  for (const argv of job.start) {
    const result = run(argv);
    if (result.status !== 0) return { ok: false, reason: "start-failed", command: argv, detail: detailOf(result) };
  }
  const { state, detail } = usageRefreshState(job, run);
  if (state !== "running")
    return { ok: false, reason: "not-confirmed", command: job.status, detail: detail ?? `the job is ${state}` };
  record.usageRefreshJob = { files: record.usageRefreshJob.files, programs: job.programs, minutes: job.minutes };
  save();
  return { ok: true };
}

/**
 * The recorded job as the scheduler reports it now: the confirmed interval, a requested one not yet confirmed, the
 * job files that are missing, the programs it runs that are gone, the files setup cannot inspect, and its state.
 * Undefined when setup installed no job.
 * @param {any} record @param {Job} job @param {Pick<JobHooks, "run">} hooks
 * @returns {({ minutes: number | null, pendingMinutes: number | null, missing: string[], gone: string[],
 *   unreadable: { path: string, detail: string }[] } & JobState) | undefined}
 */
export function usageRefreshJobState(record, job, { run }) {
  const recorded = record.usageRefreshJob;
  if (!recorded) return undefined;
  const listed = new Set(recorded.files ?? []);
  /** @type {string[]} */
  const missing = [];
  /** @type {{ path: string, detail: string }[]} */
  const unreadable = [];
  for (const { path } of job.files) {
    if (!listed.has(path)) continue;
    const found = inspect(path);
    if (found.status === "error") unreadable.push({ path, detail: found.detail });
    else if (found.status === "missing" || !found.stat.isFile()) missing.push(path);
  }
  return {
    minutes: Number.isInteger(recorded.minutes) ? recorded.minutes : null,
    pendingMinutes: Number.isInteger(recorded.pendingMinutes) ? recorded.pendingMinutes : null,
    missing,
    gone: (recorded.programs ?? []).filter((/** @type {string} */ path) => !existsSync(path)),
    unreadable,
    ...usageRefreshState(job, run),
  };
}

/**
 * Removes the recorded job: stops it, confirms it stopped or absent, deletes the job files the record names that are
 * still setup's regular files, and clears the record. Only this computer's own job files and commands are used; the
 * record adds none. When the job still runs, its state is unknown, or a job file cannot be inspected, the files and the
 * record stay, so a later run can try again. On Linux the commands reach the timer: a refresh it already started may
 * finish. Nothing recorded means nothing to do.
 * @param {any} record @param {Job} job @param {JobHooks} hooks
 * @returns {JobResult}
 */
export function removeUsageRefreshJob(record, job, { save, run }) {
  const recorded = record.usageRefreshJob;
  if (!recorded) return { ok: true };
  /** @type {{ argv: string[], result: RunResult } | undefined} */
  let failedStop;
  for (const argv of job.stop) {
    const result = run(argv);
    if (result.status !== 0 && !failedStop) failedStop = { argv, result };
  }
  const { state, detail } = usageRefreshState(job, run);
  if (state === "running")
    return {
      ok: false,
      reason: "still-running",
      command: failedStop?.argv ?? null,
      detail: failedStop ? detailOf(failedStop.result) : null,
    };
  if (state === "unknown") return { ok: false, reason: "not-confirmed", command: job.status, detail: detail ?? "" };
  const listed = new Set(recorded.files ?? []);
  /** @type {string[]} */
  const ours = [];
  for (const { path } of job.files) {
    if (!listed.has(path)) continue;
    const found = inspect(path);
    if (found.status === "error") return { ok: false, reason: "not-inspectable", path, detail: found.detail };
    if (found.status === "present" && found.stat.isFile()) ours.push(path);
  }
  try {
    for (const path of ours) rmSync(path);
  } catch (error) {
    return { ok: false, reason: "files-not-removed", detail: error instanceof Error ? error.message : String(error) };
  }
  for (const argv of job.reload) run(argv);
  delete record.usageRefreshJob;
  save();
  return { ok: true };
}
