// repo.json lists every preference a person can set: each answer setup accepts and each setting in the examples.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("repo.json's preferences name every VS Code answer setup accepts and every setting in the documented examples", () => {
  const listed = new Set(JSON.parse(read("repo.json")).preferences.map((p) => p.key));
  const setup = read("script/setup.mjs");
  const vscode = JSON.parse(
    /\[("terminalColors"[^\]]*)\]\.includes\(key\)/.exec(setup)?.[0].replace(/\.includes\(key\)$/, "") ?? "[]",
  );
  assert.ok(vscode.length >= 3, "found setup's VS Code answers");
  for (const key of vscode) assert.ok(listed.has(`vscode.${key}`), `vscode.${key}`);
  const examples = `${read("README.md")}\n${read("docs/settings.md")}`;
  const settings = new Set();
  for (const block of examples.matchAll(/```json\n([\s\S]*?)```/g))
    for (const m of block[1].matchAll(/^\s{0,2}"(\w+)":/gm)) if (m[1] !== "vscode") settings.add(m[1]);
  assert.ok(settings.has("activityColors") && settings.has("keepToolDisplays"), [...settings].join(", "));
  for (const key of settings)
    assert.ok(
      listed.has(key) || [...listed].some((k) => k.startsWith(`${key}.`)),
      `${key} is not in repo.json's preferences`,
    );
});

test("package.json and repo.json carry the same one-sentence description", () => {
  const repo = JSON.parse(read("repo.json")).description;
  const manifest = JSON.parse(read("package.json")).description;
  assert.equal(manifest, repo);
  assert.equal(
    repo,
    "Midnight (dark) and Zenith (light) themes for Pi, with a status line, model and usage details, and expandable tool cards.",
  );
});
