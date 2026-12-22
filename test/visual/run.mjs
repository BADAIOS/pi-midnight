#!/usr/bin/env node
// Real-terminal check. Runs the installed Pi with this checkout in a throwaway profile, captures the
// screen at several widths, and compares the bottom of the screen (the input box, the model line, and the status line)
// cell by cell with the reference screens in reference/*.json. Re-capture the references only for an
// intended change to the look.
//
//   node test/visual/run.mjs            all scenarios
//   node test/visual/run.mjs base-160   one or more by name
//   --show      print each row whose text differs in full, expected then got (a row that differs only in
//               color or style is listed among the differences)
//   --update    write the captured screens as the new references. Use it only for an intended
//               change to the look, and say what changed in the commit message.
//   --list      print every scenario's name, one a line, and run none (test/visual/parts.mjs divides them
//               among the test files script/test runs)
//
// A capture waits for what its check looks for, not for a fixed time: Pi's start for the rows of the same session
// with nothing typed, and typed keys for the rows of the scenario's own reference, or for the texts the check names
// (test/visual/pty-run.py, UNTIL). A capture that never draws them waits as long as it always did, and the runner
// names it. --update waits the full time for every capture, since the stored rows are then the ones being replaced.
//
// file-cards restores native tool history, then opens it with ctrl+o on dark, light, and Midnight at
// 80 and 120 columns. PI_VISUAL_ARTIFACTS optionally retains those raw PTY streams and card cell grids.
// Needs pi (1.5.0 or later), python3, and git on PATH. Profiles and sessions stay in a temporary folder.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { processTempDir } from "../helpers/temp-dir.mjs";
import { fileCardHistory, fileCards } from "./fixtures/file-cards.mjs";
import { compareScreens, lateReport, screenFromRaw } from "./screen.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const ROWS = 40;

// Each scenario names its reference and how strictly it must match.
//   exact      every visible cell of the stored rows matches
//   last-row   only the last row, the status line, is compared (the "/" list above it is Pi's own)
/** @type {[string, string, number, string, string, number?][]} */
const SCENARIOS = [
  ["base-220", "base", 220, "", "exact"],
  ["base-160", "base", 160, "", "exact"],
  ["base-120", "base", 120, "", "exact"],
  ["base-100", "base", 100, "", "exact"],
  ["base-80", "base", 80, "", "exact"],
  ["base-60", "base", 60, "", "exact"],
  ["git-160", "git", 160, "", "exact"],
  ["git-100", "git", 100, "", "exact"],
  ["named-160", "named", 160, "", "exact"],
  ["named-100", "named", 100, "", "exact"],
  ["nothink-160", "nothink", 160, "", "exact"],
  ["typed-160", "base", 160, "hello world", "exact"],
  ["typedlong-80", "base", 80, "word ".repeat(60), "exact"],
  ["typedscroll-80", "base", 80, "word ".repeat(260), "exact"],
  ["slash-160", "base", 160, "/", "last-row"],
  // A dialog in the input box's place: the model line stays above the status line.
  // Keep 11 rows for /model so Pi's (index/total) scroll counter above them can change across Pi releases
  // without invalidating the dialog footer, border, model line, or status line.
  ["dialog-model-160", "base", 160, "/model\r", "exact", 11],
  ["dialog-login-160", "base", 160, "/login\r", "exact"],
  ["dialog-confirm-160", "base", 160, "/fixture-confirm\r", "exact"],
];

