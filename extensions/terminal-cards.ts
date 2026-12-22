import { basename, dirname } from "node:path";
import {
  type ExtensionAPI,
  getLanguageFromPath,
  highlightCode,
  type Theme,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  Box,
  getCapabilities,
  sliceByColumn,
  stripTerminalSequences,
  Text,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { activityColor, themeVar } from "../lib/activity-colors.mjs";
import { frameToken, labelColor as readableLabel } from "../lib/card-colors.mjs";
import { loadSettings } from "../lib/settings.mjs";

type ToolRenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type CardRenderContext = ToolRenderContext & {
  args: { offset?: number | null; limit?: number | null; content?: string } | undefined;
};

function readRangeLabel(args: CardRenderContext["args"]): string | undefined {
  const rawOffset = args?.offset;
  const rawLimit = args?.limit;
  let start: number | undefined;
  if (rawOffset !== undefined && rawOffset !== null) {
    if (typeof rawOffset !== "number" || !Number.isInteger(rawOffset) || rawOffset < 0) return undefined;
    if (rawOffset > 0) start = rawOffset;
  }
  if (rawLimit === undefined || rawLimit === null) return start === undefined ? undefined : `lines ${start} onward`;
  if (typeof rawLimit !== "number" || !Number.isInteger(rawLimit) || rawLimit <= 0) return undefined;
  const from = start ?? 1;
  return `lines ${from}-${from + rawLimit - 1}`;
}

// These cards only draw. Running a tool, choosing which tools the model sees, and building a tool's
// arguments and results stay with the tool that provides them.
//
// Some tools keep their own display, because a card around one would frame it twice: Pi's shell tools, which
// this package's command boxes draw, every tool that draws its own frame (renderShell "self"), and every tool
// named in the keepToolDisplays setting. The shell tools
// count only under their exact names, the names the command boxes draw. A tool such as mcp__server__bash
// gets an ordinary card.
const SHELL_TOOLS = ["bash", "powershell"];

/**
 * Whether a tool keeps its own display: an exact shell tool name, or a name in keepToolDisplays, written in
 * full or as the part after the last "__" or ".".
 */
export function keepsOwnDisplay(name: string, settings: { keepToolDisplays?: string[] } = {}): boolean {
  if (SHELL_TOOLS.includes(name)) return true;
  const kept = new Set(settings.keepToolDisplays ?? []);
  return kept.has(name) || kept.has(leaf(name));
}
const operations: Record<string, string> = {
  read: "READ",
  write: "WRITE",
  edit: "EDIT",
  grep: "SEARCH",
  ls: "LIST",
  find: "FIND",
};
const cardState = Symbol("terminal-card");
type Downstream = {
  state: Record<string, unknown>;
  call?: Component;
  result?: Component;
  hasResult?: boolean;
};
function stateOf(ctx: ToolRenderContext): Downstream {
  ctx.state[cardState] ??= { state: {} };
  return ctx.state[cardState];
}
function leaf(name: string): string {
  return name.split(/__|\./).at(-1) ?? name;
}
function clean(value: unknown): string {
  return (
    stripTerminalSequences(String(value ?? ""))
      // Remove literal terminal control characters from display text.
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
      .replace(/\t/g, "  ")
  );
}
function json(value: unknown): string {
  // A circular value or a BigInt cannot be written as JSON. The card shows a note instead of failing to draw.
  try {
    return clean(JSON.stringify(value, null, 2) ?? "");
  } catch {
    return "(could not be shown as JSON)";
  }
}
function title(name: string, args: any) {
  // A service method named "read" is not a filesystem operation. Only the table's own keys count, so a tool
  // named like an object property, such as "constructor", is an ordinary tool.
  const operation = Object.hasOwn(operations, name) ? operations[name] : undefined;
  const path = clean(args?.path ?? args?.file_path);
  const skill = operation === "READ" && basename(path) === "SKILL.md";
  const family = skill ? "SKILL" : (operation ?? "TOOL");
  const file = basename(path.replace(/\/+$/, ""));
  const verbs: Record<string, string> = {
    READ: "Read",
    WRITE: "Write",
    EDIT: "Update",
    LIST: "List",
  };
  let summary: string;
  if (skill) {
    // A SKILL.md with no named folder above it, such as "./SKILL.md", keeps the file name.
    const folder = basename(dirname(path));
    summary = `Read ${folder && folder !== "." && folder !== ".." ? folder : "SKILL.md"}`;
  } else if (verbs[family]) summary = `${verbs[family]} ${file || "file"}`;
  else if (family === "SEARCH" || family === "FIND")
    summary = `Find ${clean(args?.pattern) || "matches"}${path ? ` in ${path}` : ""}`;
  else {
    const words = clean(leaf(name))
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim();
    summary = words ? words[0].toUpperCase() + words.slice(1) : "Service request";
  }
  const namespace = clean(name).replace(/^functions(?:\.|__)/, "");
  if (namespace === "mcp" || namespace.startsWith("mcp__")) {
    const parts = namespace.split("__");
    const server = clean(args?.server) || (parts.length > 1 ? parts[1] : "");
    const requested = clean(args?.tool ?? args?.describe);
    const action =
      requested ||
      (parts.length > 2
        ? summary
        : args?.search
          ? "Search"
          : args?.connect
            ? `Connect ${clean(args.connect)}`
            : args?.instructions
              ? `Instructions ${clean(args.instructions)}`
              : args?.action
                ? clean(args.action)
                : server
                  ? "List tools"
                  : "Status");
    // A tool name that cannot be split into a server and a tool stays whole. The card never guesses
    // where a server name ends and a tool name that contains underscores begins.
    summary = ["MCP", server, action].filter(Boolean).join(" · ");
  }
  return { family, summary: summary.replace(/\s+/g, " "), path };
}

// Each family's label color: the theme's activity color when it names one, else this package's own color for the
// family, shifted to a shade of the same hue that reads on the theme's background (lib/card-colors.mjs).
const ACTIVITIES: Record<string, string> = { SKILL: "skill", TOOL: "tool" };
const OWN_COLORS: Record<string, string> = { files: "#4FC3F7", skill: "#FF6A2B", tool: "#B9C0C9" };
function labelColor(theme: Theme, family: string): any {
  const key = ACTIVITIES[family] ?? "files";
  return readableLabel(theme, OWN_COLORS[key], activityColor(theme, key)) ?? "accent";
}

// The strongest text color: the theme's own "textStrong" when it names one, as Midnight does, else its text color.
const strongText = (theme: Theme): any => themeVar(theme, "textStrong") ?? "text";

// Pi's Box still lays out the card's contents and handles the mouse and keyboard focus. The frame only
// replaces Box's padding. It reads no input and leaves the contents' structure as it is.
class Card extends Box {
  private draw: (card: Card, width: number) => { family: string; theme: Theme };
  private pad: number;
  private downstream: Component[] = [];
  constructor(draw: Card["draw"], pad: number) {
    super(0, 1);
    this.draw = draw;
    this.pad = pad;
  }
  update(draw: Card["draw"], pad: number, downstream: Component[]) {
    this.draw = draw;
    this.pad = pad;
    this.downstream = downstream;
  }
  invalidate() {
    super.invalidate();
    // The tool's own renderings stay part of the card while Details is closed, so a theme change still
    // reaches them.
    for (const child of this.downstream) if (!this.children.includes(child)) child.invalidate();
  }
  render(width: number): string[] {
    if (width <= 0) return [];
    const framed = width >= 12;
    const pad = framed ? Math.min(Math.max(0, this.pad), Math.floor((width - 10) / 2)) : 0;
    const inset = framed ? pad + 2 : 0;
    this.setPaddingX(inset);
    this.clear();
    const { family, theme } = this.draw(this, Math.max(1, width - inset * 2));
    const lines = super.render(width);
    if (!framed) return [...lines];
    // The outline is the theme's borderMuted, or muted on a light theme where borderMuted is too faint.
    const outline = frameToken(theme);
    const gray = (s: string) => theme.style(s, { fg: outline as any });
    const label = theme.style(`${family}:`, { fg: labelColor(theme, family), bold: true });
    const span = width - pad * 2;
    const lead = span >= visibleWidth(label) + 4 ? "╭─" : "╭";
    const top = gray(lead) + label + gray(` ${"─".repeat(Math.max(0, span - visibleWidth(label) - lead.length - 2))}╮`);
    const margin = " ".repeat(pad);
    return lines.map((line, index) => {
      if (index === 0) return margin + top + margin;
      if (index === lines.length - 1) return margin + gray(`╰${"─".repeat(span - 2)}╯`) + margin;
      return margin + gray("│ ") + sliceByColumn(line, inset, width - inset * 2) + gray(" │") + margin;
    });
  }
}

// Pi's own tools report truncation in two places. One is their details: truncation.truncated, the
// *LimitReached flags, and linesTruncated. The other is a bracketed notice at the end of the text. Only
// those count. Ordinary words such as "truncated" in the returned content do not. An explicit
// truncation.truncated of false means the result is complete.
const TRUNCATION_NOTICE =
  /\n\n\[(?:Showing (?:lines \d+-\d+ of \d+|last [^\]\n]+ of line \d+)|\d+ more lines in file\.|Line \d+ is [^\]\n]+ exceeds [^\]\n]+ limit\.|[^\]\n]*\blimit reached\b|Some lines truncated to \d+ chars)[^\]\n]*\]\s*$/;
