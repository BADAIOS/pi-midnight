#!/usr/bin/env node
// Install, check, reconfigure, or uninstall this package for Pi. Safe to run more than once.
//
//   script/setup                  install, asking which color theme to use when no settings exist
//   script/setup --check          change nothing, and report what is missing
//   script/setup --reconfigure    ask the theme and label questions again
//   script/setup --answers FILE   take the answers from a JSON file instead of asking
//   script/setup --uninstall      remove what setup installed (add --keep-settings to keep pi-midnight.json)
//   script/setup --restore-vscode put back the VS Code settings setup changed, and leave the rest installed
//   script/setup --restore-pi-theme put back Pi's theme setting as it was before setup chose a theme
//
// In Pi's settings file (settings.json in Pi's agent folder) setup changes only the value of the "theme" key (adding
// the key when it is absent) and this package's entry in the package list, each as a text edit at that key.
// --restore-pi-theme and uninstall put "theme" back to its earlier value, or remove it when there was none. Pi's
// own pi install and pi remove rewrite the whole file in Pi's format; that is Pi's doing, not setup's.
//
// Setup also offers VS Code settings that match the theme: terminal colors, the JetBrains Mono font, terminal box
// drawing (when GPU acceleration or custom glyphs are disabled), window colors, and the terminal tab title. It asks
// first, changes only those settings, and --restore-vscode or --uninstall puts back what it changed.
//
// Every change outside this package's own settings file (pi-midnight.json, which uninstall removes) is recorded in
// pi-midnight.install.json before it is made, so an interrupted setup can still be undone. Uninstall keeps that record, and exits nonzero, until everything in it has been put back.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { codexUsageFilePath } from "../lib/codex-usage-file.mjs";
import {
  agentDir,
  DEFAULT_LABEL_COLOR,
  DEFAULT_THEME,
  loadSettings,
  loginName,
  resolveTheme,
  SETTINGS_SCHEMA,
  SETUP_DONE,
  settingsPath,
  THEMES,
  validateSettings,
} from "../lib/settings.mjs";
import { findCodexProgram } from "../lib/subscription-usage-reader.mjs";
import {
  DEFAULT_REFRESH_MINUTES,
  installUsageRefreshJob,
  removeUsageRefreshJob,
  usageRefreshJob,
  usageRefreshJobState,
  usageRefreshMinutes,
} from "../lib/usage-refresh-job.mjs";
import {
  canonicalPath,
  recordPath as installRecordPath,
  needsUserTheme,
  ownedUserThemes,
  ownsUserTheme,
  PACKAGE_THEMES,
  packageEntryIndex,
  packageRegistration,
  themesFiltered,
  userThemePath,
  userThemePaths,
  userThemeTextFor,
  writeTextAtomic,
} from "../lib/user-theme.mjs";

// lib/vscode.mjs needs setup's one dependency (jsonc-parser). --check runs without it and says so.
const vs = await import("../lib/vscode.mjs").catch(() => undefined);
// The same dependency edits Pi's settings file one key at a time (lib/pi-settings.mjs).
const ps = await import("../lib/pi-settings.mjs").catch(() => undefined);
const errorText = (/** @type {unknown} */ error) => (error instanceof Error ? error.message : String(error));
// The VS Code helpers. Install stops before any step that needs them when they could not be loaded.
function vscodeHelpers() {
  if (!vs) throw new Error(DEPENDENCY_MISSING);
  return vs;
}
const FONT_CASK = "font-jetbrains-mono";
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const setupMessages = JSON.parse(readFileSync(join(repo, "lib/messages.json"), "utf8"));
const DEPENDENCY_MISSING = existsSync(join(repo, "package-lock.json"))
  ? setupMessages.missingCloneDependency
  : setupMessages.missingPackedDependency;
const THEME_NAME = DEFAULT_THEME;
const MIN_PI = [1, 5, 0];
const MIN_NODE = 20;
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const answersAt = args.indexOf("--answers");
const answersFile = answersAt >= 0 ? args[answersAt + 1] : undefined;
const mode = has("--check")
  ? "check"
  : has("--uninstall")
    ? "uninstall"
    : has("--restore-vscode")
      ? "restore-vscode"
      : has("--restore-pi-theme")
        ? "restore-pi-theme"
        : "install";
const interactive = process.stdin.isTTY && process.stdout.isTTY;
const recordPath = installRecordPath();
const piSettingsPath = join(agentDir(), "settings.json");

const COLOR_CHOICES = [
  ["amber", "#FFB347"],
  ["red", "#FF0033"],
  ["green", "#3DD68C"],
  ["blue", "#3B82F6"],
  ["purple", "#A855F7"],
  ["gray", "#6B7480"],
];

function resolvedAccent(settings) {
  const color = settings?.label?.color;
  return typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color.trim())
    ? color.trim().toUpperCase()
    : DEFAULT_LABEL_COLOR;
}

function accentName(color) {
  const normalized = resolvedAccent({ label: { color } });
  return COLOR_CHOICES.find(([, hex]) => hex.toUpperCase() === normalized)?.[0] ?? normalized;
}

function say(line = "") {
  process.stdout.write(`${line}\n`);
}

