// Setup and activity colors from pi-midnight.json: setup writes the Midnight theme with those colors into Pi's
// folder for a person's own themes, keeps Pi from loading the package's own themes, reports both in
// --check, never replaces a theme file it did not write, and undoes both on uninstall. Needs pi on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { processTempDir, tempDir } from "../helpers/temp-dir.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = processTempDir("activity-theme-");
const agent = join(root, "agent");
mkdirSync(agent);
writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "dark", radiusIntroShown: true }));
const env = {
  ...process.env,
  PI_CODING_AGENT_DIR: agent,
  PI_OFFLINE: "1",
  PI_SKIP_VERSION_CHECK: "1",
  PI_TELEMETRY: "0",
  PI_MIDNIGHT_VSCODE_SETTINGS: join(root, "no-vscode.json"),
  TERM_PROGRAM: "other",
};
const setup = (...args) => spawnSync(join(repo, "script/setup"), args, { env, encoding: "utf8", input: "" });
const piSettings = () => JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"));
const themeFile = join(agent, "themes", "Midnight.json");
const packageTheme = JSON.parse(readFileSync(join(repo, "themes/Midnight.json"), "utf8"));
const entry = () => piSettings().packages.find((p) => resolve(agent, typeof p === "string" ? p : p.source) === repo);
const answers = (value) => {
  const path = join(root, `answers-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(
    path,
    JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: false, font: false }, ...value }),
  );
  return path;
};
const COLORS = { "example-cards": "#168a7a", "@scope/other-cards": "#A855F7" };

test.after(() => rmSync(root, { recursive: true, force: true }));

test("activityColors that are not package names and colors are refused, and nothing is written", () => {
  const r = setup("--answers", answers({ activityColors: { "Not A Name": "#123456", ok: "green" } }));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /"Not A Name" is not a package name/);
  assert.match(r.stdout, /activityColors\.ok must look like #168a7a/);
  assert.equal(existsSync(themeFile), false);
});

test("a Midnight theme file setup did not write is never replaced", () => {
  mkdirSync(dirname(themeFile), { recursive: true });
  writeFileSync(themeFile, '{"name":"Midnight","mine":true}');
  const r = setup("--answers", answers({ activityColors: COLORS }));
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /did not write it/);
  assert.equal(readFileSync(themeFile, "utf8"), '{"name":"Midnight","mine":true}');
  rmSync(themeFile);
});

test("setup writes the theme with the activity colors and stops Pi loading the package's own", () => {
  const r = setup("--answers", answers({ activityColors: COLORS }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = JSON.parse(readFileSync(themeFile, "utf8"));
  assert.deepEqual(written, {
    ...packageTheme,
    vars: { ...packageTheme.vars, "activity.example-cards": "#168a7a", "activity.@scope/other-cards": "#A855F7" },
  });
  assert.deepEqual(entry().themes, [], "the package's entry loads none of its own themes");
  assert.equal(piSettings().theme, "Midnight");
  assert.equal(setup("--check").status, 0);
});

test("setup keeps activityColors when the answers leave them out", () => {
  assert.equal(setup("--answers", answers({})).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(agent, "pi-midnight.json"), "utf8")).activityColors, COLORS);
  assert.ok(existsSync(themeFile));
});

test("check reports a theme file that no longer matches, and a missing filter", () => {
  const good = readFileSync(themeFile, "utf8");
  writeFileSync(themeFile, good.replace("#168a7a", "#000000"));
  let r = setup("--check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /does not match/);
  writeFileSync(themeFile, good);
  const settings = piSettings();
  const i = settings.packages.findIndex((p) => typeof p === "object" && resolve(agent, p.source) === repo);
  settings.packages[i] = settings.packages[i].source;
  writeFileSync(join(agent, "settings.json"), JSON.stringify(settings));
  r = setup("--check");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /package's own Midnight and Zenith themes/);
  assert.equal(setup("--answers", answers({})).status, 0, "setup puts the filter back");
  assert.equal(setup("--check").status, 0);
});

test("an empty activityColors removes the theme file and gives the package its own theme back", () => {
  assert.equal(setup("--answers", answers({ activityColors: {} })).status, 0);
  assert.equal(existsSync(themeFile), false);
  assert.equal(typeof entry(), "string", "the entry is as Pi wrote it");
  assert.equal(setup("--check").status, 0);
});

// Setup changes only the themes filter of this package's entry. Taking activityColors away puts back only that key:
// filters the person added since stay, and a themes filter they changed since is kept and reported.
const editEntry = (change) => {
  const settings = piSettings();
  const i = settings.packages.findIndex((p) => resolve(agent, typeof p === "string" ? p : p.source) === repo);
  const current = settings.packages[i];
  settings.packages[i] = change(typeof current === "string" ? { source: current } : current);
  writeFileSync(join(agent, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
};

test("removing activityColors reverts only the themes filter and keeps the person's other filters", () => {
  assert.equal(setup("--answers", answers({ activityColors: COLORS })).status, 0);
  const source = entry().source;
  editEntry((e) => ({ ...e, extensions: ["extensions/theme.ts"] }));
  const r = setup("--answers", answers({ activityColors: {} }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(entry(), { source, extensions: ["extensions/theme.ts"] }, "only the themes filter went");
  editEntry(() => source);
});

test("removing activityColors keeps a themes filter the person changed after setup, and says so", () => {
  assert.equal(setup("--answers", answers({ activityColors: COLORS })).status, 0);
  const source = entry().source;
  editEntry((e) => ({ ...e, themes: ["themes/Midnight.json"] }));
  const r = setup("--answers", answers({ activityColors: {} }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(entry(), { source, themes: ["themes/Midnight.json"] });
  assert.match(r.stdout, /Kept the themes filter you set/);
  editEntry(() => source);
});

test("uninstall removes the theme file and the filter with the package", () => {
  assert.equal(setup("--answers", answers({ activityColors: COLORS })).status, 0);
  assert.ok(existsSync(themeFile));
  const r = setup("--uninstall");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(themeFile), false);
  assert.equal(entry(), undefined);
  assert.equal(existsSync(join(agent, "pi-midnight.install.json")), false);
});

test("a label color other than the default writes the theme copy with it for headings, and going back undoes it", () => {
  assert.equal(setup("--answers", answers({})).status, 0, "installed with the default label");
  assert.equal(existsSync(themeFile), false, "the default label needs no copy");
  const before = readFileSync(join(agent, "settings.json"), "utf8");
  const r = setup("--answers", answers({ label: { text: "WORK", color: "#FF0033" } }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const written = JSON.parse(readFileSync(themeFile, "utf8"));
  assert.deepEqual(written, { ...packageTheme, vars: { ...packageTheme.vars, label: "#FF0033" } });
  assert.deepEqual(entry().themes, [], "the package's entry loads none of its own themes");
  assert.equal(setup("--check").status, 0);
  // The default label color needs no copy: setup removes it and puts Pi's settings back as they were.
  const back = setup("--answers", answers({ label: { text: "WORK", color: "#FFB347" } }));
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.equal(existsSync(themeFile), false);
  const after = readFileSync(join(agent, "settings.json"), "utf8");
  assert.deepEqual(JSON.parse(after).packages, JSON.parse(before).packages, "the package's entry is as Pi wrote it");
  assert.equal(setup("--check").status, 0);
});

test("uninstall removes a theme copy written for the label color", () => {
  assert.equal(setup("--answers", answers({ label: { text: "WORK", color: "#FF0033" } })).status, 0);
  assert.ok(existsSync(themeFile));
  const r = setup("--uninstall");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(themeFile), false);
  assert.equal(entry(), undefined);
  assert.equal(setup("--answers", answers({})).status, 0, "installed again for the next test");
});

function freshActivityEnv() {
  const base = tempDir("activity-bytes-");
  const agentDir = join(base, "agent");
  const settingsFile = join(agentDir, "settings.json");
  const userMidnight = join(agentDir, "themes", "Midnight.json");
  const userZenith = join(agentDir, "themes", "Zenith.json");
  const localEnv = {
    ...env,
    PI_CODING_AGENT_DIR: agentDir,
    PI_MIDNIGHT_VSCODE_SETTINGS: join(base, "no-vscode.json"),
  };
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(settingsFile, JSON.stringify({ theme: "dark" }));
  const run = (...args) => spawnSync(join(repo, "script/setup"), args, { env: localEnv, encoding: "utf8", input: "" });
  const writeAnswers = (value) => {
    const path = join(base, `answers-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(
      path,
      JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: false, font: false }, ...value }),
    );
    return path;
  };
  const escapedSource = JSON.stringify(repo).replace(
    /\/([a-z])/,
    (_, ch) => `/\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  assert.ok(escapedSource.includes("\\u"), `expected an escape in ${escapedSource}`);
  return { base, agentDir, settingsFile, userMidnight, userZenith, run, writeAnswers, escapedSource };
}

test("setting and removing activityColors preserves every unrelated byte inside a package object", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const before =
    `{\n` +
    `  "theme":  "Midnight",\n` +
    `  "note": "caf\\u00e9",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "extensions": [  "extensions/theme.ts"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  const add = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(add.status, 0, add.stdout + add.stderr);
  const withFilter = readFileSync(f.settingsFile, "utf8");
  assert.ok(withFilter.includes(`"source":  ${f.escapedSource}`), withFilter);
  assert.ok(withFilter.includes('"extensions": [  "extensions/theme.ts"  ]'), withFilter);
  assert.ok(withFilter.includes('"note": "caf\\u00e9"'), withFilter);
  assert.deepEqual(JSON.parse(withFilter).packages[0].themes, []);
  const remove = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(remove.status, 0, remove.stdout + remove.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "whole settings.json restored byte for byte");
});

test("replacing and restoring an existing themes filter preserves every unrelated byte and escape", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const rawThemes = '[\n        "themes\\/Midnight.json",\n        "themes/\\u005aenith.json"\n      ]';
  const before =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": ${rawThemes},\n` +
    `      "extensions": [  "extensions/theme.ts"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  const add = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(add.status, 0, add.stdout + add.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before.replace(rawThemes, "[]"));
  const remove = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(remove.status, 0, remove.stdout + remove.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "existing themes filter restored byte for byte");
});

test("a plain string package entry keeps its escape spelling and restores byte for byte", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const before = `{\n  "theme": "Midnight",\n  "packages": [  ${f.escapedSource}  ]\n}\n`;
  writeFileSync(f.settingsFile, before);
  const add = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(add.status, 0, add.stdout + add.stderr);
  const filtered = readFileSync(f.settingsFile, "utf8");
  assert.ok(filtered.includes(`"source":${f.escapedSource}`), filtered);
  const remove = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(remove.status, 0, remove.stdout + remove.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "plain string entry restored byte for byte");
});

test("re-running setup with custom colors keeps a themes filter the user edited after setup", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const custom = readFileSync(f.settingsFile, "utf8").replace(
    '"themes":[]',
    '"themes": [  "themes\\/Midnight.json"  ]',
  );
  // Handle formatted settings.json too (pi install writes pretty JSON, setKey may write compact).
  const before = readFileSync(f.settingsFile, "utf8");
  const edited =
    custom !== before ? custom : before.replace(/"themes":\s*\[\s*\]/, '"themes": [  "themes\\/Midnight.json"  ]');
  assert.notEqual(edited, before, `found themes filter to edit in:\n${before}`);
  writeFileSync(f.settingsFile, edited);

  const rerun = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "user's edited themes filter stayed byte for byte");
  assert.match(rerun.stdout, /Kept the themes filter you set/);

  const checked = f.run("--check");
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /note: kept the themes filter you set/);

  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "undo also kept the user's edited themes filter");
  assert.match(undo.stdout, /Kept the themes filter you set/);
  assert.equal(existsSync(f.userMidnight), false);
  assert.equal(existsSync(f.userZenith), false);
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
});

const packageRelativeSource = (f) => {
  const pkg = JSON.parse(readFileSync(f.settingsFile, "utf8")).packages;
  const entryObj = pkg.find((p) => resolve(f.agentDir, typeof p === "string" ? p : p.source) === repo);
  return typeof entryObj === "string" ? entryObj : entryObj.source;
};

test("legacy install without themesFilter keeps a user-edited nonempty filter when setup re-runs, checks, or undoes", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const source = packageRelativeSource(f);
  // Simulate an earlier version's install record: has userTheme, userThemes, packageEntry, no themesFilter flag.
  const recordFile = join(f.agentDir, "pi-midnight.install.json");
  const record = JSON.parse(readFileSync(recordFile, "utf8"));
  delete record.themesFilter;
  delete record.packageThemesRaw;
  record.packageEntry = source;
  writeFileSync(recordFile, JSON.stringify(record));
  const edited =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": [  "themes\\/Midnight.json"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, edited);

  const rerun = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "legacy user edit stayed byte for byte");
  assert.match(rerun.stdout, /Kept the themes filter you set/);

  const checked = f.run("--check");
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /note: kept the themes filter you set/);

  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "undo kept legacy user edit byte for byte");
  assert.match(undo.stdout, /Kept the themes filter you set/);
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
  assert.equal(existsSync(f.userMidnight), false);
  assert.equal(existsSync(f.userZenith), false);
});

test("legacy install with saved nonempty themes keeps a different user edit instead of overwriting it", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const source = packageRelativeSource(f);
  const recordFile = join(f.agentDir, "pi-midnight.install.json");
  const record = JSON.parse(readFileSync(recordFile, "utf8"));
  delete record.themesFilter;
  delete record.packageThemesRaw;
  record.packageEntry = { source, themes: ["themes/Zenith.json"] };
  writeFileSync(recordFile, JSON.stringify(record));
  const edited =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": [  "themes\\/Midnight.json"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, edited);

  const rerun = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "different user edit stayed byte for byte");
  assert.match(rerun.stdout, /Kept the themes filter you set/);

  const checked = f.run("--check");
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /note: kept the themes filter you set/);

  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "undo kept different user edit byte for byte");
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
});

test("pre-existing empty themes filter is preserved on undo, kept when edited, and undo does not claim Pi loads its own themes", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const preexisting =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": [  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, preexisting);

  const add = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(add.status, 0, add.stdout + add.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), preexisting, "pre-existing empty filter untouched");
  assert.equal(f.run("--check").status, 0);

  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), preexisting, "pre-existing empty filter not removed on undo");
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);

  // Install again with pre-existing empty filter, then edit to nonempty: setup must keep that user edit too.
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const edited = preexisting.replace("[  ]", '[  "themes\\/Midnight.json"  ]');
  writeFileSync(f.settingsFile, edited);
  const rerun = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(rerun.status, 0, rerun.stdout + rerun.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited, "edit to pre-existing empty filter stayed byte for byte");
  assert.match(rerun.stdout, /Kept the themes filter you set/);
  const checked = f.run("--check");
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
  assert.match(checked.stdout, /note: kept the themes filter you set/);
  const undoEdited = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undoEdited.status, 0, undoEdited.stdout + undoEdited.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), edited);
  assert.doesNotMatch(undoEdited.stdout, /loads the package's own themes/);
});

test("restoring a pre-existing nonempty themes filter does not claim Pi loads its own themes", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const before =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": ["themes/Zenith.json"]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before);
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
});

test("legacy pre-existing empty filter stays untouched on undo and does not claim Pi loads its own themes", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({ activityColors: COLORS })).status, 0);
  const source = packageRelativeSource(f);
  const before =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": [  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  const recordFile = join(f.agentDir, "pi-midnight.install.json");
  const record = JSON.parse(readFileSync(recordFile, "utf8"));
  delete record.themesFilter;
  delete record.packageThemesRaw;
  record.packageEntry = { source, themes: [] };
  writeFileSync(recordFile, JSON.stringify(record));

  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "legacy empty filter preserved byte for byte");
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);
});

test("an interrupted setup before applying the filter recovers on rerun and undoes without false messages", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const before =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  ${f.escapedSource},\n` +
    `      "themes": [  "themes\\/Zenith.json"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  const stopped = spawnSync(join(repo, "script/setup"), ["--answers", f.writeAnswers({ activityColors: COLORS })], {
    env: {
      ...env,
      PI_CODING_AGENT_DIR: f.agentDir,
      PI_MIDNIGHT_VSCODE_SETTINGS: join(f.base, "no-vscode.json"),
      PI_MIDNIGHT_TEST_STOP_AFTER: "user-theme",
    },
    encoding: "utf8",
    input: "",
  });
  assert.equal(stopped.status, 137);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "stopped before changing settings.json");
  const undo = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undo.status, 0, undo.stdout + undo.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before);
  assert.doesNotMatch(undo.stdout, /Kept the themes filter you set/);
  assert.doesNotMatch(undo.stdout, /loads the package's own themes/);

  // Re-run after interruption finishes applying the filter and reverts byte for byte on undo.
  const stoppedAgain = spawnSync(
    join(repo, "script/setup"),
    ["--answers", f.writeAnswers({ activityColors: COLORS })],
    {
      env: {
        ...env,
        PI_CODING_AGENT_DIR: f.agentDir,
        PI_MIDNIGHT_VSCODE_SETTINGS: join(f.base, "no-vscode.json"),
        PI_MIDNIGHT_TEST_STOP_AFTER: "user-theme",
      },
      encoding: "utf8",
      input: "",
    },
  );
  assert.equal(stoppedAgain.status, 137);
  const resume = f.run("--answers", f.writeAnswers({ activityColors: COLORS }));
  assert.equal(resume.status, 0, resume.stdout + resume.stderr);
  assert.deepEqual(JSON.parse(readFileSync(f.settingsFile, "utf8")).packages[0].themes, []);
  const undoAfterResume = f.run("--answers", f.writeAnswers({ activityColors: {} }));
  assert.equal(undoAfterResume.status, 0, undoAfterResume.stdout + undoAfterResume.stderr);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before);
  assert.doesNotMatch(undoAfterResume.stdout, /loads the package's own themes/);
});

test("a custom label color added on a styled settings file restores byte for byte when reset to default", () => {
  const f = freshActivityEnv();
  assert.equal(f.run("--answers", f.writeAnswers({})).status, 0);
  const before =
    `{\n` +
    `  "theme": "Midnight",\n` +
    `  "packages": [\n` +
    `    { "source":  ${f.escapedSource}, "extensions": [ "extensions/theme.ts" ] }\n` +
    `  ]\n` +
    `}\n`;
  writeFileSync(f.settingsFile, before);
  const add = f.run("--answers", f.writeAnswers({ label: { text: "WORK", color: "#FF0033" } }));
  assert.equal(add.status, 0, add.stdout + add.stderr);
  assert.equal(existsSync(f.userMidnight), true);
  assert.equal(existsSync(f.userZenith), true);
  const back = f.run("--answers", f.writeAnswers({ label: { text: "WORK", color: "#FFB347" } }));
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.equal(existsSync(f.userMidnight), false);
  assert.equal(existsSync(f.userZenith), false);
  assert.equal(readFileSync(f.settingsFile, "utf8"), before, "whole settings.json restored byte for byte");
});

test("Pi loads the theme setup wrote, and a card's label takes its color from activityColors", async () => {
  const { screenFromRaw } = await import("../visual/screen.mjs");
  // "tool" is the activity of every tool without a card of its own, so this recolors such a card's label.
  assert.equal(setup("--answers", answers({ activityColors: { tool: "#123456" } })).status, 0);
  const cwd = join(root, "cwd");
  mkdirSync(cwd, { recursive: true });
  const at = "2026-11-09T10:00:00.000Z";
  const lines = [
    { type: "session", version: 3, id: "01a1fixture-0000-7000-8000-000000000001", timestamp: at, cwd },
    {
      type: "message",
      id: "u1",
      parentId: null,
      timestamp: at,
      message: { role: "user", content: [{ type: "text", text: "Look it up." }], timestamp: 0 },
    },
    {
      type: "message",
      id: "a1",
      parentId: "u1",
      timestamp: at,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "t1", name: "example_lookup", arguments: { query: "x" } }],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-6.1-sol",
        stopReason: "toolUse",
        timestamp: 0,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
    },
    {
      type: "message",
      id: "r1",
      parentId: "a1",
      timestamp: at,
      message: {
        role: "toolResult",
        toolCallId: "t1",
        toolName: "example_lookup",
        content: [{ type: "text", text: "found" }],
        isError: false,
        timestamp: 0,
      },
    },
  ];
  const session = join(root, "session.jsonl");
  writeFileSync(session, `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  assert.equal(piSettings().radiusIntroShown, true, "the test starts on the card, not the introduction");
  const raw = join(root, "screen.raw");
  const run = spawnSync("python3", [join(repo, "test/visual/pty-run.py"), agent, cwd, session, "100", "30", raw, "5"], {
    env: { ...env, COLORTERM: "truecolor" },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  const screen = await screenFromRaw(readFileSync(raw), 100, 30);
  const row = screen.lines.find((l) => l.text.includes("TOOL:"));
  assert.ok(row, screen.lines.map((l) => l.text).join("\n"));
  const at0 = row.text.indexOf("TOOL:");
  assert.equal(row.cells[at0][1], "123456", "the label is in the activity color");
  assert.ok(!screen.lines.some((l) => /collision/i.test(l.text)), "Pi loads one theme named Midnight");
  assert.equal(setup("--uninstall").status, 0);
});
