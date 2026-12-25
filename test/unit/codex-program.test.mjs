// ChatGPT usage from the Codex command-line program. Every test uses a stand-in program written here; none starts
// the real one, and test/helpers/pi-runtime.mjs puts a stand-in that exits at once first on PATH for every other test.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { quotaMetadata } from "../../lib/quota.mjs";
import {
  CODEX_PROGRAM_TIMEOUT_MS,
  findCodexProgram,
  locateCodexProgram,
  normalizeCodexProgramQuota,
  readCodexProgram,
} from "../../lib/subscription-usage-reader.mjs";
import {
  BUSY,
  cacheKey,
  collectChatgpt,
  createUsageController,
  identify,
  readerFor,
  SCHEMA,
  startLookup,
} from "../../lib/usage-readers.mjs";
import { SIGN_IN_ERRORS, speaking, standIn } from "../helpers/codex-stand-in.mjs";
import { exited, waitForExit } from "../helpers/processes.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const RESETS = 1_900_000_000;
const WEEK = { usedPercent: 65, windowDurationMins: 10080, resetsAt: RESETS };
const FIVE = { usedPercent: 12, windowDurationMins: 300, resetsAt: RESETS - 3600 };
const limits = (primary, secondary = null) => ({
  limitId: "codex",
  primary,
  secondary,
  planType: "promax",
  rateLimitReachedType: null,
});
const answer = (rateLimits, extra = {}) => ({
  id: 2,
  result: { rateLimits, rateLimitsByLimitId: { codex: rateLimits }, accountId: "account-placeholder", ...extra },
});

// Whether a process is still running. A process that has ended and waits for its parent to collect it is not:
// signal 0 still reaches it, and whether its new parent collects it is not this package's to promise.
const alive = (pid) => !exited(pid);

test("the helper's time limit is ten seconds", () => {
  assert.equal(CODEX_PROGRAM_TIMEOUT_MS, 10_000);
});

test("the program gets exactly the three protocol lines after `codex app-server`, and is ended after its answer", async () => {
  const s = speaking(answer(limits(WEEK)));
  try {
    const result = await readCodexProgram({ command: s.program });
    assert.equal(result.rateLimits.primary.usedPercent, 65);
    const [start, ...lines] = s.received();
    assert.deepEqual(start.argv, ["app-server"]);
    assert.deepEqual(lines, [
      {
        method: "initialize",
        id: 1,
        params: { clientInfo: { name: "subscription-usage-reader", title: "subscription-usage-reader", version: "1" } },
      },
      { method: "initialized" },
      { method: "account/rateLimits/read", id: 2 },
    ]);
    assert.equal(alive(s.pid()), false, "the helper has ended");
  } finally {
    s.remove();
  }
});

test("one window, two windows, and none: the same reading shape as the token reader", () => {
  const now = 1_800_000_000_000;
  const one = normalizeCodexProgramQuota(answer(limits(WEEK)).result, "openai", now);
  assert.equal(one.schema, SCHEMA);
  assert.equal(one.provider, "openai");
  assert.equal(one.plan, "promax");
  assert.deepEqual(
    one.rows.map((r) => [r.id, r.label, r.kind, r.usedPercent, r.windowMinutes, r.resetAt, r.resetState]),
    [["primary", "Weekly", "allowance", 65, 10080, new Date(RESETS * 1000).toISOString(), "known"]],
  );
  const two = normalizeCodexProgramQuota(answer(limits(FIVE, WEEK)).result, "openai-codex", now);
  assert.deepEqual(
    two.rows.map((r) => [r.id, r.label, r.windowMinutes]),
    [
      ["primary", "5 hours", 300],
      ["secondary", "Weekly", 10080],
    ],
  );
  const shown = quotaMetadata(two, "openai-codex", now);
  assert.deepEqual(
    shown.windows.map((w) => [w.label, w.remaining]),
    [
      ["5 Hour", 88],
      ["Week", 35],
    ],
  );
  assert.throws(() => normalizeCodexProgramQuota(answer(limits(null, null)).result, "openai"), /unavailable/);
  assert.throws(() => normalizeCodexProgramQuota({}, "openai"), /unavailable/);
  // Without rateLimits, the codex entry of rateLimitsByLimitId is read.
  const byId = normalizeCodexProgramQuota({ rateLimitsByLimitId: { codex: limits(null, WEEK) } }, "openai", now);
  assert.deepEqual(
    byId.rows.map((r) => [r.id, r.label]),
    [["secondary", "Weekly"]],
  );
  // The account id never reaches the reading.
  assert.ok(!JSON.stringify(one).includes("account-placeholder"));
});

