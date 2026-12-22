// Colors used by the status line and the model line. They import nothing from Pi. useSurface sets the background
// that fixed colors are checked against (see "Legible on any theme"), so fg, colorModel, colorGoogle, and legible
// and legibleAnsi with no surface given, draw against the surface it last set; the other functions depend only on
// their arguments.

import { markIdFor } from "./provider-marks.mjs";

const ESC = "\x1b[";

export const INPUT_TOKEN_RGB = Object.freeze([245, 184, 61]); // #F5B83D
export const OUTPUT_TOKEN_RGB = Object.freeze([255, 106, 43]); // #FF6A2B
export const MUTED_RGB = Object.freeze([107, 116, 128]); // #6B7480
export const GREEN_RGB = Object.freeze([61, 214, 140]); // #3DD68C
export const YELLOW_RGB = INPUT_TOKEN_RGB;
export const RED_RGB = Object.freeze([255, 0, 51]); // #FF0033
export const WHITE_RGB = Object.freeze([255, 255, 255]);

// Model names take their company's color: the company the model name names, or else the provider (see COMPANY_RGB).
// Google models cycle through the four logo colors.
export const ANTHROPIC_RGB = Object.freeze([217, 119, 87]); // #D97757
export const OPENAI_RGB = Object.freeze([116, 170, 156]); // #74AA9C
export const META_RGB = Object.freeze([0, 129, 251]); // #0081FB
export const DEEPSEEK_RGB = Object.freeze([77, 107, 254]); // #4D6BFE
export const QWEN_RGB = Object.freeze([97, 92, 237]); // #615CED
export const OPENBMB_RGB = Object.freeze([50, 94, 254]); // #325EFE
export const GOOGLE_CYCLE_RGB = Object.freeze([
  [66, 133, 244],
  [234, 67, 53],
  [251, 188, 5],
  [66, 133, 244],
  [52, 168, 83],
  [234, 67, 53],
]);

// Each company's color, by the company id the shared marks use. The company comes from markIdFor, the marks' own
// rule (the model name first, then the provider id), so a model's color and its mark on the working line always
// name the same company. Google models take the cycle of logo colors instead (isGoogleModel). A company without a
// color here shows its model name plain.
const COMPANY_RGB = Object.freeze({
  claude: ANTHROPIC_RGB,
  gpt: OPENAI_RGB,
  meta: META_RGB,
  deepseek: DEEPSEEK_RGB,
  qwen: QWEN_RGB,
  openbmb: OPENBMB_RGB,
  grok: WHITE_RGB,
  kimi: WHITE_RGB,
  // Z.ai's official brand mark is monochrome white on dark charcoal (#2D2D2D / #000000); legible() switches it to the theme's text color on light themes.
  glm: WHITE_RGB,
});

// ---- Legible on any theme
//
// This package's own colors are made for a black terminal. Under a theme for a light background they can vanish,
// such as white text on white. Each fixed color is kept while it has enough contrast with the background the
// theme is made for (WCAG: 4.5:1 for text, 3:1 for marks and labels). Below that, it gives way: the gray of
// hints becomes the theme's own muted color, a white or gray becomes the theme's text color, and any other color
// is mixed toward the theme's text color until it is legible. A deep brand color below 4.5:1 on black (OpenBMB blue or
// Qwen violet) is mixed toward text just enough to reach 4.5:1 on a dark theme too; every other fixed color here passes
// on black, so on a dark theme nothing else changes except the hint gray, which follows the theme's muted color
// (the same #6B7480 under Midnight).

/** The backgrounds a light theme may sit on: white, and Pi's light page color. A dark theme sits on black. */
const LIGHT_BACKGROUNDS = Object.freeze([Object.freeze([255, 255, 255]), Object.freeze([239, 238, 238])]);
const DARK_BACKGROUNDS = Object.freeze([Object.freeze([0, 0, 0])]);

