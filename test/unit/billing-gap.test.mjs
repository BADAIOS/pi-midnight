// What the model line shows for how a model is paid for before the provider packages have had their chance to say.
// Pi calls each extension's session_start in load order and awaits each, so a provider package whose handler runs
// after pi-midnight's sends its first subscription-usage snapshot after pi-midnight has started deciding. Pi then
// fires resources_discover, after every extension's session_start (Pi's extension docs, "Session startup and
// replacement"). Until a snapshot arrives or resources_discover fires, the billing part of the line shows nothing.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { shortHostName } from "../../lib/local.mjs";
import * as quota from "../../lib/quota.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const SUB = { provider: "example-sub", id: "example-model" };
const KEY = { provider: "example-key", id: "example-model" };

/**
 * A fake Pi with pi-midnight and a stand-in provider package. The stand-in does what the subscription bridges do: it
 * listens for the usage request from the moment it loads, learns the session at its own session_start, and sends a
 * snapshot at once at session_start, at model_select, and on request, while its model is selected. Both providers
 * are registered with Pi by an API key, as the bridges are.
 * @param {{ model?: any, answersRequests?: boolean, lookupService?: (address: string, port: number) => Promise<{ hostname: string }> }} [options]
 */
async function host({ model = { ...SUB }, answersRequests = true, lookupService } = {}) {
  const { default: look } = await import("../../extensions/theme.ts");
  const handlers = new Map();
  const listeners = new Map();
  const bus = {
    on: (name, fn) => {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
      return () =>
        listeners.set(
          name,
          (listeners.get(name) ?? []).filter((f) => f !== fn),
        );
    },
    emit: (name, value) => {
      for (const fn of listeners.get(name) ?? []) fn(value);
    },
  };
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: bus,
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  let editorFactory;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: "/tmp",
    model,
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => "/tmp",
    },
    modelRegistry: {
      isUsingOAuth: () => false,
      getAll: () => [],
      getProvider: () => ({}),
      getProviderAuth: async () => ({ source: "models.json", auth: { apiKey: "local" } }),
    },
    ui: {
      theme: { fg: (_t, s) => s, getFgAnsi: () => "" },
      setFooter() {},
      setEditorComponent: (f) => {
        editorFactory = f;
      },
      setWorkingIndicator() {},
      setWorkingMessage() {},
      notify() {},
    },
  };
  // The stand-in provider package.
  let generation = 0;
  let current = false;
  const sent = [];
  const publish = () => {
    if (!current || ctx.model.provider !== SUB.provider) return;
    const snapshot = {
      schema: quota.USAGE_SCHEMA,
      conversation: "s1",
      provider: SUB.provider,
      model: ctx.model.id,
      generation: ++generation,
      status: "loading",
    };
    sent.push(snapshot);
    bus.emit(quota.USAGE_EVENT, snapshot);
  };
  look(/** @type {any} */ (pi), lookupService ? { lookupService } : undefined);
  if (answersRequests) bus.on(quota.USAGE_REQUEST_EVENT, publish);
  pi.on("session_start", () => {
    current = true;
    publish();
  });
  pi.on("model_select", publish);
  const [own, ...others] = handlers.get("session_start");
  // Lets every promise and timer of the moment settle, as Pi's redraw would.
  const settle = () => new Promise((r) => setTimeout(r, 5));
  const editor = () =>
    editorFactory(
      { requestRender() {}, terminal: { rows: 40, columns: 120 } },
      { borderColor: (s) => s, selectList: {} },
      { matches: () => false },
    );
  const line = () =>
    plain(
      editor()
        .render(100)
        .find((l) => plain(l).includes("Session:")) ?? "",
    );
  /** Pi's session start, step by step: the line after pi-midnight's handler, after the others, after the settle point. */
  const start = async (reason = "startup") => {
    await own({ type: "session_start", reason }, ctx);
    await settle();
    const first = line();
    for (const fn of others) await fn({ type: "session_start", reason }, ctx);
    await settle();
    const handlersRan = line();
    for (const fn of handlers.get("resources_discover") ?? [])
      await fn({ type: "resources_discover", cwd: "/tmp", reason: reason === "reload" ? "reload" : "startup" }, ctx);
    await settle();
    return { first, handlersRan, settled: line() };
  };
  const fire = async (name, event = {}) => {
    for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
  };
  return { ctx, start, fire, line, settle, handlers, sent, own };
}

