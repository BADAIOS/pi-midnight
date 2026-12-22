// A Claude model released after the colors and marks were written, such as claude-fable-5-2 and its dated ids,
// served by a provider package named after the company: the model line shows it as any Claude model.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

const { colorModel } = await import("../../lib/colors.mjs");
const { modelLine } = await import("../../lib/layout.mjs");
const { companyName, markIdFor } = await import("../../lib/provider-marks.mjs");
const { quotaMetadata } = await import("../../lib/quota.mjs");

const theme = { fg: (_t, s) => s, getFgAnsi: () => "" };
const CLAUDE_ORANGE = "\u001b[38;2;217;119;87m";

for (const id of ["claude-fable-5-2", "claude-fable-5-2-20261109"]) {
  test(`${id} from the claude-sub provider is Claude orange, named Anthropic, with the Claude mark`, () => {
    assert.ok(colorModel(id, "claude-sub", id).startsWith(CLAUDE_ORANGE), "Claude orange");
    assert.equal(companyName("claude-sub", id, "Anthropic"), "Anthropic");
    assert.equal(markIdFor("claude-sub", id), markIdFor("anthropic", "claude-opus-5-5"), "the Claude mark");
    assert.equal(markIdFor("claude-sub", id), "claude");
    const line = modelLine(
      { provider: "claude-sub", providerName: "Anthropic", modelId: id, thinking: "high", sessionId: "s", theme },
      160,
    );
    assert.ok(line.includes(`${CLAUDE_ORANGE}${id}`), JSON.stringify(line));
    assert.match(stripVTControlCharacters(line), new RegExp(`^ ${id} {2}Anthropic {2}high`));
  });
}

test("a Fable usage scope shows as its own figure after the week", () => {
  const now = Date.parse("2026-11-09T15:00:00Z");
  const row = (extra) => ({
    id: "weekly",
    group: "Default",
    label: "Weekly",
    kind: "allowance",
    windowMinutes: 10080,
    usedPercent: 49,
    resetState: "known",
    resetAt: new Date(now + 51 * 3600000).toISOString(),
    ...extra,
  });
  const snapshot = {
    schema: "subscription-usage.v1",
    provider: "claude-sub",
    model: "claude-fable-5-2",
    status: "available",
    observedAt: now,
    rows: [row({}), row({ id: "weekly-fable", label: "Weekly (Fable)", scope: "Fable", usedPercent: 0 })],
  };
  const quota = quotaMetadata(snapshot, "claude-sub", now);
  assert.deepEqual(
    quota.windows.map((w) => [w.label, w.remaining]),
    [
      ["Week", 51],
      ["Fable", 100],
    ],
  );
  const line = stripVTControlCharacters(
    modelLine({ provider: "claude-sub", providerName: "Anthropic", modelId: "claude-fable-5-2", quota, theme }, 160),
  );
  assert.match(line, /Week: 51% \(2 Days, 3 Hours\) {2}Fable: 100%/);
});
