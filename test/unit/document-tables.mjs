// Document-table comparisons, run by script/check through the unit runtime. This file sits outside the
// test/unit/*.test.mjs glob so a full run compares the tables once, in script/check, and the unit job does not
// repeat them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { READ_PROVIDERS } from "../../lib/usage-readers.mjs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

const reference = read("docs/reference.md");
const section = reference.split("### Providers and billing\n")[1]?.split("\n### ")[0] ?? "";
const rows = section.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("|---"));

test("every provider this package reads has a reference row saying it shows plan and allowance", () => {
  assert.ok(READ_PROVIDERS.length > 0);
  for (const provider of READ_PROVIDERS) {
    const row = rows.find((r) => r.includes(`\`${provider}\``));
    assert.ok(row, `Reference has no row for ${provider}`);
    assert.match(row, /plan and allowance left/, provider);
  }
});

test("no reference row claims plan and allowance for a Pi sign-in this package does not read", () => {
  for (const row of rows.filter((r) => /plan and allowance left/.test(r) && /Pi sign-in/.test(r))) {
    const ids = [...row.split("|")[1].matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]);
    for (const id of ids)
      assert.ok(READ_PROVIDERS.includes(id), `Reference says ${id} shows figures, but nothing reads it`);
  }
});

const ASKED = ["theme"];
const RECONFIGURE_ONLY = ["label.text", "label.color"];
const NOT_ASKED = ["folders", "keepStatusColors", "keepToolDisplays", "activityColors", "localProviders"];

test("docs/settings.md and repo.json match which settings setup asks for", () => {
  const table = read("docs/settings.md").split("## Answers file")[0];
  const prefs = JSON.parse(read("repo.json")).preferences;
  for (const key of [...ASKED, ...RECONFIGURE_ONLY, ...NOT_ASKED]) {
    const row = table.split("\n").find((l) => l.startsWith(`| \`${key}\``));
    assert.ok(row, `docs/settings.md has a row for ${key}`);
    const expected = ASKED.includes(key)
      ? /\| Yes \|$/
      : RECONFIGURE_ONLY.includes(key)
        ? /\| No \(only with `--reconfigure`\) \|$/
        : /\| No \|$/;
    assert.match(row, expected, key);
    const pref = prefs.find((p) => p.key === key);
    assert.ok(pref, `repo.json names ${key}`);
    if (NOT_ASKED.includes(key)) assert.match(pref.question, /setup does not ask$/, key);
    else if (RECONFIGURE_ONLY.includes(key)) assert.match(pref.question, /--reconfigure/, key);
    else assert.doesNotMatch(pref.question, /setup does not ask/, key);
  }
});

test("the activity tables in docs/for-package-authors.md list the built-in kinds apart from the packages, each keyed as in the theme", () => {
  const docs = read("docs/for-package-authors.md");
  const start = docs.indexOf("The Midnight theme names these built-in activity colors:");
  assert.ok(start >= 0, "the docs introduce the built-in table");
  const tables = [...docs.slice(start).matchAll(/^\| Var \| Color \| Activity \|\n((?:^\|.*\|\n)+)/gm)].map((m) =>
    Object.fromEntries([...m[1].matchAll(/^\| `(activity\.[^`]+)` \| `([^`]+)` \|/gm)].map((r) => [r[1], r[2]])),
  );
  assert.equal(tables.length, 2, "the docs have a built-in table and a package table");
  const [builtins, packages] = tables;
  assert.deepEqual(Object.keys(builtins).sort(), ["activity.files", "activity.skill", "activity.tool"]);
  assert.ok(Object.keys(packages).length > 0, "the package table names the packages' colors");
  for (const key of Object.keys(packages)) assert.ok(!(key in builtins), `${key} is listed once, as a package color`);
  assert.ok("activity.todo-list" in packages, "the to-do color is keyed by the package name");
  assert.ok(!("activity.todo" in builtins) && !("activity.todo" in packages), "no generic to-do key remains");
  const documented = { ...builtins, ...packages };
  const vars = JSON.parse(read("themes/Midnight.json")).vars;
  const themed = Object.fromEntries(Object.entries(vars).filter(([k]) => k.startsWith("activity.")));
  for (const key of Object.keys(themed)) assert.ok(key in documented, `the docs' tables leave out ${key}`);
  for (const key of Object.keys(documented)) assert.ok(key in themed, `the theme leaves out ${key}`);
  for (const [key, value] of Object.entries(themed)) {
    const shown = documented[key];
    if (typeof value === "string" && value.startsWith("#")) assert.equal(shown.toUpperCase(), value.toUpperCase(), key);
    else assert.equal(shown, value, key);
  }
});