// Text in a 24-bit color, so each color choice and the preview show as they will look in Pi.
function paint(hex, text, bold = false) {
  const n = Number.parseInt(hex.slice(1), 16);
  const rgb = `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
  return `\x1b[${bold ? "1;" : ""}38;2;${rgb}m${text}\x1b[0m`;
}

// What the start of Pi's status line will look like with this label.
function preview(text, color, folder = "my-project") {
  return `    ${paint(color, text, true)}  ${paint("#FFB347", folder)} on ${paint("#FF6A2B", "* main", true)}`;
}

function writeJsonAtomic(path, value) {
  writeTextAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

// Reads a JSON object. A missing file gives `fallback`. A file that exists but cannot be read or parsed
// stops setup before it writes anything, so an unreadable settings file is never replaced. A leading
// byte-order mark is accepted, as Pi accepts it.
class UnreadableFile extends Error {}
function readObject(path, fallback) {
  if (!existsSync(path)) return fallback;
  // The install record is the only list of what to undo, so moving it away would lose that list.
  const repair = path === recordPath ? "Repair the JSON in the file" : "Fix or move the file";
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new UnreadableFile(
      `${path} exists but is not valid JSON (${errorText(error)}). Setup changed nothing. ${repair}, then run setup again.`,
    );
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new UnreadableFile(
      `${path} does not hold a JSON object. Setup changed nothing. ${repair}, then run setup again.`,
    );
  if (path === recordPath && vs) {
    for (const [file, target] of Object.entries(value.vscodeTargets ?? {})) {
      if (!target?.pending) continue;
      const { pending } = target;
      if (vs.readSettingsText(file) === pending.written) value.vscodeTargets[file] = pending.next;
      else delete target.pending;
    }
  }
  return value;
}

function readJson(path, fallback) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

function versionAtLeast(text, min) {
  const parts = String(text).match(/(\d+)\.(\d+)\.(\d+)/);
  if (!parts) return false;
  const v = parts.slice(1).map(Number);
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i];
  return true;
}

function pi(...piArgs) {
  return spawnSync("pi", piArgs, { encoding: "utf8", env: process.env });
}

function prerequisites() {
  const problems = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < MIN_NODE) problems.push(`Node ${MIN_NODE} or later is needed (found ${process.versions.node}).`);
  const version = pi("--version");
  if (version.status !== 0) problems.push("Pi is not on PATH. Install Pi 1.5.0 or later first: https://pi.dev");
  else if (!versionAtLeast(version.stdout, MIN_PI))
    problems.push(`Pi 1.5.0 or later is needed (found ${version.stdout.trim()}).`);
  return problems;
}

function gitAvailable() {
  return spawnSync("git", ["--version"]).status === 0;
}

// User settings identify the source. Pi lists its installed path separately when it exists.
// A project-only install is not a user registration, even if its path matches.
function registration() {
  return packageRegistration(readJson(piSettingsPath, {}).packages, repo);
}

function listed() {
  const list = pi("list");
  const { index, root, npm } = registration();
  const ok = list.status === 0;
  const path = canonicalPath(root);
  const theme =
    ok &&
    index >= 0 &&
    stripVTControlCharacters(list.stdout)
      .split("\n")
      .map((line) => line.trim())
      .some((line) => isAbsolute(line) && canonicalPath(line) === path);
  return { ok, theme, npm };
}

// For tests only. PI_MIDNIGHT_TEST_STOP_AFTER names a change after which setup stops as if killed. The
// tests use it to show that an interrupted setup is still undone.
function testStop(step) {
  if (process.env.PI_MIDNIGHT_TEST_STOP_AFTER === step) process.exit(137);
}

function piTheme() {
  return readObject(piSettingsPath, {}).theme;
}

// Pi's settings file as text, or null when it does not exist.
function readPiText() {
  return existsSync(piSettingsPath) ? readFileSync(piSettingsPath, "utf8") : null;
}

// Sets one key of Pi's settings file, or removes it when `value` is undefined, as a text edit at that key. Setup's
// own edits leave the rest of the file as it was. An unreadable file stops the edit before anything is written.
function editPiSettings(path, value) {
  if (!ps) throw new Error(DEPENDENCY_MISSING);
  readObject(piSettingsPath, {});
  writeTextAtomic(piSettingsPath, ps.setKey(readPiText() ?? "{}\n", path, value));
}

// Replaces or removes one key of Pi's settings file using strict raw JSON text, preserving exact spelling and spacing.
function editPiSettingsRaw(path, raw) {
  if (!ps) throw new Error(DEPENDENCY_MISSING);
  readObject(piSettingsPath, {});
  writeTextAtomic(piSettingsPath, ps.setRawKey(readPiText() ?? "{}\n", path, raw));
}

// Reads the exact raw JSON text of a value in Pi's settings file, or undefined when absent.
function readPiRaw(path) {
  if (!ps) throw new Error(DEPENDENCY_MISSING);
  const text = readPiText();
  return text === null ? undefined : ps.getRawValue(text, path);
}

const RESTORE_THEME_LINE = "Run script/setup --restore-pi-theme to put it back.";
const themeWords = (theme) => (theme === undefined || theme === null ? "not set" : `"${theme}"`);

// Selects Midnight or Zenith: only the value of "theme" changes, or the key is added when it is absent.
function setPiTheme(name) {
  const was = piTheme();
  editPiSettings(["theme"], name);
  say(`Set "theme" to "${name}" in ${piSettingsPath} (it was ${themeWords(was)}). ${RESTORE_THEME_LINE}`);
}

// Puts "theme" back to the value it had before setup chose this package's theme, or removes the key when there was
// none. A settings file setup created goes again when nothing but an empty package list is left in it.
function putThemeBack(record) {
  editPiSettings(["theme"], record.previousTheme === null ? undefined : record.previousTheme);
  say(`Put "theme" back to ${themeWords(record.previousTheme)} in ${piSettingsPath}.`);
  delete record.previousTheme;
  delete record.chosenTheme;
}
function removeCreatedSettings(record) {
  if (!record.piSettingsCreated) return;
  const left = readObject(piSettingsPath, {});
  const keys = Object.keys(left);
  const empty = keys.every((k) => k === "packages" && Array.isArray(left.packages) && !left.packages.length);
  if (existsSync(piSettingsPath) && empty) {
    rmSync(piSettingsPath, { force: true });
    say(`Removed ${piSettingsPath}, which setup had created.`);
  }
  delete record.piSettingsCreated;
}

// --restore-pi-theme: only the theme goes back; the package stays installed.
function restorePiTheme() {
  if (!ps) {
    say(`stop: ${DEPENDENCY_MISSING}`);
    return false;
  }
  const record = readObject(recordPath, {});
  const active = piTheme();
  const chosen = record.chosenTheme ?? THEME_NAME;
  if (!("previousTheme" in record) || (active !== chosen && !PACKAGE_THEMES.includes(active))) {
    say(`Setup has not set "theme" in ${piSettingsPath}, or it is no longer "${chosen}", so nothing changed.`);
    return true;
  }
  putThemeBack(record);
  writeJsonAtomic(recordPath, record);
  say("The package stays installed. Pi's own commands, such as pi install and pi remove, write this file in Pi's");
  say("own format, so its layout can differ from yours after them.");
  return true;
}

// ---- VS Code terminal colors, font and window colors (recommended, never forced)

// Each group's name in the answers file, and how setup names it in a sentence.
const ANSWER_KEY = { colors: "terminalColors", font: "font", glyphs: "glyphs", window: "window", tabTitle: "tabTitle" };
const GROUP_NAME = {
  colors: "the terminal colors",
  font: "the terminal font",
  glyphs: "the terminal box drawing",
  window: "the window colors",
  tabTitle: "the terminal tab title",
};
const settingsCount = (n) => `${n} VS Code ${n === 1 ? "setting" : "settings"}`;
const RESTORE_LINE = "Run script/setup --restore-vscode to put your previous VS Code settings back.";
/** A line from lib/messages.json with its {name} fields filled in. */
const message = (key, fields = {}) =>
  setupMessages[key].replace(/\{(\w+)\}/g, (all, name) => (name in fields ? String(fields[name]) : all));

const refreshInterval = (minutes) =>
  minutes === 1 ? setupMessages.refreshEveryMinute : message("refreshEveryMinutes", { minutes });

function fontNotice(status) {
  if (status === "unregistered") return setupMessages.fontUnregistered;
  if (status === "unknown") return setupMessages.fontCheckUnavailable;
  return undefined;
}
// The keys of one group that setup changed and recorded, in a target's undo record.
const appliedKeys = (target, group) => Object.keys(target?.previous ?? {}).filter((k) => vs?.groupOf(k) === group);

function validateVscodeAnswers(value) {
  if (value === undefined) return [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["vscode must be an object"];
  const problems = [];
  for (const key of Object.keys(value))
    if (!["terminalColors", "font", "glyphs", "window", "tabTitle"].includes(key))
      problems.push(`vscode.${key} is not a known setting`);
    else if (typeof value[key] !== "boolean") problems.push(`vscode.${key} must be true or false`);
  return problems;
}

/**
 * VS Code's settings file and which recommended settings differ there, or why it could not be read.
 *
 * @returns {{ path: string, colors: string[], font: string[], glyphs: string[], window: string[], tabTitle: string[], error?: undefined } | { path: string, error: string, colors?: undefined, font?: undefined, glyphs?: undefined, window?: undefined, tabTitle?: undefined }}
 */
function vscodeStatus(theme = DEFAULT_THEME, targets = {}, accent = DEFAULT_LABEL_COLOR) {
  if (!vs) return { path: "", error: DEPENDENCY_MISSING };
  const path = vs.vscodeSettingsPath();
  try {
    const text = vs.readSettingsText(path);
    return {
      path,
      colors: vs.differing(text, "colors", theme, targets[path], accent),
      font: vs.differing(text, "font"),
      glyphs: vs.differing(text, "glyphs"),
      window: vs.differing(text, "window", theme, targets[path], accent),
      tabTitle: vs.differing(text, "tabTitle"),
    };
  } catch (error) {
    return { path, error: errorText(error) };
  }
}

// Installs the font with Homebrew. The record says so first, so uninstall removes only a font setup installed.
function installFont(record) {
  const { FONT_NAME, fontStatus } = vscodeHelpers();
  if (process.platform !== "darwin" || brew(["--version"]).status !== 0) {
    say(
      `  ${FONT_NAME} is not installed and Homebrew is not available here. Install it from https://www.jetbrains.com/lp/mono/, then run setup again.`,
    );
    return false;
  }
  // A cask Homebrew already has is the person's, even when its files are not in this account's font folders
  // (another home folder, or another install location). Setup installs nothing and records nothing. Nor does it
  // when Homebrew cannot say: an unknown answer is never read as "absent".
  const before = caskState();
  if (before.state === "unknown") {
    say(`  Homebrew could not be asked whether it has ${FONT_NAME} (${before.reason}), so setup installed nothing.`);
    return false;
  }
  if (before.state === "present") {
    say(
      `  Homebrew already has ${FONT_NAME} (${FONT_CASK}), but it is not in this account's font folders, so setup installed nothing. Add it to this account with Font Book, or install it from https://www.jetbrains.com/lp/mono/, then run setup again.`,
    );
    return false;
  }
  say(`  Installing ${FONT_NAME} with Homebrew (brew install --cask ${FONT_CASK})...`);
  // Recorded first, so an interrupted install is still undone: the cask was absent when setup started.
  record.fontInstallPending = FONT_CASK;
  writeJsonAtomic(recordPath, record);
  const result = brew(["install", "--cask", FONT_CASK], { stdio: "inherit" });
  // The cask is setup's only when it was absent before and is present now, whatever Homebrew's exit status. When
  // Homebrew cannot say, the pending record stays, so uninstall asks again before it removes anything.
  const after = caskState();
  const added = after.state === "present";
  if (after.state !== "unknown") delete record.fontInstallPending;
  if (added) record.fontCaskAddedBySetup = FONT_CASK;
  writeJsonAtomic(recordPath, record);
  if (after.state === "unknown")
    say(
      `  Homebrew could not be asked whether the install added ${FONT_NAME} (${after.reason}). Uninstall will ask again.`,
    );
  const present = fontStatus() === "available";
  if (present && result.status !== 0)
    say(`  Homebrew reported a failure, but ${FONT_NAME} is installed.${added ? " Uninstall will remove it." : ""}`);
  return present;
}

