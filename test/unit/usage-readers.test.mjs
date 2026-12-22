// Subscription usage readers: usage only through Pi's own sign-in, for Grok and ChatGPT.
// No network. Stand-in clocks drive the timing; a few tests wait briefly for promises to settle.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { quotaMetadata } from "../../lib/quota.mjs";
import {
  acquireLock,
  activeChatgptAuth,
  activeXaiAuth,
  BUSY,
  cacheKey,
  createUsageController,
  fetchChatgptQuota,
  fetchXaiQuota,
  identify,
  installUsageReaders,
  normalizeChatgptQuota,
  normalizeXaiQuota,
  PI_SIGN_IN_SOURCE,
  parseSnapshot,
  QUOTA_EVENT,
  QUOTA_REQUEST,
  READ_PROVIDERS,
  readerFor,
  SCHEMA,
  sharedCollect,
  startLookup,
  xaiPeriodTime,
} from "../../lib/usage-readers.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const tmp = () => tempDir("theme-usage-");
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => {
  for (let i = 0; i < 6; i++) await flush();
};
const WEEKLY = { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-02T00:00:00Z", end: "2026-11-09T00:00:00Z" };
const grokRows = (used = 22) => normalizeXaiQuota({ config: { creditUsagePercent: used, currentPeriod: WEEKLY } }).rows;
const available = (observedAt = 1_800_000_000_000, used = 22) => ({
  schema: SCHEMA,
  provider: "xai",
  status: "available",
  observedAt,
  rows: grokRows(used),
  plan: "SuperGrok",
});
/** A stand-in for fetch's Response. @param {any} value @returns {any} */
const body = (value) => ({ ok: true, url: undefined, body: new Response(JSON.stringify(value)).body });

test("Grok's weekly credit meter becomes the allowance row that the model line shows as Week", () => {
  const weekly = normalizeXaiQuota({ config: { creditUsagePercent: 18.7, currentPeriod: WEEKLY } }, 1000);
  assert.deepEqual(
    {
      id: weekly.rows[0].id,
      group: weekly.rows[0].group,
      kind: weekly.rows[0].kind,
      minutes: weekly.rows[0].windowMinutes,
      label: weekly.rows[0].label,
    },
    {
      id: "aggregate-credits",
      group: "Grok aggregate native credits",
      kind: "allowance",
      minutes: 10080,
      label: "Weekly",
    },
  );
  const odd = normalizeXaiQuota({ config: { creditUsagePercent: 3, currentPeriod: { end: "2026-11-09T00:00:00Z" } } });
  assert.equal(odd.rows[0].kind, "unclassified");
  assert.equal(odd.rows[0].windowMinutes, null);
  assert.throws(() => normalizeXaiQuota({ config: { creditUsagePercent: "3" } }));
});

test("Pi sign-ins use the xAI reader or read ChatGPT usage through Codex or the legacy sign-in", () => {
  const oauth = { isUsingOAuth: () => true, getAll: () => [] };
  const withPlusPro = { isUsingOAuth: () => true, getAll: () => [{ provider: "openai-codex", id: "gpt-6.1-sol" }] };
  const key = { isUsingOAuth: () => false };
  assert.deepEqual([...READ_PROVIDERS], ["xai", "openai-codex", "openai"]);
  assert.equal(readerFor({ provider: "xai" }, oauth), "xai");
  assert.equal(readerFor({ provider: "openai-codex" }, oauth), "chatgpt", "Pi's OpenAI Codex (legacy) sign-in");
  const noProgram = () => undefined;
  assert.equal(
    readerFor({ provider: "openai" }, oauth, noProgram),
    undefined,
    "Pi's OpenAI sign-in alone, with no Codex program on PATH, carries no usage",
  );
  assert.equal(
    readerFor({ provider: "openai" }, oauth, () => "/opt/example/bin/codex"),
    "chatgpt",
    "the Codex program",
  );
  assert.equal(
    readerFor({ provider: "openai" }, withPlusPro),
    "chatgpt",
    "read through the OpenAI Codex (legacy) sign-in when it exists",
  );
  for (const provider of ["anthropic", "kimi-coding", "github-copilot"])
    assert.equal(readerFor({ provider }, withPlusPro), undefined, provider);
  assert.equal(readerFor({ provider: "xai" }, key), undefined);
  assert.equal(
    readerFor(
      { provider: "xai" },
      {
        isUsingOAuth: () => {
          throw new Error("x");
        },
      },
    ),
    undefined,
  );
  assert.throws(() => startLookup("codex", "openai", "f", {}), /No usage reader/);
});

test("one collection per account per five minutes, old figures turn stale, and an account change discards them", async () => {
  const dir = tmp();
  try {
    let now = 1_800_000_000_000;
    let reads = 0;
    let fail = false;
    let account = "binding-a";
    const opts = () => ({
      cacheDir: dir,
      now: () => now,
      binding: () => account,
      collect: async () => {
        reads++;
        if (fail) throw new Error("native failure with private text");
        return { rows: grokRows(), plan: "SuperGrok" };
      },
    });
    assert.equal((await sharedCollect("xai-a", "xai", opts())).status, "available");
    now += 60_000;
    assert.equal((await sharedCollect("xai-a", "xai", opts())).status, "available");
    assert.equal(reads, 1, "a second session within the window uses the shared result");
    now += 6 * 60_000;
    fail = true;
    const stale = await sharedCollect("xai-a", "xai", opts());
    assert.equal(stale.status, "stale", "a failed refresh keeps the last figures, marked stale");
    assert.equal(reads, 2);
    assert.ok(!readFileSync(join(dir, "xai-a.json"), "utf8").includes("private text"));
    now += 60_000;
    assert.equal((await sharedCollect("xai-a", "xai", opts())).status, "stale");
    account = "binding-b";
    fail = false;
    now += 60_000;
    assert.equal((await sharedCollect("xai-a", "xai", opts())).status, "available");
    assert.equal(reads, 3, "another account never reuses the first account's figures");
    const broken = await sharedCollect("xai-a", "xai", {
      ...opts(),
      binding: () => {
        throw new Error("x");
      },
    });
    assert.equal(broken.status, "unavailable");
    assert.equal(readFileSync(join(dir, "xai-a.json"), "utf8"), "{}");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each account has its own cache and cooldown, so accounts A, B, A make two reads, not three", async () => {
  const dir = tmp();
  try {
    let now = 1_800_000_000_000;
    let reads = 0;
    const read = (fingerprint) =>
      sharedCollect(cacheKey("xai", fingerprint), "xai", {
        cacheDir: dir,
        now: () => now,
        binding: () => fingerprint,
        collect: async () => {
          reads++;
          return { rows: grokRows() };
        },
      });
    const A = "a".repeat(64);
    const B = "b".repeat(64);
    await read(A);
    now += 30_000;
    await read(B);
    now += 30_000;
    assert.equal((await read(A)).status, "available");
    assert.equal(reads, 2, "A's second lookup reuses A's cooldown");
    assert.notEqual(cacheKey("xai", A), cacheKey("xai", B));
    assert.ok(!cacheKey("xai", A).includes(A), "the file name holds only part of the fingerprint");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock with a live holder makes the read BUSY, and a lock whose holder process is dead is taken over", async () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, "xai-k.lock"), JSON.stringify({ pid: process.pid, at: Date.now() }));
    assert.equal(
      await sharedCollect("xai-k", "xai", { cacheDir: dir, binding: () => "b", collect: async () => ({}) }),
      BUSY,
    );
    // The record is fresh but its holder is dead, so only the dead-holder check allows the takeover.
    writeFileSync(join(dir, "xai-k.lock"), JSON.stringify({ pid: 2 ** 30, at: Date.now() }));
    const value = await sharedCollect("xai-k", "xai", {
      cacheDir: dir,
      binding: () => "b",
      collect: async () => normalizeXaiQuota({ config: { creditUsagePercent: 10 } }),
    });
    assert.equal(value.status, "available", "an abandoned lock is taken over");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no second provider request starts while one is in flight", async () => {
  const dir = tmp();
  try {
    let reads = 0;
    let release;
    const gate = new Promise((r) => (release = r));
    const opts = {
      cacheDir: dir,
      binding: () => "a",
      collect: async () => {
        reads++;
        await gate;
        return { rows: grokRows() };
      },
    };
    const first = sharedCollect("xai-a", "xai", opts);
    await flush();
    assert.equal(await sharedCollect("xai-a", "xai", opts), BUSY);
    release();
    assert.equal((await first).status, "available");
    assert.equal(reads, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- Controller

/** @param {string} [provider] @param {{ oauth?: boolean, token?: string, start?: any }} [options] */
function host(provider = "xai", { oauth = true, token = "xai-oauth-secret", start } = {}) {
  const events = [];
  const clock = { now: 1_800_000_000_000 };
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: "/fixture",
    model: { provider, id: provider === "xai" ? "grok-4.6" : "gpt-6.1-sol" },
    sessionManager: { getSessionId: () => "fixture-session" },
    modelRegistry: {
      isUsingOAuth: () => oauth,
      getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: ctx.token } }),
      getApiKeyAndHeaders: async () => ({ ok: true, apiKey: ctx.token, headers: {} }),
    },
    token,
  };
  const calls = [];
  const controller = createUsageController(
    { events: { emit: (name, value) => events.push({ name, value }) } },
    {
      now: () => clock.now,
      // No Codex program on PATH: these hosts cover Pi's own sign-ins (test/unit/codex-program.test.mjs covers it).
      findProgram: () => undefined,
      start:
        start ??
        ((reader, prov, fingerprint) => {
          let resolve;
          const call = {
            reader,
            provider: prov,
            fingerprint,
            canceled: 0,
            result: new Promise((yes) => (resolve = yes)),
            cancel: () => call.canceled++,
          };
          call.resolve = resolve;
          calls.push(call);
          return call;
        }),
    },
  );
  return { ctx, events, calls, controller, clock, latest: () => events.at(-1)?.value };
}

test("an API-key model, Pi's OpenAI sign-in alone, and headless sessions publish nothing", async () => {
  for (const [provider, extra] of /** @type {[string, any][]} */ ([
    ["xai", { oauth: false }],
    ["openai", {}],
    ["openai-codex", { oauth: false }],
  ])) {
    const h = host(provider, extra);
    h.controller.select(h.ctx);
    await settle();
    assert.equal(h.calls.length, 0, provider);
    assert.equal(h.events.length, 0, provider);
  }
  const h = host();
  h.controller.select({ ...h.ctx, mode: "rpc" });
  h.controller.select({ ...h.ctx, hasUI: false });
  await settle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.events.length, 0);
});

test("Grok figures are published only after Pi's login is checked again, with no token in any snapshot", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].reader, "xai");
  assert.equal(h.calls[0].fingerprint, (await activeXaiAuth(h.ctx)).fingerprint);
  h.calls[0].resolve(available());
  await settle();
  const value = h.latest();
  assert.equal(h.events.at(-1).name, QUOTA_EVENT);
  assert.equal(value.status, "available");
  assert.equal(value.provider, "xai");
  assert.equal(value.model, "grok-4.6");
  assert.equal(typeof value.generation, "number");
  assert.ok(!JSON.stringify(h.events).includes("xai-oauth-secret"), "no token in any snapshot");
  h.controller.dispose();
});

