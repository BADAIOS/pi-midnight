// The one question pi-midnight asks inside Pi: whether to turn on VS Code's terminal GPU acceleration, which the
// brackets beside a person's messages need. Each test drives the extension's own events against a throwaway VS Code
// settings file and a throwaway Pi agent folder.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import vscodeGpu from "../../extensions/vscode-gpu.ts";
// Loaded here so the extension's own import of it takes no time inside a test.
import { gpuQuestion } from "../../lib/vscode-question.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const OFF = `{
  // mine
  "editor.fontSize": 13,
  "terminal.integrated.gpuAcceleration": "off",
}
`;
const AUTO = OFF.replace('"off"', '"auto"');
const ENV = {
  TERM_PROGRAM: "vscode",
  SSH_CONNECTION: undefined,
  SSH_TTY: undefined,
};

/**
 * A folder with VS Code's settings in it, and Pi sessions started there. `answer` is what the person does: yes, no, a
 * step to take before answering, or "wait" to leave the question open. A null `text` leaves the settings file out.
 * @param {import("node:test").TestContext} t
 * @param {{ text?: string | null, record?: any, env?: Record<string, string | undefined>,
 *   answer?: boolean | "wait" | (() => boolean), mode?: string }} [how]
 */
function setUp(t, { text = OFF, record = undefined, env = {}, answer = false, mode = "tui" } = {}) {
  const base = tempDir("vscode-gpu-");
  const agent = join(base, "agent");
  const settings = join(base, "settings.json");
  const recordFile = join(agent, "pi-midnight.install.json");
  mkdirSync(agent);
  if (text !== null) writeFileSync(settings, text);
  if (record) writeFileSync(recordFile, JSON.stringify({ vscodeTargets: { [settings]: record } }));
  const wanted = { ...ENV, PI_CODING_AGENT_DIR: agent, PI_MIDNIGHT_VSCODE_SETTINGS: settings, ...env };
  const before = Object.fromEntries(Object.keys(wanted).map((key) => [key, process.env[key]]));
  const put = (values) => {
    for (const [key, value] of Object.entries(values))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  };
  put(wanted);
  t.after(() => put(before));

  const questions = [];
  const notices = [];
  /** One Pi session: started, given time to ask, and ended. */
  const session = async ({ end = true } = {}) => {
    const handlers = new Map();
    vscodeGpu(/** @type {any} */ ({ on: (name, fn) => handlers.set(name, fn) }));
    const ctx = {
      mode,
      hasUI: mode === "tui",
      ui: {
        confirm: (title, body, options) => {
          questions.push(`${title}\n${body}`);
          if (answer !== "wait") return Promise.resolve(typeof answer === "function" ? answer() : answer);
          return new Promise((resolve) => options?.signal?.addEventListener("abort", () => resolve(false)));
        },
        notify: (message, level) => notices.push(`${level}: ${message}`),
      },
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
    await handlers.get("session_start")?.({ reason: "startup" }, ctx);
    await handlers.get("resources_discover")?.({ reason: "startup" }, ctx);
    await settle();
    if (end) await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
    await settle();
  };
  return {
    questions,
    notices,
    session,
    recordFile,
    settingsFile: settings,
    text: () => readFileSync(settings, "utf8"),
    target: () => JSON.parse(readFileSync(recordFile, "utf8")).vscodeTargets[settings],
  };
}

test("with GPU acceleration off, Pi asks, and yes turns it on and records how to undo it", async (t) => {
  const pi = setUp(t, { answer: true });
  await pi.session();
  assert.equal(pi.questions.length, 1);
  assert.match(pi.questions[0], /terminal GPU acceleration/);
  assert.match(pi.questions[0], /"terminal\.integrated\.gpuAcceleration" back to "off"/);
  assert.equal(pi.text(), AUTO, "only the one value changes; the comment and trailing comma stay");
  assert.deepEqual(pi.target(), {
    previous: { "terminal.integrated.gpuAcceleration": { present: true, value: "off", raw: '"off"' } },
    declined: [],
    original: OFF,
    written: AUTO,
  });
  assert.deepEqual(pi.notices, []);
});

test("no changes nothing in VS Code, and Pi never asks again", async (t) => {
  const pi = setUp(t, { answer: false });
  await pi.session();
  await pi.session();
  assert.equal(pi.questions.length, 1);
  assert.equal(pi.text(), OFF);
  assert.deepEqual(pi.target().declined, ["glyphs"]);
});

test("after a yes, a person who turns it off again by hand is not asked again", async (t) => {
  const pi = setUp(t, { answer: true });
  await pi.session();
  writeFileSync(pi.settingsFile, OFF);
  await pi.session();
  assert.equal(pi.questions.length, 1);
  assert.equal(pi.text(), OFF);
});

test("a no given in script/setup counts in Pi", async (t) => {
  const pi = setUp(t, { record: { previous: {}, declined: ["glyphs"] } });
  await pi.session();
  assert.deepEqual(pi.questions, []);
});

test("a session that ends while the question waits records no answer, so the next one asks", async (t) => {
  const pi = setUp(t, { answer: "wait" });
  await pi.session();
  assert.equal(existsSync(pi.recordFile), false);
  await pi.session();
  assert.equal(pi.questions.length, 2);
  assert.equal(pi.text(), OFF);
});

test("yes keeps what setup recorded before and adds to it", async (t) => {
  const FONT = "terminal.integrated.fontFamily";
  const original = OFF;
  const written = OFF.replace("13,", `13,\n  "${FONT}": "'JetBrains Mono', 'SF Mono', Menlo, monospace",`);
  const record = { previous: { [FONT]: { present: false } }, declined: ["window"], palette: "Zenith" };
  const pi = setUp(t, { text: written, record: { ...record, original, written }, answer: true });
  await pi.session();
  const target = pi.target();
  assert.deepEqual(Object.keys(target.previous).sort(), [FONT, "terminal.integrated.gpuAcceleration"]);
  assert.deepEqual(target.declined, ["window"]);
  assert.equal(target.palette, "Zenith");
  assert.equal(target.original, original);
  assert.equal(target.written, pi.text());
  assert.equal(target.pending, undefined);
});

test("yes leaves a file alone when the setting was turned on while the question waited", async (t) => {
  const pi = setUp(t, {
    answer: () => {
      writeFileSync(pi.settingsFile, AUTO);
      return true;
    },
  });
  await pi.session();
  assert.equal(pi.text(), AUTO);
  assert.equal(existsSync(pi.recordFile), false);
});

test("a change that cannot be saved is reported and leaves the record as it was", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root can write to a read-only folder");
  const pi = setUp(t, { answer: true });
  const folder = join(pi.settingsFile, "..");
  chmodSync(folder, 0o500);
  try {
    await pi.session();
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.equal(pi.text(), OFF);
  assert.equal(pi.notices.length, 1);
  assert.match(pi.notices[0], /^warning: .*settings\.json/s);
  assert.equal(existsSync(pi.recordFile) ? pi.target() : undefined, undefined);
});

for (const [name, how] of /** @type {[string, any][]} */ ([
  ["the setting is on", { text: AUTO.replace("auto", "on") }],
  ["the setting is VS Code's default", { text: '{ "editor.fontSize": 13 }\n' }],
  ["there is no settings file", { text: null }],
  ["the settings file cannot be parsed", { text: '{ "terminal.integrated.gpuAcceleration": "off", ' }],
  ["Pi runs in another terminal", { env: { TERM_PROGRAM: "Apple_Terminal" } }],
  ["Pi runs over SSH", { env: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" } }],
  ["Pi runs without its interface", { mode: "print" }],
]))
  test(`Pi does not ask when ${name}`, async (t) => {
    const pi = setUp(t, how);
    await pi.session();
    assert.deepEqual(pi.questions, []);
    assert.equal(existsSync(pi.recordFile), false);
  });

// The settings file Pi would change is VS Code's own, so Pi asks only where VS Code itself runs the terminal. macOS
// names the app by its bundle; elsewhere VS Code's Git support names the program that runs it.
for (const [platform, asks, name, env] of /** @type {[NodeJS.Platform, boolean, string, Record<string, string>][]} */ ([
  ["darwin", true, "VS Code", { __CFBundleIdentifier: "com.microsoft.VSCode" }],
  ["darwin", false, "VS Code Insiders", { __CFBundleIdentifier: "com.microsoft.VSCodeInsiders" }],
  ["darwin", false, "another editor", { __CFBundleIdentifier: "com.example.editor" }],
  ["darwin", false, "an editor that gives no name", {}],
  ["linux", true, "VS Code", { VSCODE_GIT_ASKPASS_NODE: "/usr/share/code/code" }],
  ["linux", true, "VS Code from Snap", { VSCODE_GIT_ASKPASS_NODE: "/snap/code/200/usr/share/code/code" }],
  ["linux", false, "VS Code Insiders", { VSCODE_GIT_ASKPASS_NODE: "/usr/share/code-insiders/code-insiders" }],
  ["linux", false, "another editor", { VSCODE_GIT_ASKPASS_NODE: "/usr/share/example/example" }],
  ["linux", false, "a remote VS Code window", { VSCODE_GIT_ASKPASS_NODE: "/srv/.vscode-server/bin/1/node" }],
  ["linux", false, "an editor that gives no name", {}],
]))
  test(`on ${platform}, Pi ${asks ? "asks" : "does not ask"} in ${name}`, () => {
    const home = tempDir("vscode-gpu-home-");
    const settings =
      platform === "darwin" ? join(home, "Library", "Application Support", "Code") : join(home, ".config", "Code");
    mkdirSync(join(settings, "User"), { recursive: true });
    writeFileSync(join(settings, "User", "settings.json"), OFF);
    const terminal = { HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), TERM_PROGRAM: "vscode", ...env };
    assert.equal(gpuQuestion(terminal, platform) !== undefined, asks);
  });