export function isTruncated(details: any, returned: string): boolean {
  if (details && typeof details === "object") {
    if (details.truncation?.truncated === true) return true;
    if (
      details.matchLimitReached ||
      details.resultLimitReached ||
      details.entryLimitReached ||
      details.linesTruncated === true
    )
      return true;
    if (details.truncation?.truncated === false) return false;
  }
  return TRUNCATION_NOTICE.test(returned);
}

function renderCard(
  name: string,
  result: any,
  ctx: CardRenderContext,
  theme: Theme,
  expanded: boolean,
  previous?: Component,
): Card {
  const state = stateOf(ctx);
  const identity = title(name, ctx.args);
  const nativeFile = Object.hasOwn(operations, name);
  const returned =
    result?.content
      ?.filter((part: any) => part.type === "text")
      .map((part: any) => clean(part.text))
      .join("\n") ?? "";
  const canDisplayImages = ctx.showImages && Boolean(getCapabilities().images);
  const canDisplayImage = (part: any) => canDisplayImages && Boolean(part.data && part.mimeType);
  const hasDisplayedImage =
    result?.content?.some((part: any) => part.type === "image" && canDisplayImage(part)) ?? false;
  const truncated = isTruncated(result?.details, returned);
  const status = !result
    ? ctx.executionStarted
      ? "Running"
      : "Waiting"
    : ctx.isError
      ? "Error"
      : ctx.isPartial
        ? "Partial"
        : truncated
          ? "Truncated"
          : returned || result?.content?.some((part: any) => part && part.type !== "text")
            ? "Returned"
            : "Empty";
  // A check mark means the tool returned a response. It does not mean a background job finished.
  const sign = ctx.isError ? "×" : !result ? "●" : ctx.isPartial || truncated ? "!" : "✓";
  const signColor: any = ctx.isError
    ? "error"
    : !result
      ? strongText(theme)
      : ctx.isPartial || truncated
        ? "warning"
        : "success";
  const draw = (card: Card, width: number) => {
    const muted = (s: string) => theme.style(s, { fg: "muted" as any });
    const add = (s: string) =>
      card.addChild({
        render: (columns) => {
          // A two-column character cannot fit a one-column terminal. Show it as a \u{...} escape instead
          // of dropping returned text or overflowing the width. Color and style codes stay as they are.
          const fitted =
            columns === 1
              ? Array.from(s)
                  .map((char) => (visibleWidth(char) > 1 ? `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}` : char))
                  .join("")
              : s;
          return new Text(fitted, 0, 0).render(columns);
        },
        invalidate() {},
      });
    const summary =
      theme.style(sign, { fg: signColor, bold: true }) +
      " " +
      theme.style(identity.summary, { fg: strongText(theme), bold: true });
    add(
      truncateToWidth(summary, Math.max(1, width - (width >= 3 ? 2 : 0))) +
        (width >= 3 ? muted(` ${expanded ? "▾" : "▸"}`) : ""),
    );
    if (identity.family === "READ" || identity.family === "SKILL") {
      const range = readRangeLabel(ctx.args);
      if (range) add(muted(range));
    }
    add(muted(truncateToWidth(`${identity.path ? `${identity.path} · ` : ""}${status} · Details`, width)));
    if (expanded) {
      add(muted("─".repeat(width)));
      if (nativeFile) {
        // Like Pi's read-free write preview, highlight the source from the arguments, not the file. Use
        // the public highlighting helpers without adding Pi's second tool header or decoding backslashes.
        const source = name === "write" && typeof ctx.args?.content === "string" ? clean(ctx.args.content) : undefined;
        if (source !== undefined) {
          const language = getLanguageFromPath(identity.path);
          add(
            source
              ? source.trim()
                ? language
                  ? highlightCode(source, language).join("\n")
                  : theme.fg("toolOutput", source)
                : muted("(whitespace-only source)")
              : muted("(empty file)"),
          );
        }
        const rows = !ctx.isPartial ? (state.result?.render(width) ?? []) : [];
        const rendered = rows.some((row) => clean(row).trim());
        if (rendered) add(rows.join("\n"));
        // Pi's successful write renderer is intentionally empty. The source and status already say what
        // happened; keep any other response, including errors and partial output, as a raw fallback.
        const receipt =
          source !== undefined &&
          !ctx.isError &&
          !ctx.isPartial &&
          !truncated &&
          returned === `Successfully wrote to ${identity.path}`;
        const hasTextFallback = returned.trim().length > 0 || !hasDisplayedImage;
        if (result && !rendered && !receipt && hasTextFallback)
          add(theme.fg(ctx.isError ? "error" : "toolOutput", returned || "(no text returned)"));
        for (const part of result?.content ?? []) {
          if (part.type === "image" && !rendered && !canDisplayImage(part))
            add(muted(`[Image: ${clean(part.mimeType)}; inline display is controlled by Pi]`));
          else if (part.type !== "text" && part.type !== "image") add(muted(json(part)));
        }
      } else {
        add(muted(`Details\nTool: ${clean(name)}\nArguments:\n${json(ctx.args)}`));
        if (state.call || state.result) {
          add(muted("Original rendering"));
          if (state.call) card.addChild(state.call);
          if (state.result) card.addChild(state.result);
        }
        if (result) {
          // The tool's own rendering, under "Original rendering", may summarize or leave out content. So the
          // card also shows every returned text block.
          add(muted("Returned content"));
          add(theme.fg("toolOutput", returned || "(no text returned)"));
          for (const part of result.content ?? []) {
            if (part.type === "image")
              add(muted(`[Image: ${clean(part.mimeType)}; inline display is controlled by Pi]`));
            else if (part.type !== "text") add(muted(json(part)));
          }
          if (result.details !== undefined) add(muted(`Result details:\n${json(result.details)}`));
        }
      }
      if (truncated) add(theme.fg("warning", "Result is truncated. Expansion cannot recover omitted content."));
    }
    return { family: identity.family, theme };
  };
  const card = previous instanceof Card ? previous : new Card(draw, ctx.outputPad);
  card.update(
    draw,
    ctx.outputPad,
    [state.call, state.result].filter((child): child is Component => child !== undefined),
  );
  return card;
}

