// Command boxes. These tests check how each kind of shell call is drawn. They drive the renderers the way
// Pi's ToolExecutionComponent does, with renderCall and then renderResult on one shared state. They start no
// real background jobs and use no wall-clock timing. Clocks and timers are injected or mocked.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { mock, test } from "node:test";
import { tempDir } from "../helpers/temp-dir.mjs";

const sdk = await import("@earendil-works/pi-coding-agent");
const { visibleWidth, stripTerminalSequences, colorToRgb } = await import("@earendil-works/pi-tui");
const {
  buildModel,
  renderCard,
  cardTitle,
  parseJobEnd,
  createJobEndStore,
  createCommandCardRenderers,
  JOB_END_EVENT,
  JOB_END_SCHEMA,
} = await import("../../lib/command-card.mjs");

const BLUE = "\x1b[38;2;79;195;247m";
const WHITE = "\x1b[38;2;255;255;255m";
const STARTED = Date.UTC(2026, 9, 24, 22, 41, 7);
const JOB = "0f3c2a1b-9d8e-4c7b-a6f5-112233445566";

/** Each theme token gets its own color code, so a test can read which token painted which text. */
const CODE = { success: 201, error: 202, muted: 203, toolOutput: 204, toolPendingBg: 205 };
const fgCode = (token) => `\x1b[38;5;${CODE[token] ?? 200}m`;
const bgCode = (token) => `\x1b[48;5;${CODE[token] ?? 200}m`;
// The Midnight theme file gives the colors a theme names in its vars, such as the running bar's white and the
// background blue; a color given directly is drawn as a 24-bit code.
const markTheme = {
  sourcePath: new URL("../../themes/Midnight.json", import.meta.url).pathname,
  fg: (token, text) => `${fgCode(token)}${text}\x1b[39m`,
  bg: (token, text) => `${bgCode(token)}${text}\x1b[49m`,
  bold: (text) => text,
  style: (text, { fg }) => {
    const { r, g, b } = colorToRgb(fg);
    return `\x1b[38;2;${Math.round(r)};${Math.round(g)};${Math.round(b)}m${text}\x1b[39m`;
  },
};
const plainTheme = { fg: (_, t) => t, bg: (_, t) => t, bold: (t) => t };
const strip = (s) => stripTerminalSequences(s);
const at = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const atSeconds = (ts) =>
  new Date(ts).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
const text = (s) => ({ content: [{ type: "text", text: s }] });

function ctx(args, extra = {}) {
  return {
    args,
    toolCallId: "t1",
    invalidate: () => undefined,
    lastComponent: undefined,
    state: {},
    cwd: "/work/my-project",
    executionStarted: true,
    argsComplete: true,
    isPartial: false,
    expanded: false,
    showImages: false,
    isError: false,
    durationMs: undefined,
    outputPad: 1,
    ...extra,
  };
}

/** One Pi update pass: renderCall, then renderResult when a result exists, and then render the stack. */
function draw(d) {
  const cards = createCommandCardRenderers({ now: () => d.now ?? STARTED + 2500 });
  const r = cards.renderers;
  assert.equal(r.renderShell, "self", "the card draws its own frame");
  const theme = d.theme ?? markTheme;
  const c = ctx(d.args, {
    isError: d.isError ?? false,
    isPartial: d.isPartial ?? false,
    expanded: d.expanded ?? false,
    durationMs: d.durationMs,
    state: d.state ?? {},
  });
  const parts = [r.renderCall(d.args, theme, c)];
  if (d.result)
    parts.push(r.renderResult(d.result, { expanded: d.expanded ?? false, isPartial: d.isPartial ?? false }, theme, c));
  if (d.jobEnd) cards.store.record(d.jobEnd);
  const lines = parts.flatMap((p) => p.render(d.width ?? 100));
  cards.stop();
  return lines;
}

const movedResult = () => ({
  ...text(`Command was moved to the background with ID: ${JOB}.`),
  details: { jobId: JOB, movedToBackground: true, startedAt: STARTED },
});
const jobEnd = (over = {}) => ({
  schema: JOB_END_SCHEMA,
  jobId: JOB,
  phase: "ended",
  exitCode: 0,
  signal: null,
  completedAt: STARTED + 90_000,
  elapsedMs: 50_000,
  ...over,
});
const moved = (extra = {}) =>
  draw({
    args: { command: "npm test", description: "Run the full suite" },
    result: movedResult(),
    durationMs: 40_000,
    ...extra,
  });

