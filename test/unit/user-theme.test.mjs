import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  packageEntryIndex,
  packageTheme,
  refreshUserTheme,
  themesFiltered,
  userThemePath,
  userThemeText,
} from "../../lib/user-theme.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const COLORS = { "example-cards": "#168a7a" };
function agentFolder(record) {
  const agent = tempDir("user-theme-");
  const env = { PI_CODING_AGENT_DIR: agent };
  if (record) writeFileSync(join(agent, "pi-midnight.install.json"), JSON.stringify(record(userThemePath(env))));
  return env;
}

test("the theme file setup wrote is brought up to date when the package theme or the colors change", () => {
  const env = agentFolder((path) => ({ userTheme: path }));
  const path = userThemePath(env);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, userThemeText({ ...packageTheme(), vars: { old: "#000000" } }, COLORS));
  assert.equal(refreshUserTheme({ activityColors: COLORS }, env), "updated");
  assert.equal(readFileSync(path, "utf8"), userThemeText(packageTheme(), COLORS));
  assert.equal(refreshUserTheme({ activityColors: COLORS }, env), "current", "no write when nothing changed");
  assert.equal(refreshUserTheme({ activityColors: { "example-cards": "#111111" } }, env), "updated");
  assert.match(readFileSync(path, "utf8"), /"activity.example-cards": "#111111"/);
});

test("a theme file setup did not write is left alone", () => {
  const env = agentFolder();
  const path = userThemePath(env);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "mine");
  assert.equal(refreshUserTheme({ activityColors: COLORS }, env), "skipped");
  assert.equal(readFileSync(path, "utf8"), "mine");
});

test("without activity colors or a label override, no theme copy is written", () => {
  const env = agentFolder((path) => ({ userTheme: path }));
  assert.equal(refreshUserTheme(undefined, env), "skipped");
  assert.equal(refreshUserTheme({ activityColors: {} }, env), "skipped");
  assert.equal(refreshUserTheme({ activityColors: { "Bad Name": "#123456" } }, env), "skipped");
  assert.equal(existsSync(userThemePath(env)), false);
});

test("Pi's npm identity matches this package at any version or tag and leaves lookalikes alone", () => {
  const repo = "/home/example/checkout";
  const env = { PI_CODING_AGENT_DIR: "/home/example/agent" };
  for (const source of [
    "npm:pi-midnight",
    "npm:pi-midnight@1.0.0",
    "npm:pi-midnight@^1.2.3",
    "npm:pi-midnight@latest",
  ]) {
    assert.equal(packageEntryIndex([source], repo, env), 0, source);
    assert.equal(packageEntryIndex([{ source, themes: ["themes/Midnight.json"] }], repo, env), 0, source);
  }
  const lookalikes = [
    "npm:pi-midnight-extra",
    "npm:@scope/pi-midnight@1.0.0",
    "npm:other/pi-midnight",
    "/home/example/pi-midnight",
    "/home/example/checkout/../pi-midnight",
  ];
  assert.equal(packageEntryIndex(lookalikes, repo, env), -1);
  assert.equal(packageEntryIndex(["/home/example/checkout"], repo, env), 0, "the exact local path still matches");
  assert.equal(packageEntryIndex(["../checkout"], repo, env), 0);
});

test("a matching checkout takes precedence over npm, even through a symlink", () => {
  const agent = tempDir("linked-checkout-");
  const env = { PI_CODING_AGENT_DIR: agent };
  const checkout = join(agent, "checkout");
  mkdirSync(checkout);
  symlinkSync(checkout, join(agent, "alias"), "dir");
  const npm = { source: "npm:pi-midnight@1.0.0", themes: [] };
  for (const source of ["checkout", "alias"]) {
    const local = { source, themes: ["themes/Zenith.json"] };
    for (const entries of [
      [npm, local],
      [local, npm],
    ]) {
      assert.equal(packageEntryIndex(entries, checkout, env), entries.indexOf(local));
      assert.equal(themesFiltered(entries, checkout, env), false);
    }
  }
});

test("the themes filter is read from the npm entry and not from a lookalike", () => {
  const repo = "/home/example/checkout";
  const env = { PI_CODING_AGENT_DIR: "/home/example/agent" };
  assert.equal(
    themesFiltered([{ source: "npm:pi-midnight@1.0.0", themes: [] }], repo, env),
    true,
    "a filtered npm entry counts",
  );
  assert.equal(
    themesFiltered([{ source: "npm:pi-midnight@1.0.0", themes: ["themes/Midnight.json"] }], repo, env),
    false,
  );
  assert.equal(themesFiltered([{ source: "npm:pi-midnight-extra", themes: [] }], repo, env), false);
});

test("the generated theme passes Pi's theme check", async () => {
  const { piRoot } = await import("../helpers/pi-runtime.mjs");
  const { validateThemeJson } = await import(join(piRoot, "dist/modes/interactive/theme/theme-schema.js"));
  validateThemeJson("Midnight", JSON.parse(userThemeText(packageTheme(), COLORS)));
});
