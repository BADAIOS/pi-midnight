// The shared card colors file: the frame's color token on every theme. Other packages vendor the file unchanged.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { piRoot } from "../helpers/pi-runtime.mjs";

const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
const { parseColor } = await import("@earendil-works/pi-tui");
const cardColors = await import("../../lib/card-colors.mjs");
const midnight = themes.loadThemeFromPath(
  fileURLToPath(new URL("../../themes/Midnight.json", import.meta.url)),
  "truecolor",
);

test("the shared card colors file matches the version and digest recorded beside it", () => {
  const file = readFileSync(new URL("../../lib/card-colors.mjs", import.meta.url));
  const record = JSON.parse(readFileSync(new URL("../../lib/card-colors.json", import.meta.url), "utf8"));
  assert.equal(record.file, "card-colors.mjs");
  assert.equal(createHash("sha256").update(file).digest("hex"), record.sha256, "run script/marks-digest --write");
  assert.match(file.toString(), new RegExp(`Shared card colors version ${record.version.replace(/\./g, "\\.")}\\b`));
});

test("a card's frame is borderMuted, and muted only on a light theme where borderMuted is under 3:1 against white", () => {
  assert.equal(cardColors.frameToken(midnight), "borderMuted", "Midnight: #2A2F37");
  assert.equal(cardColors.frameToken(themes.getThemeByName("dark")), "borderMuted", "Pi's dark theme");
  // Pi's light borderMuted is about 2.6:1 against white, too faint for an outline.
  assert.equal(cardColors.frameToken(themes.getThemeByName("light")), "muted", "Pi's light theme");
  // A light theme whose borderMuted is dark enough keeps it.
  const lightStrong = { appearance: "light", colors: { borderMuted: parseColor("#767676") } };
  assert.equal(cardColors.frameToken(lightStrong), "borderMuted", "#767676 is 4.5:1");
  const lightFaint = { appearance: "light", colors: { borderMuted: parseColor("#C0C0C0") } };
  assert.equal(cardColors.frameToken(lightFaint), "muted");
  // A dark theme keeps its borderMuted whatever its contrast, so its look does not change.
  const darkFaint = { appearance: "dark", colors: { borderMuted: parseColor("#050505") } };
  assert.equal(cardColors.frameToken(darkFaint), "borderMuted");
  // A theme that says nothing keeps borderMuted.
  assert.equal(cardColors.frameToken({}), "borderMuted");
  assert.equal(cardColors.frameToken(undefined), "borderMuted");
});

test("contrastRatio is the WCAG ratio", () => {
  assert.equal(cardColors.contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(2), "21.00");
  assert.equal(cardColors.contrastRatio([255, 255, 255], [255, 255, 255]), 1);
  assert.equal(cardColors.contrastRatio([118, 118, 118], [255, 255, 255]).toFixed(2), "4.54");
});

// HSL hue, computed here so the test does not lean on the code it checks.
/** @param {readonly number[]} rgb */
const hue = (rgb) => {
  const [r, g, b] = rgb;
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const d = max - Math.min(x, y, z);
  if (d === 0) return 0;
  const h = max === x ? ((y - z) / d) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return (h * 60 + 360) % 360;
};
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const OWN = {
  files: [79, 195, 247],
  skill: [255, 106, 43],
  tool: [185, 192, 201],
  teal: [22, 138, 122],
  purple: [168, 85, 247],
};

test("a package's own color shifts to a darker shade of its hue on white, only until it reaches 4.5:1", () => {
  for (const [name, rgb] of Object.entries(OWN)) {
    const shade = cardColors.readableShade(rgb, WHITE);
    const ratio = cardColors.contrastRatio(shade, WHITE);
    assert.ok(ratio >= 4.5, `${name}: ${ratio.toFixed(2)}:1`);
    assert.ok(ratio < 4.7, `${name} shifts no further than it must: ${ratio.toFixed(2)}:1`);
    if (name !== "tool") assert.ok(Math.abs(hue(shade) - hue(rgb)) < 3, `${name} keeps its hue`);
    // On black every own color already reads, so it is unchanged.
    assert.deepEqual(cardColors.readableShade(rgb, BLACK), rgb, `${name} on black`);
  }
  // On a dark background, a color too dark to read gets lighter.
  const lighter = cardColors.readableShade([20, 40, 120], BLACK);
  assert.ok(cardColors.contrastRatio(lighter, BLACK) >= 4.5);
  assert.ok(Math.abs(hue(lighter) - hue([20, 40, 120])) < 3);
});

test("a label takes the theme's color for the package when it names one, and its own color made readable otherwise", () => {
  const themed = parseColor("#123456");
  assert.equal(cardColors.labelColor(themes.getThemeByName("light"), "#C6FF00", themed), themed);
  // A package may name its own light-theme color, here a dark orange in place of the olive that keeping a
  // yellow-green's hue would give.
  const light = cardColors.labelColor(themes.getThemeByName("light"), "#C6FF00", undefined, "#A66900");
  const rgb = [light.r, light.g, light.b];
  assert.deepEqual(rgb, [166, 105, 0], "the named dark orange");
  assert.equal(cardColors.contrastRatio(rgb, WHITE).toFixed(2), "4.52");
  assert.equal(
    cardColors.labelColor(themes.getThemeByName("light"), "#C6FF00", themed, "#A66900"),
    themed,
    "a theme that names the package's color still wins",
  );
  // A light color without 4.5:1 against white, or not a hex color, is passed over for the darkened own color.
  const olive = cardColors.labelColor(themes.getThemeByName("light"), "#C6FF00");
  for (const unreadable of ["#FFD27A", "orange"]) {
    const shown = cardColors.labelColor(themes.getThemeByName("light"), "#C6FF00", undefined, unreadable);
    assert.deepEqual([shown.r, shown.g, shown.b], [olive.r, olive.g, olive.b], unreadable);
  }
  const dark = cardColors.labelColor(themes.getThemeByName("dark"), "#C6FF00", undefined, "#A66900");
  assert.deepEqual([dark.r, dark.g, dark.b], [198, 255, 0], "unchanged on a dark theme");
  assert.equal(cardColors.labelColor(themes.getThemeByName("light"), "teal"), undefined, "not a hex color");
  assert.deepEqual(cardColors.themeBackground(themes.getThemeByName("light")), WHITE);
  assert.deepEqual(cardColors.themeBackground(midnight), BLACK);
});
