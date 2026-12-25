// Lays out the status line and the model line. Given the data and a width, the functions return the
// terminal lines.

import { readFileSync } from "node:fs";
import { Markdown, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  ansiRgb,
  bold,
  colorModel,
  contrastRatio,
  fg,
  GREEN_RGB,
  hexToRgb,
  legible,
  MUTED_RGB,
  messageSurfaceFor,
  OUTPUT_TOKEN_RGB,
  RED_RGB,
  surfaceFor,
  useSurface,
  WHITE_RGB,
  YELLOW_RGB,
} from "./colors.mjs";
import { statusMarkers } from "./git.mjs";
import { companyName, markIdFor } from "./provider-marks.mjs";
import { DEFAULT_LABEL_COLOR } from "./settings.mjs";
import { costSegment, tokenSegment } from "./usage.mjs";

const messages = JSON.parse(readFileSync(new URL("./messages.json", import.meta.url), "utf8"));

const SGR = /\x1b\[[0-9;:]*m/g;
// Terminal control sequences other than color, and control characters.
const OTHER_ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-ln-z]|\x1b[@-Z\\-_]/g;

/** One line without control characters, or the characters that turn the direction of the text around. */
function printable(text) {
  return text
    .replace(/[\r\n\t\f\v]+/g, " ")
    .replace(/[\u0000-\u001a\u001c-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "");
}

const collapse = (text) => printable(text).replace(/\s+/g, " ").trim();

/**
 * A name that Midnight did not choose, such as a folder's, a branch's or a session's, as it may be drawn. Such a name
 * can hold codes that the terminal obeys, and a folder from an archive brings its name along. Every other character stays.
 */
export function plainName(text) {
  return printable(
    String(text ?? "")
      .replace(OTHER_ESCAPES, "")
      .replace(SGR, "")
      .replace(/\x1b/g, ""),
  );
}

/** A status reduced to plain text. */
export const plainStatus = (text) => collapse(plainName(text));

/** A status that keeps its color codes but nothing else. */
export function coloredStatus(text) {
  const kept = [];
  const guarded = String(text ?? "")
    .replace(OTHER_ESCAPES, "")
    .replace(SGR, (seq) => `${kept.push(seq) - 1}`)
    .replace(/\x1b/g, "");
  const restored = collapse(guarded).replace(/(\d+)/g, (_m, i) => kept[Number(i)] ?? "");
  return plainStatus(restored) ? `${restored}\x1b[0m` : "";
}

const defaultLabel = hexToRgb(DEFAULT_LABEL_COLOR);

// Zenith ships its own readable amber. Use it for the default label and its bracket, even when
// a custom heading color is active and a folder selects amber.
function statusLabelRgb(rgb, theme) {
  if (theme.name === "Zenith" && rgb.every((value, i) => value === defaultLabel?.[i]))
    return ansiRgb(theme.getFgAnsi("accent")) ?? rgb;
  return rgb;
}

/**
 * The lines of the status line.
 * data: { label: {text, rgb}, folder, sessionName, statuses: Map<string,string>,
 *         keepStatusColors: Set<string>, totals, theme, contextMeter? }
 */
export function footerLines(data, width) {
  const { theme } = data;
  useSurface(theme);
  const sep = theme.fg("borderMuted", " | ");
  let left = `${bold(fg(statusLabelRgb(data.label.rgb, theme), plainName(data.label.text)))}  ${theme.fg("accent", plainName(data.folder))}`;
  const session = plainName(data.sessionName);
  if (session) left += `${sep}${bold(theme.fg("success", session))}`;
  const git = data.git;
  const branch = plainName(git?.branch);
  if (branch) {
    const branchColor = (text) => bold(theme.fg("syntaxKeyword", text));
    left += ` on ${branchColor("*")} ${branchColor(branch)}`;
  }
  const markers = git ? statusMarkers(git) : "";
  if (markers) left += ` ${bold(theme.fg("error", `[${markers}]`))}`;
  if (git?.unread) left += ` ${theme.fg("muted", `[${messages.gitUnread}]`)}`;

  const right = [];
  const keys = [...(data.statuses?.keys() ?? [])].sort();
  for (const key of keys) {
    const raw = data.statuses.get(key);
    const text = data.keepStatusColors?.has(key) ? coloredStatus(raw) : plainStatus(raw);
    if (!plainStatus(text)) continue;
    right.push(data.keepStatusColors?.has(key) ? text : theme.fg("muted", text));
  }
  if (data.contextMeter) right.push(data.contextMeter);
  right.push(tokenSegment(data.totals), costSegment(data.totals));
  const rightText = right.join(sep);

  const inner = Math.max(1, width - 2);
  const lw = visibleWidth(left);
  const rw = visibleWidth(rightText);
  if (lw + rw + 1 <= inner) return [` ${left}${" ".repeat(inner - lw - rw)}${rightText} `];
  if (lw <= inner && rw <= inner) return [` ${left}`, ` ${rightText}`];
  return [` ${truncateToWidth(left, inner, "…")}`, ` ${truncateToWidth(rightText, inner, "…")}`];
}

// ---- The bracket beside the person's own messages
//
// A terminal copies every character on the rows a person selects, so nothing beside the message's text is a
// character: the bracket's left side, its spine, is a space with a background color. Its two arms are thin line
// characters on rows of their own, above and below the message, so a copy picks them up only when the selection
// reaches those rows.

/**
 * How much of the label's color the bracket keeps, mixed toward the theme's background in each sRGB channel. 0.48
 * turns the default amber #FFB347 into #7A5622 on black, dim enough to sit behind the message's text. 1 draws the
 * bracket at the label's full strength.
 */
export const BRACKET_STRENGTH = 0.48;

/**
 * The bracket's arms: a fifth of the message's width, at least 6 cells and at most 16. The ceiling is their length at
 * 80 columns, so from 80 columns up the bracket looks the same at every width.
 */
export const ARM_FRACTION = 0.2;
export const ARM_MIN = 6;
export const ARM_MAX = 16;

/**
 * The contrast the bracket keeps with what is beside it, [floor, ceiling], on a dark and on a light message background.
 * They are the range BRACKET_STRENGTH gives over the whole color cube on pure black (1.69 to 4.89) and on pure white
 * (1.96 to 3.69), so on Midnight and on a light theme with no message background of its own nothing is moved.
 */
export const BRACKET_CONTRAST = Object.freeze({ dark: Object.freeze([1.65, 5]), light: Object.freeze([1.9, 4]) });

const mixRgb = (from, to, t) => from.map((v, i) => Math.round(v + (to[i] - v) * t));

/**
 * The bracket's spine color. It starts from the label's color as the status line shows it (legible on the theme),
 * mixed toward what Pi draws behind the message (messageSurfaceFor), keeping `strength` of the label's color: on
 * Midnight that is black, on Zenith that is white, and on Pi's dark and light themes it is their own message
 * background.
 *
 * Mixing toward a mid-tone background can leave the band too close to it, as red mixed toward Pi's dark #213B49 is.
 * The band then moves away from the background on the side with room, lighter on a dark background and darker on a
 * light one, by first mixing the label toward white or black, until its contrast reaches the floor. A band louder than
 * the ceiling keeps less of the label's color instead.
 * @param {readonly number[]} labelRgb the label's resolved color
 * @param {any} theme a Pi theme
 * @param {number} [strength]
 * @returns {number[]}
 */
export function bracketRgb(labelRgb, theme, strength = BRACKET_STRENGTH) {
  const shown = legible(statusLabelRgb(labelRgb, theme), 4.5, surfaceFor(theme));
  const { rgb: behind, light } = messageSurfaceFor(theme);
  const [floor, ceiling] = light ? BRACKET_CONTRAST.light : BRACKET_CONTRAST.dark;
  const away = light ? [0, 0, 0] : [255, 255, 255];
  const band = (keep, toward) => mixRgb(behind, mixRgb(shown, away, toward), keep);
  // Enough: on the side away from the background, with at least the floor's contrast.
  const enough = (c) => contrastRatio(c, away) < contrastRatio(behind, away) && contrastRatio(c, behind) >= floor;
  const first = band(strength, 0);
  if (enough(first) && contrastRatio(first, behind) <= ceiling) return first;
  // Each search halves an interval 16 times; the band moves monotonically along it, so the result is the least change.
  if (!enough(first)) {
    let [low, high] = [0, 1];
    for (let i = 0; i < 16; i++) {
      const mid = (low + high) / 2;
      if (enough(band(strength, mid))) high = mid;
      else low = mid;
    }
    return band(strength, high);
  }
  let [low, high] = [0, strength];
  for (let i = 0; i < 16; i++) {
    const mid = (low + high) / 2;
    if (contrastRatio(band(mid, 0), behind) <= ceiling) low = mid;
    else high = mid;
  }
  return band(low, 0);
}

/**
 * The color of each cell along a bracket arm, fading smoothly from `fromRgb` at the spine to `toRgb` past the right
 * tip in equal sRGB steps.
 * @param {readonly number[]} fromRgb
 * @param {readonly number[]} toRgb
 * @param {number} length
 * @returns {number[][]}
 */
export function bracketArmColors(fromRgb, toRgb, length) {
  return Array.from({ length }, (_, i) => mixRgb(fromRgb, toRgb, (i + 1) / (length + 1)));
}

/** The length of each arm for a message `width` cells wide: a fifth, from 6 to 16, and never the whole row. */
export function armLength(width) {
  const fifth = Math.round(width * ARM_FRACTION);
  return Math.max(0, Math.min(Math.max(ARM_MIN, Math.min(ARM_MAX, fifth)), width - 1));
}

/** Backticks enough to open and close a span around `text`: one more than its longest run of them. */
function fenceFor(text) {
  return "`".repeat(Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
}

// The options Pi's user-message component gives its Markdown.
const USER_MESSAGE_OPTIONS = { preserveOrderedListMarkers: true, preserveBackslashEscapes: true };
// What a drawn row starts from in Pi's own drawing of a message: Pi's terminal ends every line with a full reset, so a
// row starts with no style and no hyperlink, on the message's background. In the bracket a row follows the spine,
// whatever the row before it left open, and the code color of the span that carries it, so the carried row first ends
// every style but the background, and any hyperlink.
const ROW_START = "\x1b[22;23;24;25;27;28;29;39m\x1b]8;;\x07";
// A hyperlink end, which draws nothing. It ends a carried line that would otherwise end in a backtick, which would
// join the span's closing backticks.
const NOTHING = "\x1b]8;;\x07";

/**
 * The person's message with the bracket: every row starts with the spine, and an arm runs right from the spine on a
 * row above and a row below. Inside the bracket the message looks as Pi draws it with no bracket.
 *
 * Pi's only hook into a message's drawing is a Markdown transformer: it hands Pi Markdown, which Pi then draws. So the
 * message is drawn here first, with Pi's own Markdown renderer, the Markdown theme and text color Pi gives a person's
 * message, and Pi's user-message options, at the message's width less the spine and its gap. Each drawn row, with the
 * spine and the gap before it, then travels to Pi as one code span, and the spans are joined by hard line breaks (a
 * backslash at the end of a line) into one paragraph. Markdown takes a code span's text literally: no inline
 * Markdown, no escapes, no links. The span's backticks are one more than the longest run of backticks in the row, so
 * only they close it, and a line that ends in backticks cannot open a fenced code block. Each line is exactly as wide
 * as the line Pi has room for, so Pi never wraps it. A copy of a row takes Pi's margin, the spine, the gap, and then
 * what a copy of Pi's own drawing of that row takes.
 *
 * Pi calls this when it draws a message at a new width, not at every frame. It costs one more Markdown drawing of the
 * message, and Pi's drawing of the carried rows, which holds no plain text for Pi's inline math scan to look ahead
 * from, so the cost grows with the message's length and no faster.
 * @param {string} markdown the message
 * @param {number} width the message's width in cells
 * @param {{ rgb: readonly number[], fadeTo?: readonly number[], background?: string, markdownTheme: import("@earendil-works/pi-tui").MarkdownTheme,
 *   color?: (text: string) => string }} style the spine's color; the color the arms fade toward on the right (black on
 *   Midnight, white or the theme's message background on light themes); the code that restores the message's own
 *   background after the spine (the theme's userMessageBg, none on Midnight); the Markdown theme Pi draws messages
 *   with; and the message's text color
 */
export function userMessageWithBracket(
  markdown,
  width,
  { rgb, fadeTo = [0, 0, 0], background = "\x1b[49m", markdownTheme, color },
) {
  const [r, g, b] = rgb;
  const spine = `\x1b[48;2;${r};${g};${b}m ${background}`;
  const armColors = bracketArmColors(rgb, fadeTo, armLength(width));
  const armCells = armColors.map(([ar, ag, ab]) => `\x1b[38;2;${ar};${ag};${ab}m▁`).join("");
  // Both arms use ▁ (U+2581), never ▔ (U+2594), because ▔ drops below the cell top in Menlo and macOS Terminal.app.
  // Placing the top ▁ arm across the corner and arm cells on its own row, followed by a blank spine row, meets the
  // top of the spine flush while keeping the same breathing room above the message text.
  const topArm = `${ROW_START}${background}\x1b[38;2;${r};${g};${b}m▁${armCells}\x1b[39m`;
  const bottomArm = `${spine}${armCells}${armColors.length ? "\x1b[39m" : ""}`;
  const drawn = new Markdown(
    String(markdown),
    0,
    0,
    markdownTheme,
    color ? { color } : undefined,
    USER_MESSAGE_OPTIONS,
  );
  const rows = drawn.render(Math.max(1, width - 2)).map((row) => `${spine} ${ROW_START}${row}`);
  return [topArm, spine, ...rows, bottomArm]
    .map((line) => {
      const carried = line.endsWith("`") ? `${line}${NOTHING}` : line;
      const fence = fenceFor(carried);
      return `${fence}${carried}${fence}`;
    })
    .join("\\\n");
}

const THINKING_COLORS = {
  minimal: "thinkingMinimal",
  low: "thinkingLow",
  medium: "thinkingMedium",
  high: "thinkingHigh",
  xhigh: "thinkingXhigh",
  max: "thinkingMax",
};

/**
 * The color for the allowance left: green at 80% or more, yellow at 50% or more, orange at 20% or more,
 * and red below.
 */
function remainingRgb(remaining) {
  if (remaining >= 80) return GREEN_RGB;
  if (remaining >= 50) return YELLOW_RGB;
  if (remaining >= 20) return OUTPUT_TOKEN_RGB;
  return RED_RGB;
}

/**
 * The billing segments: "api billing" or "local @ <host>" (or plain "local") in the model's color, or the plan and
 * each allowance window. The plan is in the colors of the company that sells it, which the provider id names (a
 * subscription bridge's id names its company), so a Claude model on a Google plan keeps the plan in Google's colors.
 * When the provider id names no company, the plan takes the model's colors.
 */
export function quotaSegments(quota, provider, modelId) {
  if (!quota) return [];
  if (quota.apiBilling === true) return [colorModel("api billing", provider, modelId)];
  if (quota.local === true) {
    const label = quota.host ? `local @ ${quota.host}` : "local";
    return [colorModel(label, provider, modelId)];
  }
  if (quota.subscription === true) return [colorModel("subscription", provider, modelId)];
  const segments = [];
  const seller = markIdFor(provider, "") ? "" : modelId;
  if (quota.plan) segments.push(colorModel(quota.plan, provider, seller));
  // quotaMetadata gives only the categories that have a figure. A window carries its reset when one is known; a
  // model's own allowance never does.
  for (const { label, remaining, reset } of quota.windows ?? []) {
    // Round down, so 79.999 never reads as 80 and 99.999 never reads as 100.
    const amount = fg(remainingRgb(remaining), `${Math.floor(remaining)}%`);
    segments.push(`${fg(MUTED_RGB, `${label}:`)} ${amount}${reset ? ` ${fg(MUTED_RGB, `(${reset})`)}` : ""}`);
  }
  return segments;
}

/**
 * The thinking level in its theme color. A theme may make those colors for the input box's border rather than
 * for text, as Pi's light theme does; then the level is drawn in the theme's muted color.
 */
function thinkingText(theme, level) {
  const token = THINKING_COLORS[level] ?? "thinkingText";
  let rgb;
  try {
    rgb = ansiRgb(theme.getFgAnsi?.(token));
  } catch {
    rgb = undefined;
  }
  if (rgb && legible(rgb) !== rgb) return theme.fg("muted", level);
  return theme.fg(token, level);
}

/** Keep billing before the session id. When space runs out, shorten billing before the model. */
export function modelLine(data, width) {
  const { theme, provider, thinking } = data;
  useSurface(theme);
  const id = plainName(data.modelId) || "unknown";
  const company = plainName(companyName(provider, id, data.providerName));
  const parts = [
    colorModel(id, provider, id),
    company && fg(WHITE_RGB, company),
    thinking && thinking !== "off" && thinkingText(theme, plainName(thinking)),
  ];
  const left = ` ${parts.filter(Boolean).join("  ")}`;
  const session = data.sessionId ? theme.fg("muted", `Session: ${plainName(data.sessionId)}`) : "";
  const segments = quotaSegments(data.quota, provider, id);
  const lw = visibleWidth(left);
  const sw = visibleWidth(session);
  if (segments.length > 0) {
    const billing = segments.join("  ");
    let gap = width - lw - visibleWidth(billing);
    if (session && gap >= sw + 4) return `${left}${" ".repeat(gap - sw - 2)}${billing}  ${session}`;
    if (gap >= 2) return left + " ".repeat(gap) + billing;
    // Leave two spaces before the billing text and three columns for the ellipsis.
    while (segments.length > 1) {
      gap += visibleWidth(segments.pop()) + 2;
      if (gap >= 5) return `${left}${" ".repeat(gap - 3)}${segments.join("  ")}  …`;
    }
    return `${truncateToWidth(left, Math.max(0, width - 2), "")} …`;
  }
  if (session && lw + 1 + sw <= width) return left + " ".repeat(width - lw - sw) + session;
  return lw <= width ? left : truncateToWidth(left, width, "…");
}

/**
 * Whether the input box drew in the current frame. Pi draws each frame top to bottom, the input box before the
 * widgets below it and the footer, and puts a dialog (such as /model, /login, or an extension's confirm) in the
 * input box's place. The input box marks each frame it draws; the footer reads and clears the mark, so a frame
 * with no mark is one where a dialog has replaced the input box.
 */
export function createEditorPresence() {
  let drawn = false;
  return {
    markDrawn() {
      drawn = true;
    },
    takeEditorOut() {
      const out = !drawn;
      drawn = false;
      return out;
    },
  };
}

/** Keep the model line above the status while a dialog hides the editor.
 * @param {string[]} footer
 * @param {string} modelLine
 */
export function footerRowsWith(footer, modelLine) {
  return modelLine ? ["", modelLine, "", ...footer] : footer;
}
