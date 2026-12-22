// The context meter on the status line: "[bar] used/limit (pct%)" from Pi's own context usage, drawn only while no
// other package says it draws one. A package that draws its own answers "context-meter-capabilities-request" on
// Pi's event bus with "context-meter-capabilities", in the same call, or announces it on its own later.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const REQUEST = "context-meter-capabilities-request";
const ANSWER = "context-meter-capabilities";
const theme = {
  fg: (token, text) => `<${token}>${text}</${token}>`,
  bold: (text) => text,
  style: (text) => text,
  getFgAnsi: () => "",
};

/** A fake Pi with a working event bus, the way packages share it. */
function fakePi() {
  const handlers = new Map();
  const listeners = new Map();
  const pi = {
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
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  return { pi, handlers };
}

/**
 * pi-midnight's footer in a fake session, with the context usage Pi reports.
 * @param {any} usage @param {(pi: any) => void} [before] @param {Map<string, string>} [statuses]
 */
async function footerWith(usage, before = () => {}, statuses = new Map()) {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("theme-meter-");
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const { pi, handlers } = fakePi();
  let footer;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: dir,
    model: undefined,
    isProjectTrusted: () => false,
    getContextUsage: () => usage,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => dir,
    },
    modelRegistry: { isUsingOAuth: () => false },
    ui: {
      theme,
      setFooter: (factory) => {
        footer = factory({ requestRender() {} }, theme, {
          onBranchChange: () => () => {},
          getExtensionStatuses: () => statuses,
        });
      },
      setEditorComponent() {},
      setWorkingIndicator() {},
      setWorkingMessage() {},
      notify() {},
    },
  };
  look(/** @type {any} */ (pi));
  before(pi);
  for (const fn of handlers.get("session_start")) await fn({}, ctx);
  const draw = () => stripVTControlCharacters(footer.render(200).join("\n"));
  const raw = () => footer.render(200).join("\n");
  const stop = async () => {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    rmSync(dir, { recursive: true, force: true });
  };
  // A reload as Pi does it: session_shutdown, then session_start again on the same event bus.
  const restart = async () => {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    for (const fn of handlers.get("session_start")) await fn({}, ctx);
  };
  return { pi, draw, raw, stop, restart };
}

test("with no package drawing a context meter, the status line draws one from Pi's context usage", async () => {
  const f = await footerWith({ tokens: 54_000, contextWindow: 200_000, percent: 27 });
  try {
    assert.match(f.draw(), /\[█{6}░{14}\] 54\.0k\/200\.0k \(27%\)/);
  } finally {
    await f.stop();
  }
});

test("the meter's color follows how full the context is, in the theme's own colors", async () => {
  for (const [tokens, token] of /** @type {[number, string][]} */ ([
    [20_000, "success"],
    [120_000, "warning"],
    [180_000, "error"],
  ])) {
    const f = await footerWith({ tokens, contextWindow: 200_000, percent: tokens / 2000 });
    try {
      assert.match(f.raw(), new RegExp(`<${token}>\\[[█░]+\\]`), `${tokens} tokens`);
    } finally {
      await f.stop();
    }
  }
});

test("a package that answers the request draws the only meter; pi-midnight draws none", async () => {
  const f = await footerWith(
    { tokens: 54_000, contextWindow: 200_000, percent: 27 },
    (pi) => {
      pi.events.on(REQUEST, () =>
        pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1", statusKey: "meter" }),
      );
    },
    new Map([["meter", "[██░░] 54.0k/270.0k"]]),
  );
  try {
    assert.doesNotMatch(f.draw(), /54\.0k\/200\.0k/);
    assert.equal((f.draw().match(/\[[█░]+\]/g) ?? []).length, 1, "only the package's meter");
  } finally {
    await f.stop();
  }
});

test("a package that loads late and announces its meter replaces pi-midnight's at once", async () => {
  const statuses = new Map();
  const f = await footerWith({ tokens: 54_000, contextWindow: 200_000, percent: 27 }, () => {}, statuses);
  try {
    assert.match(f.draw(), /54\.0k\/200\.0k/);
    statuses.set("meter", "[██░░] 54.0k/270.0k");
    f.pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1", statusKey: "meter" });
    assert.doesNotMatch(f.draw(), /54\.0k\/200\.0k/);
    assert.equal((f.draw().match(/\[[█░]+\]/g) ?? []).length, 1, "only the package's meter");
  } finally {
    await f.stop();
  }
});

test("an answer in another shape is ignored, so the meter stays", async () => {
  const f = await footerWith({ tokens: 54_000, contextWindow: 200_000, percent: 27 });
  try {
    f.pi.events.emit(ANSWER, { schema: "something-else.v1", statusKey: "meter" });
    f.pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1" });
    assert.match(f.draw(), /54\.0k\/200\.0k/);
  } finally {
    await f.stop();
  }
});

