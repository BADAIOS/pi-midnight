// The latest ChatGPT reading for programs outside Pi. See "ChatGPT usage file" in docs/for-package-authors.md.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import {
  BUSY,
  CODEX_SIGN_IN_EXPIRED,
  CODEX_SIGN_IN_MISSING,
  cacheKey,
  codexProgramBinding,
  defaultCacheDir,
  findCodexProgram,
  normalizeCodexProgramQuota,
  readCodexProgram,
  sharedCollect,
} from "./subscription-usage-reader.mjs";

export const CODEX_USAGE_SCHEMA = "pi-openai-codex.usage.v1";
export const CODEX_USAGE_PROVIDER = "openai-codex";
/** The IDs of Pi's two ChatGPT providers. The list proves no account: only `account` names one. */
export const CODEX_USAGE_PROVIDERS = Object.freeze(["openai-codex", "openai"]);

export const CODEX_USAGE_FILE = "openai-codex-usage.json";

/**
 * Where the file goes: `codexUsageFile` in pi-midnight.json when it names a path (`~` is the home folder), nowhere when
 * it is `false`, else `pi-midnight/openai-codex-usage.json` in the state folder (XDG_STATE_HOME when absolute, else
 * ~/.local/state).
 * @param {{ codexUsageFile?: string | false }} [settings] @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function codexUsageFilePath(settings = {}, env = process.env) {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  const chosen = settings.codexUsageFile;
  if (chosen === false) return null;
  if (typeof chosen === "string" && chosen)
    return chosen === "~" || chosen.startsWith("~/") ? join(home, chosen.slice(1)) : chosen;
  const state =
    env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : join(home, ".local", "state");
  return join(state, "pi-midnight", CODEX_USAGE_FILE);
}

/**
 * One window in the file. The fields other than `models` are copied from the published reading's row.
 * @typedef {{ id?: string, group?: string, label?: string, kind?: string, windowMinutes?: number | null,
 *   usedPercent?: number, resetState?: string, resetAt?: string | null, models: null }} CodexUsageRow
 */
/**
 * The file's whole content, `pi-openai-codex.usage.v1`.
 * @typedef {{ schema: string, provider: string, providers: string[], status: "available", observedAt: number,
 *   account?: string, plan?: string, rows: CodexUsageRow[] }} CodexUsageRecord
 */

const ROW_FIELDS = ["id", "group", "label", "kind", "windowMinutes", "usedPercent", "resetState", "resetAt"];

/** An account id as an opaque, stable label: the same account gives the same label on every computer. */
const accountLabel = (/** @type {string} */ account) =>
  `chatgpt:${createHash("sha256").update(`${CODEX_USAGE_SCHEMA}\0account\0${account}`).digest("hex").slice(0, 32)}`;

/**
 * Writes a record to `path` whole: a new owner-only file beside it, then a rename over the old one, so a reader sees
 * the last reading or the new one and never part of either. A missing folder is made owner-only. A link or any other
 * non-file in the file's place is left alone. Returns whether the file now holds the record.
 * @param {CodexUsageRecord | undefined} record @param {string} path
 */
