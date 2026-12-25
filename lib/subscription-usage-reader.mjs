// Shared subscription usage reader, version 1.2.1. Packages that read subscription usage copy this file unchanged;
// subscription-usage-reader.json beside it records its version and sha256. It imports only Node, so a copy works
// alone. Each copy reads on its own; copies that share the cache and lock folders (defaultCacheDir, defaultLockDir)
// read each source key at most once per five minutes whichever package asks. Copies of versions that compute different
// source keys lock different keys, so during an update each can start a helper once in the same window. identify,
// below, holds the rules for the
// source key, the binding and the proof. Change the file only in pi-midnight: raise the version here, then run
// script/marks-digest --write.
//
// Subscription usage readers. They never read another app's login files.
//   Grok     uses Pi's own xAI sign-in and reads xAI's billing and settings endpoints.
//   ChatGPT  for a model on either of Pi's ChatGPT sign-ins ("OpenAI", provider openai, or "OpenAI Codex
//            (legacy)", provider openai-codex), in this order: the Codex command-line program when one is on
//            PATH and answers (the Codex program reader below); else Pi's OpenAI Codex (legacy) sign-in, when Pi has it,
//            which reads ChatGPT's usage endpoint; else no figures.
// The readers only read. They make no model calls, no logins, and no account changes. Each reader
// publishes a snapshot with length-limited text on Pi's event bus, stamped with the provider and model it
// was read for.
//
// A provider request, below, is one HTTPS request to xAI or ChatGPT for usage figures. The account binding
// is a fingerprint of the account, or of the sign-in, that a reading belongs to.
//
// Credentials come only from Pi's public ModelRegistry (isUsingOAuth, getProviderAuth, and
// getApiKeyAndHeaders). Tokens and the provider's error text never reach a snapshot, the cache, or a log.
//
// ChatGPT usage from the Codex command-line program, for a model on either of Pi's OpenAI sign-ins. It is read before
// Pi's "OpenAI Codex (legacy)" sign-in. The program answers for its own sign-in; this reader handles no token, opens
// none of the program's files, and sends the program only the three protocol lines below.
//
//   codex app-server      started from the first executable `codex` in PATH's absolute folders; empty and relative
//                         entries are skipped, so this can differ from a shell's choice
//   -> initialize         with this package's name, then wait for the answer to id 1
//   -> initialized        then account/rateLimits/read, and wait for the answer to id 2
//   end the helper        a line on the keeper's control pipe, then closing that pipe; the keeper's part is to send
//                         TERM and then KILL to its process group
//
// The helper runs in the background under a small keeper: a /bin/sh that starts it and leads their process group. This
// process never signals a process group; the keeper signals only its own. When the reading has an outcome (an answer,
// an error answer, the helper's exit with stdout ended and no answer, no answer after CODEX_PROGRAM_TIMEOUT_MS, or an
// abort), the reader requests shutdown by writing a line to the control pipe, and the keeper's part is to send TERM to
// its group. The reader closes the pipe once the keeper reports that the helper has exited, or KILL_GRACE_MS after the
// request, and the keeper's part is then to send KILL to its group, itself included. When this process ends by any
// means, the pipe closes too.
// So CODEX_PROGRAM_TIMEOUT_MS plus KILL_GRACE_MS is the nominal deadline for closing the control pipe, not a bound on
// how long the helper runs. The reading settles when the reader sees the keeper exit, or KILL_GRACE_MS after closing
// the pipe if it does not; then the keeper may not yet have sent SIGKILL. Sending SIGKILL does not confirm that the
// processes have stopped: a member can still run briefly before the signal takes effect, and the reader never confirms
// that it has. A process that leaves the group, by starting a session of its own, is out of reach.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

/**
 * How long the reader waits for the helper's answer before it requests shutdown. With KILL_GRACE_MS, the nominal
 * deadline for closing the keeper's control pipe, not a bound on how long the helper runs.
 */
export const CODEX_PROGRAM_TIMEOUT_MS = 10_000;
/**
 * How long the reader waits after requesting shutdown before it closes the control pipe, and after closing the pipe
 * before it settles without seeing the keeper exit.
 */
export const KILL_GRACE_MS = 1_000;
/** How long a PATH lookup is reused, so the model line's checks do not search PATH each time. */
const FIND_REUSE_MS = 30_000;
const OUTPUT_LIMIT = 262_144;
const CLIENT_INFO = Object.freeze({
  name: "subscription-usage-reader",
  title: "subscription-usage-reader",
  version: "1",
});

/** The first executable file named `codex` in PATH's absolute folders, or undefined. */
export function locateCodexProgram(path = process.env.PATH ?? "") {
  for (const folder of path.split(delimiter)) {
    if (!folder || !isAbsolute(folder)) continue;
    const candidate = join(folder, "codex");
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* not here */
    }
  }
  return undefined;
}

/** @type {{ path: string | undefined, at: number, value: string | undefined }} */
let found = { path: undefined, at: -Infinity, value: undefined };

/** locateCodexProgram for the current PATH, reused for FIND_REUSE_MS while PATH is unchanged. */
export function findCodexProgram() {
  const path = process.env.PATH ?? "";
  const instant = Date.now();
  if (found.path !== path || !(instant - found.at < FIND_REUSE_MS) || instant < found.at)
    found = { path, at: instant, value: locateCodexProgram(path) };
  return found.value;
}

/** The account binding for readings from the program at `command`: its path, never the person's account. */
export function codexProgramBinding(command) {
  return createHash("sha256").update("chatgpt\0codex-program\0").update(String(command)).digest("hex");
}

// The keeper. It gets the helper's input and output, starts `"$1" app-server` with them, then ignores TERM, so TERM to
// the group reaches the helper and its children but not the keeper. A line on fd 3 sends TERM to the group, and the end
// of fd 3 sends KILL. When the helper exits, the keeper writes one byte on fd 4.
const KEEPER = `exec 5<&0
"$1" app-server <&5 5<&- 3<&- 4>&- &
helper=$!
exec 5<&- 0</dev/null >/dev/null
trap '' TERM
{ while read -r _ <&3; do kill -TERM 0; done; kill -KILL 0; } 4>&- &
wait "$helper"
printf x >&4
exec 4>&-
wait`;

/** Why the program's error answer means its sign-in does not work, or undefined for any other error. */
function signInProblem(error) {
  const text = typeof error?.message === "string" ? error.message : "";
  if (/\b401 Unauthorized\b/.test(text)) return CODEX_SIGN_IN_EXPIRED;
  return /\bauthentication required\b/i.test(text) ? CODEX_SIGN_IN_MISSING : undefined;
}

