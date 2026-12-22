// The bracket beside the person's own messages. A terminal copies every character on the rows a person selects, so
// the rows of a message must hold only the message's own characters and spaces: the spine is a space with a
// background color, and the arms are line characters on rows of their own. These tests draw the message with Pi's
// own user-message component and its real themes, and read the cells back.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { contrastRatio, messageSurfaceFor } from "../../lib/colors.mjs";
import { armLength, BRACKET_CONTRAST, BRACKET_STRENGTH, bracketArmColors, bracketRgb } from "../../lib/layout.mjs";
import { bracketDifferences, bracketTransform, copies } from "../helpers/cells.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { processTempDir, tempDir } from "../helpers/temp-dir.mjs";

const { colorToRgb: piColorToRgb, indexedColor: piIndexedColor } = await import("@earendil-works/pi-tui");

const sdk = await import("@earendil-works/pi-coding-agent");
const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));

const midnightFile = fileURLToPath(new URL("../../themes/Midnight.json", import.meta.url));
const zenithFile = fileURLToPath(new URL("../../themes/Zenith.json", import.meta.url));
const midnight = themes.loadThemeFromPath(midnightFile, "truecolor");
const zenith = themes.loadThemeFromPath(zenithFile, "truecolor");
const light = themes.getThemeByName("light");
const AMBER = [255, 179, 71];
const RED = [255, 0, 51];

/** Each cell of a drawn row: its character and its 24-bit foreground and background, or undefined when unset. */
function cells(line) {
  const out = [];
  let fg;
  let bg;
  const ESC = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  // Operating-system commands, such as a link's address, end in BEL or in ESC and a backslash, and draw nothing.
  const text = String(line).replace(new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g"), "");
  for (const part of text.split(new RegExp(`(${ESC}\\[[0-9;]*m)`))) {
    const m = new RegExp(`^${ESC}\\[([0-9;]*)m$`).exec(part);
    if (!m) {
      for (const ch of Array.from(part)) out.push({ ch, fg, bg });
      continue;
    }
    const codes = m[1].split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 38 && codes[i + 1] === 2) {
        fg = codes.slice(i + 2, i + 5);
        i += 4;
      } else if (c === 48 && codes[i + 1] === 2) {
        bg = codes.slice(i + 2, i + 5);
        i += 4;
      } else if ((c === 38 || c === 48) && codes[i + 1] === 5) {
        // A 256-color index, read as Pi reads it.
        const { r, g, b } = piColorToRgb(piIndexedColor(codes[i + 2]));
        if (c === 38) fg = [r, g, b];
        else bg = [r, g, b];
        i += 2;
      } else if (c === 39) fg = undefined;
      else if (c === 49) bg = undefined;
      else if (c === 0) [fg, bg] = [undefined, undefined];
    }
  }
  return out;
}

/** The message drawn by Pi's own component, at `width`, with the bracket in the label color `label`. */
function draw(theme, message, width, label = AMBER) {
  return new sdk.UserMessageComponent(message, undefined, 1, [bracketTransform(theme, label)]).render(width).map(cells);
}

const ONE = "Please run the tests and tell me which one fails first.";
const FIVE = [
  "First line of my request, long enough to wrap at the narrow widths.",
  "Second line.",
  "",
  "A second paragraph after a blank line.",
  "Last line.",
].join("\n");
const bgRgb = (theme) => {
  const m = /48;2;(\d+);(\d+);(\d+)/.exec(theme.getBgAnsi("userMessageBg"));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};

