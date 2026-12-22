// The docs activity-table comparison is in test/unit/document-tables.mjs, which script/check runs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { processTempDir } from "../helpers/temp-dir.mjs";

const themeModule = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const { validateThemeJson } = await import(join(piRoot, "dist/modes/interactive/theme/theme-schema.js"));
const { activityColor } = await import("../../lib/activity-colors.mjs");

const MIDNIGHT = new URL("../../themes/Midnight.json", import.meta.url);
const ZENITH = new URL("../../themes/Zenith.json", import.meta.url);
const folder = processTempDir("activity-colors-");
let files = 0;
/** A theme file: the Midnight theme with extra vars, loaded the way Pi loads a package's theme. */
function themeWith(vars, name = "Fixture") {
  const json = JSON.parse(readFileSync(MIDNIGHT, "utf8"));
  json.name = name;
  json.vars = { ...json.vars, ...vars };
  const path = join(folder, `theme-${files++}.json`);
  writeFileSync(path, JSON.stringify(json));
  return { theme: themeModule.loadThemeFromPath(path), path, json };
}
const hex = (color) =>
  color && color.kind === "rgb"
    ? `#${[color.r, color.g, color.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`
    : color;

test("a theme names an activity's color in its vars, and the color comes back", () => {
  const { theme } = themeWith({ "activity.example-package": "#123456" });
  assert.equal(hex(activityColor(theme, "example-package")), "#123456");
});

test("an activity color may name another var", () => {
  const { theme } = themeWith({ base: "#abcdef", "activity.example-package": "base" });
  assert.equal(hex(activityColor(theme, "example-package")), "#abcdef");
});

test("an activity the theme does not name has no color", () => {
  const { theme } = themeWith({});
  assert.equal(activityColor(theme, "example-package"), undefined);
});

test("a var that loops, or is not a color, gives no color", () => {
  const { theme } = themeWith({ a: "b", b: "a", "activity.loop": "a", "activity.word": "not a color" });
  assert.equal(activityColor(theme, "loop"), undefined);
  assert.equal(activityColor(theme, "word"), undefined);
});

test("a built-in theme has no file and no activity colors", () => {
  themeModule.initTheme("dark");
  assert.equal(themeModule.theme.sourcePath, undefined);
  assert.equal(activityColor(themeModule.theme, "files"), undefined);
  assert.equal(activityColor(undefined, "files"), undefined);
});

test("a theme file that cannot be read gives no color and no error", () => {
  const { theme, path } = themeWith({ "activity.x": "#123456" });
  writeFileSync(path, "{ not json");
  assert.equal(activityColor(theme, "x"), undefined);
});

test("a changed theme file is read again, even through the same theme object", () => {
  const { theme, path, json } = themeWith({ "activity.x": "#111111" });
  assert.equal(hex(activityColor(theme, "x")), "#111111");
  writeFileSync(path, JSON.stringify({ ...json, vars: { ...json.vars, "activity.x": "#222222" } }));
  const later = new Date(Date.now() + 5000);
  utimesSync(path, later, later);
  assert.equal(hex(activityColor(theme, "x")), "#222222");
});

test("Pi's shared theme object follows the theme Pi switches to", () => {
  const a = themeWith({ "activity.x": "#111111" }, "A").theme;
  const b = themeWith({ "activity.x": "#222222" }, "B").theme;
  themeModule.setThemeInstance(a);
  assert.equal(hex(activityColor(themeModule.theme, "x")), "#111111");
  themeModule.setThemeInstance(b);
  assert.equal(hex(activityColor(themeModule.theme, "x")), "#222222");
  themeModule.initTheme("dark");
  assert.equal(activityColor(themeModule.theme, "x"), undefined);
});

test("Pi gives a theme loaded from a file its path, which activityColor reads", () => {
  const { theme, path } = themeWith({});
  assert.equal(theme.sourcePath, path);
});

test("Midnight passes Pi's theme check and names each activity's color", () => {
  const json = JSON.parse(readFileSync(MIDNIGHT, "utf8"));
  validateThemeJson("Midnight", json);
  assert.deepEqual(Object.fromEntries(Object.entries(json.vars).filter(([k]) => k.startsWith("activity."))), {
    "activity.files": "#4FC3F7",
    "activity.skill": "#FF6A2B",
    "activity.tool": "#B9C0C9",
    "activity.todo-list": "label",
    "activity.header": "label",
  });
});

test("Midnight labels Pi's skill, compaction, branch and plain custom-message boxes with the skill color", () => {
  const theme = themeModule.loadThemeFromPath(MIDNIGHT.pathname);
  const label = theme.fg("customMessageLabel", "x");
  assert.ok(label.includes("38;2;255;106;43"), JSON.stringify(label));
});