// Runs brew with its output in one form, whatever the caller's environment. Homebrew 7 colors its "Error:" label
// when HOMEBREW_COLOR is set (utils/tty.rb, color?), unless HOMEBREW_NO_COLOR or NO_COLOR is set (env_config.rb),
// and prints errors as "::error::…" annotations when GITHUB_ACTIONS is set (utils/github/actions.rb, onoe in
// utils/output.rb). So those two switches are removed, both "no color" switches are set, and the locale is C.
/** @param {string[]} args @param {import("node:child_process").SpawnSyncOptions} [options] */
function brew(args, options = {}) {
  const { HOMEBREW_COLOR: _color, GITHUB_ACTIONS: _actions, ...env } = process.env;
  return spawnSync("brew", args, {
    ...options,
    env: { ...env, NO_COLOR: "1", HOMEBREW_NO_COLOR: "1", LC_ALL: "C", LANG: "C" },
  });
}

// Whether Homebrew has the font's cask: "present" when `brew list --cask` exits 0; "absent" only when it exits 1
// and its error output, with terminal codes removed, says "Cask 'font-jetbrains-mono' is not installed." (with
// "Error: " or "::error::" before it); "unknown" for anything else: brew missing or not runnable, a signal, an
// empty or other error, or the same words about another cask. Unknown never counts as absent: setup then installs
// nothing, and uninstall keeps what it would undo and exits with an error, so the person can run it again once
// Homebrew answers.
/** @returns {{ state: "present" | "absent" | "unknown", reason?: string }} */
function caskState() {
  const result = brew(["list", "--cask", FONT_CASK], { encoding: "utf8" });
  if (result.error) return { state: "unknown", reason: result.error.message };
  if (result.status === 0) return { state: "present" };
  const stderr = stripVTControlCharacters(String(result.stderr ?? ""));
  if (result.status === 1 && stderr.includes(`Cask '${FONT_CASK}' is not installed.`)) return { state: "absent" };
  const line =
    stderr.trim().split("\n")[0] ||
    String(result.stdout ?? "")
      .trim()
      .split("\n")[0];
  return {
    state: "unknown",
    reason: line || (result.signal ? `stopped by ${result.signal}` : `exit status ${result.status}`),
  };
}

async function askYes(question, fallback = true) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim();
    return answer === "" ? fallback : /^y/i.test(answer);
  } finally {
    rl.close();
  }
}

// Whether setup asks about a group: there is a terminal to ask in, no answer was given, and either the group's
// settings differ or --reconfigure is set and setup changed them before (so the person can say no and get their
// own values back). A group declined before is skipped unless --reconfigure is set.
function asks(group, status, saved, answers) {
  if (answers?.[ANSWER_KEY[group]] !== undefined) return false;
  const reconfigure = has("--reconfigure");
  if (status[group].length === 0 && !(reconfigure && appliedKeys(saved, group).length)) return false;
  return reconfigure || !saved.declined?.includes(group);
}

// The VS Code questions setup is about to ask.
function vscodeQuestions(record, answers, theme = DEFAULT_THEME, accent = DEFAULT_LABEL_COLOR) {
  if (!interactive || !vs || (!vs.vscodePresent() && answers === undefined)) return [];
  const status = vscodeStatus(theme, record.vscodeTargets, accent);
  if (status.error !== undefined) return [];
  const saved = record.vscodeTargets[status.path] ?? {};
  return vs.GROUPS.filter((group) => asks(group, status, saved, answers));
}

const COUNT_WORDS = ["no", "one", "two", "three", "four", "five"];
const questionCount = (n, about) => `${COUNT_WORDS[n] ?? n} ${n === 1 ? "question" : "questions"} about ${about}`;

// The explanation and question for one group. Each says it edits VS Code's settings, which ones, and how to undo.
async function askGroup(group, status, already, theme, accent = DEFAULT_LABEL_COLOR) {
  const { FONT_NAME, fontStatus } = vscodeHelpers();
  const n = status[group].length;
  const undo = () => {
    if (already)
      say(`Setup changed ${settingsCount(already)} here before. Answer no to put back the values you had before.`);
    say("To undo it later, run script/setup --restore-vscode. It puts back the values you had before.");
  };
  say("");
  const light = theme === "Zenith";
  const shade = light ? "white" : "black";
  if (n === 0 && (group === "colors" || group === "window")) {
    const terminal = group === "colors";
    say(message(terminal ? "terminalColorsMatch" : "windowColorsMatch", { theme }));
    undo();
    return askYes(message(terminal ? "keepTerminalColors" : "keepWindowColors", { path: status.path }), terminal);
  }
  if (group === "colors") {
    say(message("terminalPalette", { theme, shade, count: settingsCount(n) }));
    undo();
    return askYes(message("terminalQuestion", { path: status.path }));
  }
  if (group === "font") {
    say(`The theme looks best in the ${FONT_NAME} font, a free font made for code.`);
    const availability = fontStatus();
    const notice = fontNotice(availability);
    if (notice) say(notice);
    if (availability === "missing") {
      const canInstall = process.platform === "darwin" && brew(["--version"]).status === 0;
      say(
        canInstall
          ? "It isn't installed yet. Setup can install it with Homebrew."
          : "It isn't installed yet. Install it from https://www.jetbrains.com/lp/mono/, then run setup again.",
      );
    }
    say("Setup can change one VS Code setting, terminal.integrated.fontFamily. Nothing else in VS Code changes.");
    undo();
    return askYes(
      `Change your VS Code settings so the terminal uses ${FONT_NAME}? This edits ${status.path}. (Y/n, Enter for yes): `,
    );
  }
  if (group === "glyphs") {
    if (n === 0) {
      say(setupMessages.glyphsMatch);
      undo();
      return askYes(message("keepGlyphs", { path: status.path }), true);
    }
    const { GLYPH_SETTINGS, parseSettings, readSettingsText } = vscodeHelpers();
    const settings = parseSettings(readSettingsText(status.path));
    const current = status.glyphs.map((key) => `${key}: ${JSON.stringify(settings[key])}`).join(", ");
    const changes = status.glyphs.map((key) => `${key} to ${JSON.stringify(GLYPH_SETTINGS[key])}`).join(", ");
    say(setupMessages.glyphsExplain);
    say(message("glyphsCurrent", { path: status.path, current }));
    say(message("glyphsChanges", { count: settingsCount(n), changes }));
    undo();
    return askYes(message("glyphsQuestion", { path: status.path }), false);
  }
  if (group === "tabTitle") {
    const { parseSettings, readSettingsText } = vscodeHelpers();
    const settings = parseSettings(readSettingsText(status.path));
    const current = Object.hasOwn(settings, "terminal.integrated.tabs.title")
      ? JSON.stringify(settings["terminal.integrated.tabs.title"])
      : setupMessages.tabTitleNotSet;
    say(setupMessages.tabTitleExplain);
    say(message("tabTitleCurrent", { path: status.path, current }));
    undo();
    return askYes(message("tabTitleQuestion", { path: status.path }), false);
  }
  say(message(light ? "windowLight" : "windowDark", { accent: accentName(accent) }));
  say(message("windowChanges", { count: settingsCount(n) }));
  undo();
  return askYes(message("windowQuestion", { theme, path: status.path }), false);
}

