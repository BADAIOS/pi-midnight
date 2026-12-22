// Replay what Pi drew into a headless terminal and return the final screen, cell by cell.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Terminal } = require("@xterm/headless");

/** Return the step diagnostics from the terminal helper. */
export async function lateReport(stdout, raw, cols, rows) {
  const [, ...late] = stdout.trim().split("; ");
  if (!late.length) return "";
  const screen = await screenFromRaw(raw, cols, rows);
  return [...late, "Last screen:", ...screen.lines.map((line) => line.text)].join("\n").trimEnd();
}

const PALETTE16 = [
  "000000",
  "cd3131",
  "0dbc79",
  "e5e510",
  "2472c8",
  "bc3fbc",
  "11a8cd",
  "e5e5e5",
  "666666",
  "f14c4c",
  "23d18b",
  "f5f543",
  "3b8eea",
  "d670d6",
  "29b8db",
  "ffffff",
];

function color(cell, kind = "fg") {
  const v = kind === "fg" ? cell.getFgColor() : cell.getBgColor();
  if (kind === "fg" ? cell.isFgRGB() : cell.isBgRGB()) return v.toString(16).padStart(6, "0");
  if (kind === "fg" ? cell.isFgPalette() : cell.isBgPalette()) return v < 16 ? PALETTE16[v] : `p${v}`;
  return null;
}

/** Lines of { text, cells: [char, fgHex|null, bold, bgHex|null, inverse] }. */
export async function screenFromRaw(raw, cols, rows) {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 0 });
  await new Promise((resolve) => term.write(raw, /** @type {() => void} */ (resolve)));
  const buf = term.buffer.active;
  const lines = [];
  for (let y = 0; y < rows; y++) {
    const line = buf.getLine(buf.viewportY + y);
    const cells = [];
    let text = "";
    for (let x = 0; x < cols; x++) {
      const c = line?.getCell(x);
      if (!c) break;
      if (c.getWidth() === 0) continue;
      const ch = c.getChars() || " ";
      text += ch;
      cells.push([ch, color(c), c.isBold() ? 1 : 0, color(c, "bg"), c.isInverse() ? 1 : 0]);
    }
    lines.push({ text: text.replace(/\s+$/, ""), cells });
  }
  term.dispose();
  return { cols, rows, lines };
}

// A cell counts as blank only when nothing would show, which means a space with no background and no inverse
// video.
// A painted space is compared like any other cell.
export const looksBlank = (c) => !c || (c[0] === " " && !c[3] && !c[4]);

const describe = (c) =>
  c ? `${c[0]}{fg ${c[1]}${c[2] ? ",bold" : ""}${c[3] ? `,bg ${c[3]}` : ""}${c[4] ? ",inverse" : ""}}` : "nothing";

/**
 * Compares the stored rows of a reference with the bottom of a captured screen: character, foreground,
 * bold, background, and inverse video. Mode "last-row" compares only the last row. Returns one problem per
 * differing row.
 */
export function compareScreens(ref, screen, mode = "exact") {
  const n = ref.lines.length;
  const got = screen.lines.slice(-n);
  const problems = [];
  ref.lines.forEach((refLine, i) => {
    if (mode === "last-row" && i !== n - 1) return;
    const r = refLine.cells;
    const g = got[i]?.cells ?? [];
    for (let x = 0; x < Math.max(r.length, g.length); x++) {
      const a = r[x];
      const b = g[x];
      if (looksBlank(a) && looksBlank(b)) continue;
      if (!a || !b || [0, 1, 2, 3, 4].some((k) => (a[k] ?? null) !== (b[k] ?? null) && !(k >= 3 && !a[k] && !b[k]))) {
        problems.push(`row ${i} col ${x}: expected ${describe(a)}, got ${describe(b)}`);
        break;
      }
    }
  });
  return problems;
}