/**
 * Runs the Codex program's rate-limit request and resolves with the answer's `result` object, after the helper has
 * exited. Rejects with a fixed message on an error answer, no answer in time, a missing program, or an abort; the
 * program's own text never reaches the message. When the answer says the program's sign-in does not work, the error's
 * `reason` is CODEX_SIGN_IN_EXPIRED or CODEX_SIGN_IN_MISSING.
 *
 * @param {{ command: string, signal?: AbortSignal, timeout?: number, grace?: number }} options
 */
export function readCodexProgram({ command, signal, timeout = CODEX_PROGRAM_TIMEOUT_MS, grace = KILL_GRACE_MS }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted || typeof command !== "string" || !command) {
      reject(new Error("Codex program reading unavailable"));
      return;
    }
    let child;
    try {
      // The keeper leads a process group of its own, so ending the group also ends anything the helper started.
      // The current folder is the one that Pi is opened in, and must not choose what Codex starts or reads. A relative or
      // an empty entry on PATH names it too, and npm's Codex looks for Node on PATH.
      const folders = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute);
      child = spawn("/bin/sh", ["-c", KEEPER, "subscription-usage-reader", command], {
        cwd: "/",
        env: { ...process.env, PATH: folders.join(delimiter) || "/usr/bin:/bin" },
        stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"],
        detached: true,
      });
    } catch {
      reject(new Error("Codex program reading unavailable"));
      return;
    }
    const control = child.stdio[3];
    const report = child.stdio[4];
    let outcome;
    let helperExited = false;
    let keeperExited = false;
    let closed = false;
    let graceTimer;
    let settled = false;
    // The end of the control pipe makes the keeper send KILL to the group; the reading settles when the keeper has
    // ended, or a grace later if it has not.
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(graceTimer);
      try {
        control.end();
      } catch {
        /* already closed */
      }
      if (keeperExited) return settle();
      graceTimer = setTimeout(settle, grace);
    };
    const finish = (value) => {
      if (outcome) return;
      outcome = value;
      clearTimeout(deadline);
      signal?.removeEventListener("abort", onAbort);
      try {
        child.stdin.end();
      } catch {
        /* already closed */
      }
      // A keeper that never started has no group to end.
      if (child.pid === undefined || keeperExited) return settle();
      try {
        control.write("end\n");
      } catch {
        /* the keeper is gone; its exit settles the reading */
      }
      if (helperExited) return close();
      graceTimer = setTimeout(close, grace);
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      for (const stream of [control, report]) stream?.destroy();
      if (outcome.ok) resolve(outcome.result);
      else
        reject(
          Object.assign(new Error("Codex program reading unavailable"), outcome.reason && { reason: outcome.reason }),
        );
    };
    const fail = (reason) => finish({ ok: false, reason: typeof reason === "string" ? reason : undefined });
    const onAbort = () => fail();
    const deadline = setTimeout(fail, timeout);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", fail);
    child.on("exit", () => {
      keeperExited = true;
      // A keeper that has ended can end nothing more, so the reading settles.
      if (!outcome) fail();
      else settle();
    });
    control?.on("error", () => {
      /* the keeper has ended; its exit settles the reading */
    });
    report?.on("error", () => {
      /* the same */
    });
    // The exit report and the helper's output come on separate pipes, so the report can arrive while an answer the
    // helper wrote before it exited is still in its output. The exit counts as no answer only once that output has
    // ended; the deadline still bounds the wait.
    let outputEnded = false;
    child.stdout.on("end", () => {
      outputEnded = true;
      if (helperExited && !outcome) fail();
    });
    report?.on("data", () => {
      helperExited = true;
      if (outcome) close();
      else if (outputEnded) fail();
    });
    child.stdin.on("error", () => {
      /* the helper closed its input; the exit or the deadline decides */
    });
    const send = (message) => {
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      } catch {
        fail();
      }
    };
    let buffered = "";
    let received = 0;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (outcome) return;
      received += chunk.length;
      if (received > OUTPUT_LIMIT) return fail();
      buffered += chunk;
      let end = buffered.indexOf("\n");
      while (end >= 0 && !outcome) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        answer(line);
        end = buffered.indexOf("\n");
      }
    });
    const answer = (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return; // a line that is not JSON, such as a notice the program prints first
      }
      if (!message || typeof message !== "object" || Array.isArray(message)) return;
      if (message.id === 1) {
        if ("error" in message || !("result" in message)) return fail();
        send({ method: "initialized" });
        send({ method: "account/rateLimits/read", id: 2 });
      } else if (message.id === 2) {
        const result = message.result;
        if ("error" in message) return fail(signInProblem(message.error));
        if (!result || typeof result !== "object" || Array.isArray(result)) return fail();
        finish({ ok: true, result });
      }
    };
    send({ method: "initialize", id: 1, params: { clientInfo: CLIENT_INFO } });
  });
}

const programResetIso = (seconds) =>
  Number.isFinite(seconds) && seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000).toISOString() : null;

const programText = (value) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .trim()
        .slice(0, 128)
    : "";

/**
 * The program's rate-limit answer as the same snapshot the token reader makes: one row per reported window, a
 * 5-hour or weekly window as an allowance row, any other length as an unclassified row, and the plan name. It reads
 * `rateLimits`, or `rateLimitsByLimitId.codex` when that is missing. Throws when no window has a figure.
 */
export function normalizeCodexProgramQuota(result, provider, now = Date.now()) {
  const limits =
    result?.rateLimits && typeof result.rateLimits === "object"
      ? result.rateLimits
      : result?.rateLimitsByLimitId?.codex && typeof result.rateLimitsByLimitId.codex === "object"
        ? result.rateLimitsByLimitId.codex
        : undefined;
  const rows = [];
  for (const id of ["primary", "secondary"]) {
    const window = limits?.[id];
    if (!window || typeof window !== "object") continue;
    const used = window.usedPercent;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) continue;
    const minutes =
      Number.isFinite(window.windowDurationMins) && window.windowDurationMins > 0
        ? Math.round(window.windowDurationMins)
        : null;
    const resetAt = programResetIso(window.resetsAt);
    const label = minutes === 10080 ? "Weekly" : minutes === 300 ? "5 hours" : undefined;
    rows.push({
      id,
      group: "ChatGPT",
      label: label ?? "Reported window",
      kind: label ? "allowance" : "unclassified",
      usedPercent: used,
      exhausted: used === 100,
      resetAt,
      resetState: resetAt ? "known" : window.resetsAt == null ? "unreported" : "invalid",
      windowMinutes: minutes,
    });
  }
  if (!rows.length) throw new Error("ChatGPT usage is unavailable or invalid");
  const value = {
    schema: "subscription-usage.v1",
    provider,
    status: "available",
    observedAt: now,
    modelMappingReported: false,
    scopeComplete: false,
    rows,
  };
  const plan = programText(limits?.planType);
  if (plan) value.plan = plan;
  return value;
}