// Decides, asks, or reads the answers, records what will change, and then applies it. A no for a group setup
// changed before puts that group's settings back.
async function vscodeStep(record, answers, theme = DEFAULT_THEME, accent = DEFAULT_LABEL_COLOR) {
  const { GROUPS, LEGACY_VSCODE_ACCENT, applyGroup, fontStatus, groupOf, readSettingsText, restore, vscodePresent } =
    vscodeHelpers();
  if (!vscodePresent() && answers === undefined) return true;
  const status = vscodeStatus(theme, record.vscodeTargets, accent);
  if (status.error !== undefined) {
    say(`note: ${status.error} (${status.path})`);
    return true;
  }
  const saved = record.vscodeTargets[status.path] ?? {};
  const priorTheme = saved.palette ?? DEFAULT_THEME;
  const priorAccent = saved.accent ?? (Object.keys(saved.previous ?? {}).length ? LEGACY_VSCODE_ACCENT : accent);
  const switching = (group) =>
    (priorTheme !== theme || priorAccent !== accent) && (group === "colors" || group === "window");
  const decide = async (group) => {
    const given = answers?.[ANSWER_KEY[group]];
    if (given !== undefined) return given;
    // Switching Pi alone never opts into a new VS Code palette.
    if (!interactive && switching(group) && appliedKeys(saved, group).length) return false;
    if (!asks(group, status, saved, answers)) {
      if (status[group].length) return false;
      // A synced palette already matches. Rebuild its undo entries, not the old palette's,
      // so uninstall leaves the user's matching colors alone.
      return switching(group) && appliedKeys(saved, group).length ? true : null;
    }
    // The window colors, terminal box drawing, and tab title are asked about only in a terminal; without one they stay as they are.
    if (!interactive) return group === "window" || group === "tabTitle" || group === "glyphs" ? null : undefined;
    return askGroup(group, status, appliedKeys(saved, group).length, theme, accent);
  };
  const choices = {};
  for (const group of GROUPS) choices[group] = await decide(group);
  const fileExisted = existsSync(status.path);
  let text = readSettingsText(status.path);
  const startText = text;
  const previous = { ...(saved.previous ?? {}) };
  const declined = new Set(saved.declined ?? []);
  const changes = [];
  for (const group of GROUPS) {
    const choice = choices[group];
    if (choice === undefined || choice === null) continue;
    if (choice === false || switching(group)) {
      const keys = appliedKeys({ previous }, group);
      if (keys.length) {
        const undone = restore(text, previous, [group], priorTheme, priorAccent);
        text = undone.text;
        for (const key of keys) delete previous[key];
        if (!choice)
          changes.push(() => {
            say(`Put back ${settingsCount(undone.restored.length)} for ${GROUP_NAME[group]} in ${status.path}.`);
            if (undone.kept.length) say(`  Left as you set them: ${undone.kept.join(", ")}.`);
          });
      }
      if (!choice) {
        if (answers?.[ANSWER_KEY[group]] === false || interactive) declined.add(group);
        continue;
      }
    }
    if (group === "font" && status.font.length) {
      const availability = fontStatus();
      const notice = fontNotice(availability);
      if (notice) {
        say(`  ${setupMessages.fontSettingUnchanged}`);
        if (!vscodePresent()) say(`  ${notice}`);
        continue;
      }
      if (availability === "missing" && !installFont(record)) {
        say(`  ${setupMessages.fontSettingUnchanged}`);
        continue;
      }
    }
    const applied = applyGroup(text, group, theme, accent);
    text = applied.text;
    const n = status[group].length;
    for (const [key, value] of Object.entries(applied.previous)) if (!(key in previous)) previous[key] = value;
    declined.delete(group);
    if (n)
      changes.push(() =>
        say(`Changed ${settingsCount(n)} for ${GROUP_NAME[group]} in ${status.path}. ${RESTORE_LINE}`),
      );
  }
  // When no setting setup changed is left, the color-block note goes too, and an unmodified file returns byte for byte.
  if (!Object.keys(previous).some((k) => groupOf(k))) {
    for (const k of Object.keys(previous)) delete previous[k];
    if (changes.length && typeof saved.original === "string" && startText === saved.written) text = saved.original;
  }
  // The undo record is written before VS Code's file, so an interruption in between can still be undone.
  // Restoring touches only settings that hold the recommended value.
  /** @type {{ previous: Record<string, any>, declined: string[], palette: string, accent: string, created?: boolean, original?: string, written?: string }} */
  const target = { previous, declined: [...declined], palette: theme, accent };
  if (saved.created || (!fileExisted && changes.length)) target.created = true;
  // The file's exact text before setup's first change, and the text setup last wrote. While the file still holds
  // what setup wrote, undoing every change gives back the original text byte for byte, whatever its layout.
  // The original text stays usable only while the file holds exactly what setup last wrote: after the person
  // changes the file, undo goes setting by setting so their change is kept.
  if (Object.keys(previous).some((k) => groupOf(k))) {
    const earlier = saved.previous && Object.keys(saved.previous).some((k) => groupOf(k));
    if (!earlier) {
      target.original = startText;
      target.written = changes.length ? text : undefined;
    } else if (typeof saved.original === "string" && startText === saved.written) {
      target.original = saved.original;
      target.written = changes.length ? text : saved.written;
    }
  }

  // Keep the pre-switch record until the atomic rename. If setup stops between writes, the
  // file on disk tells the next run which palette owns the settings.
  const transitioning = changes.length && Object.keys(saved.previous ?? {}).length;
  record.vscodeTargets[status.path] = transitioning ? { ...saved, pending: { next: target, written: text } } : target;
  writeJsonAtomic(recordPath, record);
  testStop("vscode-record");
  if (changes.length) {
    const removeCreated = !Object.keys(previous).some((k) => groupOf(k)) && saved.created && !text.trim();
    if (removeCreated) rmSync(status.path, { force: true });
    else writeTextAtomic(status.path, text);
    if (transitioning) {
      record.vscodeTargets[status.path] = target;
      writeJsonAtomic(recordPath, record);
    }
    testStop("vscode-write");
    for (const line of changes) line();
    if (removeCreated) say(`Setup had created ${status.path}, so it removed it again.`);
    say("VS Code applies the changes at once.");
  }
  const pending = ["colors", "font"].filter((g) => choices[g] === undefined && status[g].length);
  if (pending.length) {
    const what =
      pending.length === 2 ? "colors and font differ" : pending[0] === "colors" ? "colors differ" : "font differs";
    const ones = pending.length === 1 && pending[0] === "font" ? "one" : "ones";
    say(
      `VS Code's terminal ${what} from the recommended ${ones}. Run script/setup in a terminal to be asked, or pass "vscode" answers with --answers.`,
    );
  }
  return true;
}

function validColor(text) {
  return /^#[0-9a-f]{6}$/i.test(text.trim());
}

const THEME_CHOICES = [
  ["Midnight", "dark, pure black terminal", "#FFB347"],
  ["Zenith", "light, expects a light terminal background", "#A35200"],
];

async function askTheme(rl, fallback) {
  for (;;) {
    say(`Which color theme should Pi use? This sets "theme" in ${piSettingsPath}.`);
    THEME_CHOICES.forEach(([name, detail, sample], i) => {
      say(
        `  ${i + 1}  ${paint(sample, name, true)}  (${detail})${name === fallback ? "  (press Enter for this one)" : ""}`,
      );
    });
    const answer = (await rl.question("Type 1, 2, or a theme name: ")).trim();
    if (!answer) return fallback;
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= THEME_CHOICES.length) return THEME_CHOICES[n - 1][0];
    const match = THEMES.find((t) => t.toLowerCase() === answer.toLowerCase());
    if (match) return match;
    say('That isn\'t 1, 2, "Midnight", or "Zenith". Try again.');
  }
}

async function askColor(rl, question, fallback, label) {
  const inList = COLOR_CHOICES.some(([, hex]) => hex === fallback);
  const prompt = inList
    ? "Type a number, or a color code like #FF0033: "
    : `Type a number, or a color code like #FF0033 (press Enter to keep ${fallback}): `;
  for (;;) {
    say(question);
    COLOR_CHOICES.forEach(([name, hex], i) => {
      say(
        `  ${i + 1}  ${paint(hex, label ?? name, true)}  ${name}${hex === fallback ? "  (press Enter for this one)" : ""}`,
      );
    });
    const answer = (await rl.question(prompt)).trim();
    if (!answer) return fallback;
    const n = Number(answer);
    if (Number.isInteger(n) && n >= 1 && n <= COLOR_CHOICES.length) return COLOR_CHOICES[n - 1][1];
    if (validColor(answer)) return answer.toUpperCase();
    say("That isn't one of the numbers or a color code like #FF0033. Try again.");
  }
}

// The settings in pi-midnight.json that setup does not ask about. Each ships with its default; docs/settings.md says
// how to set it.
const UNASKED = [
  "folders",
  "keepStatusColors",
  "keepToolDisplays",
  "activityColors",
  "localProviders",
  "codexUsageFile",
  "usageRefreshMinutes",
];

/**
 * Asks which color theme to use on fresh install, and also the label text and color on --reconfigure.
 * @param {number} vscodeMin @param {number} vscodeMax @param {boolean} [refresh]
 * @param {{ reconfigure?: boolean, saved?: any }} [options]
 */
async function askQuestions(vscodeMin, vscodeMax, refresh = false, { reconfigure = false, saved = {} } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const login = loginName();
    const hasMore = Boolean(vscodeMax || refresh);
    say("");
    if (reconfigure || hasMore) {
      const then = !vscodeMax
        ? ""
        : vscodeMin === vscodeMax
          ? `, then ${questionCount(vscodeMax, "VS Code")}`
          : `, then up to ${questionCount(vscodeMax, "VS Code")}`;
      const usage = refresh ? `, then ${questionCount(1, "the ChatGPT usage file")}` : "";
      const piCount = reconfigure ? questionCount(3, "Pi's theme and status line") : questionCount(1, "Pi's theme");
      say(`Setting up the theme for Pi: ${piCount}${then}${usage}.`);
      say("Press Enter at any question to take the suggested answer. You can change everything later with");
      say("script/setup --reconfigure.");
      say("");
    }
    const savedTheme = reconfigure ? resolveTheme(saved) : DEFAULT_THEME;
    const theme = await askTheme(rl, savedTheme);
    if (reconfigure) {
      const savedText =
        typeof saved?.label?.text === "string" && saved.label.text.trim() ? saved.label.text.trim() : login;
      const savedColor =
        typeof saved?.label?.color === "string" && validColor(saved.label.color)
          ? saved.label.color.toUpperCase()
          : DEFAULT_LABEL_COLOR;
      say("");
      say("Pi shows a status line at the bottom of its screen. It starts with a short label,");
      say("then the project you're in and its git branch. With your login name it looks like this:");
      say("");
      say(preview(login, DEFAULT_LABEL_COLOR));
      say("");
      say("You can pick that label and its color, such as your name, a nickname, or a team name.");
      const text = (await rl.question(`Label (press Enter to keep "${savedText}"): `)).trim() || savedText;
      say("");
      say(
        "The label's color also colors reply headings, the left band beside messages you send, and optional VS Code accents.",
      );
      say("The thin lines above and below each message fade toward the background.");
      const color = await askColor(rl, "Which color should the label be?", savedColor, text);
      say("");
      say("Your status line will start like this:");
      say("");
      say(preview(text, color));
      say("");
      say(setupMessages.statusColors);
      say(message("folderLabels", { path: settingsPath() }));
      return { schema: SETTINGS_SCHEMA, theme, label: { text, color } };
    }
    say("");
    const color = theme === "Zenith" ? setupMessages.defaultAmber : DEFAULT_LABEL_COLOR;
    say(message("defaultLabelPreview", { login, color }));
    say("");
    say(preview(login, DEFAULT_LABEL_COLOR));
    say("");
    say(setupMessages.statusColors);
    say(message("labelChoices", { path: settingsPath() }));
    return { schema: SETTINGS_SCHEMA, theme };
  } finally {
    rl.close();
  }
}

