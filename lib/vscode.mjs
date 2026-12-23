// Setup applies each VS Code group independently and preserves unrelated settings and comments.
// The question inside Pi (lib/vscode-question.mjs) uses the box-drawing group, so loading this file must stay cheap.

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { applyEdits, findNodeAtLocation, modify, parse, parseTree } from "jsonc-parser";
import { hexToRgb, legible } from "./colors.mjs";
import { DEFAULT_LABEL_COLOR } from "./settings.mjs";

const COLORS = "workbench.colorCustomizations";
const DARK_SURFACE = Object.freeze({ light: false, text: [210, 215, 222], muted: [107, 116, 128] });
const LIGHT_SURFACE = Object.freeze({ light: true, text: [27, 31, 36], muted: [87, 96, 106] });
const ZENITH_DEFAULT_ACCENT = "#8E5000";

/** Sentinel for restoring earlier installs recorded before VS Code accents followed label.color. */
export const LEGACY_VSCODE_ACCENT = "legacy";

/** @param {readonly number[]} rgb */
function rgbHex(rgb) {
  return `#${rgb
    .slice(0, 3)
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase()}`;
}

/** @param {readonly number[]} from @param {readonly number[]} to @param {number} t */
function mixHex(from, to, t) {
  return rgbHex(from.map((v, i) => v + (to[i] - v) * t));
}

/**
 * The resolved `#RRGGBB` VS Code accent color for `theme` and `accent` (the user's `label.color`, amber by default).
 * Matches Pi's status label and heading readability rules on Midnight and Zenith.
 * @param {string} [theme]
 * @param {string} [accent]
 */
export function vscodeAccent(theme = "Midnight", accent = DEFAULT_LABEL_COLOR) {
  const light = theme === "Zenith";
  if (accent === LEGACY_VSCODE_ACCENT) return light ? "#C41425" : "#E11D2A";
  const chosen = typeof accent === "string" && hexToRgb(accent) ? accent.toUpperCase() : DEFAULT_LABEL_COLOR;
  if (light && chosen === DEFAULT_LABEL_COLOR) return ZENITH_DEFAULT_ACCENT;
  const rgb = hexToRgb(chosen) ?? [255, 179, 71];
  return rgbHex(legible(rgb, 4.5, light ? LIGHT_SURFACE : DARK_SURFACE));
}

/**
 * The VS Code color keys that follow the chosen accent color.
 * @param {string} [theme]
 * @param {string} [accent]
 * @returns {Record<string, string>}
 */
function accentColors(theme = "Midnight", accent = DEFAULT_LABEL_COLOR) {
  const light = theme === "Zenith";
  const hex = vscodeAccent(theme, accent);
  const rgb = hexToRgb(hex) ?? [255, 179, 71];
  const lightTint = accent === LEGACY_VSCODE_ACCENT ? "#FDE2E6" : mixHex(rgb, [255, 255, 255], 0.88);
  return {
    "terminalCursor.foreground": hex,
    "terminal.selectionBackground": light ? lightTint : `${hex}4D`,
    "tab.activeBorderTop": hex,
    "activityBar.activeBorder": hex,
    "activityBarBadge.background": hex,
    "panelTitle.activeBorder": hex,
    "list.activeSelectionBackground": light ? lightTint : `${hex}33`,
    focusBorder: light ? hex : `${hex}80`,
  };
}

