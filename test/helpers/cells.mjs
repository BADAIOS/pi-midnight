// Reads drawn terminal rows back as cells, the way a terminal shows them: each cell's character and its full style.
// Pi's terminal ends every line with a full reset, so each row is read from no style.

import { join } from "node:path";
import { getCapabilities, resetCapabilitiesCache, setCapabilities, visibleWidth } from "@earendil-works/pi-tui";
import { messageSurfaceFor } from "../../lib/colors.mjs";
import { bracketRgb, userMessageWithBracket } from "../../lib/layout.mjs";
import { piRoot } from "./pi-runtime.mjs";

const sdk = await import("@earendil-works/pi-coding-agent");
const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// A color code, a hyperlink (OSC 8, its address kept), any other operating-system command, or one character.
const PART = new RegExp(
  `${ESC}\\[([0-9;:]*)m|${ESC}\\]8;[^;${BEL}${ESC}]*;([^${BEL}${ESC}]*)(?:${BEL}|${ESC}\\\\)|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|([\\s\\S])`,
  "gu",
);

/**
 * @typedef {{ ch: string, fg: string, bg: string, bold: boolean, dim: boolean, italic: boolean, underline: boolean,
 *   inverse: boolean, strike: boolean, link: string }} Cell
 */

/**
 * The cells of one drawn row. A wide character fills two cells, the second with an empty `ch`. A character that
 * draws no width, such as a combining mark, joins the cell before it.
 * @param {string} line
 * @returns {Cell[]}
 */
export function cells(line) {
  /** @type {Cell[]} */
  const out = [];
  const plain = {
    fg: "",
    bg: "",
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
    strike: false,
  };
  let style = { ...plain, link: "" };
  for (const m of String(line).matchAll(PART)) {
    if (m[1] !== undefined) {
      const codes = m[1] === "" ? [0] : m[1].split(/[;:]/).map(Number);
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 0) style = { ...plain, link: style.link };
        else if (c === 1) style.bold = true;
        else if (c === 2) style.dim = true;
        else if (c === 22) [style.bold, style.dim] = [false, false];
        else if (c === 3) style.italic = true;
        else if (c === 23) style.italic = false;
        else if (c === 4) style.underline = true;
        else if (c === 24) style.underline = false;
        else if (c === 7) style.inverse = true;
        else if (c === 27) style.inverse = false;
        else if (c === 9) style.strike = true;
        else if (c === 29) style.strike = false;
        else if (c === 39) style.fg = "";
        else if (c === 49) style.bg = "";
        else if (c === 38 || c === 48) {
          const value = codes[i + 1] === 2 ? codes.slice(i + 2, i + 5).join(",") : `256:${codes[i + 2]}`;
          i += codes[i + 1] === 2 ? 4 : 2;
          if (c === 38) style.fg = value;
          else style.bg = value;
        } else if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) style.fg = `ansi:${c}`;
        else if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107)) style.bg = `ansi:${c}`;
      }
    } else if (m[2] !== undefined) style.link = m[2];
    else if (m[3] !== undefined) {
      const width = visibleWidth(m[3]);
      if (width === 0) {
        if (out.length > 0) out[out.length - 1].ch += m[3];
        continue;
      }
      out.push({ ch: m[3], ...style });
      for (let k = 1; k < width; k++) out.push({ ch: "", ...style });
    }
  }
  return out;
}

/**
 * What a person sees in a cell, as one string to compare. A space's foreground draws nothing, so it is left out.
 * @param {Cell} cell
 */
export function seen(cell) {
  if (!cell) return "(none)";
  const { ch, fg, bg, bold, dim, italic, underline, inverse, strike, link } = cell;
  const flags = [bold && "bold", dim && "dim", italic && "italic", underline && "underline", inverse && "inverse"]
    .concat([strike && "strike"])
    .filter(Boolean)
    .join("+");
  return `${JSON.stringify(ch)} fg=${ch.trim() === "" && !underline && !strike && !inverse ? "" : fg} bg=${bg} ${flags} ${link ? `link=${link}` : ""}`;
}

/** The text of a run of cells, as a copy of it takes it. */
export const text = (row) => row.map((c) => c.ch).join("");

/**
 * The bracket's transformer as pi-midnight registers it, for `theme` and the label color `label`.
 * @param {any} theme a Pi theme, made the active one
 * @param {readonly number[]} label
 */
export function bracketTransform(theme, label) {
  themes.setThemeInstance(theme);
  const rgb = bracketRgb(label, theme);
  return (/** @type {string} */ markdown, /** @type {{ availableWidth: number }} */ info) =>
    userMessageWithBracket(markdown, info.availableWidth, {
      rgb,
      fadeTo: messageSurfaceFor(theme).rgb,
      background: theme.getBgAnsi("userMessageBg"),
      markdownTheme: themes.getMarkdownTheme(),
      color: (/** @type {string} */ t) => theme.fg("userMessageText", t),
    });
}

