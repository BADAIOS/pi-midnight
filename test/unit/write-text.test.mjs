// Writing a settings file in one step, when the file is a link or has a mode of its own.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { writeTextAtomic } from "../../lib/user-theme.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const mode = (/** @type {string} */ path) => statSync(path).mode & 0o777;

test("a linked file is written where it points, through a relative link and a second link", () => {
  const dir = tempDir("write-text-");
  mkdirSync(join(dir, "dotfiles"));
  const target = join(dir, "dotfiles", "settings.json");
  writeFileSync(target, "old");
  symlinkSync("dotfiles/settings.json", join(dir, "one"));
  symlinkSync("one", join(dir, "two"));
  writeTextAtomic(join(dir, "two"), "new");
  assert.equal(readFileSync(target, "utf8"), "new");
  for (const name of ["one", "two"]) assert.ok(lstatSync(join(dir, name)).isSymbolicLink(), name);
  assert.deepEqual(readdirSync(join(dir, "dotfiles")), ["settings.json"], "no temporary file is left");
});

test("a link to a file that is not there yet stays a link", () => {
  const dir = tempDir("write-text-");
  symlinkSync("later/settings.json", join(dir, "link"));
  writeTextAtomic(join(dir, "link"), "new");
  assert.ok(lstatSync(join(dir, "link")).isSymbolicLink());
  assert.equal(readFileSync(join(dir, "later", "settings.json"), "utf8"), "new");
});

test("a link to a file that is not there yet is followed from its real folder", () => {
  const dir = tempDir("write-text-");
  mkdirSync(join(dir, "dotfiles/pi"), { recursive: true });
  symlinkSync("dotfiles/pi", join(dir, "agent"));
  symlinkSync("../settings.json", join(dir, "dotfiles/pi/settings.json"));
  writeTextAtomic(join(dir, "agent/settings.json"), "new");
  assert.equal(existsSync(join(dir, "settings.json")), false, "written beside the linked folder");
  assert.equal(readFileSync(join(dir, "dotfiles/settings.json"), "utf8"), "new");
});

test("a file keeps its mode, whatever the umask", () => {
  const dir = tempDir("write-text-");
  for (const kept of [0o400, 0o444, 0o600, 0o640, 0o664]) {
    const path = join(dir, `mode-${kept}`);
    writeFileSync(path, "old");
    chmodSync(path, kept);
    writeTextAtomic(path, "new");
    assert.equal(mode(path), kept);
  }
});

test("a write that fails leaves the old file and no temporary file", () => {
  const dir = tempDir("write-text-");
  mkdirSync(join(dir, "taken"));
  writeFileSync(join(dir, "taken", "inside"), "kept");
  assert.throws(() => writeTextAtomic(join(dir, "taken"), "new"));
  assert.deepEqual(readdirSync(dir), ["taken"]);
  assert.equal(readFileSync(join(dir, "taken", "inside"), "utf8"), "kept");
});

test("links that lead to each other give Node's own error", () => {
  const dir = tempDir("write-text-");
  symlinkSync("two", join(dir, "one"));
  symlinkSync("one", join(dir, "two"));
  assert.throws(() => writeTextAtomic(join(dir, "one"), "new"), { code: "ELOOP" });
  assert.deepEqual(readdirSync(dir).sort(), ["one", "two"]);
});
