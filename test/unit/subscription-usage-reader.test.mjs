// The shared subscription usage reader: one self-contained file other packages copy unchanged, and the cache and lock
// folders every copy shares, so an account is read once per window whichever package asks.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { getEventListeners } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { defaultCacheDir, defaultLockDir, readUsage, usageBinding } from "../../lib/subscription-usage-reader.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const libDir = fileURLToPath(new URL("../../lib/", import.meta.url));
const source = readFileSync(join(libDir, "subscription-usage-reader.mjs"), "utf8");

test("the shared reader imports nothing but Node, so a copy works in any package", () => {
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1]);
  assert.ok(specifiers.length > 0);
  for (const specifier of specifiers) assert.match(specifier, /^node:/, `${specifier} is not a Node module`);
  assert.doesNotMatch(source, /\bimport\(/, "no dynamic import");
});

test("the shared reader's record names its file, version and sha256", () => {
  const record = JSON.parse(readFileSync(join(libDir, "subscription-usage-reader.json"), "utf8"));
  assert.equal(record.file, "subscription-usage-reader.mjs");
  assert.match(record.version, /^\d+\.\d+\.\d+$/);
  assert.equal(record.sha256, createHash("sha256").update(source).digest("hex"));
  assert.match(
    source,
    new RegExp(`version ${record.version.replaceAll(".", "\\.")}\\b`),
    "the header names the version",
  );
});

test("the cache and lock folders belong to no package, and follow the XDG folders when set", () => {
  assert.equal(defaultCacheDir({ HOME: "/home/example" }).endsWith(join(".cache", "subscription-usage")), true);
  assert.equal(defaultLockDir({}).endsWith(join(".local", "state", "subscription-usage")), true);
  assert.equal(defaultCacheDir({ XDG_CACHE_HOME: "/x/cache" }), join("/x/cache", "subscription-usage"));
  assert.equal(defaultLockDir({ XDG_STATE_HOME: "/x/state" }), join("/x/state", "subscription-usage"));
});

test("readUsage takes one reading for a model on Pi's own sign-in, and a second caller in the window reuses it", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  // The reader checks the period against the real clock, so the week is the current one.
  const day = 24 * 60 * 60_000;
  const week = {
    type: "USAGE_PERIOD_TYPE_WEEKLY",
    start: new Date(Date.now() - day).toISOString(),
    end: new Date(Date.now() + 6 * day).toISOString(),
  };
  let requests = 0;
  /** @param {string} url */
  const fetcher = async (url) => {
    requests++;
    const payload = url.includes("billing")
      ? { config: { creditUsagePercent: 22, currentPeriod: week } }
      : { subscription_tier_display: "SuperGrok" };
    // The shape a fetch answer has once the reader checks it was not redirected.
    return { ok: true, url: undefined, body: new Response(JSON.stringify(payload)).body };
  };
  const ctx = {
    model: { provider: "xai", id: "grok-4.6" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: "xai-oauth-example" } }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "xai-oauth-example", headers: {} }),
    },
  };
  const options = { cacheDir, fetch: fetcher, findProgram: () => undefined };
  const first = await readUsage(ctx, options);
  assert.equal(first?.status, "available", JSON.stringify(first));
  assert.equal(first?.provider, "xai");
  assert.equal(first?.rows?.[0]?.usedPercent, 22);
  const second = await readUsage(ctx, options);
  assert.equal(second?.status, "available");
  assert.equal(requests, 2, "billing and settings once, then the shared reading");
  assert.equal(
    await readUsage({ ...ctx, modelRegistry: { ...ctx.modelRegistry, isUsingOAuth: () => false } }, options),
    undefined,
    "an API key has no subscription reading",
  );
});