test("noise lines before the answer are skipped", async () => {
  const s = speaking(
    answer(limits(WEEK)),
    `line("Codex is starting"); line("{not json"); send({ method: "notice", params: {} }); send({ id: 9, result: {} });`,
  );
  try {
    const result = await readCodexProgram({ command: s.program });
    assert.equal(result.rateLimits.planType, "promax");
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
  }
});

test("an error answer rejects with fixed text and ends the helper", async () => {
  const s = speaking({ id: 2, error: { code: -32600, message: "secret detail from the program" } });
  try {
    await assert.rejects(readCodexProgram({ command: s.program }), (error) => {
      assert.equal(/** @type {Error} */ (error).message, "Codex program reading unavailable");
      return true;
    });
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
  }
  const init = standIn(`onLine((m) => { if (m.id === 1) send({ id: 1, error: { message: "not signed in" } }); });
setInterval(() => {}, 1000);`);
  try {
    await assert.rejects(readCodexProgram({ command: init.program }), /unavailable/);
    assert.equal(alive(init.pid()), false);
  } finally {
    init.remove();
  }
});

test("a sign-in that does not work is told apart from other errors, and none of the program's text is passed on", async () => {
  for (const [error, reason] of /** @type {[any, string | undefined][]} */ ([
    [SIGN_IN_ERRORS.expired, "Codex's ChatGPT sign-in has expired"],
    [SIGN_IN_ERRORS.missing, "Codex has no ChatGPT sign-in"],
    [SIGN_IN_ERRORS.keyOnly, "Codex has no ChatGPT sign-in"],
    [{ code: -32603, message: "failed to fetch codex rate limits: 503 Service Unavailable" }, undefined],
    [{ code: -32603 }, undefined],
  ])) {
    const s = speaking({ id: 2, error });
    await assert.rejects(readCodexProgram({ command: s.program }), (/** @type {any} */ thrown) => {
      assert.equal(thrown.message, "Codex program reading unavailable");
      assert.equal(thrown.reason, reason, JSON.stringify(error));
      return true;
    });
    s.remove();
  }
});

test("Pi says once that Codex's sign-in has expired, and nothing when the program fails otherwise or Pi has another source", async () => {
  /** @param {any} error @param {any} [how] */
  const session = async (error, { legacy = false, fetcher = undefined } = {}) => {
    const s = speaking({ id: 2, error });
    const cacheDir = tempDir("codex-cache-");
    const notices = [];
    const events = [];
    let clock = Date.now();
    const controller = createUsageController(
      { events: { emit: (_name, value) => events.push(value) } },
      {
        cacheDir,
        codexUsageFile: null,
        now: () => clock,
        findProgram: () => s.program,
        ...(fetcher ? { fetch: fetcher } : {}),
      },
    );
    const ctx = { ...ctxFor("openai", { legacy }), ui: { notify: (text, level) => notices.push(`${level}: ${text}`) } };
    controller.select(ctx);
    const settled = () => events.filter((e) => e.status !== "loading").length;
    for (let i = 0; i < 200 && !settled(); i++) await new Promise((r) => setTimeout(r, 20));
    // A second read, after the shared window, fails the same way.
    clock += 400_000;
    await controller.refresh();
    controller.dispose();
    s.remove();
    return { notices, events };
  };
  const expired = await session(SIGN_IN_ERRORS.expired);
  assert.equal(expired.notices.length, 1);
  assert.match(expired.notices[0], /^warning: .*expired.*codex login/);
  assert.equal(expired.events.at(-1).status, "unavailable");
  assert.deepEqual((await session(SIGN_IN_ERRORS.missing)).notices, [], "a Codex used without ChatGPT is not a fault");
  assert.deepEqual((await session({ code: -32603, message: "503" })).notices, []);
  const figures = async () =>
    new Response(
      JSON.stringify({
        rate_limit: { primary_window: { used_percent: 12, limit_window_seconds: 18_000, reset_at: 1_900_000_000 } },
      }),
    );
  const covered = await session(SIGN_IN_ERRORS.expired, { legacy: true, fetcher: figures });
  assert.equal(covered.events.at(-1).status, "available", "Pi's own sign-in supplied the figures");
  assert.deepEqual(covered.notices, []);
});

