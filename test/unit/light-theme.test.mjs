// Under a theme made for a light background, such as Pi's own "light", everything this package draws in a fixed
// color must stay legible: 4.5:1 for text and 3:1 for marks and labels, against white and Pi's light page color.
// Under Midnight, nothing may change. These tests use Pi's real themes.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const sdk = await import("@earendil-works/pi-coding-agent");
const { stripTerminalSequences } = await import("@earendil-works/pi-tui");
const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const colors = await import("../../lib/colors.mjs");
const { modelLine, footerLines } = await import("../../lib/layout.mjs");
const { usageTotals } = await import("../../lib/usage.mjs");
const { buildModel, renderCard } = await import("../../lib/command-card.mjs");
const { workingIndicatorFor } = await import("../../lib/provider-marks.mjs");

const midnightFile = fileURLToPath(new URL("../../themes/Midnight.json", import.meta.url));
const light = themes.getThemeByName("light");
const midnight = themes.loadThemeFromPath(midnightFile, "truecolor");
const BACKGROUNDS = [
  [255, 255, 255],
  [239, 238, 238],
];
// WCAG contrast, computed here so the test does not lean on the code it checks.
const luminance = (rgb) =>
  rgb
    .map((v) => v / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const worst = (rgb) => Math.min(...BACKGROUNDS.map((b) => contrast(rgb, b)));
// Before this package had a contrast rule, colors were drawn as they are: these stand-ins show that.
const surfaceFor = colors.surfaceFor ?? (() => ({ light: false }));
const legible = colors.legible ?? ((rgb) => rgb);
const legibleAnsi = colors.legibleAnsi ?? ((text) => text);

/** Each run of text in one 24-bit foreground color: [text, [r, g, b]]. */
function runs(ansi) {
  const out = [];
  let rgb;
  const ESC = String.fromCharCode(27);
  for (const part of String(ansi).split(new RegExp(`(${ESC}\\[[0-9;]*m)`))) {
    const m = new RegExp(`^${ESC}\\[([0-9;]*)m$`).exec(part);
    if (m) {
      const codes = m[1];
      const set = /(?:^|;)38;2;(\d+);(\d+);(\d+)/.exec(codes);
      if (set) rgb = [Number(set[1]), Number(set[2]), Number(set[3])];
      else if (/(?:^|;)(39|0)?$/.test(codes) && /(^|;)(39|0)$|^$/.test(codes)) rgb = undefined;
      continue;
    }
    if (part.trim() && rgb) out.push([part.trim(), rgb]);
  }
  return out;
}
const hex = (rgb) => rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
const QUOTA = {
  windows: [
    { label: "Week", remaining: 51, reset: "3 Days, 10 Hours" },
    { label: "Opus", remaining: 80, reset: "5 Days, 6 Hours" },
    { label: "5 Hour", remaining: 30, reset: "1 Hour, 39 Minutes" },
  ],
};
// Pi's own light colors are Pi's choice; they are held to 4.5:1 on white. This package's fixed colors are held to it
// on Pi's light page color too.
const LIGHT_TOKENS = new Set(Object.values(themes.getResolvedThemeColors("light")).map((c) => c.replace("#", "")));
const legibleOnLight = (rgb, min) =>
  LIGHT_TOKENS.has(hex(rgb)) ? contrast(rgb, [255, 255, 255]) >= min : worst(rgb) >= min;
const lineData = (theme, provider, modelId) => ({
  provider,
  providerName: undefined,
  modelId,
  thinking: "medium",
  sessionId: "01a1-session",
  quota: QUOTA,
  theme,
});
const footerData = (theme, label) => ({
  label,
  folder: "my-project",
  statuses: new Map(),
  keepStatusColors: new Set(),
  totals: usageTotals([]),
  theme,
});

test("under Midnight, every fixed color is kept as designed, and the hint gray is Midnight's own muted gray", () => {
  const surface = surfaceFor(midnight);
  assert.notEqual(surface.light, true);
  const fixed = [
    colors.INPUT_TOKEN_RGB,
    colors.OUTPUT_TOKEN_RGB,
    colors.GREEN_RGB,
    colors.RED_RGB,
    colors.WHITE_RGB,
    colors.ANTHROPIC_RGB,
    colors.OPENAI_RGB,
    colors.META_RGB,
    colors.DEEPSEEK_RGB,
    ...colors.GOOGLE_CYCLE_RGB,
    ...Array.from({ length: 21 }, (_, i) => colors.cacheRgb(20 + i * 3.75)),
  ];
  for (const rgb of fixed) assert.deepEqual(legible(rgb, 4.5, surface), rgb, hex(rgb));
  assert.deepEqual(legible(colors.MUTED_RGB, 4.5, surface), [107, 116, 128]);
});

test("under Midnight, the model line keeps the company colors and the white provider name", () => {
  const line = modelLine(lineData(midnight, "anthropic", "claude-opus-5-5"), 160);
  const by = Object.fromEntries(runs(line).map(([t, rgb]) => [t, hex(rgb)]));
  assert.equal(by["claude-opus-5-5"], "d97757");
  assert.equal(by.Anthropic, "ffffff");
  assert.equal(by["51%"], "f5b83d");
  assert.equal(by["80%"], "3dd68c");
});

test("under Midnight, every colored thinking level keeps its theme color on the model line", () => {
  const levels = [
    ["low", "thinkingLow"],
    ["medium", "thinkingMedium"],
    ["high", "thinkingHigh"],
    ["xhigh", "thinkingXhigh"],
    ["max", "thinkingMax"],
  ];
  const mutedRgb = colors.ansiRgb(midnight.getFgAnsi("muted"));
  assert.ok(mutedRgb, "muted resolves to a color");
  const mutedHex = hex(mutedRgb);
  for (const [thinking, token] of levels) {
    const expectedRgb = colors.ansiRgb(midnight.getFgAnsi(/** @type {any} */ (token)));
    assert.ok(expectedRgb, `${token} resolves to a color`);
    assert.ok(contrast(expectedRgb, [0, 0, 0]) >= 4.5, `${token} (#${hex(expectedRgb)}) reaches 4.5:1 on black`);
    const line = modelLine({ ...lineData(midnight, "google", "gemini-3.8-flash"), thinking }, 160);
    const by = Object.fromEntries(runs(line).map(([t, rgb]) => [t, hex(rgb)]));
    assert.equal(by[thinking], hex(expectedRgb), `${thinking} keeps ${token}`);
    assert.notEqual(by[thinking], mutedHex, `${thinking} does not fall back to muted`);
  }
});

for (const [provider, model] of [
  ["anthropic", "claude-opus-5-5"],
  ["openai", "gpt-6.1-sol"],
  ["google", "gemini-3.8-flash"],
  ["xai", "grok-4.7"],
  ["local-server", "MiniCPM5-2B-MLX"],
  ["ollama", "qwen3:32b"],
  ["omlx", "GLM-5.3-Flash-oQ4e-mtp"],
  ["zai", "glm-5"],
]) {
  test(`under Pi's light theme, every run on the ${provider} model line is legible`, () => {
    const line = modelLine(lineData(light, provider, model), 160);
    const found = runs(line);
    assert.ok(found.length >= 4, stripTerminalSequences(line));
    for (const [text, rgb] of found)
      assert.ok(legibleOnLight(rgb, 4.5), `${text} in #${hex(rgb)}: ${worst(rgb).toFixed(2)}:1`);
  });
}

test("under Midnight, deep brand colors (OpenBMB blue and Qwen violet) stay legible on black", () => {
  for (const [provider, model] of [
    ["local-server", "MiniCPM5-2B-MLX"],
    ["ollama", "qwen3:32b"],
  ]) {
    const line = modelLine(
      { ...lineData(midnight, provider, model), quota: { local: true, host: "studio", plan: "", windows: [] } },
      160,
    );
    const found = runs(line);
    const modelRun = found.find(([t]) => t === model);
    const billingRun = found.find(([t]) => t === "local @ studio");
    assert.ok(modelRun, `${model} colored on Midnight`);
    assert.ok(billingRun, `local @ studio colored on Midnight for ${model}`);
    assert.ok(contrast(modelRun[1], [0, 0, 0]) >= 4.5, `${model} in #${hex(modelRun[1])}`);
    assert.deepEqual(billingRun[1], modelRun[1], "local @ studio matches the model color");
  }
});

test("under Midnight and light themes, local Z.ai (GLM) models keep matching model and local @ host colors", () => {
  const model = "GLM-5.3-Flash-oQ4e-mtp";
  const lightText = colors.surfaceFor(light).text;
  assert.ok(lightText, "Pi's light theme resolves its text color");
  const lightTextHex = hex(lightText);
  for (const [theme, expectedHex] of [
    [midnight, "ffffff"],
    [light, lightTextHex],
  ]) {
    const line = modelLine(
      { ...lineData(theme, "omlx", model), quota: { local: true, host: "studio", plan: "", windows: [] } },
      160,
    );
    const found = runs(line);
    const modelRun = found.find(([t]) => t === model);
    const billingRun = found.find(([t]) => t === "local @ studio");
    assert.ok(modelRun, `${model} colored`);
    assert.ok(billingRun, `local @ studio colored`);
    assert.equal(hex(modelRun[1]), expectedHex);
    assert.deepEqual(billingRun[1], modelRun[1], "local @ studio matches the model color");
  }
});

test("under Pi's light theme, the status line's label and usage figures are legible", () => {
  const lines = footerLines(footerData(light, { text: "user", rgb: [255, 179, 71] }), 120);
  const found = runs(lines.join("\n")).filter(([t]) => /user|↑|↓|\$/.test(t));
  assert.ok(found.length >= 2, lines.join("\n"));
  for (const [text, rgb] of found) assert.ok(worst(rgb) >= 4.5, `${text} in #${hex(rgb)}: ${worst(rgb).toFixed(2)}:1`);
});

test("under Pi's light theme, a running command box's bar is not white", () => {
  const m = buildModel({ command: "npm test" }, { executionStarted: true, isPartial: true }, undefined, false, {
    now: Date.parse("2026-11-09T15:00:00Z"),
  });
  const out = renderCard(m, 100, light).join("\n");
  const bars = runs(out).filter(([t]) => /▌|▎|│|┃/.test(t));
  assert.ok(bars.length, stripTerminalSequences(out));
  for (const [text, rgb] of bars) assert.ok(worst(rgb) >= 3, `${text} in #${hex(rgb)}`);
});

test("under Pi's light theme, the company mark on the working line is legible, and Midnight keeps it as drawn", () => {
  const lightSurface = surfaceFor(light);
  const darkSurface = surfaceFor(midnight);
  for (const id of ["claude", "glm"]) {
    const indicator = workingIndicatorFor(id);
    for (const frame of indicator.frames.slice(0, 8))
      for (const [text, rgb] of runs(legibleAnsi(frame, 3, lightSurface)))
        assert.ok(worst(rgb) >= 3, `${id} ${text} in #${hex(rgb)}`);
    for (const frame of indicator.frames) assert.equal(legibleAnsi(frame, 3, darkSurface), frame, id);
  }
  const qwenIndicator = workingIndicatorFor("qwen");
  for (const frame of qwenIndicator.frames.slice(0, 8)) {
    for (const [text, rgb] of runs(legibleAnsi(frame, 3, lightSurface)))
      assert.ok(worst(rgb) >= 3, `qwen light ${text} in #${hex(rgb)}`);
    for (const [text, rgb] of runs(legibleAnsi(frame, 3, darkSurface)))
      assert.ok(contrast(rgb, [0, 0, 0]) >= 3, `qwen dark ${text} in #${hex(rgb)}`);
  }
  assert.deepEqual(colors.legible(colors.QWEN_RGB, 3, lightSurface), colors.QWEN_RGB);
  assert.ok(legibleOnLight(colors.legible(colors.QWEN_RGB, 4.5, lightSurface), 4.5));
});

test("under Pi's light theme, a file tool's card title, label and check mark are legible", async () => {
  const root = tempDir("light-cards-");
  process.env.PI_CODING_AGENT_DIR = root;
  const file = new URL("../../extensions/terminal-cards.ts", import.meta.url);
  assert.ok(existsSync(file));
  const loader = new sdk.DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager: sdk.SettingsManager.inMemory({ compaction: { enabled: false } }),
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    noPromptTemplates: true,
    extensionFactories: [{ name: "terminal-cards", factory: (await import(file.href)).default }],
  });
  await loader.reload();
  const runner = new /** @type {any} */ (sdk.ExtensionRunner)(
    loader.getExtensions().extensions,
    sdk.createExtensionRuntime(),
    root,
  );
  sdk.initTheme("light");
  const read = /** @type {any} */ (sdk.createReadToolDefinition(root));
  const host = new sdk.ToolExecutionComponent(
    "read",
    "fixture-read",
    { path: "docs/guide.md" },
    {},
    runner.resolveToolRenderers("read", () => read),
    /** @type {any} */ ({ requestRender() {} }),
    root,
  );
  host.updateResult(/** @type {any} */ ({ content: [{ type: "text", text: "# Guide" }], details: undefined }), false);
  const out = host.render(100).join("\n");
  const found = runs(out);
  for (const want of ["READ:", "Read guide.md", "✓"]) {
    const hit = found.find(([t]) => t.includes(want));
    assert.ok(hit, `${want} not found in ${stripTerminalSequences(out)}`);
    const min = want === "Read guide.md" ? 4.5 : 3;
    assert.ok(worst(hit[1]) >= min, `${want} in #${hex(hit[1])}: ${worst(hit[1]).toFixed(2)}:1`);
  }
});

