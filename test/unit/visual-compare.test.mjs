// The real-terminal comparator: what counts as a difference.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareScreens } from "../visual/screen.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const screen = (cells) => ({ lines: [{ text: "", cells }] });

test("a change only in background color or inverse video fails the comparison", () => {
  const ref = screen([
    ["a", "ffffff", 0, null, 0],
    [" ", null, 0, null, 0],
  ]);
  assert.deepEqual(
    compareScreens(
      ref,
      screen([
        ["a", "ffffff", 0, null, 0],
        [" ", null, 0, null, 0],
      ]),
    ),
    [],
  );
  assert.equal(
    compareScreens(
      ref,
      screen([
        ["a", "ffffff", 0, "112233", 0],
        [" ", null, 0, null, 0],
      ]),
    ).length,
    1,
    "background behind text",
  );
  assert.equal(
    compareScreens(
      ref,
      screen([
        ["a", "ffffff", 0, null, 0],
        [" ", null, 0, "112233", 0],
      ]),
    ).length,
    1,
    "a painted space",
  );
  assert.equal(
    compareScreens(
      ref,
      screen([
        ["a", "ffffff", 0, null, 1],
        [" ", null, 0, null, 0],
      ]),
    ).length,
    1,
    "inverse video",
  );
  assert.equal(
    compareScreens(
      ref,
      screen([
        ["a", "ffffff", 1, null, 0],
        [" ", null, 0, null, 0],
      ]),
    ).length,
    1,
    "bold",
  );
});

test("an unknown scenario name is refused instead of passing with nothing checked", () => {
  const r = spawnSync(process.execPath, [join(here, "../visual/run.mjs"), "base-161"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /unknown scenario: base-161/);
});

test("a reference compared on its last row only stores that row, so no stored row goes unchecked", async () => {
  const { readFileSync } = await import("node:fs");
  const runner = readFileSync(new URL("../visual/run.mjs", import.meta.url), "utf8");
  const lastRow = [...runner.matchAll(/\["([\w-]+)",[^\]]*"last-row"\]/g)].map((m) => m[1]);
  assert.ok(lastRow.length > 0, "the runner has last-row scenarios");
  for (const name of lastRow) {
    const ref = JSON.parse(readFileSync(new URL(`../visual/reference/${name}.json`, import.meta.url), "utf8"));
    assert.equal(ref.lines.length, 1, `${name} stores ${ref.lines.length} rows`);
  }
});

test("dialog-model-160 checks Midnight's footer, model line, and colors independently of Pi's model count", async () => {
  const { readFileSync } = await import("node:fs");
  const runner = readFileSync(new URL("../visual/run.mjs", import.meta.url), "utf8");
  const ref = JSON.parse(readFileSync(new URL("../visual/reference/dialog-model-160.json", import.meta.url), "utf8"));

  // The runner stores 11 bottom rows for dialog-model-160, stopping below Pi's (index/total) scroll counter.
  const declared = runner.match(/\["dialog-model-160",[^\]]*"exact",\s*(\d+)\]/);
  assert.ok(declared, "dialog-model-160 declares its catalog-independent row count in run.mjs");
  assert.equal(ref.lines.length, Number(declared[1]));
  assert.equal(
    ref.lines.some((line) => /\(\d+\/\d+\)/.test(line.text)),
    false,
    "reference omits Pi's (index/total) model-count row",
  );

  // Midnight's dialog border, model line, and status line remain covered in the reference.
  const borderIndex = ref.lines.findIndex((line) => line.text.includes("────"));
  const modelLineIndex = ref.lines.findIndex((line) => line.text.includes("gpt-6.1-sol"));
  const footerIndex = ref.lines.length - 1;
  assert.ok(borderIndex >= 0, "reference covers the dialog border");
  assert.ok(modelLineIndex > borderIndex, "reference covers Midnight's model line");
  assert.match(ref.lines[footerIndex].text, /WORK\s+Developer/, "reference covers Midnight's footer");

  // Different catalog sizes (or a short list with no scroll counter) above the 11 stored rows all pass.
  const blankRow = { text: "", cells: Array.from({ length: ref.cols }, () => [" ", null, 0, null, 0]) };
  const makeCountRow = (label) => ({
    text: label,
    cells: Array.from({ length: ref.cols }, (_, i) => [
      label[i] ?? " ",
      i < label.length ? "6b7480" : null,
      0,
      null,
      0,
    ]),
  });
  for (const above of [makeCountRow("  (1/37)"), makeCountRow("  (1/41)"), makeCountRow("  (1/125)"), blankRow]) {
    const captured = { lines: [above, ...structuredClone(ref.lines)] };
    assert.deepEqual(compareScreens(ref, captured, "exact"), [], `catalog row "${above.text}" should pass`);
  }

  // Visual regressions in the border, model line, or footer still fail comparison.
  const mutateFirstVisible = (rowIndex, fieldIndex, value) => {
    const captured = { lines: [makeCountRow("  (1/41)"), ...structuredClone(ref.lines)] };
    const row = captured.lines[rowIndex + 1];
    const col = row.cells.findIndex((cell) => cell[0] !== " ");
    assert.ok(col >= 0);
    row.cells[col][fieldIndex] = value;
    return compareScreens(ref, captured, "exact");
  };
  assert.equal(mutateFirstVisible(borderIndex, 1, "00ff00").length, 1, "dialog border color regression");
  assert.equal(mutateFirstVisible(modelLineIndex, 0, "X").length, 1, "model line text regression");
  assert.equal(mutateFirstVisible(modelLineIndex, 1, "00ff00").length, 1, "model line color regression");
  assert.equal(mutateFirstVisible(footerIndex, 0, "Z").length, 1, "footer text regression");
  assert.equal(mutateFirstVisible(footerIndex, 3, "00ff00").length, 1, "footer background color regression");
});