for (const [name, theme] of [
  ["Midnight", midnight],
  ["Pi's light theme", light],
])
  for (const width of [20, 40, 80, 120])
    for (const [label, message] of [
      ["a one-line", ONE],
      ["a five-line", FIVE],
    ])
      test(`${name}, ${width} columns, ${label} message: a spine of spaces, arms on their own rows, only the words`, () => {
        const rows = draw(theme, message, width);
        const color = bracketRgb(AMBER, theme);
        const fadeTo = messageSurfaceFor(theme).rgb;
        // Pi pads the message with one row above and below and one column at each side.
        const body = rows.slice(1, -1);
        const arm = armLength(width - 2);
        const expectedArm = bracketArmColors(color, fadeTo, arm);
        const [top, topPad, bottom] = [body[0], body[1], body.at(-1)];
        // The top arm uses only ▁ across the corner and arm cells (never ▔, which drops below the cell top in Menlo
        // and macOS Terminal.app), followed by a blank spine row that matches the visual breathing room above the text.
        assert.equal(top[1].ch, "▁", "the top arm's corner uses ▁ in the spine color with no spine background");
        assert.deepEqual(top[1].fg, color);
        assert.equal(String(top[1].bg), String(bgRgb(theme)), "the top arm corner sits on the message background");
        assert.equal(topPad[1].ch, " ", "a blank spine row sits between the top arm and the message");
        assert.deepEqual(topPad[1].bg, color);
        assert.equal(
          topPad
            .slice(2)
            .map((c) => c.ch)
            .join("")
            .trim(),
          "",
          "the top pad row holds no characters after the spine",
        );
        assert.equal(bottom[1].ch, " ", "the bottom arm's row starts with the spine");
        assert.deepEqual(bottom[1].bg, color);
        for (const row of [top, bottom]) {
          const drawn = row.slice(2, 2 + arm);
          assert.ok(
            drawn.every((c, i) => c.ch === "▁" && String(c.fg) === String(expectedArm[i])),
            `the ▁ arm is ${arm} cells fading from the spine color to the message background`,
          );
          assert.notEqual(row[2 + arm].ch, "▁", "the arm is exactly its length");
        }
        const words = [];
        for (const row of body.slice(2, -1)) {
          assert.equal(row[1].ch, " ", "every row of the message starts with the spine");
          assert.deepEqual(row[1].bg, color, "the spine is a space with the bracket's background");
          const text = row
            .slice(2)
            .map((c) => c.ch)
            .join("");
          assert.doesNotMatch(text, /[▎▌│┃╭╮╰╯─▔▁]/, "no bar or box character in the message's rows");
          // The text keeps the message's own background: none on Midnight, Pi's own userMessageBg on its light theme.
          for (const c of row.slice(2)) assert.equal(String(c.bg), String(bgRgb(theme)), JSON.stringify(text));
          words.push(text.trim());
        }
        assert.equal(words.filter(Boolean).join(" "), message.split(/\s+/).join(" "), "the rows hold only the words");
      });

// The themes the band is checked on: Midnight, which leaves the message background unset; Pi's dark and light themes,
// which paint their own (userMessageBg); and Pi's light theme with that token emptied, a light theme that names none.
const dark = themes.getThemeByName("dark");
const lightFile = join(piRoot, "dist/modes/interactive/theme/light.json");
const plainDir = processTempDir("bracket-theme-");
const plainFile = join(plainDir, "plain-light.json");
{
  const json = JSON.parse(readFileSync(lightFile, "utf8"));
  json.name = "plain-light";
  json.colors.userMessageBg = "";
  writeFileSync(plainFile, JSON.stringify(json));
}
const plainLight = themes.loadThemeFromPath(plainFile, "truecolor");
rmSync(plainDir, { recursive: true, force: true });

const SURFACES = [
  ["Midnight", midnight],
  ["Zenith", zenith],
  ["Pi's dark theme", dark],
  ["Pi's light theme", light],
  ["a light theme with no message background", plainLight],
];

/**
 * What is actually beside the band on `theme`, read from Pi's own drawing of a message: the cell before the spine
 * (Pi's margin) and the cell after it (the gap) on a row of the message, and the arm's cells on the arms' rows. A cell
 * with no background shows the terminal's own, black under a dark theme and white under a light one.
 */
function besideTheBand(theme) {
  const rows = draw(theme, "one line", 40, RED).slice(1, -1);
  const page = theme.appearance === "light" ? [255, 255, 255] : [0, 0, 0];
  const of = (cell) => cell.bg ?? page;
  const [top, message, bottom] = [rows[0], rows[2], rows.at(-1)];
  return {
    message: [of(message[0]), of(message[2])],
    arms: [of(top[0]), of(top[1]), of(top[2]), of(bottom[0]), of(bottom[2])],
  };
}

