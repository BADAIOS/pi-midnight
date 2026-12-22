// The model line's billing display: api billing, subscription, and the plan and allowance windows.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ANTHROPIC_RGB, colorGoogle, DEEPSEEK_RGB, OPENAI_RGB } from "../../lib/colors.mjs";
import { modelLine } from "../../lib/layout.mjs";
import * as quota from "../../lib/quota.mjs";

const now = Date.now();
const row = (extra = {}) => ({
  id: "weekly",
  group: "Large models",
  label: "Weekly",
  kind: "allowance",
  windowMinutes: 10080,
  usedPercent: 18.7,
  resetState: "known",
  resetAt: new Date(now + (2 * 24 + 3) * 3600000).toISOString(),
  ...extra,
});
const snapshot = (extra = {}) => ({
  schema: "subscription-usage.v1",
  conversation: "conversation",
  model: "example-model",
  provider: "example-provider",
  generation: 200,
  status: "available",
  observedAt: now,
  plan: "promax",
  rows: [
    row({
      id: "five-hours",
      windowMinutes: 300,
      usedPercent: 40,
      resetAt: new Date(now + 87 * 60000).toISOString(),
    }),
    row(),
  ],
  ...extra,
});
const format = (
  value = snapshot(),
  provider = value?.provider ?? "example-provider",
  time = now,
  billing = "subscription",
) => quota.quotaMetadata(value, provider, time, billing);

test("short windows keep their order, their exact reset times, and the plan names the provider reports", () => {
  assert.deepEqual(format(), {
    plan: "promax",
    windows: [
      { label: "5 Hour", remaining: 60, reset: "1 Hour, 27 Minutes" },
      { label: "Week", remaining: 81.3, reset: "2 Days, 3 Hours" },
    ],
  });
  assert.equal(format(snapshot({ plan: "Enterprise" })).plan, "Enterprise");
  assert.equal(format(snapshot({ plan: undefined })).plan, "");
  assert.equal(format(snapshot({ plan: "\u001bunsafe\n" })).plan, "unsafe");
  assert.deepEqual(format(snapshot(), "deepseek", now, "api"), { apiBilling: true, plan: "", windows: [] });
  assert.equal(format(snapshot(), "other-provider").plan, "");
  assert.equal(format(snapshot(), "example-provider", now + 60000).windows[0].reset, "1 Hour, 26 Minutes");
});

test("provider plan names keep their exact reported spelling", () => {
  for (const [provider, plan] of [
    ["openai-codex", "promax"],
    ["example-provider", "Google AI Ultra"],
    ["xai", "SuperGrok Heavy"],
  ]) {
    assert.equal(format(snapshot({ provider, plan }), provider).plan, plan);
  }
});

test("the plan name shows alone when the snapshot reports no windows", () => {
  assert.deepEqual(format(snapshot({ plan: "Ultra", rows: [], selectedQuotaGroup: undefined })), {
    plan: "Ultra",
    windows: [],
  });
});

test("a snapshot that names a quota group counts only that group's rows", () => {
  const rows = [row({ usedPercent: 10 }), row({ usedPercent: 95, group: "Small models" })];
  assert.deepEqual(format(snapshot({ rows, selectedQuotaGroup: "Large models" })).windows, [
    { label: "Week", remaining: 90, reset: "2 Days, 3 Hours" },
  ]);
  assert.deepEqual(
    format(snapshot({ rows, selectedQuotaGroup: undefined })).windows,
    [{ label: "Week", remaining: 5, reset: "2 Days, 3 Hours" }],
    "without a group, every row counts",
  );
  assert.deepEqual(format(snapshot({ rows, selectedQuotaGroup: "Other" })).windows, [], "no row of that group");
  // A window that only another group reports does not show for the selected group.
  const mixed = [row({ usedPercent: 10 }), row({ usedPercent: 50, group: "Small models", windowMinutes: 300 })];
  assert.deepEqual(format(snapshot({ rows: mixed, selectedQuotaGroup: "Large models" })).windows, [
    { label: "Week", remaining: 90, reset: "2 Days, 3 Hours" },
  ]);
  assert.deepEqual(format(snapshot({ rows: mixed, selectedQuotaGroup: "Small models" })).windows, [
    { label: "5 Hour", remaining: 50, reset: "2 Days, 3 Hours" },
  ]);
});

test("each reported window shows the row with the least allowance left, with that row's reset, for any provider", () => {
  const rows = [
    row({ usedPercent: 10 }),
    row({ usedPercent: 90, resetAt: new Date(now + 3600000).toISOString() }),
    row({ usedPercent: 100, kind: "spend" }),
    row({ usedPercent: 100, kind: "unclassified" }),
    row({ windowMinutes: 300, usedPercent: 25 }),
  ];
  assert.deepEqual(format(snapshot({ provider: "example-provider", rows })).windows, [
    { label: "5 Hour", remaining: 75, reset: "2 Days, 3 Hours" },
    { label: "Week", remaining: 10, reset: "1 Hour, 0 Minutes" },
  ]);
  assert.deepEqual(format(snapshot({ provider: "another-provider", rows })).windows, [
    { label: "5 Hour", remaining: 75, reset: "2 Days, 3 Hours" },
    { label: "Week", remaining: 10, reset: "1 Hour, 0 Minutes" },
  ]);
});

// A model's own weekly bucket, such as a plan's separate allowance for one model, next to the plan's overall week.
const weekRow = (extra = {}) => row({ group: "Default", ...extra });
const fableRow = (extra = {}) =>
  weekRow({
    id: "weekly-fable",
    label: "Weekly (Fable)",
    scope: "Fable",
    usedPercent: 0,
    resetAt: new Date(now + 120 * 3600000).toISOString(),
    ...extra,
  });

test("a row with a scope shows as its own labeled figure after the window figures", () => {
  const rows = [weekRow({ usedPercent: 49 }), fableRow()];
  assert.deepEqual(format(snapshot({ rows })).windows, [
    { label: "Week", remaining: 51, reset: "2 Days, 3 Hours" },
    { label: "Fable", remaining: 100 },
  ]);
  // A five-hour window keeps its place before the week, and the scope figure still comes last.
  const withShort = [fableRow(), weekRow({ windowMinutes: 300, usedPercent: 40 }), weekRow({ usedPercent: 49 })];
  assert.deepEqual(
    format(snapshot({ rows: withShort })).windows.map((w) => w.label),
    ["5 Hour", "Week", "Fable"],
  );
});

