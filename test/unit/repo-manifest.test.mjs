import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const manifest = JSON.parse(readFileSync(new URL("../../repo.json", import.meta.url), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

/**
 * @param {any} manifest
 * @returns {string[]}
 */
function deriveManifestKeys(manifest) {
  const repo = manifest.name;
  /** @type {string[]} */
  const keys = [];
  const seen = new Set();
  /** @param {unknown[]} tuple */
  const record = (tuple) => {
    const key = JSON.stringify(tuple);
    assert.ok(!seen.has(key), `duplicate structured capability key: ${key}`);
    seen.add(key);
    keys.push(key);
  };
  for (const cmd of manifest.commands ?? []) {
    record(["cli", repo, cmd.name]);
    for (const opt of cmd.options ?? []) {
      record(["cli-option", repo, cmd.name, [], opt]);
    }
    /** @type {{ path: string[], node: any }[]} */
    const stack = [...(cmd.subcommands ?? [])].reverse().map((sub) => ({ path: [sub.name], node: sub }));
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) break;
      const { path, node } = current;
      record(["cli-subcommand", repo, cmd.name, path]);
      for (const opt of node.options ?? []) {
        record(["cli-option", repo, cmd.name, path, opt]);
      }
      for (const child of [...(node.subcommands ?? [])].reverse()) {
        stack.push({ path: [...path, child.name], node: child });
      }
    }
  }
  for (const tool of manifest.pi_tools ?? []) {
    record(["pi-tool", repo, tool.name]);
  }
  for (const slash of manifest.slash_commands ?? []) {
    record(["slash-command", repo, slash.name]);
  }
  return keys.sort();
}

/**
 * @param {any} manifest
 * @param {string[]} expectedKeys
 */
function assertManifestMatchesCode(manifest, expectedKeys) {
  const actualKeys = deriveManifestKeys(manifest);
  const actualSet = new Set(actualKeys);
  const expectedSet = new Set(expectedKeys);
  const missing = expectedKeys.filter((k) => !actualSet.has(k));
  const extra = actualKeys.filter((k) => !expectedSet.has(k));
  assert.equal(
    missing.length === 0 && extra.length === 0,
    true,
    `repo.json structured keys drifted from code: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`,
  );
}

async function deriveCodeKeys() {
  /** @type {string[]} */
  const keys = [];
  for (const [binName, binPath] of Object.entries(pkg.bin ?? {})) {
    keys.push(JSON.stringify(["cli", manifest.name, binName]));
    // A command's options are the flags its own --help lists.
    const help = spawnSync(process.execPath, [fileURLToPath(new URL(`../../${binPath}`, import.meta.url)), "--help"], {
      encoding: "utf8",
    });
    for (const flag of new Set(help.stdout.match(/(?<![\w-])--[a-z][a-z-]*/g) ?? []))
      keys.push(JSON.stringify(["cli-option", manifest.name, binName, [], flag]));
  }
  const fakePi = /** @type {any} */ ({
    on() {},
    events: { on: () => () => {}, emit() {} },
    registerTool: (/** @type {any} */ tool) => {
      keys.push(JSON.stringify(["pi-tool", manifest.name, tool.name]));
    },
    registerCommand: (/** @type {string} */ name) => {
      keys.push(JSON.stringify(["slash-command", manifest.name, `/${name}`]));
    },
    registerMarkdownTransformer() {},
    registerToolRenderer() {},
    registerMessageRenderer() {},
    registerShortcut() {},
    getThinkingLevel: () => "medium",
    getMcpServers: () => [],
  });
  for (const relPath of pkg.pi?.extensions ?? []) {
    const mod = await import(new URL(`../../${relPath}`, import.meta.url).href);
    mod.default(fakePi);
  }
  return keys.sort();
}

test("repo.json structured capability keys match pi-midnight package and extensions", async () => {
  assert.deepEqual(
    manifest.commands.map((/** @type {any} */ command) => command.name),
    Object.keys(pkg.bin ?? {}),
  );
  assert.deepEqual(manifest.pi_tools, []);
  assert.deepEqual(manifest.slash_commands, []);
  const expected = await deriveCodeKeys();
  assertManifestMatchesCode(manifest, expected);
});

test("manifest drift check fails on both undeclared code registrations and extra manifest declarations", async () => {
  const expected = await deriveCodeKeys();
  const undeclaredTool = [...expected, JSON.stringify(["pi-tool", "pi-midnight", "undeclared_tool"])];
  assert.throws(
    () => assertManifestMatchesCode(manifest, undeclaredTool),
    (err) =>
      err instanceof Error &&
      err.message.includes("missing=[") &&
      err.message.includes('["pi-tool","pi-midnight","undeclared_tool"]'),
  );
  const undeclaredSlash = [...expected, JSON.stringify(["slash-command", "pi-midnight", "/undeclared"])];
  assert.throws(
    () => assertManifestMatchesCode(manifest, undeclaredSlash),
    (err) =>
      err instanceof Error &&
      err.message.includes("missing=[") &&
      err.message.includes('["slash-command","pi-midnight","/undeclared"]'),
  );
  const extraTool = structuredClone(manifest);
  extraTool.pi_tools = [{ name: "phantom_tool", does: "Extra manifest tool" }];
  assert.throws(
    () => assertManifestMatchesCode(extraTool, expected),
    (err) =>
      err instanceof Error &&
      err.message.includes("extra=[") &&
      err.message.includes('["pi-tool","pi-midnight","phantom_tool"]'),
  );
  const extraSlash = structuredClone(manifest);
  extraSlash.slash_commands = [{ name: "/phantom", does: "Extra manifest command" }];
  assert.throws(
    () => assertManifestMatchesCode(extraSlash, expected),
    (err) =>
      err instanceof Error &&
      err.message.includes("extra=[") &&
      err.message.includes('["slash-command","pi-midnight","/phantom"]'),
  );
});
