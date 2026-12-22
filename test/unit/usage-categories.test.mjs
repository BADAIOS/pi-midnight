// The model line draws only the usage categories the plan has, each with a figure. A category the data leaves out,
// or reports with no figure, leaves no label, gap, or placeholder behind, and nothing drawn ever reads blank.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { quotaSegments } from "../../lib/layout.mjs";
import { quotaForModel, quotaMetadata } from "../../lib/quota.mjs";
import { normalizeChatgptQuota, normalizeXaiQuota } from "../../lib/usage-readers.mjs";

const now = Date.parse("2026-11-08T00:00:00Z");
const PROVIDER = "example-provider";
const MODEL = "claude-opus-5-5";
const hours = (h) => new Date(now + h * 3600000).toISOString();
const row = (extra = {}) => ({
  id: "weekly",
  group: "Default",
  label: "Weekly",
  kind: "allowance",
  windowMinutes: 10080,
  usedPercent: 49,
  resetState: "known",
  resetAt: hours(51),
  ...extra,
});
const fiveHour = (extra = {}) =>
  row({ id: "five-hour", label: "5 hours", windowMinutes: 300, usedPercent: 40, resetAt: hours(1.45), ...extra });
const fable = (extra = {}) =>
  row({ id: "weekly-fable", label: "Weekly (Fable)", scope: "Fable", usedPercent: 0, resetAt: hours(120), ...extra });
const snapshot = (extra = {}) => ({
  schema: "subscription-usage.v1",
  conversation: "c",
  provider: PROVIDER,
  model: MODEL,
  generation: 1,
  status: "available",
  observedAt: now,
  plan: "Max",
  rows: [row()],
  ...extra,
});

/** The usage text the model line draws, without colors. */
const drawn = (quota, provider = PROVIDER, model = MODEL) => plain(quotaSegments(quota, provider, model).join("  "));
const shown = (value, billing = "subscription") => drawn(quotaMetadata(value, PROVIDER, now, billing));

// A segment is the plan name, "subscription", "api billing", or "Label: N%" with an optional "(reset)" after it.
const SEGMENT = /^[^:()]+: \d{1,3}%(?: \([^()]*[^()\s-][^()]*\))?$/;
const BLANK = /--|\?|\bn\/a\b|undefined|NaN|\(\s*\)|:\s*$|: (?!\d)/;
function assertNoBlank(text, why) {
  assert.ok(
    text.trim() === text && text.length > 0,
    `${why}: drawn text is a complete phrase (${JSON.stringify(text)})`,
  );
  for (const part of text.split("  ")) {
    assert.doesNotMatch(part, BLANK, `${why}: ${JSON.stringify(part)} reads blank`);
    if (part.includes(":")) assert.match(part, SEGMENT, `${why}: ${JSON.stringify(part)}`);
  }
}

test("each combination of usage data draws exactly the categories that have a figure", () => {
  const W = "Week: 51% (2 Days, 3 Hours)";
  const H = "5 Hour: 60% (1 Hour, 27 Minutes)";
  const F = "Fable: 100%";
  /** @type {[string, any, string][]} */
  const cases = [
    ["a weekly window with a figure", snapshot(), `Max  ${W}`],
    ["the 5-hour window and the week", snapshot({ rows: [row(), fiveHour()] }), `Max  ${H}  ${W}`],
    [
      "5-hour, week, and a model's own bucket",
      snapshot({ rows: [fable(), row(), fiveHour()] }),
      `Max  ${H}  ${W}  ${F}`,
    ],
    ["no plan name, figures only", snapshot({ plan: undefined }), W],
    ["the 5-hour window absent from the data", snapshot({ rows: [row(), fable()] }), `Max  ${W}  ${F}`],
    ["the week absent from the data", snapshot({ rows: [fiveHour()] }), `Max  ${H}`],
    ["a 5-hour row with a null figure", snapshot({ rows: [fiveHour({ usedPercent: null }), row()] }), `Max  ${W}`],
    [
      "a 5-hour row with no figure field",
      snapshot({ rows: [fiveHour({ usedPercent: undefined }), row()] }),
      `Max  ${W}`,
    ],
    ["a week row with a figure out of range", snapshot({ rows: [row({ usedPercent: 140 })] }), "Max"],
    [
      "a week with no reset time",
      snapshot({ rows: [row({ resetState: "unreported", resetAt: null })] }),
      "Max  Week: 51%",
    ],
    ["a week reported known with no reset time", snapshot({ rows: [row({ resetAt: undefined })] }), "Max  Week: 51%"],
    ["a week with an invalid reset time", snapshot({ rows: [row({ resetState: "invalid" })] }), "Max  Week: 51%"],
    ["a week that has reset since the reading", snapshot({ rows: [row({ resetAt: hours(-1) })] }), "Max"],
    ["a model's bucket with a null figure", snapshot({ rows: [row(), fable({ usedPercent: null })] }), `Max  ${W}`],
    ["a row with a label and nothing else", snapshot({ rows: [{ label: "Weekly" }] }), "Max"],
    [
      "a row with a label and a figure but no window",
      snapshot({ rows: [{ label: "Weekly", usedPercent: 10 }] }),
      "Max",
    ],
    ["no rows, with a plan name", snapshot({ rows: [] }), "Max"],
    ["no rows and no plan name", snapshot({ rows: [], plan: undefined }), "subscription"],
    ["rows that are not a list", snapshot({ rows: null }), "Max"],
    ["a stale reading", snapshot({ status: "stale", rows: [row(), fiveHour()] }), "Max"],
    ["a reading over five minutes old", snapshot({ observedAt: now - 300000 }), "Max"],
    ["a stale reading with no plan name", snapshot({ status: "stale", plan: undefined }), "subscription"],
    ["an unavailable reading (a failed read)", snapshot({ status: "unavailable" }), "subscription"],
    ["a reader still loading", snapshot({ status: "loading", rows: [] }), "subscription"],
    ["a reading for another provider", snapshot({ provider: "other-provider" }), "subscription"],
    [
      "a model's bucket for another model than the one in use",
      snapshot({ rows: [row(), fable({ models: ["claude-fable-5-2"] })] }),
      `Max  ${W}`,
    ],
    [
      "a model's bucket for the model in use",
      snapshot({ model: "claude-fable-5-2", rows: [row(), fable({ models: ["claude-fable-5-2"] })] }),
      `Max  ${W}  ${F}`,
    ],
  ];
  for (const [why, value, text] of cases) {
    const out = shown(value);
    assert.equal(out, text, why);
    assertNoBlank(out, why);
  }
  assert.equal(shown(snapshot(), "api"), "api billing", "API billing");
  // A subscription with no reading yet, and billing not known yet.
  assert.equal(drawn(quotaForModel({ provider: PROVIDER, billing: "subscription", state: new Map() })), "subscription");
  assert.equal(drawn(quotaForModel({ provider: PROVIDER, billing: undefined, state: new Map() })), "");
});