test("a login change during the read publishes unavailable, never the other account's figures", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.ctx.token = "someone-elses-token";
  h.calls[0].resolve(available());
  await settle();
  assert.equal(h.latest().status, "unavailable");
  assert.ok(!JSON.stringify(h.events).includes("rows"));
  h.controller.dispose();
});

test("a failed login lookup publishes unavailable without starting a read or leaking its text", async () => {
  const h = host();
  h.ctx.modelRegistry.getProviderAuth = async () => {
    throw new Error("private token text");
  };
  h.controller.select(h.ctx);
  await settle();
  assert.equal(h.calls.length, 0);
  assert.equal(h.latest().status, "unavailable");
  assert.ok(!JSON.stringify(h.events).includes("private token"));
  h.controller.dispose();
});

test("end to end: the default lookup reads Grok through the shared cache, keyed by account", async () => {
  const dir = tmp();
  try {
    const events = [];
    const ctx = host().ctx;
    const fetcher = async (url) =>
      url.includes("billing")
        ? body({ config: { creditUsagePercent: 41, currentPeriod: WEEKLY } })
        : body({ subscription_tier_display: "SuperGrok" });
    const controller = createUsageController(
      { events: { emit: (_name, value) => events.push(value) } },
      { cacheDir: dir, fetch: fetcher },
    );
    controller.select(ctx);
    for (let i = 0; i < 40 && events.at(-1)?.status !== "available"; i++) await new Promise((r) => setTimeout(r, 5));
    controller.dispose();
    assert.equal(events.at(-1)?.status, "available", JSON.stringify(events.at(-1)));
    assert.equal(events.at(-1).rows[0].usedPercent, 41);
    const file = join(dir, `${cacheKey("xai", (await activeXaiAuth(ctx)).fingerprint)}.json`);
    assert.ok(!readFileSync(file, "utf8").includes("xai-oauth-secret"), "the cache holds no token");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Grok reads use Pi's own login and the plan name, and refuse an oversize answer or go on without a plan", async () => {
  const h = host();
  const { fingerprint } = await activeXaiAuth(h.ctx);
  const authorization = [];
  const fetcher = async (url, init) => {
    authorization.push(init?.headers?.Authorization);
    return url.includes("billing")
      ? body({ config: { creditUsagePercent: 22, currentPeriod: WEEKLY } })
      : body({ subscription_tier_display: "SuperGrok Heavy" });
  };
  const value = await fetchXaiQuota(h.ctx, fingerprint, new AbortController().signal, fetcher);
  assert.equal(authorization[0], "Bearer xai-oauth-secret", "Pi's own xAI sign-in, nothing else");
  assert.equal(value.plan, "SuperGrok Heavy");
  assert.equal(value.rows[0].windowMinutes, 10080);
  assert.ok(!JSON.stringify(value).includes("xai-oauth-secret"));
  await assert.rejects(fetchXaiQuota(h.ctx, "0".repeat(64), new AbortController().signal, fetcher), /unavailable/);
  /** @type {any} */
  const oversize = async () => ({ ok: true, body: new Response("x".repeat(70_000)).body });
  await assert.rejects(fetchXaiQuota(h.ctx, fingerprint, new AbortController().signal, oversize), /unavailable/);
  const noPlan = async (url) => (url.includes("billing") ? fetcher(url) : { ok: false, body: null });
  assert.equal((await fetchXaiQuota(h.ctx, fingerprint, new AbortController().signal, noPlan)).plan, undefined);
});

test("a login change while the billing or the plan response arrives is refused, with no figures", async () => {
  for (const during of ["billing", "settings"]) {
    const h = host();
    const { fingerprint } = await activeXaiAuth(h.ctx);
    const fetcher = async (url) => {
      if (url.includes(during)) h.ctx.token = `other-login-during-${during}`;
      return url.includes("billing")
        ? body({ config: { creditUsagePercent: 22, currentPeriod: WEEKLY } })
        : body({ subscription_tier_display: "SuperGrok" });
    };
    await assert.rejects(
      fetchXaiQuota(h.ctx, fingerprint, new AbortController().signal, fetcher),
      /unavailable/,
      during,
    );
  }
});

test("every snapshot, loading and unavailable included, names its conversation, provider, and model", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await flush();
  assert.equal(h.events[0].value.status, "loading");
  h.ctx.token = "another-login";
  await settle();
  h.calls[0].resolve(available());
  await settle();
  for (const { value } of h.events) {
    assert.equal(value.conversation, "fixture-session");
    assert.equal(value.provider, "xai");
    assert.equal(value.model, "grok-4.6");
  }
  assert.equal(h.latest().status, "unavailable");
  h.controller.dispose();
});

