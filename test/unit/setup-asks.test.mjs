// Fresh setup uses the default label. Reconfiguration also offers the label's text and color.
// script/check compares the settings table in test/unit/document-tables.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("fresh setup asks only for the theme, and --reconfigure asks for the theme and the label's text and color", () => {
  const setup = read("script/setup.mjs");
  const body = /async function askQuestions\([\s\S]*?\n}\n/.exec(setup)?.[0] ?? "";
  assert.ok(body, "found askQuestions");
  assert.equal(
    (body.match(/askTheme\(|rl\.question\(|askColor\(/g) ?? []).length,
    3,
    "one prompt for the theme, plus text and color for --reconfigure",
  );
  assert.match(body, /questionCount\(1, "Pi's theme"\)/, "fresh install announces one theme question");
  assert.match(body, /questionCount\(3, "Pi's theme and status line"\)/, "--reconfigure announces three questions");
  assert.match(body, /if \(reconfigure\)/, "label prompts run only when reconfiguring");
  assert.doesNotMatch(body, /folders\.push|keepStatusColors/);
});

test("the README links to the status color defaults and setup agrees with Settings", () => {
  const readme = read("README.md");
  assert.match(readme, /\]\(docs\/settings\.md#pi-midnightjson\)/);
  const row = read("docs/settings.md")
    .split("\n")
    .find((l) => l.startsWith("| `keepStatusColors`"));
  const messages = JSON.parse(read("lib/messages.json"));
  for (const [where, text] of [
    ["docs/settings.md", row ?? ""],
    ["setup", messages.statusColors ?? ""],
  ])
    assert.match(text, /Other extensions' status text appears in gray\. Context meters keep their own colors\./, where);
});

test("setup's label-color question says the color is for the label, headings, the mark beside your messages, and optional VS Code accents", () => {
  const body = /async function askQuestions\([\s\S]*?\n}\n/.exec(read("script/setup.mjs"))?.[0] ?? "";
  const text = body.replace(/"\);\n\s*say\("/g, " ");
  assert.match(
    text,
    /The label's color also colors reply headings, the left band beside messages you send, and optional VS Code accents\./,
  );
  assert.match(text, /The thin lines above and below each message fade toward the background\./);
});
