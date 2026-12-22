// Exact checks of the VS Code settings changes setup offers: a change touches exactly its group's documented
// settings and nothing else, and undoing it puts back the person's own earlier values (not VS Code's defaults),
// byte for byte where the file allows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contrastRatio, hexToRgb } from "../../lib/colors.mjs";
import * as vs from "../../lib/vscode.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

// A person's settings: their own values for two settings setup touches, unrelated settings, comments, trailing
// commas, four-space indentation, and a key order of their choosing.
const FIXTURE = `{
    // Editor
    "editor.fontSize": 13,
    "workbench.colorCustomizations": {
        "editor.selectionBackground": "#264F78", // mine
        "terminal.background": "#1E1E1E",
        "tab.activeBackground": "#252526",
    },
    /* Terminal */
    "terminal.integrated.scrollback": 5000,
    "files.autoSave": "afterDelay",
}
`;
const COLORS = "workbench.colorCustomizations";

/** Every setting as one flat map: top-level names, and "workbench.colorCustomizations/<key>" for the colors. */
function flat(text) {
  const out = new Map();
  for (const [key, value] of Object.entries(vs.parseSettings(text))) {
    if (key === COLORS && value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) out.set(`${COLORS}/${k}`, JSON.stringify(v));
    else out.set(key, JSON.stringify(value));
  }
  return out;
}
/** The names whose value differs between two texts, sorted. */
function changed(before, after) {
  const [a, b] = [flat(before), flat(after)];
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}
const names = (groups) => groups.flatMap((g) => vs.groupKeys(g).map(vs.settingName)).sort();
const comments = (text) => text.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) ?? [];
function applyAll(text, groups) {
  let out = text;
  const previous = {};
  for (const g of groups) {
    const applied = vs.applyGroup(out, g);
    out = applied.text;
    for (const [k, v] of Object.entries(applied.previous)) if (!(k in previous)) previous[k] = v;
  }
  return { text: out, previous };
}

test("the window group is the documented list of 39 window colors, and no setting belongs to two groups", () => {
  assert.equal(vs.groupKeys("window").length, 39);
  assert.equal(vs.WINDOW_COLORS["editor.background"], "#000000");
  assert.equal(vs.WINDOW_COLORS["tab.activeBorderTop"], "#FFB347");
  assert.equal(vs.WINDOW_COLORS["sideBar.border"], "#1A1A1D");
  const all = vs.GROUPS.flatMap((g) => vs.groupKeys(g));
  assert.equal(new Set(all).size, all.length);
  assert.ok(!vs.groupKeys("window").some((k) => k.startsWith("terminal")), "window colors leave the terminal alone");
});

test(`the tabTitle group sets terminal.integrated.tabs.title to \${sequence} without touching colors`, () => {
  assert.deepEqual(vs.groupKeys("tabTitle"), ["terminal.integrated.tabs.title"]);
  assert.deepEqual(vs.TAB_TITLE_SETTINGS, { "terminal.integrated.tabs.title": `\${sequence}` });
  assert.equal(vs.groupOf("terminal.integrated.tabs.title"), "tabTitle");
  const before = `{\n  "editor.fontSize": 13\n}\n`;
  const applied = vs.applyGroup(before, "tabTitle");
  assert.equal(COLORS in vs.parseSettings(applied.text), false, "does not record or create a color block");
  assert.equal(COLORS in applied.previous, false);
  assert.equal(vs.parseSettings(applied.text)["terminal.integrated.tabs.title"], `\${sequence}`);
  assert.equal(vs.restore(applied.text, applied.previous).text, before);
});