/** Terminal colors, set inside workbench.colorCustomizations (shown with the default amber accent). */
export const TERMINAL_COLORS = Object.freeze({
  "terminal.background": "#000000",
  "terminal.foreground": "#D2D7DE",
  "terminalCursor.foreground": "#FFB347",
  "terminal.selectionBackground": "#FFB3474D",
  "terminal.ansiBlack": "#131114",
  "terminal.ansiRed": "#E11D2A",
  "terminal.ansiGreen": "#3DD68C",
  "terminal.ansiYellow": "#F5B83D",
  "terminal.ansiBlue": "#4FC3F7",
  "terminal.ansiMagenta": "#C77DAE",
  "terminal.ansiCyan": "#66CCF2",
  "terminal.ansiWhite": "#D2D7DE",
  "terminal.ansiBrightBlack": "#6B7480",
  "terminal.ansiBrightRed": "#FF0033",
  "terminal.ansiBrightGreen": "#6FE3AC",
  "terminal.ansiBrightYellow": "#FFB347",
  "terminal.ansiBrightBlue": "#85D6FA",
  "terminal.ansiBrightMagenta": "#E0A6CC",
  "terminal.ansiBrightCyan": "#9BE0F8",
  "terminal.ansiBrightWhite": "#FFFFFF",
});

/** Top-level settings that go with the colors. They turn VS Code's contrast boost off, so colors show as designed. */
export const TERMINAL_SETTINGS = Object.freeze({ "terminal.integrated.minimumContrastRatio": 1 });

/**
 * Window colors, set inside workbench.colorCustomizations: a black editor, side bar, activity bar, title bar,
 * status bar, tabs and panel, dark gray borders, and accents from label.color (default amber).
 */
export const WINDOW_COLORS = Object.freeze({
  "editor.background": "#000000",
  "editorGutter.background": "#000000",
  "minimap.background": "#000000",
  "breadcrumb.background": "#000000",
  "editorGroupHeader.tabsBackground": "#000000",
  "editorGroup.border": "#1A1A1D",
  "tab.activeBackground": "#000000",
  "tab.inactiveBackground": "#000000",
  "tab.border": "#000000",
  "tab.activeBorderTop": "#FFB347",
  "tab.activeForeground": "#D2D7DE",
  "tab.inactiveForeground": "#6B7480",
  "sideBar.background": "#000000",
  "sideBar.border": "#1A1A1D",
  "sideBarSectionHeader.background": "#000000",
  "sideBarSectionHeader.border": "#1A1A1D",
  "activityBar.background": "#000000",
  "activityBar.border": "#1A1A1D",
  "activityBar.foreground": "#D2D7DE",
  "activityBar.inactiveForeground": "#6B7480",
  "activityBar.activeBorder": "#FFB347",
  "activityBarBadge.background": "#FFB347",
  "panel.background": "#000000",
  "panel.border": "#1A1A1D",
  "panelTitle.activeBorder": "#FFB347",
  "titleBar.activeBackground": "#000000",
  "titleBar.inactiveBackground": "#000000",
  "titleBar.border": "#1A1A1D",
  "statusBar.background": "#000000",
  "statusBar.noFolderBackground": "#000000",
  "statusBar.border": "#1A1A1D",
  "statusBar.foreground": "#6B7480",
  "editorWidget.background": "#0A0A0B",
  "input.background": "#0A0A0B",
  "dropdown.background": "#0A0A0B",
  "list.hoverBackground": "#131114",
  "list.activeSelectionBackground": "#FFB34733",
  "list.inactiveSelectionBackground": "#13111499",
  focusBorder: "#FFB34780",
});

// Zenith uses VS Code's built-in Light Modern for syntax and controls outside our overrides.
// The terminal is separate so the editor can stay dark.
const LIGHT_TERMINAL = {
  "terminal.background": "#FFFFFF",
  "terminal.foreground": "#1B1F24",
  "terminalCursor.foreground": "#C41425",
  "terminal.selectionBackground": "#FDE2E6",
  "terminal.ansiBlack": "#1B1F24",
  "terminal.ansiRed": "#C41425",
  "terminal.ansiGreen": "#116B3E",
  "terminal.ansiYellow": "#845500",
  "terminal.ansiBlue": "#095CA3",
  "terminal.ansiMagenta": "#8F2F6E",
  "terminal.ansiCyan": "#0B6886",
  "terminal.ansiWhite": "#57606A",
  "terminal.ansiBrightBlack": "#59636E",
  "terminal.ansiBrightRed": "#C40028",
  "terminal.ansiBrightGreen": "#0D7540",
  "terminal.ansiBrightYellow": "#8E5000",
  "terminal.ansiBrightBlue": "#1D56B8",
  "terminal.ansiBrightMagenta": "#A42F78",
  "terminal.ansiBrightCyan": "#006F7C",
  "terminal.ansiBrightWhite": "#3B434D",
};

