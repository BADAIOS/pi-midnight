// Token and cost totals for the status line, read from the session's entries. usageTotals and the number formats
// depend only on their arguments; tokenSegment and costSegment color through lib/colors.mjs, against its surface.

import { bold, cacheRgb, fg, GREEN_RGB, INPUT_TOKEN_RGB, OUTPUT_TOKEN_RGB } from "./colors.mjs";
import { formatTokens } from "./context-meter.mjs";

export const formatCount = formatTokens;

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

function cacheHitRate(input, cacheRead, cacheWrite) {
  const prompt = input + cacheRead + cacheWrite;
  if (prompt === 0) return undefined;
  return (cacheRead / prompt) * 100;
}

function selectUsage(entry) {
  if (entry?.type === "message") {
    const role = entry.message?.role;
    if (role !== "assistant" && role !== "toolResult") return undefined;
    return entry.message?.usage;
  }
  // Pi's own usage entries (for example cache warming or a compaction summary) count toward the totals and the rate.
  if (entry?.type === "compaction" || entry?.type === "branch_summary" || entry?.type === "usage") {
    return entry.usage;
  }
  return undefined;
}

/** Sums input, output, cache, and cost over the entries. The cache rate is the session's cumulative rate. */
export function usageTotals(entries) {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let cost = 0;
  for (const entry of entries ?? []) {
    const u = selectUsage(entry) ?? {};
    input += num(u.input);
    output += num(u.output);
    cacheRead += num(u.cacheRead);
    cacheWrite += num(u.cacheWrite);
    cost += num(u.cost?.total);
  }
  const cacheRate = cacheHitRate(input, cacheRead, cacheWrite);
  return { input, output, cacheRead, cacheWrite, cost, cacheRate };
}

/** "↑12.0k ↓1.5k c 75.0%", colored. */
export function tokenSegment(totals) {
  const parts = [];
  if (totals.input) parts.push(fg(INPUT_TOKEN_RGB, `↑${formatCount(totals.input)}`));
  if (totals.output) parts.push(fg(OUTPUT_TOKEN_RGB, `↓${formatCount(totals.output)}`));
  const hasCache = totals.cacheRead > 0 || totals.cacheWrite > 0;
  if (hasCache && totals.cacheRate !== undefined) {
    const rate = totals.cacheRate;
    parts.push(fg(cacheRgb(rate) ?? GREEN_RGB, `c ${rate.toFixed(1)}%`));
  }
  if (parts.length === 0) {
    return `${fg(INPUT_TOKEN_RGB, "↑0")} ${fg(OUTPUT_TOKEN_RGB, "↓0")}`;
  }
  return parts.join(" ");
}

/** "$0.458", bold green. */
export function costSegment(totals) {
  return bold(fg(GREEN_RGB, `$${totals.cost.toFixed(3)}`));
}