// ---- Activity colors and the label color from pi-midnight.json, through Pi's folder for a person's own themes
// (lib/user-theme.mjs)

/** Whether a package entry carries a themes key. */
function hasThemesKey(entry) {
  return Boolean(entry && typeof entry === "object" && !Array.isArray(entry) && "themes" in entry);
}

/** Whether a package entry carries a themes filter other than setup's empty list. */
function isUserThemesFilter(entry) {
  if (!hasThemesKey(entry) || entry.themes === undefined) return false;
  return !(Array.isArray(entry.themes) && entry.themes.length === 0);
}

/** Whether `current.themes` still matches the pre-setup themes saved in `record`. */
function matchesSavedThemes(record, current, currentThemesRaw) {
  if (record.packageThemesRaw !== undefined && currentThemesRaw === record.packageThemesRaw) return true;
  if (hasThemesKey(record.packageEntry) && isDeepStrictEqual(current.themes, record.packageEntry.themes)) return true;
  return false;
}

/**
 * Whether `current`'s nonempty themes filter is a user edit that setup must preserve.
 * Reliable ownership covers: filters setup applied (`"applied"`), pre-existing empty filters setup left alone
 * (`"existing"`), edits made during a pending write (`"pending"`), and earlier-version records that hold
 * `packageEntry` without `themesFilter`.
 */
function isPreservedUserFilter(record, current, currentThemesRaw) {
  if (!isUserThemesFilter(current)) return false;
  if (record.themesFilter === "applied" || record.themesFilter === "existing") return true;
  if (record.themesFilter === "pending") return !matchesSavedThemes(record, current, currentThemesRaw);
  if (record.packageEntry !== undefined) return !matchesSavedThemes(record, current, currentThemesRaw);
  return false;
}

// What --check reports about the theme files and the filter on this package's entry in Pi's settings.
function activityThemeStatus(settings) {
  const targets = userThemePaths();
  const packages = readJson(piSettingsPath, {}).packages;
  const record = readJson(recordPath, {});
  const problems = [];
  const notes = [];
  if (needsUserTheme(settings)) {
    for (const { name, path } of targets) {
      if (!existsSync(path))
        problems.push(`the ${name} theme with your colors is missing (${path}). Run script/setup.`);
      else if (readFileSync(path, "utf8") !== userThemeTextFor(settings, name))
        problems.push(`${path} does not match the package's theme with your colors. Run script/setup.`);
    }
    if (!themesFiltered(packages, repo)) {
      const i = packageEntryIndex(packages, repo);
      const entry = packages?.[i];
      if (isPreservedUserFilter(record, entry, undefined))
        notes.push(message("themesFilterKeptNote", { path: piSettingsPath, themes: JSON.stringify(entry.themes) }));
      else problems.push(setupMessages.unfilteredThemes);
    }
    return { problems, notes };
  }
  const leftover = ownedUserThemes(record).filter((path) => existsSync(path));
  return {
    problems: leftover.map((path) => `${path} is left from earlier colors. Run script/setup to remove it.`),
    notes,
  };
}

// Puts only this package's themes filter in Pi's settings back as it was and removes the theme files setup wrote.
// Other keys and formatting inside the package entry stay untouched. A themes filter the person changed since, or a
// pre-existing empty filter setup did not set, is kept.
function undoActivityTheme(record) {
  const owned = ownedUserThemes(record);
  if (!owned.length) return;
  const settings = readObject(piSettingsPath, {});
  const i = packageEntryIndex(settings.packages, repo);
  let filterMayRemain = i < 0;
  if (i >= 0) {
    const current = settings.packages[i];
    const hasThemes = hasThemesKey(current);
    const currentThemesRaw = hasThemes ? readPiRaw(["packages", i, "themes"]) : undefined;
    if (record.packageEntry !== undefined && hasThemes) {
      if (isUserThemesFilter(current)) {
        if (isPreservedUserFilter(record, current, currentThemesRaw))
          say(message("themesFilterKept", { path: piSettingsPath, themes: JSON.stringify(current.themes) }));
        filterMayRemain = true;
      } else {
        const saved = record.packageEntry;
        const savedHasThemes = hasThemesKey(saved);
        const savedThemesRaw = record.packageThemesRaw ?? (savedHasThemes ? JSON.stringify(saved.themes) : undefined);
        const keys = Object.keys(current);
        const collapseToString =
          typeof saved === "string" &&
          keys.length === 2 &&
          keys.includes("source") &&
          keys.includes("themes") &&
          current.source === saved;
        if (collapseToString) {
          const sourceRaw = readPiRaw(["packages", i, "source"]);
          if (sourceRaw !== undefined) editPiSettingsRaw(["packages", i], sourceRaw);
          else filterMayRemain = true;
        } else if (savedThemesRaw !== undefined) {
          const alreadySame =
            currentThemesRaw === savedThemesRaw ||
            (record.packageThemesRaw === undefined &&
              currentThemesRaw !== undefined &&
              savedHasThemes &&
              isDeepStrictEqual(current.themes, saved.themes));
          if (!alreadySame) editPiSettingsRaw(["packages", i, "themes"], savedThemesRaw);
          filterMayRemain = true;
        } else {
          editPiSettings(["packages", i, "themes"], undefined);
        }
      }
    } else if (hasThemes) {
      if (isPreservedUserFilter(record, current, currentThemesRaw))
        say(message("themesFilterKept", { path: piSettingsPath, themes: JSON.stringify(current.themes) }));
      filterMayRemain = true;
    }
  }
  for (const path of owned) rmSync(path, { force: true });
  delete record.userTheme;
  delete record.userThemes;
  delete record.packageEntry;
  delete record.packageThemesRaw;
  delete record.themesFilter;
  writeJsonAtomic(recordPath, record);
  say(message(filterMayRemain ? "userThemesRemoved" : "userThemesRemovedLoadsOwn", { paths: owned.join(", ") }));
}

// Writes copies of Midnight and Zenith with the activity colors and the label color, and keeps Pi from loading the
// package's own themes. Each change is recorded first. A theme file setup did not write is never replaced, and a
// themes filter the person changed after setup is kept.
function activityThemeStep(record, chosen) {
  const targets = userThemePaths();
  if (!needsUserTheme(chosen)) {
    undoActivityTheme(record);
    return true;
  }
  for (const { path } of targets) {
    if (existsSync(path) && !ownsUserTheme(record, path)) {
      say(`stop: ${path} exists and setup did not write it, so setup left it alone.`);
      say(
        "Move or rename that theme, or remove activityColors and label.color from pi-midnight.json, then run setup again.",
      );
      return false;
    }
  }
  const settings = readObject(piSettingsPath, {});
  const i = packageEntryIndex(settings.packages, repo);
  if (i < 0) {
    say("stop: Pi's settings do not list this package, so its own theme cannot be set aside.");
    return false;
  }
  const current = settings.packages[i];
  const currentThemesRaw = hasThemesKey(current) ? readPiRaw(["packages", i, "themes"]) : undefined;
  const targetPaths = targets.map((t) => t.path);
  const allOwned = targetPaths.every((path) => ownsUserTheme(record, path));
  if (!allOwned) {
    record.userTheme = userThemePath();
    record.userThemes = targetPaths;
    if (record.themesFilter === undefined && themesFiltered(settings.packages, repo)) record.themesFilter = "existing";
    writeJsonAtomic(recordPath, record);
  }
  for (const { name, path } of targets) writeTextAtomic(path, userThemeTextFor(chosen, name));
  testStop("user-theme");
  if (themesFiltered(settings.packages, repo)) {
    if (record.themesFilter === "pending") {
      record.themesFilter = "applied";
      writeJsonAtomic(recordPath, record);
    }
  } else if (isPreservedUserFilter(record, current, currentThemesRaw)) {
    say(message("themesFilterKept", { path: piSettingsPath, themes: JSON.stringify(current.themes) }));
  } else {
    if (record.packageEntry === undefined) record.packageEntry = current;
    if (record.packageThemesRaw === undefined && hasThemesKey(record.packageEntry) && currentThemesRaw !== undefined)
      record.packageThemesRaw = currentThemesRaw;
    record.themesFilter = "pending";
    writeJsonAtomic(recordPath, record);
    if (typeof current === "string") {
      const sourceRaw = readPiRaw(["packages", i]);
      if (sourceRaw === undefined) throw new Error(`no value at packages/${i} to replace`);
      editPiSettingsRaw(["packages", i], `{"source":${sourceRaw},"themes":[]}`);
    } else {
      editPiSettings(["packages", i, "themes"], []);
    }
    record.themesFilter = "applied";
    writeJsonAtomic(recordPath, record);
  }
  say(`Wrote ${targetPaths.join(", ")} with your colors from ${settingsPath()}.`);
  return true;
}

