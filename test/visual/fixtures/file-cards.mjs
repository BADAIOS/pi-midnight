// Native tool history, restored without executing a tool or calling a model.
const text = (value) => ({ content: [{ type: "text", text: value }], details: undefined });

export const fileCards = [
  {
    name: "write",
    args: {
      path: "docs/notes.md",
      content:
        "# Build notes\n\nKeep **source** readable.\n- First item\n- Second item\n\n`literal \\n stays literal`\n",
    },
    result: text("Successfully wrote to docs/notes.md"),
    unique: ["# Build notes", "Keep **source** readable.", "- Second item", "`literal \\n stays literal`"],
  },
  {
    name: "write",
    args: {
      path: "src/message.ts",
      content:
        'export function message(name: string): string {\n  const suffix = "\\n";\n  return "Hello, " + name + suffix;\n}\n',
    },
    result: text("Successfully wrote to src/message.ts"),
    unique: ["export function message", 'const suffix = "\\n";', 'return "Hello, " + name + suffix;'],
  },
  {
    name: "read",
    args: { path: "docs/guide.md", offset: 2, limit: 3 },
    result: text("READ FIRST ROW\nRead the complete guide.\nREAD LAST ROW"),
    unique: ["READ FIRST ROW", "READ LAST ROW"],
  },
  {
    name: "read",
    args: { path: "skills/checks/SKILL.md" },
    result: text("# Check the change\n\nKeep the tests passing."),
    unique: ["# Check the change", "Keep the tests passing."],
  },
  {
    name: "edit",
    args: { path: "src/state.ts", edits: [{ oldText: "false", newText: "true" }] },
    result: {
      ...text("Successfully replaced text in src/state.ts."),
      details: { diff: "- 1 const active = false;\n+ 1 const active = true;", firstChangedLine: 1 },
    },
    unique: ["- 1 const active = false;", "+ 1 const active = true;"],
  },
  {
    name: "grep",
    args: { pattern: "selected", path: "src/" },
    result: text("src/app.ts:3: selected\nsrc/view.ts:8: selected"),
    unique: ["src/app.ts:3: selected", "src/view.ts:8: selected"],
  },
  {
    name: "find",
    args: { pattern: "*.json", path: "config/" },
    result: text("defaults.json\nproject.json"),
    unique: ["defaults.json", "project.json"],
  },
  {
    name: "ls",
    args: { path: "assets/" },
    result: text("icons/\nlogo.svg"),
    unique: ["icons/", "logo.svg"],
  },
];

export function fileCardHistory(cwd) {
  const timestamp = "2026-11-07T04:00:00.000Z";
  /** @type {any[]} */
  const entries = [{ type: "session", version: 3, id: "file-card-fixture", timestamp, cwd }];
  let parentId = null;
  for (const [i, fixture] of fileCards.entries()) {
    const id = `call-${i}`;
    entries.push({
      type: "message",
      id,
      parentId,
      timestamp,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id, name: fixture.name, arguments: fixture.args }],
        api: "openai-responses",
        provider: "openai",
        model: "fixture",
        stopReason: "toolUse",
        timestamp: 1794024000000,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
    });
    parentId = `result-${i}`;
    entries.push({
      type: "message",
      id: parentId,
      parentId: id,
      timestamp,
      message: {
        role: "toolResult",
        toolCallId: id,
        toolName: fixture.name,
        ...fixture.result,
        isError: false,
        timestamp: 1794024000000,
      },
    });
  }
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}