/**
 * Pi's own rows for `message`, with no bracket, as its user-message component draws them with the margin of one cell
 * and the row above and below, and the rows with the bracket, in a terminal `width` columns wide.
 * @param {string} message
 * @param {number} width the terminal's width
 * @param {{ theme: any, label: readonly number[], hyperlinks?: boolean }} how
 */
export function drawBoth(message, width, { theme, label, hyperlinks = getCapabilities().hyperlinks }) {
  setCapabilities({ images: null, trueColor: true, hyperlinks });
  try {
    themes.setThemeInstance(theme);
    const markdownTheme = themes.getMarkdownTheme();
    // The width inside the bracket: the terminal's, less Pi's margin at each side, the spine, and its gap.
    const inner = width - 4;
    const own = new sdk.UserMessageComponent(message, markdownTheme, 1, []).render(inner + 2);
    const bracketed = new sdk.UserMessageComponent(message, markdownTheme, 1, [bracketTransform(theme, label)]).render(
      width,
    );
    return { own, bracketed, inner };
  } finally {
    resetCapabilitiesCache();
  }
}

/**
 * Where the bracket's drawing of `message` differs from Pi's own. Each row inside the bracket must show, from the
 * cell after the gap, the cells of the matching row of Pi's own drawing at the inner width, cell for cell in text and
 * style. The cells allowed to differ: Pi's margin, the spine, and the gap before each row; the top arm row, the blank
 * spine row above the message, and the bottom arm row; and the cells after the message's width. The top arm starts
 * with a `▁` corner in the spine color with no spine background, every later row starts with the spine, and no row is
 * wider than the terminal.
 * @param {string} message
 * @param {number} width the terminal's width
 * @param {{ theme: any, label: readonly number[], hyperlinks?: boolean }} how
 * @returns {string[]}
 */
export function bracketDifferences(message, width, how) {
  const { own, bracketed, inner } = drawBoth(message, width, how);
  const spine = bracketRgb(how.label, how.theme).join(",");
  const found = [];
  const wide = bracketed.findIndex((line) => visibleWidth(line) > width);
  if (wide >= 0) found.push(`row ${wide} is ${visibleWidth(bracketed[wide])} cells wide`);
  // Pi pads both drawings with a row above and below; the bracket adds the top arm row, a blank spine row, and the
  // bottom arm row inside those.
  const ownRows = own.slice(1, -1).map(cells);
  const topArm = cells(bracketed[1] ?? "");
  const topSpine = cells(bracketed[2] ?? "");
  const rows = bracketed.slice(3, -2).map(cells);
  if (!(topArm[1]?.ch === "▁" && topArm[1]?.fg === spine && topArm[1]?.bg !== spine))
    found.push(`row 1 has no top arm corner: ${JSON.stringify(text(topArm))}`);
  for (const [at, row] of [
    [2, topSpine],
    ...rows.map((row, k) => [k + 3, row]),
    [bracketed.length - 2, cells(bracketed.at(-2) ?? "")],
  ])
    if (!(row[1]?.ch === " " && row[1]?.bg === spine))
      found.push(`row ${at} has no spine: ${JSON.stringify(text(row))}`);
  if (rows.length !== ownRows.length) found.push(`${rows.length} rows inside the bracket, Pi draws ${ownRows.length}`);
  for (let k = 0; k < Math.min(rows.length, ownRows.length); k++) {
    const mine = rows[k].slice(3, 3 + inner);
    const pis = ownRows[k].slice(1, 1 + inner);
    const at = Array.from({ length: inner }, (_, j) => j).find((j) => seen(mine[j]) !== seen(pis[j]));
    if (at !== undefined)
      found.push(
        `row ${k + 1} inside, cell ${at}: ${seen(mine[at])} where Pi draws ${seen(pis[at])}\n    bracket: ${JSON.stringify(text(mine))}\n    Pi:      ${JSON.stringify(text(pis))}`,
      );
  }
  return found;
}

/**
 * What a copy of the message takes from each drawing: the rows of the message, Pi's from its margin on and the
 * bracket's from after the gap. Trailing spaces are kept.
 * @param {string} message
 * @param {number} width the terminal's width
 * @param {{ theme: any, label: readonly number[], hyperlinks?: boolean }} how
 */
export function copies(message, width, how) {
  const { own, bracketed, inner } = drawBoth(message, width, how);
  return {
    own: own.slice(1, -1).map((line) => text(cells(line).slice(1, 1 + inner))),
    bracketed: bracketed.slice(3, -2).map((line) => text(cells(line).slice(3, 3 + inner))),
    // The leading cells a copy of a bracketed row takes before the message's own: Pi's margin, the spine, the gap.
    leading: bracketed.slice(3, -2).map((line) => text(cells(line).slice(0, 3))),
  };
}
