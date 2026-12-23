// The ChatGPT usage file (pi-openai-codex.usage.v1): the record built from a published reading, where it is written,
// and how. No network and no Codex program: readings are synthetic, in the reader's real snapshot format.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  codexUsageFilePath,
  codexUsageRecord,
  lastCodexProblem,
  refreshCodexUsageFile,
  writeCodexUsageFile,
} from "../../lib/codex-usage-file.mjs";
import { validateSettings } from "../../lib/settings.mjs";
import { createUsageController, normalizeChatgptQuota } from "../../lib/usage-readers.mjs";
import { SIGN_IN_ERRORS, speaking } from "../helpers/codex-stand-in.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const OBSERVED = 1_800_000_000_000;
/** A ChatGPT answer in the usage endpoint's real shape, with synthetic figures. */
const answer = {
  plan_type: "pro",
  rate_limit: {
    primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_800_010_000 },
    secondary_window: { used_percent: 40, limit_window_seconds: 604_800, reset_at: 1_800_400_000 },
  },
};
const reading = (provider = "openai-codex") => normalizeChatgptQuota(answer, provider, OBSERVED);
const jwt = (/** @type {any} */ payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 8; i++) await flush();
};

/**
 * A Pi session on Pi's OpenAI Codex (legacy) sign-in, whose reads answer with `value`.
 * @param {string} path @param {any} value
 */
function chatgptSession(path, value) {
  const token = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "account-example-1" } });
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: "/fixture",
    model: { provider: "openai-codex", id: "gpt-6.1-sol" },
    sessionManager: { getSessionId: () => "fixture-session" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getAll: () => [{ provider: "openai-codex", id: "gpt-6.1-sol" }],
      getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: token } }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token, headers: {} }),
    },
  };
  const events = [];
  const controller = createUsageController(
    { events: { emit: (/** @type {string} */ name, /** @type {any} */ v) => events.push({ name, value: v }) } },
    {
      now: () => OBSERVED + 1000,
      findProgram: () => undefined,
      codexUsageFile: path,
      start: () => ({ result: Promise.resolve(value), cancel: () => {} }),
    },
  );
  return { ctx, controller, events };
}

test("a ChatGPT reading becomes a pi-openai-codex.usage.v1 record for every ChatGPT model", () => {
  const record = codexUsageRecord(reading());
  assert.equal(record.schema, "pi-openai-codex.usage.v1");
  assert.equal(record.provider, "openai-codex");
  assert.deepEqual(record.providers, ["openai-codex", "openai"]);
  assert.equal(record.status, "available");
  assert.equal(record.observedAt, OBSERVED);
  assert.equal(record.plan, "pro");
  assert.deepEqual(
    record.rows.map((row) => [row.id, row.kind, row.windowMinutes, row.usedPercent, row.models]),
    [
      ["primary", "allowance", 300, 12, null],
      ["secondary", "allowance", 10080, 40, null],
    ],
  );
  // 1800010000 seconds, converted with `date -u -r`.
  assert.equal(record.rows[0].resetAt, "2027-01-15T10:46:40.000Z");
  assert.equal("account" in record, false, "no account unless the caller proves one");
});

test("a reading from Pi's OpenAI sign-in names the same provider, and only available readings make a record", () => {
  assert.equal(codexUsageRecord(reading("openai")).provider, "openai-codex");
  assert.equal(codexUsageRecord({ ...reading(), status: "unavailable", rows: [] }), undefined);
  assert.equal(codexUsageRecord({ ...reading(), status: "stale" }), undefined);
  assert.equal(codexUsageRecord(undefined), undefined);
});

