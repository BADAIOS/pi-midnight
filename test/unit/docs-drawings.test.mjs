// Every boxed drawing in the README and the docs closes square: each of its lines takes the same number of
// terminal cells. Cells, not characters: a wide character takes two, a combining mark none.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const { visibleWidth } = await import("@earendil-works/pi-tui");

const root = new URL("../../", import.meta.url);
const files = [
  "README.md",
  ...readdirSync(new URL("docs/", root))
    .filter((f) => f.endsWith(".md"))
    .map((f) => `docs/${f}`),
];

const TOP = /^\s*[┌╭╔┏]/;
const BOTTOM = /^\s*[└╰╚┗]/;

// Each boxed drawing inside a fenced code block: its file, first line number, and lines.
function boxes(file) {
  const lines = readFileSync(new URL(file, root), "utf8").split("\n");
  const found = [];
  let fenced = false;
  let box;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      box = undefined;
      return;
    }
    if (!fenced) return;
    if (!box && TOP.test(line)) box = { file, line: i + 1, lines: [] };
    if (!box) return;
    box.lines.push(line.trimEnd());
    if (BOTTOM.test(line)) {
      found.push(box);
      box = undefined;
    }
  });
  return found;
}

test("the width count is in cells: a wide character takes two, a combining mark none", () => {
  assert.equal(visibleWidth("界"), 2);
  assert.equal(visibleWidth("é"), 1);
});

test("every boxed drawing in the README and the docs has lines of one width", () => {
  const all = files.flatMap(boxes);
  assert.ok(all.length > 0, "the docs hold at least one boxed drawing");
  for (const box of all) {
    const widths = box.lines.map((l) => visibleWidth(l));
    assert.ok(
      widths.every((w) => w === widths[0]),
      `${box.file}:${box.line}: line widths ${widths.join(", ")}`,
    );
  }
});