// ---------- Subscription usage readings

/** The providers whose subscription usage this package reads, through Pi's own sign-in. */
export const READ_PROVIDERS = Object.freeze(["xai", "openai-codex", "openai"]);

export const QUOTA_EVENT = "subscription-usage";
export const QUOTA_REQUEST = "subscription-usage-request";
export const SCHEMA = "subscription-usage.v1";
/** Marks a reading this package took through Pi's own sign-in, so the model line can ignore it once that sign-in is gone. */
export const PI_SIGN_IN_SOURCE = "pi-sign-in";
/** How often an active session checks the shared cache. Provider requests are rarer (READ_WINDOW_MS). */
export const TICK_MS = 30_000;
/** One usage reading per source key per five minutes, across every process that shares the cache and lock folders.
 * identify describes the source key. A reading
 * is one provider request, two for xAI, which reports billing and settings separately, or one Codex helper. */
export const READ_WINDOW_MS = 300_000;
export const STALE_MS = 300_000;
export const BUSY = Object.freeze({ busy: true });
/** A reading's `reason` when ChatGPT refused the Codex program's sign-in, which expires. */
export const CODEX_SIGN_IN_EXPIRED = "Codex's ChatGPT sign-in has expired";
/** A reading's `reason` when the Codex program has no ChatGPT sign-in. */
export const CODEX_SIGN_IN_MISSING = "Codex has no ChatGPT sign-in";
const XAI_BILLING = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const XAI_SETTINGS = "https://cli-chat-proxy.grok.com/v1/settings";
const CHATGPT_USAGE = "https://chatgpt.com/backend-api/wham/usage";
const CHATGPT_SIGN_IN = "openai-codex";
const PACKET_LIMIT = 65_536;
const STREAM_LIMIT = 262_144;
const CACHE_FIELDS = [
  "schema",
  "provider",
  "status",
  "observedAt",
  "rows",
  "plan",
  "includedAllowanceExhausted",
  "scopeComplete",
  "ordinaryUsageAllowed",
  "creditsReported",
  "modelMappingReported",
  "reason",
  "sourceAccount",
  "accountProven",
];

// ---------- Display values, with control characters removed and a length limit

export function displayText(value, fallback = "") {
  if (typeof value !== "string") return fallback;
  return (
    value
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .trim()
      .slice(0, 128) || fallback
  );
}

function percentage(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)
    throw new Error("Native quota percentage is unavailable or invalid");
  return value;
}

/** A reset time as ISO text, and whether it was known, unreported, or invalid. The input is seconds or ISO text. */
export function resetTime(value) {
  if (value == null) return [null, "unreported"];
  let ms;
  if (typeof value === "number") ms = Number.isFinite(value) && value >= 0 ? value * 1000 : NaN;
  else if (typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value)) ms = Date.parse(value);
  else ms = NaN;
  if (!Number.isFinite(ms)) return [null, "invalid"];
  try {
    return [new Date(ms).toISOString(), "known"];
  } catch {
    return [null, "invalid"];
  }
}

export function quotaRow(id, group, label, kind, used, reset, minutes = null) {
  const usedPercent = percentage(used);
  const [resetAt, resetState] = resetTime(reset);
  return {
    id: displayText(id, "unlabeled"),
    group: displayText(group, "Unlabeled native group"),
    label: displayText(label, "Unlabeled native window"),
    kind,
    usedPercent,
    exhausted: usedPercent === 100,
    resetAt,
    resetState,
    windowMinutes: minutes,
  };
}

/**
 * A Grok period boundary as ISO text with milliseconds, or null when it cannot be read. It accepts two
 * documented forms. One is RFC 3339 text with 0 to 9 fraction digits and "Z" or a numeric offset. The
 * other is the protobuf JSON object form { seconds, nanos }. Digits past milliseconds are dropped.
 */