const LIGHT_WINDOW = {
  "editor.background": "#FFFFFF",
  "editorGutter.background": "#FFFFFF",
  "minimap.background": "#FFFFFF",
  "breadcrumb.background": "#FFFFFF",
  "editorGroupHeader.tabsBackground": "#F6F8FA",
  "editorGroup.border": "#D0D7DE",
  "tab.activeBackground": "#FFFFFF",
  "tab.inactiveBackground": "#F6F8FA",
  "tab.border": "#D0D7DE",
  "tab.activeBorderTop": "#C41425",
  "tab.activeForeground": "#1B1F24",
  "tab.inactiveForeground": "#57606A",
  "sideBar.background": "#F6F8FA",
  "sideBar.border": "#D0D7DE",
  "sideBarSectionHeader.background": "#F6F8FA",
  "sideBarSectionHeader.border": "#D0D7DE",
  "activityBar.background": "#F6F8FA",
  "activityBar.border": "#D0D7DE",
  "activityBar.foreground": "#1B1F24",
  "activityBar.inactiveForeground": "#57606A",
  "activityBar.activeBorder": "#C41425",
  "activityBarBadge.background": "#C41425",
  "panel.background": "#FFFFFF",
  "panel.border": "#D0D7DE",
  "panelTitle.activeBorder": "#C41425",
  "titleBar.activeBackground": "#F6F8FA",
  "titleBar.inactiveBackground": "#F6F8FA",
  "titleBar.border": "#D0D7DE",
  "statusBar.background": "#F6F8FA",
  "statusBar.noFolderBackground": "#F6F8FA",
  "statusBar.border": "#D0D7DE",
  "statusBar.foreground": "#57606A",
  "editorWidget.background": "#FFFFFF",
  "input.background": "#FFFFFF",
  "dropdown.background": "#FFFFFF",
  "list.hoverBackground": "#EAECEF",
  "list.activeSelectionBackground": "#FDE2E6",
  "list.inactiveSelectionBackground": "#EEF2F6",
  focusBorder: "#C41425",
};

export const FONT_NAME = "JetBrains Mono";
export const FONT_SETTINGS = Object.freeze({
  "terminal.integrated.fontFamily": "'JetBrains Mono', 'SF Mono', Menlo, monospace",
});

/** Terminal box-drawing settings that keep VS Code's geometric custom glyphs active for brackets and borders. */
export const GLYPH_SETTINGS = Object.freeze({
  "terminal.integrated.gpuAcceleration": "auto",
  "terminal.integrated.customGlyphs": true,
});

/** Terminal tab title setting so VS Code displays the title sent by the terminal. */
export const TAB_TITLE_SETTINGS = Object.freeze({
  "terminal.integrated.tabs.title": `\${sequence}`,
});

/** VS Code's user settings file: PI_MIDNIGHT_VSCODE_SETTINGS when set, or else the standard place for this system. */
export function vscodeSettingsPath(env = process.env, platform = process.platform) {
  if (env.PI_MIDNIGHT_VSCODE_SETTINGS) return env.PI_MIDNIGHT_VSCODE_SETTINGS;
  const home = env.HOME || homedir();
  if (platform === "darwin") return join(home, "Library", "Application Support", "Code", "User", "settings.json");
  if (platform === "win32")
    return join(env.APPDATA || join(home, "AppData", "Roaming"), "Code", "User", "settings.json");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "Code", "User", "settings.json");
}

