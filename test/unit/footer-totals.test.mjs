// The status line's token and cost totals follow entries Pi appends without telling extensions, such as the
// cache-warming usage entries Pi adds while the session is idle.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { tempDir } from "../helpers/temp-dir.mjs";

const theme = { fg: (_t, text) => text, bold: (text) => text, style: (text) => text, getFgAnsi: () => "" };

test("a usage entry Pi appends while idle shows in the totals at the next frame, with no event", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("theme-totals-");
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const handlers = new Map();
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: { on: () => () => {}, emit() {} },
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  /** @type {any[]} */
  const entries = [
    {
      type: "message",
      message: {
        role: "assistant",
        usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, cost: { total: 0.1 } },
      },
    },
  ];
  let footer;
  let reads = 0;
  let copies = 0;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: dir,
    model: undefined,
    isProjectTrusted: () => false,
    getContextUsage: () => undefined,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => {
        copies++;
        return entries.slice();
      },
      getSessionName: () => undefined,
      getCwd: () => dir,
    },
    modelRegistry: { isUsingOAuth: () => false },
    ui: {
      theme,
      setFooter: (factory) => {
        footer = factory({ requestRender() {} }, theme, {
          onBranchChange: () => () => {},
          getExtensionStatuses: () => {
            reads++;
            return new Map();
          },
        });
      },
      setEditorComponent() {},
      setWorkingIndicator() {},
      setWorkingMessage() {},
      notify() {},
    },
  };
  try {
    look(/** @type {any} */ (pi));
    for (const fn of handlers.get("session_start")) await fn({}, ctx);
    const status = () => stripVTControlCharacters(footer.render(200).join("\n"));
    assert.match(status(), /\$0\.100/);
    assert.equal(reads, 1, "the status text and context meter share one snapshot per frame");
    entries.push({
      type: "usage",
      kind: "cache-warming",
      usage: { input: 4000, output: 0, cacheRead: 0, cacheWrite: 4000, cost: { total: 0.5 } },
    });
    const before = copies;
    assert.match(status(), /\$0\.600/);
    assert.equal(copies - before, 1, "totals reuse the entries read to detect the change");
  } finally {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    rmSync(dir, { recursive: true, force: true });
  }
});
