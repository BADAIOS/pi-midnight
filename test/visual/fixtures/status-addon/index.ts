// A test-only add-on. It publishes a status in its own colors, as a context-meter add-on would. Its command
// changes that status while the command is still running. Another opens a confirm dialog. The MCP line comes from pi-midnight itself,
// which reads the fixture mcp.json that the test writes.
export default function (pi: any) {
  // Like a real context-meter add-on, it says it draws its own meter, so pi-midnight draws none beside it.
  const answer = () =>
    pi.events.emit("context-meter-capabilities", {
      schema: "context-meter-capabilities.v1",
      statusKey: "context-meter",
    });
  pi.events.on("context-meter-capabilities-request", answer);
  pi.on("session_start", (_e: any, ctx: any) => {
    answer();
    if (!ctx.hasUI) return;
    const bar =
      "\x1b[38;2;61;214;140m[" +
      "█".repeat(2) +
      "\x1b[38;2;20;90;60m" +
      "░".repeat(18) +
      "\x1b[38;2;61;214;140m]\x1b[39m 37.2k/780.0k";
    ctx.ui.setStatus("context-meter", bar);
  });
  // Opens Pi's own confirm dialog, which takes the input box's place until answered.
  pi.registerCommand("fixture-confirm", {
    description: "test: open a confirm dialog",
    handler: async (_args: string, ctx: any) => {
      await ctx.ui.confirm("Delete the build folder?", "This removes dist/ and its contents.");
    },
  });
  pi.registerCommand("fixture-phases", {
    description: "test: change a status while running",
    handler: async (_args: string, ctx: any) => {
      for (let i = 1; i <= 6; i++) {
        ctx.ui.setStatus("phase", `phase-${i}-of-6`);
        await new Promise((r) => setTimeout(r, 300));
      }
      ctx.ui.setStatus("phase", undefined);
    },
  });
  // Sends one warning and one error through Pi's notify, as any package does.
  pi.registerCommand("fixture-notify", {
    description: "test: send a warning and an error",
    handler: async (_args: string, ctx: any) => {
      ctx.ui.notify("fixture warning from a package", "warning");
      ctx.ui.notify("fixture error from a package", "error");
    },
  });
}