test("with no known context window, the meter shows the tokens used and --%, never a guessed share", async () => {
  const f = await footerWith({ tokens: 54_000, contextWindow: 0, percent: null });
  try {
    const out = f.draw();
    assert.match(out, /\[░{20}\] 54\.0k\/-- \(--%\)/);
  } finally {
    await f.stop();
  }
});

test("right after a compaction, before Pi knows the tokens, the meter shows -- rather than zero", async () => {
  const f = await footerWith({ tokens: null, contextWindow: 200_000, percent: null });
  try {
    assert.match(f.draw(), /\[░{20}\] --\/200\.0k \(--%\)/);
  } finally {
    await f.stop();
  }
});

test("the status named by a meter answer keeps its own colors with no setting; other statuses stay gray", async () => {
  const green = "\u001b[38;2;61;214;140m[██░░]\u001b[39m 54.0k/270.0k";
  const other = "\u001b[38;2;255;0;51mbuild failing\u001b[39m";
  const f = await footerWith(
    { tokens: 54_000, contextWindow: 200_000, percent: 27 },
    (pi) => {
      pi.events.on(REQUEST, () =>
        pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1", statusKey: "meter" }),
      );
    },
    new Map([
      ["meter", green],
      ["build", other],
    ]),
  );
  try {
    const out = f.raw();
    assert.ok(out.includes("38;2;61;214;140m[██░░]"), `the meter keeps its green: ${JSON.stringify(out)}`);
    assert.ok(!out.includes("38;2;255;0;51m"), "an unrelated status loses its own color");
    assert.match(out, /<muted>build failing<\/muted>/);
  } finally {
    await f.stop();
  }
});

// The built-in meter steps aside only while the announcing package's status is on the status line, so one meter
// is always on screen: before the package first draws, after it removes its status, and after a reload without it.
const METER = "\u001b[38;2;61;214;140m[██░░]\u001b[39m 54.0k/270.0k";
const announce = (pi) =>
  pi.events.on(REQUEST, () => pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1", statusKey: "meter" }));
const meters = (out) => (out.match(/\[[█░]+\]/g) ?? []).length;

test("an announced meter with no status yet leaves the built-in meter on screen", async () => {
  for (const status of [undefined, "", "   "]) {
    const statuses = new Map(status === undefined ? [] : [["meter", status]]);
    const f = await footerWith({ tokens: 54_000, contextWindow: 200_000, percent: 27 }, announce, statuses);
    try {
      const out = f.draw();
      assert.match(out, /54\.0k\/200\.0k \(27%\)/, `status ${JSON.stringify(status)}`);
      assert.equal(meters(out), 1);
    } finally {
      await f.stop();
    }
  }
});

test("the built-in meter gives way when the package draws, returns when it removes its status, and gives way again", async () => {
  const statuses = new Map();
  const f = await footerWith({ tokens: 54_000, contextWindow: 200_000, percent: 27 }, announce, statuses);
  try {
    assert.match(f.draw(), /54\.0k\/200\.0k/, "announced, not drawn yet");
    statuses.set("meter", METER);
    assert.doesNotMatch(f.draw(), /54\.0k\/200\.0k/, "announced and drawn");
    assert.equal(meters(f.draw()), 1);
    statuses.delete("meter");
    assert.match(f.draw(), /54\.0k\/200\.0k/, "drawn, then removed");
    assert.equal(meters(f.draw()), 1);
    statuses.set("meter", "");
    assert.match(f.draw(), /54\.0k\/200\.0k/, "status emptied");
    statuses.set("meter", METER);
    assert.doesNotMatch(f.draw(), /54\.0k\/200\.0k/, "removed, then drawn again");
    assert.equal(meters(f.draw()), 1);
  } finally {
    await f.stop();
  }
});

test("after a reload without the meter's package, the built-in meter is back with no restart", async () => {
  const statuses = new Map([["meter", METER]]);
  let loaded = true;
  const f = await footerWith(
    { tokens: 54_000, contextWindow: 200_000, percent: 27 },
    (pi) =>
      pi.events.on(REQUEST, () => {
        if (loaded) pi.events.emit(ANSWER, { schema: "context-meter-capabilities.v1", statusKey: "meter" });
      }),
    statuses,
  );
  try {
    assert.doesNotMatch(f.draw(), /54\.0k\/200\.0k/);
    // /reload: the package is gone, so it neither answers again nor keeps a status.
    loaded = false;
    statuses.delete("meter");
    await f.restart();
    assert.match(f.draw(), /54\.0k\/200\.0k/);
    assert.equal(meters(f.draw()), 1);
  } finally {
    await f.stop();
  }
});
