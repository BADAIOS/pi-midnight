import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { cells } from "../helpers/cells.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { processTempDir } from "../helpers/temp-dir.mjs";

const sdk = await import("@earendil-works/pi-coding-agent");
const tuiModule = await import("@earendil-works/pi-tui");
const { Text, visibleWidth, stripTerminalSequences } = tuiModule;

// With PI_CARD_OMIT_REGISTRATION set, the cards are not registered and Pi draws its own tool rows, so
// the tests can be run once against Pi's own rendering to show they detect the cards' absence.
const file = new URL("../../extensions/terminal-cards.ts", import.meta.url);
const extension =
  existsSync(file) && !process.env.PI_CARD_OMIT_REGISTRATION ? (await import(file.href)).default : undefined;
const root = processTempDir("terminal-cards-");
// A settings file whose keepToolDisplays names one tool by its short name and one by its full name, read when
// the cards register.
const agentFolder = join(root, "agent");
await mkdir(agentFolder);
await writeFile(
  join(agentFolder, "pi-midnight.json"),
  JSON.stringify({ keepToolDisplays: ["kept_tool", "mcp__server__full_kept"] }),
);
process.env.PI_CODING_AGENT_DIR = agentFolder;
const settings = sdk.SettingsManager.inMemory({ compaction: { enabled: false } });
const loader = new sdk.DefaultResourceLoader({
  cwd: root,
  agentDir: root,
  settingsManager: settings,
  noExtensions: true,
  noSkills: true,
  noThemes: true,
  noContextFiles: true,
  noPromptTemplates: true,
  extensionFactories: extension ? [{ name: "terminal-cards", factory: extension }] : [],
});
await loader.reload();
assert.deepEqual(loader.getExtensions().errors, []);
/** @type {any} */
const runner = new /** @type {any} */ (sdk.ExtensionRunner)(
  loader.getExtensions().extensions,
  sdk.createExtensionRuntime(),
  root,
);
// The cards are checked under the Midnight theme, whose look they pin; one test checks Pi's own dark theme.
const themeModule0 = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const useMidnight = () =>
  themeModule0.setThemeInstance(
    themeModule0.loadThemeFromPath(new URL("../../themes/Midnight.json", import.meta.url).pathname),
  );
useMidnight();
/** @type {Record<string, any>} */
const builtins = Object.fromEntries(
  [
    sdk.createReadToolDefinition,
    sdk.createWriteToolDefinition,
    sdk.createEditToolDefinition,
    sdk.createGrepToolDefinition,
    sdk.createLsToolDefinition,
    sdk.createFindToolDefinition,
  ].map((make) => {
    const definition = make(root);
    return [definition.name, definition];
  }),
);
/** A tool result. @param {string} value @returns {any} */
const text = (value) => ({ content: [{ type: "text", text: value }], details: undefined });
const plain = (card, width = 100) => card.render(width).map(stripTerminalSequences).join("\n");
// 300 distinct words, so a dropped or reordered piece of a long line is visible.
const LONG_SEQUENCE = Array.from({ length: 300 }, (_, i) => `w${String(i).padStart(3, "0")}`).join(" ");
/**
 * A tool row as Pi draws it, with the cards loaded.
 * @param {string} name @param {any} args @param {any} [result] @param {any} [base] @param {any} [options]
 */
function card(name, args, result, base = builtins[name], options = {}) {
  const renderers = runner.resolveToolRenderers(name, () => base);
  const host = new sdk.ToolExecutionComponent(
    name,
    `fixture-${name}`,
    args,
    options,
    renderers,
    /** @type {any} */ ({ requestRender() {} }),
    root,
  );
  if (result) host.updateResult(result, options.partial ?? false);
  return host;
}
/** @type {[string, any, string, string][]} */
const cases = [
  ["read", { path: "references/guide.md", offset: 2, limit: 4 }, "READ:", "Read guide.md"],
  ["read", { path: "skills/design/SKILL.md" }, "SKILL:", "Read design"],
  ["write", { path: "notes.md", content: "new" }, "WRITE:", "Write notes.md"],
  ["edit", { path: "src/a.ts", oldText: "old", newText: "new" }, "EDIT:", "Update a.ts"],
  ["grep", { pattern: "renderCall", path: "theme/" }, "SEARCH:", "Find renderCall"],
  ["ls", { path: "extensions/" }, "LIST:", "List extensions"],
  ["find", { pattern: "*.md", path: "specs/" }, "FIND:", "Find *.md"],
  ["mcp__browser__get_app_state", { app: "VS Code" }, "TOOL:", "Get app state"],
  ["late_service_search", { query: "guide" }, "TOOL:", "Late service search"],
];