test("two models of the same provider inside the cooldown make no second read", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  h.controller.select({ ...h.ctx, model: { provider: "xai", id: "grok-4.7" } });
  await h.controller.refresh();
  await settle();
  assert.equal(h.calls.length, 1, "the read is keyed by provider and account, not model");
  assert.equal(h.latest().model, "grok-4.7", "the same account's figures are shown for the new model");
  assert.equal(h.latest().status, "available");
  h.controller.dispose();
});

test("a same-provider model switch after a login change shows unavailable, not the old account's figures", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  assert.equal(h.latest().status, "available");
  h.ctx.token = "account-b-token";
  h.controller.select({ ...h.ctx, model: { provider: "xai", id: "grok-4.7" } });
  await settle();
  assert.equal(h.calls.length, 1, "no provider request starts for the switch");
  assert.equal(h.latest().model, "grok-4.7");
  assert.equal(h.latest().status, "unavailable");
  assert.ok(
    !h.events.some(({ value }) => value.model === "grok-4.7" && value.status === "available"),
    "account A's figures never appear under the new model",
  );
  h.controller.dispose();
});

test("after figures, a failed refresh publishes stale, and a login change clears them at once", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  h.clock.now += 31_000;
  let tick = h.controller.refresh();
  await settle();
  h.calls[1].resolve({ ...available(), status: "stale", reason: "Native quota refresh failed" });
  await tick;
  await settle();
  assert.equal(h.latest().status, "stale");
  h.ctx.token = "account-b-token";
  h.clock.now += 31_000;
  tick = h.controller.refresh();
  await settle();
  assert.equal(
    h.latest().status,
    "unavailable",
    "the previous account's figures go before the new account's read finishes",
  );
  assert.equal(h.calls.length, 3, "the new account gets its own read");
  h.calls[2].resolve(available(h.clock.now, 64));
  await tick;
  await settle();
  assert.equal(h.latest().status, "available");
  assert.equal(h.latest().rows[0].usedPercent, 64, "then the new account's own figures");
  h.controller.dispose();
});