test("under Pi's light theme, the context meter is legible at every fill level", async () => {
  const { contextMeter } = await import("../../lib/context-meter.mjs");
  for (const tokens of [10_000, 120_000, 190_000, null]) {
    const out = contextMeter({ tokens, contextWindow: 200_000 }, light);
    const found = runs(out);
    assert.ok(found.length, out);
    for (const [text, rgb] of found) assert.ok(legibleOnLight(rgb, 4.5), `${text} in #${hex(rgb)}`);
  }
});

test("cards and command boxes take their colors from the active theme, and a label its own color, under Pi's own dark theme", async () => {
  const root = tempDir("dark-cards-");
  process.env.PI_CODING_AGENT_DIR = root;
  const file = new URL("../../extensions/terminal-cards.ts", import.meta.url);
  const loader = new sdk.DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager: sdk.SettingsManager.inMemory({ compaction: { enabled: false } }),
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    noPromptTemplates: true,
    extensionFactories: [{ name: "terminal-cards", factory: (await import(file.href)).default }],
  });
  await loader.reload();
  const runner = new /** @type {any} */ (sdk.ExtensionRunner)(
    loader.getExtensions().extensions,
    sdk.createExtensionRuntime(),
    root,
  );
  sdk.initTheme("dark");
  const dark = themes.getResolvedThemeColors("dark");
  const tokenHex = (name) => dark[name].replace("#", "").toLowerCase();
  const read = /** @type {any} */ (sdk.createReadToolDefinition(root));
  const host = new sdk.ToolExecutionComponent(
    "read",
    "fixture-read",
    { path: "docs/guide.md" },
    {},
    runner.resolveToolRenderers("read", () => read),
    /** @type {any} */ ({ requestRender() {} }),
    root,
  );
  host.updateResult(/** @type {any} */ ({ content: [{ type: "text", text: "# Guide" }], details: undefined }), false);
  const found = runs(host.render(100).join("\n"));
  const colorOf = (want) => hex(found.find(([t]) => t.includes(want))?.[1] ?? [0, 0, 0]);
  assert.equal(colorOf("READ:"), "4fc3f7", "a theme that names no activity colors gives the label its own color");
  assert.equal(colorOf("Read guide.md"), tokenHex("text"), "the title is the theme's text color");
  assert.equal(colorOf("✓"), tokenHex("success"), "the mark is the theme's success color");
  const darkTheme = themes.getThemeByName("dark");
  const m = buildModel({ command: "npm test" }, { executionStarted: true, isPartial: true }, undefined, false, {
    now: Date.parse("2026-11-09T15:00:00Z"),
  });
  const bar = runs(renderCard(m, 100, darkTheme).join("\n")).find(([t]) => /▌/.test(t));
  assert.ok(bar, "a running box has its bar");
  assert.equal(hex(bar[1]), tokenHex("text"), "the running bar is the theme's text color");
});
