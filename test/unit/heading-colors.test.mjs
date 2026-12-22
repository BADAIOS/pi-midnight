// Headings in a reply take the label's color, and inline code the color of the folder name on the status line.
// Links and list bullets stay amber. The Midnight theme holds the label's color in its `label` var; a chosen
// label.color reaches Pi through the theme copy setup writes into Pi's own-themes folder.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ansiRgb, contrastRatio } from "../../lib/colors.mjs";
import { bracketRgb, footerLines } from "../../lib/layout.mjs";
import { DEFAULT_LABEL_COLOR, resolveLabel } from "../../lib/settings.mjs";
import { usageTotals } from "../../lib/usage.mjs";
import { needsUserTheme, packageTheme, refreshUserTheme, userThemePath, userThemeText } from "../../lib/user-theme.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const { validateThemeJson } = await import(join(piRoot, "dist/modes/interactive/theme/theme-schema.js"));
const MIDNIGHT = new URL("../../themes/Midnight.json", import.meta.url).pathname;
const RED = "#FF0033";

/** The 24-bit foreground code a loaded theme draws `token` with. */
const fgOf = (theme, token) => /38;2;(\d+;\d+;\d+)/.exec(theme.fg(token, "x"))?.[1];
const rgb = (hex) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(";");

/** Loads a theme text with Pi, as Pi loads a file from its own-themes folder. */
function load(text) {
  const dir = tempDir("heading-colors-");
  const path = join(dir, "Midnight.json");
  writeFileSync(path, text);
  return themes.loadThemeFromPath(path);
}

test("on Midnight, headings are the default label color and inline code is the folder name's color", () => {
  const json = JSON.parse(readFileSync(MIDNIGHT, "utf8"));
  assert.equal(json.vars.label, DEFAULT_LABEL_COLOR, "the label var holds the default label color");
  assert.equal(json.colors.mdHeading, "label");
  assert.equal(json.colors.mdCode, json.colors.accent, "inline code names the same color as the folder name");
  assert.equal(json.colors.mdLink, "amber");
  assert.equal(json.colors.mdListBullet, "amber");
  const theme = themes.loadThemeFromPath(MIDNIGHT);
  assert.equal(fgOf(theme, "mdHeading"), rgb(DEFAULT_LABEL_COLOR));
  assert.equal(fgOf(theme, "mdCode"), fgOf(theme, "accent"));
});

test("with a chosen label color, the theme copy draws headings in it, at full strength, and nothing else changes", () => {
  const text = userThemeText(packageTheme(), {}, RED);
  validateThemeJson("Midnight", JSON.parse(text));
  const chosen = load(text);
  const plain = themes.loadThemeFromPath(MIDNIGHT);
  assert.equal(fgOf(chosen, "mdHeading"), rgb(RED), "a red label gives red headings, with no shift");
  for (const token of ["mdCode", "accent", "mdLink", "mdListBullet", "mdCodeBlock", "customMessageLabel"])
    assert.equal(fgOf(chosen, token), fgOf(plain, token), token);
});

for (const name of ["Midnight", "Zenith"]) {
  for (const color of [DEFAULT_LABEL_COLOR, "#BB88FF", "#223355", "#00AA44"]) {
    test(`${name}: headings and the status label agree after adjusting ${color} for contrast`, () => {
      const theme = load(userThemeText(packageTheme(name), {}, color === DEFAULT_LABEL_COLOR ? undefined : color));
      const label = resolveLabel("/example", { label: { text: "WORK", color } });
      const [line] = footerLines({ label, theme, folder: "example", totals: usageTotals([]) }, 120);
      const shown = ansiRgb(line);
      assert.ok(shown);
      assert.deepEqual(ansiRgb(theme.getFgAnsi("mdHeading")), shown);
      assert.ok(contrastRatio(shown, name === "Zenith" ? [255, 255, 255] : [0, 0, 0]) >= 4.5);
    });
  }
}

test("a folder can keep Zenith amber for the label and bracket under a custom heading", () => {
  const theme = load(userThemeText(packageTheme("Zenith"), {}, "#BB88FF"));
  const label = resolveLabel("/example/notes", {
    label: { text: "HOME", color: "#BB88FF" },
    folders: [{ path: "/example", text: "WORK", color: DEFAULT_LABEL_COLOR }],
  });
  const [line] = footerLines({ label, theme, folder: "notes", totals: usageTotals([]) }, 120);
  const amber = ansiRgb(theme.getFgAnsi("accent"));
  assert.ok(amber);
  assert.notDeepEqual(amber, ansiRgb(theme.getFgAnsi("mdHeading")));
  assert.match(line, /WORK/);
  assert.deepEqual(ansiRgb(line), amber);
  assert.deepEqual(bracketRgb(label.rgb, theme), bracketRgb(amber, theme));
});

test("the theme copy is needed for activity colors or a label color other than the default, and only then", () => {
  assert.equal(needsUserTheme({}), false);
  assert.equal(needsUserTheme({ label: { text: "WORK" } }), false);
  assert.equal(needsUserTheme({ label: { color: DEFAULT_LABEL_COLOR.toLowerCase() } }), false);
  assert.equal(needsUserTheme({ label: { color: RED } }), true);
  assert.equal(needsUserTheme({ activityColors: { "example-cards": "#168a7a" } }), true);
  assert.equal(needsUserTheme({ activityColors: {} }), false);
});

test("at session start the copy setup wrote follows a changed label color", () => {
  const agent = tempDir("heading-colors-agent-");
  const env = { PI_CODING_AGENT_DIR: agent };
  const path = userThemePath(env);
  writeFileSync(join(agent, "pi-midnight.install.json"), JSON.stringify({ userTheme: path }));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, userThemeText(packageTheme(), {}, RED));
  const blue = { label: { color: "#3B82F6" } };
  assert.equal(refreshUserTheme(blue, env), "updated");
  assert.equal(readFileSync(path, "utf8"), userThemeText(packageTheme(), {}, "#3B82F6"));
  assert.equal(refreshUserTheme(blue, env), "current");
});
