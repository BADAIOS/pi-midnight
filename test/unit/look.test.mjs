import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ANTHROPIC_RGB, cacheRgb, colorGoogle, colorModel, OPENAI_RGB } from "../../lib/colors.mjs";
import { contextMeter } from "../../lib/context-meter.mjs";
import { parsePorcelain, statusMarkers } from "../../lib/git.mjs";
import { coloredStatus, footerLines, modelLine, plainStatus } from "../../lib/layout.mjs";
import {
  DEFAULT_LABEL_COLOR,
  folderName,
  loadSettings,
  loginName,
  resolveLabel,
  validateSettings,
} from "../../lib/settings.mjs";
import { costSegment, formatCount, tokenSegment, usageTotals } from "../../lib/usage.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const plain = (s) => stripVTControlCharacters(s);
// A stand-in for Pi's color theme. Each color token becomes a distinct 24-bit color code.
const theme = {
  fg: (token, text) => {
    const n = [...token].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 255, 7);
    return `\x1b[38;2;${n};${n};${n}m${text}\x1b[39m`;
  },
};
const totals = { input: 185, output: 219, cacheRead: 36815, cacheWrite: 0, cost: 0.458, cacheRate: 99.5 };
const tmp = () => tempDir("theme-test-");

test("the default label is the login name exactly as the system reports it, in amber", () => {
  const label = resolveLabel("/somewhere", {}, { home: "/home/x", username: "MixedCaseUser" });
  assert.equal(label.text, "MixedCaseUser");
  assert.equal(DEFAULT_LABEL_COLOR, "#FFB347");
  assert.deepEqual(label.rgb, [255, 179, 71]);
  assert.equal(loginName(), userInfo().username, "the system's login name, unchanged");
});

test("a chosen label and color replace the defaults", () => {
  const label = resolveLabel(
    "/somewhere",
    { label: { text: "WORK", color: "#FF0033" } },
    { home: "/h", username: "u" },
  );
  assert.equal(label.text, "WORK");
  assert.deepEqual(label.rgb, [255, 0, 51]);
});

test("the most specific folder rule wins, and it covers subfolders", () => {
  const settings = {
    label: { text: "DEFAULT", color: "#FF0033" },
    folders: [
      { path: "~/Parent", text: "Parent", color: "#A855F7" },
      { path: "~/Parent/Child", text: "Child", color: "#29ABE2" },
    ],
  };
  const opts = { home: "/home/x", username: "u" };
  assert.equal(resolveLabel("/home/x/Parent", settings, opts).text, "Parent");
  assert.equal(resolveLabel("/home/x/Parent/Other/deep", settings, opts).text, "Parent");
  assert.equal(resolveLabel("/home/x/Parent/Child/docs", settings, opts).text, "Child");
  assert.equal(
    resolveLabel("/home/x/Parent2", settings, opts).text,
    "DEFAULT",
    "a sibling with a longer name does not match",
  );
  assert.equal(resolveLabel("/home/x", settings, opts).text, "DEFAULT");
});