/** A Pi registry whose xAI sign-in is `state.token`, and a Grok answer for the current week. */
function grokFixture() {
  const day = 24 * 60 * 60_000;
  const week = {
    type: "USAGE_PERIOD_TYPE_WEEKLY",
    start: new Date(Date.now() - day).toISOString(),
    end: new Date(Date.now() + 6 * day).toISOString(),
  };
  const state = { token: "xai-oauth-account-a", requests: 0 };
  const ctx = {
    model: { provider: "xai", id: "grok-4.6" },
    modelRegistry: {
      isUsingOAuth: () => true,
      getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: state.token } }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: state.token, headers: {} }),
    },
  };
  /** @param {string} url */
  const fetcher = async (url) => {
    state.requests++;
    const payload = url.includes("billing")
      ? { config: { creditUsagePercent: 22, currentPeriod: week } }
      : { subscription_tier_display: "SuperGrok" };
    return { ok: true, url: undefined, body: new Response(JSON.stringify(payload)).body };
  };
  return { ctx, state, fetcher };
}

test("readUsage never returns one account's figures after the sign-in switches to another during the read", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  const { ctx, state, fetcher } = grokFixture();
  const options = { cacheDir, fetch: fetcher, findProgram: () => undefined };
  assert.equal((await readUsage(ctx, options))?.status, "available", "account A's reading, now cached");
  // The sign-in changes to account B while the shared read serves A's cached reading.
  const switched = await readUsage(ctx, {
    ...options,
    now: () => {
      state.token = "xai-oauth-account-b";
      return Date.now();
    },
  });
  assert.notEqual(switched?.status, "available", JSON.stringify(switched));
  assert.equal(switched?.rows, undefined, "no figures from account A");
});

test("readUsage starts no read for a signal already stopped, and leaves no listener on the signal", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  const { ctx, state, fetcher } = grokFixture();
  const stopped = new AbortController();
  stopped.abort();
  const result = await readUsage(ctx, {
    cacheDir,
    fetch: fetcher,
    findProgram: () => undefined,
    signal: stopped.signal,
  });
  assert.notEqual(result?.status, "available");
  assert.equal(state.requests, 0, "nothing was asked of the provider");
  const live = new AbortController();
  await readUsage(ctx, { cacheDir, fetch: fetcher, findProgram: () => undefined, signal: live.signal });
  assert.equal(getEventListeners(live.signal, "abort").length, 0, "the abort listener is removed when the read ends");
});

test("a reading names the sign-in binding it was checked against, so a caller can compare it with the current one", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  const { ctx, state, fetcher } = grokFixture();
  const options = { cacheDir, fetch: fetcher, findProgram: () => undefined };
  const result = /** @type {any} */ (await readUsage(ctx, options));
  assert.equal(result?.status, "available");
  const current = await usageBinding(ctx, options);
  assert.equal(typeof current, "string");
  assert.equal(result.binding, current, "the reading's binding is the current sign-in's");
  state.token = "xai-oauth-account-b";
  assert.notEqual(await usageBinding(ctx, options), result.binding, "another sign-in is another binding");
  assert.equal(await usageBinding({ ...ctx, model: { provider: "example", id: "x" } }, options), undefined);
});

// ---------- Whose account a ChatGPT reading belongs to