test("a snapshot without scopes shows exactly the window figures it showed before scopes existed", () => {
  const rows = [
    weekRow({ usedPercent: 10 }),
    weekRow({ usedPercent: 90, resetAt: new Date(now + 3600000).toISOString() }),
    weekRow({ windowMinutes: 300, usedPercent: 25 }),
  ];
  const expected = [
    { label: "5 Hour", remaining: 75, reset: "2 Days, 3 Hours" },
    { label: "Week", remaining: 10, reset: "1 Hour, 0 Minutes" },
  ];
  assert.deepEqual(format(snapshot({ rows })).windows, expected);
  // A scope that is empty, blank, or not text after cleaning is no scope: the row counts toward its window.
  for (const scope of ["", "   ", "\u0000\n", 7, null, ["Fable"]]) {
    const tight = weekRow({ usedPercent: 95, scope });
    assert.deepEqual(
      format(snapshot({ rows: [...rows, tight] })).windows,
      [expected[0], { label: "Week", remaining: 5, reset: "2 Days, 3 Hours" }],
      JSON.stringify(scope),
    );
  }
});

test("each scope adds one figure, in the order the snapshot lists them, from the least allowance left among its rows", () => {
  const rows = [
    weekRow({ usedPercent: 30 }),
    fableRow({ usedPercent: 20 }),
    fableRow({ usedPercent: 60, resetAt: new Date(now + 5 * 3600000).toISOString() }),
    weekRow({ id: "weekly-other", scope: "Other", usedPercent: 10 }),
  ];
  assert.deepEqual(format(snapshot({ rows })).windows, [
    { label: "Week", remaining: 70, reset: "2 Days, 3 Hours" },
    { label: "Fable", remaining: 40 },
    { label: "Other", remaining: 90 },
  ]);
});

test("a scoped row tighter than the overall week leaves the week figure alone", () => {
  const rows = [weekRow({ usedPercent: 20 }), fableRow({ usedPercent: 97 })];
  assert.deepEqual(format(snapshot({ rows })).windows, [
    { label: "Week", remaining: 80, reset: "2 Days, 3 Hours" },
    { label: "Fable", remaining: 3 },
  ]);
});

test("a window that only scoped rows report is left out, and the scope figure still shows", () => {
  // No unscoped row at all: no window shows, only the scope's figure.
  assert.deepEqual(format(snapshot({ rows: [fableRow({ usedPercent: 25 })] })).windows, [
    { label: "Fable", remaining: 75 },
  ]);
  // A five-hour row with a scope does not bring the five-hour window.
  const rows = [weekRow({ usedPercent: 49 }), fableRow({ windowMinutes: 300, usedPercent: 10 })];
  assert.deepEqual(format(snapshot({ rows })).windows, [
    { label: "Week", remaining: 51, reset: "2 Days, 3 Hours" },
    { label: "Fable", remaining: 90 },
  ]);
  // A scoped row that is not an allowance window adds no figure.
  for (const extra of [{ kind: "spend" }, { windowMinutes: 1440 }, { windowMinutes: undefined }])
    assert.deepEqual(
      format(snapshot({ rows: [weekRow({ usedPercent: 49 }), fableRow(extra)] })).windows.map((w) => w.label),
      ["Week"],
      JSON.stringify(extra),
    );
});

test("a scope follows the quota group, and stale, unavailable, and past-reset data leave its figure out too", () => {
  const rows = [weekRow({ usedPercent: 49 }), fableRow(), fableRow({ group: "Other", scope: "Elsewhere" })];
  assert.deepEqual(
    format(snapshot({ rows, selectedQuotaGroup: "Default" })).windows.map((w) => w.label),
    ["Week", "Fable"],
  );
  assert.deepEqual(format(snapshot({ rows: rows.slice(0, 2), status: "stale" })).windows, []);
  assert.deepEqual(format(snapshot({ rows: rows.slice(0, 2), status: "unavailable" })), {
    subscription: true,
    plan: "",
    windows: [],
  });
  const past = fableRow({ resetAt: new Date(now - 1).toISOString() });
  assert.deepEqual(
    format(snapshot({ rows: [weekRow({ usedPercent: 49 }), past] })).windows.map((w) => w.label),
    ["Week"],
  );
  assert.deepEqual(
    format(snapshot({ rows: [weekRow(), fableRow({ usedPercent: "12" })] })).windows.map((w) => w.label),
    ["Week"],
  );
});

test("a scope label is cleaned of control characters and cut to 24 characters", () => {
  const label = (scope) => format(snapshot({ rows: [weekRow(), fableRow({ scope })] })).windows[1]?.label;
  assert.equal(label("\u001b[31mFable\n"), "[31mFable");
  assert.equal(label("  Fable​ "), "Fable");
  assert.equal(label("A".repeat(40)), "A".repeat(24));
  assert.equal(label(`${"B".repeat(23)} tail`), "B".repeat(23), "no trailing space after the cut");
  assert.equal(label("🦊".repeat(30)), "🦊".repeat(24), "the cut keeps each character whole");
  // Two spellings that clean to the same label are one figure.
  const rows = [weekRow(), fableRow({ usedPercent: 10 }), fableRow({ scope: "Fable\n", usedPercent: 30 })];
  assert.deepEqual(format(snapshot({ rows })).windows.slice(1), [{ label: "Fable", remaining: 70 }]);
});

test("a snapshot with only a weekly row shows only the week, and Grok follows the same window rule", () => {
  for (const provider of ["another-provider", "openai-codex", "openai", "xai"]) {
    assert.deepEqual(format(snapshot({ provider, rows: [row()], selectedQuotaGroup: undefined })).windows, [
      { label: "Week", remaining: 81.3, reset: "2 Days, 3 Hours" },
    ]);
  }
  // Grok's credit meter is a week only when the reader confirmed a weekly period and reports an allowance.
  assert.deepEqual(
    format(
      snapshot({
        provider: "xai",
        rows: [
          row({
            id: "aggregate-credits",
            group: "Grok aggregate native credits",
            kind: "allowance",
            windowMinutes: 10080,
          }),
        ],
      }),
    ).windows,
    [{ label: "Week", remaining: 81.3, reset: "2 Days, 3 Hours" }],
  );
  // A meter whose period is not confirmed as weekly is no window, so no week shows. A 5-hour
  // allowance shows as 5 Hour, as for any provider.
  assert.deepEqual(
    format(
      snapshot({
        provider: "xai",
        rows: [row({ id: "aggregate-credits", group: "Grok aggregate native credits", windowMinutes: 300 })],
      }),
    ).windows,
    [{ label: "5 Hour", remaining: 81.3, reset: "2 Days, 3 Hours" }],
  );
  for (const patch of [{}, { kind: "allowance" }, { id: "unknown" }]) {
    const result = format(
      snapshot({
        provider: "xai",
        rows: [
          row({
            id: "aggregate-credits",
            group: "Grok aggregate native credits",
            kind: "unclassified",
            windowMinutes: null,
            ...patch,
          }),
        ],
      }),
    );
    assert.deepEqual(result.windows, [], JSON.stringify(patch));
  }
});

