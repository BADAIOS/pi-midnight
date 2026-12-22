// /reload while work is in flight. Pi ends the old instance with session_shutdown and then makes its `pi` and
// every `ctx` it handed out throw on use. Anything the old instance left running (a git read, a billing lookup, a
// usage read, a timer, an event listener, a footer still on screen for one more frame) must stop or notice, and
// never touch them again: one throw there ends Pi.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

// A stand-in for Pi's color theme: every token draws plain text.
const theme = { fg: (_token, text) => text, bold: (text) => text, style: (text) => text, getFgAnsi: () => "" };
const STALE = "This extension ctx is stale after session replacement or reload.";

/** An object that behaves like `target` until `stale.on` is set, and then throws on any use, as Pi's do. */
function staleable(target, stale) {
  return new Proxy(target, {
    get(obj, key, receiver) {
      if (stale.on && typeof key === "string" && key !== "then") throw new Error(STALE);
      const value = Reflect.get(obj, key, receiver);
      return value && typeof value === "object" ? staleable(value, stale) : value;
    },
  });
}

/** A fake Pi with one event bus, where Pi's invalidate also drops the old instance's bus listeners. */
function fakePi(stale) {
  const handlers = new Map();
  const listeners = new Map();
  const api = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: {
      on: (name, fn) => {
        listeners.set(name, [...(listeners.get(name) ?? []), fn]);
        return () =>
          listeners.set(
            name,
            (listeners.get(name) ?? []).filter((f) => f !== fn),
          );
      },
      emit: (name, data) => {
        for (const fn of listeners.get(name) ?? []) fn(data);
      },
    },
    registerMarkdownTransformer() {},
    registerToolRenderer() {},
    getThinkingLevel: () => "medium",
    getMcpServers: () => [],
  };
  return { api, pi: staleable(api, stale), handlers, listeners };
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const until = async (done, what) => {
  for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(done(), what);
};

