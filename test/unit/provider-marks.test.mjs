// The model company marks on Pi's working line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { baseColors, MARK_IDS, markIdFor, rawFrames, workingIndicatorFor } from "../../lib/provider-marks.mjs";

const colors = (frame) => [...frame.matchAll(/38;2;(\d+);(\d+);(\d+)m/g)].map((m) => m.slice(1, 4).map(Number));

test("the model name decides the mark first, and the provider id decides only when the name names no company", () => {
  const cases = [
    ["anthropic", "claude-opus-5-5", "claude"],
    ["openai", "gpt-6.1-sol", "gpt"],
    ["openai-codex", "gpt-6.1-sol", "gpt"],
    ["xai", "grok-4.6", "grok"],
    ["deepseek", "deepseek-v4-pro", "deepseek"],
    ["meta", "muse-spark", "meta"],
    ["google", "gemini-3", "gemini"],
    ["moonshotai", "kimi-k3", "kimi"],
    ["openrouter", "anthropic/claude-sonnet-5", "claude"],
    ["openrouter", "google/gemini-3", "gemini"],
    ["lmstudio", "openai/gpt-oss-20b", "gpt"], // a namespaced GPT model behind a local runner
    ["ollama", "qwen3:32b", "qwen"],
    ["ollama", "llama3", "meta"],
    ["omlx", "GLM-5.3-Flash-oQ4e-mtp", "glm"],
    ["zai", "glm-5", "glm"],
    ["zai-coding-cn", "glm-4.7", "glm"],
    ["openrouter", "z-ai/glm-4.7", "glm"],
    ["ollama", "glm4:9b", "glm"],
    ["local-server", "THUDM/chatglm3-6b", "glm"],
    ["local-server", "autoglm-phone-9b", "glm"],
    // The model name decides first, even when the provider id names another company.
    ["google", "claude-opus-5", "claude"],
    ["anthropic", "gemini-3", "gemini"],
    ["google", "unknown-model", "gemini"],
  ];
  for (const [provider, model, mark] of cases) assert.equal(markIdFor(provider, model), mark, `${provider} ${model}`);
  assert.equal(markIdFor("someone", "unknown-model"), undefined);
  assert.equal(markIdFor("someone", "webglmatrix"), undefined, "a word containing glm does not match");
  assert.equal(markIdFor("someone", "aglm-2"), undefined, "glm attached to a leading letter does not match");
  assert.equal(markIdFor("someone", "glmfoo"), undefined, "glm attached to trailing letters does not match");
  assert.equal(workingIndicatorFor(undefined), undefined, "no mark: Pi keeps its own spinner");
});

test("every mark's glyph shape changes, not only its glow", () => {
  for (const id of MARK_IDS) {
    const shapes = new Set(workingIndicatorFor(id).frames.map((f) => plain(f)));
    assert.ok(shapes.size >= 2, `${id} has ${shapes.size} distinct shape`);
    assert.deepEqual(new Set(rawFrames(id)), shapes, `${id} shows exactly its own frames`);
  }
});

test("every frame is the mark's base color at 75% to 100% brightness, and the glow reaches both ends", () => {
  for (const id of MARK_IDS) {
    const { frames, intervalMs } = workingIndicatorFor(id);
    const colorSteps = id === "gemini" ? Math.max(1, Math.round(2400 / intervalMs)) : 1;
    let lowest = Infinity;
    let highest = 0;
    frames.forEach((frame, k) => {
      const base = baseColors(id, k % colorSteps, colorSteps);
      const seen = colors(frame);
      assert.ok(seen.length >= 1, `${id} frame ${k} is colored`);
      seen.forEach((rgb, cell) => {
        const want = base[Math.min(cell, base.length - 1)];
        // The brightness is read from the brightest channel. Every channel must match it within one unit of rounding.
        const top = want.indexOf(Math.max(...want));
        const r = rgb[top] / want[top];
        assert.ok(r >= 0.745 && r <= 1.005, `${id} frame ${k}: ${rgb} against ${want}`);
        want.forEach((w, i) => {
          assert.ok(
            Math.abs(rgb[i] - w * r) <= 1,
            `${id} frame ${k}: channel ${i} off the base color (${rgb} against ${want})`,
          );
        });
        lowest = Math.min(lowest, r);
        highest = Math.max(highest, r);
      });
    });
    assert.ok(highest >= 0.97, `${id} glow reaches full brightness (${highest.toFixed(3)})`);
    assert.ok(lowest <= 0.79, `${id} glow dips to 75% (${lowest.toFixed(3)})`);
  }
  // Both halves of the OpenBMB bricks keep their own colors.
  const halves = colors(workingIndicatorFor("openbmb").frames.find((f) => colors(f).length === 2));
  assert.ok(halves[0][2] > halves[0][1] && halves[1][1] > halves[1][0], "deep blue left, cyan right");
});