test("unavailable, stale, malformed, and past-reset data show no window, and a used-up row shows 0% left", () => {
  for (const patch of [{ status: "loading" }, { status: "unavailable" }]) {
    // No figures and no plan name: the line reads "subscription".
    assert.deepEqual(format(snapshot(patch)), { subscription: true, plan: "", windows: [] }, JSON.stringify(patch));
  }
  assert.deepEqual(format(snapshot({ rows: null })), { plan: "promax", windows: [] }, "no rows: the plan alone");
  // quotaMetadata alone treats an old or missing observedAt as stale. On the model line, displaySnapshot
  // restamps an available snapshot first, so there only the sender's stale status counts.
  for (const patch of [{ status: "stale" }, { observedAt: now - 300000 }, { observedAt: undefined }]) {
    // A stale reading keeps its plan name and drops its figures.
    assert.deepEqual(format(snapshot(patch)), { plan: "promax", windows: [] }, JSON.stringify(patch));
  }
  const past = format(snapshot({ rows: [row({ resetAt: new Date(now - 1).toISOString() })] }));
  assert.deepEqual(past.windows, [], "a window that has reset since the reading");
  for (const usedPercent of [NaN, Infinity, -Infinity, -1, 101, "12", null, undefined]) {
    assert.deepEqual(format(snapshot({ rows: [row({ usedPercent })] })).windows, [], String(usedPercent));
  }
  for (const resetState of ["invalid", "unreported"]) {
    // A figure without a known reset shows without one.
    assert.deepEqual(format(snapshot({ rows: [row({ resetState })] })).windows, [{ label: "Week", remaining: 81.3 }]);
  }
  assert.equal(
    format(snapshot({ rows: [row({ usedPercent: 100 })] })).windows.find((w) => w.label === "Week").remaining,
    0,
  );
  assert.equal(
    format(snapshot({ rows: [row({ usedPercent: 0 })] })).windows.find((w) => w.label === "Week").remaining,
    100,
  );
  // The time until reset does not decide which window a row is, and neither does a row's id. A row without
  // windowMinutes is never a window.
  for (const id of ["unknown", "five_hour", "seven_day"]) {
    assert.deepEqual(format(snapshot({ rows: [row({ id, windowMinutes: null })] })).windows, [], id);
  }
});

test("billing comes from Pi's own information, and nothing shows before Pi's sign-in state is known", async () => {
  const key = (source) => async () => ({ source, auth: { apiKey: "k" } });
  assert.equal(await quota.resolveBilling({ usingOAuth: true, subscriptionLogin: true }), "subscription");
  assert.equal(
    await quota.resolveBilling({ usingOAuth: true, subscriptionLogin: false }),
    "api",
    "a sign-in that is not a subscription, such as prepaid credits",
  );
  assert.equal(
    await quota.resolveBilling({ hasSnapshot: () => true, getAuth: key("configured API key") }),
    "subscription",
  );
  assert.equal(await quota.resolveBilling({ getAuth: key("environment") }), "api");
  assert.equal(await quota.resolveBilling({ getAuth: key("OAuth") }), undefined);
  assert.equal(
    await quota.resolveBilling({ getAuth: async () => undefined }),
    undefined,
    "no key and no sign-in: show nothing",
  );
  assert.equal(
    await quota.resolveBilling({
      getAuth: async () => {
        throw new Error("x");
      },
    }),
    undefined,
  );
  assert.equal(quota.quotaForModel({ provider: "openai", billing: undefined, state: new Map() }), undefined);
  // An OpenAI API key is api billing, although ChatGPT sign-ins use the same provider id.
  assert.deepEqual(quota.quotaForModel({ provider: "openai", billing: "api", state: new Map() }), {
    apiBilling: true,
    plan: "",
    windows: [],
  });
});

test("a usage reading that arrives while Pi's auth is still loading wins", async () => {
  let release;
  let arrived = false;
  const pending = quota.resolveBilling({
    hasSnapshot: () => arrived,
    getAuth: () =>
      new Promise((resolve) => {
        release = () => resolve({ source: "configured API key", auth: { apiKey: "k" } });
      }),
  });
  arrived = true; // the snapshot lands before auth resolves
  release();
  assert.equal(await pending, "subscription");
});

test("a subscription with no reading, or a reader's loading snapshot, shows the plain subscription label", () => {
  const empty = new Map();
  for (const provider of ["openai", "github-copilot", "kimi-coding", "meta"])
    assert.deepEqual(
      quota.quotaForModel({ provider, billing: "subscription", state: empty }),
      { subscription: true, plan: "", windows: [] },
      provider,
    );
  // A reader announces itself with a loading snapshot. Until figures arrive, the line still reads "subscription".
  const loading = quota.acceptSnapshot(
    new Map(),
    snapshot({ provider: "xai", status: "loading", rows: [], generation: 1 }),
  );
  const placeholder = quota.quotaForModel({ provider: "xai", billing: "subscription", state: loading, now });
  assert.deepEqual(placeholder, { subscription: true, plan: "", windows: [] });
  const theme = { fg: (_t, s) => s };
  const line = modelLine(
    {
      provider: "openai",
      modelId: "gpt-6.1-sol",
      thinking: "off",
      sessionId: "abc",
      quota: { subscription: true, plan: "", windows: [] },
      theme,
    },
    100,
  );
  assert.ok(plain(line).endsWith("subscription  Session: abc"));
  assert.ok(line.includes(`38;2;${OPENAI_RGB.join(";")}msubscription`), "in the model's color");
});