test("the glyphs group detects only disabled gpuAcceleration or customGlyphs and restores previous values byte for byte", () => {
  assert.deepEqual(vs.groupKeys("glyphs"), ["terminal.integrated.gpuAcceleration", "terminal.integrated.customGlyphs"]);
  assert.deepEqual(vs.GLYPH_SETTINGS, {
    "terminal.integrated.gpuAcceleration": "auto",
    "terminal.integrated.customGlyphs": true,
  });
  assert.equal(vs.groupOf("terminal.integrated.gpuAcceleration"), "glyphs");
  assert.equal(vs.groupOf("terminal.integrated.customGlyphs"), "glyphs");

  // Default, absent, "auto", "on", and true are already satisfied — nothing differs and applyGroup changes nothing.
  for (const okText of [
    FIXTURE,
    `{\n  "terminal.integrated.gpuAcceleration": "auto",\n  "terminal.integrated.customGlyphs": true\n}\n`,
    `{\n  "terminal.integrated.gpuAcceleration": "on"\n}\n`,
  ]) {
    assert.deepEqual(vs.differing(okText, "glyphs"), []);
    const noop = vs.applyGroup(okText, "glyphs");
    assert.equal(noop.text, okText);
    assert.deepEqual(noop.previous, {});
  }

  // Only gpuAcceleration: "off" triggers that key and leaves customGlyphs untouched.
  const gpuOff = `{\n  "editor.fontSize": 13,\n  "terminal.integrated.gpuAcceleration": "off"\n}\n`;
  assert.deepEqual(vs.differing(gpuOff, "glyphs"), ["terminal.integrated.gpuAcceleration"]);
  const fixedGpu = vs.applyGroup(gpuOff, "glyphs");
  assert.equal(vs.parseSettings(fixedGpu.text)["terminal.integrated.gpuAcceleration"], "auto");
  assert.equal("terminal.integrated.customGlyphs" in vs.parseSettings(fixedGpu.text), false);
  assert.equal(vs.restore(fixedGpu.text, fixedGpu.previous).text, gpuOff);

  // User edit to "on" after setup is preserved on restore.
  const edited = fixedGpu.text.replace('"auto"', '"on"');
  const kept = vs.restore(edited, fixedGpu.previous);
  assert.deepEqual(kept.kept, ["terminal.integrated.gpuAcceleration"]);
  assert.equal(vs.parseSettings(kept.text)["terminal.integrated.gpuAcceleration"], "on");

  // Both disabled keys are detected, fixed, and restored together.
  const bothOff = `{\n  "terminal.integrated.gpuAcceleration": "off",\n  "terminal.integrated.customGlyphs": false\n}\n`;
  assert.deepEqual(vs.differing(bothOff, "glyphs"), [
    "terminal.integrated.gpuAcceleration",
    "terminal.integrated.customGlyphs",
  ]);
  const fixedBoth = vs.applyGroup(bothOff, "glyphs");
  assert.equal(vs.parseSettings(fixedBoth.text)["terminal.integrated.gpuAcceleration"], "auto");
  assert.equal(vs.parseSettings(fixedBoth.text)["terminal.integrated.customGlyphs"], true);
  assert.equal(vs.restore(fixedBoth.text, fixedBoth.previous).text, bothOff);
});

test("tabTitle restores an earlier value byte for byte and keeps a later user edit", () => {
  const before = `{\n  "terminal.integrated.tabs.title": "\${process}"\n}\n`;
  const applied = vs.applyGroup(before, "tabTitle");
  assert.equal(vs.parseSettings(applied.text)["terminal.integrated.tabs.title"], `\${sequence}`);
  assert.equal(vs.restore(applied.text, applied.previous).text, before);
  const edited = applied.text.replace(`\${sequence}`, `\${process} - \${sequence}`);
  const kept = vs.restore(edited, applied.previous);
  assert.deepEqual(kept.kept, ["terminal.integrated.tabs.title"]);
  assert.equal(vs.parseSettings(kept.text)["terminal.integrated.tabs.title"], `\${process} - \${sequence}`);
});

