// The status line's change marks follow the decision that you save with Pi's /trust.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import "../helpers/pi-runtime.mjs";
import { processTempDir, tempDir } from "../helpers/temp-dir.mjs";

const { ProjectTrustStore } = await import("@earendil-works/pi-coding-agent");
const { default: look } = await import("../../extensions/theme.ts");
const { readGitStatus } = await import("../../lib/git.mjs");
// A home of its own, so that no test reads the settings of the person who runs it.
process.env.HOME = processTempDir("git-trust-home-");
delete process.env.XDG_CONFIG_HOME;
process.env.GIT_CONFIG_NOSYSTEM = "1";
const theme = { fg: (_t, text) => text, bold: (text) => text, style: (text) => text, getFgAnsi: () => "" };

test("exact marks show only while a saved /trust decision covers the folder", async () => {
  const root = tempDir("git-trust-");
  const [dir, agent, ran] = [join(root, "project"), join(root, "agent"), join(root, "ran")];
  for (const folder of [dir, agent]) mkdirSync(folder);
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], {
      cwd: dir,
      stdio: "ignore",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, "f"), "x\n");
  writeFileSync(join(dir, ".gitattributes"), "f filter=mine\n");
  git("add", ".");
  git("commit", "-qm", "a");
  // As long as the committed text. The folder's filter runs a program, and says that nothing changed.
  writeFileSync(join(dir, "f"), "y\n");
  git("config", "filter.mine.clean", `echo ran >> '${ran}'; tr y x`);

  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agent;
  const handlers = new Map();
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: { on: () => () => {}, emit() {} },
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  let footer;
  let readAgain = () => {};
  let trustedInThisSession = true;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: dir,
    model: undefined,
    isProjectTrusted: () => trustedInThisSession,
    getContextUsage: () => undefined,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => [],
      getSessionName: () => undefined,
      getCwd: () => dir,
    },
    modelRegistry: { isUsingOAuth: () => false },
    ui: {
      theme,
      setFooter: (factory) => {
        footer = factory({ requestRender() {} }, theme, {
          onBranchChange: (fn) => {
            readAgain = fn;
            return () => {};
          },
          getExtensionStatuses: () => new Map(),
        });
      },
      setEditorComponent() {},
      setWorkingIndicator() {},
      setWorkingMessage() {},
      notify() {},
    },
  };
  const line = () => stripVTControlCharacters(footer.render(200).join("\n"));
  /** Asks for a reading, and waits until the status line shows these marks. @param {string} marks @param {string} when */
  const shows = async (marks, when) => {
    rmSync(ran, { force: true });
    readAgain();
    const done = () => /main( \[.*?\])?/.exec(line())?.[0] === `main${marks}`;
    for (let i = 0; i < 1000 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(done(), `${when}: ${line()}`);
  };
  const store = new ProjectTrustStore(agent);
  try {
    look(/** @type {any} */ (pi));
    for (const fn of handlers.get("session_start")) await fn({}, ctx);

    // Pi asks about few folders, and says "trusted" for one it never asked about. That is no decision of yours.
    await shows(" [!]", "no decision");
    assert.ok(!existsSync(ran), "without a decision, a program of the folder ran");

    store.set(dir, true);
    await shows("", "trusted");
    assert.ok(existsSync(ran), "with your trust, the folder's own filter decides");

    trustedInThisSession = false;
    await shows(" [!]", "no trust in this session");
    assert.ok(!existsSync(ran), "in a session without trust, a program of the folder ran");
    trustedInThisSession = true;
    // Each step without trust follows one with it, so that the marks have to change before the test goes on.
    await shows("", "trusted again in this session");

    store.set(dir, false);
    await shows(" [!]", "trust taken back");
    assert.ok(!existsSync(ran), "after you took your trust back, a program of the folder ran");

    // A file that cannot be read is no decision either.
    store.set(dir, true);
    await shows("", "trusted again");
    writeFileSync(join(agent, "trust.json"), "not json");
    await shows(" [!]", "a broken trust file");
    assert.ok(!existsSync(ran), "with a broken trust file, a program of the folder ran");
  } finally {
    for (const fn of handlers.get("session_shutdown") ?? []) await fn({}, ctx);
    if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = before;
  }
});

// Pi saves a decision under the spelling you opened the folder with. macOS finds the folder under each of them.
for (const [what, disk, typed] of [
  ["capital letters", "UntrustedRepo", "untrustedrepo"],
  ["an accent", "caf\u00e9", "cafe\u0301"],
])
  test(`"Do not trust" holds for the folder as you opened it, spelled with ${what} on disk`, async (t) => {
    const root = tempDir("git-spelling-");
    const [parent, agent, ran, program] = ["parent", "agent", "ran", "program"].map((name) => join(root, name));
    const [onDisk, opened] = [join(parent, disk), join(parent, typed)];
    for (const folder of [agent, onDisk]) mkdirSync(folder, { recursive: true });
    if (!existsSync(opened)) return t.skip("this volume tells the two spellings apart");
    writeFileSync(program, `#!/bin/sh\necho ran >> '${ran}'\nexit 1\n`);
    chmodSync(program, 0o755);
    const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: onDisk, stdio: "ignore" });
    git("init", "-q", "-b", "main");
    git("config", "core.fsmonitor", program);
    const store = new ProjectTrustStore(agent);
    store.set(parent, true);
    store.set(opened, false);
    const saved = (/** @type {string} */ folder) => store.get(folder) === true;

    assert.equal((await readGitStatus(opened, saved))?.unread, false);
    assert.ok(!existsSync(ran), "a program of the folder ran");
    git("status");
    assert.ok(existsSync(ran), "plain Git starts it, so this case tests something");
  });

test('"Do not trust" for the folder\'s name on disk holds under another spelling, also when its .git file leads elsewhere', async (t) => {
  const root = tempDir("git-spelling-");
  const [parent, agent, ran, program] = ["parent", "agent", "ran", "program"].map((name) => join(root, name));
  const [whole, onDisk, opened] = ["Whole", "Denied", "denied"].map((name) => join(parent, name));
  for (const folder of [agent, whole, onDisk]) mkdirSync(folder, { recursive: true });
  if (!existsSync(opened)) return t.skip("this volume tells the two spellings apart");
  writeFileSync(program, `#!/bin/sh\necho ran >> '${ran}'\nexit 1\n`);
  chmodSync(program, 0o755);
  const git = (/** @type {string[]} */ ...args) => execFileSync("git", args, { cwd: whole, stdio: "ignore" });
  // The Git folder says where its files are, as that of a submodule does. So both lie in the trusted repository.
  git("init", "-q", "-b", "main", "--separate-git-dir", join(whole, "git"));
  git("config", "core.worktree", whole);
  git("config", "core.fsmonitor", program);
  writeFileSync(join(onDisk, ".git"), `gitdir: ${join(whole, "git")}\n`);
  const store = new ProjectTrustStore(agent);
  store.set(parent, true);
  store.set(onDisk, false);
  const saved = (/** @type {string} */ folder) => store.get(folder) === true;

  assert.equal((await readGitStatus(opened, saved))?.unread, false);
  assert.ok(!existsSync(ran), "a program of the trusted repository ran");
  store.set(onDisk, true);
  await readGitStatus(opened, saved);
  assert.ok(existsSync(ran), "with trust under both names, plain Git reads it");
});