test("the copy in docs/for-package-authors.md behaves as this package's own", async () => {
  const docs = readFileSync(new URL("../../docs/for-package-authors.md", import.meta.url), "utf8");
  const code = /### Read your color[\s\S]*?```js\n([\s\S]*?)```/.exec(docs)?.[1];
  assert.ok(code, "the docs hold the function");
  const path = join(folder, "docs-copy.mjs");
  writeFileSync(path, code);
  const copy = (await import(path)).activityColor;
  const { theme } = themeWith({
    base: "#abcdef",
    index: 135,
    "activity.a": "#123456",
    "activity.b": "base",
    "activity.c": "x",
    "activity.d": 135,
    "activity.e": "index",
  });
  for (const key of ["a", "b", "c", "d", "e", "missing"])
    assert.deepEqual(copy(theme, key), activityColor(theme, key), key);
  themeModule.initTheme("dark");
  assert.equal(copy(themeModule.theme, "a"), undefined);
});

test("a standalone to-do package reads its color by its package name from Midnight and Zenith", async () => {
  // A fixture package named todo-list, written from the author guide, with no import from pi-midnight.
  const docs = readFileSync(new URL("../../docs/for-package-authors.md", import.meta.url), "utf8");
  const code = /### Read your color[\s\S]*?```js\n([\s\S]*?)```/.exec(docs)?.[1];
  assert.ok(code, "the docs hold the function");
  const fixture = join(folder, "todo-list-fixture");
  mkdirSync(fixture, { recursive: true });
  writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "todo-list" }));
  writeFileSync(join(fixture, "activity-color.mjs"), code);
  const { activityColor: readColor } = await import(join(fixture, "activity-color.mjs"));
  const packageName = JSON.parse(readFileSync(join(fixture, "package.json"), "utf8")).name;
  const midnight = themeModule.loadThemeFromPath(MIDNIGHT.pathname);
  const zenith = themeModule.loadThemeFromPath(ZENITH.pathname);
  assert.equal(hex(readColor(midnight, packageName)), "#ffb347");
  assert.equal(hex(readColor(zenith, packageName)), "#8e5000");
  assert.equal(readColor(midnight, "todo"), undefined, "the generic to-do key is gone");
  assert.equal(readColor(zenith, "todo"), undefined, "the generic to-do key is gone");

  const { userThemeTextFor } = await import("../../lib/user-theme.mjs");
  const { contrastRatio, hexToRgb } = await import("../../lib/colors.mjs");
  const names = [packageName, "header"];
  for (const [themeName, shipped, expected] of [
    ["Midnight", midnight, "#ffb347"],
    ["Zenith", zenith, "#8e5000"],
  ]) {
    for (const name of names) assert.equal(hex(readColor(shipped, name)), expected, `${themeName}: ${name}`);
    const loadGenerated = (activityColors = {}) => {
      const text = userThemeTextFor({ label: { color: "#00AA44" }, activityColors }, themeName);
      const path = join(folder, `generated-${files++}.json`);
      writeFileSync(path, text);
      return { theme: themeModule.loadThemeFromPath(path), vars: JSON.parse(text).vars };
    };
    const chosen = loadGenerated();
    const effective = chosen.vars.label.toLowerCase();
    assert.notEqual(effective, expected, `${themeName}: chosen label changes`);
    if (themeName === "Zenith") assert.ok(contrastRatio(hexToRgb(effective), [255, 255, 255]) >= 4.5);
    for (const name of names) assert.equal(hex(readColor(chosen.theme, name)), effective, `${themeName}: ${name}`);
    for (const override of names) {
      const own = loadGenerated({ [override]: "#123456" });
      for (const name of names) {
        assert.equal(
          hex(readColor(own.theme, name)),
          name === override ? "#123456" : effective,
          `${themeName}: ${name}`,
        );
      }
    }
  }
});

test("an activity color may be a 256-color palette index, as Pi accepts in a theme, or name one", async () => {
  const { parseColor } = await import("@earendil-works/pi-tui");
  const { theme } = themeWith({ base: 135, "activity.index": 135, "activity.alias": "base" });
  assert.deepEqual(activityColor(theme, "index"), parseColor(135));
  assert.deepEqual(activityColor(theme, "alias"), parseColor(135));
});

test("headers can opt in to the label color without changing other activities", async () => {
  const { userThemeTextFor } = await import("../../lib/user-theme.mjs");
  const header = (theme, name) => activityColor(theme, name) ?? activityColor(theme, "header");
  for (const themeName of ["Midnight", "Zenith"]) {
    const path = join(folder, `headers-${files++}.json`);
    const text = userThemeTextFor(
      {
        label: { color: "#00AA44" },
        activityColors: { "example-panel": "#123456" },
      },
      themeName,
    );
    writeFileSync(path, text);
    const theme = themeModule.loadThemeFromPath(path);
    const selected = JSON.parse(text).vars.label.toLowerCase();
    assert.equal(hex(header(theme, "example-panel")), "#123456");
    assert.equal(hex(header(theme, "example-alert")), selected);
    assert.equal(hex(header(theme, "todo-list")), selected);
    assert.equal(activityColor(theme, "example-alert"), undefined);
    assert.equal(activityColor(theme, "example-other"), undefined);
  }
  assert.equal(header(themeModule.getThemeByName("dark"), "example-alert"), undefined);
});
