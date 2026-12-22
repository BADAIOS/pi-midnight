// Command boxes. This extension draws every `bash` and `powershell` call as a card, and only draws. The tool
// itself is whatever Pi or another package registers. The end of a background job arrives on the
// "shell-job-end" event.
import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createCommandCardRenderers, JOB_END_EVENT } from "../lib/command-card.mjs";

const SHELL_TOOLS = new Set(["bash", "powershell"]);

export default function commandCard(pi: ExtensionAPI) {
  const cards = createCommandCardRenderers();
  const unsubscribe = pi.events?.on?.(JOB_END_EVENT, (payload: unknown) => {
    cards.store.record(payload);
  });
  pi.registerToolRenderer((name, next): ToolRenderers | undefined =>
    SHELL_TOOLS.has(name) ? (cards.renderers as unknown as ToolRenderers) : next(),
  );
  // /reload loads this extension again on the same event bus, so the old listener has to go.
  pi.on("session_shutdown", () => {
    unsubscribe?.();
    cards.stop();
    cards.store.clear();
  });
}
