// The Midnight and Zenith themes with the person's own colors. Pi reads a theme's colors only from the theme file,
// and a package reads its activity color from the active theme's vars. When pi-midnight.json names activityColors, or
// a label.color other than the default, setup writes copies of both package themes into <agent folder>/themes/, Pi's
// folder for a person's own themes: the activity colors merged into each theme's vars, and the label color as its
// `label` var, which colors headings. The label uses the status line's contrast adjustment. Zenith also darkens
// light activity colors for contrast against white. Setup tells Pi not to load the package's own themes,
// since Pi allows one theme per name. Pi reloads the active theme from that folder when the file changes, so this
// package keeps each file current when the package themes or those settings change.

import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { contrastRatio, hexToRgb, legible } from "./colors.mjs";
import { agentDir, DEFAULT_LABEL_COLOR, THEMES, validateActivityColors } from "./settings.mjs";

export const THEME_NAME = "Midnight";
export const ZENITH_THEME_NAME = "Zenith";
export const PACKAGE_THEMES = THEMES;

const PACKAGE_THEME_URLS = Object.freeze({
  Midnight: new URL("../themes/Midnight.json", import.meta.url),
  Zenith: new URL("../themes/Zenith.json", import.meta.url),
});

/** Where Pi looks for a person's own copy of a package theme. */
export function userThemePath(env = process.env, name = THEME_NAME) {
  return join(agentDir(env), "themes", `${name}.json`);
}

/** All user theme copy paths managed by this package (Midnight and Zenith). */
export function userThemePaths(env = process.env) {
  return PACKAGE_THEMES.map((name) => ({ name, path: userThemePath(env, name) }));
}

/** This package's install record, which lists what setup changed. */
export function recordPath(env = process.env) {
  return join(agentDir(env), "pi-midnight.install.json");
}

/** One of the package's shipped themes, as JSON. Defaults to Midnight. */
export function packageTheme(name = THEME_NAME) {
  const url = PACKAGE_THEME_URLS[/** @type {keyof typeof PACKAGE_THEME_URLS} */ (name)];
  if (!url) throw new Error(`Unknown package theme: ${name}`);
  return JSON.parse(readFileSync(url, "utf8"));
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Formats [r, g, b] as #RRGGBB. @param {readonly number[]} rgb */
function rgbHex(rgb) {
  return `#${rgb
    .slice(0, 3)
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase()}`;
}

/** Adjusts a hex color for readability on a light theme (4.5:1 against white); keeps dark-theme colors verbatim. */
function themeReadyHex(hex, light) {
  if (!light) return hex;
  const rgb = hexToRgb(hex);
  if (!rgb || contrastRatio(rgb, [255, 255, 255]) >= 4.5) return hex;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    const candidate = rgb.map((v) => Math.round(v * (1 - mid)));
    if (contrastRatio(candidate, [255, 255, 255]) >= 4.5) hi = mid;
    else lo = mid;
  }
  return rgbHex(rgb.map((v) => Math.round(v * (1 - hi))));
}

/** The label color the theme copy carries: label.color when it is a color other than the default, else none. */
function chosenLabelColor(settings) {
  const color = settings?.label?.color;
  return typeof color === "string" && HEX.test(color) && color.toUpperCase() !== DEFAULT_LABEL_COLOR.toUpperCase()
    ? color
    : undefined;
}

/** The activity colors the theme copy carries, or none when there are none or they are not valid. */
function chosenActivityColors(settings) {
  const colors = settings?.activityColors;
  return colors && Object.keys(colors).length && !validateActivityColors(colors).length ? colors : undefined;
}

/** Whether the settings need the theme copies: activity colors, or a label color other than the default. */
export function needsUserTheme(settings) {
  return Boolean(chosenActivityColors(settings) || chosenLabelColor(settings));
}

/**
 * The theme file's text: the package theme with each activity color added to its vars as activity.<name>, and the
 * label color, when given, as its `label` var.
 * @param {any} theme @param {Record<string, string>} [activityColors] @param {string} [labelColor]
 */
