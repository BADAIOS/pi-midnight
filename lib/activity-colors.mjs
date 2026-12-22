// Activity colors: each kind of activity in the terminal (file tools, skills, other tools, a package's cards)
// can have its own label color. A theme names them in its vars as "activity.<key>", where <key> is a short name
// for this package's own cards, or a package's npm name for that package's cards. Pi accepts any name in a
// theme's vars and keeps the theme file's path on the theme, so a package reads the color from there.
// docs/for-package-authors.md has a copy of this function for other packages.

import { readFileSync, statSync } from "node:fs";
import { parseColor } from "@earendil-works/pi-tui";

/** Theme file path → its vars and the file's modification time when they were read. */
const cache = new Map();

/**
 * The active theme's color for an activity, or undefined when the theme names none: a built-in theme, a theme
 * without that var, or a file that cannot be read. The caller chooses the fallback.
 *
 * Pi passes renderers a theme object that stays the same across theme changes, so the vars are cached by the
 * theme file's path and read again when that file changes.
 * @param {{ sourcePath?: string } | undefined} theme
 * @param {string} key
 */
export function activityColor(theme, key) {
  return themeVar(theme, `activity.${key}`);
}

/**
 * Any named color in the active theme file's vars, such as Midnight's "textStrong", or undefined when the theme
 * names none. Cached as activityColor is.
 * @param {{ sourcePath?: string } | undefined} theme
 * @param {string} name
 */
export function themeVar(theme, name) {
  const path = theme?.sourcePath;
  if (!path) return undefined;
  let mtime = -1;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    // An unreadable file gives no colors.
  }
  let entry = cache.get(path);
  if (!entry || entry.mtime !== mtime) {
    let vars = {};
    try {
      vars = JSON.parse(readFileSync(path, "utf8")).vars ?? {};
    } catch {
      vars = {};
    }
    entry = { mtime, vars };
    cache.set(path, entry);
  }
  const vars = entry.vars;
  let value = vars[name];
  // A value may name another var, as anywhere in a theme.
  for (let i = 0; i < 8 && typeof value === "string" && Object.hasOwn(vars, value); i++) value = vars[value];
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  try {
    return parseColor(value) ?? undefined;
  } catch {
    return undefined;
  }
}