test("no answer in time rejects, and a helper that ignores TERM is killed", async (t) => {
  const quiet = standIn(`setInterval(() => {}, 1000);`);
  try {
    await assert.rejects(readCodexProgram({ command: quiet.program, timeout: 3000, grace: 200 }), /unavailable/);
    assert.equal(alive(quiet.pid()), false);
  } finally {
    quiet.remove();
  }
  const s = standIn(`process.on("SIGTERM", () => fs.appendFileSync(log, JSON.stringify({ term: true }) + "\\n"));
fs.writeFileSync(pidFile + ".ready", "");
setInterval(() => {}, 1000);`);
  try {
    const ready = join(s.dir, "pid.ready");
    // The time limit runs from the moment the stand-in is ready to ignore TERM, however slow it is to start.
    const controller = new AbortController();
    const reading = readCodexProgram({ command: s.program, signal: controller.signal, grace: 200 });
    for (let i = 0; i < 250 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 20));
    const ended = Date.now();
    controller.abort();
    await assert.rejects(reading, /unavailable/);
    assert.ok(Date.now() - ended >= 190, "it waited the grace before KILL");
    assert.ok(
      s.received().some((m) => m.term),
      "TERM came first and was ignored",
    );
    // The keeper can exit before the kernel finishes ending the helper.
    const pid = s.pid();
    assert.ok(pid > 0);
    await waitForExit(pid, t.signal);
    assert.equal(alive(pid), false, "killed");
  } finally {
    s.remove();
  }
});

/** A stand-in body that starts a grandchild in its process group, which records its pid; `ignoreTerm` makes it ignore TERM. */
const withGrandchild = (ignoreTerm, then) => `
const { spawn } = require("node:child_process");
const kid = spawn(process.execPath, ["-e", ${JSON.stringify(
  `${ignoreTerm ? 'process.on("SIGTERM", () => {});' : ""} require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);`,
)}, pidFile + ".grandchild"], { stdio: "ignore" });
const ready = () => { try { return fs.readFileSync(pidFile + ".grandchild", "utf8"); } catch { return ""; } };
const wait = setInterval(() => { if (ready()) { clearInterval(wait); ${then} } }, 10);
`;

for (const [label, script, options] of /** @type {[string, string, { timeout?: number, grace?: number }][]} */ ([
  [
    "a helper that answers and exits at once, leaving a child behind",
    withGrandchild(
      false,
      `send({ id: 1, result: {} }); send(${JSON.stringify(answer(limits(WEEK)))}); process.exit(0);`,
    ),
    {},
  ],
  ["a helper that exits before it answers, leaving a child behind", withGrandchild(false, "process.exit(3);"), {}],
  [
    "a helper whose child ignores TERM, ended at the time limit",
    withGrandchild(true, "setInterval(() => {}, 1000);"),
    { timeout: 3000, grace: 200 },
  ],
]))
  test(`${label}: the keeper ends the whole process group`, async (t) => {
    const s = standIn(script);
    let grandchild = 0;
    try {
      await readCodexProgram({ command: s.program, ...options }).catch(() => undefined);
      grandchild = Number(readFileSync(join(s.dir, "pid.grandchild"), "utf8"));
      assert.ok(grandchild > 0);
      const pid = s.pid();
      assert.ok(pid > 0);
      await waitForExit(pid, t.signal);
      assert.equal(alive(pid), false, "the helper has ended");
      // The reading can settle while the kernel is still ending the child.
      await waitForExit(grandchild, t.signal);
      assert.equal(alive(grandchild), false, "the helper's child has ended");
    } finally {
      // A child left alive by a failure here is ended by its pid, so the test leaves nothing running.
      if (grandchild > 0 && alive(grandchild)) process.kill(grandchild, "SIGKILL");
      s.remove();
    }
  });