/** A Grok read that waits for `release()` before the billing answer, with the provider requests it made. */
function heldGrokRead() {
  let release;
  const gate = new Promise((r) => (release = r));
  const state = { aborted: false, billing: 0 };
  const fetcher = async (url, init) => {
    init.signal.addEventListener("abort", () => (state.aborted = true));
    if (url.includes("billing")) {
      state.billing++;
      await gate;
      return body({ config: { creditUsagePercent: 30, currentPeriod: WEEKLY } });
    }
    return body({ subscription_tier_display: "SuperGrok" });
  };
  return { fetcher, state, release: () => release() };
}

const waitFor = async (condition) => {
  for (let i = 0; i < 100 && !condition(); i++) await new Promise((r) => setTimeout(r, 2));
};

test("a model switch during a read keeps its figures for the same account, in the cache and on screen", async () => {
  const dir = tmp();
  try {
    const read = heldGrokRead();
    const events = [];
    // Pi's ctx.model follows the model in use, so the switch changes the same context the read holds.
    const ctx = host().ctx;
    const grok = ctx.model;
    const { fingerprint } = await activeXaiAuth(ctx);
    const controller = createUsageController(
      { events: { emit: (_name, value) => events.push(value) } },
      { cacheDir: dir, fetch: read.fetcher },
    );
    controller.select(ctx);
    await waitFor(() => read.state.billing === 1);
    ctx.model = { provider: "anthropic", id: "claude-opus-5" };
    controller.select(ctx); // leaves the provider while the read waits for its answer
    assert.equal(read.state.aborted, false, "the switch does not stop the read");
    read.release();
    await waitFor(() => !controller.inflight());
    const cached = JSON.parse(readFileSync(join(dir, `${cacheKey("xai", fingerprint)}.json`), "utf8"));
    assert.equal(cached.value.status, "available", "the read kept its figures");
    assert.equal(cached.value.rows[0].usedPercent, 30);
    ctx.model = grok;
    controller.select(ctx); // back to Grok within the read window
    await waitFor(() => events.at(-1)?.status === "available");
    assert.equal(events.at(-1)?.status, "available", "the figures show again");
    assert.equal(events.at(-1)?.rows[0].usedPercent, 30);
    assert.equal(read.state.billing, 1, "from the cache, with no second provider request");
    controller.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a change of account during a read still discards its figures", async () => {
  const dir = tmp();
  try {
    const read = heldGrokRead();
    const ctx = host().ctx;
    const { fingerprint } = await activeXaiAuth(ctx);
    const controller = createUsageController({ events: { emit: () => {} } }, { cacheDir: dir, fetch: read.fetcher });
    controller.select(ctx);
    await waitFor(() => read.state.billing === 1);
    ctx.model = { provider: "anthropic", id: "claude-opus-5" };
    controller.select(ctx);
    ctx.token = "another-xai-oauth-secret"; // a different account signs in to Pi's xAI sign-in
    read.release();
    await waitFor(() => !controller.inflight());
    const cached = JSON.parse(readFileSync(join(dir, `${cacheKey("xai", fingerprint)}.json`), "utf8"));
    assert.notEqual(cached.value?.status, "available", "the first account's read is not kept");
    assert.equal(cached.value?.rows, undefined);
    controller.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a cache hit keeps the original observedAt, and a reading over five minutes old is stale", async () => {
  const dir = tmp();
  try {
    let now = 1_800_000_000_000;
    const opts = { cacheDir: dir, now: () => now, binding: () => "a", collect: async () => ({ rows: grokRows() }) };
    const first = await sharedCollect("xai-a", "xai", opts);
    now += 4 * 60_000;
    const hit = await sharedCollect("xai-a", "xai", opts);
    assert.equal(hit.observedAt, first.observedAt, "never restamped");
    assert.equal(hit.status, "available");
    const record = JSON.parse(readFileSync(join(dir, "xai-a.json"), "utf8"));
    writeFileSync(join(dir, "xai-a.json"), JSON.stringify({ ...record, attemptedAt: now }));
    now += 2 * 60_000;
    const old = await sharedCollect("xai-a", "xai", opts);
    assert.equal(old.status, "stale");
    assert.equal(old.observedAt, first.observedAt);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("figures cached under account A are never shown under account B", async () => {
  const dir = tmp();
  try {
    let now = 1_800_000_000_000;
    const base = { cacheDir: dir, now: () => now };
    await sharedCollect("xai-shared", "xai", {
      ...base,
      binding: () => "A",
      collect: async () => normalizeXaiQuota({ config: { creditUsagePercent: 77 } }, now),
    });
    now += 60_000;
    const b = await sharedCollect("xai-shared", "xai", {
      ...base,
      binding: () => "B",
      collect: async () => {
        throw new Error("down");
      },
    });
    assert.equal(b.status, "unavailable", "B's failed read does not fall back to A's figures");
    assert.ok(!JSON.stringify(b).includes("77"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the installed readers answer model_select, session_tree, and a usage request, and stop listening at shutdown", () => {
  const handlers = {};
  const listeners = new Map();
  const events = [];
  const pi = {
    on: (name, fn) => (handlers[name] = fn),
    events: {
      emit: (name, value) => events.push({ name, value }),
      on: (name, fn) => {
        listeners.set(name, fn);
        return () => listeners.delete(name);
      },
    },
  };
  // Reads never finish here, so only the loading announcements are published.
  installUsageReaders(pi, { start: () => ({ result: new Promise(() => {}), cancel() {} }) });
  const base = host().ctx;
  const shown = () => events.filter((e) => e.name === QUOTA_EVENT).map((e) => e.value.model);
  handlers.session_start({}, base);
  assert.deepEqual([...listeners.keys()], [QUOTA_REQUEST], "only usage replay needs an event listener");
  assert.deepEqual(shown(), ["grok-4.6"]);
  handlers.model_select({}, { ...base, model: { provider: "xai", id: "grok-5" } });
  assert.deepEqual(shown(), ["grok-4.6", "grok-5"], "model_select publishes for the new model");
  handlers.session_tree({}, { ...base, model: { provider: "xai", id: "grok-6" } });
  assert.deepEqual(shown(), ["grok-4.6", "grok-5", "grok-6"], "session_tree publishes for the branch's model");
  listeners.get(QUOTA_REQUEST)();
  assert.deepEqual(shown(), ["grok-4.6", "grok-5", "grok-6", "grok-6"], "a usage request shows the reading again");
  handlers.session_shutdown({});
  assert.equal(listeners.has(QUOTA_REQUEST), false);
});

test("session_shutdown stops a Grok read in flight", async () => {
  const dir = tmp();
  try {
    let aborted = false;
    const fetcher = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      });
    const handlers = {};
    const pi = { on: (name, fn) => (handlers[name] = fn), events: { emit: () => {}, on: () => () => {} } };
    const controller = installUsageReaders(pi, { cacheDir: dir, fetch: fetcher });
    handlers.session_start({}, host().ctx);
    for (let i = 0; i < 40 && !controller.inflight(); i++) await new Promise((r) => setTimeout(r, 2));
    handlers.session_shutdown({});
    for (let i = 0; i < 40 && !aborted; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(aborted, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a busy read keeps the last figures only for the same account", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  const shown = h.events.length;
  h.clock.now += 31_000;
  let tick = h.controller.refresh();
  await settle();
  h.calls[1].resolve(BUSY);
  await tick;
  await settle();
  assert.equal(h.events.length, shown, "same account: the figures stay");
  h.ctx.token = "someone-elses-token";
  h.clock.now += 31_000;
  tick = h.controller.refresh();
  await settle();
  h.calls[2].resolve(BUSY);
  await tick;
  await settle();
  assert.equal(h.latest().status, "unavailable", "another account: never the old figures");
  h.controller.dispose();
});

test("a busy first read with nothing shown yet publishes unavailable", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(BUSY);
  await settle();
  assert.equal(h.latest().status, "unavailable");
  h.controller.dispose();
});

test("Grok period ends in the documented forms are read, and an unconfirmed period shows no week", () => {
  assert.equal(xaiPeriodTime("2026-11-09T00:00:00Z"), "2026-11-09T00:00:00.000Z");
  assert.equal(xaiPeriodTime("2026-11-09T00:00:00.123456789Z"), "2026-11-09T00:00:00.123Z");
  assert.equal(xaiPeriodTime("2026-11-09T00:00:00.5+00:00"), "2026-11-09T00:00:00.500Z");
  assert.equal(xaiPeriodTime("2026-11-08T19:00:00-05:00"), "2026-11-09T00:00:00.000Z");
  assert.equal(xaiPeriodTime({ seconds: "1794182400", nanos: 250000000 }), new Date(1794182400250).toISOString());
  for (const bad of ["next week", "2026-02-30T00:00:00Z", "2026-11-09 00:00:00", 1794182400, null])
    assert.equal(xaiPeriodTime(bad), null, String(bad));
  const weekly = normalizeXaiQuota({
    config: {
      creditUsagePercent: 40,
      currentPeriod: {
        type: "USAGE_PERIOD_TYPE_WEEKLY",
        start: "2026-11-02T00:00:00.000000Z",
        end: "2026-11-09T00:00:00.000000Z",
      },
    },
  });
  assert.equal(weekly.rows[0].windowMinutes, 10080, "nine-digit fractions still corroborate a weekly period");
  const now = 1_800_000_000_000;
  const odd = normalizeXaiQuota({ config: { creditUsagePercent: 32, currentPeriod: { end: "soon" } } }, now);
  assert.equal(odd.rows[0].resetState, "invalid");
  const shown = quotaMetadata({ ...odd, conversation: "c", model: "grok-4.6" }, "xai", now);
  // A period xAI does not confirm as weekly is no window, so no week shows and the line reads "subscription".
  assert.deepEqual(shown, { subscription: true, plan: "", windows: [] });
});

test("a protobuf period end past JavaScript's date range reads as unknown instead of throwing", () => {
  assert.equal(xaiPeriodTime({ seconds: 10_000_000_000_000 }), null);
  const odd = normalizeXaiQuota({
    config: { creditUsagePercent: 12, currentPeriod: { end: { seconds: 10_000_000_000_000 } } },
  });
  assert.equal(odd.rows[0].resetState, "invalid");
  assert.equal(odd.rows[0].usedPercent, 12, "the percentage still shows");
});

// ---------- ChatGPT through Pi's own OpenAI Codex (legacy) sign-in

const CHATGPT_BODY = {
  plan_type: "promax",
  rate_limit: {
    primary_window: {
      used_percent: 91,
      limit_window_seconds: 604800,
      reset_after_seconds: 249028,
      reset_at: 1_800_249_028,
    },
    secondary_window: null,
  },
  email: "someone@example.invalid",
  account_id: "acct-private",
};

test("ChatGPT's usage answer becomes the plan's 5-hour and Week windows and the plan name, with nothing private", () => {
  const value = normalizeChatgptQuota(CHATGPT_BODY, "openai-codex", 1_800_000_000_000);
  assert.equal(value.plan, "promax");
  assert.equal(value.rows.length, 1);
  assert.deepEqual(
    {
      kind: value.rows[0].kind,
      windowMinutes: value.rows[0].windowMinutes,
      usedPercent: value.rows[0].usedPercent,
      resetState: value.rows[0].resetState,
    },
    { kind: "allowance", windowMinutes: 10080, usedPercent: 91, resetState: "known" },
  );
  assert.ok(!JSON.stringify(value).includes("example.invalid") && !JSON.stringify(value).includes("acct-private"));
  const shown = quotaMetadata(value, "openai-codex", 1_800_000_000_000);
  assert.deepEqual(
    shown.windows.map((w) => [w.label, Math.floor(w.remaining)]),
    [["Week", 9]],
  );
  // ChatGPT's reader keeps every limit the plan reports: a plan with a 5-hour window and a week shows both.
  const both = normalizeChatgptQuota(
    {
      rate_limit: {
        primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: null },
        secondary_window: { used_percent: 40, limit_window_seconds: 604800, reset_at: null },
      },
    },
    "openai",
    1_800_000_000_000,
  );
  assert.deepEqual(
    both.rows.map((r) => [r.kind, r.windowMinutes, r.usedPercent]),
    [
      ["allowance", 300, 10],
      ["allowance", 10080, 40],
    ],
  );
  assert.deepEqual(
    quotaMetadata(both, "openai", 1_800_000_000_000).windows.map((w) => [w.label, w.remaining]),
    [
      ["5 Hour", 90],
      ["Week", 60],
    ],
  );
  // A plan with only a 5-hour window shows only that window.
  const fiveOnly = normalizeChatgptQuota(
    { rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_at: null } } },
    "openai",
    1_800_000_000_000,
  );
  assert.deepEqual(
    quotaMetadata(fiveOnly, "openai", 1_800_000_000_000).windows.map((w) => w.label),
    ["5 Hour"],
  );
  for (const bad of [
    {},
    { rate_limit: { primary_window: { used_percent: 101 } } },
    { rate_limit: { primary_window: { used_percent: "9" } } },
  ])
    assert.throws(() => normalizeChatgptQuota(bad, "openai"), /unavailable or invalid/);
});

// Each ChatGPT sign-in has its own token, and the registry answers for the provider or model asked about.
function chatgptCtx(provider = "openai-codex") {
  const ctx = {
    model: { provider, id: "gpt-6.1-sol" },
    token: "legacy-token",
    openaiToken: "openai-sign-in-token",
    modelRegistry: {
      isUsingOAuth: () => true,
      getAll: () => [
        { provider: "openai", id: "gpt-6.1-sol" },
        { provider: "openai-codex", id: "gpt-6.1-sol" },
      ],
      getProviderAuth: async (id) => ({
        source: "OAuth",
        auth: { apiKey: id === "openai-codex" ? ctx.token : ctx.openaiToken },
      }),
      getApiKeyAndHeaders: async (model) => ({
        ok: true,
        apiKey: model?.provider === "openai-codex" ? ctx.token : ctx.openaiToken,
        headers: {},
      }),
    },
  };
  return ctx;
}

test("ChatGPT figures for both OpenAI sign-ins use the OpenAI Codex (legacy) sign-in's token, and a sign-in change during the read is refused", async () => {
  for (const provider of ["openai-codex", "openai"]) {
    const ctx = chatgptCtx(provider);
    const fingerprint = (await activeChatgptAuth(ctx)).fingerprint;
    const requests = [];
    const fetcher = async (url, init) => {
      requests.push({ url, auth: init.headers.Authorization });
      return body(CHATGPT_BODY);
    };
    const value = await fetchChatgptQuota(ctx, provider, fingerprint, undefined, fetcher);
    assert.equal(value.provider, provider);
    assert.equal(requests[0].url, "https://chatgpt.com/backend-api/wham/usage");
    assert.equal(requests[0].auth, "Bearer legacy-token", "Pi's own OpenAI Codex (legacy) sign-in, nothing else");
    const swapped = async () => {
      ctx.token = "another-sign-in";
      return body(CHATGPT_BODY);
    };
    await assert.rejects(fetchChatgptQuota(ctx, provider, fingerprint, undefined, swapped), /unavailable/);
    ctx.token = "legacy-token";
  }
});

test("a reading is stamped with the provider it was read for, so a model switch never shows Grok's plan on ChatGPT", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  assert.equal(h.latest().provider, "xai");
  const before = h.events.length;
  // On model_select, the model line asks for the last reading again. That request can reach this reader
  // before the reader's own model_select handler runs. The Grok reading must not be sent again as ChatGPT's.
  h.ctx.model = { provider: "openai-codex", id: "gpt-6.1-sol" };
  h.controller.replay();
  await settle();
  const after = h.events.slice(before);
  assert.ok(!after.some((e) => e.value.provider !== "xai"), "nothing published under another provider");
  h.controller.dispose();
});

const jwt = (payload) => `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;

test("a ChatGPT token that names its account keeps one account binding across refreshes, and a token without an account claim binds to its sign-in", async () => {
  const ctx = chatgptCtx("openai-codex");
  const account = (id, n) => jwt({ "https://api.openai.com/auth": { chatgpt_account_id: id }, n });
  ctx.token = account("acct-1", 1);
  const first = (await activeChatgptAuth(ctx)).fingerprint;
  ctx.token = account("acct-1", 2);
  assert.equal(
    (await activeChatgptAuth(ctx)).fingerprint,
    first,
    "a refreshed token for the same account is the same binding",
  );
  ctx.token = account("acct-2", 1);
  assert.notEqual((await activeChatgptAuth(ctx)).fingerprint, first, "another account is another binding");
  ctx.token = "opaque-sign-in-a";
  const opaque = (await activeChatgptAuth(ctx)).fingerprint;
  ctx.token = "opaque-sign-in-b";
  assert.notEqual(
    (await activeChatgptAuth(ctx)).fingerprint,
    opaque,
    "without an account claim, each sign-in is its own binding",
  );
  assert.ok(!JSON.stringify(await activeChatgptAuth(ctx)).includes("acct-"), "the account id never leaves as text");
});

test("when the model's sign-in stops qualifying without a model change, the figures shown are withdrawn and not shown again", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  assert.equal(h.latest().status, "available");
  h.ctx.modelRegistry.isUsingOAuth = () => false;
  h.clock.now += 31_000;
  await h.controller.refresh();
  await settle();
  assert.equal(h.latest().status, "unavailable", "the figures are withdrawn before the reader is dropped");
  const before = h.events.length;
  h.controller.replay();
  await settle();
  assert.ok(
    !h.events.slice(before).some((e) => e.value.status === "available"),
    "no reader applies, so the old figures are not replayed",
  );
  h.controller.dispose();
});

test("an openai model's ChatGPT usage request sends the OpenAI Codex (legacy) sign-in's token, not the OpenAI sign-in's", async () => {
  const ctx = chatgptCtx("openai");
  const sent = [];
  const fetcher = async (_url, init) => {
    sent.push(init.headers.Authorization);
    return body({
      plan_type: "pro",
      rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: 1_800_000_000 } },
    });
  };
  await fetchChatgptQuota(ctx, "openai", (await activeChatgptAuth(ctx)).fingerprint, undefined, fetcher);
  assert.deepEqual(sent, ["Bearer legacy-token"]);
});

test("a fresh, still-empty lock record is not taken over, but an old empty one is", () => {
  const dir = tmp();
  try {
    const path = join(dir, "k.lock");
    writeFileSync(path, "");
    assert.equal(acquireLock(path), undefined, "its creator may still be writing it");
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(path, old, old);
    const release = acquireLock(path);
    assert.equal(typeof release, "function", "an empty record left behind is taken over");
    release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("releasing a lock never removes another process's lock", () => {
  const dir = tmp();
  try {
    const path = join(dir, "k.lock");
    const release = acquireLock(path);
    // Another process took the lock over meanwhile.
    writeFileSync(path, JSON.stringify({ pid: process.pid, at: Date.now(), token: "someone-else" }));
    release();
    assert.ok(existsSync(path), "the other process's lock stays");
    rmSync(path);
    const own = acquireLock(path);
    own();
    assert.equal(existsSync(path), false, "a release removes its own lock");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("collection resumes when the sign-in qualifies again without a model selection", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  assert.equal(h.calls.length, 1);
  h.calls[0].resolve(available());
  await settle();
  let signedIn = false;
  h.ctx.modelRegistry.isUsingOAuth = () => signedIn;
  await h.controller.refresh(); // the sign-in no longer qualifies, so the figures are withdrawn and collection stops
  await settle();
  assert.equal(h.latest().status, "unavailable");
  signedIn = true; // signed in again, with no model_select
  h.controller.check();
  await settle();
  assert.equal(h.calls.length, 2, "a new read starts");
  h.controller.dispose();
});

test("every snapshot says it was read through Pi's own sign-in", async () => {
  const h = host();
  h.controller.select(h.ctx);
  await settle();
  h.calls[0].resolve(available());
  await settle();
  assert.ok(h.events.length > 0 && h.events.every((e) => e.value.source === PI_SIGN_IN_SOURCE));
  h.controller.dispose();
});

test("the shared usage cache follows XDG_CACHE_HOME when it is set, and ~/.cache otherwise", async () => {
  const { defaultCacheDir } = await import("../../lib/usage-readers.mjs");
  const { homedir } = await import("node:os");
  const { join } = await import("node:path");
  assert.equal(defaultCacheDir({ XDG_CACHE_HOME: "/x/cache" }), "/x/cache/subscription-usage");
  assert.equal(defaultCacheDir({}), join(homedir(), ".cache", "subscription-usage"));
  assert.equal(
    defaultCacheDir({ XDG_CACHE_HOME: "relative/path" }),
    join(homedir(), ".cache", "subscription-usage"),
    "a relative path is ignored, as XDG says",
  );
});

test("a sign-in check still waiting at session_shutdown never touches the stale ctx afterward, on replay or after a read", async () => {
  for (const path of ["replay", "after a read"]) {
    const h = host();
    h.controller.select(h.ctx);
    await settle();
    let release;
    const late = [];
    if (path === "replay") {
      h.calls[0].resolve(available());
      await settle();
    }
    // From here, the sign-in lookup waits until released, as a slow keychain would.
    const registry = h.ctx.modelRegistry;
    registry.getProviderAuth = () =>
      new Promise((yes) => (release = () => yes({ source: "OAuth", auth: { apiKey: h.ctx.token } })));
    if (path === "replay") h.controller.replay();
    else h.calls[0].resolve(available());
    await settle();
    assert.ok(release, `${path}: the check is waiting`);
    h.controller.dispose();
    // Pi makes the old ctx throw after a reload; record any use of it instead.
    h.ctx.modelRegistry = new Proxy(registry, {
      get: (o, k) => {
        late.push(String(k));
        return o[k];
      },
    });
    release();
    await settle();
    assert.deepEqual(late, [], `${path}: nothing used the stale ctx's registry after shutdown`);
  }
});

test("both OpenAI sign-ins of one ChatGPT account share one usage reading per five minutes", async () => {
  const dir = tmp();
  try {
    const ctx = chatgptCtx("openai-codex");
    // The controller's source key: the Codex program on PATH (the tests' exit-at-once stand-in) and the legacy sign-in.
    const fingerprint = /** @type {any} */ (await identify(ctx)).sourceKey;
    assert.equal(
      /** @type {any} */ (await identify(chatgptCtx("openai"))).sourceKey,
      fingerprint,
      "both sign-ins read the same sources",
    );
    let requests = 0;
    const fetcher = async () => {
      requests++;
      return body(CHATGPT_BODY);
    };
    const now = () => 1_800_000_000_000;
    const first = await startLookup("chatgpt", "openai-codex", fingerprint, ctx, { cacheDir: dir, fetch: fetcher, now })
      .result;
    const second = await startLookup("chatgpt", "openai", fingerprint, chatgptCtx("openai"), {
      cacheDir: dir,
      fetch: fetcher,
      now,
    }).result;
    assert.equal(requests, 1, "one request for the account, whichever sign-in asked");
    assert.equal(first.provider, "openai-codex");
    assert.equal(second.provider, "openai", "the reading is stamped with the provider that asked");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the shared read's lock is working state under XDG_STATE_HOME, and its reading a cache under XDG_CACHE_HOME", async () => {
  const { sharedCollect, defaultLockDir } = await import("../../lib/usage-readers.mjs");
  const root = tmp();
  const saved = { cache: process.env.XDG_CACHE_HOME, state: process.env.XDG_STATE_HOME };
  process.env.XDG_CACHE_HOME = join(root, "cache");
  process.env.XDG_STATE_HOME = join(root, "state");
  try {
    assert.equal(defaultLockDir({ XDG_STATE_HOME: "/x/state" }), "/x/state/subscription-usage");
    let lockSeen = false;
    await sharedCollect("chatgpt-test", "openai", {
      binding: () => "account",
      collect: async () => {
        lockSeen = existsSync(join(root, "state", "subscription-usage", "chatgpt-test.lock"));
        return {
          rows: [
            {
              id: "w",
              group: "ChatGPT",
              label: "Weekly",
              kind: "allowance",
              windowMinutes: 10080,
              usedPercent: 1,
              resetState: "unreported",
            },
          ],
        };
      },
    });
    assert.ok(lockSeen, "the lock was held under the state folder during the read");
    assert.ok(existsSync(join(root, "cache", "subscription-usage", "chatgpt-test.json")), "the reading is cached");
  } finally {
    for (const [k, v] of [
      ["XDG_CACHE_HOME", saved.cache],
      ["XDG_STATE_HOME", saved.state],
    ])
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    rmSync(root, { recursive: true, force: true });
  }
});

// Both of Pi's OpenAI sign-ins read one ChatGPT account and share one cache. A failed refresh by either one keeps
// the last reading, marked stale, stamped with the provider asking now, so it passes that provider's check.
test("a failed refresh serves the other OpenAI sign-in's last reading as stale, for the provider asking", async () => {
  for (const [first, second] of [
    ["openai-codex", "openai"],
    ["openai", "openai-codex"],
  ]) {
    const dir = tmp();
    try {
      let now = 1_800_000_000_000;
      let fail = false;
      const opts = (provider) => ({
        cacheDir: dir,
        now: () => now,
        binding: () => "account-a",
        collect: async () => {
          if (fail) throw new Error("refresh failed");
          return normalizeChatgptQuota(CHATGPT_BODY, provider, now);
        },
      });
      const read = await sharedCollect("chatgpt-a", first, opts(first));
      assert.equal(read.status, "available");
      now += 6 * 60_000;
      fail = true;
      const stale = await sharedCollect("chatgpt-a", second, opts(second));
      assert.equal(stale.status, "stale", `${first} then ${second}`);
      assert.equal(stale.provider, second, "stamped with the provider asking now");
      assert.equal(parseSnapshot(stale, second, now).status, "stale", "the snapshot is valid for that provider");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