test("an older snapshot generation is ignored, and a newer stale or unavailable snapshot replaces the figures", () => {
  let state = new Map();
  state = quota.acceptSnapshot(state, snapshot({ generation: 5 }));
  assert.equal(state.get("example-provider").snapshot.generation, 5);
  assert.equal(quota.acceptSnapshot(state, snapshot({ generation: 4 })), state, "older generation ignored");
  state = quota.acceptSnapshot(state, snapshot({ generation: 6, status: "stale" }));
  assert.equal(state.get("example-provider").snapshot.status, "stale");
  assert.deepEqual(
    quota.quotaMetadata(quota.displaySnapshot(state, "example-provider", now), "example-provider", now).windows,
    [],
    "a stale reading shows no figures",
  );
  state = quota.acceptSnapshot(state, snapshot({ generation: 7, status: "unavailable" }));
  assert.deepEqual(
    quota.quotaMetadata(quota.displaySnapshot(state, "example-provider", now), "example-provider", now).windows,
    [],
    "an unavailable reading shows no figures",
  );
  assert.equal(
    quota.displaySnapshot(state, "example-provider", now + 5).observedAt,
    now,
    "only an available reading is restamped",
  );
  state = quota.acceptSnapshot(state, snapshot({ generation: 8, plan: "newer" }));
  assert.equal(state.get("example-provider").snapshot.plan, "newer");
  for (const bad of [
    null,
    [],
    { ...snapshot(), schema: "other" },
    { ...snapshot(), provider: "" },
    { ...snapshot(), generation: "1" },
    // Newer-looking values that are not finite numbers are refused too, not only ones that lose the comparison.
    { ...snapshot(), generation: "9" },
    { ...snapshot(), generation: Number.NaN },
  ])
    assert.equal(quota.acceptSnapshot(state, bad), state);
  const scope = { conversation: "conversation", provider: "example-provider", model: "example-model" };
  const scoped = quota.acceptSnapshot(new Map(), snapshot({ generation: 9 }), scope);
  assert.equal(scoped.get("example-provider").generation, 9);
  for (const other of [{ conversation: "another" }, { model: "other-model" }, { provider: "xai" }])
    assert.equal(
      quota.acceptSnapshot(new Map(), snapshot({ generation: 9, ...other }), scope).size,
      0,
      `rejects ${Object.keys(other)[0]}`,
    );
  const shown = quota.displaySnapshot(state, "example-provider", now + 999999);
  assert.equal(shown.observedAt, now + 999999, "staleness comes from the producer's status");
});

test("the model line shows api billing in the model's color, before the session id", () => {
  const theme = { fg: (_t, s) => s };
  const line = modelLine(
    {
      provider: "openai",
      modelId: "gpt-6.1-sol",
      thinking: "high",
      sessionId: "abc",
      quota: { apiBilling: true, plan: "", windows: [] },
      theme,
    },
    120,
  );
  assert.equal(visibleWidth(line), 120);
  assert.ok(plain(line).endsWith("api billing  Session: abc"));
  assert.ok(line.includes(`38;2;${OPENAI_RGB.join(";")}mapi billing`));
});

test("the model line shows plan and windows, colored by what remains, and drops what does not fit", () => {
  const theme = { fg: (_t, s) => s };
  const q = format();
  const data = {
    provider: "example-provider",
    modelId: "example-model",
    thinking: "off",
    sessionId: "abc",
    quota: q,
    theme,
  };
  const wide = modelLine(data, 140);
  assert.equal(visibleWidth(wide), 140);
  assert.ok(
    plain(wide).endsWith("promax  5 Hour: 60% (1 Hour, 27 Minutes)  Week: 81% (2 Days, 3 Hours)  Session: abc"),
  );
  assert.ok(wide.includes("38;2;245;184;61m60%"), "50-79% remaining is yellow");
  assert.ok(wide.includes("38;2;61;214;140m81%"), "80% or more is green");
  const narrow = modelLine(data, 80);
  assert.ok(visibleWidth(narrow) <= 80);
  assert.ok(
    plain(narrow).endsWith("promax  5 Hour: 60% (1 Hour, 27 Minutes)  …"),
    "segments that do not fit are dropped and marked",
  );
  assert.ok(!plain(narrow).includes("Session:"), "the session id goes before any figure");
  const eighty = modelLine(
    {
      ...data,
      provider: "openai",
      modelId: "gpt-6.1-sol",
      thinking: "high",
      sessionId: "01a1fixture-0000-7000-8000-000000000001",
      quota: { apiBilling: true, plan: "", windows: [] },
    },
    80,
  );
  assert.equal(
    plain(eighty).replace(/\s+/g, " "),
    " gpt-6.1-sol OpenAI high api billing",
    "the billing outranks the session id, which goes first when the line is cut",
  );
  const tiny = modelLine(data, 24);
  assert.ok(visibleWidth(tiny) <= 24);
  assert.ok(plain(tiny).endsWith(" …"));
  assert.ok(
    modelLine(
      { ...data, quota: { plan: "", windows: [{ label: "Week", remaining: 5, reset: "1:00" }] } },
      120,
    ).includes("38;2;255;0;51m5%"),
    "under 20% is red",
  );
  const colorAt = (remaining) =>
    modelLine({ ...data, quota: { plan: "", windows: [{ label: "Week", remaining, reset: "1:00" }] } }, 120);
  assert.ok(colorAt(20).includes("38;2;255;106;43m20%"), "20% is orange");
  assert.ok(colorAt(49).includes("38;2;255;106;43m49%"), "49% is orange");
  assert.ok(colorAt(50).includes("38;2;245;184;61m50%"), "50% is yellow");
  assert.ok(colorAt(80).includes("38;2;61;214;140m80%"), "80% is green");
  assert.ok(colorAt(19).includes("38;2;255;0;51m19%"), "19% is red");
});

test("the plan name keeps the colors of the company that sells the subscription, whatever model is selected", () => {
  const theme = { fg: (_t, s) => s };
  const plan = "Google AI Ultra";
  const line = (provider, modelId) =>
    modelLine(
      { provider, modelId, thinking: "off", quota: { plan, windows: [{ label: "Week", remaining: 81 }] }, theme },
      140,
    );
  const anthropic = `38;2;${ANTHROPIC_RGB.join(";")}m`;
  // A Claude model on a Google subscription: the model's name in Anthropic's color, the plan in Google's colors.
  const mixed = line("gemini-sub", "claude-sonnet-4-6");
  assert.ok(mixed.includes(`${anthropic}claude-sonnet-4-6`), "the model's name keeps its maker's color");
  assert.ok(mixed.includes(colorGoogle(plan)), "the plan name keeps the seller's colors");
  assert.ok(!mixed.includes(`${anthropic}${plan}`), "the plan name is not in the model maker's color");
  // A Gemini model on the same subscription is drawn as before.
  assert.ok(line("gemini-sub", "gemini-3.8-flash").includes(colorGoogle(plan)));
  // A model made by the seller is unchanged, and a provider id that names no company keeps the model's colors.
  assert.ok(line("claude-sub", "claude-opus-5-5").includes(`${anthropic}${plan}`));
  assert.ok(line("example-provider", "claude-opus-5-5").includes(`${anthropic}${plan}`));
  // The usage figures after the plan keep their own colors.
  assert.ok(mixed.includes("38;2;61;214;140m81%"));
});