test("a running command shows one card with a running mark, a plain-English title, a live timer, and the command under it", () => {
  const raw = draw({
    args: { command: "npm test", description: "Run the project's tests" },
    state: { startedAt: STARTED },
  });
  const lines = raw.map(strip);
  assert.equal(lines.filter((l) => l.includes("Run the project's tests")).length, 1, lines.join("\n"));
  assert.match(lines.join("\n"), /●\s+Run the project's tests.*running 2\.5s/);
  assert.ok(
    lines.some((l) => /\$ npm test/.test(l)),
    "the command sits under the title",
  );
  assert.ok(raw.join("").includes(`${WHITE}●`), "running is white");
});

test("a successful command shows one card with a green check, its start time, and how long it took", () => {
  const raw = draw({
    args: { command: "npm test", description: "Run the project's tests" },
    result: { ...text("54 tests passed"), details: { startedAt: STARTED } },
    durationMs: 192_000,
  });
  const lines = raw.map(strip);
  assert.equal(
    lines.filter((l) => l.includes("Run the project's tests")).length,
    1,
    "no second card once the result arrives",
  );
  const head = lines.find((l) => l.includes("Run the project's tests"));
  assert.match(head, /✓/);
  assert.ok(head.includes(at(STARTED)), `start time ${at(STARTED)} in: ${head}`);
  assert.match(head, /3m 12s/);
  assert.ok(raw.join("").includes(`${fgCode("success")}✓`), "the check is the theme's success green");
  assert.ok(!lines.join("\n").includes("54 tests passed"), "a closed success card hides its output");
});

test("a failed command shows a red cross, its exit code, and its first error line while closed", () => {
  const raw = draw({
    args: { command: "git merge --ff-only feature-branch", description: "Merge the branch into the live checkout" },
    result: {
      // A plain line after the fatal one, so showing the last line would differ from showing the first error.
      ...text(
        "Updating 1234..5678\nfatal: Not possible to fast-forward, aborting.\nHint: rebase first\n\nCommand exited with code 128",
      ),
      details: { startedAt: STARTED },
    },
    isError: true,
    durationMs: 400,
  });
  const lines = raw.map(strip);
  const head = lines.find((l) => l.includes("Merge the branch"));
  assert.match(head, /✗/);
  assert.match(head, /0\.4s/);
  assert.match(head, /exit 128/);
  assert.ok(
    lines.some((l) => l.includes("fatal: Not possible to fast-forward, aborting.")),
    lines.join("\n"),
  );
  assert.ok(!lines.some((l) => l.includes("Updating 1234")), "only the error line shows while closed");
  assert.ok(!lines.some((l) => l.includes("Hint: rebase first")), "the first error line, not the last line");
  assert.ok(raw.join("").includes(`${fgCode("error")}✗`), "the cross is the theme's error red");
});

test("a timed-out command reads as failed with the reason, not an exit code", () => {
  const lines = draw({
    args: { command: "sleep 5", timeout: 1, description: "Wait five seconds" },
    result: text("Command timed out after 1 seconds"),
    isError: true,
    durationMs: 1000,
  }).map(strip);
  const head = lines.find((l) => l.includes("Wait five seconds"));
  assert.match(head, /✗/);
  assert.match(head, /timed out/);
  assert.doesNotMatch(head, /exit/);
});

test("a fractional timeout reads as timed out, and an aborted command reads as stopped", () => {
  const timed = draw({
    args: { command: "sleep 5", timeout: 1.5, description: "Wait" },
    result: text("Command timed out after 1.5 seconds"),
    isError: true,
    durationMs: 1500,
    theme: plainTheme,
  }).map(strip);
  assert.ok(
    timed.some((l) => l.includes("Wait") && /timed out/.test(l)),
    timed.join("\n"),
  );
  const aborted = draw({
    args: { command: "sleep 5", description: "Wait" },
    result: text("partial\nCommand aborted"),
    isError: true,
    durationMs: 300,
    theme: plainTheme,
  }).map(strip);
  assert.ok(
    aborted.some((l) => l.includes("Wait") && /stopped/.test(l)),
    aborted.join("\n"),
  );
});

test("a command stopped in Pi reads as stopped, not failed", () => {
  for (const said of ["Operation aborted", "Aborted after 1 retry attempt", "Aborted after 3 retry attempts"]) {
    const lines = draw({
      args: { command: "sleep 60", description: "Wait a minute" },
      result: text(said),
      isError: true,
      durationMs: 2000,
      theme: plainTheme,
    }).map(strip);
    const head = lines.find((l) => l.includes("Wait a minute"));
    assert.match(head, /stopped/, said);
    assert.doesNotMatch(head, /failed/, said);
  }
});

test("a nonzero exit followed by a note that a move to the background failed still shows its exit code", () => {
  const result = {
    content: [
      { type: "text", text: "boom\n\nCommand exited with code 2" },
      { type: "text", text: "\nYield handoff failed (registration refused); the command continued in the foreground." },
    ],
    details: { startedAt: STARTED },
  };
  const lines = draw({
    args: { command: "false", description: "Fail" },
    result,
    isError: true,
    durationMs: 10,
    theme: plainTheme,
  }).map(strip);
  assert.ok(
    lines.some((l) => l.includes("Fail") && /exit 2/.test(l)),
    lines.join("\n"),
  );
});

test("output that only looks like Pi's exit message stays output on a successful card", () => {
  const lines = draw({
    args: { command: "printf 'Command exited with code 7\\n'", description: "Print a status-like line" },
    result: text("Command exited with code 7"),
    durationMs: 5,
    expanded: true,
    theme: plainTheme,
  }).map(strip);
  const joined = lines.join("\n");
  assert.match(joined, /✓/);
  assert.match(joined, /exit 0/);
  assert.doesNotMatch(joined, /exit 7/);
  assert.ok(
    lines.some((l) => l.includes("    Command exited with code 7")),
    joined,
  );
});

test("a refused call reads as refused with its reason, never as succeeded or exit 0", () => {
  for (const [args, reason] of /** @type {[any, string][]} */ ([
    [
      { command: "sleep 1", run_in_background: true, timeout: 1, description: "Start a timed job" },
      "timeout cannot be combined with run_in_background",
    ],
    [{ command: "   ", run_in_background: true, description: "Start nothing" }, "command is empty"],
    [
      { command: "sleep 1", run_in_background: true, description: "Start without a store" },
      "background shells are unavailable",
    ],
  ])) {
    const result = { ...text(`Error: ${reason}`), details: { error: `Error: ${reason}` } };
    for (const expanded of [false, true]) {
      const joined = draw({ args, result, durationMs: 1, expanded, theme: plainTheme }).map(strip).join("\n");
      assert.match(joined, /✗/, joined);
      assert.doesNotMatch(joined, /✓/, joined);
      assert.match(joined, /refused/, joined);
      assert.ok(joined.includes(reason), `the reason shows ${expanded ? "open" : "closed"}:\n${joined}`);
      assert.doesNotMatch(joined, /exit 0/, joined);
    }
  }
  // The reason can come in details alone, with no text content. The open card still shows it.
  const detailsOnly = { content: [], details: { error: "background shells are unavailable" } };
  for (const expanded of [false, true]) {
    const joined = draw({
      args: { command: "sleep 1", run_in_background: true, description: "Start" },
      result: detailsOnly,
      durationMs: 1,
      expanded,
      theme: plainTheme,
    })
      .map(strip)
      .join("\n");
    assert.ok(joined.includes("background shells are unavailable"), `${expanded ? "open" : "closed"}:\n${joined}`);
  }
});

test("a command named like an object property is not mistaken for a wrapper", () => {
  for (const command of ["constructor --help", "toString -x", "hasOwnProperty"]) {
    const lines = draw({ args: { command } }).map(strip);
    assert.ok(
      lines.some((l) => l.includes(`Ran a shell command (${command.split(" ")[0]})`)),
      lines.join("\n"),
    );
  }
});

test("without a description the title falls back to a plain sentence naming the program", () => {
  const title = (command) => draw({ args: { command } }).map(strip);
  assert.ok(title("cd /tmp/x && FOO=1 git status --short").some((l) => /Ran a shell command \(git\)/.test(l)));
  assert.ok(title("/opt/homebrew/bin/npm test").some((l) => /Ran a shell command \(npm\)/.test(l)));
  assert.ok(title("sudo env exec make build").some((l) => /Ran a shell command \(make\)/.test(l)));
  assert.equal(cardTitle({ command: "cd /tmp" }), "Ran a shell command");
  assert.equal(cardTitle({ command: "ls", description: "  \n" }), "Ran a shell command (ls)");
  assert.equal(cardTitle({ command: "ls", description: "List files\nsecond line" }), "List files");
  const lines = title("git status --short");
  assert.ok(
    lines.some((l) => /\$ git status --short/.test(l)),
    "the command shows under the fallback title",
  );
});

test("an open card shows the full command, the folder, the start time to the second, the exit code, and all output", () => {
  const command =
    "perl -e 'alarm 200; exec @ARGV' npm test -- --reporter spec --some-very-long-flag-that-will-not-fit-on-one-line value";
  const lines = draw({
    args: { command, description: "Run the project's tests" },
    result: { ...text("line one\nline two\nline three"), details: { startedAt: STARTED } },
    durationMs: 192_000,
    expanded: true,
    width: 60,
  }).map(strip);
  const joined = lines.join("\n");
  for (const want of ["line one", "line two", "line three", "/work/my-project", "exit 0", atSeconds(STARTED)])
    assert.ok(joined.includes(want), `${want} in:\n${joined}`);
  assert.ok(joined.replace(/[\s▌]+/g, "").includes(command.replace(/\s+/g, "")), "the whole command is there, wrapped");
});

test("every card line fits the width exactly and sits on the panel background", () => {
  for (const width of [12, 40, 80, 100, 160]) {
    for (const d of [
      {
        args: {
          command: "npm test ".repeat(30),
          description: "Run the project's tests and then a very long title that goes on",
        },
      },
      {
        args: { command: "false" },
        result: text("error: nope\n\nCommand exited with code 1"),
        isError: true,
        durationMs: 5,
      },
      { args: { command: "npm test", description: "Run" }, result: movedResult(), durationMs: 4000, expanded: true },
    ]) {
      for (const l of draw({ ...d, width, theme: plainTheme }))
        assert.equal(visibleWidth(l), width, `width ${width}: ${JSON.stringify(l)}`);
      for (const l of draw({ ...d, width }))
        assert.ok(l.startsWith(bgCode("toolPendingBg")), `panel background on: ${JSON.stringify(l)}`);
    }
  }
});

test("a cut-off line keeps the panel background to its end, with no full reset inside a card line", () => {
  const lines = draw({
    args: { command: "x ".repeat(200), description: "A title that is far too long to fit in a narrow card ".repeat(3) },
    width: 50,
  });
  for (const l of lines) assert.ok(!l.includes("\x1b[0m"), `full reset inside: ${JSON.stringify(l)}`);
});

test("the command is drawn in the color theme's muted color", () => {
  const raw = draw({ args: { command: "npm test", description: "Run tests" } }).join("\n");
  assert.ok(raw.includes(`${fgCode("muted")}$ npm test`), raw);
});

test("control characters and escapes in the title, the command, and the output are removed", () => {
  const lines = draw({
    args: { command: "echo \x1b[31mred\x1b[0m\x07", description: "Say\x1b]8;;http://x\x07 hi" },
    result: text("a\x1b[2Jb\x00c\rd\te"),
    durationMs: 1,
    expanded: true,
  });
  const s = lines.map(strip).join("\n");
  assert.match(s, /Say hi/);
  assert.match(s, /\$ echo red/);
  assert.match(s, /abcd {4}e/);
  assert.doesNotMatch(lines.join(""), /\x1b\[2J|\x07|\x00|\x1b\]8/);
});

test("a running card ticks once a second, its timer advances, and ticking stops for good at the final result", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let clock = STARTED;
    const { renderers } = createCommandCardRenderers({ now: () => clock });
    let ticks = 0;
    const c = ctx({ command: "sleep 9", description: "Wait" }, { invalidate: () => void ticks++ });
    const call = renderers.renderCall(c.args, plainTheme, c);
    mock.timers.tick(999);
    assert.equal(ticks, 0, "no redraw before a second has passed");
    mock.timers.tick(1);
    assert.equal(ticks, 1, "one redraw at one second");
    clock += 3000;
    mock.timers.tick(2000);
    assert.equal(ticks, 3, "one redraw per second");
    assert.ok(
      call
        .render(100)
        .map(strip)
        .some((l) => /running 3\.0s/.test(l)),
      "the timer text advances with the clock",
    );
    renderers.renderResult(text("done"), { expanded: false, isPartial: false }, plainTheme, c);
    renderers.renderCall(c.args, plainTheme, c);
    mock.timers.tick(5000);
    assert.equal(ticks, 3, "no redraws after the final result, even after another render pass");
  } finally {
    mock.timers.reset();
  }
});

