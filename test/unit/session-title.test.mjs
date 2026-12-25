// Terminal title mirrors the session name exactly through Pi's supported setTitle and session lifecycle events.
// Unnamed sessions keep Pi's usual title, and print/JSON modes stay safe.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import look from "../../extensions/theme.ts";
import { tempDir } from "../helpers/temp-dir.mjs";

const theme = {
  fg: (_token, text) => text,
  bold: (text) => text,
  style: (text) => text,
  getFgAnsi: () => "",
  getBgAnsi: () => "",
};

const STALE = "This extension ctx is stale after session replacement or reload.";

function staleable(target, stale) {
  return new Proxy(target, {
    get(obj, key, receiver) {
      if (stale.on && typeof key === "string" && key !== "then") throw new Error(STALE);
      const value = Reflect.get(obj, key, receiver);
      return value && typeof value === "object" ? staleable(value, stale) : value;
    },
  });
}

function makeHarness({ mode = "tui", hasUI = true, name = undefined, withSetTitle = true } = {}) {
  const dir = tempDir("theme-title-");
  const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const handlers = new Map();
  const listeners = new Map();
  const stale = { on: false };
  const titles = [];
  let sessionName = name;

  const pi = staleable(
    {
      on: (event, fn) => handlers.set(event, [...(handlers.get(event) ?? []), fn]),
      events: {
        on: (event, fn) => {
          listeners.set(event, [...(listeners.get(event) ?? []), fn]);
          return () =>
            listeners.set(
              event,
              (listeners.get(event) ?? []).filter((f) => f !== fn),
            );
        },
        emit: (event, data) => {
          for (const fn of listeners.get(event) ?? []) fn(data);
        },
      },
      registerMarkdownTransformer() {},
      registerToolRenderer() {},
      getThinkingLevel: () => "off",
      getMcpServers: () => [],
    },
    stale,
  );

  const ui = {
    theme,
    setFooter() {},
    setEditorComponent() {},
    setWorkingIndicator() {},
    setWorkingMessage() {},
    notify() {},
    ...(withSetTitle ? { setTitle: (title) => titles.push(title) } : {}),
  };

  const ctx = staleable(
    {
      mode,
      hasUI,
      cwd: dir,
      model: undefined,
      isProjectTrusted: () => false,
      sessionManager: {
        getSessionId: () => "s1",
        getEntries: () => [],
        getSessionName: () => sessionName,
        getCwd: () => dir,
      },
      modelRegistry: { isUsingOAuth: () => false },
      ui,
    },
    stale,
  );

  look(pi);

  const fire = async (eventName, event = {}) => {
    const results = [];
    for (const fn of handlers.get(eventName) ?? []) results.push(await fn(event, ctx));
    return results;
  };
  const piUpdateTerminalTitle = () => {
    const base = dir.split("/").at(-1);
    titles.push(sessionName ? `π - ${sessionName} - ${base}` : `π - ${base}`);
  };
  const setName = (next) => {
    sessionName = typeof next === "string" && next.trim() ? next.trim() : undefined;
  };
  const done = async () => {
    try {
      if (!stale.on) await fire("session_shutdown", { reason: "quit" });
    } finally {
      if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return { titles, fire, piUpdateTerminalTitle, setName, stale, done };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

test("naming and renaming a session sets the terminal title to exactly the session name", async () => {
  const h = makeHarness();
  try {
    await h.fire("session_start", { reason: "startup" });
    assert.deepEqual(h.titles, [], "unnamed session keeps Pi's title");

    // Simulate Pi's setSessionName(): update session name, run Pi's updateTerminalTitle(), then fire session_info_changed.
    h.setName("fix-login");
    h.piUpdateTerminalTitle();
    await h.fire("session_info_changed", { type: "session_info_changed", name: "fix-login" });
    assert.equal(h.titles.at(-1), "fix-login");

    // Rename: replaces with exact new name, no prefix or suffix.
    h.setName("Refactor billing flow");
    h.piUpdateTerminalTitle();
    await h.fire("session_info_changed", { type: "session_info_changed", name: "Refactor billing flow" });
    assert.equal(h.titles.at(-1), "Refactor billing flow");

    // Clear name: Pi's default title stays untouched.
    const countBeforeClear = h.titles.length;
    h.setName("");
    h.piUpdateTerminalTitle();
    await h.fire("session_info_changed", { type: "session_info_changed", name: undefined });
    assert.equal(h.titles.length, countBeforeClear + 1, "extension does not call setTitle when name is cleared");
    assert.match(h.titles.at(-1), /^π - /);
  } finally {
    await h.done();
  }
});

test("session_info_changed falls back to sessionManager.getSessionName when event omits name", async () => {
  const h = makeHarness({ name: "from-manager" });
  try {
    await h.fire("session_info_changed", { type: "session_info_changed" });
    assert.deepEqual(h.titles, ["from-manager"]);
  } finally {
    await h.done();
  }
});

for (const reason of ["startup", "new", "resume", "fork"]) {
  test(`named session on ${reason} sets exact title and survives Pi's rebind updateTerminalTitle()`, async () => {
    const h = makeHarness({ name: `session-${reason}` });
    try {
      await h.fire("session_start", { reason });
      assert.equal(h.titles.at(-1), `session-${reason}`);
      await h.fire("resources_discover", { reason: "startup" });
      // Pi's rebindCurrentSession() awaits updateAvailableProviderCount() and calls updateTerminalTitle() after extensions bind.
      await Promise.resolve();
      h.piUpdateTerminalTitle();
      await nextTurn();
      assert.equal(h.titles.at(-1), `session-${reason}`);
    } finally {
      await h.done();
    }
  });
}

test("named session on reload sets exact title immediately after Pi resets UI", async () => {
  const h = makeHarness({ name: "reloaded-work" });
  try {
    h.piUpdateTerminalTitle();
    await h.fire("session_start", { reason: "reload" });
    await h.fire("resources_discover", { reason: "reload" });
    assert.equal(h.titles.at(-1), "reloaded-work");
    const countAfterReload = h.titles.length;
    await nextTurn();
    assert.equal(h.titles.length, countAfterReload, "reload does not queue a redundant title write");
  } finally {
    await h.done();
  }
});

test("unnamed sessions never call setTitle across startup, resume, fork, reload, and resources_discover", async () => {
  for (const reason of ["startup", "new", "resume", "fork", "reload"]) {
    const h = makeHarness({ name: undefined });
    try {
      await h.fire("session_start", { reason });
      await h.fire("resources_discover", { reason: reason === "reload" ? "reload" : "startup" });
      await nextTurn();
      assert.deepEqual(h.titles, [], reason);
    } finally {
      await h.done();
    }
  }
});

test("print and JSON modes never call setTitle, while RPC mode sets it", async () => {
  for (const mode of ["print", "json"]) {
    const h = makeHarness({ mode, hasUI: false, name: "headless-session" });
    try {
      await h.fire("session_start", { reason: "startup" });
      await h.fire("resources_discover", { reason: "startup" });
      await h.fire("session_info_changed", { type: "session_info_changed", name: "headless-renamed" });
      await nextTurn();
      assert.deepEqual(h.titles, [], `${mode} mode must not call setTitle`);
    } finally {
      await h.done();
    }
  }

  const rpc = makeHarness({ mode: "rpc", hasUI: true, name: "rpc-session" });
  try {
    await rpc.fire("session_start", { reason: "startup" });
    assert.equal(rpc.titles.at(-1), "rpc-session");
    rpc.setName("rpc-renamed");
    await rpc.fire("session_info_changed", { type: "session_info_changed", name: "rpc-renamed" });
    assert.equal(rpc.titles.at(-1), "rpc-renamed");
  } finally {
    await rpc.done();
  }
});

test("session_shutdown cancels a pending startup title write and never touches the stale ctx", async () => {
  const h = makeHarness({ name: "closing-soon" });
  const problems = [];
  const onError = (error) => problems.push(String(error?.message ?? error));
  process.on("unhandledRejection", onError);
  process.on("uncaughtException", onError);
  try {
    await h.fire("session_start", { reason: "startup" });
    await h.fire("resources_discover", { reason: "startup" });
    const countBeforeShutdown = h.titles.length;
    await h.fire("session_shutdown", { reason: "reload" });
    h.stale.on = true;
    await nextTurn();
    assert.equal(h.titles.length, countBeforeShutdown);
    assert.deepEqual(problems, []);
  } finally {
    process.off("unhandledRejection", onError);
    process.off("uncaughtException", onError);
    await h.done();
  }
});

test("a session renamed or cleared before the post-bind title sync uses the latest name", async () => {
  const renamed = makeHarness({ name: "initial" });
  try {
    await renamed.fire("session_start", { reason: "startup" });
    await renamed.fire("resources_discover", { reason: "startup" });
    renamed.setName("updated-before-sync");
    await nextTurn();
    assert.equal(renamed.titles.at(-1), "updated-before-sync");
  } finally {
    await renamed.done();
  }

  const cleared = makeHarness({ name: "initial" });
  try {
    await cleared.fire("session_start", { reason: "startup" });
    await cleared.fire("resources_discover", { reason: "startup" });
    cleared.setName("");
    const countBeforeSync = cleared.titles.length;
    await nextTurn();
    assert.equal(cleared.titles.length, countBeforeSync);
  } finally {
    await cleared.done();
  }
});

test("a missing ctx.ui.setTitle method does not throw", async () => {
  const h = makeHarness({ name: "no-setter", withSetTitle: false });
  try {
    await h.fire("session_start", { reason: "startup" });
    await h.fire("resources_discover", { reason: "startup" });
    await h.fire("session_info_changed", { type: "session_info_changed", name: "still-no-setter" });
    await nextTurn();
    assert.deepEqual(h.titles, []);
  } finally {
    await h.done();
  }
});

test("first input recovers the exact title once after a delayed resources_discover loses the rebind race", async () => {
  const h = makeHarness({ name: "Budget check" });
  try {
    await h.fire("session_start", { reason: "startup" });
    await h.fire("resources_discover", { reason: "startup" });
    // Simulate a later extension's resources_discover awaiting async I/O longer than one turn:
    // Midnight's one-shot setImmediate runs first, then Pi's rebindCurrentSession() calls updateTerminalTitle().
    await nextTurn();
    assert.equal(h.titles.at(-1), "Budget check");
    h.piUpdateTerminalTitle();
    assert.match(h.titles.at(-1), /^π - Budget check - /);

    // First user input recovers the exact title once without altering or swallowing the input.
    const firstResults = await h.fire("input", { type: "input", text: "hello", source: "interactive" });
    assert.ok(firstResults.every((r) => r === undefined || r?.action === "continue"));
    assert.equal(h.titles.at(-1), "Budget check");

    // Subsequent inputs do not reapply the title.
    const countAfterRecovery = h.titles.length;
    const secondResults = await h.fire("input", { type: "input", text: "again", source: "interactive" });
    assert.ok(secondResults.every((r) => r === undefined || r?.action === "continue"));
    assert.equal(h.titles.length, countAfterRecovery);
  } finally {
    await h.done();
  }
});

test("renaming or clearing before first input cancels pending title recovery", async () => {
  const renamed = makeHarness({ name: "Budget check" });
  try {
    await renamed.fire("session_start", { reason: "startup" });
    await renamed.fire("resources_discover", { reason: "startup" });
    await nextTurn();
    renamed.piUpdateTerminalTitle();
    renamed.setName("Invoice review");
    renamed.piUpdateTerminalTitle();
    await renamed.fire("session_info_changed", { type: "session_info_changed", name: "Invoice review" });
    assert.equal(renamed.titles.at(-1), "Invoice review");
    const countAfterRename = renamed.titles.length;
    await renamed.fire("input", { type: "input", text: "hi", source: "interactive" });
    assert.equal(renamed.titles.length, countAfterRename, "no redundant write after rename");
  } finally {
    await renamed.done();
  }

  const cleared = makeHarness({ name: "Budget check" });
  try {
    await cleared.fire("session_start", { reason: "startup" });
    await cleared.fire("resources_discover", { reason: "startup" });
    await nextTurn();
    cleared.piUpdateTerminalTitle();
    cleared.setName("");
    cleared.piUpdateTerminalTitle();
    await cleared.fire("session_info_changed", { type: "session_info_changed", name: undefined });
    const countAfterClear = cleared.titles.length;
    await cleared.fire("input", { type: "input", text: "hi", source: "interactive" });
    assert.equal(cleared.titles.length, countAfterClear, "no title write after clearing name");
    assert.match(cleared.titles.at(-1), /^π - /);
  } finally {
    await cleared.done();
  }
});

test("reload and unnamed sessions never arm input title recovery", async () => {
  const reloaded = makeHarness({ name: "reloaded-work" });
  try {
    await reloaded.fire("session_start", { reason: "reload" });
    await reloaded.fire("resources_discover", { reason: "reload" });
    const countAfterReload = reloaded.titles.length;
    await reloaded.fire("input", { type: "input", text: "hi", source: "interactive" });
    assert.equal(reloaded.titles.length, countAfterReload);
  } finally {
    await reloaded.done();
  }

  const unnamed = makeHarness({ name: undefined });
  try {
    await unnamed.fire("session_start", { reason: "startup" });
    await unnamed.fire("resources_discover", { reason: "startup" });
    await nextTurn();
    await unnamed.fire("input", { type: "input", text: "hi", source: "interactive" });
    assert.deepEqual(unnamed.titles, []);
  } finally {
    await unnamed.done();
  }
});

test("a session's name reaches the title without a code that the terminal obeys", async () => {
  const name = "a\x1b]52;c;aGk=\x07b\x9b2J\u202ec";
  const h = makeHarness({ name });
  try {
    await h.fire("session_info_changed", { type: "session_info_changed" });
    await h.fire("session_info_changed", { type: "session_info_changed", name });
    await h.fire("session_info_changed", { type: "session_info_changed", name: "Müller 计划 👩‍💻" });
    assert.deepEqual(h.titles, ["ab2Jc", "ab2Jc", "Müller 计划 👩‍💻"]);
  } finally {
    await h.done();
  }
});