test("a model's own allowance shows its percentage only, and the plan's windows keep their countdown", () => {
  const theme = { fg: (_t, s) => s };
  const rows = [
    row({
      id: "five-hours",
      group: "Default",
      windowMinutes: 300,
      usedPercent: 40,
      resetAt: new Date(now + 87 * 60000).toISOString(),
    }),
    weekRow({ usedPercent: 73 }),
    fableRow({ usedPercent: 54 }),
  ];
  const q = format(snapshot({ plan: "Example Ultra", rows }));
  assert.deepEqual(q.windows, [
    { label: "5 Hour", remaining: 60, reset: "1 Hour, 27 Minutes" },
    { label: "Week", remaining: 27, reset: "2 Days, 3 Hours" },
    { label: "Fable", remaining: 46 },
  ]);
  const line = plain(modelLine({ provider: "example-provider", modelId: "example-model", quota: q, theme }, 160));
  assert.ok(
    line.endsWith("Example Ultra  5 Hour: 60% (1 Hour, 27 Minutes)  Week: 27% (2 Days, 3 Hours)  Fable: 46%"),
    line,
  );
});

test("the model line shows a scope figure after the week, in the same format and colors", () => {
  const theme = { fg: (_t, s) => s };
  const data = {
    provider: "example-provider",
    modelId: "example-model",
    thinking: "off",
    sessionId: "abc",
    quota: format(snapshot({ plan: "Max", rows: [weekRow({ usedPercent: 49 }), fableRow()] })),
    theme,
  };
  const line = modelLine(data, 140);
  assert.equal(visibleWidth(line), 140);
  assert.ok(plain(line).endsWith("Max  Week: 51% (2 Days, 3 Hours)  Fable: 100%  Session: abc"), plain(line));
  assert.ok(line.includes("38;2;245;184;61m51%"), "the week keeps its own color");
  assert.ok(line.includes("38;2;61;214;140m100%"), "the scope figure is colored by what it has left");
  // When the line is cut, the session id goes first, and the shorter scope figure then still fits.
  const cut = plain(modelLine(data, 88));
  assert.ok(cut.endsWith("Week: 51% (2 Days, 3 Hours)  Fable: 100%") && !cut.includes("Session:"), cut);
  // The scope figure is the last segment, so it is the first figure dropped when the line is narrower still.
  const narrow = plain(modelLine(data, 78));
  assert.ok(narrow.endsWith("Week: 51% (2 Days, 3 Hours)  …"), narrow);
  assert.ok(!narrow.includes("Fable"), narrow);
});

test("Pi's own usage entries count toward tokens, cost, and the cache rate", async () => {
  const { usageTotals } = await import("../../lib/usage.mjs");
  const totals = usageTotals([
    {
      type: "message",
      message: {
        role: "assistant",
        usage: { input: 100, output: 20, cacheRead: 900, cacheWrite: 0, cost: { total: 0.1 } },
      },
    },
    {
      type: "usage",
      kind: "cache-warming",
      usage: { input: 4000, output: 0, cacheRead: 0, cacheWrite: 4000, cost: { total: 0.5 } },
    },
  ]);
  assert.equal(totals.input, 4100);
  assert.equal(totals.cacheRead, 900);
  assert.equal(totals.cacheWrite, 4000);
  assert.equal(Number(totals.cost.toFixed(3)), 0.6);
  assert.equal(totals.cacheRate, 10, "900 of the session's 9000 prompt tokens came from cache");
});

// Hosts the real extension with stub Pi objects and reads its model line.
async function hostTheme({ oauth = false, codex = true } = {}) {
  const { default: look } = await import("../../extensions/theme.ts");
  const handlers = new Map();
  const listeners = new Map();
  // What the extension sends on the event bus, and how often it asks Pi's registry, for the cost of a render.
  const emitted = [];
  const calls = { isUsingOAuth: 0, getAll: 0, getProviderAuth: 0, historyCopies: 0 };
  const pi = {
    on: (name, fn) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    events: {
      on: (name, fn) => {
        listeners.set(name, fn);
        return () => listeners.delete(name);
      },
      emit: (name) => emitted.push(name),
    },
    registerMarkdownTransformer() {},
    getThinkingLevel: () => "off",
    getMcpServers: () => [],
  };
  look(/** @type {any} */ (pi));
  // codex says whether Pi's "OpenAI Codex (legacy)" sign-in exists, which the ChatGPT reader needs for an
  // "openai" model.
  let indicator;
  const auth = { oauth, codex };
  /** @type {any[]} */
  const entries = [];
  let editorFactory;
  const ctx = {
    mode: "tui",
    hasUI: true,
    cwd: "/tmp",
    model: { provider: "openai", id: "gpt-6.1-sol" },
    isProjectTrusted: () => false,
    sessionManager: {
      getSessionId: () => "s1",
      getEntries: () => {
        calls.historyCopies++;
        return entries.slice();
      },
      getLeafEntry: () => entries.at(-1),
      getEntry: (id) => entries.find((entry) => entry.id === id),
      getSessionName: () => undefined,
      getCwd: () => "/tmp",
    },
    modelRegistry: {
      isUsingOAuth: () => {
        calls.isUsingOAuth += 1;
        return auth.oauth;
      },
      getAll: () => {
        calls.getAll += 1;
        return auth.codex ? [{ provider: "openai-codex", id: "gpt-6.1-sol" }] : [];
      },
      getProvider: () => ({ auth: { oauth: { isSubscription: true } } }),
      getProviderAuth: async () => {
        calls.getProviderAuth += 1;
        return auth.oauth
          ? { source: "OAuth", auth: { apiKey: "t" } }
          : { source: "environment", auth: { apiKey: "k" } };
      },
    },
    ui: {
      theme: { fg: (_t, s) => s, getFgAnsi: () => "" },
      setFooter() {},
      setEditorComponent: (f) => (editorFactory = f),
      setWorkingIndicator(value) {
        indicator = value;
      },
      setWorkingMessage() {},
      notify() {},
    },
  };
  // The billing lookup the handlers start without awaiting settles through promises only (the stub registry
  // answers at once, and nothing here uses a timer or I/O). A timer runs only after every pending promise job, so
  // this short wait always sees it settled, however slow the machine.
  const fire = async (name) => {
    for (const fn of handlers.get(name) ?? []) await fn({}, ctx);
    await new Promise((r) => setTimeout(r, 5));
  };
  await fire("session_start");
  // Pi fires resources_discover once every session_start has run.
  await fire("resources_discover");
  const editor = editorFactory(
    { requestRender() {}, terminal: { rows: 40, columns: 120 } },
    { borderColor: (s) => s, selectList: {} },
    { matches: () => false },
  );
  const line = () => plain(editor.render(100).find((l) => plain(l).includes("Session:")) ?? "");
  return {
    entries,
    auth,
    fire,
    line,
    indicator: () => indicator,
    emitUsage: (v) => listeners.get(quota.USAGE_EVENT)?.(v),
    handlers,
    emitted,
    calls,
    ctx,
  };
}

