// Setup's edits to Pi's settings file change only the key they name. Adding the "theme" key, replacing its value
// and removing it again leave every other byte of the file as it was, apart from the key itself and one comma.
// Pi reads that file with JSON.parse, so the editor accepts strict JSON only: no comments, no trailing commas.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getRawValue, setKey, setRawKey } from "../../lib/pi-settings.mjs";

const BOM = "﻿";
const FILES = {
  "one line": '{"defaultProvider":"openai","packages":["../x"]}',
  "hand-styled, no theme": '{\n    "defaultProvider":"openai",\n\t"note": "caf\\u00e9 \\"q\\"",\n    "packages": []\n}',
  "with a byte-order mark": `${BOM}{\n  "a": 1\n}\n`,
  "trailing newline": '{\n  "a": 1\n}\n',
  "no trailing newline": '{\n  "a": 1\n}',
  "empty object": "{}",
  "empty object, spaced": "{\n}\n",
};

for (const [name, text] of Object.entries(FILES)) {
  test(`adding "theme" to a file (${name}) adds only the key, and removing it gives the file back`, () => {
    const added = setKey(text, ["theme"], "Midnight");
    const parsed = JSON.parse(added.replace(BOM, ""));
    assert.equal(parsed.theme, "Midnight");
    // Every other byte is the same: take out the key, its value and one comma with its space.
    const without = added.replace(/"theme": "Midnight"(, )?/, "");
    assert.equal(without, text);
    assert.equal(setKey(added, ["theme"], undefined), text, "removing the key restores the exact text");
  });
}

test("replacing the theme's value changes only the value", () => {
  for (const text of [
    '{"theme":"dark","a":1}',
    '{\n    "a":1,   "theme": "dark",\n\t"b": 2\n}',
    `${BOM}{ "theme" : "dark" }`,
  ]) {
    const set = setKey(text, ["theme"], "Midnight");
    assert.equal(set, text.replace('"dark"', '"Midnight"'));
    assert.equal(setKey(set, ["theme"], "dark"), text);
  }
});

test("removing a theme the person had leaves only the key and one comma out", () => {
  const cases = [
    ['{"theme":"dark","a":1}', '{"a":1}'],
    ['{"a":1,"theme":"dark"}', '{"a":1}'],
    ['{\n  "a": 1,\n  "theme": "dark",\n  "b": 2\n}\n', '{\n  "a": 1,\n  "b": 2\n}\n'],
    ['{\n  "a": 1,\n  "theme": "dark"\n}\n', '{\n  "a": 1\n}\n'],
    ['{"theme":"dark"}', "{}"],
  ];
  for (const [text, want] of cases) assert.equal(setKey(text, ["theme"], undefined), want, text);
});

test("an entry inside a list is replaced in place, and every other byte stays", () => {
  const text = '{\n    "packages": [ "a",   "../pi-midnight" ],\n  "theme":"Midnight"\n}';
  const set = setKey(text, ["packages", 1], { source: "../pi-midnight", themes: [] });
  assert.equal(set, text.replace('"../pi-midnight"', '{"source":"../pi-midnight","themes":[]}'));
});

test("a file that is not a JSON object is refused, never rewritten", () => {
  for (const text of ["[1, 2]", '{"a": ', "not json"]) assert.throws(() => setKey(text, ["theme"], "Midnight"));
});

test("a file with comments or a trailing comma is refused, as Pi's own JSON.parse refuses it", () => {
  for (const text of [
    '{\n  "theme": "dark" /* keep */,\n  "a": 1\n}',
    '{\n  "theme": "dark" // keep\n  ,\n  "a": 1\n}',
    '{\n  // a comment\n  "a": 1\n}',
    '{"theme":"dark",}',
    '{\n  "theme": "dark",\n}\n',
  ])
    for (const value of ["Midnight", undefined])
      assert.throws(() => setKey(text, ["theme"], value), /not strict JSON/, JSON.stringify(text));
});

test("adding and removing a nested key preserves every unrelated byte inside the object", () => {
  const text =
    `${BOM}{\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  "../pi-\\u006didnight",\n` +
    `      "extensions": [  "extensions/theme.ts"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  const added = setKey(text, ["packages", 0, "themes"], []);
  assert.deepEqual(JSON.parse(added.replace(BOM, "")).packages[0].themes, []);
  assert.ok(added.includes('"source":  "../pi-\\u006didnight"'), "source spelling and spacing stay");
  assert.ok(added.includes('"extensions": [  "extensions/theme.ts"  ]'), "extensions spacing stays");
  assert.equal(setKey(added, ["packages", 0, "themes"], undefined), text, "removing restores exact bytes");
});

test("replacing and restoring a nested value with raw JSON preserves every unrelated byte and escape", () => {
  const rawThemes = '[\n        "themes\\/Midnight.json",\n        "themes/\\u005aenith.json"\n      ]';
  const text =
    `{\n` +
    `  "packages": [\n` +
    `    {\n` +
    `      "source":  "../pi-\\u006didnight",\n` +
    `      "themes": ${rawThemes},\n` +
    `      "extensions": [  "extensions/theme.ts"  ]\n` +
    `    }\n` +
    `  ]\n` +
    `}\n`;
  assert.equal(getRawValue(text, ["packages", 0, "themes"]), rawThemes);
  assert.equal(getRawValue(text, ["packages", 0, "missing"]), undefined);
  const replaced = setRawKey(text, ["packages", 0, "themes"], "[]");
  assert.equal(replaced, text.replace(rawThemes, "[]"));
  assert.equal(setRawKey(replaced, ["packages", 0, "themes"], rawThemes), text);
});

test("setRawKey refuses non-strict or multi-value raw JSON text", () => {
  const text = '{"packages":[{"source":"../pi-midnight","themes":[]}]}';
  for (const bad of ["[/*comment*/]", "[,]", "[] []", "not json", "[1,]"])
    assert.throws(() => setRawKey(text, ["packages", 0, "themes"], bad), /not strict JSON/, bad);
});

test("removing a key on its own CRLF line removes the full line break", () => {
  const text = '{\r\n  "theme": "dark",\r\n  "a": 1\r\n}\r\n';
  assert.equal(setKey(text, ["theme"], undefined), '{\r\n  "a": 1\r\n}\r\n');
});