const jwt = (/** @type {any} */ payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
const accountToken = (/** @type {string} */ id) => jwt({ "https://api.openai.com/auth": { chatgpt_account_id: id } });
const programAnswer = (/** @type {string | undefined} */ accountId) => ({
  rateLimits: {
    limitId: "codex",
    primary: { usedPercent: 65, windowDurationMins: 10080, resetsAt: 1_900_000_000 },
    secondary: null,
    planType: "promax",
  },
  ...(accountId ? { accountId } : {}),
});

/**
 * A Pi registry with the "OpenAI" sign-in, whose token names no account, and, when `state.legacy` names an account, the
 * "OpenAI Codex (legacy)" sign-in, whose token names it. `provider` is the model's.
 * @param {string} provider @param {{ legacy?: string, signedIn?: boolean }} state
 */
function chatgptFixture(provider, state) {
  const token = (/** @type {string} */ id) =>
    id === "openai-codex" ? accountToken(String(state.legacy)) : "openai-opaque";
  const has = (/** @type {string} */ id) => state.signedIn !== false && (id !== "openai-codex" || !!state.legacy);
  return {
    model: { provider, id: "example-model" },
    modelRegistry: {
      isUsingOAuth: (/** @type {any} */ m) => has(m.provider),
      getAll: () => [
        { provider: "openai", id: "example-model" },
        { provider: "openai-codex", id: "example-model" },
      ],
      getProviderAuth: async (/** @type {string} */ id) =>
        has(id) ? { source: "OAuth", auth: { apiKey: token(id) } } : undefined,
      getApiKeyAndHeaders: async (/** @type {any} */ m) =>
        has(m.provider) ? { ok: true, apiKey: token(m.provider), headers: {} } : { ok: false },
    },
  };
}

const failingFetch = async () => {
  throw new Error("offline");
};

test("a ChatGPT reading says whether its account is proven to be the current sign-in's", async () => {
  const program = () => "/opt/example/bin/codex";
  // The legacy sign-in names account A, and the Codex program reports account A: proven.
  const proven = /** @type {any} */ (
    await readUsage(chatgptFixture("openai-codex", { legacy: "account-a" }), {
      cacheDir: join(tempDir("usage-reader-"), "shared"),
      findProgram: program,
      readProgram: async () => programAnswer("account-a"),
      fetch: failingFetch,
    })
  );
  assert.equal(proven?.status, "available", JSON.stringify(proven));
  assert.equal(proven.accountProven, true);
  // Pi's "OpenAI" sign-in names no account, so the program's figures are shown but not proven.
  const shown = /** @type {any} */ (
    await readUsage(chatgptFixture("openai", {}), {
      cacheDir: join(tempDir("usage-reader-"), "shared"),
      findProgram: program,
      readProgram: async () => programAnswer("account-a"),
      fetch: failingFetch,
    })
  );
  assert.equal(shown?.status, "available", JSON.stringify(shown));
  assert.equal(shown.accountProven, false);
  // A program that names no account proves nothing either.
  const silent = /** @type {any} */ (
    await readUsage(chatgptFixture("openai-codex", { legacy: "account-a" }), {
      cacheDir: join(tempDir("usage-reader-"), "shared"),
      findProgram: program,
      readProgram: async () => programAnswer(undefined),
      fetch: failingFetch,
    })
  );
  assert.equal(silent?.status, "available", JSON.stringify(silent));
  assert.equal(silent.accountProven, false);
  // A Grok reading is bound to the xAI sign-in itself.
  const { ctx, fetcher } = grokFixture();
  const grok = /** @type {any} */ (
    await readUsage(ctx, {
      cacheDir: join(tempDir("usage-reader-"), "shared"),
      fetch: fetcher,
      findProgram: () => undefined,
    })
  );
  assert.equal(grok?.accountProven, true);
});

test("the Codex program's figures for another account than the sign-in's are never returned", async () => {
  const reading = /** @type {any} */ (
    await readUsage(chatgptFixture("openai-codex", { legacy: "account-b" }), {
      cacheDir: join(tempDir("usage-reader-"), "shared"),
      findProgram: () => "/opt/example/bin/codex",
      readProgram: async () => programAnswer("account-a"),
      fetch: failingFetch,
    })
  );
  assert.notEqual(reading?.status, "available", JSON.stringify(reading));
  assert.equal(reading?.rows, undefined, "no figures from account A");
});

test("switching OpenAI accounts with the same Codex program gives a new binding, never the old account's figures", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  const state = { legacy: "account-a" };
  const ctx = chatgptFixture("openai-codex", state);
  let programAccount = "account-a";
  const options = {
    cacheDir,
    findProgram: () => "/opt/example/bin/codex",
    readProgram: async () => programAnswer(programAccount),
    fetch: failingFetch,
  };
  const first = /** @type {any} */ (await readUsage(ctx, options));
  assert.equal(first?.accountProven, true, JSON.stringify(first));
  state.legacy = "account-b";
  assert.notEqual(await usageBinding(ctx, options), first.binding, "another account is another binding");
  const after = /** @type {any} */ (await readUsage(ctx, options));
  assert.equal(after?.rows, undefined, "the program still reports account A, so nothing is shown for B");
  programAccount = "account-b";
  const b = /** @type {any} */ (await readUsage(ctx, { ...options, now: () => Date.now() + 301_000 }));
  assert.equal(b?.accountProven, true, "once the program reports account B, B's figures show");
});