test("the model line follows the selection and the version that actually answered", async (t) => {
  const h = await hostTheme();
  t.after(() => h.fire("session_shutdown"));
  const { provider, id } = h.ctx.model;
  const reply = { role: "assistant", provider, model: id, responseModel: "gpt-6.1-sol-20261101" };
  assert.match(h.line(), /^\s*gpt-6\.1-sol\s+OpenAI/);
  const { workingIndicatorFor } = await import("../../lib/provider-marks.mjs");
  assert.deepEqual(h.indicator(), workingIndicatorFor("gpt"));
  h.entries.push(
    { type: "message", id: "answer", parentId: null, message: reply },
    { type: "message", id: "result", parentId: "answer", message: { role: "toolResult" } },
  );
  await h.fire("message_end");
  const copies = h.calls.historyCopies;
  assert.match(h.line(), /gpt-6\.1-sol-20261101/);
  assert.equal(h.calls.historyCopies, copies, "rendering the selected version does not copy session history");
  h.emitUsage(snapshot({ conversation: "s1", provider, model: id, rows: [row({ usedPercent: 10 })] }));
  await h.fire("turn_end");
  assert.match(h.line(), /promax +Week: 90%/);
  h.ctx.model = { provider, id: "gpt-6-luna" };
  await h.fire("model_select");
  assert.match(h.line(), /^\s*gpt-6-luna\s+OpenAI/);
  assert.doesNotMatch(h.line(), /promax|Week:/);
  h.entries.push({ type: "model_change", id: "switch", parentId: "result", provider, modelId: id });
  h.ctx.model = { provider, id };
  await h.fire("session_tree");
  assert.match(h.line(), /^\s*gpt-6\.1-sol\s/);
  h.entries.push(
    { type: "message", id: "versioned", parentId: "switch", message: reply },
    { type: "message", id: "latest", parentId: "versioned", message: { ...reply, responseModel: undefined } },
  );
  await h.fire("message_end");
  assert.match(h.line(), /^\s*gpt-6\.1-sol\s/);
});