const flags = new Set(process.argv.slice(2).filter((a) => a.startsWith("--")));
const only = new Set(process.argv.slice(2).filter((a) => !a.startsWith("--")));
const REF_ROWS = 12;
// An unknown name would otherwise check nothing and still pass.
const known = new Set([
  ...SCENARIOS.map((s) => s[0]),
  "status-redraw",
  "dialog-model-catalog-size",
  "dialog-model-line",
  "notice-cards",
  "file-cards",
  "reload",
]);
const unknown = [...only].filter((name) => !known.has(name));
if (unknown.length) {
  console.log(`unknown scenario: ${unknown.join(", ")}. Known: ${[...known].join(", ")}`);
  process.exit(2);
}
const unknownFlags = [...flags].filter((f) => !["--show", "--update", "--list"].includes(f));
if (unknownFlags.length) {
  console.log(`unknown option: ${unknownFlags.join(", ")}`);
  process.exit(2);
}
if (flags.has("--list")) {
  console.log([...known].join("\n"));
  process.exit(0);
}
const piVersion = execFileSync("pi", ["--version"], { encoding: "utf8" }).trim();
const pkgVersion = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
const tmp = processTempDir("theme-visual-");

function setup() {
  const agent = join(tmp, "agent");
  mkdirSync(agent, { recursive: true });
  writeFileSync(
    join(agent, "settings.json"),
    JSON.stringify({
      packages: [repo, join(here, "fixtures/status-addon")],
      radiusIntroShown: true,
      theme: "Midnight",
      defaultProvider: "openai",
      defaultModel: "gpt-6.1-sol",
      defaultThinkingLevel: "high",
      lastChangelogVersion: piVersion,
    }),
  );
  // Six MCP servers for Pi's built-in MCP support, all running the fixture server. pi-midnight's MCP line
  // counts them.
  const server = { command: process.execPath, args: [join(here, "fixtures/mcp-server.mjs")] };
  writeFileSync(
    join(agent, "mcp.json"),
    JSON.stringify({ mcpServers: Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`fixture-${i}`, server])) }),
  );
  writeFileSync(
    join(agent, "pi-midnight.json"),
    JSON.stringify({
      schema: "pi-midnight.settings.v1",
      label: { text: "WORK", color: "#FF0033" },
      keepStatusColors: ["context-meter"],
    }),
  );
  const cwd = { base: join(tmp, "cwd/Developer"), git: join(tmp, "cwd/my-project") };
  mkdirSync(cwd.base, { recursive: true });
  mkdirSync(cwd.git, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: cwd.git, stdio: "ignore" });
  git("init", "-q");
  git("symbolic-ref", "HEAD", "refs/heads/main");
  writeFileSync(join(cwd.git, "a.txt"), "one\n");
  git("add", "a.txt");
  git("-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "init");
  git("checkout", "-qb", "feature/rebuild");
  writeFileSync(join(cwd.git, "a.txt"), "one\ntwo\n");
  writeFileSync(join(cwd.git, "b.txt"), "new\n");

  const sessions = join(tmp, "sessions");
  mkdirSync(sessions);
  const session = (name, dir, thinking = "high", title, modelId = "gpt-6.1-sol") => {
    /** @type {any[]} */
    const e = [
      {
        type: "session",
        version: 3,
        id: "01a1fixture-0000-7000-8000-000000000001",
        timestamp: "2026-11-07T04:00:00.000Z",
        cwd: dir,
      },
      {
        type: "model_change",
        id: "m1",
        parentId: null,
        timestamp: "2026-11-07T04:00:00.010Z",
        provider: "openai",
        modelId,
      },
      {
        type: "thinking_level_change",
        id: "t1",
        parentId: "m1",
        timestamp: "2026-11-07T04:00:00.020Z",
        thinkingLevel: thinking,
      },
      {
        type: "message",
        id: "u1",
        parentId: "t1",
        timestamp: "2026-11-07T04:00:01.000Z",
        message: { role: "user", content: [{ type: "text", text: "Thank you" }], timestamp: 1794024001000 },
      },
      {
        type: "message",
        id: "a1",
        parentId: "u1",
        timestamp: "2026-11-07T04:00:02.000Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "You're welcome." }],
          api: "openai-responses",
          provider: "openai",
          model: modelId,
          usage: {
            input: 185,
            output: 219,
            cacheRead: 36815,
            cacheWrite: 0,
            reasoning: 0,
            totalTokens: 37219,
            cost: { input: 0.1, output: 0.058, cacheRead: 0.3, cacheWrite: 0, total: 0.458, totalFromProvider: false },
          },
          stopReason: "stop",
          timestamp: 1794024002000,
        },
      },
    ];
    if (title)
      e.push({ type: "session_info", id: "s1", parentId: "a1", timestamp: "2026-11-07T04:00:03.000Z", name: title });
    writeFileSync(join(sessions, `${name}.jsonl`), `${e.map((x) => JSON.stringify(x)).join("\n")}\n`);
  };
  session("base", cwd.base);
  session("named", cwd.base, "high", "Planning");
  // A model without thinking, so the level really is off and the model line shows no level.
  session("nothink", cwd.base, "off", undefined, "gpt-4.1");
  session("git", cwd.git);
  writeFileSync(join(sessions, "file-cards.jsonl"), fileCardHistory(cwd.base));
  return { agent, cwd, sessions };
}