export function writeCodexUsageFile(record, path) {
  if (!record || !path) return false;
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.${Date.now()}.tmp`);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try {
      if (!lstatSync(path).isFile()) return false;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") return false;
    }
    writeFileSync(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
    return true;
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* the folder never held it, for example when a file stands where the folder should be */
    }
    return false;
  }
}

/**
 * The shared read's source key for the Codex program alone. It is the key a Pi session uses when no legacy sign-in is
 * active, so the session and a headless refresh share one cache record and one lock. With a legacy sign-in active the
 * session's key also names that sign-in, and the two read apart: one more program read per refresh at most.
 * @param {string} program
 */
const programSourceKey = (program) =>
  createHash("sha256").update("chatgpt\0").update(codexProgramBinding(program)).update("\0").digest("hex");

/** The outcome for a reading that failed on the program's sign-in, or undefined. @param {any} reading */
const signInOutcome = (reading) =>
  reading?.reason === CODEX_SIGN_IN_EXPIRED
    ? "sign-in-expired"
    : reading?.reason === CODEX_SIGN_IN_MISSING
      ? "no-sign-in"
      : undefined;

/**
 * One headless refresh of the file, for when no Pi session is open: the Codex program is the only source, read through
 * the shared cache and lock, so it costs at most one program read per window. No Pi sign-in proves whose figures they
 * are, so the record names no account. A failed read keeps the last good file. Resolves to `{ outcome, path }`, where
 * `outcome` is `written`, `busy` (another process holds the read), `sign-in-expired` or `no-sign-in` (the program's
 * ChatGPT sign-in), `unavailable`, `no-program`, or `off`.
 * @param {{ path?: string | null, cacheDir?: string, now?: () => number, findProgram?: () => string | undefined,
 *   read?: typeof readCodexProgram, signal?: AbortSignal }} [options]
 */
export async function refreshCodexUsageFile(options = {}) {
  const path = options.path === undefined ? codexUsageFilePath() : options.path;
  if (!path) return { outcome: "off", path: null };
  const findProgram = options.findProgram ?? findCodexProgram;
  const program = findProgram();
  if (!program) return { outcome: "no-program", path };
  const read = options.read ?? readCodexProgram;
  const now = options.now ?? Date.now;
  const key = programSourceKey(program);
  const value = await sharedCollect(cacheKey("chatgpt", key), CODEX_USAGE_PROVIDER, {
    cacheDir: options.cacheDir ?? defaultCacheDir(),
    now,
    // A PATH change while the program runs is a change of source, and discards the reading.
    binding: () => {
      const found = findProgram();
      if (!found) throw new Error("The Codex program is gone");
      return programSourceKey(found);
    },
    collect: async () =>
      normalizeCodexProgramQuota(await read({ command: program, signal: options.signal }), CODEX_USAGE_PROVIDER, now()),
  });
  if (value === BUSY) return { outcome: "busy", path };
  const record = codexUsageRecord(value);
  if (!record) return { outcome: signInOutcome(value) ?? "unavailable", path };
  return { outcome: writeCodexUsageFile(record, path) ? "written" : "unavailable", path };
}

/**
 * Whether the last headless reading failed on the program's sign-in: `sign-in-expired`, `no-sign-in`, or undefined.
 * It reads the shared cache and starts nothing.
 * @param {{ cacheDir?: string, findProgram?: () => string | undefined }} [options]
 */
export function lastCodexProblem({ cacheDir = defaultCacheDir(), findProgram = findCodexProgram } = {}) {
  const program = findProgram();
  if (!program) return undefined;
  const name = cacheKey("chatgpt", programSourceKey(program));
  try {
    const record = JSON.parse(readFileSync(join(cacheDir, `${name}.json`), "utf8"));
    return signInOutcome(record?.value);
  } catch {
    return undefined;
  }
}

/**
 * The file record for one published ChatGPT reading (`subscription-usage.v1`), or undefined when the reading holds no
 * figures. Every window applies to every ChatGPT model, so each row's `models` is null. Pass `account` only when the
 * reading is proven to be that account's; the record then names it by its label, never by the id itself.
 * @param {any} reading @param {{ account?: string }} [options]
 * @returns {CodexUsageRecord | undefined}
 */
export function codexUsageRecord(reading, { account } = {}) {
  if (reading?.status !== "available" || !Array.isArray(reading.rows) || !reading.rows.length) return undefined;
  /** @type {CodexUsageRecord} */
  const record = {
    schema: CODEX_USAGE_SCHEMA,
    provider: CODEX_USAGE_PROVIDER,
    providers: [...CODEX_USAGE_PROVIDERS],
    status: "available",
    observedAt: reading.observedAt,
    rows: [],
  };
  if (typeof account === "string" && account) record.account = accountLabel(account);
  if (typeof reading.plan === "string" && reading.plan) record.plan = reading.plan;
  record.rows = reading.rows.map((/** @type {any} */ row) => ({
    ...Object.fromEntries(ROW_FIELDS.filter((key) => key in row).map((key) => [key, row[key]])),
    models: null,
  }));
  return record;
}
