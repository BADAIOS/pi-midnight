// A property test for the bracket beside the person's own messages. It draws generated messages with Pi's own
// user-message component, at random widths, with Pi's hyperlink capability on and off, on Midnight and on Pi's light
// theme, and checks each against Pi's own drawing of the same message at the width inside the bracket: each row
// inside the bracket shows the cells of Pi's matching row, in text and style; every row starts with the spine; no row
// is wider than the terminal; and a copy of the rows takes what a copy of Pi's own rows takes. The messages are built
// from the pieces that have broken the bracket before, or could, and from every block Pi's renderer draws. Set
// PI_MIDNIGHT_PROPERTY_SEED to run other messages; a failure prints the seed and the message.

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bracketDifferences, copies } from "../helpers/cells.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";

const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const midnight = themes.loadThemeFromPath(
  fileURLToPath(new URL("../../themes/Midnight.json", import.meta.url)),
  "truecolor",
);
const light = themes.getThemeByName("light");
const AMBER = [255, 179, 71];
const RED = [255, 0, 51];

const SEED = Number(process.env.PI_MIDNIGHT_PROPERTY_SEED ?? 20261112);
const COUNT = 2000;

/** A small seeded generator (mulberry32), so a failure can be run again from its seed. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What goes wrong when Pi draws `message` with the bracket in a terminal `width` columns wide, on `theme`. */
function problems(message, width, hyperlinks, theme, label = AMBER) {
  const how = { theme, label, hyperlinks };
  const found = bracketDifferences(message, width, how);
  const copy = copies(message, width, how);
  if (copy.bracketed.join("\n") !== copy.own.join("\n")) found.push("a copy differs from a copy of Pi's own rows");
  return found;
}

const WORDS = ["alpha", "beta", "gamma", "delta", "río", "naïve", "漢字", "テスト", "한국어", "x", "longerwordhere"];

/**
 * A generated message, and the words a person must see in it in order. A link's address is left out of the words,
 * because a terminal with hyperlinks does not draw it as text.
 */
function message(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const word = () => pick(WORDS);
  const defined = ["ref1", "ref2", "ref3"].filter(() => rand() < 0.6);
  const fake = ["fake1", "fake2"];
  // A piece of prose. A reference to a label with no definition outside code draws as typed.
  const piece = () => {
    const r = rand();
    const w = [word(), word()];
    if (r < 0.25) return { md: word() };
    if (r < 0.32) return { md: `**${w[0]}** _${w[1]}_ *${w.join(" ")}*` };
    if (r < 0.4) return { md: `[${w.join(" ")}](https://example.com/${word()}/path)` };
    if (r < 0.48 && defined.length) return { md: `[${w.join(" ")}][${pick(defined)}]` };
    if (r < 0.52 && defined.length) return { md: `[${pick(defined)}]` };
    if (r < 0.58) {
      const label = pick(fake);
      return { md: rand() < 0.5 ? `[${label}]` : `[${w.join(" ")}][${label}]` };
    }
    if (r < 0.64) return { md: `\\[${w.join(" ")}](https://example.com/x) a\\\\b \\*no\\*` };
    if (r < 0.7) return { md: `www.example.com/${word()}/aa` };
    if (r < 0.76) return { md: `\`${Array.from({ length: 6 }, word).join(" ")}\`` };
    if (r < 0.8) return { md: `${word()}\t${word()}` };
    if (r < 0.84) return { md: "🎉 ✅" };
    if (r < 0.88) return { md: "a\\" };
    return { md: word() };
  };
  const lines = [];
  const prose = () =>
    lines.push(
      Array.from({ length: 1 + Math.floor(rand() * 8) }, piece)
        .map((p) => p.md)
        .join(" "),
    );
  const list = (ordered) => {
    const depth = Math.floor(rand() * 3);
    for (let i = 0; i < 2 + Math.floor(rand() * 3); i++) {
      const level = Math.min(depth, Math.floor(rand() * (depth + 1)));
      const marker = ordered ? `${i + 1}${rand() < 0.2 ? ")" : "."}` : pick(["-", "*", "+"]);
      const task = !ordered && rand() < 0.15 ? pick(["[ ] ", "[x] "]) : "";
      lines.push(
        `${"   ".repeat(level)}${marker} ${task}${Array.from({ length: 1 + Math.floor(rand() * 5) }, piece)
          .map((p) => p.md)
          .join(" ")}`,
      );
    }
  };
  const blocks = 1 + Math.floor(rand() * 6);
  let definitionsAt = Math.floor(rand() * (blocks + 1));
  for (let b = 0; b <= blocks; b++) {
    if (b === definitionsAt) {
      lines.push("");
      for (const label of defined) lines.push(`[${label}]: https://example.com/def/${label}`);
      lines.push("");
      definitionsAt = -1;
      continue;
    }
    const r = rand();
    if (r < 0.6) prose();
    else if (r < 0.75) {
      lines.push("");
      lines.push("```");
      lines.push(`[${pick(fake)}]: https://example.com/fake`, `${word()} ${word()}`);
      lines.push("```");
      lines.push("");
    } else if (r < 0.85) {
      lines.push("");
      lines.push(`    ${word()} [${pick(fake)}](x) ${word()}`);
      lines.push("");
    } else if (r < 0.88) lines.push("");
    // The blocks Pi's renderer tidies: headings, lists with nesting, quotes, tables, rules, code with a language,
    // and math.
    else if (r < 0.9) lines.push("", `${"#".repeat(1 + Math.floor(rand() * 4))} ${word()} ${piece().md}`, "");
    else if (r < 0.92) {
      lines.push("");
      list(rand() < 0.5);
      lines.push("");
    } else if (r < 0.94) {
      lines.push("", `> ${piece().md} ${word()}`, `> ${rand() < 0.3 ? "> " : ""}${piece().md}`, "");
    } else if (r < 0.96) {
      lines.push("", `| ${word()} | ${piece().md} |`, `|${pick(["---", ":--", ":-:"])}|---:|`);
      for (let i = 0; i < 1 + Math.floor(rand() * 3); i++) lines.push(`| ${piece().md} | ${word()} ${word()} |`);
      lines.push("");
    } else if (r < 0.97) lines.push("", pick(["---", "***", "___"]), "");
    else if (r < 0.98)
      lines.push(
        "",
        `\`\`\`${pick(["js", "py", "sh", "ts", "nosuchlanguage"])}`,
        `const ${word()} = "${word()}"; // ${word()}`,
        "```",
        "",
      );
    else if (r < 0.99) lines.push("", "$$", `\\frac{${word()}}{2} + x^2 = \\sum_{i=1}^n i`, "$$", "");
    else lines.push(`${word()} $x^2 + y_1$ and \\(a+b\\) ${word()}`);
  }
  return { message: lines.join("\n") };
}

