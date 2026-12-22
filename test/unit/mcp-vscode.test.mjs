// The status line's MCP count (read from Pi's own MCP settings) and setup's VS Code terminal settings.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { acceptedEntry, mcpCounts, mcpStatusText } from "../../lib/mcp.mjs";
import * as vs from "../../lib/vscode.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const tmp = () => tempDir("theme-test-");

test("the MCP line counts Pi's configured servers, with a trusted project's overrides", () => {
  const root = tmp();
  try {
    const agent = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agent);
    mkdirSync(join(project, ".pi"), { recursive: true });
    const env = { PI_CODING_AGENT_DIR: agent };
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project })), undefined, "no mcp.json: no line");
    writeFileSync(
      join(agent, "mcp.json"),
      JSON.stringify({
        mcpServers: { a: { command: "x" }, b: { url: "https://e.invalid" }, c: { command: "y", enabled: false } },
      }),
    );
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project })), "🔌 MCP: 2 servers enabled (1 disabled)");
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { a: { enabled: false }, d: { command: "z" } } }),
    );
    assert.equal(
      mcpStatusText(mcpCounts({ env, cwd: project, trusted: false })),
      "🔌 MCP: 2 servers enabled (1 disabled)",
      "an untrusted project is not read",
    );
    assert.equal(
      mcpStatusText(mcpCounts({ env, cwd: project, trusted: true })),
      "🔌 MCP: 2 servers enabled (2 disabled)",
    );
    assert.equal(
      mcpStatusText(mcpCounts({ env, cwd: project, registered: [{ name: "e", config: {} }, { name: "a" }] })),
      "🔌 MCP: 3 servers enabled (1 disabled)",
      "extension servers count once",
    );
    assert.equal(mcpStatusText({ enabled: 1, disabled: 0 }), "🔌 MCP: 1 server enabled");
    // Pi rejects an invalid name, a legacy SSE server, and an entry with neither command nor url. Names that
    // differ only in "-" and "_" clash. A project override needs an existing server and may set only
    // enabled, exposure, and toolExposure. A registered server that a configured one already covers is not
    // counted.
    writeFileSync(
      join(agent, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "docs-api": { command: "x" },
          docs_api: { command: "y" },
          "bad name": { command: "z" },
          old: { url: "https://e.invalid", type: "sse" },
          empty: {},
          flag: { command: "w", enabled: "no" },
        },
      }),
    );
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { ghost: { enabled: false }, "docs-api": { enabled: false, command2: "q" } } }),
    );
    assert.equal(
      mcpStatusText(mcpCounts({ env, cwd: project, trusted: true, registered: [{ name: "docs_api", config: {} }] })),
      "🔌 MCP: 1 server enabled",
    );
    // Pi refuses auth in a project file whenever the entry has a url key, even a null one beside a command. A
    // project stdio server with no url key may still carry auth.
    writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: {} }));
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          nullUrl: { command: "npx", url: null, auth: { provider: "openai" } },
          stdio: { command: "npx", auth: { provider: "openai" } },
        },
      }),
    );
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project, trusted: true })), "🔌 MCP: 1 server enabled");
    writeFileSync(join(agent, "mcp.json"), "{broken");
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project })), undefined, "an unreadable file shows nothing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the MCP count rejects what Pi rejects: bad args, env, headers, exposure, and an invalid project override", () => {
  const root = tmp();
  try {
    const agent = join(root, "agent");
    const project = join(root, "project");
    mkdirSync(agent);
    mkdirSync(join(project, ".pi"), { recursive: true });
    const env = { PI_CODING_AGENT_DIR: agent };
    writeFileSync(
      join(agent, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          good: {
            command: "x",
            args: ["--a"],
            env: { A: "1" },
            exposure: "codemode-deferred",
            toolExposure: { "*": "direct" },
          },
          web: { url: "https://e.invalid", headers: { A: "b" }, oauth: { clientId: "c", callbackPort: 3000 } },
          badArgs: { command: "x", args: 42 },
          badEnv: { command: "x", env: { A: 1 } },
          badHeaders: { url: "https://e.invalid", headers: { A: 2 } },
          badExposure: { command: "x", exposure: "everywhere" },
          badTool: { command: "x", toolExposure: { read: "loud" } },
          badPort: { url: "https://e.invalid", oauth: { callbackPort: 99999 } },
          badAuth: { url: "http://e.invalid", auth: { provider: "p" } },
          badTimeout: { command: "x", timeout: 0 },
        },
      }),
    );
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project })), "🔌 MCP: 2 servers enabled");
    // An override Pi rejects leaves the user-level server as it was.
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { good: { enabled: false, exposure: "loud" } } }),
    );
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project, trusted: true })), "🔌 MCP: 2 servers enabled");
    writeFileSync(
      join(project, ".pi", "mcp.json"),
      JSON.stringify({ mcpServers: { good: { enabled: false, exposure: "hidden" } } }),
    );
    assert.equal(
      mcpStatusText(mcpCounts({ env, cwd: project, trusted: true })),
      "🔌 MCP: 1 server enabled (1 disabled)",
    );
    // A file that starts with a byte-order mark is read, as Pi reads it.
    writeFileSync(join(agent, "mcp.json"), `\uFEFF${JSON.stringify({ mcpServers: { a: { command: "x" } } })}`);
    assert.equal(mcpStatusText(mcpCounts({ env, cwd: project })), "🔌 MCP: 1 server enabled");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the recommended VS Code terminal colors apply, keep comments and other settings, and undo exactly", () => {
  const before = `{\n  // keep me\n  "editor.fontSize": 14,\n  "workbench.colorCustomizations": { "editor.background": "#111111", "terminal.background": "#222222" },\n}\n`;
  assert.equal(vs.differing(before, "colors").length, 21);
  const applied = vs.applyGroup(before, "colors");
  assert.ok(applied.text.includes("// keep me"));
  assert.deepEqual(vs.differing(applied.text, "colors"), []);
  const parsed = vs.parseSettings(applied.text);
  assert.equal(parsed["workbench.colorCustomizations"]["terminal.background"], "#000000");
  assert.equal(parsed["workbench.colorCustomizations"]["editor.background"], "#111111");
  assert.equal(parsed["terminal.integrated.minimumContrastRatio"], 1);
  assert.deepEqual(applied.previous["terminal.background"], { present: true, value: "#222222", raw: '"#222222"' });
  assert.deepEqual(applied.previous["terminal.ansiRed"], { present: false });
  const undone = vs.restore(applied.text, applied.previous);
  assert.deepEqual(vs.parseSettings(undone.text), vs.parseSettings(before));
  assert.ok(undone.text.includes("// keep me"));
});