/** Whether VS Code looks installed, because its user folder exists or this terminal is VS Code's. */
export function vscodePresent(env = process.env, platform = process.platform) {
  return existsSync(join(vscodeSettingsPath(env, platform), "..")) || env.TERM_PROGRAM === "vscode";
}

/** The groups setup offers, in the order it asks about them. */
export const GROUPS = Object.freeze(["colors", "font", "glyphs", "window", "tabTitle"]);

// A setting's address in the file: [COLORS, key] for a color, and [key] for a top-level setting.
const isColor = (key) => key in TERMINAL_COLORS || key in WINDOW_COLORS;
const address = (key) => (isColor(key) ? [COLORS, key] : [key]);
const BASE_THEME = "workbench.colorTheme";
const want = (key, theme = "Midnight", accent = DEFAULT_LABEL_COLOR) => {
  const accented = accentColors(theme, accent);
  if (key in accented) return accented[key];
  if (theme === "Zenith") {
    if (key === BASE_THEME) return "Light Modern";
    if (isColor(key)) return LIGHT_TERMINAL[key] ?? LIGHT_WINDOW[key];
  }
  return (
    TERMINAL_COLORS[key] ??
    WINDOW_COLORS[key] ??
    TERMINAL_SETTINGS[key] ??
    FONT_SETTINGS[key] ??
    GLYPH_SETTINGS[key] ??
    TAB_TITLE_SETTINGS[key]
  );
};

export function groupKeys(group, theme = "Midnight") {
  if (group === "colors") return [...Object.keys(TERMINAL_COLORS), ...Object.keys(TERMINAL_SETTINGS)];
  if (group === "font") return Object.keys(FONT_SETTINGS);
  if (group === "glyphs") return Object.keys(GLYPH_SETTINGS);
  if (group === "window")
    return theme === "Zenith" ? [BASE_THEME, ...Object.keys(WINDOW_COLORS)] : Object.keys(WINDOW_COLORS);
  if (group === "tabTitle") return Object.keys(TAB_TITLE_SETTINGS);
  throw new Error(`unknown group ${group}`);
}

/** The group a setting belongs to, or undefined for a setting setup never changes. */
export function groupOf(key) {
  return GROUPS.find((group) => groupKeys(group, "Zenith").includes(key));
}

/** Where a setting sits in the file, as one name: "workbench.colorCustomizations/<key>" for a color. */
export const settingName = (key) => address(key).join("/");

// The indentation an edit uses: the file's own, so an added line looks like its neighbors and taking it out
// again leaves the text as it was.
function formatting(text) {
  const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? "  ";
  return indent.startsWith("\t") ? { insertSpaces: false, tabSize: 1 } : { insertSpaces: true, tabSize: indent.length };
}

/** Parses VS Code's settings text. Throws when it cannot be read safely, so nothing gets overwritten. */
export function parseSettings(text) {
  if (!text.trim()) return {};
  const errors = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length || !value || typeof value !== "object" || Array.isArray(value))
    throw new Error("VS Code's settings file is not valid JSON with comments; it was left unchanged.");
  return value;
}

function hasValue(settings, key) {
  const path = address(key);
  const holder = path.length === 2 ? settings?.[path[0]] : settings;
  return holder !== null && typeof holder === "object" && Object.hasOwn(holder, path.at(-1));
}

function valueAt(settings, key) {
  const path = address(key);
  return path.length === 2 ? settings?.[path[0]]?.[path[1]] : settings?.[path[0]];
}

const same = (a, b) => (typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : a === b);

// Whether a setting already meets the recommendation: for glyphs, VS Code's own defaults and "on" already enable
// geometric box drawing, so only an explicit "off" or false triggers a recommendation.
function satisfied(key, current, theme = "Midnight", accent = DEFAULT_LABEL_COLOR) {
  if (key === "terminal.integrated.gpuAcceleration") return !same(current, "off");
  if (key === "terminal.integrated.customGlyphs") return current !== false;
  return same(current, want(key, theme, accent));
}