test("pi-midnight's status line, model line and billing survive /reload with a git read and a billing lookup in flight", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("theme-reload-");
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  mkdirSync(bin);
  mkdirSync(work);
  // A stand-in git that answers only once released.
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ntouch "${dir}/reading"\nwhile [ ! -f "${dir}/release" ]; do sleep 0.02; done\nprintf '# branch.head main\\n'\nexit 0\n`,
    { mode: 0o755 },
  );
  const saved = { PATH: process.env.PATH, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const stale = { on: false };
  const { pi, handlers } = fakePi(stale);
  const auth = deferred();
  let billingAsked = false;
  const problems = [];
  const onError = (error) => problems.push(String(error?.message ?? error));
  process.on("unhandledRejection", onError);
  process.on("uncaughtException", onError);
  let footer;
  const model = { provider: "anthropic", id: "claude-opus-5-5", api: "anthropic-messages" };
  const ctx = staleable(
    {
      mode: "tui",
      hasUI: true,
      cwd: work,
      model,
      isProjectTrusted: () => false,
      sessionManager: {
        getSessionId: () => "s1",
        getEntries: () => [],
        getSessionName: () => undefined,
        getCwd: () => work,
      },
      modelRegistry: {
        // An API key, not a sign-in, so billing asks Pi's registry for the key and waits for the answer.
        isUsingOAuth: () => false,
        getProvider: () => ({ auth: { oauth: { isSubscription: true } } }),
        // The billing lookup waits on this until after the reload.
        getProviderAuth: () => {
          billingAsked = true;
          return auth.promise;
        },
        getProviderDisplayName: () => "Anthropic",
      },
      ui: {
        theme,
        setFooter: (factory) => {
          footer = factory({ requestRender() {} }, theme, {
            onBranchChange: () => () => {},
            getExtensionStatuses: () => new Map(),
          });
        },
        setEditorComponent() {},
        setWorkingIndicator() {},
        setWorkingMessage() {},
        notify() {},
      },
    },
    stale,
  );
  try {
    look(pi);
    for (const fn of handlers.get("session_start")) await fn({}, ctx);
    for (const fn of handlers.get("resources_discover")) await fn({}, ctx);
    await until(() => existsSync(join(dir, "reading")), "the git read started");
    await until(() => billingAsked, "the billing lookup is waiting on Pi's registry");
    for (const fn of handlers.get("turn_end")) await fn({}, ctx);
    // /reload: the old instance's shutdown, then Pi makes its pi and ctx throw.
    for (const fn of handlers.get("session_shutdown")) await fn({}, ctx);
    stale.on = true;
    // The work in flight finishes after the reload, and the old footer is asked for one more frame.
    writeFileSync(join(dir, "release"), "");
    auth.resolve({ type: "oauth" });
    await new Promise((r) => setTimeout(r, 300));
    assert.doesNotThrow(() => footer.render(160), "the old footer draws nothing from the stale ctx");
    assert.deepEqual(problems, []);
  } finally {
    process.off("unhandledRejection", onError);
    process.off("uncaughtException", onError);
    process.env.PATH = saved.PATH;
    if (saved.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved.PI_CODING_AGENT_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the command boxes and usage readers stop at session_shutdown and never touch the stale pi", async () => {
  const problems = [];
  const onError = (error) => problems.push(String(error?.message ?? error));
  process.on("unhandledRejection", onError);
  process.on("uncaughtException", onError);
  try {
    // Each extension and the bus event it listens for: a background job's end, and a request to send usage again.
    /** @type {[string, string, any][]} */
    const cases = [
      [
        "../../extensions/command-card.ts",
        "shell-job-end",
        {
          schema: "shell-job-end.v1",
          jobId: "j1",
          phase: "ended",
          exitCode: 0,
          signal: null,
          completedAt: 1,
          elapsedMs: 1,
        },
      ],
      ["../../extensions/usage.ts", "subscription-usage-request", {}],
    ];
    for (const [file, event, payload] of cases) {
      const { default: extension } = await import(file);
      const stale = { on: false };
      const { pi, api, handlers, listeners } = fakePi(stale);
      extension(pi);
      assert.ok((listeners.get(event) ?? []).length > 0, `${file} listens for ${event}`);
      for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, {});
      stale.on = true;
      // The old instance no longer listens, so an event from another package after the reload reaches nothing of it.
      assert.equal((listeners.get(event) ?? []).length, 0, `${file} still listens for ${event} after shutdown`);
      assert.doesNotThrow(() => api.events.emit(event, payload), file);
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(problems, []);
  } finally {
    process.off("unhandledRejection", onError);
    process.off("uncaughtException", onError);
  }
});

test("a /reload before resources_discover leaves the old instance unsettled and touching nothing, and the new one settles", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("theme-reload-settle-");
  const saved = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const problems = [];
  const onError = (error) => problems.push(String(error?.message ?? error));
  process.on("unhandledRejection", onError);
  process.on("uncaughtException", onError);
  const instance = () => {
    const stale = { on: false };
    const { pi, handlers } = fakePi(stale);
    let editor;
    let asked = 0;
    const ctx = staleable(
      {
        mode: "tui",
        hasUI: true,
        cwd: dir,
        model: { provider: "example-key", id: "example-model" },
        isProjectTrusted: () => false,
        sessionManager: {
          getSessionId: () => "s1",
          getEntries: () => [],
          getSessionName: () => undefined,
          getCwd: () => dir,
        },
        modelRegistry: {
          isUsingOAuth: () => false,
          getProvider: () => undefined,
          getProviderAuth: async () => {
            asked += 1;
            return { source: "environment", auth: { apiKey: "k" } };
          },
        },
        ui: {
          theme,
          setFooter() {},
          setEditorComponent: (factory) => {
            editor = factory(
              { requestRender() {}, terminal: { rows: 40, columns: 120 } },
              { borderColor: (s) => s, selectList: {} },
              { matches: () => false },
            );
          },
          setWorkingIndicator() {},
          setWorkingMessage() {},
          notify() {},
        },
      },
      stale,
    );
    look(pi);
    const fire = async (name, event = {}) => {
      for (const fn of handlers.get(name) ?? []) await fn(event, ctx);
    };
    const line = () => stripVTControlCharacters(editor.render(100).find((l) => l.includes("Session:")) ?? "");
    return { stale, handlers, ctx, fire, line, asked: () => asked };
  };
  try {
    const old = instance();
    await old.fire("session_start", { reason: "startup" });
    await new Promise((r) => setTimeout(r, 20));
    assert.doesNotMatch(old.line(), /api billing/, "unsettled: nothing yet");
    assert.ok((old.handlers.get("resources_discover") ?? []).length > 0, "pi-midnight waits for resources_discover");
    // /reload while the old instance is still waiting for its settle point.
    await old.fire("session_shutdown", { reason: "reload" });
    old.stale.on = true;
    const before = old.asked();
    // A late resources_discover reaching the old instance reads nothing of its stale ctx.
    for (const fn of old.handlers.get("resources_discover")) await fn({ reason: "startup" }, {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(old.asked(), before, "the old instance asked Pi's registry nothing after its shutdown");
    const next = instance();
    await next.fire("session_start", { reason: "reload" });
    await new Promise((r) => setTimeout(r, 20));
    assert.doesNotMatch(next.line(), /api billing/, "the new instance waits for its own settle point");
    await next.fire("resources_discover", { reason: "reload" });
    await new Promise((r) => setTimeout(r, 20));
    assert.match(next.line(), /api billing/, "and decides at it");
    await next.fire("session_shutdown", { reason: "quit" });
    assert.deepEqual(problems, []);
  } finally {
    process.off("unhandledRejection", onError);
    process.off("uncaughtException", onError);
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