// The marks, written out independently of the code: each mark's frames in order, and its base colors.
const EXPECTED = {
  claude: { frames: ["✢", "✳", "✶", "✻", "✽"], colors: [[232, 145, 45]] },
  gpt: { frames: ["✿", "❀", "✾", "❁"], colors: [[116, 170, 156]] },
  grok: { frames: ["○", "⊘", "⌀", "⌀", "⌀", "⌀", "⊘", "○"], colors: [[255, 255, 255]] },
  deepseek: { frames: ["◕⌁", "◕~", "◕⌁", "◕̇~", "◕⌁", "◕~"], colors: [[77, 107, 254]] },
  meta: { frames: ["∞", "∞", "⋈", "∞", "∞", "⋈"], colors: [[0, 129, 251]] },
  gemini: {
    frames: ["✧", "✦", "✦", "✦", "✧", "✦", "✦", "✦"],
    colors: [
      [218, 88, 106],
      [51, 134, 254],
      [29, 183, 113],
      [239, 197, 25],
    ],
  },
  kimi: { frames: ["☾", "☾", "☽", "☽"], colors: [[255, 255, 255]] },
  qwen: { frames: ["⬡", "⏣", "⎈", "❂", "✵", "❂", "⎈", "⏣"], colors: [[97, 92, 237]] },
  openbmb: {
    frames: ["⢀⣀", "⢤⣄", "⢴⣖", "⢽⣗", "⢽⣗", "⢽⣗", "⢽⣗", "⢽⣗", "⠀⠀"],
    colors: [
      [50, 94, 254],
      [0, 212, 238],
    ],
  },
  glm: { frames: ["⟋", "⧄", "ℤ", "ℤ", "ℤ", "ℤ", "⧄", "⟋"], colors: [[255, 255, 255]] },
};

test("each mark plays its frames in order, from its base colors", () => {
  assert.deepEqual(Object.keys(EXPECTED).sort(), [...MARK_IDS].sort());
  for (const [id, want] of Object.entries(EXPECTED)) {
    assert.deepEqual(rawFrames(id), want.frames, `${id} frames`);
    const { frames } = workingIndicatorFor(id);
    frames.forEach((frame, k) => {
      assert.equal(plain(frame), want.frames[k % want.frames.length], `${id} frame ${k} in order`);
    });
    if (id === "gemini")
      want.colors.forEach((rgb, k) => {
        assert.deepEqual(baseColors(id, k, 4).map((c) => c.map(Math.round))[0], rgb, `gemini color ${k}`);
      });
    else
      assert.deepEqual(
        baseColors(id).map((c) => c.map(Math.round)),
        want.colors,
        `${id} colors`,
      );
  }
});

test("a subscription bridge's Claude models show the Claude mark, whatever the bridge's provider id", async () => {
  const { markIdFor: pick } = await import("../../lib/provider-marks.mjs");
  assert.equal(pick("gemini-sub", "claude-opus-5-5"), "claude");
  assert.equal(pick("gemini-sub", "gemini-3.8-flash"), "gemini");
  assert.equal(pick("claude-sub", "claude-fable-5-1"), "claude");
});