/** WCAG relative luminance of [r, g, b]. */
function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two colors, from 1 to 21. */
export function contrastRatio(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// The 256-color palette as Pi reads it (pi-tui's colorToRgb). A terminal may redefine the 16 base colors; these are
// the standard values Pi takes for them.
const BASE_16 = Object.freeze([
  [0, 0, 0],
  [128, 0, 0],
  [0, 128, 0],
  [128, 128, 0],
  [0, 0, 128],
  [128, 0, 128],
  [0, 128, 128],
  [192, 192, 192],
  [128, 128, 128],
  [255, 0, 0],
  [0, 255, 0],
  [255, 255, 0],
  [0, 0, 255],
  [255, 0, 255],
  [0, 255, 255],
  [255, 255, 255],
]);
const CUBE_LEVELS = Object.freeze([0, 95, 135, 175, 215, 255]);

/** [r, g, b] of a 256-color index: a base color, the 6x6x6 cube, or one of the 24 grays. */
function indexedRgb(n) {
  if (n < 16) return [...BASE_16[n]];
  if (n < 232) {
    const k = n - 16;
    return [CUBE_LEVELS[Math.floor(k / 36)], CUBE_LEVELS[Math.floor((k % 36) / 6)], CUBE_LEVELS[k % 6]];
  }
  const gray = 8 + (n - 232) * 10;
  return [gray, gray, gray];
}

/**
 * [r, g, b] from the code a Pi theme gives for a color token (getFgAnsi or getBgAnsi): a 24-bit color or a 256-color
 * index, as foreground or background. Pi writes every theme color in one of those two forms; a token left empty is
 * the terminal's own color (39 or 49), which has no value here, so the result is undefined.
 */
export function ansiRgb(code) {
  const text = String(code ?? "");
  const full = /(?:38|48);2;(\d+);(\d+);(\d+)/.exec(text);
  if (full) return [Number(full[1]), Number(full[2]), Number(full[3])];
  const index = /(?:38|48);5;(\d+)/.exec(text);
  return index && Number(index[1]) < 256 ? indexedRgb(Number(index[1])) : undefined;
}

/**
 * What fixed colors are drawn against, from a Pi theme: whether it is made for a light background, and its text
 * and muted colors. A theme that says nothing counts as dark, with no colors of its own.
 * @param {any} theme
 * @returns {Surface}
 */
export function surfaceFor(theme) {
  const read = (token) => {
    try {
      return ansiRgb(theme?.getFgAnsi?.(token));
    } catch {
      return undefined;
    }
  };
  return { light: theme?.appearance === "light", text: read("text"), muted: read("muted") };
}

/**
 * What Pi draws behind a person's message on `theme`, and whether that is a light or a dark color. A theme that paints
 * its own message background (Pi's dark and light themes, through the `userMessageBg` token) gives the color Pi draws
 * for it, read from the token's code by ansiRgb: 24-bit, or a 256-color index in a 256-color terminal or for a theme
 * that names an index. A theme that leaves the token empty, as Midnight does, leaves the terminal's own background
 * there: taken as black under a dark theme and white under a light one.
 * @param {any} theme
 * @returns {{ rgb: number[], light: boolean }}
 */
export function messageSurfaceFor(theme) {
  const page = theme?.appearance === "light" ? [255, 255, 255] : [0, 0, 0];
  let rgb;
  try {
    rgb = ansiRgb(theme?.getBgAnsi?.("userMessageBg"));
  } catch {
    rgb = undefined;
  }
  rgb ??= page;
  return { rgb, light: contrastRatio(rgb, [255, 255, 255]) < contrastRatio(rgb, [0, 0, 0]) };
}

/** @typedef {{ light: boolean, text?: number[], muted?: number[] }} Surface */
/** @type {Surface} */
let current = { light: false };
/** Sets the surface the next colors are drawn against. The model line and the status line set it from Pi's theme. */
export function useSurface(theme) {
  current = surfaceFor(theme);
}

const sameRgb = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const neutral = (rgb) => Math.max(...rgb) - Math.min(...rgb) < 24;

/**
 * The color to draw `rgb` in: itself when legible against the surface, else a legible stand-in (see above).
 * @param {readonly number[]} rgb @param {number} [min] 4.5 for text, 3 for marks and labels
 * @param {Surface} [surface]
 */
export function legible(rgb, min = 4.5, surface = current) {
  if (sameRgb(rgb, MUTED_RGB)) return surface.muted ?? rgb;
  const backgrounds = surface.light ? LIGHT_BACKGROUNDS : DARK_BACKGROUNDS;
  const worst = (c) => Math.min(...backgrounds.map((b) => contrastRatio(c, b)));
  if (worst(rgb) >= min) return rgb;
  const extreme = surface.light ? [0, 0, 0] : [255, 255, 255];
  const target = surface.text && worst(surface.text) >= min ? surface.text : extreme;
  if (neutral(rgb)) return target;
  for (let step = 1; step <= 10; step++) {
    const c = rgb.map((v, i) => Math.round(v + (target[i] - v) * (step / 10)));
    if (worst(c) >= min) return c;
  }
  return target;
}

/**
 * Text whose 24-bit colors are each made legible against the surface, as for a mark's frames.
 * @param {string} text @param {number} [min] @param {Surface} [surface]
 */
export function legibleAnsi(text, min = 3, surface = current) {
  return String(text).replace(/38;2;(\d+);(\d+);(\d+)/g, (_m, r, g, b) => {
    const c = legible([Number(r), Number(g), Number(b)], min, surface);
    return `38;2;${c[0]};${c[1]};${c[2]}`;
  });
}

export function fg(rgb, text) {
  const c = legible(rgb);
  return `${ESC}38;2;${c[0]};${c[1]};${c[2]}m${text}${ESC}39m`;
}

export function bold(text) {
  return `${ESC}1m${text}${ESC}22m`;
}

/** Converts "#RRGGBB" to [r, g, b]. Returns undefined when the value is not a six-digit hex color. */
export function hexToRgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!match) return undefined;
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function isGoogleModel(provider, model) {
  return markIdFor(provider, model) === "gemini";
}

export function modelRgb(provider, model) {
  const company = markIdFor(provider, model);
  return company ? COMPANY_RGB[company] : undefined;
}

export function colorGoogle(text) {
  // By code point, so a character outside the basic plane, such as an emoji, stays whole.
  let out = "";
  Array.from(String(text)).forEach((char, i) => {
    const rgb = legible(GOOGLE_CYCLE_RGB[i % GOOGLE_CYCLE_RGB.length]);
    out += `${ESC}38;2;${rgb[0]};${rgb[1]};${rgb[2]}m${char}`;
  });
  return `${out}${ESC}39m`;
}

export function colorModel(text, provider, model) {
  if (isGoogleModel(provider, model)) return colorGoogle(text);
  const rgb = modelRgb(provider, model);
  return rgb ? fg(rgb, text) : text;
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function mix(a, b, t) {
  return a.map((channel, i) => Math.round(channel + (b[i] - channel) * t));
}

/**
 * The cache reuse color, in 21 fixed shades. 20% or less is red, 70% is yellow, and 95% or more is green.
 */
export function cacheRgb(percent) {
  if (!Number.isFinite(percent)) return undefined;
  const c = clamp(percent, 20, 95);
  const t = c <= 70 ? ((c - 20) / 50) * 0.5 : 0.5 + ((c - 70) / 25) * 0.5;
  const stop = Math.round(t * 20);
  return stop <= 10 ? mix(RED_RGB, YELLOW_RGB, stop / 10) : mix(YELLOW_RGB, GREEN_RGB, (stop - 10) / 10);
}