test("a partial result with output keeps the card running and its timer ticking", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let clock = STARTED;
    const { renderers, stop } = createCommandCardRenderers({ now: () => clock });
    let ticks = 0;
    const c = ctx({ command: "npm test", description: "Run the suite" }, { invalidate: () => void ticks++ });
    renderers.renderCall(c.args, plainTheme, c);
    clock += 2000;
    const partial = renderers.renderResult(
      text("first test passed"),
      { expanded: false, isPartial: true },
      plainTheme,
      { ...c, isPartial: true },
    );
    const head = strip(partial.render(100)[0]);
    assert.match(head, /●\s+Run the suite.*running 2\.0s/, head);
    assert.doesNotMatch(head, /✓/, "a partial result is not a success");
    mock.timers.tick(2000);
    assert.equal(ticks, 2, "the timer still redraws the card");
    stop();
  } finally {
    mock.timers.reset();
  }
});

test("a final result delivered to a rebuilt component stops the discarded component's timer", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { renderers } = createCommandCardRenderers({ now: () => STARTED });
    let oldTicks = 0;
    let newTicks = 0;
    const args = { command: "sleep 9", description: "Wait" };
    const old = ctx(args, { toolCallId: "call-7", invalidate: () => void oldTicks++ });
    renderers.renderCall(args, plainTheme, old);
    mock.timers.tick(2000);
    assert.equal(oldTicks, 2);
    // Pi rebuilds the transcript and hands the same call to a new component with fresh state.
    const rebuilt = ctx(args, { toolCallId: "call-7", invalidate: () => void newTicks++, state: {} });
    renderers.renderCall(args, plainTheme, rebuilt);
    mock.timers.tick(1000);
    assert.equal(oldTicks, 2, "the discarded component is not redrawn once a newer one took over");
    assert.equal(newTicks, 1);
    renderers.renderResult(text("done"), { expanded: false, isPartial: false }, plainTheme, rebuilt);
    mock.timers.tick(10_000);
    assert.equal(oldTicks, 2, "the discarded component's invalidate is never called again");
    assert.equal(newTicks, 1, "the final result stops the live timer");
    // The discarded component drawn again later does not restart a timer.
    renderers.renderCall(args, plainTheme, old);
    mock.timers.tick(5000);
    assert.equal(oldTicks, 2);
  } finally {
    mock.timers.reset();
  }
});

