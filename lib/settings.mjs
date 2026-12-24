// The person's choices for the label and the status line, kept as pi-midnight.json in Pi's agent folder.

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { hexToRgb } from "./colors.mjs";

export const SETTINGS_SCHEMA = "pi-midnight.settings.v1";
export const DEFAULT_LABEL_COLOR = "#FFB347";
export const DEFAULT_THEME = "Midnight";
export const THEMES = Object.freeze(["Midnight", "Zenith"]);
export const SETTINGS_FILE = "pi-midnight.json";

/**
 * The words setup ends with after a successful install. The usage order is the reader's: the Codex program first, so
 * Pi's regular OpenAI sign-in is enough with it. Pi's OpenAI Codex sign-in also works on its own.
 */
export const SETUP_DONE = Object.freeze([
  "Done. Start Pi, or run /reload in a running Pi.",
  'For ChatGPT usage on the model line, Pi\'s regular "OpenAI" sign-in is enough when the Codex command-line program is installed and signed in.',
  "Without the program, use /login openai-codex in Pi for both chat and usage figures.",
]);

function expandHome(path, home = homedir()) {
  if (path === "~") return home;
  if (path.startsWith("~/")) return join(home, path.slice(2));
  return path;
}

/** Pi's agent folder: PI_CODING_AGENT_DIR when set, otherwise ~/.pi/agent. */
export function agentDir(env = process.env) {
  const configured = env.PI_CODING_AGENT_DIR;
  return configured ? resolve(expandHome(configured)) : join(homedir(), ".pi", "agent");
}

export function settingsPath(env = process.env) {
  return join(agentDir(env), SETTINGS_FILE);
}

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const HEX = /^#[0-9a-fA-F]{6}$/;

/** Problems with an activityColors value, as readable strings. Empty means valid. */
export function validateActivityColors(value) {
  if (value === undefined) return [];
  if (!value || typeof value !== "object" || Array.isArray(value))
    return ["activityColors must map package names to colors"];
  const problems = [];
  for (const [name, color] of Object.entries(value)) {
    if (!NPM_NAME.test(name)) problems.push(`activityColors: "${name}" is not a package name`);
    if (typeof color !== "string" || !HEX.test(color)) problems.push(`activityColors.${name} must look like #168a7a`);
  }
  return problems;
}

/** Problems with a settings object, as readable strings. Empty means valid. */
export function validateSettings(value) {
  const problems = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["settings must be a JSON object"];
  if (value.theme !== undefined && (typeof value.theme !== "string" || !THEMES.includes(value.theme)))
    problems.push(`theme must be ${THEMES.map((t) => `"${t}"`).join(" or ")}`);
  const label = value.label ?? {};
  if (typeof label !== "object" || Array.isArray(label)) problems.push("label must be an object");
  if (label.text !== undefined && (typeof label.text !== "string" || !label.text.trim()))
    problems.push("label.text must be non-empty text");
  if (label.color !== undefined && !hexToRgb(label.color)) problems.push("label.color must look like #FF0033");
  const folders = value.folders ?? [];
  if (!Array.isArray(folders)) problems.push("folders must be a list");
  else
    folders.forEach((folder, i) => {
      if (!folder || typeof folder.path !== "string" || !folder.path.trim())
        problems.push(`folders[${i}].path is missing`);
      if (!folder || typeof folder.text !== "string" || !folder.text.trim())
        problems.push(`folders[${i}].text is missing`);
      if (!folder || !hexToRgb(folder.color)) problems.push(`folders[${i}].color must look like #3B68B8`);
    });
  const keep = value.keepStatusColors ?? [];
  if (!Array.isArray(keep) || keep.some((k) => typeof k !== "string"))
    problems.push("keepStatusColors must be a list of names");
  const tools = value.keepToolDisplays ?? [];
  if (!Array.isArray(tools) || tools.some((t) => typeof t !== "string" || !t.trim()))
    problems.push("keepToolDisplays must be a list of tool names");
  problems.push(...validateActivityColors(value.activityColors));
  if (value.localProviders !== undefined) {
    if (!value.localProviders || typeof value.localProviders !== "object" || Array.isArray(value.localProviders)) {
      problems.push("localProviders must map provider ids to true or false");
    } else {
      for (const [provider, flag] of Object.entries(value.localProviders)) {
        if (!provider.trim()) problems.push("localProviders keys must be non-empty provider ids");
        if (typeof flag !== "boolean") problems.push(`localProviders.${provider} must be true or false`);
      }
    }
  }
  const file = value.codexUsageFile;
  if (
    file !== undefined &&
    file !== false &&
    !(typeof file === "string" && (file.startsWith("/") || file.startsWith("~/")))
  )
    problems.push("codexUsageFile must be an absolute path, a path starting with ~/, or false");
  const minutes = value.usageRefreshMinutes;
  if (minutes !== undefined && !(Number.isInteger(minutes) && minutes >= 0))
    problems.push("usageRefreshMinutes must be a whole number of minutes, or 0 for no scheduled refresh");
  return problems;
}

/**
 * Reads pi-midnight.json. A missing file gives the defaults. An unreadable or invalid file gives the
 * defaults and the problems, so the status line still draws and the caller can report the problems. One setting holds
 * beside a problem: a usage file that is turned off is never written.
 */
export function loadSettings(env = process.env) {
  const path = settingsPath(env);
  if (!existsSync(path)) return { settings: {}, path, found: false, problems: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    const problems = validateSettings(parsed);
    const usable = parsed?.codexUsageFile === false ? { codexUsageFile: false } : {};
    return { settings: problems.length ? usable : parsed, path, found: true, problems };
  } catch (error) {
    return {
      settings: {},
      path,
      found: true,
      problems: [`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

/** The theme selected in settings, or the default Midnight theme. */
export function resolveTheme(settings = {}) {
  return typeof settings?.theme === "string" && THEMES.includes(settings.theme) ? settings.theme : DEFAULT_THEME;
}

/** The login name exactly as the system reports it. */
export function loginName() {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER || "user";
  }
}

/**
 * The label and color for a working folder. The most specific matching folder rule wins. Otherwise
 * it is the default label in the default color, which are the login name and amber unless set.
 */
export function resolveLabel(cwd, settings = {}, { home = homedir(), username = loginName() } = {}) {
  const here = resolve(cwd || home);
  let best;
  for (const folder of settings.folders ?? []) {
    const root = resolve(expandHome(folder.path, home));
    if (here === root || here.startsWith(root.endsWith(sep) ? root : root + sep)) {
      if (!best || root.length > best.root.length) best = { root, folder };
    }
  }
  if (best) return { text: best.folder.text, rgb: hexToRgb(best.folder.color) };
  const text = settings.label?.text?.trim() || username;
  const rgb = hexToRgb(settings.label?.color) ?? hexToRgb(DEFAULT_LABEL_COLOR);
  return { text, rgb };
}

/** The git repository's folder name when inside one, otherwise the working folder's name. */
export function folderName(cwd) {
  let dir = resolve(cwd || homedir());
  for (;;) {
    const marker = join(dir, ".git");
    try {
      if (existsSync(marker) && (statSync(marker).isDirectory() || statSync(marker).isFile())) return basename(dir);
    } catch {
      // The .git marker cannot be read, so keep looking in the parent folders.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return basename(resolve(cwd || homedir())) || "/";
}