test("the word after the label is the repository name inside a repository, else the folder name", () => {
  const root = tmp();
  try {
    mkdirSync(join(root, "repo", ".git"), { recursive: true });
    mkdirSync(join(root, "repo", "src", "deep"), { recursive: true });
    mkdirSync(join(root, "worktree"), { recursive: true });
    writeFileSync(join(root, "worktree", ".git"), "gitdir: elsewhere\n");
    mkdirSync(join(root, "plain", "notes"), { recursive: true });
    assert.equal(folderName(join(root, "repo", "src", "deep")), "repo");
    assert.equal(folderName(join(root, "worktree")), "worktree");
    assert.equal(folderName(join(root, "plain", "notes")), "notes");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("invalid settings are reported and the defaults are used", () => {
  assert.deepEqual(validateSettings({ label: { text: "A", color: "#123456" }, folders: [] }), []);
  assert.ok(validateSettings({ label: { color: "red" } }).some((p) => p.includes("label.color")));
  assert.ok(
    validateSettings({ folders: [{ path: "/x", text: "", color: "#000000" }] }).some((p) => p.includes("text")),
  );
  assert.ok(validateSettings([]).length > 0);
  const dir = tmp();
  try {
    assert.equal(loadSettings({ PI_CODING_AGENT_DIR: dir }).found, false);
    writeFileSync(join(dir, "pi-midnight.json"), "{not json");
    const broken = loadSettings({ PI_CODING_AGENT_DIR: dir });
    assert.equal(broken.found, true);
    assert.deepEqual(broken.settings, {});
    assert.equal(broken.problems.length, 1);
    writeFileSync(join(dir, "pi-midnight.json"), JSON.stringify({ label: { color: "nope" } }));
    assert.deepEqual(loadSettings({ PI_CODING_AGENT_DIR: dir }).settings, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the context meter and token totals show equivalent counts with the same precision", () => {
  for (const [value, expected] of /** @type {[number, string][]} */ ([
    [999, "999"],
    [1_000, "1.0k"],
    [9_999, "10.0k"],
    [10_000, "10.0k"],
    [53_999, "54.0k"],
    [54_000, "54.0k"],
    [54_001, "54.0k"],
    [999_999, "1000.0k"],
    [1_000_000, "1.00M"],
    [1_000_001, "1.00M"],
    [10_000_000, "10.00M"],
  ])) {
    const meter = plain(contextMeter({ tokens: value, contextWindow: value }, theme));
    assert.ok(meter.includes(` ${expected}/${expected} (100%)`), meter);
    assert.equal(plain(tokenSegment({ input: value, output: value })), `↑${expected} ↓${expected}`);
  }
});

test("token counts and cost are formatted as 1.5k, 37.0k, 2.50M, and $0.458", () => {
  assert.deepEqual([999, 1500, 37000, 999_499, 2_500_000, 12_000_000].map(formatCount), [
    "999",
    "1.5k",
    "37.0k",
    "999.5k",
    "2.50M",
    "12.00M",
  ]);
  const entries = [
    { type: "message", message: { role: "user" } },
    {
      type: "message",
      message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 900, cost: { total: 0.25 } } },
    },
    {
      type: "message",
      message: { role: "toolResult", usage: { input: 85, output: 199, cacheRead: 35915, cost: { total: 0.208 } } },
    },
  ];
  const t = usageTotals(entries);
  assert.equal(t.input, 185);
  assert.equal(t.output, 219);
  assert.equal(t.cacheRate, 99.5, "the cache rate covers every entry counted in the totals");
  assert.equal(plain(tokenSegment(t)), "↑185 ↓219 c 99.5%");
  assert.equal(plain(costSegment(t)), "$0.458");
  assert.equal(plain(tokenSegment(usageTotals([]))), "↑0 ↓0");
  // A cache-warming entry alone reads no cache and writes some: the rate is zero.
  assert.equal(
    plain(
      tokenSegment(
        usageTotals([
          { type: "usage", kind: "cache-warming", usage: { input: 4000, output: 1, cacheRead: 0, cacheWrite: 4000 } },
        ]),
      ),
    ),
    "↑4.0k ↓1 c 0.0%",
  );
  assert.deepEqual(cacheRgb(99.5), [61, 214, 140]);
  assert.deepEqual(cacheRgb(5), [255, 0, 51]);
});

test("the cache rate is the session's cumulative rate through replies, compactions, and usage entries", () => {
  const entries = [
    {
      type: "message",
      message: { role: "assistant", usage: { input: 400, output: 10, cacheRead: 0, cost: { total: 0.1 } } },
    },
    {
      type: "message",
      message: { role: "assistant", usage: { input: 100, output: 20, cacheRead: 500, cost: { total: 0.2 } } },
    },
    { type: "compaction", usage: { input: 200, output: 5, cacheRead: 300, cost: { total: 0.05 } } },
    { type: "usage", kind: "cache-warming", usage: { input: 50, output: 0, cacheRead: 0, cacheWrite: 200 } },
    // An entry after the compaction adds to the same session totals.
    {
      type: "message",
      message: { role: "assistant", usage: { input: 50, output: 30, cacheRead: 200, cost: { total: 0.15 } } },
    },
  ];
  const t = usageTotals(entries);
  // input 800 + cacheRead 1000 + cacheWrite 200 = 2000 prompt tokens, 1000 read from cache.
  assert.equal(t.input, 800);
  assert.equal(t.output, 65);
  assert.equal(t.cacheRead, 1000);
  assert.equal(t.cacheWrite, 200);
  assert.equal(t.cacheRate, 50, "the latest reply alone was 80%, the session is 50%");
  assert.equal(Number(t.cost.toFixed(3)), 0.5);
  assert.equal(plain(tokenSegment(t)), "↑800 ↓65 c 50.0%");
});

test("Google's cycling colors keep a character outside the basic plane whole", () => {
  const colored = colorGoogle("Ultra 🚀 plan");
  assert.equal(plain(colored), "Ultra 🚀 plan");
  assert.ok(
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(colored),
    "no color code splits a surrogate pair",
  );
  assert.equal(Buffer.from(colored, "utf8").toString("utf8"), colored);
  // Neighboring characters take different colors from the cycle.
  const colors = [...colorGoogle("ab").matchAll(/38;2;(\d+;\d+;\d+)m/g)].map((m) => m[1]);
  assert.equal(colors.length, 2);
  assert.notEqual(colors[0], colors[1]);
});

test("model colors follow the model family on any provider", () => {
  assert.ok(colorModel("claude-opus-5", "google", "claude-opus-5").includes(`38;2;${ANTHROPIC_RGB.join(";")}m`));
  assert.ok(colorModel("claude-opus-5", "some-bridge", "claude-opus-5").includes(`38;2;${ANTHROPIC_RGB.join(";")}m`));
  assert.ok(colorModel("gpt-6.1-sol", "openai", "gpt-6.1-sol").includes(`38;2;${OPENAI_RGB.join(";")}m`));
  assert.equal((colorModel("gemini-3", "google", "gemini-3").match(/38;2;/g) ?? []).length, "gemini-3".length);
});

test("the model line names the company that makes the model, by the same rule as its mark", () => {
  const theme = { fg: (_c, s) => s };
  const named = (provider, providerName, modelId) =>
    plain(modelLine({ provider, providerName, modelId, thinking: "high", theme }, 120));
  const cases = [
    // [provider id, the name the provider registered with Pi, model, the company shown]
    ["claude-sub", "Anthropic", "claude-opus-5-5", "Anthropic"],
    ["gemini-sub", "Google", "gemini-3.8-flash", "Google"],
    // A Claude model served through another company's subscription is Anthropic's, as its mark is Claude's.
    ["gemini-sub", "Google", "claude-sonnet-4-6", "Anthropic"],
    ["openai-codex", "OpenAI Codex (legacy)", "gpt-6.1-sol", "OpenAI"],
    ["openai", "OpenAI", "gpt-6.1-sol", "OpenAI"],
    ["xai", "xAI", "grok-4.7", "xAI"],
    ["moonshotai", "Kimi For Coding", "kimi-k3", "Moonshot AI"],
    // No company matches: the name the provider registered, else its id unchanged.
    ["some-new-provider", "Some Registered Name", "nova-9", "Some Registered Name"],
    ["some-new-provider", "some-new-provider", "nova-9", "some-new-provider"],
    ["some-new-provider", undefined, "nova-9", "some-new-provider"],
  ];
  for (const [provider, providerName, modelId, company] of cases)
    assert.match(named(provider, providerName, modelId), new RegExp(`^ ${modelId} {2}${company} {2}high`), provider);
  assert.ok(
    !named("some-new-provider", undefined, "nova-9").includes("Some New Provider"),
    "an id is never title-cased",
  );
});

test("the session id shows on the model line whenever it fits", () => {
  const data = { provider: "unlisted", modelId: "unknown-model", thinking: "high", sessionId: "abc-123", theme };
  const line = modelLine(data, 80);
  assert.equal(visibleWidth(line), 80);
  assert.ok(plain(line).endsWith("Session: abc-123"));
  assert.ok(plain(modelLine({ ...data, provider: "openai", modelId: "gpt-6.1-sol" }, 80)).endsWith("Session: abc-123"));
  const narrow = modelLine(data, 30);
  assert.ok(!plain(narrow).includes("Session"), "dropped when it does not fit");
  assert.ok(visibleWidth(narrow) <= 30);
  assert.ok(!plain(modelLine({ ...data, thinking: "off" }, 80)).includes("off"));
});

test("a branch whose changes were not read says so, and does not look unchanged", () => {
  const data = { label: { text: "WORK", rgb: [255, 0, 51] }, folder: "app", statuses: new Map(), totals, theme };
  const branch = parsePorcelain("# branch.head main\n");
  assert.ok(plain(footerLines({ ...data, git: branch }, 160)[0]).startsWith(" WORK  app on * main  "));
  const unread = plain(footerLines({ ...data, git: { ...branch, unread: true } }, 160)[0]);
  assert.ok(unread.startsWith(" WORK  app on * main [no marks]  "), unread);
});

test("the status line is one line when it fits and two lines otherwise", () => {
  const statuses = new Map([
    ["mcp", "\x1b[38;2;1;2;3mMCP: 6 servers enabled\x1b[39m"],
    ["context-meter", "\x1b[38;2;61;214;140m[██]\x1b[39m 37.2k/780.0k"],
  ]);
  const data = {
    label: { text: "WORK", rgb: [255, 0, 51] },
    folder: "Developer",
    statuses,
    keepStatusColors: new Set(["context-meter"]),
    totals,
    theme,
  };
  const wide = footerLines(data, 160);
  assert.equal(wide.length, 1);
  assert.equal(visibleWidth(wide[0]), 160);
  const text = plain(wide[0]);
  assert.ok(text.startsWith(" WORK  Developer "));
  assert.ok(
    text.trimEnd().endsWith("[██] 37.2k/780.0k | MCP: 6 servers enabled | ↑185 ↓219 c 99.5% | $0.458"),
    "statuses sorted by name",
  );
  assert.ok(!wide[0].includes("38;2;1;2;3m"), "an ordinary status loses its own colors");
  assert.ok(wide[0].includes("38;2;61;214;140m[██]"), "a listed status keeps them");
  const two = footerLines(data, 86);
  assert.equal(two.length, 2);
  assert.equal(plain(two[0]), " WORK  Developer");
  assert.equal(
    plain(two[1]).trim(),
    "[██] 37.2k/780.0k | MCP: 6 servers enabled | ↑185 ↓219 c 99.5% | $0.458",
    "the statuses, tokens, and cost move to the second line",
  );
  const tiny = footerLines(data, 30);
  assert.ok(tiny.every((line) => visibleWidth(line) <= 30));
  const largerCounts = { ...data, totals: { ...totals, input: 54_000, output: 1_000_000 } };
  const narrow = footerLines(largerCounts, 80);
  assert.ok(narrow.every((line) => visibleWidth(line) <= 80));
  assert.ok(plain(narrow.join(" ")).includes("↑54.0k ↓1.00M"));
});

test("status text cannot move the cursor or break the status line", () => {
  assert.equal(plainStatus("a\x1b[2Jb\x1b]8;;http://x\x07c\nd\te"), "abc d e");
  // Color codes stay. The cursor-home code is gone from the raw output, not just after stripping.
  const colored = coloredStatus("\x1b[31mred\x1b[0m\x1b[H here");
  assert.ok(!colored.includes("\x1b[H"), JSON.stringify(colored));
  assert.ok(colored.includes("\x1b[31m"), "the color code is kept");
  assert.equal(plain(colored), "red here");
  assert.equal(coloredStatus("\x1b[31m\x1b[0m"), "");
});

test("git markers use the symbols = $ x > ! T + ? and the ahead and behind arrows, in that order", () => {
  const s = parsePorcelain(
    [
      "# branch.oid 0123",
      "# branch.head feature/x",
      "# branch.ab +2 -1",
      "1 .M N... 100644 100644 100644 a b a.txt",
      "1 A. N... 000000 100644 100644 a b n.txt",
      "? b.txt",
    ].join("\n"),
    1,
  );
  assert.equal(s.branch, "feature/x");
  assert.equal(statusMarkers(s), "$!+?^v");
  assert.equal(parsePorcelain("# branch.head (detached)\n").branch, undefined);
  assert.equal(statusMarkers(parsePorcelain("# branch.head main\n")), "");
  const data = {
    label: { text: "L", rgb: [1, 2, 3] },
    folder: "my-project",
    git: s,
    statuses: new Map(),
    totals,
    theme,
  };
  assert.ok(plain(footerLines(data, 160)[0]).startsWith(" L  my-project on * feature/x [$!+?^v]"));
  // Every kind of change at once: conflict, stash, deletion, rename, modification, type change, staged,
  // untracked, ahead, and behind, in that order.
  const all = parsePorcelain(
    [
      "# branch.head main",
      "# branch.ab +3 -2",
      "u UU N... 100644 100644 100644 100644 a b c conflict.txt",
      "1 D. N... 100644 000000 000000 a b gone.txt",
      "2 R. N... 100644 100644 100644 a b R100 new.txt\told.txt",
      "1 .M N... 100644 100644 100644 a b changed.txt",
      "1 .T N... 100644 120000 120000 a b link.txt",
      "1 A. N... 000000 100644 100644 a b added.txt",
      "? loose.txt",
    ].join("\n"),
    2,
  );
  assert.equal(statusMarkers(all), "=$x>!T+?^v");
  for (const [line, mark] of [
    ["u UU N... 100644 100644 100644 100644 a b c c.txt", "="],
    ["1 .D N... 100644 100644 000000 a b d.txt", "x"],
    ["2 R. N... 100644 100644 100644 a b R100 n.txt\to.txt", ">"],
    ["1 T. N... 100644 120000 120000 a b t.txt", "T"],
    ["1 D. N... 100644 000000 000000 a b gone.txt", "x"],
    // Worktree renames and copies read as renames, and a `git add -N` file as untracked.
    ["2 .R N... 100644 100644 100644 a b R100 n.txt\to.txt", ">"],
    ["2 .C N... 100644 100644 100644 a b C100 n.txt\to.txt", ">"],
    ["1 .A N... 000000 000000 100644 a b intent.txt", "?"],
  ])
    assert.equal(statusMarkers(parsePorcelain(`# branch.head main\n${line}`)), mark, line);
});

test("keepToolDisplays must be a list of tool names", () => {
  assert.deepEqual(validateSettings({ keepToolDisplays: ["todo"] }), []);
  assert.deepEqual(validateSettings({ keepToolDisplays: ["todo", 3] }), [
    "keepToolDisplays must be a list of tool names",
  ]);
  assert.deepEqual(validateSettings({ keepToolDisplays: "todo" }), ["keepToolDisplays must be a list of tool names"]);
});

test("localProviders must map provider ids to true or false", () => {
  assert.deepEqual(validateSettings({ localProviders: { ollama: true, proxy: false } }), []);
  assert.deepEqual(validateSettings({ localProviders: {} }), []);
  assert.deepEqual(validateSettings({ localProviders: ["ollama"] }), [
    "localProviders must map provider ids to true or false",
  ]);
  assert.deepEqual(validateSettings({ localProviders: "ollama" }), [
    "localProviders must map provider ids to true or false",
  ]);
  assert.deepEqual(validateSettings({ localProviders: { ollama: "studio" } }), [
    "localProviders.ollama must be true or false",
  ]);
  assert.deepEqual(validateSettings({ localProviders: { "  ": true } }), [
    "localProviders keys must be non-empty provider ids",
  ]);
});

test("a branch change while a git read is running is read again afterward, not left to the 30-second timer", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tmp();
  const bin = join(dir, "bin");
  const work = join(dir, "work");
  mkdirSync(bin);
  mkdirSync(work);
  // A stand-in git. It answers for its version and its settings at once. For the status it reads the branch name, marks that it read it, and answers only once released.
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n[ "$1" = -C ] && shift 2\ncase "$1" in\n  --version) echo 'git version 2.54.0' ;;\n  config) ;;\n  status)\n    branch=$(cat "${dir}/branch")\n    touch "${dir}/read-$branch"\n    while [ ! -f "${dir}/release" ]; do sleep 0.02; done\n    printf '# branch.head %s\\n' "$branch" ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "branch"), "main");
  const saved = { PATH: process.env.PATH, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR };
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.PI_CODING_AGENT_DIR = join(dir, "agent");
  const handlers = new Map();
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: { on: () => () => {}, emit() {} },
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  let footer;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: work,
    model: undefined,
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => work,
    },
    modelRegistry: { isUsingOAuth: () => false },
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
  };
  const until = async (done, what) => {
    for (let i = 0; i < 300 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(done(), what);
  };
  try {
    look(/** @type {any} */ (pi));
    for (const fn of handlers.get("session_start")) await fn({}, ctx);
    await until(() => existsSync(join(dir, "read-main")), "the first read started");
    writeFileSync(join(dir, "branch"), "feature");
    for (const fn of handlers.get("turn_end")) await fn({}, ctx);
    writeFileSync(join(dir, "release"), "");
    // This test has no input box, so the footer also draws the model line above the status line. Read all its rows.
    const status = () => plain(footer.render(160).join("\n"));
    await until(() => status().includes("feature"), status());
  } finally {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    process.env.PATH = saved.PATH;
    if (saved.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved.PI_CODING_AGENT_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});