test("markAt draws the frame for a moment in time, padded to the shared slot width, with Pi's spinner for no mark", async () => {
  const marks = await import("../../lib/provider-marks.mjs");
  assert.equal(marks.MARK_SLOT, 3);
  assert.equal(marks.MARK_REDRAW_MS, marks.PI_SPINNER_MS);
  for (const id of [...marks.MARK_IDS, undefined]) {
    const { frames, intervalMs } = id
      ? marks.workingIndicatorFor(id)
      : { frames: marks.PI_SPINNER_FRAMES, intervalMs: marks.PI_SPINNER_MS };
    for (const step of [0, 1, 5]) {
      const drawn = marks.markAt(id, step * intervalMs);
      const width = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(plain(drawn))].length;
      assert.equal(width, marks.MARK_SLOT, `${id} is padded to the slot`);
      assert.equal(plain(drawn).trimEnd(), plain(frames[step % frames.length]).trimEnd(), `${id} step ${step}`);
    }
  }
  assert.ok(plain(marks.markAt(undefined, 0)).startsWith(marks.PI_SPINNER_FRAMES[0]), "no mark: Pi's spinner");
  assert.equal(marks.markAt("claude", -50), marks.markAt("claude", 0), "a time before zero shows the first frame");
});

test("markRgb is each mark's main color, for an edge bar, and the accent color for no mark", async () => {
  const marks = await import("../../lib/provider-marks.mjs");
  assert.equal(marks.markRgb("claude"), "232;145;45");
  assert.equal(marks.markRgb("gpt"), "116;170;156");
  assert.equal(marks.markRgb("qwen"), "97;92;237");
  assert.equal(marks.markRgb("glm"), "255;255;255");
  assert.equal(marks.markRgb(undefined), "255;179;71");
});

test("the shared marks file matches the version and digest recorded beside it", async () => {
  const { createHash } = await import("node:crypto");
  const { readFileSync } = await import("node:fs");
  const file = readFileSync(new URL("../../lib/provider-marks.mjs", import.meta.url));
  const record = JSON.parse(readFileSync(new URL("../../lib/provider-marks.json", import.meta.url), "utf8"));
  assert.equal(record.file, "provider-marks.mjs");
  assert.equal(createHash("sha256").update(file).digest("hex"), record.sha256, "run script/marks-digest --write");
  assert.match(file.toString(), new RegExp(`Shared marks version ${record.version.replace(/\./g, "\\.")}\\b`));
});

test("a model released after these marks falls back to its provider's company mark", async () => {
  const { markIdFor: pick } = await import("../../lib/provider-marks.mjs");
  const brandNew = "nova-9-preview";
  for (const [provider, mark] of [
    ["anthropic", "claude"],
    ["openai", "gpt"],
    ["openai-codex", "gpt"],
    ["xai", "grok"],
    ["google", "gemini"],
    ["deepseek", "deepseek"],
    ["meta", "meta"],
    ["moonshotai", "kimi"],
    ["qwen", "qwen"],
    ["dashscope", "qwen"],
    ["openbmb", "openbmb"],
    ["zai", "glm"],
    ["zai-coding-cn", "glm"],
    ["z-ai", "glm"],
    ["z.ai", "glm"],
    ["zhipu", "glm"],
    ["zhipuai", "glm"],
    ["bigmodel", "glm"],
    ["chatglm", "glm"],
    // A provider id that names the company anywhere in it, such as a subscription bridge's.
    ["claude-sub", "claude"],
    ["gemini-sub", "gemini"],
    ["my-codex-proxy", "gpt"],
    ["team-grok", "grok"],
    ["local-deepseek", "deepseek"],
    ["work-kimi", "kimi"],
    ["local-glm", "glm"],
    ["team-z-ai", "glm"],
  ])
    assert.equal(pick(provider, brandNew), mark, `${provider} ${brandNew}`);
  // Short ids only count at the start, so another word that contains them is not a company.
  assert.equal(pick("maxai", brandNew), undefined);
  assert.equal(pick("bazai", brandNew), undefined);
  assert.equal(pick("my-zai-proxy", brandNew), undefined);
  assert.equal(pick("my-metadata", brandNew), undefined);
  assert.equal(pick("webglmatrix", brandNew), undefined);
});

// Each mark's company, written out independently of the code, by the company's own spelling.
const COMPANY_OF_MARK = {
  claude: "Anthropic",
  gpt: "OpenAI",
  grok: "xAI",
  deepseek: "DeepSeek",
  meta: "Meta",
  gemini: "Google",
  kimi: "Moonshot AI",
  qwen: "Alibaba",
  openbmb: "OpenBMB",
  glm: "Z.ai",
};

