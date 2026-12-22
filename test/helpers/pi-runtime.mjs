import { execFileSync } from "node:child_process";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { processTempDir } from "./temp-dir.mjs";

// Lets standalone Node tests import Pi's public modules from the installed Pi, as Pi's extension
// loader supplies them to the package at run time.
export const piRoot =
  process.env.PI_TEST_PACKAGE_DIR ??
  join(execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim(), "@earendil-works/pi-coding-agent");
const sdkUrl = pathToFileURL(resolve(piRoot, "package.json")).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@earendil-works/pi-coding-agent")
      return { url: pathToFileURL(join(piRoot, "dist/index.js")).href, shortCircuit: true };
    if (specifier === "@earendil-works/pi-tui") return nextResolve(specifier, { ...context, parentURL: sdkUrl });
    return nextResolve(specifier, context);
  },
});

// No test may start a real Codex program. A stand-in named codex that exits at once goes first on PATH, so any code
// that looks the program up on PATH finds it instead. Tests that need a speaking stand-in pass their own.
const codexGuard = processTempDir("pi-midnight-codex-guard-");
writeFileSync(join(codexGuard, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
chmodSync(join(codexGuard, "codex"), 0o755);
process.env.PATH = `${codexGuard}${delimiter}${process.env.PATH ?? ""}`;
process.env.PI_MIDNIGHT_TEST_CODEX_GUARD = join(codexGuard, "codex");
process.once("exit", () => rmSync(codexGuard, { recursive: true, force: true }));

// No test writes to the person's usage cache, such as the providers the model line remembers: each test process
// gets its own cache folder, removed when it exits.
const cacheHome = processTempDir("pi-midnight-cache-");
process.env.XDG_CACHE_HOME = cacheHome;
process.once("exit", () => rmSync(cacheHome, { recursive: true, force: true }));

// No test writes to the person's state folder, such as the ChatGPT usage file a session publishes there: each test
// process gets its own state folder, removed when it exits.
const stateHome = processTempDir("pi-midnight-state-");
process.env.XDG_STATE_HOME = stateHome;
process.once("exit", () => rmSync(stateHome, { recursive: true, force: true }));

// No test reads or writes the person's Pi agent folder, such as their settings or the theme copy setup wrote there:
// each test process gets an empty agent folder of its own, removed when it exits. A test that needs one with
// contents names its own.
const agentHome = processTempDir("pi-midnight-agent-");
process.env.PI_CODING_AGENT_DIR = agentHome;
process.once("exit", () => rmSync(agentHome, { recursive: true, force: true }));