/** Runs `fn` with XDG_CACHE_HOME in a new temporary folder, the shared usage cache's base. */
async function withCache(fn) {
  const root = tempDir("billing-gap-");
  const saved = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = root;
  try {
    return await fn(join(root, "pi-midnight", "subscription-usage"));
  } finally {
    if (saved === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
}

const neither = (text, what) => {
  assert.doesNotMatch(text, /api billing/, what);
  assert.doesNotMatch(text, /subscription/, what);
};

test("gap at session start: a provider package's model shows nothing until its snapshot, the first time and every time", async () => {
  await withCache(async () => {
    // A first-ever start on a computer, then Pi's other session starts: each is a new extension runtime.
    for (const reason of ["startup", "reload", "new", "resume", "fork"]) {
      const h = await host();
      const { first, handlersRan, settled } = await h.start(reason);
      neither(first, `${reason}: between pi-midnight's session_start and the provider's`);
      assert.match(handlersRan, /subscription/, `${reason}: the provider's snapshot at its session_start`);
      assert.match(settled, /subscription/, `${reason}: and after the settle point`);
      assert.equal(h.sent.length, 1, "the provider's one snapshot, sent at its session_start");
      await h.fire("session_shutdown");
    }
  });
});

test("an API-key model with no provider package behind it shows api billing at the settle point, not before", async () => {
  await withCache(async () => {
    const h = await host({ model: { ...KEY } });
    const { first, handlersRan, settled } = await h.start();
    neither(first, "after pi-midnight's session_start");
    neither(handlersRan, "after every session_start, before resources_discover");
    assert.match(settled, /api billing/, "at resources_discover");
    await h.fire("session_shutdown");
  });
});

test("model_select: the provider answers pi-midnight's request at once, so its model never shows api billing", async () => {
  await withCache(async () => {
    const h = await host({ model: { ...KEY } });
    await h.start();
    assert.match(h.line(), /api billing/);
    h.ctx.model = { ...SUB };
    // pi-midnight's model_select handler alone, before the provider's own model_select handler runs.
    for (const fn of h.handlers.get("model_select").slice(0, 1)) await fn({ model: h.ctx.model }, h.ctx);
    await h.settle();
    assert.match(h.line(), /subscription/, "answered within pi-midnight's request");
    assert.equal(h.sent.length, 1, "the snapshot sent in answer to the request; none before, for the key model");
    await h.fire("session_shutdown");
  });
});

test("a session start after a shutdown starts unsettled again", async () => {
  await withCache(async () => {
    const h = await host({ model: { ...KEY } });
    await h.start();
    await h.fire("session_shutdown");
    // The same instance, as a test fake can reuse it: the settle point of the old session does not carry over.
    const { first, settled } = await h.start("reload");
    neither(first, "before the new settle point");
    assert.match(settled, /api billing/);
    await h.fire("session_shutdown");
  });
});

test("nothing is written to the usage cache folder for a provider package's snapshot", async () => {
  await withCache(async (dir) => {
    const h = await host();
    await h.start();
    assert.match(h.line(), /subscription/);
    const written = existsSync(dir) ? readdirSync(dir) : [];
    assert.deepEqual(written, [], "no record of the providers heard from");
    await h.fire("session_shutdown");
  });
});

test("zero-cost local models show local @ <host> after settle, while priced loopback proxies keep api billing", async () => {
  await withCache(async () => {
    const ownHost = shortHostName(hostname());
    const localZero = {
      provider: "local-server",
      id: "DeepSeek-V4.1-Flash",
      baseUrl: "http://127.0.0.1:8000/v1",
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    const h1 = await host({ model: localZero });
    const r1 = await h1.start();
    assert.doesNotMatch(r1.first, /local|api billing|subscription/, "blank before settle");
    assert.match(r1.settled, ownHost ? new RegExp(`local @ ${ownHost}\\b`) : /\blocal\b/, r1.settled);
    assert.doesNotMatch(r1.settled, /api billing/);
    await h1.fire("session_shutdown");

    // A priced API model reached through a local credential proxy on 127.0.0.1 still shows api billing.
    const localProxy = {
      provider: "deepseek",
      id: "deepseek-flash",
      baseUrl: "http://127.0.0.1:18780/s/deepseek",
      cost: { input: 0.28, output: 0.42, cacheRead: 0.028, cacheWrite: 0 },
    };
    const h2 = await host({ model: localProxy });
    const r2 = await h2.start();
    assert.match(r2.settled, /api billing/, r2.settled);
    assert.doesNotMatch(r2.settled, /\blocal\b/);
    await h2.fire("session_shutdown");

    // A local-domain hostname URL shows that computer's short label without reverse DNS.
    const lanHost = {
      provider: "lan-server",
      id: "MiniCPM5-2B-MLX",
      baseUrl: "http://studio.local:8182/v1",
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    const h3 = await host({ model: lanHost });
    const r3 = await h3.start();
    assert.match(r3.settled, /local @ studio\b/, r3.settled);
    await h3.fire("session_shutdown");
  });
});

test("localProviders overrides in pi-midnight.json force local or disable automatic local detection", async () => {
  await withCache(async () => {
    const agent = tempDir("billing-local-override-");
    const savedAgent = process.env.PI_CODING_AGENT_DIR;
    mkdirSync(agent, { recursive: true });
    writeFileSync(
      join(agent, "pi-midnight.json"),
      JSON.stringify({
        localProviders: {
          "forced-local": true,
          "forced-api": false,
        },
      }),
    );
    process.env.PI_CODING_AGENT_DIR = agent;
    try {
      const forcedLocal = {
        provider: "forced-local",
        id: "custom-model",
        baseUrl: "https://gpu.example.com/v1",
        cost: { input: 1, output: 2 },
      };
      const h1 = await host({ model: forcedLocal });
      const r1 = await h1.start();
      assert.match(r1.settled, /local @ gpu\b/, r1.settled);
      await h1.fire("session_shutdown");

      const forcedApi = {
        provider: "forced-api",
        id: "custom-model",
        baseUrl: "http://127.0.0.1:8000/v1",
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
      const h2 = await host({ model: forcedApi });
      const r2 = await h2.start();
      assert.match(r2.settled, /api billing/, r2.settled);
      assert.doesNotMatch(r2.settled, /\blocal\b/);
      await h2.fire("session_shutdown");
    } finally {
      if (savedAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = savedAgent;
      rmSync(agent, { recursive: true, force: true });
    }
  });
});

test("bare-IP reverse DNS shows plain local while pending, reuses in-flight lookup across model switches, and ignores stale or post-shutdown results", async () => {
  await withCache(async () => {
    const deferred = () => {
      let resolve;
      const promise = new Promise((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const ip1ModelA = {
      provider: "lan-server",
      id: "model-a",
      baseUrl: "http://100.64.10.20:8000/v1",
      cost: zeroCost,
    };
    const ip1ModelB = {
      provider: "lan-server",
      id: "model-b",
      baseUrl: "http://100.64.10.20:8000/v1",
      cost: zeroCost,
    };
    const ip1ModelC = {
      provider: "lan-server",
      id: "model-c",
      baseUrl: "http://100.64.10.20:8000/v1",
      cost: zeroCost,
    };
    const ip2Model = {
      provider: "lan-server-2",
      id: "model-d",
      baseUrl: "http://10.0.0.42:8000/v1",
      cost: zeroCost,
    };

    // 1) Pending lookup shows plain local; switching to a second model on the same IP keeps plain local
    //    (never blank), reuses the in-flight lookup, and resolves both to local @ studio. A third model
    //    on the same IP after resolution gets local @ studio without a second lookup.
    const calls = [];
    const gate1 = deferred();
    const h = await host({
      model: ip1ModelA,
      lookupService: (address, port) => {
        calls.push([address, port]);
        return gate1.promise;
      },
    });
    const started = await h.start();
    assert.match(started.settled, /\blocal\b/, "shows plain local while reverse DNS is pending");
    assert.doesNotMatch(started.settled, /local @/, "no host yet while pending");
    assert.equal(calls.length, 1);

    // Switch to model-b on the same IP while lookup is still in flight.
    h.ctx.model = ip1ModelB;
    await h.fire("model_select", { model: ip1ModelB });
    await h.settle();
    assert.match(h.line(), /\blocal\b/, "second model on same pending IP shows plain local, not blank");
    assert.doesNotMatch(h.line(), /local @/, "still waiting on the shared in-flight lookup");
    assert.equal(calls.length, 1, "reused in-flight lookup instead of starting a second");

    // Resolve the lookup; the active model updates to local @ studio.
    gate1.resolve({ hostname: "studio.tailnet.ts.net" });
    await h.settle();
    assert.match(h.line(), /local @ studio\b/, "updates to local @ studio once lookup resolves");

    // Switch to model-c on the same IP after resolution; host comes straight from the resolved cache.
    h.ctx.model = ip1ModelC;
    await h.fire("model_select", { model: ip1ModelC });
    await h.settle();
    assert.match(h.line(), /local @ studio\b/, "cached host applies to subsequent models on same IP");
    assert.equal(calls.length, 1, "still only one lookup for this IP");
    await h.fire("session_shutdown");

    // 2) Model switch to a different model during a pending lookup discards the older lookup's result.
    const gateSlow = deferred();
    const gateFast = deferred();
    const h2 = await host({
      model: ip1ModelA,
      lookupService: (address) => (address === "100.64.10.20" ? gateSlow.promise : gateFast.promise),
    });
    await h2.start();
    assert.match(h2.line(), /\blocal\b/);
    // Switch to a different IP whose lookup resolves first.
    h2.ctx.model = ip2Model;
    await h2.fire("model_select", { model: ip2Model });
    await h2.settle();
    gateFast.resolve({ hostname: "workstation.lan" });
    await h2.settle();
    assert.match(h2.line(), /local @ workstation\b/);
    // Now the older IP's lookup resolves late; it must not overwrite the newer model's host.
    gateSlow.resolve({ hostname: "stale-host.lan" });
    await h2.settle();
    assert.match(h2.line(), /local @ workstation\b/, "stale lookup does not overwrite newer model");
    assert.doesNotMatch(h2.line(), /stale-host/);

    // Also verify switching away from a pending bare IP to a priced API model keeps api billing.
    const gateThird = deferred();
    const ip3Model = {
      provider: "lan-server-3",
      id: "model-e",
      baseUrl: "http://192.168.1.99:8000/v1",
      cost: zeroCost,
    };
    const h3 = await host({
      model: ip3Model,
      lookupService: () => gateThird.promise,
    });
    await h3.start();
    assert.match(h3.line(), /\blocal\b/);
    h3.ctx.model = { ...KEY };
    await h3.fire("model_select", { model: h3.ctx.model });
    await h3.settle();
    assert.match(h3.line(), /api billing/);
    gateThird.resolve({ hostname: "late-local.lan" });
    await h3.settle();
    assert.match(h3.line(), /api billing/, "late local lookup never overwrites switched API model");
    assert.doesNotMatch(h3.line(), /late-local/);
    await h2.fire("session_shutdown");
    await h3.fire("session_shutdown");

    // 3) Shutdown while a lookup is pending discards the late result and clears the cache for the next session.
    let shutdownCalls = 0;
    const gateBefore = deferred();
    const gateAfter = deferred();
    const h4 = await host({
      model: ip1ModelA,
      lookupService: () => (++shutdownCalls === 1 ? gateBefore.promise : gateAfter.promise),
    });
    await h4.start();
    assert.match(h4.line(), /\blocal\b/);
    await h4.fire("session_shutdown");
    gateBefore.resolve({ hostname: "ghost.lan" });
    await h4.settle();
    // Restarting on the same extension instance must not inherit the old session's cache entry.
    const restarted = await h4.start("reload");
    assert.match(restarted.settled, /\blocal\b/);
    assert.doesNotMatch(restarted.settled, /ghost/, "old session's late result was discarded and not cached");
    assert.equal(shutdownCalls, 2, "cache was cleared at shutdown, so restarted session ran a fresh lookup");
    gateAfter.resolve({ hostname: "fresh.lan" });
    await h4.settle();
    assert.match(h4.line(), /local @ fresh\b/);
    await h4.fire("session_shutdown");
  });
});
