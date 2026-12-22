// The context meter on the status line: how much of the model's context window the conversation uses, as
//
//   [██████░░░░░░░░░░░░░░] 54.0k/200.0k (27%)
//
// It is drawn only while no other package draws one. Packages agree on that over Pi's event bus: this package asks
// with METER_REQUEST_EVENT, and a package that draws its own meter answers with METER_EVENT in the same call, or
// announces it the same way when it loads later. The answer names the status key it draws under. This package
// steps aside only while that status is on the status line, so one meter is always on screen.
import { stripVTControlCharacters } from "node:util";

export const METER_REQUEST_EVENT = "context-meter-capabilities-request";
export const METER_REQUEST_SCHEMA = "context-meter-capabilities-request.v1";
export const METER_EVENT = "context-meter-capabilities";
export const METER_SCHEMA = "context-meter-capabilities.v1";

const CELLS = 20;

/** The status key named by an answer in the agreed shape, or undefined for anything else. */
export function meterAnswer(data) {
  if (!data || typeof data !== "object" || data.schema !== METER_SCHEMA) return undefined;
  const key = typeof data.statusKey === "string" ? data.statusKey.trim() : "";
  return key || undefined;
}

/**
 * Whether the package that announced a meter under `key` is drawing it now: its status is present and shows text.
 * Before the package first draws, after it removes its status, or after a reload without it, this is false.
 * @param {ReadonlyMap<string, string> | undefined} statuses @param {string | undefined} key
 */
export function meterDrawn(statuses, key) {
  if (!key) return false;
  const status = statuses?.get(key);
  return typeof status === "string" && stripVTControlCharacters(status).trim() !== "";
}

/** 950 -> "950", 54000 -> "54.0k", 1000000 -> "1.00M"; unknown -> "--". */
export function formatTokens(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "--";
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 1_000_000) return `${(value / 1_000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(2)}M`;
}

/**
 * The meter for Pi's context usage ({ tokens, contextWindow }), in the theme's own colors: success below half,
 * warning below 80%, error above. With no known window or token count, the bar stays empty and the share reads
 * --%, so it never shows a wrong figure. Without usage at all, nothing.
 * @param {{ tokens?: number | null, contextWindow?: number } | undefined} usage
 * @param {any} theme a Pi theme, or anything with fg(token, text)
 */
export function contextMeter(usage, theme) {
  if (!usage) return "";
  const { tokens, contextWindow } = usage;
  const knownTokens = typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0;
  const knownWindow = typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0;
  const limit = knownWindow ? formatTokens(contextWindow) : "--";
  if (!knownTokens || !knownWindow)
    return theme.fg("muted", `[${"░".repeat(CELLS)}] ${formatTokens(tokens)}/${limit} (--%)`);
  const share = tokens / contextWindow;
  const cells = Math.min(CELLS, Math.ceil(Math.min(1, share) * CELLS));
  const token = share < 0.5 ? "success" : share < 0.8 ? "warning" : "error";
  return theme.fg(
    token,
    `[${"█".repeat(cells)}${"░".repeat(CELLS - cells)}] ${formatTokens(tokens)}/${limit} (${Math.floor(share * 100)}%)`,
  );
}