export function xaiPeriodTime(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const seconds =
      typeof value.seconds === "string" && /^\d{1,12}$/.test(value.seconds) ? Number(value.seconds) : value.seconds;
    const nanos = value.nanos ?? 0;
    if (!Number.isInteger(seconds) || seconds < 0 || !Number.isInteger(nanos) || nanos < 0 || nanos > 999_999_999)
      return null;
    // A seconds value past JavaScript's date range is unreadable. It does not throw.
    const date = new Date(seconds * 1000 + Math.floor(nanos / 1e6));
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/i.exec(value);
  if (!match) return null;
  const [, y, mo, d, h, mi, sec, fraction = "", zone] = match;
  const ms = fraction.padEnd(3, "0").slice(0, 3);
  const parsed = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec}.${ms}${zone.toUpperCase()}`);
  if (!Number.isFinite(parsed)) return null;
  // Reject impossible calendar values that Date would roll over (Feb 30, 25:00).
  const offset =
    zone.toUpperCase() === "Z"
      ? 0
      : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)));
  const local = new Date(parsed + offset * 60_000);
  if (
    local.getUTCFullYear() !== Number(y) ||
    local.getUTCMonth() + 1 !== Number(mo) ||
    local.getUTCDate() !== Number(d) ||
    local.getUTCHours() !== Number(h) ||
    local.getUTCMinutes() !== Number(mi)
  )
    return null;
  return new Date(parsed).toISOString();
}

/**
 * Grok's own credit meter. It becomes a weekly allowance only when Grok reports a weekly period type and
 * the period is exactly 7 days.
 */
export function normalizeXaiQuota(input, now = Date.now()) {
  const config = input?.config;
  const used = config?.creditUsagePercent;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100)
    throw new Error("Grok native credit usage is unavailable or invalid");
  const period = config?.currentPeriod;
  const resetAt = xaiPeriodTime(period?.end);
  const resetState = resetAt !== null ? "known" : period?.end == null ? "unreported" : "invalid";
  const start = xaiPeriodTime(period?.start);
  const weekly =
    period?.type === "USAGE_PERIOD_TYPE_WEEKLY" &&
    start !== null &&
    resetAt !== null &&
    Date.parse(resetAt) - Date.parse(start) === 10080 * 60_000;
  return {
    schema: SCHEMA,
    provider: "xai",
    status: "available",
    observedAt: now,
    modelMappingReported: false,
    scopeComplete: false,
    rows: [
      {
        id: "aggregate-credits",
        group: "Grok aggregate native credits",
        label: weekly ? "Weekly" : "Native credits, reported period",
        kind: weekly ? "allowance" : "unclassified",
        usedPercent: used,
        exhausted: used === 100,
        resetAt,
        resetState,
        windowMinutes: weekly ? 10080 : null,
      },
    ],
  };
}

/** Validates a snapshot before it is published. Anything else is refused. */
export function parseSnapshot(value, provider, now = Date.now()) {
  if (
    value?.schema !== SCHEMA ||
    value.provider !== provider ||
    !["available", "unavailable", "stale"].includes(value.status) ||
    !Number.isFinite(value.observedAt) ||
    value.observedAt <= 0 ||
    value.observedAt > now + 5000
  )
    throw new Error("Invalid native quota observation");
  if (
    ["available", "stale"].includes(value.status) &&
    (!Array.isArray(value.rows) ||
      !value.rows.length ||
      value.rows.length > 256 ||
      !value.rows.every(
        (row) =>
          row &&
          typeof row.id === "string" &&
          typeof row.group === "string" &&
          typeof row.label === "string" &&
          ["allowance", "spend", "unclassified"].includes(String(row.kind)) &&
          typeof row.usedPercent === "number" &&
          Number.isFinite(row.usedPercent) &&
          row.usedPercent >= 0 &&
          row.usedPercent <= 100 &&
          ["known", "unreported", "invalid"].includes(String(row.resetState)) &&
          (row.resetState !== "known" || (typeof row.resetAt === "string" && Number.isFinite(Date.parse(row.resetAt)))),
      ))
  )
    throw new Error("Invalid native quota windows");
  if ("accountProven" in value && typeof value.accountProven !== "boolean") throw new Error("Invalid account proof");
  if ("sourceAccount" in value && !/^[0-9a-f]{32}$/.test(String(value.sourceAccount)))
    throw new Error("Invalid source account");
  return Object.fromEntries(CACHE_FIELDS.filter((key) => key in value).map((key) => [key, value[key]]));
}

export function unavailable(provider, now = Date.now()) {
  return {
    schema: SCHEMA,
    provider,
    status: "unavailable",
    observedAt: now,
    reason: "Native quota or account binding unavailable",
  };
}

// ---------- Which reader applies, and which account a reading belongs to (its binding)

const usingOAuth = (registry, model) => {
  try {
    return !!model && registry.isUsingOAuth?.(model) === true;
  } catch {
    return false;
  }
};

/** A model of Pi's "OpenAI Codex (legacy)" sign-in, when that sign-in is active. */
export function chatgptSignInModel(registry) {
  try {
    const model = registry.getAll?.().find((m) => m.provider === CHATGPT_SIGN_IN);
    return usingOAuth(registry, model) ? model : undefined;
  } catch {
    return undefined;
  }
}

const CHATGPT_PROVIDERS = new Set(["openai", CHATGPT_SIGN_IN]);

/**
 * Which reader applies to a model. It is "xai" for Pi's xAI sign-in. It is "chatgpt" for a model on either of Pi's
 * ChatGPT sign-ins while a source of figures exists: a Codex program on PATH (`findProgram`), or Pi's OpenAI Codex
 * (legacy) sign-in. Otherwise it is undefined.
 */
export function readerFor(model, registry, findProgram = findCodexProgram) {
  if (!model || !registry || !usingOAuth(registry, model)) return undefined;
  if (model.provider === "xai") return "xai";
  if (model.provider === CHATGPT_SIGN_IN) return "chatgpt";
  if (model.provider === "openai" && (findProgram() || chatgptSignInModel(registry))) return "chatgpt";
  return undefined;
}

/** The ChatGPT account claim in an OpenAI Codex (legacy) sign-in token, when it carries one. */
function chatgptAccount(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
    const id = payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
    return typeof id === "string" && id && id.length <= 512 ? id : undefined;
  } catch {
    return undefined;
  }
}

export async function activeChatgptAuth(ctx, signal) {
  try {
    const registry = ctx?.modelRegistry;
    if (signal?.aborted || !CHATGPT_PROVIDERS.has(ctx?.model?.provider) || !usingOAuth(registry, ctx.model))
      throw new Error();
    const model = chatgptSignInModel(registry);
    const auth = await registry.getProviderAuth(CHATGPT_SIGN_IN);
    if (signal?.aborted || !model || auth?.source !== "OAuth" || !auth.auth?.apiKey) throw new Error();
    const effective = await registry.getApiKeyAndHeaders(model);
    if (signal?.aborted || !effective?.ok || effective.apiKey !== auth.auth.apiKey) throw new Error();
    // The binding is the account when the token names it, or else the token itself. So a login to another
    // account is always a new binding; a new login to the same account keeps it only when the token names the
    // account.
    const account = chatgptAccount(auth.auth.apiKey);
    const fingerprint = createHash("sha256")
      .update("chatgpt\0")
      .update(account ? `account:${account}` : `token:${auth.auth.apiKey}`)
      .digest("hex");
    const headers = Object.fromEntries(
      Object.entries(effective.headers ?? {}).filter(
        ([name, value]) => typeof value === "string" && !/^authorization$/i.test(name),
      ),
    );
    return { token: auth.auth.apiKey, headers, fingerprint, account };
  } catch {
    throw new Error("Active Pi OAuth quota binding is unavailable");
  }
}

export async function activeXaiAuth(ctx, signal) {
  try {
    const model = ctx?.model;
    if (signal?.aborted || readerFor(model, ctx.modelRegistry) !== "xai") throw new Error();
    const auth = await ctx.modelRegistry.getProviderAuth("xai");
    if (signal?.aborted || auth?.source !== "OAuth" || !auth.auth?.apiKey) throw new Error();
    const effective = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (signal?.aborted || !effective?.ok || effective.apiKey !== auth.auth.apiKey) throw new Error();
    return {
      token: auth.auth.apiKey,
      fingerprint: createHash("sha256").update("xai\0").update(auth.auth.apiKey).digest("hex"),
    };
  } catch {
    throw new Error("Active Pi OAuth quota binding is unavailable");
  }
}

// ---------- Grok, through Pi's own xAI login, in two HTTPS requests with a size limit

async function boundedJson(fetcher, url, headers, signal, limit = PACKET_LIMIT) {
  const response = await fetcher(url, { method: "GET", redirect: "error", signal, headers });
  const reader = response.body?.getReader();
  try {
    if (signal.aborted || !response.ok || response.redirected || (response.url && response.url !== url) || !reader)
      throw new Error("Response unavailable");
    let received = 0;
    const chunks = [];
    while (true) {
      const { value, done } = await reader.read();
      if (signal.aborted) throw new Error("Canceled");
      if (done) break;
      received += value.byteLength;
      if (received > limit) throw new Error("Response exceeds size limit");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader?.cancel().catch(() => {});
    try {
      reader?.releaseLock();
    } catch {
      /* already released */
    }
  }
}

export async function fetchXaiQuota(ctx, fingerprint, signal, fetcher = fetch, timeout = 15_000) {
  const owned = new AbortController();
  const abort = () => owned.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const deadline = setTimeout(abort, timeout);
  try {
    const auth = await activeXaiAuth(ctx, owned.signal);
    if (auth.fingerprint !== fingerprint) throw new Error();
    // Pi's xAI sign-in asks for the grok-cli:access scope, and this billing address belongs to the Grok CLI's
    // service. The request uses Pi's own token and sends the client headers that service expects.
    const headers = {
      Authorization: `Bearer ${auth.token}`,
      Accept: "application/json",
      "X-XAI-Token-Auth": "xai-grok-cli",
      "x-grok-client-version": "1.0.0",
      "x-grok-client-mode": "interactive",
    };
    const value = normalizeXaiQuota(await boundedJson(fetcher, XAI_BILLING, headers, owned.signal));
    if ((await activeXaiAuth(ctx, owned.signal)).fingerprint !== fingerprint) throw new Error();
    // The plan name is optional. Without it, the checked figures still show.
    const planDeadline = new AbortController();
    const planAbort = () => planDeadline.abort();
    owned.signal.addEventListener("abort", planAbort, { once: true });
    const planTimer = setTimeout(planAbort, 3000);
    try {
      const body = await boundedJson(fetcher, XAI_SETTINGS, headers, planDeadline.signal);
      const plan = displayText(body?.subscription_tier_display);
      if (plan) value.plan = plan;
    } catch {
      /* no plan name */
    } finally {
      clearTimeout(planTimer);
      owned.signal.removeEventListener("abort", planAbort);
    }
    if ((await activeXaiAuth(ctx, owned.signal)).fingerprint !== fingerprint) throw new Error();
    return value;
  } catch {
    throw new Error("Grok quota read or active binding unavailable");
  } finally {
    owned.abort();
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
  }
}

// ---------- ChatGPT, through Pi's own OpenAI Codex (legacy) sign-in, in one HTTPS request with a size limit

const resetIso = (seconds) =>
  Number.isFinite(seconds) && seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000).toISOString() : null;

/**
 * ChatGPT's usage answer as a snapshot with each window the plan reports, the plan name, and any window of
 * another length as an unclassified row. A 5-hour window and a weekly window become allowance rows, so the model
 * line shows the limits this plan has and no others.
 */
export function normalizeChatgptQuota(input, provider, now = Date.now()) {
  const rows = [];
  for (const [id, window] of [
    ["primary", input?.rate_limit?.primary_window],
    ["secondary", input?.rate_limit?.secondary_window],
  ]) {
    if (!window || typeof window !== "object") continue;
    const used = window.used_percent;
    if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100) continue;
    const minutes =
      Number.isFinite(window.limit_window_seconds) && window.limit_window_seconds > 0
        ? Math.round(window.limit_window_seconds / 60)
        : null;
    const resetAt = resetIso(window.reset_at);
    const label = minutes === 10080 ? "Weekly" : minutes === 300 ? "5 hours" : undefined;
    rows.push({
      id,
      group: "ChatGPT",
      label: label ?? "Reported window",
      kind: label ? "allowance" : "unclassified",
      usedPercent: used,
      exhausted: used === 100,
      resetAt,
      resetState: resetAt ? "known" : window.reset_at == null ? "unreported" : "invalid",
      windowMinutes: minutes,
    });
  }
  if (!rows.length) throw new Error("ChatGPT usage is unavailable or invalid");
  const value = {
    schema: SCHEMA,
    provider,
    status: "available",
    observedAt: now,
    modelMappingReported: false,
    scopeComplete: false,
    rows,
  };
  const plan = displayText(input?.plan_type);
  if (plan) value.plan = plan;
  return value;
}

export async function fetchChatgptQuota(ctx, provider, fingerprint, signal, fetcher = fetch, timeout = 15_000) {
  const owned = new AbortController();
  const abort = () => owned.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const deadline = setTimeout(abort, timeout);
  try {
    const auth = await activeChatgptAuth(ctx, owned.signal);
    if (auth.fingerprint !== fingerprint) throw new Error();
    const body = await boundedJson(
      fetcher,
      CHATGPT_USAGE,
      { ...auth.headers, Authorization: `Bearer ${auth.token}`, Accept: "application/json" },
      owned.signal,
    );
    const value = normalizeChatgptQuota(body, provider);
    if ((await activeChatgptAuth(ctx, owned.signal)).fingerprint !== fingerprint) throw new Error();
    return value;
  } catch {
    throw new Error("ChatGPT quota read or active binding unavailable");
  } finally {
    owned.abort();
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
  }
}

// ---------- Identity: the model, its sign-in, and the sources a reading comes from

const digest = (/** @type {string[]} */ ...parts) => createHash("sha256").update(parts.join("\0")).digest("hex");

/** How a ChatGPT account is stored and compared, so no account id reaches a cache record or a reading. */
const accountDigest = (/** @type {string} */ account) => digest("chatgpt-account", account).slice(0, 32);

/** The OAuth token `model`'s sign-in uses now, or undefined. */
async function signInToken(model, registry, signal) {
  if (signal?.aborted || !usingOAuth(registry, model)) return undefined;
  const auth = await registry.getProviderAuth(model.provider);
  if (signal?.aborted || auth?.source !== "OAuth" || !auth.auth?.apiKey) return undefined;
  const effective = await registry.getApiKeyAndHeaders(model);
  if (signal?.aborted || !effective?.ok || effective.apiKey !== auth.auth.apiKey) return undefined;
  return auth.auth.apiKey;
}

/**
 * Who asks for a reading, and from which sources: `ctx.model` and `ctx.modelRegistry` at the start, for ChatGPT the
 * Codex program on PATH and Pi's OpenAI Codex (legacy) sign-in, then the model's sign-in token and the account it
 * names. It does this in two passes that must agree. Once every lookup has ended, `ctx.model` must still be the same
 * provider and model on the same reader's sign-in, with the same Codex path. Resolves to undefined otherwise, or when
 * there is no source of figures.
 *
 * - `sourceKey` names what a collection reads, and so the cache record and the lock: the xAI token for Grok, or the
 *   Codex program's path with the legacy sign-in's account binding for ChatGPT. Both of Pi's ChatGPT sign-ins of one
 *   account share it.
 * - `binding` names whose reading it is: the reader, the provider, the account the token names (or the token), and
 *   the source key.
 * - `account` is the ChatGPT account the model's own token names, when it names one.
 * @param {any} ctx @param {{ signal?: AbortSignal, findProgram?: () => string | undefined }} [options]
 */
export async function identify(ctx, options = {}) {
  // Two passes, each reading the sources first and the requesting sign-in last, must give the same binding. That
  // catches an input change that affects the binding between its first-pass read and its second-pass read. A
  // binding-affecting change before its first-pass read that stays in place shows in both passes. A change after its
  // second-pass read, or one that reverts between its two reads, is not seen unless a pass's final check catches it.
  const first = await identifyOnce(ctx, options);
  if (!first) return undefined;
  const second = await identifyOnce(ctx, options);
  return second && second.binding === first.binding ? second : undefined;
}

/** A ChatGPT source key: the Codex program's path and the legacy sign-in's binding, each or its absence. */
function chatgptSourceKey(program, legacy) {
  return createHash("sha256")
    .update("chatgpt\0")
    .update(program ? codexProgramBinding(program) : "")
    .update("\0")
    .update(legacy ?? "")
    .digest("hex");
}

/**
 * One pass of identify.
 * @param {any} ctx @param {{ signal?: AbortSignal, findProgram?: () => string | undefined }} [options]
 */
async function identifyOnce(ctx, { signal, findProgram = findCodexProgram } = {}) {
  try {
    const model = ctx?.model;
    const registry = ctx?.modelRegistry;
    const reader = readerFor(model, registry, findProgram);
    if (!reader || signal?.aborted) return undefined;
    let program;
    let legacy = "";
    if (reader === "chatgpt") {
      program = findProgram();
      try {
        legacy = (await activeChatgptAuth({ model, modelRegistry: registry }, signal)).fingerprint;
      } catch {
        legacy = "";
      }
      if (!program && !legacy) return undefined;
    }
    // The requesting sign-in is read after every independent lookup, so a change to it during any of them is seen.
    const token = await signInToken(model, registry, signal);
    if (!token) return undefined;
    const account = reader === "chatgpt" ? chatgptAccount(token) : undefined;
    const sourceKey =
      reader === "xai"
        ? createHash("sha256").update("xai\0").update(token).digest("hex")
        : chatgptSourceKey(program, legacy);
    const now = ctx.model;
    if (
      signal?.aborted ||
      ctx.modelRegistry !== registry ||
      now?.provider !== model.provider ||
      now?.id !== model.id ||
      readerFor(now, registry, findProgram) !== reader ||
      (reader === "chatgpt" && findProgram() !== program)
    )
      return undefined;
    const signIn = account ? `account:${account}` : `token:${digest(token)}`;
    return {
      reader,
      provider: model.provider,
      model,
      account,
      sourceKey,
      binding: digest("binding", reader, model.provider, signIn, sourceKey),
    };
  } catch {
    return undefined;
  }
}

/**
 * Whether a reading's figures belong to the asker's account: "proven" when the source named the account the
 * asker's own token names (a Grok reading always, its source being the asker's token), "refused" when both are
 * known and differ, and "unproven" otherwise.
 * @param {{ reader: string, account?: string }} identity @param {any} reading
 */
export function accountProof(identity, reading) {
  if (identity.reader === "xai") return "proven";
  const source = typeof reading?.sourceAccount === "string" ? reading.sourceAccount : undefined;
  const own = identity.account ? accountDigest(identity.account) : undefined;
  if (own && source) return own === source ? "proven" : "refused";
  return "unproven";
}

/**
 * A reading as a caller gets it: `accountProven` set by accountProof, the source account's digest removed, and a
 * refused reading replaced by an unavailable one.
 * @param {{ reader: string, provider: string, account?: string }} identity @param {any} reading
 */
export function presentReading(identity, reading, now = Date.now()) {
  const proof = accountProof(identity, reading);
  if (proof === "refused") return { ...unavailable(identity.provider, now), accountProven: false };
  const { sourceAccount: _source, ...shown } = reading;
  return { ...shown, accountProven: proof === "proven" };
}

/**
 * One ChatGPT collection for a source key. The account a reading belongs to is the Codex program's reply account,
 * unless the legacy sign-in names another; else the legacy sign-in's, whose figures are read when the program names no
 * account, names another account than the legacy sign-in, or fails; else none, with the program's figures. The legacy
 * credential must belong to the source key before any request. The source key is checked before the collection and after any source answers, and the
 * collection throws when it changed, so a reading is never stored under another key. A failed program is tried again
 * only at the next collection, so it costs at most one helper per READ_WINDOW_MS. A reading carries its source
 * account only as a digest.
 */
export async function collectChatgpt(
  ctx,
  provider,
  signal,
  { findProgram = findCodexProgram, fetcher = fetch, read = readCodexProgram, sourceKey = undefined } = {},
) {
  const check = async () => {
    // The program is looked for on PATH again each time, so a PATH change while the helper runs is noticed.
    if (sourceKey !== undefined && (await identify(ctx, { signal, findProgram }))?.sourceKey !== sourceKey)
      throw new Error("ChatGPT quota sources changed");
  };
  await check();
  const program = findProgram();
  let programValue;
  let programAccount;
  let programProblem;
  if (program) {
    try {
      const result = await read({ command: program, signal });
      programValue = normalizeCodexProgramQuota(result, provider);
      programAccount = typeof result?.accountId === "string" && result.accountId ? result.accountId : undefined;
    } catch (error) {
      programProblem = /** @type {any} */ (error)?.reason;
      if (signal?.aborted) throw new Error("ChatGPT quota read canceled");
    }
  }
  let legacy;
  try {
    legacy = await activeChatgptAuth(ctx, signal);
  } catch {
    if (signal?.aborted) throw new Error("ChatGPT quota read canceled");
  }
  // The legacy credential must belong to the source key this collection holds, so a sign-in that changed meanwhile
  // never sends a request under another key's lock.
  if (legacy && sourceKey !== undefined && chatgptSourceKey(program, legacy.fingerprint) !== sourceKey)
    throw new Error("ChatGPT quota sources changed");
  const fromProgram = programValue && {
    ...programValue,
    ...(programAccount ? { sourceAccount: accountDigest(programAccount) } : {}),
  };
  // The program's figures stand when they name an account the legacy sign-in does not contradict. Otherwise the legacy
  // sign-in, which names its own account, is read.
  if (fromProgram && programAccount && !(legacy?.account && legacy.account !== programAccount)) {
    await check();
    return fromProgram;
  }
  let fromLegacy;
  if (legacy) {
    try {
      const value = await fetchChatgptQuota(ctx, provider, legacy.fingerprint, signal, fetcher);
      fromLegacy = legacy.account ? { ...value, sourceAccount: accountDigest(legacy.account) } : value;
    } catch {
      if (signal?.aborted) throw new Error("ChatGPT quota read canceled");
    }
  }
  const value = fromLegacy ?? fromProgram;
  if (!value) throw Object.assign(new Error("ChatGPT quota unavailable"), programProblem && { reason: programProblem });
  await check();
  return value;
}

// ---------- One collection per source key per window, shared by every process that uses the same folders

/** The cache folder's base: XDG_CACHE_HOME when it names an absolute folder, else ~/.cache. */
function cacheBase(env) {
  return env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(homedir(), ".cache");
}

/**
 * Where the shared read's locks go, as working state: subscription-usage under XDG_STATE_HOME when absolute, else
 * under ~/.local/state. The folder belongs to no package, so every copy of this file meets there.
 */
export function defaultLockDir(env = process.env) {
  const base =
    env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(homedir(), ".local", "state");
  return join(base, "subscription-usage");
}

/** The shared usage cache: subscription-usage under the cache folder. It belongs to no package. */
export function defaultCacheDir(env = process.env) {
  return join(cacheBase(env), "subscription-usage");
}

/**
 * A small regular file's text, or undefined. It is opened without waiting and without following a link, and read only
 * when it is a regular file, so a FIFO or a device put in its place never blocks the event loop.
 */
function readSmallFile(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > STREAM_LIMIT) return undefined;
    return readFileSync(fd, "utf8");
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** An account's cache record, or an empty one when there is none that can be read. */
function readRecord(path) {
  try {
    const record = JSON.parse(readSmallFile(path) ?? "");
    return record && typeof record === "object" ? record : {};
  } catch {
    return {};
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error)?.code === "EPERM";
  }
}

/** How long a lock file may stay empty while its creator writes the holder record. */
const LOCK_WRITE_GRACE_MS = 5_000;

/**
 * An exclusive lock file. Returns a release function, or undefined when another session holds it.
 * The holder record carries a random token, and release removes the file only while it still holds
 * that token, so a release never removes another process's lock.
 */
export function acquireLock(path, now = Date.now()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const token = randomBytes(8).toString("hex");
      const fd = openSync(path, "wx", 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, at: now, token }));
      closeSync(fd);
      return () => {
        try {
          if (JSON.parse(readSmallFile(path) ?? "")?.token === token) unlinkSync(path);
        } catch {
          /* already gone, or no longer ours */
        }
      };
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error)?.code !== "EEXIST") throw error;
      let holder;
      try {
        holder = JSON.parse(readSmallFile(path) ?? "");
      } catch {
        holder = undefined;
      }
      // An empty or half-written record may belong to a creator that has not finished writing it.
      if (!holder) {
        try {
          if (Date.now() - statSync(path).mtimeMs < LOCK_WRITE_GRACE_MS) return undefined;
        } catch {
          /* removed meanwhile, so try again */
        }
      }
      const abandoned =
        !holder || !Number.isInteger(holder.pid) || !processAlive(holder.pid) || !(now - holder.at < 60_000);
      if (!abandoned) return undefined;
      try {
        unlinkSync(path);
      } catch {
        /* raced with another session */
      }
    }
  }
  return undefined;
}

const PRUNE_AFTER_MS = 24 * 60 * 60_000;

/** Removes cache records no session has touched for a day (each account has its own record). */
function pruneCache(cacheDir, instant) {
  try {
    for (const name of readdirSync(cacheDir)) {
      if (!name.endsWith(".json")) continue;
      const path = join(cacheDir, name);
      try {
        if (instant - statSync(path).mtimeMs > PRUNE_AFTER_MS) unlinkSync(path);
      } catch {
        /* raced with another session */
      }
    }
  } catch {
    /* no cache folder yet */
  }
}

/**
 * A shared read. It runs at most one collection per source key per READ_WINDOW_MS, counting failures. A collection
 * may make more than one provider request, such as Grok's billing and settings.
 * When another session's read is in progress, it returns BUSY, and the caller keeps what it shows.
 * `key` and `binding()` name the sources a collection reads (identify's source key), and a change of sources discards
 * the cache. Only display fields and the source account's digest are stored.
 */
export async function sharedCollect(
  key,
  provider,
  // A caller that names its own cache folder, such as a test, keeps the locks there too.
  {
    binding,
    collect,
    cacheDir = defaultCacheDir(),
    lockDir = cacheDir === defaultCacheDir() ? defaultLockDir() : cacheDir,
    now = Date.now,
  },
) {
  for (const dir of new Set([cacheDir, lockDir])) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  const cachePath = join(cacheDir, `${key}.json`);
  const write = (record) => {
    const temporary = join(cacheDir, `.${key}.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(temporary, JSON.stringify(record), { mode: 0o600, flag: "wx" });
    renameSync(temporary, cachePath);
  };
  const release = acquireLock(join(lockDir, `${key}.lock`), now());
  if (!release) return BUSY;
  // File times are wall-clock times, so the cleanup uses the real clock, not the injected one.
  pruneCache(cacheDir, Date.now());
  try {
    let current;
    try {
      current = await binding();
    } catch {
      write({});
      return unavailable(provider, now());
    }
    /** @type {any} */
    let record = readRecord(cachePath);
    if (record.binding !== current) record = {};
    const previous = record.value && typeof record.value === "object" ? record.value : undefined;
    const instant = now();
    if (
      Number.isFinite(record.attemptedAt) &&
      instant - record.attemptedAt >= 0 &&
      instant - record.attemptedAt < READ_WINDOW_MS
    ) {
      try {
        if ((await binding()) !== current) throw new Error();
      } catch {
        write({});
        return unavailable(provider, now());
      }
      // A reading another sign-in of the same account took is stamped with the provider asking now.
      if (previous?.status === "available" && instant - (previous.observedAt ?? 0) >= STALE_MS)
        return { ...previous, provider, status: "stale" };
      return previous ? { ...previous, provider } : unavailable(provider, instant);
    }
    // Recorded before the provider request, so a failure or crash cannot cause a burst of requests.
    write({ binding: current, attemptedAt: instant, value: previous });
    let value;
    try {
      value = { schema: SCHEMA, provider, status: "available", observedAt: instant, ...(await collect()) };
      value.provider = provider;
      if ((await binding()) !== current) {
        write({});
        return unavailable(provider, now());
      }
      value = parseSnapshot(value, provider, now());
      if (value.status !== "available") throw new Error();
    } catch (error) {
      // Only the two fixed sign-in reasons are kept, so no provider or program text reaches the cache.
      const problem = [CODEX_SIGN_IN_EXPIRED, CODEX_SIGN_IN_MISSING].find(
        (known) => known === /** @type {any} */ (error)?.reason,
      );
      let same = false;
      try {
        same = (await binding()) === current;
      } catch {
        same = false;
      }
      // The last reading may have been taken by the account's other OpenAI sign-in, which shares this cache; it is
      // stamped with the provider asking now, as a reading served from the window is.
      value =
        same && previous?.rows
          ? { ...previous, provider, status: "stale", reason: problem ?? "Native quota refresh failed" }
          : { ...unavailable(provider, now()), ...(problem ? { reason: problem } : {}) };
    }
    const stored = Object.fromEntries(
      CACHE_FIELDS.filter((field) => field in value).map((field) => [field, value[field]]),
    );
    write({ binding: current, attemptedAt: instant, value: stored });
    return stored;
  } finally {
    release();
  }
}