const NAMED = [
  {
    name: "a reference link drawn with its address on a terminal without hyperlinks",
    message:
      'See [the guide][g] and [notes][n].\n\n[g]: https://example.com/guide\n[n]: https://example.com/notes\n  "Notes title"\nAfter.',
    widths: [62],
  },
  {
    name: "an inline link whose text has spaces",
    message:
      "Read [the long guide here](https://example.com/guide/very/long/path) then www.example.com/a/b/c/d and more words.",
    widths: [62],
  },
  {
    // A line that starts with "\\[" opens display math, drawn as typed, so the escaped bracket is mid-line here.
    name: "an escaped opening bracket, which Pi draws as typed",
    message: "See \\[x](https://example.com) tail",
    widths: [24],
  },
  {
    name: "a reference whose only definition is inside fenced code, which defines nothing",
    message: "[abcdefghijklmnop] xx\n\n```\n[abcdefghijklmnop]: x\n```",
    widths: [24],
  },
  {
    name: "a link wider than a whole row",
    message: "[abcdefghijkl](x)",
    widths: [14],
  },
];

for (const c of NAMED)
  for (const [themeName, theme] of [
    ["Midnight", midnight],
    ["Pi's light theme", light],
  ])
    for (const hyperlinks of [true, false])
      for (const width of c.widths)
        test(`the bracket holds: ${c.name}, ${width} columns, ${themeName}, ${hyperlinks ? "with" : "without"} terminal hyperlinks`, () => {
          const found = problems(c.message, width, hyperlinks, theme);
          assert.deepEqual(found, [], JSON.stringify(c.message));
        });

test(`the bracket holds for ${COUNT} generated messages at widths from 12 to 160, with hyperlinks and without, on Midnight and on Pi's light theme (seed ${SEED})`, () => {
  const rand = random(SEED);
  const failures = [];
  for (let i = 0; i < COUNT && failures.length < 5; i++) {
    const { message: md } = message(rand);
    const width = 12 + Math.floor(rand() * 149);
    for (const [themeName, theme, label] of [
      ["Midnight", midnight, AMBER],
      ["light", light, RED],
    ])
      for (const hyperlinks of [true, false]) {
        const found = problems(md, width, hyperlinks, theme, label);
        if (found.length)
          failures.push(
            `seed ${SEED}, message ${i}, ${width} columns, ${themeName}, hyperlinks ${hyperlinks}: ${found.slice(0, 2).join("; ")}\n  ${JSON.stringify(md)}`,
          );
      }
  }
  assert.deepEqual(failures, [], `seed ${SEED}:\n${failures.join("\n")}`);
});