test("the built-in ChatGPT and Grok readers' data draw the same way", () => {
  const t = 1_800_000_000_000;
  const chatgpt = normalizeChatgptQuota(
    {
      plan_type: "promax",
      rate_limit: { primary_window: { used_percent: 91, limit_window_seconds: 604800, reset_at: 1_800_249_028 } },
    },
    "openai-codex",
    t,
  );
  assert.equal(
    plain(quotaSegments(quotaMetadata(chatgpt, "openai-codex", t), "openai-codex", "gpt-6.1-sol").join("  ")),
    "promax  Week: 9% (2 Days, 21 Hours)",
  );
  // A ChatGPT plan with a 5-hour limit shows it before the week, each with its own reset.
  const fiveAndWeek = normalizeChatgptQuota(
    {
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 25, limit_window_seconds: 18000, reset_at: 1_800_005_220 },
        secondary_window: { used_percent: 91, limit_window_seconds: 604800, reset_at: 1_800_249_028 },
      },
    },
    "openai-codex",
    t,
  );
  assert.equal(
    plain(quotaSegments(quotaMetadata(fiveAndWeek, "openai-codex", t), "openai-codex", "gpt-6.1-sol").join("  ")),
    "plus  5 Hour: 75% (1 Hour, 27 Minutes)  Week: 9% (2 Days, 21 Hours)",
  );
  const period = { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-11-02T00:00:00Z", end: "2026-11-09T00:00:00Z" };
  const weekly = normalizeXaiQuota({ config: { creditUsagePercent: 40, currentPeriod: period } }, now);
  assert.equal(
    plain(quotaSegments(quotaMetadata(weekly, "xai", now), "xai", "grok-4.7").join("  ")),
    "Week: 60% (1 Day, 0 Hours)",
  );
  // A credit meter xAI does not confirm as weekly is no category: the line reads "subscription", not a blank week.
  const odd = normalizeXaiQuota({ config: { creditUsagePercent: 32, currentPeriod: { end: "soon" } } }, now);
  assert.equal(plain(quotaSegments(quotaMetadata(odd, "xai", now), "xai", "grok-4.7").join("  ")), "subscription");
});

test("for any mix of present, absent, null, and partial categories, one segment per category with a figure", () => {
  // A small seeded generator, so a failure repeats.
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (list) => list[Math.floor(random() * list.length)];
  const CATEGORIES = [
    { label: "5 Hour", make: fiveHour },
    { label: "Week", make: row },
    { label: "Fable", make: fable },
    { label: "Opus", make: (extra) => row({ id: "weekly-opus", scope: "Opus", ...extra }) },
  ];
  const STATES = ["figure", "figure-no-reset", "null", "missing", "past-reset", "absent"];
  for (let run = 0; run < 500; run++) {
    const count = 1 + Math.floor(random() * 4);
    const chosen = [...CATEGORIES].sort(() => random() - 0.5).slice(0, count);
    const rows = [];
    const withFigure = new Set();
    for (const category of chosen) {
      const state = pick(STATES);
      const used = Math.floor(random() * 101);
      if (state === "absent") continue;
      if (state === "figure") rows.push(category.make({ usedPercent: used }));
      if (state === "figure-no-reset")
        rows.push(category.make({ usedPercent: used, resetState: "unreported", resetAt: null }));
      if (state === "null") rows.push(category.make({ usedPercent: null }));
      if (state === "missing") rows.push(category.make({ usedPercent: undefined }));
      if (state === "past-reset") rows.push(category.make({ usedPercent: used, resetAt: hours(-2) }));
      if (state === "figure" || state === "figure-no-reset") withFigure.add(category.label);
    }
    rows.sort(() => random() - 0.5);
    const plan = pick(["Max", undefined]);
    const out = shown(snapshot({ plan, rows }));
    const why = JSON.stringify({ plan, rows });
    assertNoBlank(out, why);
    const labels = out
      .split("  ")
      .filter((part) => part.includes(":"))
      .map((part) => part.split(":")[0]);
    assert.deepEqual([...labels].sort(), [...withFigure].sort(), why);
    assert.equal(new Set(labels).size, labels.length, `${why}: each category once`);
    // The windows keep their order: 5 Hour before Week, both before any model's own bucket.
    const order = labels.map((label) => (label === "5 Hour" ? 0 : label === "Week" ? 1 : 2));
    assert.deepEqual(order, [...order].sort(), why);
    if (!withFigure.size) assert.equal(out, plan ?? "subscription", why);
    else if (plan) assert.ok(out.startsWith(`${plan}  `), why);
  }
});
