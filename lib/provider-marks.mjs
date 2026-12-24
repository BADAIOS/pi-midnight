/**
 * Shared marks version 1.2.1.
 *
 * Animated marks for the model company doing the work: on Pi's working line, and beside any running agent another
 * package shows. Each mark is a few dots that suggest the company's logo, never the logo itself. Every mark glows
 * between 75% and 100% brightness. A provider with no mark gets Pi's own braille spinner in amber. companyName
 * gives the official name of the company whose mark a model gets, so a mark and a name never disagree.
 *
 * Packages that show marks carry an identical copy of this file. provider-marks.json beside it records the version
 * and the file's sha256, and docs/for-package-authors.md ("Shared marks") says how to vendor and check it. Change it
 * only here, raise the version, and run script/marks-digest --write.
 */

/** Every mark is drawn in this many columns, padded with spaces, so the text after it lines up. */
export const MARK_SLOT = 3;
/** About how long one glow pulse lasts. Each mark rounds it to a whole number of its own frames. */
const GLOW_MS = 1400;
/** About how long the Gemini sparkle takes to move through its four colors. */
const GEMINI_CYCLE_MS = 2400;
/** Pi's standard spinner frames and speed, from pi-tui's Loader, and the amber it is drawn in. */
export const PI_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const PI_SPINNER_MS = 80;
const ACCENT = [255, 179, 71];

/** Converts 4 rows of "X" and "." with an even width to braille. Each cell is 2 dot columns by 4 dot rows. */
function braille(rows) {
  const bits = [
    [0x01, 0x08],
    [0x02, 0x10],
    [0x04, 0x20],
    [0x40, 0x80],
  ];
  let out = "";
  for (let c = 0; c < rows[0].length; c += 2) {
    let code = 0x2800;
    for (let r = 0; r < 4; r++) for (let d = 0; d < 2; d++) if (rows[r][c + d] === "X") code |= bits[r][d];
    out += String.fromCodePoint(code);
  }
  return out;
}
const mix = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
const one = (rgb) => () => [rgb];

// The Gemini logo's colors, which the Gemini mark's color moves through.
const GEMINI_COLORS = [
  [218, 88, 106],
  [51, 134, 254],
  [29, 183, 113],
  [239, 197, 25],
];

// The OpenBMB mark is staggered bricks that stack up from the bottom row, hold, and then clear. The left half is
// the logo's deep blue, and the right half is its cyan.
const BRICK_L = ["XX", ".X", "XX", ".X"],
  BRICK_R = ["X.", "XX", "X.", "XX"];
const stack = (n) => {
  const keep = (rows) => rows.map((row, k) => (k >= 4 - n ? row : ".."));
  return braille(keep(BRICK_L)) + braille(keep(BRICK_R));
};
const openbmb = [1, 2, 3, 4, 4, 4, 4, 4, 0].map(stack);

const SPECS = {
  claude: { frames: ["✢", "✳", "✶", "✻", "✽"], ms: 120, colors: one([232, 145, 45]) },
  gpt: { frames: ["✿", "❀", "✾", "❁"], ms: 200, colors: one([116, 170, 156]) },
  grok: { frames: ["○", "⊘", "⌀", "⌀", "⌀", "⌀", "⊘", "○"], ms: 140, bold: true, colors: one([255, 255, 255]) },
  deepseek: { frames: ["◕⌁", "◕~", "◕⌁", "◕̇~", "◕⌁", "◕~"], ms: 180, bold: true, colors: one([77, 107, 254]) },
  meta: { frames: ["∞", "∞", "⋈", "∞", "∞", "⋈"], ms: 180, bold: true, colors: one([0, 129, 251]) },
  gemini: {
    frames: ["✧", "✦", "✦", "✦", "✧", "✦", "✦", "✦"],
    ms: 180,
    bold: true,
    colors: (step, steps) => {
      const p = (step / steps) * GEMINI_COLORS.length,
        i = Math.floor(p);
      return [mix(GEMINI_COLORS[i % 4], GEMINI_COLORS[(i + 1) % 4], p - i)];
    },
  },
  kimi: { frames: ["☾", "☾", "☽", "☽"], ms: 260, bold: true, colors: one([255, 255, 255]) },
  qwen: { frames: ["⬡", "⏣", "⎈", "❂", "✵", "❂", "⎈", "⏣"], ms: 160, bold: true, colors: one([97, 92, 237]) },
  openbmb: {
    frames: openbmb,
    ms: 180,
    bold: true,
    colors: () => [
      [50, 94, 254],
      [0, 212, 238],
    ],
  },
  glm: { frames: ["⟋", "⧄", "ℤ", "ℤ", "ℤ", "ℤ", "⧄", "⟋"], ms: 140, bold: true, colors: one([255, 255, 255]) },
};
const SPINNER = { frames: PI_SPINNER_FRAMES, ms: PI_SPINNER_MS, colors: one(ACCENT) };

