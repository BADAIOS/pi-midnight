/**
 * Shared card colors version 1.2.1.
 *
 * The colors every package's cards share, each chosen by a contrast rule: the frame's color token, and the label color
 * a package's own color becomes on a theme that does not name it. Other packages copy
 * this file unchanged and check its sha256 against card-colors.json, as they do the shared marks file. It depends
 * only on Pi's @earendil-works/pi-tui. Change it only in pi-midnight, raise the version above, and record the new
 * digest with script/marks-digest --write.
 */

import { colorToRgb, rgbColor } from "@earendil-works/pi-tui";

/** WCAG relative luminance of [r, g, b], channels 0 to 255. @param {readonly number[]} rgb */
function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * The WCAG contrast ratio of two colors given as [r, g, b], from 1 to 21.
 * @param {readonly number[]} a @param {readonly number[]} b
 */
export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The least contrast a card's frame needs against a light theme's white page. */
export const FRAME_CONTRAST = 3;

/**
 * The theme token for a card's frame: "borderMuted", as the theme designed it. Only a light theme whose borderMuted
 * is under 3:1 against white, too faint to see, gets "muted" instead. A dark theme keeps borderMuted whatever its
 * contrast, so its look does not change. The rule goes by where a thing is drawn: a card appears in the conversation and
 * scrolls with it, and takes this token; a panel stays on screen by the prompt, such as a box of running agents, a
 * to-do list, or a question waiting for an answer, and draws its frame in "muted".
 * @param {{ appearance?: string, colors?: { borderMuted?: any } } | undefined} theme a Pi theme
 * @returns {"borderMuted" | "muted"}
 */
export function frameToken(theme) {
  const border = theme?.colors?.borderMuted;
  if (theme?.appearance !== "light" || !border) return "borderMuted";
  try {
    const { r, g, b } = colorToRgb(border);
    return contrastRatio([r, g, b], [255, 255, 255]) < FRAME_CONTRAST ? "muted" : "borderMuted";
  } catch {
    return "borderMuted";
  }
}

/** The least contrast a card's label needs against the theme's background: WCAG's 4.5:1 for text. */
export const LABEL_CONTRAST = 4.5;

/** The background a theme's cards sit on, as [r, g, b]: white for a light theme, black for any other. */
export function themeBackground(theme) {
  return theme?.appearance === "light" ? [255, 255, 255] : [0, 0, 0];
}

/** [r, g, b] as [hue 0-360, saturation 0-1, lightness 0-1]. @param {readonly number[]} rgb */
function toHsl(rgb) {
  const [r, g, b] = rgb;
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === x ? ((y - z) / d) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

/** [hue, saturation, lightness] as [r, g, b]. @param {readonly number[]} hsl */
function fromHsl(hsl) {
  const [h, s, l] = hsl;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255));
}

/**
 * The color `rgb`, or the nearest darker or lighter shade of the same hue and saturation that has `min` contrast
 * with `background`: darker on a light background, lighter on a dark one. A color that already has the contrast is
 * returned unchanged.
 * @param {readonly number[]} rgb @param {readonly number[]} background @param {number} [min]
 * @returns {number[]}
 */
export function readableShade(rgb, background, min = LABEL_CONTRAST) {
  if (contrastRatio(rgb, background) >= min) return [...rgb];
  const [h, s, l] = toHsl(rgb);
  const darker = contrastRatio([0, 0, 0], background) > contrastRatio([255, 255, 255], background);
  for (let step = 1; step <= 200; step++) {
    const lightness = darker ? l - (l * step) / 200 : l + ((1 - l) * step) / 200;
    const shade = fromHsl([h, s, lightness]);
    if (contrastRatio(shade, background) >= min) return shade;
  }
  return darker ? [0, 0, 0] : [255, 255, 255];
}

/** "#RRGGBB" as [r, g, b], or undefined for anything else. @param {unknown} hex */
function hexRgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex ?? ""));
  if (!match) return undefined;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * A card label's color. On a theme that names the package's color (`themed`, read from the theme's
 * vars["activity.<package>"]), that color. On a light theme, the package's light-theme color `light` ("#RRGGBB"),
 * when it names one with 4.5:1 contrast against white. On any other theme, the package's own color `own`
 * ("#RRGGBB"), shifted by readableShade until it has 4.5:1 contrast against the theme's background. Undefined when
 * `own` is not a six-digit hex color and neither of the others applies, so the caller falls back to a theme token.
 * @param {{ appearance?: string } | undefined} theme a Pi theme
 * @param {string} own the package's own color
 * @param {any} [themed] the theme's color for the package, a pi-tui Color, when it names one
 * @param {string} [light] the package's own color for light themes, used in place of the darkened `own`
 */
export function labelColor(theme, own, themed, light) {
  if (themed) return themed;
  const background = themeBackground(theme);
  const chosen = theme?.appearance === "light" ? hexRgb(light) : undefined;
  if (chosen && contrastRatio(chosen, background) >= LABEL_CONTRAST) return rgbColor(chosen[0], chosen[1], chosen[2]);
  const rgb = hexRgb(own);
  if (!rgb) return undefined;
  const [r, g, b] = readableShade(rgb, background);
  return rgbColor(r, g, b);
}