/**
 * The per-account cache and lock name: the reader ("xai" or "chatgpt") and the account fingerprint. Both of Pi's
 * OpenAI sign-ins read the same ChatGPT account, so they share one name and one reading per window.
 */
export function cacheKey(reader, fingerprint) {
  return `${reader}-${String(fingerprint).slice(0, 32)}`;
}

/**
 * The default lookup for one refresh: a shared read of identify's `sourceKey` with the Grok or ChatGPT collector.
 * `options.model` is the model the read started for. Pi's `ctx.model` follows the model in use, so the collection
 * checks its sources against the model it started for, and a change of sources discards its figures. Whose figures
 * they are is the caller's check, with identify's binding and accountProof.
 */
export function startLookup(reader, provider, sourceKey, ctx, options = {}) {
  if (reader !== "xai" && reader !== "chatgpt") throw new Error(`No usage reader for ${reader}`);
  const controller = new AbortController();
  const account = { modelRegistry: ctx.modelRegistry, model: options.model ?? ctx.model };
  const result = sharedCollect(cacheKey(reader, sourceKey), provider, {
    cacheDir: options.cacheDir ?? defaultCacheDir(),
    now: options.now ?? Date.now,
    binding: () => sourceKey,
    collect: () =>
      reader === "xai"
        ? fetchXaiQuota(account, sourceKey, controller.signal, options.fetch ?? fetch)
        : collectChatgpt(account, provider, controller.signal, {
            findProgram: options.findProgram ?? findCodexProgram,
            fetcher: options.fetch ?? fetch,
            read: options.readProgram ?? readCodexProgram,
            sourceKey: sourceKey,
          }),
  });
  return { result, cancel: () => controller.abort() };
}