// [provider id, model, the name the provider registered with Pi, the company shown]
const COMPANY_CASES = [
  ["claude-sub", "claude-opus-5-5", "Anthropic", "Anthropic"],
  ["gemini-sub", "gemini-3.8-flash", "Google", "Google"],
  // A Claude model served through another company's subscription is Anthropic's, as its mark is Claude's.
  ["gemini-sub", "claude-sonnet-4-6", "Google", "Anthropic"],
  ["openai-codex", "gpt-6.1-sol", "OpenAI Codex (legacy)", "OpenAI"],
  ["openai", "gpt-6.1-sol", "OpenAI", "OpenAI"],
  ["xai", "grok-4.7", "xAI", "xAI"],
  ["anthropic", "claude-opus-5-5", "Anthropic", "Anthropic"],
  ["google", "gemini-3", "Google", "Google"],
  ["deepseek", "deepseek-v4-pro", undefined, "DeepSeek"],
  ["meta", "muse-spark", undefined, "Meta"],
  ["ollama", "llama3", undefined, "Meta"],
  ["moonshotai", "kimi-k3", "Kimi For Coding", "Moonshot AI"],
  ["dashscope", "qwen3-max", undefined, "Alibaba"],
  ["ollama", "qwen3:32b", undefined, "Alibaba"],
  ["openbmb", "minicpm-v-5", undefined, "OpenBMB"],
  ["omlx", "GLM-5.3-Flash-oQ4e-mtp", undefined, "Z.ai"],
  ["zai", "glm-5", undefined, "Z.ai"],
  ["zai-coding-cn", "nova-9-preview", undefined, "Z.ai"],
  ["openrouter", "anthropic/claude-sonnet-5", "OpenRouter", "Anthropic"],
  // A model released after this file: the provider id decides.
  ["anthropic", "nova-9-preview", undefined, "Anthropic"],
  ["claude-sub", "nova-9-preview", "Anthropic", "Anthropic"],
  ["openai-codex", "nova-9-preview", undefined, "OpenAI"],
  ["xai", "nova-9-preview", undefined, "xAI"],
  // No company matches: the name the provider registered with Pi, else the provider id unchanged.
  ["some-new-provider", "nova-9", "Some Registered Name", "Some Registered Name"],
  ["some-new-provider", "nova-9", undefined, "some-new-provider"],
  ["some-new-provider", "nova-9", "  ", "some-new-provider"],
];

test("companyName gives the official name of the company that makes the model", async () => {
  const { companyName } = await import("../../lib/provider-marks.mjs");
  for (const [provider, model, registered, company] of COMPANY_CASES)
    assert.equal(companyName(provider, model, registered), company, `${provider} ${model} ${registered}`);
  assert.equal(companyName(undefined, undefined, undefined), "", "no provider and no name: nothing is invented");
});

test("companyName and markIdFor always name the same company", async () => {
  const { companyName } = await import("../../lib/provider-marks.mjs");
  assert.deepEqual(Object.keys(COMPANY_OF_MARK).sort(), [...MARK_IDS].sort(), "every mark has a company");
  const seen = new Set();
  for (const [provider, model, registered] of COMPANY_CASES) {
    const mark = markIdFor(provider, model);
    const want = mark ? COMPANY_OF_MARK[mark] : registered?.trim() || provider;
    assert.equal(companyName(provider, model, registered), want, `${provider} ${model}`);
    if (mark) seen.add(mark);
  }
  assert.deepEqual([...seen].sort(), [...MARK_IDS].sort(), "the cases cover every company");
});

test("a program that runs any company's models does not make them Meta's", () => {
  for (const runner of ["ollama", "llama.cpp", "llama-cpp", "llama-server", "llama-swap", "llamafile"]) {
    assert.equal(markIdFor(runner, "phi-4"), undefined, `${runner} alone names no company`);
    assert.equal(markIdFor("openrouter", `${runner}/phi-4`), undefined, `${runner} inside a model name`);
    assert.equal(markIdFor(runner, "qwen3:32b"), "qwen");
    assert.equal(markIdFor(runner, "llama3.3:70b"), "meta", "a Llama model is Meta's wherever it runs");
  }
  for (const name of ["codellama:7b", "tinyllama", "meta-llama/llama-4-scout"])
    assert.equal(markIdFor("ollama", name), "meta");
  assert.equal(markIdFor("llama-api", "unnamed"), "meta");
});