/**
 * Which mark a provider and model get. The model name decides first, because a router, a local runner, or a
 * proxy can run several companies' models under one provider id. When the name names no company, such as a model
 * released after this file, the provider id decides, so the model shows its provider's company mark. Undefined
 * means no mark.
 */
export function markIdFor(provider, model) {
  const id = (provider ?? "").toLowerCase(),
    name = (model ?? "").toLowerCase();
  return markForName(name) ?? markForProvider(id);
}

/** Each mark's company, by the company's own spelling. */
const COMPANY_NAMES = Object.freeze({
  claude: "Anthropic",
  gpt: "OpenAI",
  grok: "xAI",
  deepseek: "DeepSeek",
  meta: "Meta",
  gemini: "Google",
  kimi: "Moonshot AI",
  qwen: "Alibaba",
  openbmb: "OpenBMB",
  glm: "Z.ai",
});

/**
 * The official name of the company whose model this is, chosen exactly as markIdFor chooses the mark: the model
 * name first, then the provider id. A Claude model served through another company's subscription is Anthropic's.
 * When no company matches, such as a router whose models are routes, it is the name the provider registered with
 * Pi, else the provider id unchanged. A name is never guessed.
 * @param {string | undefined} providerId
 * @param {string | undefined} modelName
 * @param {string | undefined} [registeredName]
 * @returns {string}
 */
export function companyName(providerId, modelName, registeredName) {
  const mark = markIdFor(providerId, modelName);
  if (mark) return COMPANY_NAMES[mark];
  return (registeredName ?? "").trim() || (providerId ?? "");
}

// Llama is Meta's model. Ollama, llama.cpp and the programs named after it run any company's models.
const LLAMA = /(?<!o)llama(?![-_.]?(?:cpp|server|swap|file))/;

// A provider id names its company at the start, such as "anthropic" or "xai-team", or anywhere in it, such as a
// subscription bridge's "claude-sub". Short ids that other words contain ("xai", "meta", "zai") count only at the start.
/** @type {[string, string][]} */
const PROVIDER_STARTS = [
  ["xai", "grok"],
  ["meta", "meta"],
  ["zai", "glm"],
];
/** @type {[RegExp, string][]} */
const PROVIDER_NAMES = [
  [/anthropic|claude/, "claude"],
  [/openai|codex|gpt/, "gpt"],
  [/grok/, "grok"],
  [/deepseek/, "deepseek"],
  [LLAMA, "meta"],
  [/google|gemini/, "gemini"],
  [/moonshot|kimi/, "kimi"],
  [/qwen|alibaba|dashscope/, "qwen"],
  [/openbmb|minicpm/, "openbmb"],
  [/zhipu|chatglm|bigmodel|(?:^|[-_/.])(?:glm|z[-.]ai)(?:$|[-_/.:\d])/, "glm"],
];

function markForProvider(id) {
  for (const [start, mark] of PROVIDER_STARTS) if (id.startsWith(start)) return mark;
  for (const [pattern, mark] of PROVIDER_NAMES) if (pattern.test(id)) return mark;
  return undefined;
}