test("a sign-out while the binding is being looked up gives no reading", async () => {
  const state = { legacy: undefined, signedIn: true };
  const ctx = chatgptFixture("openai", state);
  const registry = ctx.modelRegistry;
  const lookup = registry.getApiKeyAndHeaders;
  // The sign-out lands while Pi answers the last registry lookup.
  registry.getApiKeyAndHeaders = async (/** @type {any} */ m) => {
    const answer = await lookup(m);
    state.signedIn = false;
    return answer;
  };
  const options = {
    cacheDir: join(tempDir("usage-reader-"), "shared"),
    findProgram: () => "/opt/example/bin/codex",
    readProgram: async () => programAnswer(undefined),
    fetch: failingFetch,
  };
  assert.equal(await usageBinding(ctx, options), undefined);
  state.signedIn = true;
  const reading = /** @type {any} */ (await readUsage(ctx, options));
  assert.notEqual(reading?.status, "available", JSON.stringify(reading));
});

test("a read stopped while it runs resolves as unavailable, even when Pi's context has gone stale", async () => {
  const { ctx, fetcher } = grokFixture();
  const stop = new AbortController();
  let stale = false;
  const live = ctx;
  const proxy = {
    get model() {
      if (stale) throw new Error("This extension context is stale");
      return live.model;
    },
    get modelRegistry() {
      if (stale) throw new Error("This extension context is stale");
      return live.modelRegistry;
    },
  };
  const reading = await readUsage(proxy, {
    cacheDir: join(tempDir("usage-reader-"), "shared"),
    findProgram: () => undefined,
    signal: stop.signal,
    fetch: async (/** @type {string} */ url) => {
      // Pi's session ends during the request: the read is stopped and the context goes stale.
      stop.abort();
      stale = true;
      return fetcher(url);
    },
  });
  assert.notEqual(/** @type {any} */ (reading)?.status, "available");
});