function check({ settingsRequired = true } = {}) {
  const report = [];
  let ok = true;
  const bad = (line) => {
    ok = false;
    report.push(`missing: ${line}`);
  };
  for (const problem of prerequisites()) bad(problem);
  if (!gitAvailable()) report.push("note: git is not on PATH, so the status line shows no branch.");
  const state = listed();
  if (!state.ok) bad("Pi's package list could not be read (pi list failed).");
  else if (!state.theme) bad(`the package is not installed in Pi (agent folder ${agentDir()}).`);
  const loaded = loadSettings();
  const targetTheme = resolveTheme(loaded.settings);
  // With no theme setting, Pi uses its "system" theme.
  if (piTheme() !== targetTheme) bad(`Pi's color theme is "${piTheme() ?? "system"}", not ${targetTheme}.`);
  const unset = message("noSettings", { path: settingsPath(), login: loginName(), color: DEFAULT_LABEL_COLOR });
  if (!loaded.found) {
    if (settingsRequired) bad(unset);
    else report.push(`note: ${unset}`);
  }
  for (const problem of loaded.problems) bad(`settings: ${problem}`);
  const themeStatus = activityThemeStatus(loaded.settings);
  for (const problem of themeStatus.problems) bad(problem);
  for (const note of themeStatus.notes) report.push(note);
  if (!vs) bad(DEPENDENCY_MISSING);
  else {
    const targets = readObject(recordPath, {}).vscodeTargets ?? {};
    report.push(...vscodeChangesReport(targets));
    if (vs.vscodePresent()) {
      const font = process.platform === "darwin" ? fontNotice(vs.fontStatus()) : undefined;
      if (font) report.push(`note: ${font}`);
      const status = vscodeStatus(targetTheme, targets, resolvedAccent(loaded.settings));
      if (status.error !== undefined) report.push(`note: ${status.error} (${status.path})`);
      else
        for (const group of vs.GROUPS)
          if (status[group].length) {
            const one = status[group].length === 1;
            report.push(
              `note: ${settingsCount(status[group].length)} for ${GROUP_NAME[group]} ${one ? "differs from the recommended one" : "differ from the recommended ones"} in ${status.path}: ${status[group].join(", ")}. script/setup offers to change ${one ? "it" : "them"}.`,
            );
          }
    }
  }
  const jobRecord = readObject(recordPath, {});
  const refreshJob = jobRecord.usageRefreshJob ? refreshJobFor(usageRefreshMinutes(loaded.settings)) : undefined;
  const job = refreshJob && usageRefreshJobState(jobRecord, refreshJob, { run: runJobCommand });
  if (job) {
    const files = refreshJob.files.map((f) => f.path).join(", ");
    const state = refreshStateWord();
    if (job.unreadable.length)
      for (const { path, detail } of job.unreadable) bad(message("refreshCheckUnreadable", { path, detail }));
    else if (job.missing.length) bad(message("refreshCheckMissing", { files: job.missing.join(", ") }));
    else if (job.state === "unknown")
      bad(message("refreshCheckUnknown", { state, command: refreshJob.status.join(" "), detail: job.detail }));
    else if (job.state !== "running") bad(message("refreshCheckNotRunning", { state, files }));
    else {
      // While an interval is pending, the job running may be the old one or the new one: the current interval is
      // unknown, and the confirmed one is only the last confirmed.
      const pending = job.pendingMinutes;
      report.push(
        pending !== null && job.minutes !== null
          ? message("refreshCheckScheduledPending", {
              interval: refreshInterval(job.minutes),
              pendingInterval: refreshInterval(pending),
              files,
            })
          : pending !== null
            ? message("refreshCheckScheduledFirstPending", { pendingInterval: refreshInterval(pending), files })
            : job.minutes === null
              ? message("refreshCheckScheduledUnconfirmed", { files })
              : message("refreshCheckScheduled", { interval: refreshInterval(job.minutes), files }),
      );
      const wanted = usageRefreshMinutes(loaded.settings);
      if (job.minutes !== null && job.pendingMinutes === null && wanted !== job.minutes)
        report.push(message("refreshCheckSettingDiffers", { wanted, interval: refreshInterval(job.minutes) }));
      if (codexUsageFilePath(loaded.settings) === null) report.push(message("refreshCheckFileOff"));
    }
  }
  const where = loaded.found ? message("settingsLocation", { path: settingsPath() }) : "default label";
  if (ok) report.push(`ok: installed in ${agentDir()}, color theme ${targetTheme}, ${where}.`);
  for (const line of report) say(line);
  return ok;
}

// One line per group of VS Code settings that setup changed and can put back, with the settings it changed.
function vscodeChangesReport(targets) {
  const lines = [];
  if (!vs) return lines;
  const { GROUPS } = vs;
  for (const [path, target] of Object.entries(targets)) {
    const groups = GROUPS.filter((g) => appliedKeys(target, g).length);
    for (const group of groups) {
      const keys = appliedKeys(target, group);
      lines.push(`ok: changed ${settingsCount(keys.length)} for ${GROUP_NAME[group]} in ${path}: ${keys.join(", ")}.`);
    }
    if (groups.length) lines.push(`ok: ${RESTORE_LINE}`);
  }
  return lines;
}

// Undoes every VS Code change setup recorded for one file. While the file still holds exactly the text setup last
// wrote, it gets back its original text byte for byte; otherwise each setting is put back on its own, and one the
// person changed since is left as they set it. Returns the text to write (undefined to remove a file setup
// created), the settings restored and the settings kept.
function undoVscode(path, target) {
  const { LEGACY_VSCODE_ACCENT, readSettingsText, restore, parseSettings, groupOf } = vscodeHelpers();
  const current = readSettingsText(path);
  const applied = Object.keys(target.previous ?? {}).filter((k) => groupOf(k));
  if (typeof target.original === "string" && typeof target.written === "string" && current === target.written)
    return {
      current,
      text: target.created && !target.original.trim() ? undefined : target.original,
      restored: applied,
      kept: [],
    };
  const undone = restore(current, target.previous, undefined, target.palette, target.accent ?? LEGACY_VSCODE_ACCENT);
  const empty = Object.keys(parseSettings(undone.text)).length === 0;
  return {
    current,
    text: target.created && empty ? undefined : undone.text,
    restored: undone.restored,
    kept: undone.kept,
  };
}

// Puts back the VS Code settings setup changed, in every file it changed, to the values recorded before the
// change. A setting the person changed since then is left as it is and listed. The groups count as declined
// afterward, so a later setup does not change them again without asking. The theme stays installed.
function restoreVscode() {
  if (!vs) {
    say(`stop: ${DEPENDENCY_MISSING}`);
    return false;
  }
  const record = readObject(recordPath, {});
  record.vscodeTargets ??= {};
  const { GROUPS } = vscodeHelpers();
  let any = false;
  for (const [path, target] of Object.entries(record.vscodeTargets)) {
    const groups = GROUPS.filter((g) => appliedKeys(target, g).length);
    if (!groups.length) continue;
    any = true;
    const undone = undoVscode(path, target);
    // A file setup created, now holding nothing, goes too, so the folder is as it was.
    const empty = undone.text === undefined;
    if (empty) rmSync(path, { force: true });
    else if (undone.text !== undone.current) writeTextAtomic(path, undone.text);
    record.vscodeTargets[path] = { previous: {}, declined: [...new Set([...(target.declined ?? []), ...groups])] };
    writeJsonAtomic(recordPath, record);
    const names = groups.map(
      (g) =>
        `${GROUP_NAME[g].replace(/^the /, "")} (${appliedKeys(target, g).filter((k) => undone.restored.includes(k)).length})`,
    );
    say(
      `Put back ${settingsCount(undone.restored.length)} in ${path} to the values you had before: ${names.join(", ")}.`,
    );
    if (empty) say(`Setup had created ${path}, so it removed it again.`);
    if (undone.kept.length)
      say(
        `Left ${settingsCount(undone.kept.length)} you changed after setup as you set them: ${undone.kept.join(", ")}.`,
      );
  }
  if (!any) {
    say("Setup has not changed any VS Code settings, so there is nothing to put back.");
    return true;
  }
  say("Pi's theme and everything else stay installed. Setup won't offer these VS Code settings again unless you");
  say("run script/setup --reconfigure.");
  return true;
}