function markForName(name) {
  if (/claude|fable|opus|sonnet|haiku/.test(name)) return "claude";
  if (/(^|\/)(gpt|o[1-9])|codex/.test(name)) return "gpt";
  if (name.includes("grok")) return "grok";
  if (name.includes("deepseek")) return "deepseek";
  if (name.startsWith("muse-") || name.includes("muse-spark") || LLAMA.test(name)) return "meta";
  if (name.includes("gemini") || name.includes("gemma")) return "gemini";
  if (/kimi|moonshot/.test(name)) return "kimi";
  if (name.includes("qwen")) return "qwen";
  if (/minicpm|openbmb/.test(name)) return "openbmb";
  if (/(?:^|[-_/.:\s])(?:chat|auto)?glm(?:[-_/.:\s\d]|$)|(?:^|\/)z[-.]?ai\//.test(name)) return "glm";
  return undefined;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const lcm = (a, b) => (a / gcd(a, b)) * b;
const paint = (rgb, text) => `\x1b[38;2;${rgb.map((v) => Math.round(v)).join(";")}m${text}\x1b[39m`;
const cache = new Map();

/** Splits a frame into the cells the terminal draws. A base character and its combining marks stay one cell. */
const segmenter = (() => {
  try {
    const Ctor = Intl.Segmenter;
    return typeof Ctor === "function" ? new Ctor("en", { granularity: "grapheme" }) : undefined;
  } catch {
    return undefined;
  }
})();
const cellsOf = (frame) => (segmenter ? [...segmenter.segment(frame)].map((part) => part.segment) : Array.from(frame));

/**
 * One full loop of a mark, glow included, as colored frames shown `intervalMs` apart. The glow (and Gemini's color
 * cycle) is rounded to whole frames, so the last frame runs smoothly into the first. A base character and its
 * combining mark, such as the DeepSeek spout, paint as one cell. So the mark's tail never splits from its body.
 */
function loop(spec) {
  const known = cache.get(spec);
  if (known) return known;
  const glowSteps = Math.max(1, Math.round(GLOW_MS / spec.ms)),
    colorSteps = spec === SPECS.gemini ? Math.max(1, Math.round(GEMINI_CYCLE_MS / spec.ms)) : 1;
  const length = lcm(lcm(spec.frames.length, glowSteps), colorSteps);
  const frames = [];
  for (let step = 0; step < length; step++) {
    const brightness = 0.75 + 0.25 * (0.5 + 0.5 * Math.sin((2 * Math.PI * step) / glowSteps));
    const colors = spec.colors(step % colorSteps, colorSteps);
    const cells = cellsOf(spec.frames[step % spec.frames.length]);
    // Same-color runs paint together, so a color change never lands between a base character
    // and its combining mark.
    let body = "";
    let run = "";
    let runRgb;
    const flush = () => {
      if (!run || !runRgb) return;
      body += paint([runRgb[0] * brightness, runRgb[1] * brightness, runRgb[2] * brightness], run);
      run = "";
      runRgb = undefined;
    };
    cells.forEach((cell, k) => {
      const rgb = colors[Math.min(k, colors.length - 1)];
      const same = runRgb !== undefined && rgb.every((v, i) => v === runRgb[i]);
      if (!same) flush();
      run += cell;
      runRgb = rgb;
    });
    flush();
    frames.push((spec.bold ? "\x1b[1m" : "") + body + (spec.bold ? "\x1b[22m" : ""));
  }
  const result = { frames, intervalMs: spec.ms };
  cache.set(spec, result);
  return result;
}

/**
 * Frames for Pi's working line (ctx.ui.setWorkingIndicator). Undefined means no mark, and the caller leaves Pi's
 * own spinner in place.
 */
export function workingIndicatorFor(id) {
  if (!id) return undefined;
  const { frames, intervalMs } = loop(SPECS[id]);
  return { frames: [...frames], intervalMs };
}

/** The mark's frame at time `now` in milliseconds, colored and padded to MARK_SLOT columns. No mark gives Pi's spinner. */
export function markAt(id, now) {
  const spec = id ? SPECS[id] : SPINNER;
  const { frames, intervalMs } = loop(spec);
  const frame = frames[Math.floor(Math.max(0, now) / intervalMs) % frames.length];
  const pad = Math.max(0, MARK_SLOT - cellsOf(spec.frames[0]).length);
  return frame + " ".repeat(pad);
}

/** The mark's main color as "r;g;b", for a panel's edge bar. No mark gives the spinner's amber. */
export function markRgb(id) {
  return (id ? SPECS[id] : SPINNER)
    .colors(0, 1)[0]
    .map((v) => Math.round(v))
    .join(";");
}

/** How often a row showing a running mark redraws, so the mark moves: Pi's own spinner speed. */
export const MARK_REDRAW_MS = PI_SPINNER_MS;

/** The mark's base colors and brightness range, for tests. */
export const GLOW_RANGE = Object.freeze([0.75, 1]);
export function baseColors(id, step = 0, steps = 1) {
  return (id ? SPECS[id] : SPINNER).colors(step, steps).map((rgb) => [...rgb]);
}
export function rawFrames(id) {
  return [...(id ? SPECS[id] : SPINNER).frames];
}
export const MARK_IDS = Object.freeze([
  "claude",
  "gpt",
  "grok",
  "deepseek",
  "meta",
  "gemini",
  "kimi",
  "qwen",
  "openbmb",
  "glm",
]);