test("a cache record that is not a regular file, such as a FIFO, is skipped without waiting", async () => {
  const root = tempDir("usage-reader-");
  const cacheDir = join(root, "shared");
  mkdirSync(cacheDir, { recursive: true });
  // A FIFO as the cache record, and another as the lock file's holder record.
  for (const name of ["xai-f.json", "xai-g.lock"])
    assert.equal(spawnSync("mkfifo", [join(cacheDir, name)]).status, 0, "mkfifo");
  const started = Date.now();
  // A FIFO with no writer blocks a plain read forever; the test runs it in a child so a hang fails, not freezes.
  const reader = new URL("../../lib/subscription-usage-reader.mjs", import.meta.url).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { sharedCollect } from ${JSON.stringify(reader)};
const opts = { cacheDir: ${JSON.stringify(cacheDir)}, lockDir: ${JSON.stringify(cacheDir)}, binding: () => "b", collect: async () => ({}) };

const f = await sharedCollect("xai-f", "xai", opts);
const g = await sharedCollect("xai-g", "xai", opts);
process.stdout.write(String(f.status) + " " + String(g.busy));`,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.ok(Date.now() - started < 10_000, "it did not wait on the FIFO");
  assert.equal(child.signal, null, child.stderr);
  assert.equal(child.stdout, "unavailable true", child.stderr);
});

// ---------- Interleavings: a sign-in event at each await point of a read

const LEGACY_USAGE = {
  plan_type: "plus",
  rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: 1_900_000_000 } },
};
const accountOf = (/** @type {string} */ token) => {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))["https://api.openai.com/auth"]
      .chatgpt_account_id;
  } catch {
    return undefined;
  }
};

/**
 * Pi's two ChatGPT sign-ins, the Codex program and ChatGPT's usage endpoint, each answering after an await. `state.at`
 * names the await, counted from 1, at which `state.fire` runs: while Pi looks something up, before it answers, which
 * is the only place an event can land in a read. Pi then answers from the state after the event.
 * @param {"openai" | "openai-codex"} provider @param {string | undefined} reply the Codex program's account
 */
function interleaving(provider, reply) {
  const state = {
    provider,
    legacy: "account-a",
    signedIn: true,
    step: 0,
    at: -1,
    fire: () => {},
    /** @type {string | undefined} */ fetched: undefined,
    /** @type {(string | undefined)[]} */ fetchedAll: [],
    /** @type {(string | undefined)[]} */ legacySeen: [],
    programStarts: 0,
    openaiToken: "openai-opaque",
    program: "/opt/example/bin/codex",
  };
  const models = {
    openai: { provider: "openai", id: "example-model" },
    "openai-codex": { provider: "openai-codex", id: "example-model" },
  };
  const pause = async () => {
    state.step += 1;
    await Promise.resolve();
    if (state.step === state.at) state.fire();
  };
  const has = (/** @type {string} */ id) => state.signedIn && (id !== "openai-codex" || !!state.legacy);
  const token = (/** @type {string} */ id) => (id === "openai-codex" ? accountToken(state.legacy) : state.openaiToken);
  const ctx = {
    get model() {
      return models[state.provider];
    },
    modelRegistry: {
      isUsingOAuth: (/** @type {any} */ m) => has(m.provider),
      getAll: () => Object.values(models),
      getProviderAuth: async (/** @type {string} */ id) => {
        await pause();
        if (id === "openai-codex") state.legacySeen.push(has(id) ? state.legacy : undefined);
        return has(id) ? { source: "OAuth", auth: { apiKey: token(id) } } : undefined;
      },
      getApiKeyAndHeaders: async (/** @type {any} */ m) => {
        await pause();
        return has(m.provider) ? { ok: true, apiKey: token(m.provider), headers: {} } : { ok: false };
      },
    },
  };
  const options = {
    findProgram: () => state.program,
    readProgram: async () => {
      state.programStarts += 1;
      const answer = programAnswer(reply);
      await pause();
      return answer;
    },
    fetch: async (/** @type {string} */ _url, /** @type {any} */ init) => {
      state.fetched = accountOf(String(init.headers.Authorization).replace(/^Bearer /, ""));
      state.fetchedAll.push(state.fetched);
      await pause();
      return { ok: true, url: undefined, body: new Response(JSON.stringify(LEGACY_USAGE)).body };
    },
  };
  return { state, ctx, options };
}

// Each event, the model it starts from, and whether it changes only a source of figures, not the requesting sign-in.
const EVENTS = /** @type {const} */ ([
  [
    "the model moves from the legacy sign-in to OpenAI",
    "openai-codex",
    (/** @type {any} */ s) => (s.provider = "openai"),
    false,
  ],
  [
    "the model moves from OpenAI to the legacy sign-in",
    "openai",
    (/** @type {any} */ s) => (s.provider = "openai-codex"),
    false,
  ],
  [
    "the legacy sign-in moves from account A to B",
    "openai-codex",
    (/** @type {any} */ s) => (s.legacy = "account-b"),
    false,
  ],
  [
    "the legacy sign-in, a source here, moves from account A to B",
    "openai",
    (/** @type {any} */ s) => (s.legacy = "account-b"),
    true,
  ],
  ["Pi signs out", "openai-codex", (/** @type {any} */ s) => (s.signedIn = false), false],
  [
    "the OpenAI sign-in moves to another token",
    "openai",
    (/** @type {any} */ s) => (s.openaiToken = "openai-opaque-2"),
    false,
  ],
  [
    "the Codex program on PATH changes",
    "openai",
    (/** @type {any} */ s) => (s.program = "/opt/other/bin/codex"),
    false,
  ],
  [
    "the Codex program on PATH changes",
    "openai-codex",
    (/** @type {any} */ s) => (s.program = "/opt/other/bin/codex"),
    false,
  ],
]);

test("a sign-in event at every await point never yields another account's figures, and proof follows the rule", async () => {
  let cells = 0;
  for (const [event, start, fire, sourceOnly] of EVENTS)
    for (const reply of ["account-a", "account-c", undefined]) {
      const dry = interleaving(start, reply);
      await readUsage(dry.ctx, { ...dry.options, cacheDir: join(tempDir("usage-matrix-"), "shared") });
      const steps = dry.state.step;
      const before = await usageBinding(dry.ctx, dry.options);
      for (let at = 1; at <= steps; at++) {
        const { state, ctx, options } = interleaving(start, reply);
        state.at = at;
        state.fire = () => fire(state);
        const reading = /** @type {any} */ (
          await readUsage(ctx, { ...options, cacheDir: join(tempDir("usage-matrix-"), "shared") })
        );
        state.at = -1;
        cells += 1;
        const label = `${event} at await ${at} of ${steps}, Codex reply ${reply ?? "without an account"}`;
        assert.ok(
          state.fetchedAll.every((account) => account === state.legacySeen[0]),
          `${label}: every request uses the legacy account the read started with (${state.fetchedAll})`,
        );
        if (reading?.status !== "available" && reading?.status !== "stale") continue;
        // The requesting sign-in is read last in every pass, and the Codex path is checked after the last lookup, so a
        // change to either at any await is seen. A source read before the last lookup, the legacy sign-in under the
        // OpenAI model, can change during that lookup, the final two awaits, after the read has completed.
        const after = await usageBinding(ctx, options);
        assert.ok(
          reading.binding === after || (sourceOnly && at > steps - 2 && reading.binding === before),
          `${label}: figures only under the binding current when the read completed`,
        );
        const source = reading.plan === "promax" ? reply : state.fetched;
        const own = state.signedIn && state.provider === "openai-codex" ? state.legacy : undefined;
        assert.ok(!(own && source && own !== source), `${label}: no figures for another account than the sign-in's`);
        assert.equal(reading.accountProven, !!own && source === own, `${label}: proven only when the accounts match`);
        assert.equal(reading.sourceAccount, undefined, `${label}: the source account stays in the cache`);
      }
    }
  assert.ok(cells > 100, `every await point was tried (${cells} cells)`);
});