test("a VS Code setting changed after setup is left alone on undo, and a color block that setup created is removed", () => {
  const applied = vs.applyGroup("", "colors");
  const edited = applied.text.replace('"terminal.ansiRed": "#E11D2A"', '"terminal.ansiRed": "#123456"');
  const undone = vs.restore(edited, applied.previous);
  assert.deepEqual(vs.parseSettings(undone.text), {
    "workbench.colorCustomizations": { "terminal.ansiRed": "#123456" },
  });
  const clean = vs.restore(applied.text, applied.previous);
  assert.deepEqual(vs.parseSettings(clean.text), {});
});

test("an explicit null in VS Code's settings is restored as null, not removed", () => {
  const before = `{ "workbench.colorCustomizations": { "terminal.background": null }, "terminal.integrated.minimumContrastRatio": null }`;
  const applied = vs.applyGroup(before, "colors");
  assert.deepEqual(applied.previous["terminal.background"], { present: true, value: null, raw: "null" });
  const undone = vs.parseSettings(vs.restore(applied.text, applied.previous).text);
  assert.deepEqual(undone, {
    "workbench.colorCustomizations": { "terminal.background": null },
    "terminal.integrated.minimumContrastRatio": null,
  });
});

test("the VS Code font is a separate choice, and applying settings to unreadable text throws instead of returning text", () => {
  assert.deepEqual(vs.differing("{}", "font"), ["terminal.integrated.fontFamily"]);
  assert.match(
    vs.parseSettings(vs.applyGroup("{}", "font").text)["terminal.integrated.fontFamily"],
    /^'JetBrains Mono'/,
  );
  // setup writes only text that applyGroup returns, so a throw here means it writes nothing.
  assert.throws(() => vs.applyGroup("{ not json", "colors"), /left unchanged/);
  assert.equal(vs.vscodeSettingsPath({ PI_MIDNIGHT_VSCODE_SETTINGS: "/x/settings.json" }), "/x/settings.json");
  assert.equal(
    vs.vscodeSettingsPath({ HOME: "/h" }, "darwin"),
    "/h/Library/Application Support/Code/User/settings.json",
  );
  assert.equal(vs.vscodeSettingsPath({ HOME: "/h" }, "linux"), "/h/.config/Code/User/settings.json");
});

test("an MCP server counts only when its OAuth settings pass Pi's checks", () => {
  const server = (oauth) => ({ url: "https://mcp.example.invalid", oauth });
  for (const ok of [
    { clientRegistration: "cimd" },
    { clientRegistration: "cimd", callbackUrl: "http://127.0.0.1:4100/callback" },
    { callbackUrl: "http://localhost:4100/done", callbackPort: 4100 },
    { authServerMetadataUrl: "https://auth.example.invalid/.well-known/oauth-authorization-server" },
    { authServerMetadataUrl: "http://localhost:9000/meta" },
  ])
    assert.equal(acceptedEntry("ok", server(ok)), true, JSON.stringify(ok));
  for (const bad of [
    { clientRegistration: "cimd", clientId: "x" },
    { clientRegistration: "cimd", clientName: "Example" },
    { clientRegistration: "cimd", callbackUrl: "http://127.0.0.1:4100/other" },
    { clientRegistration: "cimd", callbackUrl: "http://[::1]:4100/callback" },
    { callbackUrl: "https://localhost/done" },
    { callbackUrl: "http://example.invalid/done" },
    { callbackUrl: "http://localhost/done?x=1" },
    { callbackUrl: "http://localhost:4100/done", callbackPort: 4200 },
    { authServerMetadataUrl: "http://auth.example.invalid/meta" },
    { authServerMetadataUrl: 42 },
  ])
    assert.equal(acceptedEntry("bad", server(bad)), false, JSON.stringify(bad));
});

test("a font reached through a link counts as installed, and a link to nothing does not", () => {
  const dir = tmp();
  try {
    const store = join(dir, "store");
    const fonts = join(dir, "fonts");
    mkdirSync(store);
    mkdirSync(fonts);
    symlinkSync(join(store, "JetBrainsMono-Regular.ttf"), join(fonts, "JetBrainsMono-Regular.ttf"));
    assert.equal(vs.fontInstalled({ PI_MIDNIGHT_FONT_DIRS: fonts }, "linux"), false, "a broken link");
    writeFileSync(join(store, "JetBrainsMono-Regular.ttf"), "");
    assert.equal(vs.fontInstalled({ PI_MIDNIGHT_FONT_DIRS: fonts }, "linux"), true, "a link to the font file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
