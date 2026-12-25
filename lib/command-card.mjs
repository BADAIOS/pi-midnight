// Command boxes. extensions/command-card.ts draws each `bash` or `powershell` call as a card in the chat.
//
// This module only draws. The card shows the title, the command, when it started, how long it ran, and how
// it ended. The title is the call's own description when it has one. Otherwise it is a sentence naming the
// program. Pi opens and closes the card. A click on a finished tool block, or ctrl+o, toggles `expanded`.
//
// Background jobs belong to a shell package. The card shows them only from documented inputs. These are
// result.details (startedAt, jobId, movedToBackground, and error), the call's run_in_background argument,
// and the "shell-job-end" event (JOB_END_EVENT below). The card never reads job folders or files.
import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { themeVar } from "./activity-colors.mjs";
import { plainName } from "./layout.mjs";

export const JOB_END_EVENT = "shell-job-end";
export const JOB_END_SCHEMA = "shell-job-end.v1";

// The running bar is the theme's strongest text color, and work moved to the background its blue: Midnight's own
// "textStrong" and "blue" vars, or the theme's text and accent colors under a theme that names neither.
const running = (theme) => (s) => paintVar(theme, "textStrong", "text", s);
const moved = (theme) => (s) => paintVar(theme, "blue", "accent", s);
function paintVar(theme, name, token, s) {
  const color = themeVar(theme, name);
  return color && theme.style ? theme.style(s, { fg: color }) : theme.fg(token, s);
}
/**
 * A background card not drawn for this many ticks in a row has left the chat, such as after Pi rebuilt it, so
 * its ticking stops. Pi draws every row of the chat, including rows scrolled out of view, so scrolling alone
 * does not stop it.
 */