test("session shutdown stops every running and background timer", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const cards = createCommandCardRenderers({ now: () => STARTED });
    let ticks = 0;
    const invalidate = () => void ticks++;
    for (const id of ["a", "b"])
      cards.renderers.renderCall(
        { command: "sleep 9" },
        plainTheme,
        ctx({ command: "sleep 9" }, { toolCallId: id, invalidate }),
      );
    const bg = cards.renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx({ command: "npm test" }, { toolCallId: "c", invalidate }),
    );
    bg.render(80);
    mock.timers.tick(1000);
    assert.equal(ticks, 3);
    cards.stop();
    mock.timers.tick(30_000);
    assert.equal(ticks, 3, "nothing ticks after shutdown");
  } finally {
    mock.timers.reset();
  }
});

test("a call whose arguments are still null while streaming draws without throwing", () => {
  const { renderers } = createCommandCardRenderers({ now: () => STARTED });
  const c = ctx({}, { executionStarted: false });
  const call = renderers.renderCall(null, plainTheme, c);
  assert.doesNotThrow(() => call.render(80));
  assert.ok(
    call
      .render(80)
      .map(strip)
      .some((l) => l.includes("Ran a shell command") && l.includes("starting")),
  );
});

test("after a reload or resume, a card rebuilt from the session shows the start time, for success and failure", () => {
  // A resumed session rebuilds the card from its stored result alone, with fresh state and no live renderCall.
  for (const [result, isError] of [
    [{ ...text("hi"), details: { startedAt: STARTED } }, false],
    [{ ...text("x\nCommand exited with code 3"), details: { startedAt: STARTED } }, true],
  ]) {
    const { renderers } = createCommandCardRenderers({ now: () => STARTED + 999_999 });
    const c = ctx({ command: "echo hi", description: "Say hi" }, { executionStarted: false, isError, state: {} });
    const head = strip(
      renderers.renderResult(result, { expanded: false, isPartial: false }, plainTheme, c).render(100)[0],
    );
    assert.ok(head.includes(at(STARTED)), head);
    assert.match(head, isError ? /✗.*exit 3/ : /✓/);
  }
});