test("the file goes in pi-midnight's state folder unless codexUsageFile names another path or turns it off", () => {
  const home = "/home/example";
  assert.equal(
    codexUsageFilePath({}, { HOME: home }),
    "/home/example/.local/state/pi-midnight/openai-codex-usage.json",
  );
  assert.equal(
    codexUsageFilePath({}, { HOME: home, XDG_STATE_HOME: "/srv/state" }),
    "/srv/state/pi-midnight/openai-codex-usage.json",
  );
  assert.equal(
    codexUsageFilePath({}, { HOME: home, XDG_STATE_HOME: "relative/state" }),
    "/home/example/.local/state/pi-midnight/openai-codex-usage.json",
    "a relative XDG_STATE_HOME is ignored, as the XDG rules say",
  );
  assert.equal(
    codexUsageFilePath({ codexUsageFile: "~/usage/codex.json" }, { HOME: home }),
    "/home/example/usage/codex.json",
  );
  assert.equal(codexUsageFilePath({ codexUsageFile: "/srv/codex.json" }, { HOME: home }), "/srv/codex.json");
  assert.equal(codexUsageFilePath({ codexUsageFile: false }, { HOME: home }), null);
});

test("the file is written whole, owner-only, in an owner-only folder, and replaces the last reading", () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "state", "pi-midnight", "openai-codex-usage.json");
  const first = codexUsageRecord(reading());
  assert.equal(writeCodexUsageFile(first, path), true);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), first);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, "state", "pi-midnight")).mode & 0o777, 0o700);
  const later = codexUsageRecord(normalizeChatgptQuota(answer, "openai-codex", OBSERVED + 60_000));
  assert.equal(writeCodexUsageFile(later, path), true);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).observedAt, OBSERVED + 60_000);
  assert.deepEqual(
    readdirSync(join(dir, "state", "pi-midnight")),
    ["openai-codex-usage.json"],
    "no temporary file stays",
  );
});

test("a link in the file's place is never followed or replaced, and a failed write reports false", () => {
  const dir = tempDir("codex-usage-");
  const target = join(dir, "elsewhere.json");
  writeFileSync(target, "keep\n");
  const path = join(dir, "openai-codex-usage.json");
  symlinkSync(target, path);
  assert.equal(writeCodexUsageFile(codexUsageRecord(reading()), path), false);
  assert.equal(readFileSync(target, "utf8"), "keep\n");
  assert.equal(lstatSync(path).isSymbolicLink(), true);
  const blocked = join(dir, "file-not-folder");
  writeFileSync(blocked, "");
  assert.equal(writeCodexUsageFile(codexUsageRecord(reading()), join(blocked, "x.json")), false);
  assert.equal(writeCodexUsageFile(undefined, join(dir, "none.json")), false, "nothing to write");
  mkdirSync(join(dir, "empty"));
  assert.deepEqual(readdirSync(join(dir, "empty")), []);
});

test("a session that publishes a ChatGPT reading writes it to the file, naming the account only when proven", async () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "openai-codex-usage.json");
  // The reading names its source account the way the shared reader stores it: a digest the session can check.
  const sourceAccount = createHash("sha256").update("chatgpt-account\0account-example-1").digest("hex").slice(0, 32);
  const proven = chatgptSession(path, { ...reading(), sourceAccount });
  proven.controller.select(proven.ctx);
  await settle();
  assert.equal(proven.events.at(-1).value.status, "available", "the model line got the same reading");
  const written = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(written.schema, "pi-openai-codex.usage.v1");
  assert.match(written.account, /^chatgpt:[0-9a-f]{32}$/);
  proven.controller.dispose();

  const unproven = chatgptSession(path, { ...reading(), observedAt: OBSERVED + 500 });
  unproven.controller.select(unproven.ctx);
  await settle();
  const again = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(again.observedAt, OBSERVED + 500);
  assert.equal("account" in again, false);
  unproven.controller.dispose();
});