/** The rows a reference stores that are not blank, as the texts a capture waits for. @param {string} name */
function rowsOf(name) {
  const ref = JSON.parse(readFileSync(join(here, "reference", `${name}.json`), "utf8"));
  return ref.lines.map((/** @type {{ text: string }} */ line) => line.text.trim()).filter(Boolean);
}

/**
 * What each step of a capture waits for: Pi's start first, then each part of the keys. A step is a reference's
 * name, for that reference's rows, or the texts themselves, or undefined to wait the step's full time. With
 * --update every step waits its full time.
 * @param {(string | string[] | undefined)[]} steps
 */
function waitFor(...steps) {
  if (flags.has("--update")) return undefined;
  return steps.map((step) => (typeof step === "string" ? rowsOf(step) : step));
}

/** The reference of the same session and width with nothing typed, whose rows Pi's start draws. */
function startOf(sessionName, cols) {
  return SCENARIOS.find(([, session, width, keys]) => session === sessionName && width === cols && keys === "")?.[0];
}

/** @param {(string[] | undefined)[]} [until] what each step waits for; without it every step waits its full time */
async function capture(env, sessionName, cols, keys, rows = ROWS, until) {
  const cwd = sessionName === "git" ? env.cwd.git : env.cwd.base;
  const out = join(tmp, `${sessionName}-${cols}-${Date.now()}.raw`);
  const run = spawnSync(
    "python3",
    [
      join(here, "pty-run.py"),
      env.agent,
      cwd,
      join(env.sessions, `${sessionName}.jsonl`),
      String(cols),
      String(rows),
      out,
      "6",
      keys,
      ...(until ? [JSON.stringify(until)] : []),
    ],
    { encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(`capture failed: ${run.stderr}`);
  // The helper names each step that waited its full time without drawing its texts. The check below still decides.
  const raw = readFileSync(out);
  const late = await lateReport(run.stdout, raw, cols, rows);
  if (late) console.log(`slow ${sessionName} at ${cols} columns, keys ${JSON.stringify(keys)}: ${late}`);
  return raw;
}

let failed = 0;
try {
  const env = setup();
  let stockModelDialog = null;
  for (const [name, sessionName, cols, keys, mode, keepRows] of SCENARIOS) {
    if (only.size && !only.has(name)) continue;
    const refPath = join(here, "reference", `${name}.json`);
    const until = keys === "" ? waitFor(name) : waitFor(startOf(sessionName, cols), name);
    const screen = await screenFromRaw(await capture(env, sessionName, cols, keys, ROWS, until), cols, ROWS);
    if (name === "dialog-model-160") stockModelDialog = screen;
    if (flags.has("--update")) {
      // A last-row scenario compares only its last row, so only that row is stored.
      const rowCount = mode === "last-row" ? 1 : (keepRows ?? REF_ROWS);
      const kept = screen.lines.slice(-rowCount);
      const rows = kept.map((l) => `    ${JSON.stringify({ text: l.text, cells: l.cells })}`).join(",\n");
      writeFileSync(
        refPath,
        `{"captured_with":"Pi ${piVersion} and this package (theme ${pkgVersion})","cols":${cols},"rows":${ROWS},\n  "lines": [\n${rows}\n  ]\n}\n`,
      );
      console.log(`wrote ${name}`);
      continue;
    }
    const ref = JSON.parse(readFileSync(refPath, "utf8"));
    const problems = compareScreens(ref, screen, mode);
    if (problems.length && flags.has("--show")) {
      const n = ref.lines.length;
      screen.lines.slice(-n).forEach((l, i) => {
        if (l.text !== ref.lines[i].text)
          console.log(`  row ${i}\n    expected |${ref.lines[i].text}|\n    got      |${l.text}|`);
      });
    }
    if (problems.length) {
      failed++;
      console.log(`FAIL ${name} (${mode})`);
      for (const p of problems.slice(0, 5)) console.log(`  ${p}`);
    } else console.log(`ok   ${name} (${mode})`);
  }
  if (!only.size || only.has("dialog-model-catalog-size")) {
    // Changing Pi's model catalog count changes Pi's (1/N) scroll counter, never Midnight's dialog snapshot.
    const ref = JSON.parse(readFileSync(join(here, "reference", "dialog-model-160.json"), "utf8"));
    const until = waitFor("base-160", "dialog-model-160");
    const modelDialog = async () => screenFromRaw(await capture(env, "base", 160, "/model\r", ROWS, until), 160, ROWS);
    const baseScreen = stockModelDialog ?? (await modelDialog());
    const countOf = (screen) => {
      const match = screen.lines.map((l) => l.text.match(/^\s*\(\d+\/(\d+)\)\s*$/)).find(Boolean);
      return match ? Number(match[1]) : null;
    };
    const stockCount = countOf(baseScreen);
    const modelsPath = join(env.agent, "models.json");
    const extraModels = [1, 2, 3, 4, 5].map((n) => ({
      id: `fixture-catalog-${n}`,
      name: `Fixture Catalog ${n}`,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 4096,
    }));
    const problems = [];
    try {
      writeFileSync(
        modelsPath,
        JSON.stringify({
          providers: {
            "fixture-catalog": {
              baseUrl: "http://127.0.0.1:8000/v1",
              apiKey: "local",
              api: "openai-completions",
              models: extraModels,
            },
          },
        }),
      );
      const changed = await modelDialog();
      const changedCount = countOf(changed);
      if (stockCount === null || changedCount === null)
        problems.push(`expected (1/N) scroll counter in /model dialog (stock=${stockCount}, fixture=${changedCount})`);
      else if (changedCount === stockCount) problems.push(`fixture did not change catalog size (both ${stockCount})`);
      problems.push(...compareScreens(ref, baseScreen, "exact").map((p) => `stock (${stockCount}): ${p}`));
      problems.push(...compareScreens(ref, changed, "exact").map((p) => `fixture (${changedCount}): ${p}`));
      if (!problems.length)
        console.log(
          `ok   dialog-model-catalog-size (matches reference with catalog sizes ${stockCount} and ${changedCount})`,
        );
    } finally {
      rmSync(modelsPath, { force: true });
    }
    if (problems.length) {
      failed++;
      console.log(`FAIL dialog-model-catalog-size: ${problems.slice(0, 5).join("; ")}`);
    }
  }
  if (!only.size || only.has("status-redraw")) {
    // Statuses an add-on changes while its command is still running are drawn.
    const until = waitFor("base-160", ["phase-6-of-6"]);
    const raw = (await capture(env, "base", 160, "/fixture-phases\r", ROWS, until)).toString("utf8");
    const drawn = [1, 2, 3, 4, 5, 6].filter((i) => raw.includes(`phase-${i}-of-6`));
    if (drawn.length === 6) console.log("ok   status-redraw (all six phases drawn during the command)");
    else {
      failed++;
      console.log(`FAIL status-redraw: drew phases ${drawn.join(", ") || "none"} of 6`);
    }
  }
  if (!only.size || only.has("dialog-model-line")) {
    // While a dialog has taken the input box's place, the model line still shows, in Pi's fullscreen and regular
    // modes alike.
    const settingsPath = join(env.agent, "settings.json");
    const saved = readFileSync(settingsPath, "utf8");
    const missing = [];
    try {
      for (const mode of ["fullscreen", "regular"]) {
        writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(saved), tuiMode: mode }));
        for (const [keys, dialog] of [
          ["/model\r", "dialog-model-160"],
          ["/login\r", "dialog-login-160"],
          ["/fixture-confirm\r", "dialog-confirm-160"],
        ]) {
          const until = waitFor("base-160", dialog);
          const screen = await screenFromRaw(await capture(env, "base", 160, keys, ROWS, until), 160, ROWS);
          if (!screen.lines.some((l) => /gpt-6\.1-sol\s+OpenAI\s+high/.test(l.text)))
            missing.push(`${mode} ${keys.trim()}`);
        }
      }
    } finally {
      writeFileSync(settingsPath, saved);
    }
    if (!missing.length)
      console.log("ok   dialog-model-line (the model line shows behind every dialog, in both modes)");
    else {
      failed++;
      console.log(`FAIL dialog-model-line: no model line with ${missing.join(", ")}`);
    }
  }
  if (!only.size || only.has("notice-cards")) {
    // A package's warning and error, and one of Pi's own errors, each draw as a card on Midnight and on Pi's light
    // theme. The card's rows, from its top stroke to its bottom stroke, are compared with reference/notice-*.json.
    // Without this package loaded, as after script/setup --uninstall, Pi's own text shows.
    const settingsPath = join(env.agent, "settings.json");
    const saved = readFileSync(settingsPath, "utf8");
    const cards = [
      [
        "package",
        "/fixture-notify\r",
        ["! Warning: fixture warning from a package", "! Error: fixture error from a package"],
      ],
      ["pi", "/thinking bogus\r", ["! Error: Unknown thinking level"]],
    ];
    const problems = [];
    try {
      for (const theme of ["Midnight", "light"]) {
        writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(saved), theme }));
        for (const cols of [80, 120])
          for (const [source, keys, texts] of cards) {
            const name = `notice-${source}-${theme.toLowerCase()}-${cols}`;
            const until = waitFor(`base-${cols}`, texts);
            const screen = await screenFromRaw(await capture(env, "base", cols, keys, ROWS, until), cols, ROWS);
            const rows = [];
            for (const text of texts) {
              const at = screen.lines.findIndex((l) => l.text.includes(text));
              if (at < 0) {
                problems.push(`${name}: no card row with "${text}"`);
                continue;
              }
              let top = at;
              while (top > 0 && !screen.lines[top].text.includes("▁")) top--;
              let bottom = at;
              while (bottom < screen.lines.length - 1 && !screen.lines[bottom].text.includes("▔")) bottom++;
              if (!screen.lines[top].text.includes("▁") || !screen.lines[bottom].text.includes("▔"))
                problems.push(`${name}: "${text}" is not between a top and a bottom stroke`);
              else rows.push(...screen.lines.slice(top, bottom + 1));
            }
            const refPath = join(here, "reference", `${name}.json`);
            if (flags.has("--update")) {
              const body = rows.map((l) => `    ${JSON.stringify({ text: l.text, cells: l.cells })}`).join(",\n");
              writeFileSync(
                refPath,
                `{"captured_with":"Pi ${piVersion} and this package (theme ${pkgVersion})","cols":${cols},"rows":${rows.length},\n  "lines": [\n${body}\n  ]\n}\n`,
              );
              console.log(`wrote ${name}`);
            } else {
              const ref = JSON.parse(readFileSync(refPath, "utf8"));
              for (const p of compareScreens(ref, { lines: rows }, "exact")) problems.push(`${name}: ${p}`);
            }
          }
      }
      // A warning this package gives at session start, for a pi-midnight.json it cannot read, is a card too.
      const settingsFile = join(env.agent, "pi-midnight.json");
      const own = readFileSync(settingsFile, "utf8");
      try {
        writeFileSync(settingsFile, "{ not json");
        const until = waitFor(["! Warning: theme: cannot read"]);
        const start = await screenFromRaw(await capture(env, "base", 120, "", ROWS, until), 120, ROWS);
        if (!start.lines.some((l) => /! Warning: theme: cannot read/.test(l.text)))
          problems.push("the warning at session start is not a card");
      } finally {
        writeFileSync(settingsFile, own);
      }
      // Without this package, Pi's own text: no strokes, and the notice as Pi words it.
      const packages = JSON.parse(saved).packages.filter((/** @type {string} */ p) => p !== repo);
      writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(saved), packages }));
      // This check asserts that the card styling is absent, so it keeps the full waits: a late redraw must have the
      // same time to appear as before.
      const until = undefined;
      const plain = await screenFromRaw(await capture(env, "base", 120, "/fixture-notify\r", ROWS, until), 120, ROWS);
      const text = plain.lines.map((l) => l.text).join("\n");
      if (
        !text.includes("Warning: fixture warning from a package") ||
        text.includes("! Warning:") ||
        text.includes("▁")
      )
        problems.push("without the package: Pi's own text is not back");
    } finally {
      writeFileSync(settingsPath, saved);
    }
    if (!problems.length)
      console.log("ok   notice-cards (cards on Midnight and light at 80 and 120; Pi's own text without the package)");
    else {
      failed++;
      console.log(`FAIL notice-cards: ${problems.slice(0, 5).join("; ")}`);
    }
  }
  if (!only.size || only.has("file-cards")) {
    // Only terminal-cards is loaded on stock themes. Midnight loads this package, with no fixture add-on
    // or other package. Each capture contains every native file card, so output cannot hide offscreen.
    const agent = join(tmp, "file-agent");
    mkdirSync(agent);
    const artifacts = process.env.PI_VISUAL_ARTIFACTS;
    if (artifacts) mkdirSync(artifacts, { recursive: true });
    const problems = [];
    for (const theme of ["dark", "light", "Midnight"]) {
      writeFileSync(
        join(agent, "settings.json"),
        JSON.stringify({
          theme,
          packages: theme === "Midnight" ? [repo] : [],
          radiusIntroShown: true,
          extensions: theme === "Midnight" ? [] : [join(repo, "extensions/terminal-cards.ts")],
          defaultProvider: "openai",
          defaultModel: "gpt-6.1-sol",
          lastChangelogVersion: piVersion,
        }),
      );
      writeFileSync(join(agent, "pi-midnight.json"), JSON.stringify({ label: { text: "WORK", color: "#FFB347" } }));
      for (const cols of [80, 120]) {
        const name = `file-cards-${theme.toLowerCase()}-${cols}`;
        // This check asserts that each body is drawn only once, so it keeps the full waits: a late duplicate must have
        // the same time to appear as before.
        const until = undefined;
        const raw = await capture({ ...env, agent }, "file-cards", cols, "\\x0f", 160, until);
        const screen = await screenFromRaw(raw, cols, 160);
        const rows = [];
        let inside = false;
        for (const line of screen.lines) {
          if (/╭─(?:WRITE|READ|SKILL|EDIT|SEARCH|FIND|LIST):/.test(line.text)) inside = true;
          if (inside) rows.push(line);
          if (line.text.includes("╰")) inside = false;
        }
        const text = rows.map((row) => row.text).join("\n");
        const faults = [];
        if ((text.match(/╭/g) ?? []).length !== fileCards.length) faults.push("not exactly one frame per tool");
        for (const fixture of fileCards)
          for (const value of fixture.unique)
            if (text.split(value).length - 1 !== 1) faults.push(`not exactly one ${JSON.stringify(value)}`);
        if (
          /Arguments:|Original rendering|Returned content|Result details:|Successfully wrote|Successfully replaced/.test(
            text,
          )
        )
          faults.push("diagnostic text or a routine receipt in a native body");
        for (const [needle, channel] of /** @type {[string, number][]} */ ([
          ["const active = false;", 0],
          ["const active = true;", 1],
        ])) {
          const line = rows.find((row) => row.text.includes(needle));
          const fg = line?.cells[line.text.indexOf(needle)]?.[1];
          const rgb =
            typeof fg === "string" && /^[a-f0-9]{6}$/.test(fg)
              ? [0, 2, 4].map((i) => Number.parseInt(fg.slice(i, i + 2), 16))
              : [];
          if (!(rgb[channel] > rgb[1 - channel] && rgb[channel] > rgb[2]))
            faults.push(`${needle} lacks its diff color`);
        }
        const body = rows.map((row) => `    ${JSON.stringify(row)}`).join(",\n");
        const grid = `{"captured_with":"Pi ${piVersion} and this package (theme ${pkgVersion})","cols":${cols},"rows":${rows.length},\n  "lines": [\n${body}\n  ]\n}\n`;
        if (artifacts) {
          writeFileSync(join(artifacts, `${name}.raw`), raw);
          writeFileSync(join(artifacts, `${name}.json`), grid);
        }
        const refPath = join(here, "reference", `${name}.json`);
        // Never turn a missing, duplicated, or uncolored body into a reference with --update.
        if (faults.length) problems.push(`${name}: ${faults.join("; ")}`);
        else if (flags.has("--update")) {
          writeFileSync(refPath, grid);
          console.log(`wrote ${name}`);
        } else {
          const ref = JSON.parse(readFileSync(refPath, "utf8"));
          if (ref.lines.length !== rows.length) problems.push(`${name}: card row count changed`);
          for (const p of compareScreens(ref, { lines: rows }, "exact")) problems.push(`${name}: ${p}`);
        }
      }
    }
    if (!problems.length) console.log("ok   file-cards (native bodies once, dark/light/Midnight, 80/120 columns)");
    else {
      failed++;
      console.log(`FAIL file-cards: ${problems.join("; ")}`);
    }
  }
  if (!only.size || only.has("reload")) {
    // /reload while the git read of a fresh session is still pending: Pi keeps running, with one status line and one
    // input box, and a warning after the reload draws as one card, so the old instance left no second wrapper.
    // The git read is done before /reload is typed, as it was after the full wait, and Pi says "Reloaded" when the
    // reload is.
    // This check asserts that the old instance left no second status line, input box or card, so it keeps the full
    // waits: a late duplicate must have the same time to appear as before.
    const until = undefined;
    const raw = await capture(env, "git", 120, "/reload\r\x1d/fixture-notify\r", ROWS, until);
    const screen = await screenFromRaw(raw, 120, ROWS);
    const count = (/** @type {RegExp} */ re) => screen.lines.filter((l) => re.test(l.text)).length;
    const problems = [];
    if (count(/ WORK +my-project on \* feature\/rebuild/) !== 1) problems.push("not exactly one status line");
    if (count(/gpt-6\.1-sol +OpenAI +high/) !== 1) problems.push("not exactly one model line in the input box");
    if (count(/! Warning: fixture warning from a package/) !== 1) problems.push("the warning is not one card");
    if (count(/(^|[^!] )Warning: fixture warning/) !== 0) problems.push("the warning also shows as Pi's own text");
    if (!problems.length) console.log("ok   reload (one status line, one input box, one card after /reload)");
    else {
      failed++;
      console.log(`FAIL reload: ${problems.join("; ")}`);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) {
  console.log(`${failed} real-terminal check(s) failed`);
  process.exit(1);
}
console.log("real-terminal checks passed");