test("beside the band: nothing on Midnight, and Pi's own message background on its dark and light themes", () => {
  assert.deepEqual(besideTheBand(midnight).message, [
    [0, 0, 0],
    [0, 0, 0],
  ]);
  for (const [theme, rgb] of [
    [dark, [33, 59, 73]],
    [light, [223, 231, 236]],
  ]) {
    const beside = besideTheBand(theme);
    for (const cell of [...beside.message, ...beside.arms]) assert.deepEqual(cell, rgb, "#213B49 / #DFE7EC");
  }
});

test("the spine is dimmed to 48% of the label color toward the message background on dark and light themes", () => {
  assert.equal(BRACKET_STRENGTH, 0.48);
  assert.deepEqual(bracketRgb(AMBER, midnight), [122, 86, 34], "default amber #FFB347 dims to #7A5622 on Midnight");
  assert.deepEqual(bracketRgb(RED, midnight), [122, 0, 24], "red #FF0033 dims to 48% on Midnight");
  // On Zenith (white) and Pi's light themes, the dimmed band stays within BRACKET_CONTRAST.light against the background.
  for (const theme of [zenith, plainLight, light]) {
    const behind = messageSurfaceFor(theme).rgb;
    for (const label of [AMBER, RED]) {
      const band = bracketRgb(label, theme);
      const ratio = contrastRatio(band, behind);
      assert.ok(
        ratio >= BRACKET_CONTRAST.light[0] && ratio <= BRACKET_CONTRAST.light[1],
        `contrast ${ratio.toFixed(2)} out of [${BRACKET_CONTRAST.light}]`,
      );
    }
  }
});

for (const [name, theme] of SURFACES)
  test(`on ${name}, any label color dims to a spine within BRACKET_CONTRAST of the message background`, () => {
    const { rgb: behind, light: isLight } = messageSurfaceFor(theme);
    const [floor, ceiling] = isLight ? BRACKET_CONTRAST.light : BRACKET_CONTRAST.dark;
    const steps = [];
    for (let v = 0; v <= 255; v += 15) steps.push(v);
    for (const r of steps)
      for (const g of steps)
        for (const b of steps) {
          const band = bracketRgb([r, g, b], theme);
          const ratio = contrastRatio(band, behind);
          assert.ok(
            ratio >= floor - 0.05 && ratio <= ceiling + 0.05,
            `${name} [${r},${g},${b}] -> [${band}] contrast ${ratio.toFixed(2)} outside [${floor}, ${ceiling}]`,
          );
        }
  });