test("a command moved to the background stops its timer, says so in blue, and names its shell job", () => {
  const state = {};
  const raw = moved({ state });
  const joined = raw.map(strip).join("\n");
  assert.match(joined, /↗\s+Run the full suite/);
  assert.match(joined, /running in background/);
  assert.match(joined, /background job 0f3c2a1b/);
  assert.ok(raw.join("").includes(BLUE), "moved cards use the palette blue #4FC3F7");
  assert.equal(state.interval, undefined, "the foreground timer stops");
  const open = moved({ expanded: true }).map(strip).join("\n");
  assert.match(open, /moved to background after 40\.0s/, open);
});

test("a command started straight in the background reads as a background job", () => {
  const args = { command: "npm test", run_in_background: true, description: "Run the full suite" };
  const result = {
    ...text("Command running in background with ID: 0f3c2a1b"),
    details: { jobId: JOB, startedAt: STARTED },
  };
  const lines = draw({ args, result, durationMs: 30 }).map(strip).join("\n");
  assert.match(lines, /↗\s+Run the full suite.*running in background/);
  assert.match(lines, /background job 0f3c2a1b/);
  assert.match(draw({ args, result, expanded: true }).map(strip).join("\n"), /started in background/);
});

test("background states come only from supplied data, and the job-end event turns the card green, red, or gray", () => {
  const head = (lines) => strip(lines.find((l) => strip(l).includes("Run the full suite")));
  const ok = moved({ jobEnd: jobEnd() });
  assert.match(head(ok), /✓.*finished in background · 1m 30s · exit 0/);
  assert.ok(ok.join("").includes(`${fgCode("success")}✓`));
  assert.match(ok.map(strip).join("\n"), /background job 0f3c2a1b/, "keeps its background-job line");
  const bad = moved({ jobEnd: jobEnd({ exitCode: 2, errorLine: "fatal: no remote" }) });
  assert.match(head(bad), /✗.*exit 2/);
  assert.match(bad.map(strip).join("\n"), /fatal: no remote/);
  const openBad = moved({ jobEnd: jobEnd({ exitCode: 2, errorLine: "fatal: no remote" }), expanded: true })
    .map(strip)
    .join("\n");
  assert.match(openBad, /fatal: no remote/, "an open failed background card still shows its error line");
  assert.match(openBad, /exit 2/);
  assert.match(head(moved({ jobEnd: jobEnd({ exitCode: null, signal: "SIGTERM" }) })), /✗.*stopped by SIGTERM/);
  const unknown = moved({ jobEnd: jobEnd({ phase: "unknown", exitCode: null }) });
  assert.match(head(unknown), /\?.*ended, outcome unknown/);
  assert.doesNotMatch(head(unknown), /✓|✗/);
  assert.match(
    head(moved({ jobEnd: jobEnd({ jobId: "another-job" }) })),
    /↗.*running in background/,
    "another job's end is ignored",
  );
  assert.match(
    head(moved({ jobEnd: { ...jobEnd(), schema: "other" } })),
    /↗.*running in background/,
    "a malformed end is ignored",
  );
});