// pi-midnight.json is this package's own answers file, so new answers may replace it. When the old file could not
// be read, its bytes are kept beside it first, so nothing the person wrote is lost.
function keepUnreadableSettings(loaded) {
  if (!loaded.found || !loaded.problems.length || !existsSync(settingsPath())) return;
  const kept = `${settingsPath()}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  writeFileSync(kept, readFileSync(settingsPath()));
  say(`Kept the unreadable ${settingsPath()} as ${kept}.`);
}

/** How the scheduler names a running job: launchd loads a LaunchAgent, systemd activates a timer. */
function refreshStateWord() {
  return message(process.platform === "darwin" ? "refreshStateDarwin" : "refreshStateLinux");
}

/** Why a job install or removal failed, as sentences from lib/messages.json: the failure, then the command's error. */
function refreshProblem(result) {
  const state = refreshStateWord();
  const failed = (command, detail) =>
    command ? ` ${message("refreshCommandFailed", { command: command.join(" "), detail })}` : "";
  if (result.reason === "not-ours") return message("refreshNotOurs", { path: result.path });
  if (result.reason === "not-inspectable") {
    const why = message("refreshNotInspectable", { path: result.path, detail: result.detail });
    return result.starting === true ? `${message("refreshNotStarted")} ${why}` : `${why} ${message("refreshRetry")}`;
  }
  if (result.reason === "start-failed")
    return `${message("refreshNotStarted")}${failed(result.command, result.detail)} ${message("refreshRemoveHint")}`;
  if (result.reason === "not-confirmed" && result.starting === true)
    return `${message("refreshNotConfirmedStarted", { state })}${failed(result.command, result.detail)}`;
  if (result.reason === "still-running")
    return `${message("refreshStillRunning", { state })}${failed(result.command, result.detail)} ${message("refreshRetry")}`;
  if (result.reason === "not-confirmed")
    return `${message("refreshStateUnknown", { state })}${failed(result.command, result.detail)} ${message("refreshRetry")}`;
  return message("refreshFilesNotDeleted", { detail: result.detail });
}

/** Runs one launchctl or systemctl command for the scheduled refresh, quietly. @param {string[]} argv */
function runJobCommand(argv) {
  const result = spawnSync(argv[0], argv.slice(1), { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout || "", stderr: result.stderr || result.error?.message || "" };
}

/** The scheduled refresh's job for this computer, at `minutes`, or undefined where neither launchd nor systemd applies. */
function refreshJobFor(minutes) {
  return usageRefreshJob({
    platform: process.platform,
    home: homedir(),
    uid: process.getuid?.() ?? 0,
    node: process.execPath,
    command: join(registration().root, "bin", "pi-midnight-usage"),
    minutes,
    env: process.env,
  });
}

/**
 * Whether setup will ask about the scheduled refresh: in a terminal, with no answer given, a Codex program on PATH to
 * read from, a nonzero interval, and no job installed. A no is remembered and not asked again unless --reconfigure.
 * @param {any} record @param {boolean | undefined} answer
 */
function asksRefresh(record, answer) {
  if (answer !== undefined || !interactive || record.usageRefreshJob) return false;
  if (record.usageRefreshDeclined && !has("--reconfigure")) return false;
  const minutes = usageRefreshMinutes(loadSettings().settings);
  return minutes > 0 && Boolean(refreshJobFor(minutes)) && Boolean(findCodexProgram());
}

/**
 * Offers the scheduled refresh of the ChatGPT usage file (lib/usage-refresh-job.mjs), and installs it only with a yes:
 * an answers file's usageRefreshJob, or the person's answer in a terminal. A job setup installed earlier is
 * reinstalled, so a changed interval takes effect, and removed when usageRefreshMinutes is 0.
 * @param {any} record @param {boolean | undefined} answer
 */
async function usageRefreshStep(record, answer) {
  const minutes = usageRefreshMinutes(loadSettings().settings);
  const save = () => writeJsonAtomic(recordPath, record);
  if (minutes === 0 || answer === false) {
    const job = refreshJobFor(minutes);
    if (record.usageRefreshJob && job) {
      const removed = removeUsageRefreshJob(record, job, { save, run: runJobCommand });
      say(
        removed.ok ? message("refreshRemoved") : `not done: ${message("refreshNotRemoved")} ${refreshProblem(removed)}`,
      );
    }
    return;
  }
  const job = refreshJobFor(minutes);
  if (!job) return;
  let yes = answer === true || (answer === undefined && Boolean(record.usageRefreshJob));
  if (!yes && asksRefresh(record, answer)) {
    say("");
    say(message("refreshOffer", { interval: refreshInterval(minutes) }));
    say(
      message("refreshOfferHow", {
        scheduler: process.platform === "darwin" ? "LaunchAgent" : "systemd user timer",
      }),
    );
    say(message("refreshOfferUndo"));
    yes = await askYes(message("refreshQuestion"), true);
    if (!yes) {
      record.usageRefreshDeclined = true;
      save();
    }
  }
  if (!yes) return;
  delete record.usageRefreshDeclined;
  const done = installUsageRefreshJob(record, job, { save, run: runJobCommand });
  say(
    done.ok
      ? message("refreshInstalled", { interval: refreshInterval(minutes) })
      : `not done: ${refreshProblem({ ...done, starting: true })}`,
  );
}

async function install() {
  if (!vs) {
    say(`stop: ${DEPENDENCY_MISSING}`);
    return false;
  }
  const problems = prerequisites();
  if (problems.length) {
    for (const p of problems) say(`stop: ${p}`);
    return false;
  }
  // 0. Every file setup may change is read first. An unreadable Pi settings file or install record stops
  // setup here, before anything is written. An unreadable VS Code settings file stops setup below, still
  // before any write, when the answers ask to change VS Code. Otherwise setup leaves it alone with a note.
  readObject(piSettingsPath, {});
  const record = readObject(recordPath, {});
  record.vscodeTargets ??= {};

  // 1. Settings.
  const loaded = loadSettings();
  let settings;
  let vscodeAnswers;
  /** @type {boolean | undefined} */
  let refreshAnswer;
  let askedLabel = false;
  let vscodeExactAnnounced = false;
  let usedDefaults = false;
  if (answersFile) {
    settings = readJson(resolve(answersFile), undefined);
    if (settings && typeof settings === "object" && !Array.isArray(settings) && "vscode" in settings) {
      vscodeAnswers = settings.vscode;
      const { vscode: _vscode, ...rest } = settings;
      settings = rest;
    }
    if (settings && typeof settings === "object" && !Array.isArray(settings) && "usageRefreshJob" in settings) {
      refreshAnswer = settings.usageRefreshJob;
      const { usageRefreshJob: _job, ...rest } = settings;
      settings = rest;
    }
    const invalid = settings
      ? [
          ...validateSettings(settings),
          ...validateVscodeAnswers(vscodeAnswers),
          ...(refreshAnswer === undefined || typeof refreshAnswer === "boolean"
            ? []
            : ["usageRefreshJob must be true or false"]),
        ]
      : ["the answers file is not valid JSON"];
    if (invalid.length) {
      for (const p of invalid) say(`stop: ${p}`);
      return false;
    }
    if (vscodeAnswers && Object.values(vscodeAnswers).includes(true)) {
      const status = vscodeStatus();
      if (status.error !== undefined) {
        say(`stop: ${status.path} cannot be read: ${status.error}`);
        say(
          "The answers ask setup to change VS Code's settings, so setup changed nothing. Fix the file, or set those answers to false, then run setup again.",
        );
        return false;
      }
    }
    // Answers that leave out a setting setup never asks about keep the value already set.
    for (const key of UNASKED)
      if (!(key in settings) && loaded.settings[key] !== undefined)
        settings = { ...settings, [key]: loaded.settings[key] };
    // The schema is always this version's, whatever the answers file says.
    const { schema: _schema, ...answered } = settings;
    settings = { schema: SETTINGS_SCHEMA, ...answered };
    keepUnreadableSettings(loaded);
    writeJsonAtomic(settingsPath(), settings);
    say(`Saved the answers from ${answersFile} to ${settingsPath()}.`);
  } else if (!loaded.found || loaded.problems.length || has("--reconfigure")) {
    if (interactive) {
      const midnightCount = vscodeQuestions(record, vscodeAnswers, "Midnight").length;
      const zenithCount = vscodeQuestions(record, vscodeAnswers, "Zenith").length;
      const vscodeMin = Math.min(midnightCount, zenithCount);
      const vscodeMax = Math.max(midnightCount, zenithCount);
      settings = await askQuestions(vscodeMin, vscodeMax, asksRefresh(record, refreshAnswer), {
        reconfigure: has("--reconfigure"),
        saved: loaded.settings,
      });
      // A reconfigure keeps the settings setup never asks about.
      for (const key of UNASKED)
        if (loaded.settings[key] !== undefined) settings = { ...settings, [key]: loaded.settings[key] };
      askedLabel = true;
      vscodeExactAnnounced = vscodeMin === vscodeMax;
      keepUnreadableSettings(loaded);
      writeJsonAtomic(settingsPath(), settings);
      say(`Saved your answers to ${settingsPath()}.`);
    } else if (loaded.found && !loaded.problems.length) {
      // A reconfigure with no terminal leaves valid saved answers as they are, so they stay in effect.
      say(message("unchangedSettings", { path: settingsPath() }));
      say("Run script/setup --reconfigure in a terminal, or script/setup --answers FILE, to change them.");
    } else {
      say(
        `No terminal to ask in, so nothing was saved. The status line uses the defaults: "${loginName()}" in ${DEFAULT_LABEL_COLOR}, no folder labels.`,
      );
      say("Run script/setup in a terminal, or script/setup --answers FILE, to choose.");
      usedDefaults = true;
    }
  } else {
    say(message("keepSettings", { path: settingsPath() }));
  }

  // 2. Install into Pi. Each change is recorded before it is made, so uninstall can put it back even
  // when setup was interrupted.
  const state = listed();
  if (!state.ok) {
    say("stop: Pi's package list could not be read (pi list failed).");
    return false;
  }
  // Whether Pi's settings file existed before setup, so uninstall removes one that setup created and left empty.
  if (!("previousTheme" in record) && !existsSync(piSettingsPath)) {
    record.piSettingsCreated = true;
    writeJsonAtomic(recordPath, record);
  }
  if (!state.theme && state.npm) return check({ settingsRequired: !usedDefaults });
  if (!state.theme) {
    record.installed = repo;
    writeJsonAtomic(recordPath, record);
    const result = pi("install", repo);
    if (result.status !== 0) {
      say(`stop: pi install failed:\n${result.stderr || result.stdout}`);
      return false;
    }
  }
  const currentSettings = loadSettings().settings;
  const targetTheme = resolveTheme(currentSettings);
  const targetAccent = resolvedAccent(currentSettings);
  if (piTheme() !== targetTheme) {
    if (record.previousTheme === undefined) record.previousTheme = piTheme() ?? null;
    record.chosenTheme = targetTheme;
    writeJsonAtomic(recordPath, record);
    setPiTheme(targetTheme);
    testStop("pi-theme");
  }
  if (!activityThemeStep(record, currentSettings)) return false;
  const remaining = vscodeQuestions(record, vscodeAnswers, targetTheme, targetAccent).length;
  const refresh = asksRefresh(record, refreshAnswer);
  if ((remaining || refresh) && (!askedLabel || !vscodeExactAnnounced)) {
    const parts = [
      remaining && questionCount(remaining, "VS Code"),
      refresh && questionCount(1, "the ChatGPT usage file"),
    ];
    say("");
    say(
      `Setup has ${parts.filter(Boolean).join(", then ")}. Press Enter at any question to take the suggested answer.`,
    );
  }
  await vscodeStep(record, vscodeAnswers, targetTheme, targetAccent);
  writeJsonAtomic(recordPath, record);
  await usageRefreshStep(record, refreshAnswer);

  // 3. Read back.
  say("");
  const ok = check({ settingsRequired: !usedDefaults });
  if (ok) for (const line of SETUP_DONE) say(line);
  return ok;
}

// Puts back everything the record lists. What could not be put back stays in the record, and uninstall
// exits nonzero, so running it again finishes the job.
function uninstall() {
  const record = readObject(recordPath, {});
  record.vscodeTargets ??= {};
  const failures = [];
  // The package's entry is put back as Pi wrote it before Pi removes the package.
  try {
    undoActivityTheme(record);
  } catch (error) {
    if (!(error instanceof UnreadableFile)) throw error;
    failures.push(`this package's entry in Pi's settings was not put back: ${error.message}`);
  }
  const state = listed();
  if (!state.ok)
    failures.push("Pi's package list could not be read (pi list failed), so the package may still be installed.");
  else if (state.theme && !state.npm) {
    const result = pi("remove", repo);
    if (result.status !== 0) failures.push(`pi remove failed: ${(result.stderr || result.stdout).trim()}`);
    else say("Removed the package from Pi.");
  }
  // An unreadable settings file is left as it is, and what was not put back stays in the record for a retry.
  try {
    const activeTheme = piTheme();
    const chosenTheme = record.chosenTheme ?? THEME_NAME;
    if ((activeTheme === chosenTheme || PACKAGE_THEMES.includes(activeTheme)) && "previousTheme" in record)
      putThemeBack(record);
    removeCreatedSettings(record);
  } catch (error) {
    if (!(error instanceof UnreadableFile)) throw error;
    failures.push(`Pi's theme was not put back: ${error.message}`);
  }
  for (const [path, target] of Object.entries(record.vscodeTargets)) {
    if (!target.previous || !Object.keys(target.previous).length) {
      delete record.vscodeTargets[path];
      continue;
    }
    if (!vs) {
      failures.push(message("vscodeRestoreFailed", { path, detail: DEPENDENCY_MISSING }));
      continue;
    }
    try {
      const undone = undoVscode(path, target);
      // Removing an emptied color block changes the file even when no setting was put back.
      if (undone.text === undefined) rmSync(path, { force: true });
      else if (undone.text !== undone.current) writeTextAtomic(path, undone.text);
      if (undone.restored.length)
        say(`Put back ${settingsCount(undone.restored.length)} that setup had changed in ${path}.`);
      if (undone.kept.length)
        say(
          `Left ${settingsCount(undone.kept.length)} you changed after setup as you set them: ${undone.kept.join(", ")}.`,
        );
      delete record.vscodeTargets[path];
    } catch (error) {
      failures.push(message("vscodeRestoreFailed", { path, detail: errorText(error) }));
    }
  }
  // Only a cask setup added goes: one recorded as added (absent before, present after), or one whose install was
  // interrupted after setup found it absent. Nothing is removed that Homebrew does not list now.
  const addedCask = record.fontCaskAddedBySetup ?? record.fontInstallPending;
  if (addedCask) {
    const now = caskState();
    if (now.state === "unknown")
      failures.push(
        `the JetBrains Mono font setup installed was not removed, because Homebrew could not be asked whether it is installed (${now.reason}).`,
      );
    else if (now.state === "absent") {
      delete record.fontCaskAddedBySetup;
      delete record.fontInstallPending;
    } else {
      const result = brew(["uninstall", "--cask", addedCask], { encoding: "utf8" });
      if (result.status === 0) {
        say("Removed the JetBrains Mono font that setup installed.");
        delete record.fontCaskAddedBySetup;
        delete record.fontInstallPending;
      } else
        failures.push(
          `brew uninstall --cask ${addedCask} failed: ${String(result.stderr || result.stdout || result.error?.message || "").trim()}`,
        );
    }
  }
  // An earlier version of setup recorded the cask before installing it, even when Homebrew already had it, so
  // that record cannot show setup added it. The cask stays.
  if (record.fontInstalledBySetup) {
    say(
      `An earlier setup recorded installing ${record.fontInstalledBySetup}, but it cannot tell whether the font was there before, so uninstall left it. To remove it: brew uninstall --cask ${record.fontInstalledBySetup}`,
    );
    delete record.fontInstalledBySetup;
  }
  const refreshJob = record.usageRefreshJob ? refreshJobFor(DEFAULT_REFRESH_MINUTES) : undefined;
  if (refreshJob) {
    const removed = removeUsageRefreshJob(record, refreshJob, {
      save: () => writeJsonAtomic(recordPath, record),
      run: runJobCommand,
    });
    if (removed.ok) say(message("refreshRemoved"));
    else failures.push(`${message("refreshNotRemoved")} ${refreshProblem(removed)}`);
  }
  if (!has("--keep-settings") && existsSync(settingsPath())) {
    rmSync(settingsPath());
    say(`Removed ${settingsPath()}.`);
  }
  const after = listed();
  if (after.ok && after.theme && !after.npm) failures.push("Pi still lists the package.");
  if (after.ok && (!after.theme || after.npm)) delete record.installed;
  if (failures.length) {
    writeJsonAtomic(recordPath, record);
    for (const line of failures) say(`not done: ${line}`);
    say(`What is left to undo is kept in ${recordPath}. Fix the cause and run script/setup --uninstall again.`);
    return false;
  }
  rmSync(recordPath, { force: true });
  say(after.npm ? message("npmPackageKept", { source: after.npm }) : "Uninstalled.");
  return true;
}

if (answersAt >= 0 && (!answersFile || answersFile.startsWith("--"))) {
  say("stop: --answers needs a file name, for example: script/setup --answers answers.json");
  process.exit(1);
}
let ok;
try {
  ok =
    mode === "check"
      ? check()
      : mode === "uninstall"
        ? uninstall()
        : mode === "restore-vscode"
          ? restoreVscode()
          : mode === "restore-pi-theme"
            ? restorePiTheme()
            : await install();
} catch (error) {
  if (!(error instanceof UnreadableFile)) throw error;
  say(`stop: ${error.message}`);
  ok = false;
}
process.exit(ok ? 0 : 1);
