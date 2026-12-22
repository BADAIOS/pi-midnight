// Reads Grok and ChatGPT subscription usage for models on Pi's own sign-ins. ChatGPT usage comes from the Codex
// command-line program when one is on PATH, else through Pi's OpenAI Codex (legacy) sign-in. Publishes the usage on
// Pi's event bus ("subscription-usage") for the model line to show.
// Other provider packages can publish on the same event.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installUsageReaders } from "../lib/usage-readers.mjs";

export default function usage(pi: ExtensionAPI) {
  installUsageReaders(pi);
}
