// The providers that readerFor gives a reader must match READ_PROVIDERS. The provider
// table comparisons are in test/unit/document-tables.mjs, which script/check runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { READ_PROVIDERS, readerFor } from "../../lib/usage-readers.mjs";

const readme = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../README.md"), "utf8");

test("READ_PROVIDERS lists exactly the providers that readerFor gives a reader", () => {
  // Every Pi sign-in is active, including OpenAI Codex (legacy), so each provider gets its widest chance.
  const registry = { isUsingOAuth: () => true, getAll: () => [{ provider: "openai-codex", id: "gpt-6.1-sol" }] };
  const reference = readFileSync(new URL("../../docs/reference.md", import.meta.url), "utf8");
  const named = [...`${readme}\n${reference}`.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]);
  const candidates = new Set([...named, ...READ_PROVIDERS, "anthropic", "google", "deepseek", "openrouter"]);
  const accepted = [...candidates].filter((provider) => readerFor({ provider, id: "m" }, registry)).sort();
  assert.deepEqual(accepted, [...READ_PROVIDERS].sort());
});

test("the README links each companion once or records why there are no links", () => {
  const heading = "## Works well with";
  const sections = readme.split(/^## Works well with$/m);
  if (sections.length === 1) {
    const guide = readFileSync(new URL("../../AGENTS.md", import.meta.url), "utf8");
    assert.match(guide, /^\| `## Works well with` \| [^|]+ \|$/m);
    return;
  }
  assert.equal(sections.length, 2, heading);
  const section = sections[1];
  assert.doesNotMatch(section, /^## /m, "the section is last");
  assert.match(section, /pi-midnight needs none of them, and none of them needs pi-midnight\./);
  const entries = section.split("\n").filter((line) => line.startsWith("- "));
  assert.ok(entries.length > 0, "omit an empty section");
  const linked = new Set();
  for (const entry of entries) {
    const links = [...entry.matchAll(/\]\(https:\/\/github\.com\/[\w-]+\/([\w-]+)\)/g)];
    assert.equal(links.length, 1, entry);
    linked.add(links[0][1]);
  }
  assert.equal(linked.size, entries.length, "no repeated companion");
});

test("archive users can follow the README to the theme update instructions", () => {
  const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
  const section = /### Install without cloning\n([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
  assert.match(section, /`script\/setup`/);
  assert.match(readme, /\]\(docs\/settings\.md#activity-colors\)/);
  const settings = readFileSync(new URL("../../docs/settings.md", import.meta.url), "utf8");
  const colors = settings.split("## Activity colors\n")[1]?.split("\n## ")[0] ?? "";
  assert.match(colors, /`label\.color`.*`activityColors`.*`script\/setup`/);
  assert.match(colors, /`\/reload`/);
  const reference = readFileSync(new URL("../../docs/reference.md", import.meta.url), "utf8");
  const headings = /## Headings and inline code\n([\s\S]*?)\n## /.exec(reference)?.[1] ?? "";
  assert.match(headings, /without `script\/setup`/);
});
