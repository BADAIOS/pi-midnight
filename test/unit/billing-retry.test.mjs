// The model line decides how a model is paid for once per model, and tries again when a sign-in change moves the
// model without a model_select. A decision that was cut short, because the model moved again while Pi's sign-in
// lookup was running, must not count as made.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const theme = {
  fg: (/** @type {string} */ _t, /** @type {string} */ s) => s,
  bold: (/** @type {string} */ s) => s,
  style: (/** @type {string} */ s) => s,
  getFgAnsi: () => "",
};

test("a billing decision cut short by a model change is made again when the model comes back", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("theme-billing-");
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  /** @type {Map<string, Function[]>} */
  const handlers = new Map();
  /** @type {any} */
  const pi = {
    on: (/** @type {string} */ name, /** @type {Function} */ fn) =>
      handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: { on: () => () => {}, emit() {} },
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  // Each lookup of Pi's sign-in waits until the test answers it, with an API key.
  /** @type {Function[]} */
  const waiting = [];
  const answerAll = async () => {
    for (const answer of waiting.splice(0)) answer({ source: "environment", auth: { apiKey: "k" } });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  const modelA = { provider: "openai", id: "gpt-6.1-sol" };
  const modelB = { provider: "xai", id: "grok-4.7" };
  /** @type {any} */
  let footer;
  /** @type {any} */
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: dir,
    model: modelA,
    isProjectTrusted: () => false,
    getContextUsage: () => undefined,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => dir,
    },
    modelRegistry: {
      isUsingOAuth: () => false,
      getProvider: () => undefined,
      getProviderAuth: () => new Promise((yes) => waiting.push(yes)),
    },
    ui: {
      theme,
      setFooter: (/** @type {any} */ factory) => {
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
  };
  const line = () => stripVTControlCharacters(footer.render(200).join("\n"));
  try {
    look(pi);
    for (const fn of handlers.get("session_start") ?? []) await fn({}, ctx);
    // Pi fires resources_discover once every session_start has run.
    for (const fn of handlers.get("resources_discover") ?? []) await fn({}, ctx);
    line(); // the model line asks for model A's billing
    // A sign-in change moves the model to B, and back to A, while those lookups are still running.
    ctx.model = modelB;
    await answerAll();
    ctx.model = modelA;
    line();
    await answerAll();
    assert.match(line(), /api billing/, "model A's billing is decided again and shown");
  } finally {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    rmSync(dir, { recursive: true, force: true });
  }
});
