// Asks once, inside Pi, to turn on VS Code's terminal GPU acceleration when it is off. lib/vscode-question.mjs decides
// whether to ask and saves the answer.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function vscodeGpu(pi: ExtensionAPI) {
  let ending: AbortController | undefined;

  // Pi fires resources_discover after every extension's session_start. The handler does not wait for the answer, so
  // the question never holds up Pi's start.
  pi.on("resources_discover", (_event, ctx) => {
    if (ctx.mode !== "tui" || !ctx.hasUI || ending) return;
    const session = new AbortController();
    ending = session;
    const ask = async () => {
      // This module needs jsonc-parser. Without it there is no question, and script/setup says what is missing.
      const vscode = await import("../lib/vscode-question.mjs").catch(() => undefined);
      const question = session.signal.aborted ? undefined : vscode?.gpuQuestion();
      if (!vscode || !question) return;
      const yes = await ctx.ui.confirm(question.title, question.body, { signal: session.signal });
      // A session that ended while the question waited has no answer to keep.
      if (session.signal.aborted) return;
      try {
        vscode.answerGpuQuestion(yes);
      } catch (error) {
        ctx.ui.notify(vscode.gpuAnswerFailed(error), "warning");
      }
    };
    void ask().catch(() => {});
  });

  pi.on("session_shutdown", () => {
    ending?.abort();
    ending = undefined;
  });
}