export default function terminalCards(pi: ExtensionAPI) {
  const { settings } = loadSettings();
  pi.registerToolRenderer((name, next): ToolRenderers | undefined => {
    const downstream = next();
    // Native file cards supply their own titles and write source. Keep their call renderers off: edit's
    // call renderer reads the filesystem asynchronously to build a preview. Result renderers still draw
    // Pi's colored diff, images, and truncation notices. Pi's self-shelled edit tool still gets a card.
    const nativeFile = Object.hasOwn(operations, name);
    if (keepsOwnDisplay(name, settings) || (!nativeFile && downstream?.renderShell === "self")) return downstream;
    return {
      renderShell: "self",
      renderCall(args, theme, ctx) {
        const state = stateOf(ctx);
        if (!nativeFile && downstream?.renderCall) {
          state.call = downstream.renderCall(args, theme, {
            ...ctx,
            state: state.state,
            lastComponent: state.call,
          });
        }
        const card = renderCard(name, undefined, ctx as CardRenderContext, theme, ctx.expanded, ctx.lastComponent);
        return {
          render: (width) => (state.hasResult ? [] : card.render(width)),
          invalidate: () => card.invalidate(),
          handleMouse: (event) => card.handleMouse(event),
        };
      },
      renderResult(result, options, theme, ctx) {
        const state = stateOf(ctx);
        state.hasResult = true;
        if (downstream?.renderResult) {
          // Sanitize native display text before Pi adds syntax or diff colors. The original result, images,
          // and generic renderers' inputs stay unchanged.
          const displayed = nativeFile
            ? {
                ...result,
                content: result.content.map((part) =>
                  part.type === "text" ? { ...part, text: clean(part.text) } : part,
                ),
                details:
                  name === "edit" && typeof result.details?.diff === "string"
                    ? { ...result.details, diff: clean(result.details.diff) }
                    : result.details,
              }
            : result;
          state.result = downstream.renderResult(displayed, options, theme, {
            ...ctx,
            state: state.state,
            lastComponent: state.result,
          });
        }
        return renderCard(name, result, ctx as CardRenderContext, theme, options.expanded, ctx.lastComponent);
      },
    };
  });
}