test("malformed job-end payloads are not job ends", () => {
  const good = jobEnd();
  assert.ok(parseJobEnd(good));
  for (const bad of [
    null,
    "x",
    { ...good, schema: "other" },
    { ...good, jobId: "" },
    { ...good, phase: "done" },
    { ...good, completedAt: NaN },
    { ...good, elapsedMs: -1 },
    { ...good, exitCode: null },
  ])
    assert.equal(parseJobEnd(bad), undefined, JSON.stringify(bad));
  assert.equal(parseJobEnd({ ...good, phase: "unknown", exitCode: null }).phase, "unknown");
});

test("a running background card ticks its timer, turns green on the job-end event, then stops", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    let clock = STARTED + 40_000;
    const store = createJobEndStore();
    const cards = createCommandCardRenderers({ store, now: () => clock });
    let invalidated = 0;
    const c = ctx(
      { command: "npm test", description: "Run the full suite" },
      { invalidate: () => invalidated++, durationMs: 40_000 },
    );
    const res = cards.renderers.renderResult(movedResult(), { expanded: false, isPartial: false }, plainTheme, c);
    assert.match(strip(res.render(100)[0]), /running in background 40\.0s/);
    clock += 2000;
    mock.timers.tick(1000);
    assert.equal(invalidated, 1);
    assert.match(strip(res.render(100)[0]), /running in background 42\.0s/);
    store.record(jobEnd({ completedAt: STARTED + 42_500 }));
    assert.equal(invalidated, 2, "the end event redraws the card at once");
    assert.match(strip(res.render(100)[0]), /✓.*finished in background · 42\.5s · exit 0/);
    mock.timers.tick(10_000);
    assert.equal(invalidated, 2, "ticking stopped for good");
  } finally {
    mock.timers.reset();
  }
});

test("a rebuilt card for a running background job replaces the old card's ticker instead of adding a second one", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const cards = createCommandCardRenderers({ now: () => STARTED });
    let oldTicks = 0;
    let newTicks = 0;
    const args = { command: "npm test", description: "Run the full suite" };
    const first = cards.renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx(args, { invalidate: () => oldTicks++ }),
    );
    first.render(80);
    mock.timers.tick(1000);
    const second = cards.renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx(args, { invalidate: () => newTicks++, state: {} }),
    );
    second.render(80);
    const before = oldTicks;
    mock.timers.tick(3000);
    assert.equal(oldTicks, before, "the old card's ticker stopped");
    assert.equal(newTicks, 3);
    cards.store.record(jobEnd());
    assert.equal(oldTicks, before, "the job's end redraws only the newest card, so the old one is not kept alive");
    assert.equal(newTicks, 4);
    cards.stop();
  } finally {
    mock.timers.reset();
  }
});

test("a background card no longer drawn stops ticking, and ticks again if it is drawn again", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const cards = createCommandCardRenderers({ now: () => STARTED });
    let invalidated = 0;
    const res = cards.renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx({ command: "npm test" }, { invalidate: () => invalidated++ }),
    );
    res.render(100);
    mock.timers.tick(20_000);
    const stopped = invalidated;
    mock.timers.tick(10_000);
    assert.equal(invalidated, stopped, "an undrawn card stopped");
    res.render(100);
    mock.timers.tick(1000);
    assert.ok(invalidated > stopped, "drawn again, it ticks again");
    cards.stop();
  } finally {
    mock.timers.reset();
  }
});

test("a background card that keeps being drawn keeps ticking", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const cards = createCommandCardRenderers({ now: () => STARTED });
    let invalidated = 0;
    const res = cards.renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx({ command: "npm test" }, { invalidate: () => invalidated++ }),
    );
    for (let i = 0; i < 25; i++) {
      res.render(100);
      mock.timers.tick(1000);
    }
    assert.equal(invalidated, 25);
    cards.stop();
  } finally {
    mock.timers.reset();
  }
});

test("a card whose command has not started yet reads as starting, and durations use Pi's own words", () => {
  const m = buildModel({ command: "ls" }, ctx({ command: "ls" }, { executionStarted: false }), undefined, false, {
    now: STARTED,
  });
  assert.equal(m.status, "starting");
  const lines = renderCard(buildModel({ command: "ls" }, ctx({}), text("x"), false, { now: STARTED }), 80, plainTheme);
  assert.match(strip(lines[0]), /✓/);
  const long = renderCard(
    buildModel({ command: "ls" }, ctx({}, { durationMs: 3_725_000 }), text("x"), false),
    80,
    plainTheme,
  );
  assert.match(strip(long[0]), /1h 2m 5s/);
});