export function userThemeText(theme, activityColors = {}, labelColor = undefined) {
  const light = theme?.appearance === "light";
  const vars = { ...theme.vars };
  for (const [name, color] of Object.entries(activityColors)) vars[`activity.${name}`] = themeReadyHex(color, light);
  const label = hexToRgb(labelColor);
  if (label) {
    const surface = { light, text: hexToRgb(vars.text), muted: hexToRgb(vars.muted) };
    vars.label = rgbHex(legible(label, 4.5, surface));
  }
  return `${JSON.stringify({ ...theme, vars }, null, 2)}\n`;
}

/** The theme file's text for these settings and theme name (defaults to Midnight). */
export function userThemeTextFor(settings, name = THEME_NAME) {
  return userThemeText(packageTheme(name), chosenActivityColors(settings) ?? {}, chosenLabelColor(settings));
}

/** All user theme paths owned by setup according to the install record. */
export function ownedUserThemes(record) {
  if (!record || typeof record !== "object") return [];
  const paths = new Set();
  if (typeof record.userTheme === "string") paths.add(record.userTheme);
  if (Array.isArray(record.userThemes)) {
    for (const p of record.userThemes) if (typeof p === "string") paths.add(p);
  }
  return [...paths];
}

/** Whether this package's install record says setup wrote the theme file at `path`. */
export function ownsUserTheme(record, path) {
  return ownedUserThemes(record).includes(path);
}

function readRecord(env) {
  try {
    return JSON.parse(readFileSync(recordPath(env), "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Brings each owned theme file up to date when setup wrote it and the settings still need it. Writes only when the
 * text differs, and never touches a file setup did not write. Returns "updated", "current" or "skipped".
 * @param {any} settings pi-midnight.json's settings
 */
export function refreshUserTheme(settings, env = process.env) {
  if (!needsUserTheme(settings)) return "skipped";
  const record = readRecord(env);
  let anyOwned = false;
  let anyUpdated = false;
  for (const { name, path } of userThemePaths(env)) {
    if (!ownsUserTheme(record, path)) continue;
    anyOwned = true;
    const text = userThemeTextFor(settings, name);
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) {
      writeTextAtomic(path, text);
      anyUpdated = true;
    }
  }
  if (!anyOwned) return "skipped";
  return anyUpdated ? "updated" : "current";
}

/** The file a path leads to through its links, also when that file is not there yet. */
export function linkedPath(path) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return path;
  try {
    return realpathSync(path);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
    return linkedPath(resolve(realpathSync(dirname(path)), readlinkSync(path)));
  }
}

/** Replaces a file in one step. A link, as in a dotfiles folder, stays a link, and the file keeps its mode. */
export function writeTextAtomic(path, text) {
  const target = linkedPath(path);
  const mode = statSync(target, { throwIfNoEntry: false })?.mode;
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}`;
  try {
    // The file gets its mode after the text, so a private file is never readable by others in between.
    writeFileSync(tmp, "", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    writeFileSync(tmp, text);
    chmodSync(tmp, mode === undefined ? 0o666 & ~process.umask() : mode & 0o777);
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** Resolve aliases such as /var and /private/var, keeping missing paths comparable. */
export function canonicalPath(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** A checkout takes precedence over an npm fallback. Versions and filters do not change npm identity. */
export function packageRegistration(packages, repo, env = process.env) {
  const root = canonicalPath(repo);
  let npm;
  if (Array.isArray(packages)) {
    for (const [index, entry] of packages.entries()) {
      const source = typeof entry === "string" ? entry : entry?.source;
      if (typeof source !== "string") continue;
      if (source.startsWith("npm:")) {
        if (/^npm:pi-midnight(?:@.+)?$/.test(source))
          npm ??= { index, root: join(agentDir(env), "npm", "node_modules", "pi-midnight"), npm: source };
      } else if (canonicalPath(resolve(agentDir(env), source)) === root) {
        return { index, root, npm: undefined };
      }
    }
  }
  return npm ?? { index: -1, root, npm: undefined };
}

export function packageEntryIndex(packages, repo, env = process.env) {
  return packageRegistration(packages, repo, env).index;
}

/** Whether this package's entry keeps Pi from loading the package's own themes. */
export function themesFiltered(packages, repo, env = process.env) {
  const entry = packages?.[packageEntryIndex(packages, repo, env)];
  return Boolean(entry && typeof entry === "object" && Array.isArray(entry.themes) && entry.themes.length === 0);
}