test("a failed read keeps the last good file, and codexUsageFile off writes nothing", async () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "openai-codex-usage.json");
  writeCodexUsageFile(codexUsageRecord(reading()), path);
  const before = readFileSync(path, "utf8");
  const failed = chatgptSession(path, {
    schema: "subscription-usage.v1",
    provider: "openai-codex",
    status: "unavailable",
    observedAt: OBSERVED + 500,
    reason: "x",
  });
  failed.controller.select(failed.ctx);
  await settle();
  assert.equal(readFileSync(path, "utf8"), before);
  failed.controller.dispose();

  const offPath = join(dir, "off", "openai-codex-usage.json");
  const off = chatgptSession(offPath, reading());
  off.controller.dispose();
  // The default state folder is a fresh one, so a controller that ignored the explicit null would write there.
  const savedState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(dir, "default-state");
  try {
    const disabled = createUsageController(
      { events: { emit: () => {} } },
      {
        now: () => OBSERVED + 1000,
        codexUsageFile: null,
        findProgram: () => undefined,
        start: () => ({ result: Promise.resolve(reading()), cancel: () => {} }),
      },
    );
    disabled.select(off.ctx);
    await settle();
    disabled.dispose();
    assert.equal(readdirSync(dir).includes("off"), false);
    assert.equal(existsSync(join(dir, "default-state")), false, "nothing is written to the default state folder");
    assert.equal(existsSync(codexUsageFilePath()), false);
  } finally {
    if (savedState === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = savedState;
  }
});

/** The Codex program's rate-limit reply, in its real shape, with synthetic figures. */
const programReply = {
  accountId: "account-example-1",
  rateLimits: {
    planType: "pro",
    primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1_800_010_000 },
    secondary: { usedPercent: 33, windowDurationMins: 10_080, resetsAt: 1_800_400_000 },
  },
};

test("a headless refresh reads the Codex program once per window and writes the file without an account", async () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "state", "openai-codex-usage.json");
  let reads = 0;
  const options = {
    path,
    cacheDir: join(dir, "cache"),
    now: () => OBSERVED,
    findProgram: () => "/opt/example/bin/codex",
    read: async () => {
      reads++;
      return programReply;
    },
  };
  const first = await refreshCodexUsageFile(options);
  assert.equal(first.outcome, "written");
  const written = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(written.schema, "pi-openai-codex.usage.v1");
  assert.deepEqual(
    written.rows.map((row) => [row.windowMinutes, row.usedPercent]),
    [
      [300, 7],
      [10080, 33],
    ],
  );
  assert.equal("account" in written, false, "no Pi sign-in proves whose figures they are");
  assert.equal((await refreshCodexUsageFile(options)).outcome, "written", "the shared cache answers again");
  assert.equal(reads, 1, "one program read per window");
});

test("a headless refresh with no program, a failed read, or the file turned off writes nothing new", async () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "openai-codex-usage.json");
  const base = { path, cacheDir: join(dir, "cache"), now: () => OBSERVED };
  assert.equal((await refreshCodexUsageFile({ ...base, findProgram: () => undefined })).outcome, "no-program");
  assert.equal((await refreshCodexUsageFile({ ...base, path: null, findProgram: () => "/x/codex" })).outcome, "off");
  writeCodexUsageFile(codexUsageRecord(reading()), path);
  const before = readFileSync(path, "utf8");
  const failed = await refreshCodexUsageFile({
    ...base,
    findProgram: () => "/opt/example/bin/codex",
    read: async () => {
      throw new Error("program failed");
    },
  });
  assert.equal(failed.outcome, "unavailable");
  assert.equal(readFileSync(path, "utf8"), before, "the last good reading stays");
});

test("codexUsageFile takes an absolute or ~ path or false, and usageRefreshMinutes a whole number of minutes", () => {
  for (const good of [
    { codexUsageFile: "/srv/codex.json" },
    { codexUsageFile: "~/codex.json" },
    { codexUsageFile: false },
    { usageRefreshMinutes: 15 },
    { usageRefreshMinutes: 0 },
  ])
    assert.deepEqual(validateSettings(good), [], JSON.stringify(good));
  assert.deepEqual(validateSettings({ codexUsageFile: "relative/codex.json" }), [
    "codexUsageFile must be an absolute path, a path starting with ~/, or false",
  ]);
  assert.deepEqual(validateSettings({ codexUsageFile: true }), [
    "codexUsageFile must be an absolute path, a path starting with ~/, or false",
  ]);
  for (const bad of [-1, 2.5, "15", null])
    assert.deepEqual(validateSettings({ usageRefreshMinutes: bad }), [
      "usageRefreshMinutes must be a whole number of minutes, or 0 for no scheduled refresh",
    ]);
});

