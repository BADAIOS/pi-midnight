import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { frameToken } from "../../lib/card-colors.mjs";
import { contrastRatio, hexToRgb, surfaceFor } from "../../lib/colors.mjs";
import { buildModel, renderCard } from "../../lib/command-card.mjs";
import { contextMeter } from "../../lib/context-meter.mjs";
import { footerLines, modelLine } from "../../lib/layout.mjs";
import { resolveTheme, validateSettings } from "../../lib/settings.mjs";
import { usageTotals } from "../../lib/usage.mjs";
import {
  packageTheme,
  refreshUserTheme,
  userThemePath,
  userThemeText,
  ZENITH_THEME_NAME,
} from "../../lib/user-theme.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const { validateThemeJson } = await import(join(piRoot, "dist/modes/interactive/theme/theme-schema.js"));

const midnightPath = fileURLToPath(new URL("../../themes/Midnight.json", import.meta.url));
const zenithPath = fileURLToPath(new URL("../../themes/Zenith.json", import.meta.url));
const midnightJson = JSON.parse(readFileSync(midnightPath, "utf8"));
const zenithJson = JSON.parse(readFileSync(zenithPath, "utf8"));
const zenith = themes.loadThemeFromPath(zenithPath, "truecolor");

/** Resolves a theme var name (following var aliases) to #RRGGBB. */
function resolveVar(vars, key) {
  let val = vars[key];
  for (let i = 0; i < 8 && typeof val === "string" && Object.hasOwn(vars, val); i++) val = vars[val];
  return val;
}

test("Zenith passes Pi's theme validation and matches every var, color, and export key of Midnight", () => {
  validateThemeJson("Zenith", zenithJson);
  assert.equal(zenithJson.name, ZENITH_THEME_NAME);
  assert.equal(zenithJson.appearance, "light");
  assert.equal(zenithJson.colors.userMessageBg, "", "Zenith keeps a clean white page behind user messages");
  assert.deepEqual(Object.keys(zenithJson.vars).sort(), Object.keys(midnightJson.vars).sort());
  assert.deepEqual(Object.keys(zenithJson.colors).sort(), Object.keys(midnightJson.colors).sort());
  assert.deepEqual(Object.keys(zenithJson.export).sort(), Object.keys(midnightJson.export).sort());
});

test("every Zenith text, syntax, semantic, thinking, and activity color meets WCAG contrast on white and panel", () => {
  const white = [255, 255, 255];
  const panel = hexToRgb(zenithJson.vars.panel);
  assert.ok(panel, "panel is valid hex");

  const surfaceVars = new Set([
    "background",
    "chrome",
    "panel",
    "surfaceAlt",
    "selected",
    "selection",
    "inactiveSelection",
    "scrollbar",
    "searchMatch",
    "successSurface",
    "errorSurface",
    "infoSurface",
  ]);
  const uiVars = new Set(["borderMuted"]);

  for (const key of Object.keys(zenithJson.vars)) {
    if (surfaceVars.has(key)) continue;
    const hex = resolveVar(zenithJson.vars, key);
    const rgb = hexToRgb(hex);
    assert.ok(rgb, `${key} resolves to hex (${hex})`);
    const min = uiVars.has(key) ? 3.0 : 4.5;
    const cw = contrastRatio(rgb, white);
    const cp = contrastRatio(rgb, panel);
    assert.ok(cw >= min, `${key} (${hex}) contrast ${cw.toFixed(2)}:1 against #FFFFFF < ${min}:1`);
    assert.ok(cp >= min, `${key} (${hex}) contrast ${cp.toFixed(2)}:1 against panel < ${min}:1`);
  }

  assert.equal(surfaceFor(zenith).light, true);
  assert.equal(frameToken(zenith), "borderMuted", "Zenith borderMuted meets 3:1 directly against white");
});

test("Zenith renders status line, model line, command boxes, and context meter without errors", () => {
  const line = modelLine(
    {
      provider: "anthropic",
      providerName: undefined,
      modelId: "claude-opus-5-5",
      thinking: "high",
      sessionId: "01a1-session",
      quota: { windows: [{ label: "Week", remaining: 75, reset: "2 Days" }] },
      theme: zenith,
    },
    140,
  );
  assert.match(line, /claude-opus-5-5/);

  const footer = footerLines(
    {
      label: { text: "WORK", rgb: [255, 179, 71] },
      folder: "my-project",
      statuses: new Map(),
      keepStatusColors: new Set(),
      totals: usageTotals([]),
      theme: zenith,
    },
    120,
  );
  assert.ok(footer.length >= 1);

  const card = renderCard(
    buildModel({ command: "npm test" }, { executionStarted: true, isPartial: true }, undefined, false, {
      now: Date.parse("2026-11-27T12:00:00Z"),
    }),
    100,
    zenith,
  );
  assert.ok(card.length >= 1);

  const meter = contextMeter({ tokens: 50_000, contextWindow: 200_000 }, zenith);
  assert.match(meter, /25%/);
});

test("settings validate theme and userThemeText adapts custom label/activity colors for Zenith contrast", () => {
  assert.equal(resolveTheme({}), "Midnight");
  assert.equal(resolveTheme({ theme: "Zenith" }), "Zenith");
  assert.deepEqual(validateSettings({ theme: "Zenith" }), []);
  assert.ok(validateSettings({ theme: "Solarized" }).some((p) => /Midnight.*Zenith/.test(p)));

  const customText = userThemeText(packageTheme("Zenith"), { "example-cards": "#FFB347" }, "#FF0033");
  const parsed = JSON.parse(customText);
  validateThemeJson("Zenith", parsed);
  const labelRgb = hexToRgb(parsed.vars.label);
  const actRgb = hexToRgb(parsed.vars["activity.example-cards"]);
  assert.ok(labelRgb && contrastRatio(labelRgb, [255, 255, 255]) >= 4.5, "Zenith label var shaded for >= 4.5:1");
  assert.ok(actRgb && contrastRatio(actRgb, [255, 255, 255]) >= 4.5, "Zenith activity var shaded for >= 4.5:1");

  // refreshUserTheme updates owned Zenith copy too
  const agent = tempDir("zenith-refresh-");
  const env = { PI_CODING_AGENT_DIR: agent };
  const zPath = userThemePath(env, "Zenith");
  mkdirSync(join(agent, "themes"), { recursive: true });
  writeFileSync(join(agent, "pi-midnight.install.json"), JSON.stringify({ userThemes: [zPath] }));
  writeFileSync(zPath, "{}");
  assert.equal(refreshUserTheme({ label: { color: "#FF0033" } }, env), "updated");
  assert.equal(readFileSync(zPath, "utf8"), userThemeText(packageTheme("Zenith"), {}, "#FF0033"));
  assert.equal(refreshUserTheme({ label: { color: "#FF0033" } }, env), "current");
});
