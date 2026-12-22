// A model's color on the model line and its mark on the working line come from the same company rule: the model
// name first, then the provider id. So a model one company serves for another, such as an OpenAI model through a
// Google-hosted provider, shows that model's company in both places.
import assert from "node:assert/strict";
import { test } from "node:test";

const {
  colorModel,
  isGoogleModel,
  legible,
  modelRgb,
  ANTHROPIC_RGB,
  DEEPSEEK_RGB,
  GOOGLE_CYCLE_RGB,
  META_RGB,
  OPENBMB_RGB,
  OPENAI_RGB,
  QWEN_RGB,
  WHITE_RGB,
} = await import("../../lib/colors.mjs");
const { markIdFor } = await import("../../lib/provider-marks.mjs");
const code = (rgb) => `\u001b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;

test("an OpenAI model through a Google-hosted provider is OpenAI teal with the OpenAI mark", () => {
  assert.equal(isGoogleModel("gemini-sub", "gpt-oss-120b"), false);
  assert.deepEqual(modelRgb("gemini-sub", "gpt-oss-120b"), OPENAI_RGB);
  assert.ok(colorModel("gpt-oss-120b", "gemini-sub", "gpt-oss-120b").startsWith(code(OPENAI_RGB)));
  assert.equal(markIdFor("gemini-sub", "gpt-oss-120b"), "gpt");
});

test("a Claude model through a Google-hosted provider is Claude orange; a Gemini model keeps Google's letter colors", () => {
  assert.ok(colorModel("claude-sonnet-4-6", "gemini-sub", "claude-sonnet-4-6").startsWith(code(ANTHROPIC_RGB)));
  assert.equal(markIdFor("gemini-sub", "claude-sonnet-4-6"), "claude");
  assert.equal(isGoogleModel("gemini-sub", "gemini-3.8-flash"), true);
  assert.ok(colorModel("gemini-3.8-flash", "gemini-sub", "gemini-3.8-flash").startsWith(code(GOOGLE_CYCLE_RGB[0])));
});

test("OpenBMB (blue) and Alibaba Qwen (violet) models take their company colors and matching working marks", () => {
  assert.deepEqual(modelRgb("local-server", "MiniCPM5-2B-MLX"), OPENBMB_RGB);
  assert.ok(colorModel("MiniCPM5-2B-MLX", "local-server", "MiniCPM5-2B-MLX").startsWith(code(legible(OPENBMB_RGB))));
  assert.equal(markIdFor("local-server", "MiniCPM5-2B-MLX"), "openbmb");

  assert.deepEqual(QWEN_RGB, [97, 92, 237]);
  assert.deepEqual(modelRgb("ollama", "qwen3:32b"), QWEN_RGB);
  assert.ok(colorModel("qwen3:32b", "ollama", "qwen3:32b").startsWith(code(legible(QWEN_RGB))));
  assert.equal(markIdFor("ollama", "qwen3:32b"), "qwen");
});

test("Z.ai (GLM) models take Z.ai monochrome white and the matching working mark on local and hosted providers", () => {
  for (const [provider, model] of [
    ["omlx", "GLM-5.3-Flash-oQ4e-mtp"],
    ["zai", "glm-5"],
    ["zai-coding-cn", "glm-4.7"],
    ["openrouter", "z-ai/glm-4.7"],
  ]) {
    assert.deepEqual(modelRgb(provider, model), WHITE_RGB, `${provider}/${model}`);
    assert.ok(colorModel(model, provider, model).startsWith(code(legible(WHITE_RGB))), `${provider}/${model}`);
    assert.equal(markIdFor(provider, model), "glm", `${provider}/${model}`);
  }
});

test("for every company with a mark and a color, the color and the mark name the same company", () => {
  const cases = [
    ["openai", "gpt-6.1-sol", "gpt"],
    ["openai-codex", "gpt-6-luna", "gpt"],
    ["anthropic", "claude-opus-5-5", "claude"],
    ["claude-sub", "claude-fable-5-2", "claude"],
    ["google", "gemini-3.8-flash", "gemini"],
    ["gemini-sub", "gpt-oss-120b", "gpt"],
    ["gemini-sub", "claude-opus-4-6", "claude"],
    ["xai", "grok-4.7", "grok"],
    ["deepseek", "deepseek-v4", "deepseek"],
    ["local-server", "DeepSeek-V4.1-Flash", "deepseek"],
    ["meta", "muse-spark", "meta"],
    ["moonshotai", "kimi-k3", "kimi"],
    ["ollama", "qwen3:32b", "qwen"],
    ["local-server", "MiniCPM5-2B-MLX", "openbmb"],
    ["omlx", "GLM-5.3-Flash-oQ4e-mtp", "glm"],
    ["zai", "glm-5", "glm"],
  ];
  const byCompany = {
    gpt: OPENAI_RGB,
    claude: ANTHROPIC_RGB,
    deepseek: DEEPSEEK_RGB,
    meta: META_RGB,
    grok: WHITE_RGB,
    kimi: WHITE_RGB,
    qwen: QWEN_RGB,
    openbmb: OPENBMB_RGB,
    glm: WHITE_RGB,
  };
  for (const [provider, model, company] of cases) {
    assert.equal(markIdFor(provider, model), company, `${provider}/${model} mark`);
    assert.equal(isGoogleModel(provider, model), company === "gemini", `${provider}/${model} Google cycle`);
    if (byCompany[company])
      assert.deepEqual(modelRgb(provider, model), byCompany[company], `${provider}/${model} color`);
  }
});