const COMMAND = fileURLToPath(new URL("../../bin/pi-midnight-usage", import.meta.url));
/** A clean home for the command: its own state, cache and agent folders, and `bin` first on PATH. */
function cleanHome(bin) {
  const home = tempDir("usage-command-");
  return {
    home,
    env: {
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      XDG_STATE_HOME: join(home, "state"),
      XDG_CACHE_HOME: join(home, "cache"),
      PI_CODING_AGENT_DIR: join(home, "agent"),
    },
  };
}
const run = (/** @type {string[]} */ args, /** @type {any} */ env) =>
  spawnSync(process.execPath, [COMMAND, ...args], { env, encoding: "utf8", timeout: 30_000 });

test("pi-midnight-usage --write reads the Codex program and writes the file, with one JSON line under --json", () => {
  const program = speaking({
    id: 2,
    result: {
      accountId: "account-placeholder",
      rateLimits: {
        planType: "pro",
        primary: { usedPercent: 21, windowDurationMins: 10_080, resetsAt: 1_900_000_000 },
      },
    },
  });
  const { home, env } = cleanHome(program.bin);
  const done = run(["--write", "--json"], env);
  assert.equal(done.status, 0, done.stderr);
  const result = JSON.parse(done.stdout);
  const path = join(home, "state", "pi-midnight", "openai-codex-usage.json");
  assert.deepEqual(result, { outcome: "written", path });
  const written = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(written.schema, "pi-openai-codex.usage.v1");
  assert.equal(written.rows[0].usedPercent, 21);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test("a Codex sign-in that does not work is named, with what to run, and the last good file stays", () => {
  for (const [error, outcome, words] of /** @type {[any, string, RegExp][]} */ ([
    [SIGN_IN_ERRORS.expired, "sign-in-expired", /sign-in has expired.*codex login/s],
    [SIGN_IN_ERRORS.missing, "no-sign-in", /not signed in.*codex login/s],
  ])) {
    const program = speaking({ id: 2, error });
    const { home, env } = cleanHome(program.bin);
    const path = join(home, "state", "pi-midnight", "openai-codex-usage.json");
    writeCodexUsageFile(codexUsageRecord(reading()), path);
    const before = readFileSync(path, "utf8");
    const first = run(["--write", "--json"], env);
    assert.equal(first.status, 1);
    assert.deepEqual(JSON.parse(first.stdout), { outcome, path });
    // The next run falls in the same five-minute window, asks Codex nothing, and still knows why.
    const plain = run(["--write"], env);
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, words);
    assert.doesNotMatch(first.stdout + plain.stderr, /token_expired|401|chatgpt\.com/);
    assert.equal(program.received().filter((m) => m.id === 2).length, 1);
    assert.equal(readFileSync(path, "utf8"), before);
  }
});

test("the last reading's sign-in problem can be asked for later, and a good reading clears it", async () => {
  const dir = tempDir("codex-usage-");
  let instant = OBSERVED;
  /** @type {any} */
  let failure = Object.assign(new Error("x"), { reason: "Codex's ChatGPT sign-in has expired" });
  const options = {
    path: join(dir, "usage.json"),
    cacheDir: join(dir, "cache"),
    now: () => instant,
    findProgram: () => "/opt/example/bin/codex",
    read: async () => {
      if (failure) throw failure;
      return programReply;
    },
  };
  assert.equal(lastCodexProblem(options), undefined, "no reading yet");
  await refreshCodexUsageFile(options);
  assert.equal(lastCodexProblem(options), "sign-in-expired");
  assert.equal(lastCodexProblem({ ...options, findProgram: () => "/opt/other/codex" }), undefined);
  assert.equal(lastCodexProblem({ ...options, findProgram: () => undefined }), undefined);
  failure = undefined;
  instant += 400_000;
  assert.equal((await refreshCodexUsageFile(options)).outcome, "written");
  assert.equal(lastCodexProblem(options), undefined);
  // A sign-in that expires after a good reading is still named.
  failure = Object.assign(new Error("x"), { reason: "Codex's ChatGPT sign-in has expired" });
  instant += 400_000;
  assert.equal((await refreshCodexUsageFile(options)).outcome, "sign-in-expired");
  assert.equal(lastCodexProblem(options), "sign-in-expired");
  failure = new Error("another fault");
  instant += 400_000;
  assert.equal((await refreshCodexUsageFile(options)).outcome, "unavailable");
  assert.equal(lastCodexProblem(options), undefined);
});

test("pi-midnight-usage says what it needs: no program exits 1, an unknown option exits 2, --help exits 0", () => {
  const empty = tempDir("usage-command-bin-");
  const { env } = cleanHome(empty);
  const missing = run(["--write", "--json"], env);
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).outcome, "no-program");
  const plain = run(["--write"], env);
  assert.equal(plain.status, 1);
  assert.match(plain.stderr, /Codex/);
  const unknown = run(["--bogus"], env);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /--bogus/);
  const help = run(["--help"], env);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--write/);
  assert.equal(run([], env).status, 2, "nothing happens without --write");
});