for (const groups of [["colors"], ["font"], ["window"], ["tabTitle"], ["colors", "font", "window", "tabTitle"]]) {
  test(`changing ${groups.join(" + ")} changes exactly the documented settings and keeps everything else`, () => {
    const { text } = applyAll(FIXTURE, groups);
    assert.deepEqual(changed(FIXTURE, text), names(groups));
    // Every other setting keeps its value, the comments stay, and so does the person's key order.
    const [a, b] = [flat(FIXTURE), flat(text)];
    for (const [k, v] of a) if (!names(groups).includes(k)) assert.equal(b.get(k), v, k);
    assert.deepEqual(comments(text), comments(FIXTURE));
    const order = (t) => Object.keys(vs.parseSettings(t));
    assert.deepEqual(order(text).slice(0, order(FIXTURE).length), order(FIXTURE));
    // An added line uses the file's own four-space indentation.
    assert.match(text, /\n {8}"/);
    assert.doesNotMatch(text, /\n {2}"[a-z]/);
  });

  test(`undoing ${groups.join(" + ")} gives back the person's file byte for byte, their own values included`, () => {
    const { text, previous } = applyAll(FIXTURE, groups);
    const undone = vs.restore(text, previous);
    assert.deepEqual(vs.parseSettings(undone.text), vs.parseSettings(FIXTURE));
    assert.equal(vs.parseSettings(undone.text)[COLORS]["terminal.background"], "#1E1E1E", "not VS Code's default");
    assert.equal(undone.text, FIXTURE);
    assert.deepEqual(undone.kept, []);
  });
}

test("undoing one group leaves the other groups' changes in place", () => {
  const { text, previous } = applyAll(FIXTURE, ["colors", "window"]);
  const undone = vs.restore(text, previous, ["window"]);
  assert.deepEqual(changed(FIXTURE, undone.text), names(["colors"]));
  assert.equal(vs.restore(undone.text, previous, ["colors"]).text, FIXTURE);
});

test("a setting the person edits after the change keeps their edit; everything else goes back", () => {
  const { text, previous } = applyAll(FIXTURE, ["colors", "font", "window"]);
  const edited = text.replace('"tab.activeBackground": "#000000"', '"tab.activeBackground": "#123456"');
  assert.notEqual(edited, text);
  const undone = vs.restore(edited, previous);
  assert.deepEqual(undone.kept, ["tab.activeBackground"]);
  assert.deepEqual(changed(FIXTURE, undone.text), [`${COLORS}/tab.activeBackground`]);
  assert.equal(vs.parseSettings(undone.text)[COLORS]["tab.activeBackground"], "#123456");
});

test("settings that were absent stay absent after undo, and a color block setup created is removed", () => {
  const before = `{\n\t"editor.fontSize": 13\n}\n`;
  const { text, previous } = applyAll(before, ["colors", "window"]);
  assert.ok(vs.parseSettings(text)[COLORS]);
  assert.match(text, /\n\t\t"/, "tab indentation is kept");
  assert.equal(vs.restore(text, previous).text, before);
});

test("undoing twice changes nothing the second time", () => {
  const { text, previous } = applyAll(FIXTURE, ["colors", "font", "window"]);
  const once = vs.restore(text, previous);
  const twice = vs.restore(once.text, previous);
  assert.equal(twice.text, FIXTURE);
  assert.deepEqual(twice.restored, []);
});

test("on macOS, a font file does not count unless CoreText can resolve the family", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = tempDir("font-mac-");
  writeFileSync(join(dir, "JetBrainsMono-Regular.ttf"), "");
  const env = { PI_MIDNIGHT_FONT_DIRS: dir };
  assert.equal(
    vs.fontInstalled(env, "darwin", () => false),
    false,
  );
  assert.equal(
    vs.fontStatus(env, "darwin", () => false),
    "unregistered",
  );
  assert.equal(
    vs.fontStatus(env, "darwin", () => null),
    "unknown",
  );
});

test("on macOS, files for other JetBrains font families do not count as JetBrains Mono", async () => {
  const { writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const dir = tempDir("font-mac-variant-");
  for (const file of ["JetBrainsMonoNL-Regular.ttf", "JetBrainsMonoNerdFont-Regular.ttf", "JetBrainsMono-NerdFont.otf"])
    writeFileSync(join(dir, file), "");
  const availability = () => vs.fontStatus({ PI_MIDNIGHT_FONT_DIRS: dir }, "darwin", () => false);
  assert.equal(availability(), "missing");
  writeFileSync(join(dir, "JetBrainsMono-Italic[wght].ttf"), "");
  assert.equal(availability(), "unregistered");
});

test("on macOS, CoreText can resolve a font outside the searched folders", () => {
  const dir = tempDir("font-mac-");
  assert.equal(
    vs.fontInstalled({ PI_MIDNIGHT_FONT_DIRS: dir }, "darwin", () => true),
    true,
  );
});

test("on Windows, the font is found in the Windows font folders, and the folder override splits on ';' so C:\\ stays whole", async () => {
  const { mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const local = tempDir("font-win-");
  try {
    mkdirSync(join(local, "Microsoft", "Windows", "Fonts"), { recursive: true });
    writeFileSync(join(local, "Microsoft", "Windows", "Fonts", "JetBrainsMono-Regular.ttf"), "");
    assert.equal(vs.fontInstalled({ LOCALAPPDATA: local, WINDIR: join(local, "none") }, "win32"), true);
    assert.equal(vs.fontInstalled({ LOCALAPPDATA: join(local, "none"), WINDIR: join(local, "none") }, "win32"), false);
    assert.deepEqual(vs.fontDirs({ PI_MIDNIGHT_FONT_DIRS: "C:\\Fonts;D:\\More Fonts" }, "win32"), [
      "C:\\Fonts",
      "D:\\More Fonts",
    ]);
    assert.deepEqual(vs.fontDirs({ PI_MIDNIGHT_FONT_DIRS: "/a:/b" }, "darwin"), ["/a", "/b"]);
  } finally {
    rmSync(local, { recursive: true, force: true });
  }
});

test("undo gives back a value exactly as the person wrote it, such as 4.50 or an escaped string", () => {
  const before = `{
  "terminal.integrated.minimumContrastRatio": 4.50,
  "workbench.colorCustomizations": {
    "terminal.background": "\\u0023101010",
    "tab.activeBackground": "#2a2a2a"
  }
}
`;
  const { text, previous } = applyAll(before, ["colors", "window"]);
  assert.notEqual(text, before);
  assert.equal(vs.restore(text, previous).text, before);
});

test("VS Code window and terminal accents follow the chosen label color in Midnight and Zenith while keeping ANSI red", () => {
  const blue = "#3B82F6";
  const appliedColors = vs.applyGroup(FIXTURE, "colors", "Midnight", blue);
  const appliedWindow = vs.applyGroup(appliedColors.text, "window", "Midnight", blue);
  const dark = vs.parseSettings(appliedWindow.text)[COLORS];
  assert.equal(dark["terminalCursor.foreground"], blue);
  assert.equal(dark["terminal.selectionBackground"], "#3B82F64D");
  assert.equal(dark["terminal.ansiRed"], "#E11D2A", "ANSI red palette entry stays red");
  assert.equal(dark["tab.activeBorderTop"], blue);
  assert.equal(dark["activityBar.activeBorder"], blue);
  assert.equal(dark["activityBarBadge.background"], blue);
  assert.equal(dark["panelTitle.activeBorder"], blue);
  assert.equal(dark["list.activeSelectionBackground"], "#3B82F633");
  assert.equal(dark.focusBorder, "#3B82F680");
  assert.deepEqual(vs.differing(appliedWindow.text, "colors", "Midnight", {}, blue), []);
  assert.deepEqual(vs.differing(appliedWindow.text, "window", "Midnight", {}, blue), []);
  assert.ok(vs.differing(appliedWindow.text, "window", "Midnight", {}, "#FF0033").includes("tab.activeBorderTop"));

  // Restoring with the matching accent gives back the exact original text.
  const prev = { ...appliedColors.previous, ...appliedWindow.previous };
  assert.equal(vs.restore(appliedWindow.text, prev, vs.GROUPS, "Midnight", blue).text, FIXTURE);

  // Zenith adapts bright custom accents for readability on white and uses Zenith's amber by default.
  const zenithDefault = vs.parseSettings(vs.applyGroup(FIXTURE, "window", "Zenith").text)[COLORS];
  assert.equal(zenithDefault["tab.activeBorderTop"], "#8E5000");
  assert.equal(zenithDefault.focusBorder, "#8E5000");

  const sky = "#4FC3F7";
  const zenithColors = vs.applyGroup(FIXTURE, "colors", "Zenith", sky);
  const zenithWindow = vs.applyGroup(zenithColors.text, "window", "Zenith", sky);
  const light = vs.parseSettings(zenithWindow.text)[COLORS];
  assert.notEqual(light["tab.activeBorderTop"], "#C41425");
  assert.equal(light["terminalCursor.foreground"], light["tab.activeBorderTop"]);
  assert.equal(light["terminal.ansiRed"], "#C41425", "Zenith ANSI red stays red");
  assert.ok(
    contrastRatio(hexToRgb(light["tab.activeBorderTop"]), [255, 255, 255]) >= 4.5,
    `Zenith accent ${light["tab.activeBorderTop"]} must have at least 4.5:1 contrast on white`,
  );
  assert.equal(light["list.activeSelectionBackground"], light["terminal.selectionBackground"]);
  assert.match(light["list.activeSelectionBackground"], /^#[0-9A-F]{6}$/);
  assert.deepEqual(vs.differing(zenithWindow.text, "colors", "Zenith", {}, sky), []);
  assert.deepEqual(vs.differing(zenithWindow.text, "window", "Zenith", {}, sky), []);
  const zPrev = { ...zenithColors.previous, ...zenithWindow.previous };
  assert.equal(vs.restore(zenithWindow.text, zPrev, vs.GROUPS, "Zenith", sky).text, FIXTURE);
});

test("legacy VS Code records without a saved accent still restore the earlier hardcoded red values cleanly", () => {
  const legacyText = `{
  "workbench.colorCustomizations": {
    "terminalCursor.foreground": "#E11D2A",
    "terminal.selectionBackground": "#E11D2A4D",
    "tab.activeBorderTop": "#E11D2A",
    "focusBorder": "#E11D2A80"
  }
}
`;
  const previous = {
    [COLORS]: { present: false },
    "terminalCursor.foreground": { present: false },
    "terminal.selectionBackground": { present: false },
    "tab.activeBorderTop": { present: false },
    focusBorder: { present: false },
  };
  const undone = vs.restore(legacyText, previous, vs.GROUPS, "Midnight", vs.LEGACY_VSCODE_ACCENT);
  assert.deepEqual(undone.kept, []);
  assert.deepEqual(vs.parseSettings(undone.text), {});
});