test("with no sign-in event, a working legacy sign-in gets proven figures whatever account the Codex program reports", async () => {
  for (const reply of ["account-a", "account-c", undefined]) {
    const legacy = interleaving("openai-codex", reply);
    const reading = /** @type {any} */ (
      await readUsage(legacy.ctx, { ...legacy.options, cacheDir: join(tempDir("usage-reader-"), "shared") })
    );
    assert.equal(reading?.status, "available", `legacy model, Codex reply ${reply}: ${JSON.stringify(reading)}`);
    assert.equal(reading.accountProven, true, `legacy model, Codex reply ${reply}`);
    assert.equal(legacy.state.programStarts, 1, "one helper");
    const openai = interleaving("openai", reply);
    const shown = /** @type {any} */ (
      await readUsage(openai.ctx, { ...openai.options, cacheDir: join(tempDir("usage-reader-"), "shared") })
    );
    assert.equal(shown?.status, "available", `OpenAI model, Codex reply ${reply}`);
    assert.equal(shown.accountProven, false, "Pi's OpenAI sign-in names no account");
  }
});

test("both of Pi's ChatGPT sign-ins of one account start the Codex program once per window", async () => {
  const cacheDir = join(tempDir("usage-reader-"), "shared");
  const legacy = interleaving("openai-codex", "account-a");
  const first = /** @type {any} */ (await readUsage(legacy.ctx, { ...legacy.options, cacheDir }));
  const openai = interleaving("openai", "account-a");
  const second = /** @type {any} */ (
    await readUsage(openai.ctx, { ...openai.options, readProgram: legacy.options.readProgram, cacheDir })
  );
  assert.equal(legacy.state.programStarts, 1, "one helper for the account, whichever sign-in asked");
  assert.equal(first.accountProven, true);
  assert.equal(second.status, "available");
  assert.equal(second.accountProven, false, "the OpenAI sign-in names no account, so the shared figures are unproven");
});

test("a Codex reply without an account is proven through the legacy sign-in when that sign-in answers", async () => {
  const { ctx, options, state } = interleaving("openai-codex", undefined);
  const reading = /** @type {any} */ (
    await readUsage(ctx, { ...options, cacheDir: join(tempDir("usage-reader-"), "shared") })
  );
  assert.equal(reading.plan, "plus", "the legacy sign-in's figures");
  assert.equal(state.fetched, "account-a");
  assert.equal(reading.accountProven, true);
});