test("this process never signals a process group itself, so a group number handed to another program is never hit", async () => {
  // A group number is free for reuse once its leader has been collected. The reader therefore sends no signal of its
  // own to any group, at any point: before the answer, while ending the helper, or after the reading settles.
  /** @type {[number, string | number | undefined][]} */
  const signals = [];
  const real = process.kill;
  process.kill = /** @type {typeof process.kill} */ (
    (pid, sig) => {
      signals.push([pid, sig]);
      return real.call(process, pid, sig);
    }
  );
  const answering = standIn(
    withGrandchild(
      false,
      `send({ id: 1, result: {} }); send(${JSON.stringify(answer(limits(WEEK)))}); process.exit(0);`,
    ),
  );
  const stubborn = standIn(`process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`);
  try {
    await readCodexProgram({ command: answering.program, grace: 200 });
    await assert.rejects(readCodexProgram({ command: stubborn.program, timeout: 300, grace: 200 }), /unavailable/);
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    process.kill = real;
    answering.remove();
    stubborn.remove();
  }
  assert.deepEqual(
    signals.filter(([pid]) => pid <= 0),
    [],
    "no signal from this process went to a process group",
  );
});

test("Pi's process killed outright still ends the helper's whole group", async () => {
  const s = standIn(withGrandchild(true, "setInterval(() => {}, 1000);"));
  const reader = new URL("../../lib/subscription-usage-reader.mjs", import.meta.url).href;
  const host = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { readCodexProgram } from ${JSON.stringify(reader)}; readCodexProgram({ command: ${JSON.stringify(s.program)} }).catch(() => {}); setInterval(() => {}, 1000);`,
    ],
    { stdio: "ignore" },
  );
  let grandchild = 0;
  let helper = 0;
  try {
    const marker = join(s.dir, "pid.grandchild");
    for (let i = 0; i < 250 && !(existsSync(marker) && readFileSync(marker, "utf8")); i++)
      await new Promise((r) => setTimeout(r, 20));
    grandchild = Number(readFileSync(marker, "utf8"));
    helper = s.pid();
    host.kill("SIGKILL");
    for (let i = 0; i < 100 && (alive(helper) || alive(grandchild)); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(helper), false, "the helper has ended");
    assert.equal(alive(grandchild), false, "the helper's child, which ignores TERM, has ended");
  } finally {
    for (const pid of [helper, grandchild]) if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
    host.kill("SIGKILL");
    s.remove();
  }
});

test("an answer the helper wrote before its exit was reported is still read", async () => {
  // The helper hands its answer to a child on the same output and exits at once, so the keeper reports the exit
  // before the answer arrives. The exit counts as no answer only once the output has ended.
  const s = standIn(`
const { spawn } = require("node:child_process");
onLine((m) => {
  if (m.id === 1) send({ id: 1, result: {} });
  if (m.id === 2) {
    spawn(process.execPath, [pidFile + ".late.js"], { stdio: ["ignore", "inherit", "ignore"] });
    process.exit(0);
  }
});
setInterval(() => {}, 1000);`);
  try {
    writeFileSync(
      join(s.dir, "pid.late.js"),
      `setTimeout(() => process.stdout.write(${JSON.stringify(JSON.stringify(answer(limits(WEEK))))} + "\\n"), 300);`,
    );
    const result = await readCodexProgram({ command: s.program, grace: 200 });
    assert.equal(result.rateLimits.primary.usedPercent, 65);
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
  }
});

test("a helper that exits without answering still fails at once when its output ends with it", async () => {
  const s = standIn("process.exit(3);");
  try {
    const started = Date.now();
    await assert.rejects(readCodexProgram({ command: s.program, grace: 200 }), /unavailable/);
    assert.ok(Date.now() - started < 2000, "no wait for the time limit");
  } finally {
    s.remove();
  }
});

test("a group member still running keeps the reading pending until the keeper sends KILL; settled means every member has been sent SIGKILL, not that each has finished exiting", async () => {
  const s = standIn(withGrandchild(true, `process.on("SIGTERM", () => {}); fs.writeFileSync(pidFile + ".ready", "");`));
  let grandchild = 0;
  try {
    const controller = new AbortController();
    let settled = false;
    const reading = readCodexProgram({ command: s.program, signal: controller.signal, grace: 400 })
      .catch(() => undefined)
      .finally(() => {
        settled = true;
      });
    const ready = join(s.dir, "pid.ready");
    for (let i = 0; i < 250 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 20));
    grandchild = Number(readFileSync(join(s.dir, "pid.grandchild"), "utf8"));
    controller.abort();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(settled, false, "the helper and its child ignore TERM, so the reading is still pending");
    assert.equal(alive(grandchild), true);
    await reading;
    for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise((r) => setTimeout(r, 20));
    // SIGKILL cannot be ignored, so the child runs no more code; the kernel may still be tearing it down when the reading
    // settles, so this waits for that rather than asserting it already happened.
    assert.equal(alive(grandchild), false, "the child was sent KILL with the group");
    assert.equal(alive(s.pid()), false);
  } finally {
    if (grandchild > 0 && alive(grandchild)) process.kill(grandchild, "SIGKILL");
    s.remove();
  }
});

test("a reading settles once the keeper has exited, never at the instant the control pipe closes", async () => {
  // The stand-in records its parent, the keeper. When the reading settles, Pi has already collected the keeper: its pid
  // answers nothing. A reading that settled when the pipe closed would find the keeper still there.
  const s = standIn(`fs.writeFileSync(pidFile + ".keeper", String(process.ppid));
process.on("SIGTERM", () => {});
fs.writeFileSync(pidFile + ".ready", "");
setInterval(() => {}, 1000);`);
  try {
    const controller = new AbortController();
    /** @type {boolean | undefined} */
    let keeperThere;
    let keeper = 0;
    const reading = readCodexProgram({ command: s.program, signal: controller.signal, grace: 200 }).catch(() => {
      try {
        process.kill(keeper, 0);
        keeperThere = true;
      } catch (error) {
        keeperThere = /** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH";
      }
    });
    const ready = join(s.dir, "pid.ready");
    for (let i = 0; i < 250 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 20));
    keeper = Number(readFileSync(join(s.dir, "pid.keeper"), "utf8"));
    assert.ok(keeper > 1 && keeper !== process.pid);
    controller.abort();
    await reading;
    assert.equal(keeperThere, false, "the keeper had exited and been collected when the reading settled");
  } finally {
    s.remove();
  }
});

test("an abort ends the helper at once", async () => {
  const s = standIn(`setInterval(() => {}, 1000);`);
  try {
    const controller = new AbortController();
    const reading = readCodexProgram({ command: s.program, signal: controller.signal });
    for (let i = 0; i < 100 && !existsSync(join(s.dir, "pid")); i++) await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await assert.rejects(reading, /unavailable/);
    assert.equal(alive(s.pid()), false);
    const already = new AbortController();
    already.abort();
    await assert.rejects(readCodexProgram({ command: s.program, signal: already.signal }), /unavailable/);
  } finally {
    s.remove();
  }
});

test("a missing program rejects, and PATH lookup takes the first executable codex, skipping relative folders", async () => {
  await assert.rejects(readCodexProgram({ command: join(tmpdir(), "no-such-folder", "codex") }), /unavailable/);
  const first = standIn("");
  const second = standIn("");
  const plain = tempDir("codex-not-executable-");
  writeFileSync(join(plain, "codex"), "not a program", { mode: 0o644 });
  try {
    assert.equal(locateCodexProgram(["relative/bin", plain, first.bin, second.bin].join(":")), first.program);
    assert.equal(locateCodexProgram(["", plain].join(":")), undefined);
    assert.equal(locateCodexProgram(""), undefined);
    // Every test process has the exit-at-once stand-in first on PATH, never the real program.
    assert.equal(findCodexProgram(), process.env.PI_MIDNIGHT_TEST_CODEX_GUARD);
  } finally {
    first.remove();
    second.remove();
    rmSync(plain, { recursive: true, force: true });
  }
});

// ---------- The order: the program first, then Pi's OpenAI Codex (legacy) sign-in, then nothing

const LEGACY_BODY = {
  plan_type: "plus",
  rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: RESETS } },
};
/** A stand-in fetch for ChatGPT's usage endpoint. @param {string[]} requests @returns {any} */
const fetchLegacy = (requests) => async (url) => {
  requests.push(url);
  return { ok: true, url: undefined, body: new Response(JSON.stringify(LEGACY_BODY)).body };
};

/** The source key identify gives `ctx`: what its reading is read from, and so its cache record and lock. */
const sourceKeyOf = async (/** @type {any} */ ctx, /** @type {() => string | undefined} */ findProgram) =>
  /** @type {any} */ (await identify(ctx, { findProgram })).sourceKey;

function ctxFor(provider, { legacy }) {
  return {
    mode: "tui",
    hasUI: true,
    model: { provider, id: "example-model" },
    sessionManager: { getSessionId: () => "s1" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getAll: () => [
        { provider: "openai", id: "example-model" },
        ...(legacy ? [{ provider: "openai-codex", id: "example-model" }] : []),
      ],
      getProviderAuth: async (id) =>
        id === "openai-codex" && !legacy ? undefined : { source: "OAuth", auth: { apiKey: `${id}-token` } },
      getApiKeyAndHeaders: async (model) => ({ ok: true, apiKey: `${model.provider}-token`, headers: {} }),
    },
  };
}

test("setup's closing words explain how to see ChatGPT usage with one Pi sign-in", async () => {
  const { SETUP_DONE } = await import("../../lib/settings.mjs");
  const text = SETUP_DONE.join("\n");
  assert.match(text, /regular "OpenAI" sign-in.*Codex command-line program.*signed in/);
  assert.match(text, /Without the program.*\/login openai-codex.*both/);
  assert.ok(text.indexOf("/login openai-codex") > text.indexOf("Codex command-line program"), text);
  assert.doesNotMatch(text, /\(legacy\)/);
  const setup = readFileSync(new URL("../../script/setup.mjs", import.meta.url), "utf8");
  assert.match(setup, /for \(const line of SETUP_DONE\) say\(line\)/, "setup ends with these words");
  assert.doesNotMatch(setup, /OpenAI Codex|\/login openai-codex/, "and gives no other sign-in instruction");
});

test("readerFor: either ChatGPT sign-in reads when the program is found or Pi has the legacy sign-in, and no other provider changes", () => {
  const none = () => undefined;
  const found = () => "/opt/example/bin/codex";
  for (const provider of ["openai", "openai-codex"]) {
    const program = ctxFor(provider, { legacy: false }).modelRegistry;
    const legacy = ctxFor(provider, { legacy: true }).modelRegistry;
    assert.equal(readerFor({ provider }, program, found), "chatgpt", `${provider}: the program alone`);
    assert.equal(readerFor({ provider }, legacy, none), "chatgpt", `${provider}: the legacy sign-in alone`);
    if (provider === "openai")
      assert.equal(readerFor({ provider }, program, none), undefined, "neither: no reader, so `subscription`");
  }
  const registry = ctxFor("openai", { legacy: true }).modelRegistry;
  for (const provider of ["anthropic", "github-copilot", "google"])
    assert.equal(readerFor({ provider }, registry, found), undefined, provider);
  assert.equal(readerFor({ provider: "xai" }, registry, found), "xai");
  const key = { ...registry, isUsingOAuth: () => false };
  assert.equal(readerFor({ provider: "openai" }, key, found), undefined, "an API key never reads");
});

test("1. the program first: its figures show, and the legacy sign-in is not used", async () => {
  const s = speaking(answer(limits(FIVE, WEEK)));
  try {
    const requests = [];
    for (const legacy of [false, true]) {
      const value = await collectChatgpt(ctxFor("openai", { legacy }), "openai", undefined, {
        findProgram: () => s.program,
        fetcher: fetchLegacy(requests),
      });
      assert.equal(value.plan, "promax");
      assert.equal(value.rows.length, 2);
    }
    assert.deepEqual(requests, [], "no request through the legacy sign-in");
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
  }
});

test("2. the program failing falls to the legacy sign-in: figures still show, and the helper was ended", async (t) => {
  for (const script of [
    `onLine((m) => { if (m.id === 1) send({ id: 1, error: { message: "not signed in" } }); }); setInterval(() => {}, 1000);`,
    `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);`,
  ]) {
    const s = standIn(script);
    try {
      const requests = [];
      const value = await collectChatgpt(ctxFor("openai", { legacy: true }), "openai", undefined, {
        findProgram: () => s.program,
        fetcher: fetchLegacy(requests),
        read: (options) => readCodexProgram({ ...options, timeout: 3000, grace: 200 }),
      });
      assert.equal(value.plan, "plus");
      assert.equal(requests.length, 1);
      const pid = s.pid();
      assert.ok(pid > 0);
      await waitForExit(pid, t.signal);
      assert.equal(alive(pid), false, "the helper was ended");
    } finally {
      s.remove();
    }
  }
  // No program on PATH: the legacy sign-in alone.
  const requests = [];
  const value = await collectChatgpt(ctxFor("openai-codex", { legacy: true }), "openai-codex", undefined, {
    findProgram: () => undefined,
    fetcher: fetchLegacy(requests),
  });
  assert.equal(value.plan, "plus");
});

test("a Codex program path that changes on PATH while the helper runs is noticed, and the reading is not stored", async () => {
  const ctx = ctxFor("openai", { legacy: false });
  let found = "/opt/a/codex";
  const findProgram = () => found;
  const sourceKey = /** @type {any} */ (await identify(ctx, { findProgram })).sourceKey;
  await assert.rejects(
    collectChatgpt(ctx, "openai", undefined, {
      findProgram,
      sourceKey,
      // The helper answers, and meanwhile PATH now finds another program.
      read: async () => {
        found = "/opt/b/codex";
        return answer(limits(FIVE, WEEK)).result;
      },
    }),
    /sources changed/,
  );
});

test("3. neither: no binding, so no reading and the line shows `subscription`", async () => {
  const ctx = ctxFor("openai", { legacy: false });
  assert.equal(await identify(ctx, { findProgram: () => undefined }), undefined);
  const s = standIn(
    `onLine((m) => { if (m.id === 1) send({ id: 1, error: { message: "not signed in" } }); }); setInterval(() => {}, 1000);`,
  );
  try {
    // A program that fails with no legacy sign-in behind it gives no figures.
    await assert.rejects(
      collectChatgpt(ctx, "openai", undefined, {
        findProgram: () => s.program,
        read: readCodexProgram,
      }),
    );
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
  }
});

test("the source key changes with the program found and with the legacy sign-in, and finding the program starts nothing", async () => {
  const a = await sourceKeyOf(ctxFor("openai", { legacy: false }), () => "/opt/a/codex");
  const b = await sourceKeyOf(ctxFor("openai", { legacy: false }), () => "/opt/b/codex");
  const c = await sourceKeyOf(ctxFor("openai", { legacy: true }), () => "/opt/a/codex");
  const d = await sourceKeyOf(ctxFor("openai-codex", { legacy: true }), () => "/opt/a/codex");
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.equal(c, d, "both of Pi's ChatGPT sign-ins share one source key and one reading per window");
});

test("a failing program costs at most one helper per read window, across refreshes", async () => {
  const s = standIn(
    `onLine((m) => { if (m.id === 1) send({ id: 1, error: { message: "not signed in" } }); }); setInterval(() => {}, 1000);`,
  );
  const cacheDir = tempDir("codex-cache-");
  let clock = 1_800_000_000_000;
  try {
    const ctx = ctxFor("openai", { legacy: true });
    const findProgram = () => s.program;
    const fingerprint = await sourceKeyOf(ctx, findProgram);
    const options = {
      cacheDir,
      now: () => clock,
      findProgram,
      fetch: fetchLegacy([]),
      readProgram: readCodexProgram,
    };
    for (let i = 0; i < 4; i++) {
      const value = await startLookup("chatgpt", "openai", fingerprint, ctx, options).result;
      assert.notEqual(value, BUSY);
      assert.equal(value.plan, "plus");
      clock += 30_000;
    }
    const starts = () => s.received().filter((m) => m.argv).length;
    assert.equal(starts(), 1, "one helper in the first five minutes");
    clock += 300_000;
    await startLookup("chatgpt", "openai", fingerprint, ctx, options).result;
    assert.equal(starts(), 2, "tried again after the read window");
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

// A time limit of 1 ms ends the helper before it starts, as a busy computer can with 300 ms; 300 ms lets it start.
for (const limit of [1, 300])
  test(`a legacy sign-in that changes account while the helper fails is never stored under the first account (${limit} ms limit)`, async () => {
    const s = standIn(`setInterval(() => {}, 1000);`);
    const cacheDir = tempDir("codex-cache-");
    let token = "account-a-token";
    const ctx = {
      ...ctxFor("openai", { legacy: true }),
    };
    ctx.modelRegistry = {
      ...ctx.modelRegistry,
      getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: token } }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token, headers: {} }),
    };
    const clock = 1_800_000_000_000;
    try {
      const findProgram = () => s.program;
      const first = await sourceKeyOf(ctx, findProgram);
      const requests = [];
      const options = {
        cacheDir,
        now: () => clock,
        findProgram,
        fetch: fetchLegacy(requests),
        // The person signs in to another account while the helper is still running out its time.
        readProgram: (/** @type {any} */ read) => {
          token = "account-b-token";
          return readCodexProgram({ ...read, timeout: limit, grace: 100 });
        },
      };
      const value = await startLookup("chatgpt", "openai", first, ctx, options).result;
      assert.notEqual(value.plan, "plus", "account B's figures are not given as account A's");
      const stored = JSON.parse(readFileSync(join(cacheDir, `${cacheKey("chatgpt", first)}.json`), "utf8"));
      assert.notEqual(stored.value?.plan, "plus", "nor stored under account A's binding");
      token = "account-a-token";
      const again = await startLookup("chatgpt", "openai", first, ctx, { ...options, readProgram: readCodexProgram })
        .result;
      assert.notEqual(again.plan, "plus", "back on account A, account B's figures never show");
      const pid = s.startedPid();
      assert.ok(pid === undefined || !alive(pid), "the helper has ended, or never started");
    } finally {
      s.remove();
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

test("the controller publishes the program's figures for an `openai` model with no legacy sign-in, and dispose ends a helper in flight", async () => {
  const s = speaking(answer(limits(WEEK)));
  const cacheDir = tempDir("codex-cache-");
  const events = [];
  const pi = { events: { emit: (_name, value) => events.push(value) } };
  try {
    const controller = createUsageController(pi, { cacheDir, findProgram: () => s.program });
    controller.select(ctxFor("openai", { legacy: false }));
    for (let i = 0; i < 200 && !events.some((e) => e.status === "available"); i++)
      await new Promise((r) => setTimeout(r, 20));
    const shown = events.find((e) => e.status === "available");
    assert.equal(shown?.provider, "openai");
    assert.equal(shown?.plan, "promax");
    assert.ok(!JSON.stringify(events).includes("account-placeholder"));
    controller.dispose();
    assert.equal(alive(s.pid()), false);
  } finally {
    s.remove();
    rmSync(cacheDir, { recursive: true, force: true });
  }
  const slow = standIn(`setInterval(() => {}, 1000);`);
  const cache2 = tempDir("codex-cache-");
  try {
    const controller = createUsageController(pi, { cacheDir: cache2, findProgram: () => slow.program });
    controller.select(ctxFor("openai", { legacy: false }));
    for (let i = 0; i < 100 && !existsSync(join(slow.dir, "pid")); i++) await new Promise((r) => setTimeout(r, 20));
    controller.dispose();
    for (let i = 0; i < 100 && alive(slow.pid()); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(slow.pid()), false, "Pi closing or reloading ends the helper");
  } finally {
    slow.remove();
    rmSync(cache2, { recursive: true, force: true });
  }
});

test("the Codex program runs none of the opened folder's programs, and does not start in that folder", async () => {
  // As npm installs it: `env` looks for Node on PATH, where a relative or an empty entry means the current folder.
  const dir = tempDir("codex-by-env-");
  const [bin, opened] = [join(dir, "bin"), join(dir, "opened")];
  mkdirSync(bin);
  mkdirSync(join(opened, "node_modules/.bin"), { recursive: true });
  const [ran, seen] = [join(dir, "ran"), join(dir, "seen.json")];
  const program = join(bin, "codex");
  writeFileSync(
    program,
    `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify([process.cwd(), process.env.PATH, process.env.KEPT]));\n`,
    { mode: 0o755 },
  );
  for (const folder of [opened, join(opened, "node_modules/.bin")])
    for (const name of ["node", "codex"])
      writeFileSync(join(folder, name), `#!/bin/sh\necho ran >> "${ran}"\n`, { mode: 0o755 });
  const usual = `${dirname(process.execPath)}:/usr/bin:/bin`;
  const before = { cwd: process.cwd(), path: process.env.PATH };
  process.env.KEPT = "yes";
  process.chdir(opened);
  try {
    for (const relative of ["./node_modules/.bin", "node_modules/.bin", "", "."]) {
      assert.equal(locateCodexProgram(`${relative}:${bin}`), program, `${relative} before the program`);
      assert.equal(locateCodexProgram(`${relative}:/no-such-folder`), undefined, `${relative} alone`);
    }
    for (const PATH of [`./node_modules/.bin:${usual}`, `:${usual}`, `.:${usual}:`]) {
      process.env.PATH = PATH;
      await assert.rejects(readCodexProgram({ command: program }), /unavailable/);
      assert.ok(!existsSync(ran), PATH);
      assert.deepEqual(JSON.parse(readFileSync(seen, "utf8")), ["/", usual, "yes"], PATH);
      rmSync(seen);
    }
  } finally {
    process.chdir(before.cwd);
    process.env.PATH = before.path;
    delete process.env.KEPT;
  }
});