/**
 * The binding for `ctx.model` now, from identify: whose reading it is. Undefined when the model is not on Pi's own
 * subscription sign-in, has no source of figures, or changed during the lookups. A reading belongs to the current
 * sign-in only while its `binding` equals the value this resolves to.
 */
export async function usageBinding(ctx, options = {}) {
  return (await identify(ctx, { signal: options.signal, findProgram: options.findProgram ?? findCodexProgram }))
    ?.binding;
}

/**
 * One reading for `ctx.model`, for a package that copies this file: the reader for the model, its account binding,
 * and the shared read. Resolves to a `subscription-usage.v1` snapshot that carries the `binding` it was checked
 * against and `accountProven`, true only when its source named the sign-in's account, to BUSY while another process's
 * read of the same binding is in progress, or to undefined when the model is not on Pi's own subscription sign-in. A
 * stopped read resolves as unavailable. `ctx` needs `model` and Pi's `modelRegistry`. `options` takes `signal`, and for
 * tests `cacheDir`, `now`, `fetch`, `findProgram` and `readProgram`.
 */
export async function readUsage(ctx, options = {}) {
  const findProgram = options.findProgram ?? findCodexProgram;
  const now = options.now ?? Date.now;
  const signal = options.signal;
  let provider;
  try {
    provider = ctx?.model?.provider;
    if (!readerFor(ctx?.model, ctx?.modelRegistry, findProgram)) return undefined;
  } catch {
    return undefined;
  }
  if (signal?.aborted) return unavailable(provider, now());
  const identity = await identify(ctx, { signal, findProgram });
  if (!identity) return unavailable(provider, now());
  const lookup = startLookup(identity.reader, provider, identity.sourceKey, ctx, {
    ...options,
    findProgram,
    model: identity.model,
  });
  const stop = () => lookup.cancel();
  signal?.addEventListener?.("abort", stop, { once: true });
  try {
    const result = await lookup.result;
    // A stopped read touches nothing more of Pi's context, which may have gone stale.
    if (signal?.aborted) return unavailable(provider, now());
    if (!result || result === BUSY) return result;
    // The whole identity is taken again before any reading is returned, cached or new, so a sign-in, model or account
    // that changed during the read never gets another's figures.
    const final = await identify(ctx, { signal, findProgram });
    if (signal?.aborted || final?.binding !== identity.binding) return unavailable(provider, now());
    return { ...presentReading(identity, result, now()), binding: identity.binding };
  } finally {
    signal?.removeEventListener?.("abort", stop);
  }
}
