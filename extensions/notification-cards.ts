import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import * as sdk from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import {
  colorToRgb,
  Spacer,
  stripTerminalSequences,
  Text,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { themeVar } from "../lib/activity-colors.mjs";
import { themeBackground } from "../lib/card-colors.mjs";

// Warning and error cards. Pi prints a warning or an error, its own or a package's from ctx.ui.notify, as one line of
// colored text, an error thrown by a package the same way, and the error below a reply that failed or was cut off. This
// draws each as a card: a tint of the warning or error color inside, thin strokes of that color at the cell's edge, and
// "! Warning:" or "! Error:" before the text.
//
// This is the one place the package reaches past Pi's supported extension interfaces: no interface lets an extension
// draw Pi's own notices. It wraps three methods of Pi's interactive mode, showWarning, showError and
// showExtensionError, and updateContent of Pi's assistant-message component. Each still runs first and adds what it
// always adds. showWarning and showError add a Spacer and one text component. showExtensionError adds one text
// component, and a second for the stack when there is one. updateContent adds a Spacer and one text line below a reply
// that failed or was cut off. The wrapper then replaces only the render of the notice's text component; the stack, and
// the /bug hint Pi adds after a failed reply, keep Pi's drawing. It edits no Pi file. When anything differs from that shape, such as in another Pi version, the notice keeps Pi's own text. The wrappers come off at session_shutdown, and a new session start takes off any left by
// an earlier instance before it wraps, so a /reload never leaves two.
//
// The wrappers go on in session_start, the first handler that has the session's theme. package.json lists this
// extension first, and Pi runs session_start handlers in load order, so a warning the package's other handlers give
// at session start is already a card.

const OWNER = Symbol.for("pi-midnight.notification-cards");
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const RESET = "\x1b[0m";
/** How much of the warning or error color the inside of a card takes; the rest is the theme's background. */
export const TINT = 0.22;
type Level = "error" | "warning";
type Host = {
  chatContainer?: { children?: Component[] };
  outputPad?: number;
  toolOutputExpanded?: boolean;
  ui?: { requestRender?: () => void };
};
type CardComponent = Component & {
  setExpanded?: (expanded: boolean) => void;
  handleMouse?: (event: TuiMouseEvent) => TuiMouseEventResult | undefined;
};
type Method = (this: Host, ...args: unknown[]) => unknown;
type Name = "showError" | "showWarning" | "showExtensionError";
type Wrapped = Partial<Record<Name, Method>> & { [OWNER]?: { cleanup(): void } };

/**
 * The methods wrapped, and what each one adds. showError and showWarning add a Spacer and one text component, and
 * the card takes the message they were given. showExtensionError adds one text component, with no Spacer, and a
 * second one for the stack when there is one; the card takes the whole message Pi builds, starts with a blank row
 * as the Spacer gives the others, and the stack keeps Pi's own drawing. showExtensionError is optional: when it is
 * missing or of another shape, the other two are still wrapped.
 */
const METHODS: readonly {
  name: Name;
  level: Level;
  arity: number;
  required: boolean;
  /** The card's text, or undefined when the arguments are not what Pi passes. */
  message(args: unknown[]): string | undefined;
  /** Where the notice's text component is among the children added, or undefined for any other shape. */
  notice(added: Component[]): number | undefined;
  /** The card's margin: Pi indents showError by its output margin, the others by one column. */
  pad(host: Host): number;
  blankAbove: boolean;
}[] = [
  ...(["showError", "showWarning"] as const).map((name) => ({
    name,
    level: (name === "showError" ? "error" : "warning") as Level,
    arity: 1,
    required: true,
    message: ([text]: unknown[]) => (typeof text === "string" ? text : undefined),
    notice: (added: Component[]) => (added.length === 2 && added[0] instanceof Spacer ? 1 : undefined),
    pad: (host: Host) => (name === "showError" ? (host.outputPad ?? 1) : 1),
    blankAbove: false,
  })),
  {
    name: "showExtensionError",
    level: "error",
    arity: 3,
    required: false,
    message: ([path, error]: unknown[]) =>
      typeof path === "string" && typeof error === "string" ? `Extension "${path}" error: ${error}` : undefined,
    notice: (added: Component[]) =>
      (added.length === 1 || added.length === 2) && !added.some((child) => child instanceof Spacer) ? 0 : undefined,
    pad: () => 1,
    blankAbove: true,
  },
];

/** [r, g, b] of a theme token or var, or undefined when the theme does not give one. */
function rgbOf(value: unknown): number[] | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const { r, g, b } = colorToRgb(value as any);
  return [r, g, b].map((n) => Math.round(n));
}