// Every form of color a Pi theme allows: a 256-color index (a base color, the 6x6x6 cube, the grays), 24-bit, and
// empty (the terminal's own). Each is a dark theme made from Pi's dark theme with its message background changed.
const darkFile = join(piRoot, "dist/modes/interactive/theme/dark.json");
/** Pi's dark theme with `changes` to its colors, loaded as Pi loads a theme file. */
function darkWith(changes, mode = "truecolor") {
  const dir = tempDir("bracket-theme-");
  try {
    const json = JSON.parse(readFileSync(darkFile, "utf8"));
    json.name = "dark-changed";
    json.colors = { ...json.colors, ...changes };
    writeFileSync(join(dir, "theme.json"), JSON.stringify(json));
    return themes.loadThemeFromPath(join(dir, "theme.json"), mode);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** @type {[string, string | number, number[]][]} */
const BACKGROUNDS = [
  ["the gray 235", 235, [38, 38, 38]],
  ["the cube color 60", 60, [95, 95, 135]],
  ["the base color 4", 4, [0, 0, 128]],
  ["24-bit #262626", "#262626", [38, 38, 38]],
  ["empty", "", [0, 0, 0]],
];

for (const [name, value, rgb] of BACKGROUNDS)
  test(`a message background given as ${name}: the arms fade toward it`, () => {
    for (const mode of ["truecolor", "256color"]) {
      const theme = darkWith({ userMessageBg: value }, mode);
      // What the terminal shows behind the message: Pi's own reading of the color it draws.
      const code = theme.getBgAnsi("userMessageBg");
      const index = /48;5;(\d+)m/.exec(code);
      const own = index ? piColorToRgb(piIndexedColor(Number(index[1]))) : undefined;
      const behind = own ? [own.r, own.g, own.b] : value === "" ? [0, 0, 0] : rgb;
      if (mode === "truecolor") assert.deepEqual(behind, rgb);
      assert.deepEqual(besideTheBand(theme).message[0], value === "" ? [0, 0, 0] : behind);
      assert.deepEqual(messageSurfaceFor(theme).rgb, behind);
      const rows = draw(theme, "one line", 80, RED).slice(1, -1);
      const expected = bracketArmColors(bracketRgb(RED, theme), behind, armLength(78));
      for (const row of [rows[0], rows.at(-1)]) {
        assert.deepEqual(
          row.slice(2, 2 + expected.length).map((c) => c.fg),
          expected,
        );
      }
    }
  });

test("every 256-color index reads as the color Pi gives it", async () => {
  const { ansiRgb } = await import("../../lib/colors.mjs");
  for (let n = 0; n < 256; n++) {
    const pi = piColorToRgb(piIndexedColor(n));
    assert.deepEqual(ansiRgb(`\x1b[38;5;${n}m`), [pi.r, pi.g, pi.b], `foreground ${n}`);
    assert.deepEqual(ansiRgb(`\x1b[48;5;${n}m`), [pi.r, pi.g, pi.b], `background ${n}`);
  }
  assert.deepEqual(ansiRgb("\x1b[48;2;33;59;73m"), [33, 59, 73]);
  assert.equal(ansiRgb("\x1b[39m"), undefined, "the terminal's own color has no value here");
  assert.equal(ansiRgb("\x1b[49m"), undefined);
});

test("the text and muted colors a theme gives as a 256-color index are read too", async () => {
  const { surfaceFor: readSurface } = await import("../../lib/colors.mjs");
  const surface = readSurface(darkWith({ text: 252, muted: 244 }));
  assert.deepEqual(surface.text, [208, 208, 208]);
  assert.deepEqual(surface.muted, [128, 128, 128]);
});

test("the arms fade smoothly from the spine color to black on dark themes and white/message background on light themes", () => {
  // Exact 16-step fade on Midnight (to black) and plain light (to white).
  const redSteps = bracketArmColors(RED, [0, 0, 0], 16);
  assert.equal(redSteps.length, 16);
  assert.deepEqual(redSteps[0], [240, 0, 48], "first cell steps gently from #FF0033");
  assert.deepEqual(redSteps[15], [15, 0, 3], "last cell nearly reaches #000000");
  assert.deepEqual(bracketArmColors(RED, [0, 0, 0], 0), [], "zero-length arm");

  for (const [name, theme] of SURFACES)
    for (const label of [AMBER, RED]) {
      const rows = draw(theme, "one line", 80, label).slice(1, -1);
      const spine = bracketRgb(label, theme);
      const target = messageSurfaceFor(theme).rgb;
      const expected = bracketArmColors(spine, target, 16);
      for (const row of [rows[0], rows.at(-1)]) {
        const armCells = row.slice(2, 2 + expected.length);
        assert.ok(
          armCells.every((c) => c.ch === "▁"),
          `${name}: arms use ▁ and never ▔`,
        );
        assert.deepEqual(
          armCells.map((c) => c.fg),
          expected,
          `${name}: every cell along the arm fades toward ${target}`,
        );
        // Distance to target decreases monotonically from spine across every arm cell.
        const dist = (c) => Math.hypot(c[0] - target[0], c[1] - target[1], c[2] - target[2]);
        let prev = dist(spine);
        for (const c of expected) {
          const d = dist(c);
          assert.ok(d < prev, `${name}: ${c} is closer to ${target} than previous step`);
          prev = d;
        }
        assert.ok(prev < dist(spine) * 0.12, `${name}: right tip nearly reaches ${target}`);
      }
    }
});

test("the arms are a fifth of the message's width, from 6 to 16 cells, and never the whole row", () => {
  // From a message 78 cells wide, as in an 80-column terminal, and wider, each arm is 16 cells, as approved.
  for (const width of [78, 80, 118, 120, 198, 200]) assert.equal(armLength(width), 16, `${width} cells`);
  assert.equal(armLength(60), 12);
  assert.equal(armLength(18), 6);
  assert.equal(armLength(5), 4);
  assert.equal(armLength(1), 0);
});

// Inside the bracket a message looks as Pi draws it with no bracket: each row inside shows, from the cell after the
// spine's gap, the cells of the matching row of Pi's own drawing at the width left, in text and style. The first
// example includes a heading, a two-item list, and a fenced js block.
const EXAMPLE =
  "# Plan for today\n\n- run the tests\n- fix the first failure\n\n```js\nconst answer = 42; // the one\nconsole.log('answer', answer);\n```";

for (const [name, theme] of [
  ["Midnight", midnight],
  ["Pi's light theme", light],
])
  for (const width of [40, 80, 120])
    test(`${name}, ${width} columns: the example inside the bracket is Pi's own drawing, heading, list, and code colors`, () => {
      assert.deepEqual(bracketDifferences(EXAMPLE, width, { theme, label: AMBER, hyperlinks: true }), []);
      const rows = draw(theme, EXAMPLE, width)
        .slice(3, -2)
        .map((row) =>
          row
            .slice(3)
            .map((c) => c.ch)
            .join("")
            .trimEnd(),
        );
      assert.equal(rows[0], "Plan for today", "the heading shows without its #");
      assert.deepEqual(rows.slice(2, 4), ["- run the tests", "- fix the first failure"], "Pi's bullets");
      assert.equal(rows[6], "  const answer = 42; // the one", "the code, indented as Pi indents it");
      // Pi colors the code by its language: the keyword in another color than the name after it.
      const code = draw(theme, EXAMPLE, width)[3 + 6];
      const at = (word) =>
        code.slice(3).findIndex(
          (_, i, all) =>
            all
              .slice(i, i + word.length)
              .map((c) => c.ch)
              .join("") === word,
        );
      assert.notDeepEqual(code[3 + at("const")].fg, code[3 + at("answer")].fg, "syntax colors, as Pi draws them");
    });

// One message per construct Pi's renderer handles. Each is checked at narrow and wide widths, with terminal hyperlinks
// and without, on Midnight and on Pi's light theme, in the default amber and in red.
const CONSTRUCTS = {
  "headings at every level, with inline styles": "# One\n\n## Two *it* `code`\n\n### Three\n\n#### Four\n\ntext after",
  "setext headings": "Big title\n===\n\nsmall title\n---\n\ntext",
  "an unordered list with nesting and a long item that wraps":
    "- alpha\n- beta with a longer line that wraps around the width of the message for sure\n  - nested gamma\n    - deeper delta\n- epsilon",
  "an ordered list with nesting and its own markers": "1. one\n2. two\n   1. inner\n3) three\n\n7. seven\n8. eight",
  "a task list and a loose list": "- [ ] to do\n- [x] done\n\n* a\n\n* b",
  "a block quote with a nested quote":
    "> quoted **bold** text that goes on long enough to wrap past the width\n> > nested\n\nafter",
  "a table with alignment and inline styles":
    "| name | value |\n|:-----|:-----:|\n| one | **two** |\n| a longer cell than the others | `x` |",
  "fenced code with and without a language":
    "```py\ndef f(a):\n    return a * 2\n```\n\n```\nplain [x]: y\n  indented\n```\n\n~~~sh\necho hi\n~~~",
  "indented code": "para\n\n    indented *code* here\n    more\n\nafter",
  "horizontal rules": "above\n\n---\n\nbetween\n\n***\n\nbelow",
  "links inline, bare, by reference, and as an address in angle brackets":
    'see [the guide](https://example.com/guide) and https://example.com/raw and <https://example.com/x> www.example.com/a and [notes][n]\n\n[n]: https://example.com/notes "Notes"',
  "emphasis, strikethrough, inline code, and escapes":
    "**bold** _italic_ ***both*** ~~gone~~ `code` a\\*b\\* \\\\ \\# hash",
  "inline and display math":
    "inline $x^2 + y_1$ and \\(a+b\\)\n\n$$\n\\frac{a}{b} = \\sum_{i=1}^n i\n$$\n\n$$x^2$$\n\nafter",
  "blank lines between blocks": "first\n\n\n\nsecond\n\nthird",
  "a long inline code span and backticks":
    "Run `abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ` and ``a ` b`` now\n\n```\n`\n```",
  "wide characters and emoji": "漢字テスト 한국어 🎉 ✅ naïve río ".repeat(4),
  "hard line breaks and tabs": "line one  \nline two\\\nline three\n\n\tcode after a tab",
  "HTML, shown as text": "<div>hi</div>\n\ntext <b>x</b>",
};

for (const [name, message] of Object.entries(CONSTRUCTS))
  test(`inside the bracket, ${name}: as Pi draws it`, () => {
    const found = [];
    for (const [themeName, theme] of [
      ["Midnight", midnight],
      ["light", light],
    ])
      for (const label of [AMBER, RED])
        for (const width of [16, 33, 80, 121])
          for (const hyperlinks of [true, false])
            for (const d of bracketDifferences(message, width, { theme, label, hyperlinks }))
              found.push(`${themeName}, ${width} columns, hyperlinks ${hyperlinks}: ${d}`);
    assert.deepEqual(found.slice(0, 5), [], JSON.stringify(message));
  });

test("a copy of a row takes Pi's margin, the spine, and the gap, then what a copy of Pi's own drawing of the row takes", () => {
  for (const hyperlinks of [true, false]) {
    const copy = copies(EXAMPLE, 60, { theme: midnight, label: AMBER, hyperlinks });
    assert.deepEqual(copy.bracketed, copy.own);
    assert.ok(
      copy.leading.every((cells) => cells === "   "),
      "three spaces before each row",
    );
  }
});

// The carrier: one paragraph whose lines are each one code span, joined by hard line breaks. Markdown takes a code
// span's text literally, so Pi cannot read a drawn row as Markdown again, and with no plain text between the spans
// Pi's inline math scan, which looks ahead to the paragraph's end from each piece of plain text, never runs.
test("the bracket reaches Pi as one paragraph of code spans and hard line breaks, and nothing else", () => {
  const { Marked } = createRequire(join(piRoot, "package.json"))("marked");
  const message = `${EXAMPLE}\n\n> a quote with \`\`\` and \`\` in it\n\n| a | b |\n|---|---|\n| $x$ | \\(y\\) |`;
  const out = bracketTransform(midnight, AMBER)(message, { availableWidth: 60 });
  const tokens = new Marked().lexer(out);
  assert.deepEqual(
    tokens.map((t) => t.type),
    ["paragraph"],
  );
  const kinds = new Set(tokens[0].tokens.map((t) => t.type));
  assert.deepEqual([...kinds].sort(), ["br", "codespan"]);
  assert.equal(tokens[0].tokens.filter((t) => t.type === "codespan").length, out.split("\n").length);
});

test("a long message costs about what Pi's own drawing of it costs", () => {
  const block = `${EXAMPLE}\n\n${"word ".repeat(20)}**bold** [link](https://example.com) \`code\`\n\n`;
  const message = block.repeat(400);
  const time = (transformers) => {
    themes.setThemeInstance(midnight);
    const start = performance.now();
    new sdk.UserMessageComponent(message, themes.getMarkdownTheme(), 1, transformers).render(120);
    return performance.now() - start;
  };
  const own = Math.min(time([]), time([]));
  const bracketed = Math.min(time([bracketTransform(midnight, AMBER)]), time([bracketTransform(midnight, AMBER)]));
  // Pi draws the message twice with the bracket: once here, and once as the carried rows.
  assert.ok(
    bracketed < 10 * own + 250,
    `${message.length} characters: ${bracketed.toFixed(0)} ms with the bracket, ${own.toFixed(0)} ms without`,
  );
});

test("under 20 columns the bracket keeps its shape: arms of 6 cells while they fit, and the words wrapped to the width left", () => {
  const rows = draw(midnight, "one two three", 12).slice(1, -1);
  const color = bracketRgb(AMBER, midnight);
  assert.equal(rows[0][1].ch, "▁");
  assert.deepEqual(rows[0][1].fg, color);
  for (const row of rows.slice(1)) assert.deepEqual(row[1].bg, color);
  assert.deepEqual(
    rows.map((row) =>
      row
        .slice(2)
        .map((c) => c.ch)
        .join("")
        .trimEnd(),
    ),
    ["▁▁▁▁▁▁", "", " one two", " three", "▁▁▁▁▁▁"],
  );
});

test("the bracket takes the status line's label color: the default, your color, and a folder's, as settings change", async () => {
  const { default: look } = await import("../../extensions/theme.ts");
  const dir = tempDir("bracket-");
  const agent = join(dir, "agent");
  const work = join(dir, "client-a");
  mkdirSync(agent);
  mkdirSync(work);
  const saved = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  const handlers = new Map();
  let transformer;
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: { on: () => () => {}, emit() {} },
    registerMarkdownTransformer: (fn) => {
      transformer = fn;
    },
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: work,
    model: undefined,
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => work,
    },
    modelRegistry: { isUsingOAuth: () => false },
    ui: {
      theme: midnight,
      setFooter() {},
      setEditorComponent() {},
      setWorkingIndicator() {},
      setWorkingMessage() {},
      notify() {},
    },
  };
  const start = async (settings) => {
    if (settings) writeFileSync(join(agent, "pi-midnight.json"), JSON.stringify(settings));
    for (const fn of handlers.get("session_start")) await fn({}, ctx);
  };
  const spine = () => {
    const out = transformer("Hello", { messageType: "user", availableWidth: 40 });
    // The spine: its background color code and a space.
    const m = /48;2;(\d+);(\d+);(\d+)m /.exec(out);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
  };
  const topArmColors = () => {
    const out = transformer("Hello", { messageType: "user", availableWidth: 80 });
    const firstLine = out.split("\n")[0];
    assert.doesNotMatch(out, /▔/, "the user-message bracket never uses U+2594");
    return [...firstLine.matchAll(/38;2;(\d+);(\d+);(\d+)m▁/g)]
      .slice(1)
      .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
  };
  try {
    look(/** @type {any} */ (pi));
    await start();
    assert.deepEqual(spine(), bracketRgb(AMBER, midnight), "the dimmed default label color on Midnight");
    assert.deepEqual(
      topArmColors(),
      bracketArmColors(bracketRgb(AMBER, midnight), [0, 0, 0], 16),
      "arms fade from the dimmed spine to black on Midnight",
    );
    await start({ label: { color: "#FF0033" } });
    assert.deepEqual(spine(), bracketRgb(RED, midnight), "your dimmed label color, from the next session start");
    assert.deepEqual(
      topArmColors(),
      bracketArmColors(bracketRgb(RED, midnight), [0, 0, 0], 16),
      "red arms fade from the dimmed spine to black on Midnight",
    );
    ctx.ui.theme = zenith;
    assert.deepEqual(spine(), bracketRgb(RED, zenith), "dimmed bracket band on Zenith");
    assert.deepEqual(
      topArmColors(),
      bracketArmColors(bracketRgb(RED, zenith), [255, 255, 255], 16),
      "arms fade to white on Zenith",
    );
    ctx.ui.theme = plainLight;
    assert.deepEqual(spine(), bracketRgb(RED, plainLight), "dimmed bracket band on a light theme");
    assert.deepEqual(
      topArmColors(),
      bracketArmColors(bracketRgb(RED, plainLight), [255, 255, 255], 16),
      "arms fade to white on a light theme",
    );
    ctx.ui.theme = midnight;
    await start({ label: { color: "#FF0033" }, folders: [{ path: work, text: "client", color: "#4FC3F7" }] });
    assert.deepEqual(
      spine(),
      bracketRgb([79, 195, 247], midnight),
      "a folder label's dimmed color where it is in effect",
    );
    assert.equal(transformer("Hello", { messageType: "assistant", availableWidth: 40 }), "Hello", "only your messages");
  } finally {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    if (saved === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});