try {
  await test("MCP cards name the requested server or the full tool name, and never guess a server", () => {
    for (const [name, args, expected] of /** @type {[string, any, string][]} */ ([
      ["mcp", { server: "example-desktop", tool: "get_app_state" }, "MCP · example-desktop · get_app_state"],
      ["functions.mcp", { tool: "example-desktop_get_app_state" }, "MCP · example-desktop_get_app_state"],
      ["mcp", { server: "example-calendar", search: "calendar" }, "MCP · example-calendar · Search"],
      ["mcp__codex_computer_use", { tool: "get_app_state" }, "MCP · codex_computer_use · get_app_state"],
      ["mcp__browser__get_app_state", {}, "MCP · browser · Get app state"],
      ["mcp", { search: "calendar" }, "MCP · Search"],
    ])) {
      const original = JSON.stringify(args);
      const host = card(name, args, text("UNCHANGED RESULT"));
      assert.ok(plain(host, 160).includes(expected), plain(host, 160));
      host.setExpanded(true);
      assert.match(plain(host, 160), /UNCHANGED RESULT/);
      assert.equal(JSON.stringify(args), original);
    }
  });
  // Each case is a tool name, its arguments, the label the card's frame shows, and the card's summary.
  for (const [name, args, label, summary] of cases) {
    for (const width of [12, 24, 40, 80, 100, 120, 160]) {
      await test(`the ${name} tool's ${label.slice(0, -1)} card draws closed and open at ${width} columns`, () => {
        const result = text(`first returned line\n${"available detail ".repeat(30)}\nLAST AVAILABLE LINE`);
        const original = structuredClone(result);
        const host = card(name, args, result);
        const compact = plain(host, width);
        assert.match(compact, new RegExp(label), "the card's frame shows the tool's label");
        if (width >= 40) assert.ok(compact.includes(summary));
        assert.equal((compact.match(/╭/g) ?? []).length, 1, "only the result card remains");
        assert.ok(!compact.includes("LAST AVAILABLE LINE"));
        host.setExpanded(true); // Opens the card the way ctrl+o does for every tool block.
        const expanded = plain(host, width);
        if (label === "TOOL:")
          assert.ok(expanded.replace(/[│\s]/g, "").includes("Details"), "generic Details survives narrow wrapping");
        else assert.doesNotMatch(expanded, /Arguments:|Original rendering|Returned content|Result details:/);
        if (width >= 40) assert.match(expanded, /LAST AVAILABLE LINE/);
        assert.ok(host.render(width).every((row) => visibleWidth(row) <= width));
        host.setExpanded(false);
        assert.equal(plain(host, width), compact);
        assert.deepEqual(result, original, "rendering does not rewrite results");
      });
    }
  }

  await test("expanded writes show multiline Markdown and TypeScript source, not diagnostic JSON or the success receipt", () => {
    for (const [path, content, lines] of /** @type {[string, string, string[]][]} */ ([
      [
        "notes.md",
        "# Release notes\n\nKeep **source** readable.\n- First item\n- Second item\n\n`literal \\n stays literal`\n",
        [
          "# Release notes",
          "Keep **source** readable.",
          "- First item",
          "- Second item",
          "`literal \\n stays literal`",
        ],
      ],
      [
        "src/message.ts",
        'export function message(name: string): string {\n  const suffix = "\\n";\n  return "Hello, " + name + suffix;\n}\n',
        [
          "export function message(name: string): string {",
          'const suffix = "\\n";',
          'return "Hello, " + name + suffix;',
        ],
      ],
    ])) {
      const args = { path, content };
      const original = structuredClone(args);
      const host = card("write", args);
      const closedCall = plain(host);
      assert.doesNotMatch(closedCall, /Release notes|const suffix/);
      host.setExpanded(true);
      const checkSource = () => {
        const opened = plain(host);
        for (const line of lines) assert.equal(opened.split(line).length - 1, 1, line);
        assert.doesNotMatch(opened, /Arguments:|Original rendering|Returned content|Result details:|Tool: write/);
        assert.doesNotMatch(opened, /Successfully wrote/);
      };
      checkSource(); // The call can be opened before any result exists.
      host.setExpanded(false);
      assert.equal(plain(host), closedCall);
      host.updateResult(text(`Successfully wrote to ${path}`));
      const closedResult = plain(host);
      host.setExpanded(true);
      checkSource();
      if (path.endsWith(".ts")) {
        const sourceRow = host.render(100).find((row) => stripTerminalSequences(row).includes("export function"));
        const at = stripTerminalSequences(sourceRow).indexOf("export function");
        const expected = cells(sdk.highlightCode(lines[0], "typescript")[0]);
        assert.deepEqual(cells(sourceRow).slice(at, at + expected.length), expected, "Pi's actual source colors");
      }
      host.setExpanded(false);
      assert.equal(plain(host), closedResult);
      assert.deepEqual(args, original, "source is displayed, never JSON-decoded or rewritten");
    }
  });

  await test("whitespace-only writes stay distinct from empty files before and after the result", () => {
    const content = "  \n  ";
    for (const path of ["notes.ts", "notes.unknown"]) {
      const args = { path, content };
      const original = structuredClone(args);
      const host = card("write", args);
      host.setExpanded(true);
      assert.match(plain(host), /\(whitespace-only source\)/, path);
      assert.doesNotMatch(plain(host), /\(empty file\)/, path);
      host.updateResult(text(`Successfully wrote to ${path}`));
      const afterResult = plain(host);
      assert.match(afterResult, /\(whitespace-only source\)/, path);
      assert.doesNotMatch(afterResult, /\(empty file\)|Successfully wrote/, path);
      assert.deepEqual(args, original, "display leaves the written source unchanged");
    }
    const empty = card("write", { path: "empty.md", content: "" }, text("Successfully wrote to empty.md"));
    empty.setExpanded(true);
    assert.match(plain(empty), /\(empty file\)/);
  });

  await test("native read, skill, search, find, and list output appears once without arguments or metadata", () => {
    for (const [name, args] of cases.filter(([name]) => ["read", "grep", "find", "ls"].includes(name))) {
      const result = text("FIRST UNIQUE ROW\nSECOND UNIQUE ROW\nLAST UNIQUE ROW");
      const original = structuredClone(result);
      const host = card(name, args, result);
      const closed = plain(host);
      host.setExpanded(true);
      const opened = plain(host);
      for (const line of result.content[0].text.split("\n")) assert.equal(opened.split(line).length - 1, 1, name);
      assert.doesNotMatch(opened, /Arguments:|Original rendering|Returned content|Result details:/, name);
      host.setExpanded(false);
      assert.equal(plain(host), closed);
      assert.deepEqual(result, original);
    }
  });

  await test("native cards retain raw results when the downstream renderer is missing or empty", () => {
    for (const base of [{}, { renderResult: () => new Text(" \n ", 0, 0) }])
      for (const name of ["read", "edit", "write", "grep", "find", "ls"]) {
        const host = card(name, { path: "a.txt", content: "written source" }, text("RAW FALLBACK END"), base);
        host.setExpanded(true);
        const opened = plain(host);
        assert.equal(opened.split("RAW FALLBACK END").length - 1, 1, name);
        assert.doesNotMatch(opened, /Original rendering|Arguments:/, name);
      }
    const empty = card("write", { path: "empty.txt", content: "" }, text("Successfully wrote to empty.txt"));
    empty.setExpanded(true);
    assert.match(plain(empty), /empty file/);
    assert.doesNotMatch(plain(empty), /Successfully wrote/);
  });

  await test("native source, raw fallback, and result diffs keep long text and literal backslashes at narrow widths", () => {
    const content = `SOURCE START\n${LONG_SEQUENCE}\n${"界".repeat(3)}\nconst literal = "\\n\\t\\u0041";\nSOURCE END`;
    const hosts = [
      card("write", { path: "a.ts", content }, text("Successfully wrote to a.ts")),
      card("read", { path: "a.txt" }, text(content)),
      card(
        "edit",
        { path: "a.ts" },
        { ...text("Successfully replaced the text."), details: { diff: `+ 1 ${content}` } },
      ),
      card("read", { path: "a.txt" }, text(content), {}),
    ];
    for (const host of hosts) {
      host.setExpanded(true);
      for (const width of [1, 2, 5, 11, 12, 24, 40, 100]) {
        const rows = host.render(width);
        assert.ok(
          rows.every((row) => visibleWidth(row) <= width),
          `fits ${width}`,
        );
        const joined = rows.map(stripTerminalSequences).join("").replace(/[│\s]/g, "");
        assert.ok(joined.includes(LONG_SEQUENCE.replace(/\s/g, "")), `complete at ${width}`);
        assert.ok(joined.includes('constliteral="\\n\\t\\u0041";'), `literal backslashes at ${width}`);
        assert.ok(joined.includes("SOURCEEND"), `last row at ${width}`);
      }
    }
  });

  await test("expanded native bodies retain every line beyond the stock folded preview", () => {
    const content = Array.from({ length: 80 }, (_, i) => `UNIQUE ROW ${String(i).padStart(3, "0")}`).join("\n");
    const hosts = [
      card("write", { path: "notes.md", content }, text("Successfully wrote to notes.md")),
      card("read", { path: "notes.md" }, text(content)),
      card(
        "edit",
        { path: "notes.md" },
        {
          ...text("Successfully replaced the text."),
          details: {
            diff: content
              .split("\n")
              .map((line, i) => `+ ${i + 1} ${line}`)
              .join("\n"),
          },
        },
      ),
    ];
    for (const host of hosts) {
      host.setExpanded(true);
      for (const width of [24, 100]) {
        const joined = plain(host, width).replace(/[│\s]/g, "");
        for (const line of content.split("\n")) assert.equal(joined.split(line.replace(/\s/g, "")).length - 1, 1);
      }
    }
  });

  await test("write source colors follow dark and light theme changes, including while folded", () => {
    const content = 'export const greeting: string = "Hello";';
    const host = card("write", { path: "a.ts", content }, text("Successfully wrote to a.ts"));
    const drawn = [];
    try {
      for (const name of ["dark", "light", "Midnight"]) {
        host.setExpanded(false);
        if (name === "Midnight") useMidnight();
        else sdk.initTheme(name);
        host.invalidate();
        host.setExpanded(true);
        const row = host.render(100).find((row) => stripTerminalSequences(row).includes(content));
        const at = stripTerminalSequences(row).indexOf(content);
        const expected = cells(sdk.highlightCode(content, "typescript")[0]);
        assert.deepEqual(cells(row).slice(at, at + expected.length), expected, name);
        drawn.push(row);
      }
      assert.equal(new Set(drawn).size, 3, "all three themes rebuild source colors");
    } finally {
      useMidnight();
    }
  });

  await test("native result components keep row state and receive invalidation while folded", () => {
    let created = 0;
    let invalidations = 0;
    const downstream = {
      renderCall() {
        assert.fail("native call previews stay disabled");
      },
      renderResult(_result, _options, _theme, ctx) {
        ctx.state.seen = (ctx.state.seen ?? 0) + 1;
        if (ctx.lastComponent) return ctx.lastComponent;
        created++;
        return {
          render: () => ["NATIVE STATEFUL BODY"],
          invalidate() {
            invalidations++;
          },
        };
      },
    };
    const host = card("read", { path: "a.txt" }, text("raw"), downstream);
    host.setExpanded(true);
    assert.equal(plain(host).split("NATIVE STATEFUL BODY").length - 1, 1);
    host.setExpanded(false);
    host.invalidate();
    assert.ok(invalidations > 0);
    host.setExpanded(true);
    assert.equal(plain(host).split("NATIVE STATEFUL BODY").length - 1, 1);
    assert.equal(created, 1);
  });

  await test("native errors and partial results remain visible once, with controls removed and results unchanged", () => {
    for (const name of ["read", "write", "edit", "grep", "find", "ls"]) {
      for (const partial of [false, true]) {
        const result = {
          ...text("ERROR OR PARTIAL START\n\x1b[2J\x07UNIQUE END"),
          isError: !partial,
          details: { diff: "- 1 unused\n+ 1 unused" },
        };
        const original = structuredClone(result);
        const host = card(name, { path: "a.txt", content: "safe\nsource" }, result, undefined, { partial });
        host.setExpanded(true);
        const rows = host.render(100);
        const opened = rows.map(stripTerminalSequences).join("\n");
        assert.match(opened, partial ? /Partial/ : /Error/);
        assert.equal(opened.split("UNIQUE END").length - 1, 1, name);
        assert.ok(!rows.join("").includes("\x1b[2J") && !rows.join("").includes("\x07"), name);
        assert.deepEqual(result, original);
      }
    }
  });

  await test("the cards register one tool renderer and nothing else, and the tests fail when it is missing", () => {
    const extensions = loader.getExtensions().extensions;
    assert.equal(extensions.length, 1);
    assert.equal(extensions[0].tools.size, 0);
    assert.equal(extensions[0].handlers.size, 0, "no events, observers or execution hooks");
    assert.equal(extensions[0].toolRenderers.length, 1);
    for (const slot of ["messageRenderers", "commands", "flags", "shortcuts"])
      assert.equal(extensions[0][slot].size, 0, slot);
    assert.equal(extensions[0].entryRenderers?.size ?? 0, 0, "entryRenderers");
    assert.equal(extensions[0].markdownTransformer, undefined, "markdownTransformer");
    const native = new sdk.ToolExecutionComponent(
      "read",
      "negative",
      { path: "a.md" },
      {},
      builtins.read,
      /** @type {any} */ ({ requestRender() {} }),
      root,
    );
    native.updateResult(text("original"));
    assert.doesNotMatch(plain(native), /READ:/, "omitted registration is not a false green");
  });

  await test("Pi's shell tools keep their own rendering under their exact names, and keepToolDisplays tools under every namespace spelling", () => {
    // An owner with Pi's default shell, so only the names decide. A tool that draws its own shell keeps it anyway.
    const owner = Object.freeze({ renderCall: () => new Text("OWNER", 0, 0) });
    for (const name of ["bash", "powershell"]) {
      assert.equal(
        runner.resolveToolRenderers(name, () => owner),
        owner,
        name,
      );
      // Another tool that happens to be named bash or powershell is not one the command boxes draw.
      for (const qualified of [`functions.${name}`, `functions__${name}`, `mcp__owner__${name}`])
        assert.notEqual(
          runner.resolveToolRenderers(qualified, () => owner),
          owner,
          `${qualified} gets a card`,
        );
    }
    assert.match(plain(card("mcp__owner__bash", { command: "ls" }, text("listing"), {})), /TOOL:/);
    for (const name of ["kept_tool"]) {
      for (const qualified of [name, `functions.${name}`, `functions__${name}`, `mcp__owner__${name}`]) {
        let calls = 0;
        assert.equal(
          runner.resolveToolRenderers(qualified, () => {
            calls++;
            return owner;
          }),
          owner,
          qualified,
        );
        assert.equal(calls, 1);
      }
    }
    // A name written in full in keepToolDisplays matches the full tool name.
    assert.equal(
      runner.resolveToolRenderers("mcp__server__full_kept", () => owner),
      owner,
      "a full name in the setting",
    );
    const other = runner.resolveToolRenderers("other_tool", () => owner);
    assert.notEqual(other, owner, "a tool outside the list gets a card");
  });

  await test("running, empty, failed, partial, truncated, long, and escape-filled results keep the text they carry", () => {
    const running = card("read", { path: "a.md" });
    assert.match(plain(running), /READ:/);
    assert.match(plain(running), /Waiting/);
    running.markExecutionStarted();
    assert.match(plain(running), /Running/);
    for (const [label, result, options] of /** @type {[string, any, any][]} */ ([
      ["Empty", text(""), {}],
      ["Error", { ...text("No such file\nERROR END"), isError: true }, {}],
      ["Partial", text("stream first\nSTREAM END"), { partial: true }],
      [
        "Truncated",
        {
          ...text("producer returned only\n[Output truncated. Original disclosure.]"),
          details: {
            truncation: { truncated: true, totalLines: 500, outputLines: 2, truncatedBy: "lines" },
          },
        },
        {},
      ],
      ["Returned", text(`head\n${LONG_SEQUENCE}\nLONG END`), {}],
    ])) {
      const host = card("read", { path: "a.md" }, result, undefined, options);
      assert.match(plain(host), new RegExp(label));
      host.setExpanded(true);
      const output = plain(host);
      for (const part of result.content) {
        for (const line of part.text.split("\n")) if (line.length < 60 && line) assert.ok(output.includes(line), line);
      }
      assert.ok(host.render(40).every((row) => visibleWidth(row) <= 40));
      if (label === "Returned") {
        // The whole long line survives in the open card, once joined back across wrapped rows and frame edges.
        const joined = output.replace(/[│┃|]/g, "").replace(/\s+/g, "");
        assert.ok(joined.includes(LONG_SEQUENCE.replace(/\s+/g, "")), "every word of the long line, in order");
      }
    }
    const hostile = card(
      "mcp__x__inspect",
      { path: `a\n${"界".repeat(100)}\x1b[2J\x07`, query: "\x9b31muser" },
      text("first\n\x1b[31mred\x1b[0m \x1b[2J\x07tail\nEND"),
    );
    hostile.setExpanded(true);
    for (const width of [1, 2, 5, 9, 20, 80, 100, 120, 160]) {
      const rows = hostile.render(width);
      assert.ok(
        rows.every((row) => visibleWidth(row) <= width),
        `hostile ${width}`,
      );
      assert.ok(
        !rows.join("").includes("\x1b[2J") && !rows.join("").includes("\x07") && !rows.join("").includes("\x9b"),
      );
    }
    const opened = plain(hostile);
    for (const kept of ["first", "red", "tail", "END"]) assert.match(opened, new RegExp(kept), kept);
    // In one column, the wide characters of the path stay as escapes instead of being dropped.
    assert.match(hostile.render(1).map(stripTerminalSequences).join(""), /\\u\{754c\}/);
    // A response with only an image is a result, not an empty one.
    const image = card("mcp__x__snapshot", {}, { content: [{ type: "image", data: "AAAA", mimeType: "image/png" }] });
    assert.match(plain(image), /Returned/);
    assert.doesNotMatch(plain(image), /Empty/);
  });

  await test("truncation comes from Pi's details and notices, never from ordinary words in the content", () => {
    const status = (result) =>
      stripTerminalSequences(card("read", { path: "notes.md" }, result).render(100).join("\n"));
    const complete = text("The output was not truncated.\nA limit reached in the story is just prose.");
    assert.match(status(complete), /Returned/);
    assert.doesNotMatch(status(complete), /Truncated/);
    assert.match(status({ ...complete, details: { truncation: { truncated: false } } }), /Returned/);
    // An explicit truncated: false wins over a notice that would otherwise count.
    assert.match(
      status({
        ...text("line 1\n\n[Showing lines 1-2000 of 5000. Use offset=2001 to continue.]"),
        details: { truncation: { truncated: false } },
      }),
      /Returned/,
    );
    assert.match(status({ ...text("a/\nb/"), details: { entryLimitReached: 500 } }), /Truncated/);
    assert.match(status({ ...text("a:1: x"), details: { linesTruncated: true } }), /Truncated/);
    assert.match(status({ ...text("partial body"), details: { truncation: { truncated: true } } }), /Truncated/);
    assert.match(status({ ...text("a:1: x"), details: { matchLimitReached: 100 } }), /Truncated/);
    assert.match(status({ ...text("a.ts"), details: { resultLimitReached: 1000 } }), /Truncated/);
    assert.match(
      status(text("line 1\nline 2\n\n[Showing lines 1-2000 of 5000. Use offset=2001 to continue.]")),
      /Truncated/,
    );
    assert.match(
      status(text("a:1: x\n\n[100 matches limit reached. Use limit=200 for more, or refine pattern]")),
      /Truncated/,
    );
    assert.match(status(text("body\n\n[120 more lines in file. Use offset=81 to continue.]")), /Truncated/);
    const cut = card(
      "read",
      { path: "notes.md" },
      { ...text("partial body"), details: { truncation: { truncated: true } } },
    );
    cut.setExpanded(true);
    assert.match(plain(cut), /Expansion cannot recover omitted content/, "a truncated result says so when open");
    const open = card("read", { path: "notes.md" }, complete);
    open.setExpanded(true);
    assert.doesNotMatch(
      plain(open),
      /Expansion cannot recover omitted content/,
      "no false warning on complete content",
    );
  });

  await test("a click opens a restored result's card, and the frame starts at Pi's output padding", () => {
    const result = Object.freeze({
      content: Object.freeze([Object.freeze({ type: "text", text: "RESTORED END" })]),
      details: Object.freeze({ opaque: "retained" }),
    });
    for (const outputPad of [0, 1, 3]) {
      const host = card("read", { path: "a.md" }, result, undefined, { outputPad });
      const compact = plain(host, 80);
      assert.equal(
        host.handleMouse(
          /** @type {any} */ ({
            type: "click",
            button: "left",
            x: 5,
            y: 2,
            width: 80,
            height: host.render(80).length,
          }),
        )?.handled,
        true,
      );
      assert.match(plain(host, 80), /RESTORED END/);
      host.setExpanded(false);
      assert.equal(plain(host, 80), compact);
      const top = host.render(80).find((line) => stripTerminalSequences(line).includes("╭"));
      assert.equal(stripTerminalSequences(top).indexOf("╭"), outputPad);
    }
  });

  await test("colored edit result diffs appear once without serialized metadata or routine receipts, and survive theme invalidation", () => {
    const result = {
      ...text("Successfully replaced the text."),
      details: { diff: "- 1 old\n+ 1 new", firstChangedLine: 1, retained: "ALL METADATA" },
      structuredContent: { keep: true },
    };
    const original = structuredClone(result);
    const definition = builtins.edit;
    const keys = Object.getOwnPropertyDescriptors(definition);
    // Pi's edit call renderer can read the file to build a preview, so the card never calls it.
    let callRendered = 0;
    const spied = {
      ...definition,
      renderCall: (/** @type {any[]} */ ...args) => {
        callRendered++;
        return definition.renderCall(...args);
      },
    };
    const host = card("edit", { path: "a.ts", oldText: "old", newText: "new" }, result, spied);
    host.setExpanded(true);
    const before = host.render(100).join("\n");
    assert.doesNotMatch(
      stripTerminalSequences(before),
      /ALL METADATA|Successfully replaced|Arguments:|Result details:/,
    );
    assert.equal(stripTerminalSequences(before).split("1 old").length - 1, 1);
    assert.equal(stripTerminalSequences(before).split("1 new").length - 1, 1);
    // Pi's own diff rows carry the diff colors, not only the frame or the details text. The removed row is
    // mostly red, the added row is mostly green, and the two differ.
    const rows = host.render(100);
    const diffRow = (needle) =>
      rows.find((row) => {
        const t = stripTerminalSequences(row);
        return t.includes(needle) && !t.includes('"diff"') && !t.includes("\\n");
      });
    const colorOf = (row, needle) => {
      const at = row.indexOf(needle);
      // Reads the 24-bit color escapes in the row.
      const found = [...row.slice(0, at).matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m/g)].at(-1);
      return found ? found.slice(1, 4).map(Number) : undefined;
    };
    const oldRow = diffRow("1 old");
    const newRow = diffRow("1 new");
    assert.ok(oldRow && newRow, "both of Pi's diff rows are drawn");
    const [or, og, ob] = colorOf(oldRow, "old") ?? [];
    const [nr, ng, nb] = colorOf(newRow, "new") ?? [];
    assert.ok(or > og && or > ob, `removed row is red (${or},${og},${ob})`);
    assert.ok(ng > nr && ng > nb, `added row is green (${nr},${ng},${nb})`);
    sdk.initTheme("light");
    host.invalidate();
    const after = host.render(100).join("\n");
    assert.notEqual(after, before, "invalidation rebuilds themed child output");
    assert.deepEqual(result, original);
    assert.deepEqual(Object.getOwnPropertyDescriptors(definition), keys);
    assert.equal(callRendered, 0, "the edit call renderer never runs");
    useMidnight();
  });

  await test("interactive parts inside a card keep their state and still receive mouse input", () => {
    let clicks = 0;
    let invalidations = 0;
    const instances = new Set();
    const originalResult = text("raw complete body");
    const base = Object.freeze({
      renderCall(_args, _theme, ctx) {
        ctx.state.callSeen = true;
        return ctx.lastComponent ?? new Text("producer call control", 0, 0);
      },
      renderResult(result, _options, _theme, ctx) {
        assert.equal(result.content, originalResult.content);
        assert.equal(ctx.state.callSeen, true, "downstream call/result state stays shared");
        if (ctx.lastComponent) {
          assert.ok(instances.has(ctx.lastComponent));
          return ctx.lastComponent;
        }
        const component = {
          render: () => ["INTERACTIVE CONTROL"],
          invalidate() {
            invalidations++;
          },
          handleMouse() {
            clicks++;
            return { handled: true };
          },
        };
        instances.add(component);
        return component;
      },
    });
    const host = card("mcp__ordinary__inspect", { target: "app" }, originalResult, base);
    host.setExpanded(true);
    assert.match(plain(host), /producer call control/);
    assert.match(plain(host), /INTERACTIVE CONTROL/);
    assert.match(plain(host), /raw complete body/);
    const rows = host.render(100);
    const y = rows.findIndex((row) => row.includes("INTERACTIVE CONTROL"));
    assert.equal(
      host.handleMouse(/** @type {any} */ ({ type: "click", button: "left", x: 5, y, width: 100, height: rows.length }))
        ?.handled,
      true,
    );
    assert.equal(clicks, 1, "child controls, not outer folding, own child clicks");
    assert.match(plain(host), /INTERACTIVE CONTROL/);
    host.invalidate();
    assert.ok(invalidations > 0);
    assert.equal(instances.size, 1, "same downstream lastComponent survives folding and invalidation");
  });

  await test("a tool that draws its own frame keeps its display, with no setting naming it", () => {
    // Like a real package, it draws its call until the result arrives, then only the result.
    const own = {
      renderShell: "self",
      renderCall: (_args, _theme, ctx) => ({
        render: () => (ctx.state.done ? [] : ["╭─OWN: frame drawn by its package╮"]),
        invalidate() {},
      }),
      renderResult: (_result, _options, _theme, ctx) => {
        ctx.state.done = true;
        return new Text("╭─OWN: frame drawn by its package╮", 0, 0);
      },
    };
    assert.equal(
      runner.resolveToolRenderers("own_display_tool", () => own),
      own,
    );
    const host = card("own_display_tool", {}, text("done"), own);
    const drawn = plain(host);
    assert.equal((drawn.match(/╭/g) ?? []).length, 1, drawn);
    assert.ok(!drawn.includes("TOOL:"), "no second frame from the cards");
    // A tool with Pi's default shell still gets a card.
    const boxed = { renderCall: () => new Text("plain", 0, 0), renderResult: () => new Text("plain", 0, 0) };
    assert.match(plain(card("boxed_tool", {}, text("done"), boxed)), /TOOL:/);
  });

  await test("each card's label takes its activity color from the theme's vars, or its own default color", async () => {
    const themeModule = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
    const midnight = JSON.parse(await readFile(new URL("../../themes/Midnight.json", import.meta.url), "utf8"));
    const path = join(root, "Activity.json");
    await writeFile(
      path,
      JSON.stringify({
        ...midnight,
        name: "Activity",
        vars: {
          ...midnight.vars,
          "activity.files": "#123456",
          "activity.skill": "#234567",
          "activity.tool": "#345678",
        },
      }),
    );
    // The frame's top row, which holds the label.
    const labelRow = (host) => host.render(100).find((row) => row.includes("╭")) ?? "";
    try {
      themeModule.setThemeInstance(themeModule.loadThemeFromPath(path));
      assert.ok(labelRow(card("read", { path: "a.md" }, text("x"))).includes("38;2;18;52;86"), "files");
      assert.ok(labelRow(card("read", { path: "s/SKILL.md" }, text("x"))).includes("38;2;35;69;103"), "skill");
      assert.ok(labelRow(card("late_service_search", {}, text("x"))).includes("38;2;52;86;120"), "tool");
    } finally {
      useMidnight();
    }
    // Midnight names the cards' own colors.
    assert.ok(labelRow(card("read", { path: "a.md" }, text("x"))).includes("38;2;79;195;247"));
    assert.ok(labelRow(card("late_service_search", {}, text("x"))).includes("38;2;185;192;201"));
    // Pi's built-in themes name no activity colors, so each label takes its own color: unchanged on the dark theme,
    // where it reads, and a darker shade of the same hue on the light theme, until it has 4.5:1 against white.
    sdk.initTheme("dark");
    try {
      assert.ok(labelRow(card("read", { path: "a.md" }, text("x"))).includes("38;2;79;195;247"), "files, dark");
      assert.ok(labelRow(card("read", { path: "s/SKILL.md" }, text("x"))).includes("38;2;255;106;43"), "skill, dark");
      assert.ok(labelRow(card("late_service_search", {}, text("x"))).includes("38;2;185;192;201"), "tool, dark");
      sdk.initTheme("light");
      assert.ok(labelRow(card("read", { path: "a.md" }, text("x"))).includes("38;2;8;126;179"), "files, light");
      assert.ok(labelRow(card("read", { path: "s/SKILL.md" }, text("x"))).includes("38;2;216;64;0"), "skill, light");
      assert.ok(labelRow(card("late_service_search", {}, text("x"))).includes("38;2;106;120;137"), "tool, light");
    } finally {
      useMidnight();
    }
  });

  await test("a card's outline is the theme's borderMuted, and muted on Pi's light theme, where borderMuted is too faint", () => {
    // Each frame piece's color: the code just before the first frame character of each kind.
    const frameColors = (host) => {
      const rows = host.render(100);
      const colorBefore = (row, glyph) => {
        const at = row.indexOf(glyph);
        const codes = [...row.slice(0, at).matchAll(/38;2;(\d+;\d+;\d+)m/g)];
        return codes.at(-1)?.[1];
      };
      const top = rows.find((row) => row.includes("╭")) ?? "";
      const side = rows.find((row) => row.includes("│")) ?? "";
      const bottom = rows.find((row) => row.includes("╰")) ?? "";
      return [colorBefore(top, "╭"), colorBefore(top, "╮"), colorBefore(side, "│"), colorBefore(bottom, "╰")];
    };
    const midnightBorder = "42;47;55"; // #2A2F37
    for (const [name, args] of /** @type {[string, any][]} */ ([
      ["read", { path: "a.md" }],
      ["read", { path: "s/SKILL.md" }],
      ["late_service_search", {}],
    ]))
      assert.deepEqual(frameColors(card(name, args, text("x"))), Array(4).fill(midnightBorder), name);
    const themeModule = themeModule0;
    sdk.initTheme("light");
    try {
      const muted = themeModule.getResolvedThemeColors("light").muted.replace("#", "");
      const mutedCode = [0, 2, 4].map((i) => Number.parseInt(muted.slice(i, i + 2), 16)).join(";");
      assert.deepEqual(frameColors(card("read", { path: "a.md" }, text("x"))), Array(4).fill(mutedCode), "light");
    } finally {
      useMidnight();
    }
  });

  await test("read and skill cards draw their tool color and a green sign for a returned result", () => {
    const read = card("read", { path: "guide.md", offset: 2, limit: 4 }, text("line two\nline three"));
    const rows = read.render(100).join("\n");
    assert.ok(rows.includes("38;2;79;195;247"), "cyan READ identity");
    assert.ok(rows.includes("38;2;61;214;140"), "green returned indicator, not a green body");
    const skill = card("read", { path: "skills/design/SKILL.md" }, text("instructions"));
    assert.ok(skill.render(100).join("").includes("38;2;255;106;43"), "orange SKILL identity");
  });

  for (const [label, result, options, glyph, rgb] of /** @type {[string, any, any, string, string][]} */ ([
    ["returned", text("body"), {}, "✓", "61;214;140"],
    ["failed", { ...text("body"), isError: true }, {}, "×", "255;0;51"],
    ["partial", text("body"), { partial: true }, "!", "245;184;61"],
    ["truncated", { ...text("body"), details: { truncation: { truncated: true } } }, {}, "!", "245;184;61"],
    ["waiting", undefined, {}, "●", "255;255;255"],
  ])) {
    await test(`the ${label} sign is the only colored part before the action, and the action stays white`, () => {
      const host = card("read", { path: "guide.md" }, result, undefined, options);
      const summary = host.render(100).find((row) => row.includes("Read guide.md"));
      const signAt = summary.indexOf(glyph);
      assert.ok(signAt >= 0, `${label} glyph`);
      assert.ok(summary.slice(0, signAt).includes(`38;2;${rgb}`), `${label} color`);
      assert.ok(
        summary.slice(signAt + glyph.length, summary.indexOf("Read guide.md")).includes("38;2;255;255;255"),
        "white action after indicator",
      );
    });
  }

  await test("a SKILL.md with no named folder keeps the file name, and a tool named like an object property is a tool", () => {
    for (const path of ["SKILL.md", "./SKILL.md", "../SKILL.md"])
      assert.match(plain(card("read", { path }, text("instructions"))), /Read SKILL\.md/, path);
    const odd = plain(card("constructor", {}, text("response"), {}));
    assert.match(odd, /TOOL:/);
    assert.match(odd, /Constructor/);
    assert.doesNotMatch(odd, /function|native code/);
  });

  await test("arguments or details that cannot be written as JSON still draw the open card", () => {
    const circular = { name: "loop" };
    circular.self = circular;
    const host = card("mcp__x__inspect", circular, { ...text("RESPONSE END"), details: { big: 10n } }, {});
    host.setExpanded(true);
    const opened = plain(host);
    assert.match(opened, /RESPONSE END/);
    assert.match(opened, /could not be shown as JSON/);
  });

  await test("requested file ranges remain visible while compact", () => {
    const read = card("read", { path: "guide.md", offset: 2, limit: 4 }, text("line two\nline three"));
    assert.match(plain(read), /lines 2.5/, "requested read range remains visible");
  });

  await test("read and skill range labels handle omitted, null, zero, positive, and invalid bounds truthfully", () => {
    const skillBody = "# Example skill\nFollow these steps.\nFULL SKILL BODY";
    const missingText = "ENOENT: no such file or directory, open 'missing.md'";
    /** @type {[string, Record<string, any>, string | undefined][]} */
    const rangeCases = [
      ["omitted", {}, undefined],
      ["both null", { offset: null, limit: null }, undefined],
      ["undefined offset, null limit", { offset: undefined, limit: null }, undefined],
      ["null offset, undefined limit", { offset: null, limit: undefined }, undefined],
      ["zero limit alone", { limit: 0 }, undefined],
      ["null offset, zero limit", { offset: null, limit: 0 }, undefined],
      ["zero offset alone", { offset: 0 }, undefined],
      ["zero offset, null limit", { offset: 0, limit: null }, undefined],
      ["zero offset, zero limit", { offset: 0, limit: 0 }, undefined],
      ["offset 1, zero limit", { offset: 1, limit: 0 }, undefined],
      ["offset 2, zero limit", { offset: 2, limit: 0 }, undefined],
      ["zero offset, positive limit", { offset: 0, limit: 4 }, "lines 1-4"],
      ["null offset, positive limit", { offset: null, limit: 4 }, "lines 1-4"],
      ["offset 2, null limit", { offset: 2, limit: null }, "lines 2 onward"],
      ["offset 1, null limit", { offset: 1, limit: null }, "lines 1 onward"],
      ["offset 2 alone", { offset: 2 }, "lines 2 onward"],
      ["offset 1 alone", { offset: 1 }, "lines 1 onward"],
      ["limit 4 alone", { limit: 4 }, "lines 1-4"],
      ["offset 2, limit 4", { offset: 2, limit: 4 }, "lines 2-5"],
      ["offset 1, limit 1", { offset: 1, limit: 1 }, "lines 1-1"],
      ["negative offset", { offset: -1, limit: 4 }, undefined],
      ["negative limit", { offset: 2, limit: -1 }, undefined],
      ["fractional offset", { offset: 1.5, limit: 4 }, undefined],
      ["fractional limit", { offset: 2, limit: 0.5 }, undefined],
      ["NaN offset", { offset: Number.NaN, limit: 4 }, undefined],
      ["infinite limit", { offset: 2, limit: Number.POSITIVE_INFINITY }, undefined],
    ];
    const targets = [
      {
        label: "read",
        path: "guide.md",
        family: "READ:",
        summary: "Read guide.md",
        status: "Returned",
        body: "READ BODY END",
        result: text("first row\nsecond row\nREAD BODY END"),
      },
      {
        label: "skill",
        path: "skills/example/SKILL.md",
        family: "SKILL:",
        summary: "Read example",
        status: "Returned",
        body: "FULL SKILL BODY",
        result: text(skillBody),
      },
      {
        label: "missing file",
        path: "missing.md",
        family: "READ:",
        summary: "Read missing.md",
        status: "Error",
        body: "ENOENT: no such file or directory",
        result: { ...text(missingText), isError: true },
      },
    ];
    for (const target of targets) {
      for (const [label, extraArgs, expectedRange] of rangeCases) {
        const args = { path: target.path, ...extraArgs };
        const originalArgs = structuredClone(args);
        const originalResult = structuredClone(target.result);
        const host = card("read", args, target.result);
        const compact = plain(host, 100);
        const context = `${target.label} (${label})`;
        assert.ok(compact.includes(target.family), `${context} keeps family label`);
        assert.ok(compact.includes(target.summary), `${context} keeps summary`);
        assert.ok(compact.includes(`${target.path} · ${target.status} · Details`), `${context} keeps compact metadata`);
        if (expectedRange) {
          assert.ok(compact.includes(`│ ${expectedRange} `), `${context} compact shows ${expectedRange}: ${compact}`);
        } else {
          assert.doesNotMatch(compact, /│ lines /, `${context} compact omits range label: ${compact}`);
        }
        host.setExpanded(true);
        const expanded = plain(host, 100);
        if (expectedRange) {
          assert.ok(
            expanded.includes(`│ ${expectedRange} `),
            `${context} expanded shows ${expectedRange}: ${expanded}`,
          );
        } else {
          assert.doesNotMatch(expanded, /│ lines /, `${context} expanded omits range label: ${expanded}`);
        }
        assert.ok(expanded.includes(target.body), `${context} keeps result body visible when expanded`);
        assert.deepEqual(args, originalArgs, `${context} does not mutate arguments`);
        assert.deepEqual(target.result, originalResult, `${context} does not mutate result`);
      }
    }
  });

  await test("an MCP tool named read is drawn as an MCP call, not a file read, with its name in Details", () => {
    const service = card("mcp__docs__read", { id: "document" }, text("response"));
    assert.match(plain(service), /TOOL:/, "a service's read method is not automatically a file read");
    assert.doesNotMatch(plain(service), /mcp__docs__read/);
    service.setExpanded(true);
    assert.match(plain(service), /mcp__docs__read/);
  });

  await test("theme invalidation reaches downstream components while their Details are folded", () => {
    let invalidations = 0;
    let created = 0;
    const downstream = {
      renderResult(_result, _options, _theme, ctx) {
        if (ctx.lastComponent) return ctx.lastComponent;
        created++;
        return {
          render: () => ["cached interactive body"],
          invalidate() {
            invalidations++;
          },
        };
      },
    };
    const host = card("mcp__ordinary__inspect", {}, text("response"), downstream);
    host.setExpanded(true);
    host.render(100);
    host.setExpanded(false);
    host.render(100);
    invalidations = 0;
    host.invalidate();
    assert.ok(invalidations > 0, "folding must not detach the child from theme invalidation");
    assert.equal(created, 1);
  });

  await test("images in a result are shown or hidden by Pi as usual, and nothing in the result is lost", () => {
    const image = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRusAAAAASUVORK5CYII=",
    };
    const result = {
      content: [{ type: "text", text: "Read image file [image/png]" }, image],
      details: undefined,
    };
    const original = structuredClone(result);
    const host = card("read", { path: "photo.png" }, result, undefined, { showImages: false });
    host.setExpanded(true);
    assert.match(plain(host), /image\/png/);
    assert.equal(plain(host).split("Read image file").length - 1, 1, "the read's text is not duplicated");
    host.setShowImages(true);
    assert.match(plain(host), /READ:/);
    host.setShowImages(false);
    assert.deepEqual(result, original);
  });

  await test("showImages decides whether Pi draws the image or its fallback, under controlled terminal capabilities", () => {
    const { setCapabilities, resetCapabilitiesCache } = tuiModule;
    const image = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRusAAAAASUVORK5CYII=",
    };
    const result = { content: [{ type: "text", text: "Read image file" }, image], details: undefined };
    try {
      const fallback = /\[Image: \[image\/png\] 1x1\]/;
      // A terminal without inline images: Pi shows its own text fallback whether images are on or off.
      setCapabilities({ images: null, trueColor: true, hyperlinks: false });
      const host = card("read", { path: "photo.png" }, result, undefined, { showImages: false });
      host.setExpanded(true);
      assert.match(plain(host), fallback, "Pi's text fallback while hidden");
      host.setShowImages(true);
      assert.match(plain(host), fallback, "Pi's text fallback when the terminal cannot draw images");
      assert.ok(!host.render(100).join("").includes("\x1b_G"), "nothing drawn as an image");
      // A terminal with the kitty graphics protocol. When images are shown, Pi draws the image. When they are
      // hidden, Pi draws the fallback.
      setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
      const kitty = card("read", { path: "photo.png" }, result, undefined, { showImages: true });
      kitty.setExpanded(true);
      assert.ok(kitty.render(100).join("").includes("\x1b_G"), "Pi draws the kitty image");
      assert.doesNotMatch(
        plain(kitty),
        fallback,
        "the card passes showImages on, so the read renderer drops its fallback",
      );
      kitty.setShowImages(false);
      assert.ok(!kitty.render(100).join("").includes("\x1b_G"), "no image once hidden");
      assert.match(plain(kitty), fallback, "the fallback takes its place");
      kitty.setShowImages(true);
      assert.ok(kitty.render(100).join("").includes("\x1b_G"), "drawn again when shown");
      assert.doesNotMatch(plain(kitty), fallback, "and the fallback goes again");
    } finally {
      resetCapabilitiesCache();
    }
  });

  await test("image-only reads follow Pi's image display state without hiding other result content", () => {
    const { setCapabilities, resetCapabilitiesCache } = tuiModule;
    const image = {
      type: "image",
      mimeType: "image/png",
      data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRusAAAAASUVORK5CYII=",
    };
    const imageOnly = { content: [image], details: undefined };
    const imageOnlyOriginal = structuredClone(imageOnly);
    const fallback = /\[Image: \[image\/png\] 1x1\]/;
    const inlineNote = /\[Image: image\/png; inline display is controlled by Pi\]/;
    try {
      setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
      const shown = card("read", { path: "photo.png" }, imageOnly, undefined, { showImages: true });
      shown.setExpanded(true);
      const shownRows = shown.render(100).join("\n");
      assert.equal((shownRows.match(/\x1b_G/g) ?? []).length, 1, "Pi draws the image once");
      const shownText = stripTerminalSequences(shownRows);
      assert.doesNotMatch(shownText, /\(no text returned\)/);
      assert.doesNotMatch(shownText, inlineNote, "the card does not add a second image description");

      const hidden = card("read", { path: "photo.png" }, imageOnly, undefined, { showImages: false });
      hidden.setExpanded(true);
      const hiddenRows = hidden.render(100).join("\n");
      assert.ok(!hiddenRows.includes("\x1b_G"), "Pi does not draw a hidden image");
      assert.equal((plain(hidden).match(fallback) ?? []).length, 1, "Pi's text fallback remains visible once");
      assert.doesNotMatch(plain(hidden), /\(no text returned\)|inline display is controlled by Pi/);

      setCapabilities({ images: null, trueColor: true, hyperlinks: false });
      const unsupported = card("read", { path: "photo.png" }, imageOnly, undefined, { showImages: true });
      unsupported.setExpanded(true);
      const unsupportedRows = unsupported.render(100).join("\n");
      assert.ok(!unsupportedRows.includes("\x1b_G"), "the terminal cannot draw the image");
      assert.equal((plain(unsupported).match(fallback) ?? []).length, 1, "Pi's text fallback remains visible once");
      assert.doesNotMatch(plain(unsupported), /\(no text returned\)|inline display is controlled by Pi/);

      setCapabilities({ images: "kitty", trueColor: true, hyperlinks: false });
      const mixedResult = {
        content: [
          { type: "text", text: "MIXED READ TEXT" },
          image,
          { type: "metadata", label: "MIXED NONIMAGE CONTENT" },
        ],
        details: undefined,
      };
      const mixedOriginal = structuredClone(mixedResult);
      const blankRenderer = { renderResult: () => new Text("  \n  ", 0, 0) };
      const mixed = card("read", { path: "photo.png" }, mixedResult, blankRenderer, { showImages: true });
      mixed.setExpanded(true);
      const mixedRows = mixed.render(100).join("\n");
      const mixedText = stripTerminalSequences(mixedRows);
      assert.equal((mixedRows.match(/\x1b_G/g) ?? []).length, 1);
      assert.equal(mixedText.split("MIXED READ TEXT").length - 1, 1, "useful text remains visible once");
      assert.match(mixedText, /MIXED NONIMAGE CONTENT/);
      assert.doesNotMatch(mixedText, /\(no text returned\)/);
      assert.doesNotMatch(mixedText, inlineNote);
      assert.deepEqual(mixedResult, mixedOriginal);

      const errorResult = {
        content: [{ type: "text", text: "USEFUL ERROR TEXT" }, image],
        details: undefined,
        isError: true,
      };
      const failed = card("read", { path: "photo.png" }, errorResult, blankRenderer, { showImages: true });
      failed.setExpanded(true);
      const failedText = plain(failed);
      assert.match(failedText, /Error/);
      assert.match(failedText, /USEFUL ERROR TEXT/);
      assert.doesNotMatch(failedText, /\(no text returned\)/);
      assert.deepEqual(imageOnly, imageOnlyOriginal);
    } finally {
      resetCapabilitiesCache();
    }
  });

  await test("Pi's HTML export shows the card for a restored call to an unregistered tool, without a model", async () => {
    const manager = sdk.SessionManager.create(root, join(root, "sessions"));
    const runtime = await sdk.ModelRuntime.create({
      authPath: join(root, "auth.json"),
      modelsPath: null,
      modelsStorePath: join(root, "models.json"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const { session } = await sdk.createAgentSession({
      cwd: root,
      agentDir: root,
      sessionManager: manager,
      settingsManager: settings,
      modelRuntime: runtime,
      resourceLoader: loader,
      tools: [],
    });
    try {
      await session.bindExtensions({ mode: "tui", uiContext: /** @type {any} */ ({ notify() {} }) });
      manager.appendMessage({
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "restored-export",
            name: "mcp__later__inspect",
            arguments: { item: "record" },
          },
        ],
        api: "openai-responses",
        provider: "openai",
        model: "fixture",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: 2,
      });
      manager.appendMessage(
        /** @type {any} */ ({
          role: "toolResult",
          toolCallId: "restored-export",
          toolName: "mcp__later__inspect",
          ...text("EXPORTED FULL END"),
          details: { retained: "EXPORTED METADATA END" },
          isError: false,
          timestamp: 3,
        }),
      );
      const htmlPath = await session.exportToHtml(join(root, "export.html"), { themeName: "dark" });
      const html = await readFile(htmlPath, "utf8");
      const match = html.match(/<script id="session-data" type="application\/json">([^<]+)<\/script>/);
      assert.ok(match);
      const data = JSON.parse(Buffer.from(match[1], "base64").toString("utf8"));
      const rendered = data.renderedTools["restored-export"];
      // Pi's export writes the call and the result separately, so the two parts are checked on their own.
      const preservesExport = (value) => {
        assert.match(value.callHtml, /TOOL:/);
        assert.match(value.resultHtmlCollapsed, /TOOL:/);
        assert.match(value.resultHtmlExpanded, /EXPORTED FULL END/);
        assert.match(value.resultHtmlExpanded, /EXPORTED METADATA END/);
        assert.match(value.resultHtmlExpanded, /mcp__later__inspect/);
        assert.match(value.resultHtmlExpanded, /Arguments:/);
        assert.match(value.resultHtmlExpanded, /record/);
        assert.ok(!value.resultHtmlCollapsed.includes("EXPORTED FULL END"));
      };
      preservesExport(rendered);
      for (const marker of ["EXPORTED FULL END", "EXPORTED METADATA END", "mcp__later__inspect", "record"]) {
        assert.throws(
          () =>
            preservesExport({
              ...rendered,
              resultHtmlExpanded: rendered.resultHtmlExpanded.replaceAll(marker, "LOST"),
            }),
          assert.AssertionError,
          `negative control rejects missing ${marker}`,
        );
      }
    } finally {
      session.dispose();
    }
  });

  // What a copy of a card holds. The frame and the marks are characters, so a copy that reaches them takes them,
  // and docs/reference.md lists each one under what a copy of a card holds.
  await test("a copy of a tool card's output row holds the frame's two side lines, spaces, and the row's own text", () => {
    const host = card("read", { path: "docs/setup.md" }, text("npm install\nscript/setup --answers answers.json"));
    host.setExpanded(true);
    const rows = host.render(70).map(stripTerminalSequences);
    for (const out of ["npm install", "script/setup --answers answers.json"]) {
      const found = rows.filter((row) => row.includes(out));
      assert.ok(found.length > 0, out);
      for (const row of found)
        assert.match(row, new RegExp(`^ *│ ${out.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")} *│ *$`));
    }
  });

  await test("every mark a tool card draws is named under what a copy of a card holds", async () => {
    const docs = await readFile(new URL("../../docs/reference.md", import.meta.url), "utf8");
    const start = docs.indexOf("## What a copy of a card holds");
    assert.ok(start >= 0, "docs/reference.md has the section");
    const section = docs.slice(start, docs.indexOf("\n## ", start + 1));
    const named = new Set([...section.matchAll(/`([^`]+)`/g)].flatMap((m) => [...m[1]]));
    const drawn = new Set();
    const hosts = [
      card("read", { path: "docs/setup.md" }),
      card("read", { path: "docs/setup.md" }, text("plain")),
      card("read", { path: "docs/setup.md" }, { ...text("plain"), details: { truncation: { truncated: true } } }),
      card("read", { path: "docs/setup.md" }, { ...text("plain"), isError: true }),
      card("example_tool_with_a_very_long_name_that_cannot_fit", { query: "x" }, text("plain")),
    ];
    for (const host of hosts)
      for (const expanded of [false, true]) {
        host.setExpanded(expanded);
        for (const width of [1, 2, 3, 11, 12, 13, 40])
          for (const row of host.render(width))
            for (const ch of stripTerminalSequences(row)) if (ch > "~") drawn.add(ch);
      }
    for (const mark of ["╭", "╮", "╰", "╯", "│", "─", "✓", "●", "×", "▸", "▾", "·"])
      assert.ok(drawn.has(mark), `the sweep draws ${mark}`);
    // The ASCII marks: the sign of a partial or truncated result, and the three dots that end a cut line.
    for (const mark of [...drawn, "!"]) assert.ok(named.has(mark), `docs/reference.md names ${mark}`);
    assert.ok(section.includes("`...`"), "docs/reference.md names the three dots");
  });

  await test("what a copy of a card holds is stated for narrow cards: no frame below 12 columns, ╭ alone when the label is tight", async () => {
    const docs = await readFile(new URL("../../docs/reference.md", import.meta.url), "utf8");
    const start = docs.indexOf("## What a copy of a card holds");
    const section = docs.slice(start, docs.indexOf("\n## ", start + 1));
    const rows = (host, width) => host.render(width).map(stripTerminalSequences);
    const host = card("read", { path: "docs/setup.md" }, text("plain"));
    assert.ok(
      rows(host, 11).every((row) => !/[╭╮╰╯│]/.test(row)),
      "11 columns: no frame",
    );
    assert.ok(
      rows(host, 12).some((row) => row.includes("╭")),
      "12 columns: framed",
    );
    assert.match(section, /Below 12 columns/);
    const tight = card("grep", { pattern: "x", path: "a/" }, text("plain"));
    const top = rows(tight, 12).find((row) => row.includes("SEARCH:")) ?? "";
    assert.match(top, /╭SEARCH:/, "the label leaves no room for ╭─, so the border starts with ╭ alone");
    assert.match(section, /`╭` alone/);
    assert.ok(
      rows(host, 2).every((row) => !/[▸▾]/.test(row)),
      "two columns: no ▸ or ▾",
    );
    assert.match(section, /Below 3 columns/);
  });
} finally {
  await rm(root, { recursive: true, force: true });
}