/**
 * A stand-in consumer that reads the file only by the contract in docs/for-package-authors.md, "ChatGPT usage file":
 * a regular file owned by this user that no one else can write, `schema` that is `pi-<provider>.usage.v1`, a fresh
 * `observedAt`, and allowance rows whose `models` is null or a list. Returns each model's share used, or undefined.
 * @param {string} path @param {string} provider @param {string} model @param {number} now
 */
function consumer(path, provider, model, now) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) return undefined;
  const file = JSON.parse(readFileSync(path, "utf8"));
  if (file.schema !== `pi-${file.provider}.usage.v1` || file.status !== "available") return undefined;
  if (file.provider !== provider && !(file.providers ?? []).includes(provider)) return undefined;
  if (!(file.observedAt <= now && now - file.observedAt < 6 * 3600 * 1000)) return undefined;
  return file.rows
    .filter((row) => row.kind === "allowance" && (row.models === null || row.models.includes(model)))
    .map((row) => ({ minutes: row.windowMinutes, used: row.usedPercent, reset: row.resetAt }));
}

test("a consumer that knows only the contract reads the file for both ChatGPT providers", async () => {
  const dir = tempDir("codex-usage-");
  const path = join(dir, "openai-codex-usage.json");
  const result = await refreshCodexUsageFile({
    path,
    cacheDir: join(dir, "cache"),
    now: () => OBSERVED,
    findProgram: () => "/opt/example/bin/codex",
    read: async () => programReply,
  });
  assert.equal(result.outcome, "written");
  const expected = [
    { minutes: 300, used: 7, reset: "2027-01-15T10:46:40.000Z" },
    // Both reset times converted with `date -u -r`.
    { minutes: 10080, used: 33, reset: "2027-01-19T23:06:40.000Z" },
  ];
  assert.deepEqual(consumer(path, "openai-codex", "gpt-6.1-sol", OBSERVED + 60_000), expected);
  assert.deepEqual(consumer(path, "openai", "gpt-6.1-sol", OBSERVED + 60_000), expected);
  assert.equal(
    consumer(path, "claude-sub", "opus", OBSERVED + 60_000),
    undefined,
    "another provider's reader ignores it",
  );
  assert.equal(
    consumer(path, "openai-codex", "gpt-6.1-sol", OBSERVED + 7 * 3600 * 1000),
    undefined,
    "old figures expire",
  );
});

test("a proven account is written as an opaque chatgpt digest, the same on every computer", () => {
  const first = codexUsageRecord(reading(), { account: "account-example-1" });
  const again = codexUsageRecord(reading("openai"), { account: "account-example-1" });
  const other = codexUsageRecord(reading(), { account: "account-example-2" });
  assert.match(first.account, /^chatgpt:[0-9a-f]{32}$/);
  assert.equal(first.account, again.account);
  assert.notEqual(first.account, other.account);
  assert.equal(JSON.stringify(first).includes("account-example-1"), false, "the account id itself never appears");
});