test("billing is checked again after each turn, so a sign-in changes api billing to subscription and a sign-out drops the figures", async () => {
  const { PI_SIGN_IN_SOURCE } = await import("../../lib/usage-readers.mjs");
  const h = await hostTheme({ oauth: false });
  assert.match(h.line(), /api billing/);
  h.auth.oauth = true; // signed in without changing the model
  await h.fire("turn_end");
  assert.match(h.line(), /subscription/);
  h.emitUsage({
    schema: quota.USAGE_SCHEMA,
    conversation: "s1",
    provider: "openai",
    model: "gpt-6.1-sol",
    generation: 1,
    status: "available",
    observedAt: Date.now(),
    plan: "pro",
    rows: [
      {
        id: "w",
        group: "ChatGPT",
        label: "Weekly",
        kind: "allowance",
        windowMinutes: 10080,
        usedPercent: 10,
        resetState: "unreported",
      },
    ],
    source: PI_SIGN_IN_SOURCE,
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.match(h.line(), /pro {2}Week: 90%/);
  h.auth.oauth = false; // signed out, and an API key remains
  await h.fire("agent_end");
  assert.match(h.line(), /api billing/, "the figures from the sign-in that went away are dropped");
  await h.fire("session_shutdown");
});

test("after a sign-out, an unavailable snapshot from this package's reader never brings subscription back, but another package's reading still counts", async () => {
  const { PI_SIGN_IN_SOURCE } = await import("../../lib/usage-readers.mjs");
  const reading = (generation, status, source) => ({
    schema: quota.USAGE_SCHEMA,
    conversation: "s1",
    provider: "openai",
    model: "gpt-6.1-sol",
    generation,
    status,
    observedAt: Date.now(),
    plan: "pro",
    rows: [
      {
        id: "w",
        group: "ChatGPT",
        label: "Weekly",
        kind: "allowance",
        windowMinutes: 10080,
        usedPercent: 10,
        resetState: "unreported",
      },
    ],
    ...(source ? { source } : {}),
  });
  const settle = () => new Promise((r) => setTimeout(r, 5));
  for (const order of ["withdrawal first", "revalidation first"]) {
    const h = await hostTheme({ oauth: true });
    await h.fire("turn_end");
    h.emitUsage(reading(1, "available", PI_SIGN_IN_SOURCE));
    await settle();
    assert.match(h.line(), /pro {2}Week: 90%/, order);
    h.auth.oauth = false; // signed out, and an API key remains
    if (order === "withdrawal first") {
      h.emitUsage(reading(2, "unavailable", PI_SIGN_IN_SOURCE));
      await settle();
      await h.fire("turn_end");
    } else {
      await h.fire("turn_end");
      h.emitUsage(reading(2, "unavailable", PI_SIGN_IN_SOURCE));
      await settle();
      await h.fire("agent_end");
    }
    assert.match(h.line(), /api billing/, order);
    await h.fire("session_shutdown");
  }
  // A provider package's own reading is not tied to Pi's sign-in, so it still counts.
  const other = await hostTheme({ oauth: false });
  other.emitUsage(reading(1, "available"));
  await settle();
  assert.match(other.line(), /pro {2}Week: 90%/);
  await other.fire("session_shutdown");
  // The withdrawal that follows a sign-out clears this package's figures at once, before any turn ends.
  const now = await hostTheme({ oauth: true });
  await now.fire("turn_end");
  now.emitUsage(reading(1, "available", PI_SIGN_IN_SOURCE));
  await settle();
  assert.match(now.line(), /pro {2}Week: 90%/);
  now.auth.oauth = false;
  now.emitUsage(reading(2, "unavailable", PI_SIGN_IN_SOURCE));
  await settle();
  assert.match(now.line(), /api billing/, "no turn has ended, and the figures are already gone");
  await now.fire("session_shutdown");
  // When the "OpenAI Codex (legacy)" sign-in goes away but the model still uses Pi's sign-in, the withdrawal
  // leaves the plain subscription label, not empty windows.
  const legacy = await hostTheme({ oauth: true });
  await legacy.fire("turn_end");
  legacy.emitUsage(reading(1, "available", PI_SIGN_IN_SOURCE));
  await settle();
  assert.match(legacy.line(), /pro {2}Week: 90%/);
  legacy.auth.codex = false;
  legacy.emitUsage(reading(2, "unavailable", PI_SIGN_IN_SOURCE));
  await settle();
  assert.match(legacy.line(), /subscription/);
  assert.doesNotMatch(legacy.line(), /Week/);
  await legacy.fire("session_shutdown");
});

test("a sign-out keeps a reading that another package sent", async () => {
  const h = await hostTheme({ oauth: true });
  await h.fire("turn_end");
  h.emitUsage({
    schema: quota.USAGE_SCHEMA,
    conversation: "s1",
    provider: "openai",
    model: "gpt-6.1-sol",
    generation: 1,
    status: "available",
    observedAt: Date.now(),
    plan: "team",
    rows: [
      {
        id: "w",
        group: "ChatGPT",
        label: "Weekly",
        kind: "allowance",
        windowMinutes: 10080,
        usedPercent: 30,
        resetState: "unreported",
      },
    ],
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.match(h.line(), /team {2}Week: 70%/);
  h.auth.oauth = false; // signed out of Pi
  await h.fire("turn_end");
  assert.match(h.line(), /team {2}Week: 70%/, "the other package's reading is not Pi's sign-in, so it stays");
  await h.fire("session_shutdown");
});

/** A reading this package took through Pi's ChatGPT sign-in, with a weekly figure. */
const signInReading = (source, generation = 1) => ({
  schema: quota.USAGE_SCHEMA,
  conversation: "s1",
  provider: "openai",
  model: "gpt-6.1-sol",
  generation,
  status: "available",
  observedAt: Date.now(),
  plan: "pro",
  rows: [
    {
      id: "w",
      group: "ChatGPT",
      label: "Weekly",
      kind: "allowance",
      windowMinutes: 10080,
      usedPercent: 10,
      resetState: "unreported",
    },
  ],
  source,
});

test("a sign-out clears this package's figures at the next redraw, before the two-second check runs", async () => {
  const { PI_SIGN_IN_SOURCE } = await import("../../lib/usage-readers.mjs");
  // Only intervals are mocked, so the two-second check never runs here while the host's short waits stay real.
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const h = await hostTheme({ oauth: true });
    await h.fire("turn_end");
    h.emitUsage(signInReading(PI_SIGN_IN_SOURCE));
    const settle = () => new Promise((r) => setTimeout(r, 5));
    await settle();
    assert.match(h.line(), /pro {2}Week: 90%/);
    // Signed out in Pi (/logout), which tells extensions nothing; Pi then redraws.
    h.auth.oauth = false;
    assert.doesNotMatch(h.line(), /Week/, "the redraw after the sign-out shows no figures");
    await settle();
    assert.match(h.line(), /api billing/, "and billing is decided again from Pi's sign-in state");
    await h.fire("session_shutdown");
  } finally {
    mock.timers.reset();
  }
});

test("the two-second check clears the figures when the sign-in state Pi has loaded changes and no redraw follows", async () => {
  const { PI_SIGN_IN_SOURCE } = await import("../../lib/usage-readers.mjs");
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const h = await hostTheme({ oauth: true });
    await h.fire("turn_end");
    h.emitUsage(signInReading(PI_SIGN_IN_SOURCE));
    const settle = () => new Promise((r) => setTimeout(r, 5));
    await settle();
    assert.match(h.line(), /pro {2}Week: 90%/);
    h.auth.oauth = false;
    const asked = h.calls.getProviderAuth;
    mock.timers.tick(2000);
    await settle();
    assert.equal(h.calls.getProviderAuth, asked + 1, "the check dropped the figures and decided billing again");
    assert.match(h.line(), /api billing/);
    await h.fire("session_shutdown");
  } finally {
    mock.timers.reset();
  }
});

test("a redraw with nothing changed costs at most one in-memory sign-in lookup, and none without this package's figures", async () => {
  const { PI_SIGN_IN_SOURCE } = await import("../../lib/usage-readers.mjs");
  const h = await hostTheme({ oauth: true });
  await h.fire("turn_end");
  const settle = () => new Promise((r) => setTimeout(r, 5));
  // No reading of this package's: the redraw asks Pi's registry nothing.
  h.line();
  await settle();
  let before = { ...h.calls };
  let sent = h.emitted.length;
  h.line();
  await settle();
  assert.deepEqual(h.calls, before, "no figures of this package's: no lookup");
  assert.equal(h.emitted.length, sent, "and no request");
  // With figures from Pi's sign-in, still signed in: one isUsingOAuth, nothing else.
  h.emitUsage(signInReading(PI_SIGN_IN_SOURCE));
  await settle();
  h.line();
  await settle();
  before = { ...h.calls };
  sent = h.emitted.length;
  h.line();
  await settle();
  assert.deepEqual(h.calls, { ...before, isUsingOAuth: before.isUsingOAuth + 1 }, "one map lookup in Pi's registry");
  assert.equal(h.emitted.length, sent);
  assert.match(h.line(), /pro {2}Week: 90%/);
  await h.fire("session_shutdown");
});

test("after a sign-out cleared the figures, signing back in asks the readers for figures again at the next redraw", async () => {
  const { PI_SIGN_IN_SOURCE, QUOTA_REQUEST } = await import("../../lib/usage-readers.mjs");
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    const h = await hostTheme({ oauth: true });
    await h.fire("turn_end");
    h.emitUsage(signInReading(PI_SIGN_IN_SOURCE));
    const settle = () => new Promise((r) => setTimeout(r, 5));
    await settle();
    h.auth.oauth = false;
    h.line();
    await settle();
    assert.match(h.line(), /api billing/);
    const requests = () => h.emitted.filter((name) => name === QUOTA_REQUEST).length;
    const before = requests();
    h.line();
    assert.equal(requests(), before, "still signed out: no request");
    h.auth.oauth = true; // signed in again (/login)
    h.line();
    await settle();
    assert.equal(requests(), before + 1, "one request for figures at the redraw after the sign-in");
    h.line();
    assert.equal(requests(), before + 1, "and only one");
    h.emitUsage(signInReading(PI_SIGN_IN_SOURCE, 2));
    await settle();
    assert.match(h.line(), /pro {2}Week: 90%/, "the reader's answer shows again");
    await h.fire("session_shutdown");
  } finally {
    mock.timers.reset();
  }
});

test("every reset reads by the time left: days and hours, then hours and minutes, then minutes", () => {
  const MINUTE = 60000;
  const resets = (resetAt, windowMinutes) =>
    format(snapshot({ rows: [row({ windowMinutes, resetAt: new Date(now + resetAt).toISOString() })] })).windows.map(
      (w) => w.reset,
    );
  // The same rule for the week and the 5-hour window: the time left decides the form, not the window's length.
  for (const windowMinutes of [10080, 300]) {
    assert.deepEqual(resets((24 * 6 + 23.5) * 60 * MINUTE, windowMinutes), ["6 Days, 23 Hours"]);
    assert.deepEqual(resets(25 * 60 * MINUTE, windowMinutes), ["1 Day, 1 Hour"]);
    assert.deepEqual(resets(24 * 60 * MINUTE, windowMinutes), ["1 Day, 0 Hours"]);
    assert.deepEqual(resets((23 * 60 + 59) * MINUTE, windowMinutes), ["23 Hours, 59 Minutes"]);
    assert.deepEqual(resets(87 * MINUTE, windowMinutes), ["1 Hour, 27 Minutes"]);
    assert.deepEqual(resets(61 * MINUTE, windowMinutes), ["1 Hour, 1 Minute"]);
    assert.deepEqual(resets(60 * MINUTE, windowMinutes), ["1 Hour, 0 Minutes"]);
    assert.deepEqual(resets(59 * MINUTE, windowMinutes), ["59 Minutes"]);
    assert.deepEqual(resets(24 * MINUTE, windowMinutes), ["24 Minutes"]);
    assert.deepEqual(resets(MINUTE, windowMinutes), ["1 Minute"]);
    // Under a minute, the figure shows with no countdown, never "0 Minutes".
    assert.deepEqual(
      format(snapshot({ rows: [row({ windowMinutes, resetAt: new Date(now + 30000).toISOString() })] })).windows,
      [{ label: windowMinutes === 300 ? "5 Hour" : "Week", remaining: 81.3 }],
    );
    // At the reset and after it, the figure no longer holds, so it is left out: never a zero or negative countdown.
    assert.deepEqual(resets(0, windowMinutes), []);
    assert.deepEqual(resets(-5 * MINUTE, windowMinutes), []);
  }
});

test("the narrow model line keeps the hours-and-minutes and minutes forms whole, or drops the segment", () => {
  const theme = { fg: (_t, s) => s };
  const data = (reset) => ({
    provider: "xai",
    modelId: "grok-4.7",
    thinking: "off",
    quota: { plan: "SuperGrok Heavy", windows: [{ label: "Week", remaining: 87, reset }] },
    theme,
  });
  for (const reset of ["23 Hours, 59 Minutes", "24 Minutes", "1 Minute"]) {
    const figure = `Week: 87% (${reset})`;
    const wide = plain(modelLine(data(reset), 80));
    assert.ok(wide.endsWith(`SuperGrok Heavy  ${figure}`), wide);
    // Too narrow for the figure: it is dropped whole and marked, never cut inside the countdown.
    const width = visibleWidth(" grok-4.7  xAI") + 2 + visibleWidth(`SuperGrok Heavy  ${figure}`) - 1;
    const narrow = plain(modelLine(data(reset), width));
    assert.ok(narrow.endsWith("SuperGrok Heavy  …"), narrow);
    assert.ok(visibleWidth(modelLine(data(reset), width)) <= width);
  }
});

test("when the model line is cut, the usage figures stay and the session id goes first", () => {
  const theme = { fg: (_t, s) => s };
  const data = {
    provider: "claude-sub",
    providerName: "Anthropic",
    modelId: "claude-opus-5-5",
    thinking: "medium",
    sessionId: "01a1bridge-0000-7000-8000-000000000015",
    quota: {
      plan: "max",
      windows: [
        { label: "Week", remaining: 51, reset: "3 Days, 10 Hours" },
        { label: "Opus", remaining: 80 },
      ],
    },
    theme,
  };
  const narrow = plain(modelLine(data, 120));
  assert.ok(narrow.includes("Week: 51% (3 Days, 10 Hours)"), narrow);
  assert.ok(!narrow.includes("Session:"), narrow);
  assert.ok(visibleWidth(modelLine(data, 120)) <= 120);
  // With room for everything, the session id follows the figures as before.
  const wide = plain(modelLine(data, 170));
  assert.ok(wide.includes("Week: 51%") && wide.endsWith("Session: 01a1bridge-0000-7000-8000-000000000015"), wide);
});

test("local billing shows the host when known and uses the model's color", async () => {
  assert.deepEqual(quota.quotaMetadata(undefined, "ollama", now, "local", "studio"), {
    local: true,
    host: "studio",
    plan: "",
    windows: [],
  });
  assert.deepEqual(quota.quotaMetadata(undefined, "ollama", now, "local"), {
    local: true,
    plan: "",
    windows: [],
  });
  assert.deepEqual(quota.quotaMetadata(undefined, "ollama", now, "local", "\u001bstudio\n"), {
    local: true,
    host: "studio",
    plan: "",
    windows: [],
  });

  // resolveBilling: snapshot and OAuth take precedence over local; otherwise local wins over API key.
  assert.equal(
    await quota.resolveBilling({
      local: true,
      getAuth: async () => ({ source: "models.json", auth: { apiKey: "local" } }),
    }),
    "local",
  );
  assert.equal(await quota.resolveBilling({ local: true, hasSnapshot: () => true }), "subscription");
  assert.equal(await quota.resolveBilling({ local: true, usingOAuth: true, subscriptionLogin: true }), "subscription");
  assert.equal(
    await quota.resolveBilling({
      local: (auth) => auth?.auth?.baseUrl === "http://127.0.0.1:8000/v1",
      getAuth: async () => ({ source: "models.json", auth: { apiKey: "local", baseUrl: "http://127.0.0.1:8000/v1" } }),
    }),
    "local",
  );

  const theme = { fg: (_t, s) => s };
  const deepseekCode = `\u001b[38;2;${DEEPSEEK_RGB[0]};${DEEPSEEK_RGB[1]};${DEEPSEEK_RGB[2]}m`;
  const localNamed = modelLine(
    {
      provider: "local-server",
      modelId: "DeepSeek-V4.1-Flash",
      thinking: "off",
      sessionId: "01a2-local",
      quota: { local: true, host: "studio", plan: "", windows: [] },
      theme,
    },
    120,
  );
  assert.ok(plain(localNamed).includes("local @ studio"), plain(localNamed));
  assert.ok(localNamed.includes(`${deepseekCode}local @ studio`), "local @ studio uses the model's company color");

  const localPlain = modelLine(
    {
      provider: "local-server",
      modelId: "DeepSeek-V4.1-Flash",
      thinking: "off",
      quota: { local: true, plan: "", windows: [] },
      theme,
    },
    100,
  );
  assert.ok(plain(localPlain).endsWith("local"), plain(localPlain));
  assert.ok(!plain(localPlain).includes("@"), plain(localPlain));
});