/** The card's colors from the theme: the stroke, the tinted inside, and the text. */
export function cardColors(theme: Theme, level: Level): { stroke: number[]; inside: number[]; text: number[] } {
  const colors = theme.colors as Record<string, unknown>;
  const stroke = rgbOf(colors[level]);
  const text = rgbOf(themeVar(theme, "textStrong") ?? colors.text);
  if (!stroke || !text) throw new Error("the theme gives no color");
  const page = rgbOf(themeVar(theme, "background")) ?? themeBackground(theme);
  const inside = stroke.map((c, i) => Math.round(c * TINT + page[i] * (1 - TINT)));
  return { stroke, inside, text };
}

const fgCode = ([r, g, b]: number[]) => `\x1b[38;2;${r};${g};${b}m`;
const bgCode = ([r, g, b]: number[]) => `\x1b[48;2;${r};${g};${b}m`;

/** True when a notice has at least one non-empty line after its first newline. */
function isCollapsible(message: string): boolean {
  const nl = message.indexOf("\n");
  return (
    nl >= 0 &&
    message
      .slice(nl + 1)
      .split("\n")
      .some((line) => line.length > 0)
  );
}

/** Keep links byte for byte, unless a target holds a control character, strip other control sequences, and escape graphemes wider than `maxWidth`. */
function sanitizeText(text: string, maxWidth: number): string {
  return text
    .split(/(\x1b\]8;[^\x00-\x1f\x7f-\x9f]*(?:\x07|\x1b\\))/g)
    .map((part, index) => {
      if (index % 2) return part;
      const plain = stripTerminalSequences(part)
        .replace(/\t/g, "    ")
        // Other control characters are dropped, so they cannot move the cursor or change colors.
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
      // A character wider than the card, counted as the terminal draws it (one grapheme, such as a keycap emoji, can
      // be several code points), is shown as escapes instead of overflowing it.
      return Array.from(graphemes.segment(plain), ({ segment }) =>
        visibleWidth(segment) > maxWidth
          ? Array.from(segment, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`).join("")
          : segment,
      ).join("");
    })
    .join("");
}

/**
 * The card's rows for `message` at `width` columns, with `padding` columns of margin at each side. A card that is not
 * `foldable` shows every line and no arrow.
 */
export function cardLines(
  message: string,
  level: Level,
  width: number,
  padding: number,
  theme: Theme,
  expanded = true,
  foldable = true,
): string[] {
  if (width <= 0) return [];
  const { stroke, inside, text } = cardColors(theme, level);
  const pad = Math.min(Math.max(0, padding), Math.max(0, Math.floor((width - 8) / 2)));
  const outer = width - pad * 2;
  const margin = " ".repeat(pad);
  const accent = fgCode(stroke);
  const background = bgCode(inside);
  const ink = fgCode(text);
  const inner = outer >= 8 ? outer - 4 : outer;
  const prefix = `! ${level === "error" ? "Error" : "Warning"}: `;
  const collapsible = isCollapsible(message);
  const showToggle = foldable && collapsible && outer >= 8 && inner >= 3;
  const nl = message.indexOf("\n");
  const maxBody = Math.max(1, inner);
  let body: string[];
  if (collapsible) {
    const summaryWidth = showToggle ? Math.max(1, inner - 2) : maxBody;
    const summaryRows = wrapTextWithAnsi(sanitizeText(`${prefix}${message.slice(0, nl)}`, summaryWidth), summaryWidth);
    const detailRows = expanded ? wrapTextWithAnsi(sanitizeText(message.slice(nl + 1), maxBody), maxBody) : [];
    body = [...summaryRows, ...detailRows];
  } else {
    body = wrapTextWithAnsi(sanitizeText(`${prefix}${message}`, maxBody), maxBody);
  }
  // A link that the notice never closes would go on through the frame and everything drawn after it.
  body = body.map((line) => (line.includes("\x1b]8;") ? `${line}\x1b]8;;\x07` : line));
  // Each margin and each stroke starts from a reset, so only the inside is filled.
  const paint = (line: string) => RESET + margin + line + RESET + margin;
  const emphasize = (line: string, index: number) => (index === 0 ? line.replace(/^!/, "\x1b[1m!\x1b[22m") : line);
  if (outer < 8) return body.map((line, index) => paint(background + ink + emphasize(line, index)));
  const blank = () => paint(`${background + accent}▏${" ".repeat(outer - 2)}▕`);
  const marker = expanded ? "▾" : "▸";
  return [
    // The strokes sit at the cell's edge, so no fill shows outside the frame and no gap shows inside it.
    paint(accent + "▁".repeat(outer)),
    blank(),
    ...body.map((line, index) => {
      if (showToggle && index === 0) {
        const gap = Math.max(0, inner - visibleWidth(line) - 2);
        return paint(`${background + accent}▏ ${ink}${emphasize(line, index)}${" ".repeat(gap)} ${accent}${marker} ▕`);
      }
      return paint(
        `${background + accent}▏ ${ink}${emphasize(line, index)}${" ".repeat(Math.max(0, inner - visibleWidth(line)))} ${accent}▕`,
      );
    }),
    blank(),
    paint(accent + "▔".repeat(outer)),
  ];
}

/**
 * Wraps showWarning, showError and showExtensionError on `prototype` so each notice draws as a card, with `theme`
 * read at each draw. Returns the function that takes the wrappers off. Changes nothing when showError or showWarning
 * is not the expected shape, and leaves showExtensionError alone when it is not.
 */
export function installNotificationCards(prototype: object | undefined, theme: () => Theme | undefined): () => void {
  if (!prototype || !Object.isExtensible(prototype)) return () => {};
  const target = prototype as Wrapped;
  const fits = (name: Name, arity: number) =>
    typeof target[name] === "function" &&
    target[name]?.length === arity &&
    Object.getOwnPropertyDescriptor(target, name)?.writable === true;
  const chosen = METHODS.filter((method) => fits(method.name, method.arity));
  if (METHODS.some((method) => method.required && !chosen.includes(method))) return () => {};
  target[OWNER]?.cleanup();
  let active = true;
  const originals: Partial<Record<Name, Method>> = {};
  const wrappers: Partial<Record<Name, Method>> = {};
  for (const method of chosen) {
    const original = target[method.name] as Method;
    const wrapped: Method = function (...args) {
      const container = this.chatContainer;
      const count = container?.children?.length;
      const result = original.apply(this, args);
      const message = method.message(args);
      if (!active || message === undefined || count === undefined) return result;
      try {
        const children = container?.children;
        if (!children) return result;
        // Any shape other than what Pi adds keeps Pi's own drawing.
        const at = method.notice(children.slice(count));
        if (at === undefined) return result;
        const component = children[count + at] as CardComponent | undefined;
        if (!component || typeof component.render !== "function" || !Object.isExtensible(component)) return result;
        const ownRender = component.render;
        const pad = method.pad(this);
        const collapsible = isCollapsible(message);
        let expanded = this.toolOutputExpanded === true;
        component.render = function (width: number) {
          try {
            const current = active ? theme() : undefined;
            if (!current) return ownRender.call(this, width);
            const card = cardLines(message, method.level, width, pad, current, expanded);
            return method.blankAbove && card.length > 0 ? ["", ...card] : card;
          } catch {
            return ownRender.call(this, width);
          }
        };
        if (collapsible) {
          component.setExpanded = (next: boolean) => {
            if (!active) return;
            expanded = Boolean(next);
            component.invalidate?.();
          };
          component.handleMouse = (event: TuiMouseEvent) => {
            if (!active || event?.type !== "click" || event.button !== "left") return undefined;
            if (method.blankAbove && event.y < 1) return undefined;
            expanded = !expanded;
            component.invalidate?.();
            this.ui?.requestRender?.();
            return { handled: true };
          };
        }
      } catch {
        // Pi's method has already added the notice. A failure here only leaves Pi's own drawing.
      }
      return result;
    };
    // The wrapper takes as many arguments as Pi's method, so a later instance, after a /reload, sees the same shape.
    Object.defineProperty(wrapped, "length", { value: method.arity });
    originals[method.name] = original;
    wrappers[method.name] = wrapped;
    target[method.name] = wrapped;
  }
  const state = {
    cleanup() {
      active = false;
      for (const method of chosen) {
        if (target[method.name] === wrappers[method.name]) target[method.name] = originals[method.name];
      }
      if (target[OWNER] === state) delete target[OWNER];
    },
  };
  target[OWNER] = state;
  return state.cleanup;
}

const ERROR_LINE_OWNER = Symbol.for("pi-midnight.error-line-cards");
type Turn = { stopReason?: unknown; errorMessage?: unknown; content?: unknown };
type TurnHost = { contentContainer?: { children?: Component[] }; outputPad?: number };
type UpdateContent = (this: TurnHost, message: Turn, ...rest: unknown[]) => unknown;

/** The text of the error line Pi adds below a reply that failed or was cut off, or undefined when it adds none. */
function errorLine(message: Turn): string | undefined {
  if (message?.stopReason === "length") return "Response was truncated before completion.";
  if (message?.stopReason !== "error") return undefined;
  // Pi shows the error of a turn with tool calls on their cards instead.
  const content = Array.isArray(message.content) ? message.content : [];
  if (content.some((part) => part?.type === "toolCall")) return undefined;
  return typeof message.errorMessage === "string" && message.errorMessage ? message.errorMessage : "Unknown error";
}

/**
 * Wraps updateContent of Pi's assistant-message component on `prototype`, so the line Pi adds below a reply that
 * failed or was cut off draws as an error card. Pi's method still runs first and adds what it always adds, a Spacer
 * and one Text line, each time it draws the message; the wrapper replaces only that line's render. Any other shape
 * keeps Pi's text. Returns the function that takes the wrapper off.
 */
export function installErrorLineCards(prototype: object | undefined, theme: () => Theme | undefined): () => void {
  if (!prototype || !Object.isExtensible(prototype)) return () => {};
  const target = prototype as { updateContent?: UpdateContent; [ERROR_LINE_OWNER]?: { cleanup(): void } };
  if (typeof target.updateContent !== "function" || target.updateContent.length !== 1) return () => {};
  if (Object.getOwnPropertyDescriptor(target, "updateContent")?.writable !== true) return () => {};
  // An earlier instance's wrapper comes off first, so Pi's own method is the one wrapped.
  target[ERROR_LINE_OWNER]?.cleanup();
  const original = target.updateContent as UpdateContent;
  let active = true;
  const wrapped: UpdateContent = function (message, ...rest) {
    const result = original.call(this, message, ...rest);
    if (!active) return result;
    try {
      const text = errorLine(message);
      const children = this.contentContainer?.children;
      if (text === undefined || !children || children.length < 2) return result;
      const line = children[children.length - 1];
      if (!(children[children.length - 2] instanceof Spacer) || !(line instanceof Text) || !Object.isExtensible(line))
        return result;
      const ownRender = line.render;
      const pad = this.outputPad ?? 1;
      line.render = function (width: number) {
        try {
          const current = active ? theme() : undefined;
          return current ? cardLines(text, "error", width, pad, current, true, false) : ownRender.call(this, width);
        } catch {
          return ownRender.call(this, width);
        }
      };
    } catch {
      // Pi's method has already drawn the message. A failure here only leaves Pi's own drawing.
    }
    return result;
  };
  Object.defineProperty(wrapped, "length", { value: 1 });
  target.updateContent = wrapped;
  const state = {
    cleanup() {
      active = false;
      if (target.updateContent === wrapped) target.updateContent = original;
      if (target[ERROR_LINE_OWNER] === state) delete target[ERROR_LINE_OWNER];
    },
  };
  target[ERROR_LINE_OWNER] = state;
  return state.cleanup;
}

export default function notificationCards(pi: ExtensionAPI) {
  let cleanup = () => {};
  pi.on("session_start", (_event, ctx) => {
    cleanup();
    cleanup = () => {};
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    try {
      const notices = installNotificationCards((sdk as any).InteractiveMode?.prototype, () => ctx.ui.theme);
      cleanup = notices;
      const errorLines = installErrorLineCards((sdk as any).AssistantMessageComponent?.prototype, () => ctx.ui.theme);
      cleanup = () => {
        notices();
        errorLines();
      };
    } catch {
      // Pi's own notices stay as they are.
    }
  });
  pi.on("session_shutdown", () => {
    cleanup();
    cleanup = () => {};
  });
}