test("in Pi, the extension draws bash calls with the tool cards loaded in either order, and hears job-end events", async () => {
  const root = tempDir("command-card-");
  try {
    const commandCard = (await import("../../extensions/command-card.ts")).default;
    const terminalCards = (await import("../../extensions/terminal-cards.ts")).default;
    for (const order of /** @type {[string, any][][]} */ ([
      [
        ["terminal-cards", terminalCards],
        ["command-card", commandCard],
      ],
      [
        ["command-card", commandCard],
        ["terminal-cards", terminalCards],
      ],
    ])) {
      let bus;
      const loader = new sdk.DefaultResourceLoader({
        cwd: root,
        agentDir: root,
        settingsManager: sdk.SettingsManager.inMemory({ compaction: { enabled: false } }),
        noExtensions: true,
        noSkills: true,
        noThemes: true,
        noContextFiles: true,
        noPromptTemplates: true,
        extensionFactories: [
          ...order.map(([name, factory]) => ({ name, factory })),
          {
            name: "bus",
            factory: (pi) => {
              bus = pi.events;
            },
          },
        ],
      });
      await loader.reload();
      assert.deepEqual(loader.getExtensions().errors, []);
      const runner = new /** @type {any} */ (sdk.ExtensionRunner)(
        loader.getExtensions().extensions,
        sdk.createExtensionRuntime(),
        root,
      );
      sdk.initTheme("dark");
      const renderers = runner.resolveToolRenderers(
        "bash",
        () => /** @type {any} */ (sdk.createBashToolDefinition(root)),
      );
      assert.equal(renderers.renderShell, "self");
      // PowerShell calls get the same command box.
      const powershell = runner.resolveToolRenderers("powershell", () => undefined);
      assert.equal(powershell?.renderShell, "self");
      const shellHost = new sdk.ToolExecutionComponent(
        "powershell",
        "fixture-powershell",
        { command: "Get-ChildItem", description: "List the folder" },
        {},
        powershell,
        /** @type {any} */ ({ requestRender() {} }),
        root,
      );
      shellHost.updateResult(/** @type {any} */ (text("a.txt")), false);
      assert.match(shellHost.render(90).map(strip).join("\n"), /✓\s+List the folder/);
      const args = { command: "npm test", description: "Run the full suite" };
      const host = new sdk.ToolExecutionComponent(
        "bash",
        "fixture-bash",
        args,
        {},
        renderers,
        /** @type {any} */ ({ requestRender() {} }),
        root,
      );
      host.updateResult(
        /** @type {any} */ ({
          ...text(""),
          details: { jobId: "jobE2E000", movedToBackground: true, startedAt: Date.now() },
        }),
        false,
      );
      assert.match(host.render(90).map(strip).join("\n"), /↗\s+Run the full suite.*running in background/);
      assert.equal(typeof bus?.emit, "function", "the shared event bus is reachable");
      bus.emit(JOB_END_EVENT, {
        schema: JOB_END_SCHEMA,
        jobId: "jobE2E000",
        phase: "ended",
        exitCode: 3,
        signal: null,
        completedAt: Date.now(),
        elapsedMs: 10,
      });
      host.invalidate?.();
      assert.match(host.render(90).map(strip).join("\n"), /✗\s+Run the full suite.*exit 3/);
      for (const ext of loader.getExtensions().extensions)
        for (const h of ext.handlers?.get?.("session_shutdown") ?? []) await h({}, {});
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("session shutdown removes the job-end listener, so a reload does not leave the old one on the bus", async () => {
  const commandCard = (await import("../../extensions/command-card.ts")).default;
  const listeners = new Set();
  const handlers = {};
  commandCard(
    /** @type {any} */ ({
      events: {
        on: (_name, fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      },
      registerToolRenderer() {},
      on: (name, fn) => {
        handlers[name] = fn;
      },
    }),
  );
  assert.equal(listeners.size, 1);
  handlers.session_shutdown({});
  assert.equal(listeners.size, 0);
});

test("fallback titles skip wrapper options and name the wrapper when an option is unknown", () => {
  assert.equal(cardTitle({ command: "sudo -n make test" }), "Ran a shell command (make)");
  assert.equal(cardTitle({ command: "env -i npm test" }), "Ran a shell command (npm)");
  assert.equal(cardTitle({ command: "sudo -u root ls -la" }), "Ran a shell command (ls)");
  assert.equal(cardTitle({ command: "sudo -uroot ls" }), "Ran a shell command (ls)");
  assert.equal(cardTitle({ command: "env -u PATH FOO=1 node x.js" }), "Ran a shell command (node)");
  assert.equal(
    cardTitle({ command: "sudo --some-unknown-option make" }),
    "Ran a shell command (sudo)",
    "never an option as the program",
  );
  assert.equal(cardTitle({ command: "sudo env exec make build" }), "Ran a shell command (make)");
  for (const command of ["sudo -n make test", "env -i npm test", "sudo -x y"])
    assert.doesNotMatch(cardTitle({ command }), /\(-/);
});

test("a move to the background stops the foreground timer itself, and only the job ticker redraws afterward", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const { renderers, stop } = createCommandCardRenderers({ now: () => STARTED + 2500 });
    let foreground = 0;
    let background = 0;
    const args = { command: "npm test", description: "Run the full suite" };
    const state = {};
    const callCtx = ctx(args, { state, invalidate: () => foreground++ });
    renderers.renderCall(args, plainTheme, callCtx).render(100);
    mock.timers.tick(1000);
    assert.equal(foreground, 1, "the running card ticks once a second");
    assert.ok(state.interval, "the foreground timer is running");
    const result = renderers.renderResult(
      movedResult(),
      { expanded: false, isPartial: false },
      plainTheme,
      ctx(args, { state, durationMs: 40_000, invalidate: () => background++ }),
    );
    assert.equal(state.interval, undefined, "the handoff itself clears the foreground timer, before any cleanup");
    result.render(100);
    mock.timers.tick(3000);
    assert.equal(foreground, 1, "the foreground timer never fires again");
    assert.ok(background >= 1, "the background job ticker redraws the card");
    stop();
  } finally {
    mock.timers.reset();
  }
});

test("fallback titles keep quoted words together, and an unclosed quote gives the plain title", () => {
  const cases = [
    ['FOO="hello world" npm test', "Ran a shell command (npm)"],
    ["A=1 B='x y' ./bin/run.sh --fast", "Ran a shell command (run.sh)"],
    ['cd "my dir" && make build', "Ran a shell command (make)"],
    ['echo "a; b" | grep a', "Ran a shell command (echo)"],
    ['echo "unclosed', "Ran a shell command"],
  ];
  for (const [command, title] of cases) assert.equal(cardTitle({ command }), title, command);
});

test("a later job end for the same job redraws the open card again, so it shows the newest outcome", () => {
  const store = createJobEndStore();
  let redraws = 0;
  store.wait(JOB, () => redraws++);
  store.record(jobEnd({ phase: "unknown", exitCode: null }));
  assert.equal(redraws, 1);
  store.record(jobEnd({ phase: "ended", exitCode: 3 }));
  assert.equal(redraws, 2, "the second end reaches the card too");
  assert.equal(store.get(JOB).exitCode, 3);
});

test("after session_shutdown, drawing an old background card starts no timer", (t) => {
  // A clock made here, because Node 22's mock clock keeps an interval that clears itself.
  const live = new Map();
  t.mock.method(globalThis, "setInterval", (fn) => {
    const timer = { unref() {} };
    live.set(timer, fn);
    return timer;
  });
  t.mock.method(globalThis, "clearInterval", (timer) => live.delete(timer));
  const cards = createCommandCardRenderers({ now: () => STARTED });
  const res = cards.renderers.renderResult(
    movedResult(),
    { expanded: false, isPartial: false },
    plainTheme,
    ctx({ command: "npm test" }, { invalidate: () => {} }),
  );
  res.render(100);
  assert.equal(live.size, 1, "a drawn card has a timer");
  for (let second = 0; second < 20; second++) for (const run of [...live.values()]) run();
  assert.equal(live.size, 0, "an undrawn card stops its own timer and waits to be drawn again");
  cards.stop(); // session_shutdown
  res.render(100); // Pi draws the old card once more
  assert.equal(live.size, 0, "the old card's timer did not start again");
});

// What a copy of a command box holds. The edge bar and the marks are characters, so a copy that reaches them takes
// them, and docs/reference.md lists each one under what a copy of a card holds.
test("a copy of a command box's output row holds the edge bar, spaces, and the row's own text", () => {
  const lines = draw({
    args: { command: "git status --short", description: "Show changed files" },
    result: { ...text(" M README.md\n?? notes.txt"), details: { startedAt: STARTED } },
    expanded: true,
    width: 60,
  });
  const rows = lines.map(strip);
  for (const out of [" M README.md", "?? notes.txt"]) {
    const row = rows.find((r) => r.includes(out));
    assert.ok(row, out);
    assert.equal(row.trimEnd(), ` ▌    ${out}`);
  }
  assert.equal(rows.find((r) => r.includes("git status"))?.trimEnd(), " ▌    $ git status --short");
});

test("every mark a command box draws is named under what a copy of a card holds", async () => {
  const docs = await readFile(new URL("../../docs/reference.md", import.meta.url), "utf8");
  const start = docs.indexOf("## What a copy of a card holds");
  assert.ok(start >= 0, "docs/reference.md has the section");
  const section = docs.slice(start, docs.indexOf("\n## ", start + 1));
  const named = new Set([...section.matchAll(/`([^`]+)`/g)].flatMap((m) => [...m[1]]));
  const long = "a very long description that cannot fit in the narrow box at all";
  const drawn = new Set();
  const cases = [
    { args: { command: "sleep 9", description: long } },
    { args: { command: "ls", description: long }, result: { ...text("x"), details: { startedAt: STARTED } } },
    {
      args: { command: "false" },
      result: { ...text("Command exited with code 1"), details: { startedAt: STARTED } },
      isError: true,
    },
    { args: { command: "npm test", description: "Run" }, result: movedResult() },
    { args: { command: "npm test", description: "Run" }, result: movedResult(), jobEnd: jobEnd() },
    { args: { command: "npm test", description: "Run" }, result: movedResult(), jobEnd: jobEnd({ phase: "unknown" }) },
  ];
  for (const d of cases)
    for (const expanded of [false, true])
      for (const row of draw({ ...d, expanded, width: 50 }))
        for (const ch of strip(row)) if (ch > "~" || ch === "$") drawn.add(ch);
  for (const mark of ["▌", "●", "✓", "✗", "↗", "→", "·", "…", "$"])
    assert.ok(drawn.has(mark), `the sweep draws ${mark}`);
  for (const mark of [...drawn, "?"]) assert.ok(named.has(mark), `docs/reference.md names ${mark}`);
});