const UNDRAWN_TICKS = 10;
const MARK = { starting: "●", running: "●", succeeded: "✓", failed: "✗", moved: "↗", launched: "↗" };
const ERROR_LINE =
  /\b(error|fatal|failed|failure|denied|not found|no such|cannot|can't|refused|exception|traceback|panic)\b/i;
// Pi's bash tool ends its output with one of these. When you stop Pi during a command, Pi itself writes
// "Operation aborted", or "Aborted after N retry attempts", as the whole result.
const STATUS_LINE =
  /^(Command exited with code (\d+)|Command timed out after [\d.]+ seconds|Command aborted|Command terminated without an exit code|Operation aborted|Aborted after \d+ retry attempts?)$/;
const STOPPED_LINE = /^(Command aborted|Operation aborted|Aborted after \d+ retry attempts?)$/;
/** A note a shell package may append when a move to the background fails. The line before it is the command's own status. */
const HANDOFF_NOTE = /^Yield handoff failed\b.*the command continued in the foreground\.$/;

/** Plain text for display: no terminal escapes, no other control characters, no tabs, and no carriage returns. */
export function clean(text) {
  return stripTerminalSequences(String(text))
    .replace(/\r/g, "")
    .replace(/\t/g, "    ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

/** The same duration words Pi's own bash renderer uses. */
export function formatDuration(ms) {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${total % 60}s`;
}

function clock(ts, seconds = false) {
  return new Date(ts).toLocaleTimeString(
    "en-US",
    seconds ? { hour: "numeric", minute: "2-digit", second: "2-digit" } : { hour: "numeric", minute: "2-digit" },
  );
}

function firstLine(text) {
  return clean(text).split("\n")[0].replace(/\s+/g, " ").trim();
}

// The options of each wrapper. A flag that takes no value is skipped. A flag that takes a value is skipped
// with its value. An option the table does not know makes the wrapper itself the program, instead of a guess.
const WRAPPERS = {
  sudo: {
    flags: new Set(["-n", "-E", "-H", "-S", "-k", "-K", "-i", "-s", "-b", "-P", "-A", "-B", "-e", "-l", "-v", "--"]),
    withValue: new Set(["-u", "-g", "-U", "-C", "-D", "-h", "-p", "-r", "-t", "-T", "-R"]),
  },
  env: {
    flags: new Set(["-i", "-0", "-v", "--ignore-environment", "--"]),
    withValue: new Set(["-u", "-C", "-S", "-P", "--unset", "--chdir"]),
  },
  exec: { flags: new Set(["-c", "-l", "--"]), withValue: new Set(["-a"]) },
};

/** The program a command segment runs, after any assignments and wrappers. Returns undefined when there is none. */
function programOf(words) {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
      i++;
      continue;
    }
    // Only the table's own keys count, so a command named like an object property, such as "constructor", is
    // not a wrapper.
    const wrapper = Object.hasOwn(WRAPPERS, word) ? WRAPPERS[word] : undefined;
    if (!wrapper) return word;
    i++;
    while (i < words.length && words[i].startsWith("-")) {
      const option = words[i];
      if (wrapper.flags.has(option)) i++;
      else if (wrapper.withValue.has(option)) i += 2;
      else if (/^--?[A-Za-z][\w-]*=/.test(option) || /^-[ugUCDhprtTR]\S+$/.test(option)) i++;
      else return word;
    }
    if (i >= words.length) return word;
  }
  return undefined;
}

/**
 * Shell words and control operators of one command line, with quotes and backslashes resolved, so a
 * quoted value stays one word. Returns undefined when a quote is left open, because the line cannot be read safely.
 */
function shellTokens(line) {
  const tokens = [];
  let word = "";
  let started = false;
  let quote = null;
  const end = () => {
    if (started) tokens.push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === "\\" && i + 1 < line.length) {
      word += line[++i];
      started = true;
    } else if (/\s/.test(c)) end();
    else if (c === ";" || c === "|" || c === "&") {
      end();
      tokens.push({ operator: line[i + 1] === c && c !== ";" ? c + line[++i] : c });
    } else {
      word += c;
      started = true;
    }
  }
  if (quote) return undefined;
  end();
  return tokens;
}

/** The card title. It is the call's description, or else a plain sentence naming the program. */
export function cardTitle(args) {
  const description = typeof args.description === "string" ? firstLine(args.description) : "";
  if (description) return description;
  const command = typeof args.command === "string" ? clean(args.command).split("\n")[0] : "";
  const tokens = shellTokens(command);
  if (!tokens) return "Ran a shell command";
  /** @type {string[][]} */
  const segments = [[]];
  for (const token of tokens) {
    if (typeof token === "string") segments[segments.length - 1].push(token);
    else segments.push([]);
  }
  for (const words of segments) {
    if (words.length === 0 || words[0] === "cd") continue;
    const program = programOf(words)?.split("/").pop();
    if (program) return `Ran a shell command (${program})`;
  }
  return "Ran a shell command";
}

/** Checks a job-end event payload. A malformed payload is not a job's end, and the card stays as it was. */
export function parseJobEnd(payload) {
  if (!payload || typeof payload !== "object") return undefined;
  const p = payload;
  if (p.schema !== JOB_END_SCHEMA || typeof p.jobId !== "string" || !p.jobId) return undefined;
  if (p.phase !== "ended" && p.phase !== "unknown") return undefined;
  if (!Number.isFinite(p.completedAt) || !Number.isFinite(p.elapsedMs) || p.elapsedMs < 0) return undefined;
  if (p.phase === "unknown")
    return {
      jobId: p.jobId,
      phase: "unknown",
      exitCode: null,
      signal: null,
      completedAt: p.completedAt,
      elapsedMs: p.elapsedMs,
    };
  const exitCode = Number.isInteger(p.exitCode) ? p.exitCode : null;
  const signal = typeof p.signal === "string" && p.signal ? firstLine(p.signal) : null;
  if (exitCode === null && signal === null) return undefined;
  const failed = signal !== null || exitCode !== 0;
  const errorLine =
    failed && typeof p.errorLine === "string" && firstLine(p.errorLine) ? firstLine(p.errorLine) : undefined;
  return {
    jobId: p.jobId,
    phase: failed ? "failed" : "completed",
    exitCode,
    signal,
    completedAt: p.completedAt,
    elapsedMs: p.elapsedMs,
    errorLine,
  };
}

/** Job ends heard on the event bus, by job id, and the cards waiting for each. */
export function createJobEndStore() {
  const ends = new Map();
  const waiting = new Map();
  return {
    get: (jobId) => ends.get(jobId),
    /** Record an event payload. Returns the parsed end, or undefined when the payload is not one. */
    record(payload) {
      const end = parseJobEnd(payload);
      if (!end) return undefined;
      ends.set(end.jobId, end);
      // The card stays registered, so a later end for the same job (an unknown outcome, then the real one) redraws
      // it again. Only the newest card for a job is kept (see wait).
      for (const invalidate of waiting.get(end.jobId) ?? []) invalidate();
      return end;
    },
    /** The newest card for a job replaces the one before it, as its ticker does, so a rebuilt chat keeps no old card alive. */
    wait(jobId, invalidate) {
      waiting.set(jobId, new Set([invalidate]));
    },
    clear() {
      ends.clear();
      waiting.clear();
    },
  };
}

/**
 * The command's output and, for a finished failure only, the exit message that Pi's bash tool appends.
 * Successful and partial output stays as printed. A command that prints "Command exited with code 7" did not
 * exit 7.
 */
function readOutput(result, failed) {
  const text = clean((result?.content ?? []).map((c) => (c.type === "text" ? (c.text ?? "") : "")).join("\n")).replace(
    /\s+$/,
    "",
  );
  if (!failed) return { output: text };
  const lines = text.split("\n");
  let index = lines.length - 1;
  const skipBlank = () => {
    while (index > 0 && (lines[index] ?? "").trim() === "") index--;
  };
  skipBlank();
  if (HANDOFF_NOTE.test(lines[index]?.trim() ?? "")) {
    index--;
    skipBlank();
  }
  const last = lines[index]?.trim() ?? "";
  const status = STATUS_LINE.exec(last);
  if (!status) return { output: text };
  const output = [...lines.slice(0, index), ...lines.slice(index + 1)].join("\n").replace(/\s+$/, "");
  if (status[2] !== undefined) return { output, outcome: `exit ${status[2]}`, exitCode: Number(status[2]) };
  if (last.startsWith("Command timed out")) return { output, outcome: "timed out" };
  if (STOPPED_LINE.test(last)) return { output, outcome: "stopped" };
  return { output, outcome: "ended without an exit code" };
}

function firstErrorLine(output) {
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.find((l) => ERROR_LINE.test(l)) ?? lines[lines.length - 1];
}

/**
 * What one card shows. `ctx` is Pi's render context (state, cwd, executionStarted, isPartial, isError,
 * durationMs, outputPad). `jobEnd` is the background job's end when its event has arrived. `now` is the clock.
 *
 * @param {any} args
 * @param {any} ctx
 * @param {any} result
 * @param {boolean} expanded
 * @param {{ now?: number, jobEnd?: any }} [options]
 */
export function buildModel(args, ctx, result, expanded, { now = Date.now(), jobEnd } = {}) {
  const state = ctx.state ?? {};
  const details = result?.details && typeof result.details === "object" ? result.details : {};
  const startedAt = Number.isFinite(details.startedAt)
    ? details.startedAt
    : Number.isFinite(state.startedAt)
      ? state.startedAt
      : undefined;
  const jobId = typeof details.jobId === "string" && details.jobId ? details.jobId : undefined;
  // A refusal runs nothing, such as for an empty command, unavailable background jobs, or a bad combination of
  // arguments. It returns details.error without Pi's error flag. It must never read as a success.
  const refused = result !== undefined && !jobId && typeof details.error === "string";
  const read = readOutput(result, ctx.isError && !ctx.isPartial);
  let status;
  if (!result) status = ctx.executionStarted || startedAt !== undefined ? "running" : "starting";
  else if (refused) status = "failed";
  else if (jobId && details.movedToBackground === true) status = "moved";
  else if (jobId && args.run_in_background === true) status = "launched";
  else if (ctx.isError) status = "failed";
  else if (ctx.isPartial) status = "running";
  else status = "succeeded";
  const background = status === "moved" || status === "launched";
  const end = background && jobEnd && jobEnd.jobId === jobId ? jobEnd : undefined;
  let durationMs;
  if (background) {
    if (end) durationMs = startedAt !== undefined ? Math.max(0, end.completedAt - startedAt) : end.elapsedMs;
    else if (startedAt !== undefined) durationMs = Math.max(0, now - startedAt);
  } else if (status === "running" && startedAt !== undefined) durationMs = Math.max(0, now - startedAt);
  else if (ctx.durationMs !== undefined) durationMs = ctx.durationMs;
  else if (Number.isFinite(state.startedAt) && Number.isFinite(state.endedAt))
    durationMs = state.endedAt - state.startedAt;
  const command = typeof args.command === "string" ? clean(args.command).trim() : "";
  return {
    status,
    title: cardTitle(args),
    command,
    startedAt,
    durationMs,
    outcome: status === "failed" ? (refused ? "refused" : (read.outcome ?? "failed")) : undefined,
    exitCode: read.exitCode ?? (status === "succeeded" ? 0 : undefined),
    errorLine:
      status === "failed"
        ? refused
          ? firstLine(details.error).replace(/^Error:\s*/, "")
          : firstErrorLine(read.output)
        : undefined,
    output: read.output,
    cwd: plainName(ctx.cwd),
    jobId,
    movedAfterMs: status === "moved" ? ctx.durationMs : undefined,
    end,
    expanded,
    outputPad: Math.max(0, ctx.outputPad ?? 0),
  };
}

/** The words for a background job's end: its exit code, the signal that stopped it, or that it is unknown. */
function endWords(end) {
  if (end.phase === "unknown") return "outcome unknown";
  if (end.exitCode !== null) return `exit ${end.exitCode}`;
  return end.signal ? `stopped by ${end.signal}` : "ended without an exit code";
}

function markFor(m) {
  if (!m.end) return MARK[m.status];
  return m.end.phase === "completed" ? "✓" : m.end.phase === "failed" ? "✗" : "?";
}

function paintFor(m, theme) {
  if (m.end) {
    const token = m.end.phase === "completed" ? "success" : m.end.phase === "failed" ? "error" : "muted";
    return (s) => theme.fg(token, s);
  }
  if (m.status === "succeeded") return (s) => theme.fg("success", s);
  if (m.status === "failed") return (s) => theme.fg("error", s);
  return m.status === "moved" || m.status === "launched" ? moved(theme) : running(theme);
}

function headerMeta(m) {
  const parts = [];
  if (m.startedAt !== undefined) parts.push(clock(m.startedAt));
  const took = m.durationMs !== undefined ? formatDuration(m.durationMs) : undefined;
  if (m.status === "starting") parts.push("starting");
  else if (m.status === "running") parts.push(took ? `running ${took}` : "running");
  else if (m.end) {
    if (m.end.phase === "unknown") parts.push("ended, outcome unknown");
    else parts.push("finished in background", ...(took ? [took] : []), endWords(m.end));
  } else if (m.status === "moved" || m.status === "launched")
    parts.push(took ? `running in background ${took}` : "running in background");
  else {
    if (took) parts.push(took);
    if (m.outcome) parts.push(m.outcome);
  }
  return parts.join(" · ");
}

/** Draws the panel, which is a colored bar at the left and the tool panel background up to the right edge. */
export function executionPanel(width, outputPad, theme, paint) {
  const pad = " ".repeat(Math.min(outputPad, Math.max(0, Math.floor((width - 4) / 2))));
  const inner = Math.max(1, width - pad.length * 2 - 2);
  // truncateToWidth closes a cut line with a full reset, which would also end the panel background.
  // Reset only bold, italic, underline, and color there, so the background runs to the card's edge.
  const keepBg = (s) => s.split("\x1b[0m").join("\x1b[22;23;24;39m");
  const frame = (content) => {
    const line = `${pad}${paint("▌")} ${truncateToWidth(content, inner, "…", true)}${pad}`;
    return theme.bg("toolPendingBg", keepBg(truncateToWidth(line, width, "", true)));
  };
  return { frame, inner };
}

/** Draw one card. Every line is exactly `width` columns on the panel background. */
export function renderCard(m, width, theme) {
  const paint = paintFor(m, theme);
  const { frame, inner } = executionPanel(width, m.outputPad, theme, paint);
  const lines = [];
  const lead = `${paint(markFor(m))}  `;
  const meta = headerMeta(m);
  const room = inner - 3 - (meta ? visibleWidth(meta) + 2 : 0);
  if (!meta || room >= Math.min(12, visibleWidth(m.title))) {
    const title = truncateToWidth(m.title, Math.max(1, room), "…");
    const gap = meta ? " ".repeat(Math.max(2, inner - 3 - visibleWidth(title) - visibleWidth(meta))) : "";
    lines.push(frame(lead + paint(theme.bold(title)) + gap + (meta ? theme.fg("toolOutput", meta) : "")));
  } else {
    lines.push(frame(lead + paint(theme.bold(m.title))));
    lines.push(frame(`   ${theme.fg("toolOutput", meta)}`));
  }
  const command = `$ ${m.command}`;
  if (m.expanded) {
    for (const row of wrapTextWithAnsi(command, Math.max(1, inner - 3)))
      lines.push(frame(`   ${theme.fg("muted", row)}`));
  } else {
    lines.push(frame(`   ${theme.fg("muted", command.split("\n")[0])}`));
  }
  if (m.jobId && (m.status === "moved" || m.status === "launched")) {
    lines.push(frame(`   ${moved(theme)(`→ background job ${firstLine(m.jobId).slice(0, 8)}`)}`));
  }
  const errorLine = m.errorLine ?? m.end?.errorLine;
  if (!m.expanded) {
    if (errorLine) lines.push(frame(`   ${theme.fg("error", errorLine)}`));
    return lines;
  }
  const facts = m.cwd ? [`in ${m.cwd}`] : [];
  const when = [];
  if (m.startedAt !== undefined) when.push(`started ${clock(m.startedAt, true)}`);
  if (m.status === "moved" || m.status === "launched") {
    if (m.movedAfterMs !== undefined) when.push(`moved to background after ${formatDuration(m.movedAfterMs)}`);
    if (m.status === "launched") when.push("started in background");
    if (m.end && m.durationMs !== undefined) when.push(`took ${formatDuration(m.durationMs)}`);
    if (m.end) when.push(endWords(m.end));
  } else {
    if (m.durationMs !== undefined && m.status !== "running") when.push(`took ${formatDuration(m.durationMs)}`);
    if (m.exitCode !== undefined) when.push(`exit ${m.exitCode}`);
    else if (m.outcome) when.push(m.outcome);
  }
  if (when.length) facts.push(when.join(" · "));
  for (const fact of facts)
    for (const row of wrapTextWithAnsi(fact, Math.max(1, inner - 3)))
      lines.push(frame(`   ${theme.fg("toolOutput", row)}`));
  if (m.end?.errorLine)
    for (const row of wrapTextWithAnsi(m.end.errorLine, Math.max(1, inner - 3)))
      lines.push(frame(`   ${theme.fg("error", row)}`));
  // A refusal's reason can arrive in details alone, with no output to show it.
  if (m.outcome === "refused" && m.errorLine && !(m.output ?? "").includes(m.errorLine))
    for (const row of wrapTextWithAnsi(m.errorLine, Math.max(1, inner - 3)))
      lines.push(frame(`   ${theme.fg("error", row)}`));
  if (m.output) {
    lines.push(frame(""));
    for (const source of m.output.split("\n")) {
      for (const row of wrapTextWithAnsi(source, Math.max(1, inner - 3)))
        lines.push(frame(`   ${theme.fg("toolOutput", row)}`));
    }
  }
  return lines;
}

/**
 * Renderers for `bash` with renderShell "self". Pi runs renderCall and then renderResult on every update, with
 * one shared state, and stacks the two components. The call slot draws the card until a result exists. From
 * then on the result slot draws it, so there is always exactly one card.
 *
 * A running card redraws once a second. A card moved to or started in the background keeps ticking until its
 * job-end event arrives, or until it has not been drawn for UNDRAWN_TICKS ticks because it left the chat.
 * Drawing it again resumes the ticking.
 *
 * @param {{ store?: ReturnType<typeof createJobEndStore>, now?: () => number }} [options]
 */
export function createCommandCardRenderers({ store, now = () => Date.now() } = {}) {
  const jobs = store ?? createJobEndStore();
  const tickers = new Map();
  // Set at session_shutdown (stop), after which no card starts a timer again.
  let stopped = false;
  // Running-card timers by tool call. Pi can rebuild a transcript and hand the same call to a new component with
  // fresh state. The newest component's timer replaces the old one, and the final result stops both.
  const running = new Map();
  const stopTicker = (state, toolCallId) => {
    if (state.interval) clearInterval(state.interval);
    state.interval = undefined;
    const other = toolCallId !== undefined ? running.get(toolCallId) : undefined;
    if (other) {
      clearInterval(other.interval);
      other.state.interval = undefined;
      other.state.final = true;
      running.delete(toolCallId);
    }
  };
  const startTicker = (state, ctx) => {
    if (stopped) return;
    if (ctx.toolCallId !== undefined) stopTicker({}, ctx.toolCallId);
    const interval = setInterval(() => ctx.invalidate(), 1000);
    interval.unref?.();
    state.interval = interval;
    if (ctx.toolCallId !== undefined) running.set(ctx.toolCallId, { interval, state });
  };
  const startJobTicker = (state, jobId, invalidate) => {
    if (stopped) return;
    const previous = tickers.get(jobId);
    if (previous) clearInterval(previous);
    state.drawn = true;
    let undrawn = 0;
    const tick = setInterval(() => {
      if (jobs.get(jobId)) {
        // The end event already redrew every card waiting for this job.
        clearInterval(tick);
        if (tickers.get(jobId) === tick) tickers.delete(jobId);
        return;
      } else if (state.drawn) {
        state.drawn = false;
        undrawn = 0;
      } else if (++undrawn >= UNDRAWN_TICKS) {
        clearInterval(tick);
        if (tickers.get(jobId) === tick) tickers.delete(jobId);
        state.idle = { jobId, invalidate };
        return;
      }
      invalidate();
    }, 1000);
    tick.unref?.();
    state.jobTicker = tick;
    tickers.set(jobId, tick);
  };
  const watchJob = (state, jobId, invalidate) => {
    if (stopped || state.jobTicker || jobs.get(jobId)) return;
    jobs.wait(jobId, invalidate);
    startJobTicker(state, jobId, invalidate);
  };
  const noteDrawn = (state) => {
    state.drawn = true;
    if (stopped) return;
    const idle = state.idle;
    if (!idle || jobs.get(idle.jobId)) return;
    state.idle = undefined;
    if (!tickers.has(idle.jobId)) startJobTicker(state, idle.jobId, idle.invalidate);
  };
  return {
    store: jobs,
    /** Stops every ticker. The extension calls this at session shutdown. Background jobs themselves keep running. */
    stop() {
      // Pi may draw an old card once more after session_shutdown; from now on, nothing starts a timer.
      stopped = true;
      for (const tick of tickers.values()) clearInterval(tick);
      tickers.clear();
      for (const { interval, state } of running.values()) {
        clearInterval(interval);
        state.interval = undefined;
        state.final = true;
      }
      running.clear();
    },
    renderers: {
      renderShell: "self",
      renderCall(rawArgs, theme, ctx) {
        // Streamed arguments can be null until they are parsed, so treat null as no arguments.
        const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
        const state = ctx.state;
        if (ctx.executionStarted && state.startedAt === undefined) state.startedAt = now();
        if (ctx.executionStarted && !state.final && !state.interval) startTicker(state, ctx);
        return {
          render: (width) =>
            state.hasResult
              ? []
              : renderCard(buildModel(args, ctx, undefined, ctx.expanded, { now: now() }), width, theme),
          invalidate: () => undefined,
        };
      },
      renderResult(result, options, theme, ctx) {
        const state = ctx.state;
        state.hasResult = true;
        if (!options.isPartial || ctx.isError) {
          state.final = true;
          if (typeof state.startedAt === "number") state.endedAt ??= now();
          stopTicker(state, ctx.toolCallId);
        }
        const args = ctx.args && typeof ctx.args === "object" ? ctx.args : {};
        const details = result?.details && typeof result.details === "object" ? result.details : {};
        const jobId = typeof details.jobId === "string" ? details.jobId : undefined;
        if (!options.isPartial && jobId && (details.movedToBackground === true || args.run_in_background === true)) {
          watchJob(state, jobId, ctx.invalidate);
        }
        return {
          render: (width) => {
            noteDrawn(state);
            const model = buildModel(args, { ...ctx, isPartial: options.isPartial }, result, options.expanded, {
              now: now(),
              jobEnd: jobId ? jobs.get(jobId) : undefined,
            });
            return renderCard(model, width, theme);
          },
          invalidate: () => undefined,
        };
      },
    },
  };
}