/**
 * Include settings the old palette still owns but the new palette must put back.
 * @param {{ previous?: Record<string, unknown>, palette?: string, accent?: string }} [saved]
 */
export function differing(text, group, theme = "Midnight", saved = {}, accent = DEFAULT_LABEL_COLOR) {
  const settings = parseSettings(text);
  const keys = groupKeys(group, theme);
  const changes = keys.filter((key) => !satisfied(key, valueAt(settings, key), theme, accent));
  const savedAccent = saved.accent ?? LEGACY_VSCODE_ACCENT;
  for (const key of Object.keys(saved.previous ?? {})) {
    if (keys.includes(key) || groupOf(key) !== group) continue;
    if (same(valueAt(settings, key), want(key, saved.palette, savedAccent))) changes.push(key);
  }
  return changes;
}

// The text of a setting's value exactly as the file spells it, such as 4.50 or "\u0023000000", or undefined.
function rawValue(text, key) {
  const node = findNodeAtLocation(
    parseTree(text, [], { allowTrailingComma: true }) ?? { type: "null", offset: 0, length: 0 },
    address(key),
  );
  return node ? text.slice(node.offset, node.offset + node.length) : undefined;
}

// Puts a value's original spelling back in place of the one jsonc-parser wrote for the same value.
function respell(text, key, raw) {
  const node = findNodeAtLocation(
    parseTree(text, [], { allowTrailingComma: true }) ?? { type: "null", offset: 0, length: 0 },
    address(key),
  );
  if (!node || raw === undefined) return text;
  return text.slice(0, node.offset) + raw + text.slice(node.offset + node.length);
}

/**
 * Sets a group to the recommended values. Returns the new text and, for each key that changed, what
 * was there before: { present: false } when the key was absent, else { present: true, value }. An
 * explicit null is kept as a value, so undoing restores it exactly.
 */
export function applyGroup(text, group, theme = "Midnight", accent = DEFAULT_LABEL_COLOR) {
  const settings = parseSettings(text);
  const previous = {};
  // Remember that the color block did not exist, so undoing the change can remove it again.
  if ((group === "colors" || group === "window") && !(COLORS in settings)) previous[COLORS] = { present: false };
  let out = text.trim() ? text : "{}\n";
  const formattingOptions = formatting(out);
  for (const key of groupKeys(group, theme)) {
    const current = valueAt(settings, key);
    if (satisfied(key, current, theme, accent)) continue;
    // The value's own spelling is kept too, so undoing the change gives the file back exactly as it was.
    previous[key] = hasValue(settings, key)
      ? { present: true, value: current, raw: rawValue(out, key) }
      : { present: false };
    out = applyEdits(out, modify(out, address(key), want(key, theme, accent), { formattingOptions }));
  }
  return { text: out, previous };
}

/**
 * Puts back previous values, but only for keys that still hold the value setup set. A setting the
 * person changed afterward is theirs and is left alone, and is listed in `kept`. With `groups`, only
 * those groups' keys are put back. Returns the new text, the keys restored and the keys kept.
 */
export function restore(text, previous, groups = GROUPS, theme = "Midnight", accent = DEFAULT_LABEL_COLOR) {
  const settings = parseSettings(text);
  let out = text;
  const formattingOptions = formatting(out);
  const restored = [];
  const kept = [];
  for (const [key, before] of Object.entries(previous ?? {})) {
    const group = groupOf(key);
    if (key === COLORS || !group || !groups.includes(group)) continue;
    if (!same(valueAt(settings, key), want(key, theme, accent))) {
      kept.push(key);
      continue;
    }
    out = applyEdits(out, modify(out, address(key), before?.present ? before.value : undefined, { formattingOptions }));
    if (before?.present && typeof before.raw === "string") out = respell(out, key, before.raw);
    restored.push(key);
  }
  // A color block setup created, now empty again, is removed rather than left as {}.
  const block = parseSettings(out)[COLORS];
  if (previous?.[COLORS]?.present === false && block && typeof block === "object" && Object.keys(block).length === 0)
    out = applyEdits(out, modify(out, [COLORS], undefined, {}));
  return { text: out, restored, kept };
}

