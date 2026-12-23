// A stand-in for the Codex command-line program, written fresh for each test, so no test starts the real one.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./temp-dir.mjs";

/**
 * Writes a stand-in `codex` into a new folder. `script` is the body of a Node program that has `send(object)`,
 * `line(text)`, `onLine(fn)` and `pidFile` in scope; it records its argv and every line it receives.
 */
export function standIn(script) {
  const dir = tempDir("codex-stand-in-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const program = join(bin, "codex");
  const log = join(dir, "received.jsonl");
  const pidFile = join(dir, "pid");
  writeFileSync(
    program,
    `#!${process.execPath}
const fs = require("node:fs");
const log = ${JSON.stringify(log)};
const pidFile = ${JSON.stringify(pidFile)};
fs.writeFileSync(pidFile, String(process.pid));
fs.appendFileSync(log, JSON.stringify({ argv: process.argv.slice(2) }) + "\\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const line = (t) => process.stdout.write(t + "\\n");
let handler = () => {};
const onLine = (fn) => { handler = fn; };
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const l = buf.slice(0, i); buf = buf.slice(i + 1);
    fs.appendFileSync(log, l + "\\n");
    handler(JSON.parse(l));
  }
});
${script}
`,
    { mode: 0o755 },
  );
  chmodSync(program, 0o755);
  const received = () =>
    readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
  const pid = () => Number(readFileSync(pidFile, "utf8"));
  // The stand-in's pid, or undefined when it was ended before it wrote it, as a short time limit can do on a busy
  // computer. A file it was ended while writing holds no pid, and pid 0 would ask about this test's own group.
  const startedPid = () => {
    const n = existsSync(pidFile) ? pid() : 0;
    return n > 0 ? n : undefined;
  };
  return { dir, bin, program, received, pid, startedPid, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * The program's error answers when its sign-in does not work, in their real shape from codex-cli 0.172.0. The first is
 * ChatGPT's refusal of an expired token, as the program passes it on.
 */
export const SIGN_IN_ERRORS = {
  expired: {
    code: -32603,
    message:
      'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; content-type=text/plain; body={\n  "error": {\n    "message": "Your authentication token has expired. Please try refreshing it.",\n    "type": "invalid_request_error",\n    "code": "token_expired",\n    "param": null\n  },\n  "status": 401\n}',
  },
  missing: { code: -32600, message: "codex account authentication required to read rate limits" },
  keyOnly: { code: -32600, message: "chatgpt authentication required to read rate limits" },
};

/** A stand-in that answers initialize, then answers account/rateLimits/read with `reply`. */
export const speaking = (reply, before = "") =>
  standIn(`
${before}
onLine((m) => {
  if (m.id === 1) send({ id: 1, result: { userAgent: "stand-in" } });
  if (m.id === 2) send(${JSON.stringify(reply)});
});
setInterval(() => {}, 1000);
`);