function linksToFile(path) {
  try {
    return lstatSync(path).isSymbolicLink() && statSync(path).isFile();
  } catch {
    return false;
  }
}

export function readSettingsText(path) {
  return existsSync(path) ? readFileSync(path, "utf8") : "";
}

/**
 * The folders searched for the font on this system: the font folders of macOS, Linux or Windows. For tests,
 * PI_MIDNIGHT_FONT_DIRS replaces them with a list, separated by ";" on Windows (so "C:\\" stays whole) and ":"
 * elsewhere.
 */
export function fontDirs(env = process.env, platform = process.platform) {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (env.PI_MIDNIGHT_FONT_DIRS)
    return env.PI_MIDNIGHT_FONT_DIRS.split(platform === "win32" ? ";" : ":").filter(Boolean);
  if (platform === "win32")
    return [
      join(env.WINDIR || "C:\\Windows", "Fonts"),
      join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Microsoft", "Windows", "Fonts"),
    ];
  return [
    join(home, "Library", "Fonts"),
    "/Library/Fonts",
    "/System/Library/Fonts",
    join(home, ".local", "share", "fonts"),
    join(home, ".fonts"),
    "/usr/share/fonts",
    "/usr/local/share/fonts",
  ];
}

// Only standard JetBrains Mono file names support the Font Book advice. NL and patched fonts are other families.
const MAC_FONT_FILE =
  /^JetBrainsMono(?:-(?:(?:Thin|ExtraLight|Light|Regular|Medium|SemiBold|Bold|ExtraBold)(?:Italic)?|Italic))?(?:\[wght\]|-VariableFont_wght)?\.(?:ttf|otf|ttc)$/i;

function hasFontFile(env, platform) {
  const fileName = platform === "darwin" ? MAC_FONT_FILE : /^JetBrainsMono.*\.(ttf|otf|ttc|woff2?)$/i;
  const search = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      // A font file, not a folder or other file that merely carries the name. A link counts when it leads to a file.
      if (fileName.test(entry.name) && (entry.isFile() || linksToFile(join(dir, entry.name)))) return true;
      if (depth > 0 && entry.isDirectory() && search(join(dir, entry.name), depth - 1)) return true;
    }
    return false;
  };
  return fontDirs(env, platform).some((dir) => search(dir, 3));
}

// CoreText can substitute a fallback for a missing font. Match the family's exact name in its available list.
function coreTextHasFont() {
  try {
    const value = execFileSync(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        `ObjC.import("CoreText");
        var families = ObjC.deepUnwrap(ObjC.castRefToObject($.CTFontManagerCopyAvailableFontFamilyNames()));
        String(families.indexOf(${JSON.stringify(FONT_NAME)}) !== -1);`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return value === "true" ? true : value === "false" ? false : null;
  } catch {
    return null;
  }
}

/** Whether the font is available, missing, present on disk but unavailable, or could not be checked. */
export function fontStatus(env = process.env, platform = process.platform, macHasFont = coreTextHasFont) {
  if (platform === "darwin") {
    const available = macHasFont();
    if (available === true) return "available";
    if (available === null) return "unknown";
    return hasFontFile(env, platform) ? "unregistered" : "missing";
  }
  if (hasFontFile(env, platform)) return "available";
  if (env.PI_MIDNIGHT_FONT_DIRS || platform === "win32") return "missing";
  try {
    if (
      /JetBrains Mono/i.test(
        execFileSync("fc-list", [":", "family"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }),
      )
    )
      return "available";
  } catch {
    // Some Linux systems do not have fontconfig.
  }
  return "missing";
}

export function fontInstalled(env = process.env, platform = process.platform, macHasFont = coreTextHasFont) {
  return fontStatus(env, platform, macHasFont) === "available";
}
