// What the model line shows about billing. It shows "api billing" for a model Pi pays for with an API key.
// For a subscription, it shows the plan, the allowance left in each window, and the allowance left in each
// model's own bucket that the snapshot reports. This module only formats.
// The numbers come from usage snapshots that readers publish on the "subscription-usage" event. The
// readers are this package's ChatGPT and Grok readers, and any provider package that bills by subscription.
// Which window a row belongs to comes from the snapshot, never from the time until reset.

export const USAGE_EVENT = "subscription-usage";
export const USAGE_REQUEST_EVENT = "subscription-usage-request";
export const USAGE_SCHEMA = "subscription-usage.v1";

const clean = (value) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .trim()
        .slice(0, 128)
    : "";

// The same rule for every provider: an allowance row's length in minutes decides its window.
function windowFor(row) {
  if (row?.kind !== "allowance") return undefined;
  if (row.windowMinutes === 300) return "5 Hour";
  if (row.windowMinutes === 10080) return "Week";
  // Other lengths, and a row without windowMinutes, do not become windows.
  return undefined;
}

// A row's scope names one model's own bucket, such as "Fable". It is a label on the model line, so it is
// cleaned like other snapshot text and kept short. A row whose scope cleans to nothing has no scope.
const SCOPE_MAX_LENGTH = 24;
const scopeOf = (row) => [...clean(row.scope)].slice(0, SCOPE_MAX_LENGTH).join("").trim();

// One figure from the rows that count for it: the row with the least allowance left, with that row's reset when
// it is known and still ahead. Undefined when no row has a figure, or when the chosen row's window has already
// reset, so its figure no longer holds.
function figure(label, rows, now) {
  const applicable = rows.filter(
    (row) =>
      typeof row.usedPercent === "number" &&
      Number.isFinite(row.usedPercent) &&
      row.usedPercent >= 0 &&
      row.usedPercent <= 100,
  );
  // Highest usage is the lowest remaining allowance. Keep the same row's reset.
  const selected = applicable.reduce(
    (lowest, row) => (!lowest || row.usedPercent > lowest.usedPercent ? row : lowest),
    undefined,
  );
  if (!selected) return undefined;
  const resetAt =
    selected.resetState === "known" && typeof selected.resetAt === "string" ? Date.parse(selected.resetAt) : NaN;
  if (Number.isFinite(resetAt) && resetAt <= now) return undefined;
  const remaining = 100 - selected.usedPercent;
  const reset = Number.isFinite(resetAt) ? untilReset(resetAt - now) : undefined;
  return reset ? { label, remaining, reset } : { label, remaining };
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

/**
 * The time left until a reset, by the time left whatever the window's length: a day or more reads as days and
 * hours (2 Days, 3 Hours), under a day as hours and minutes (3 Hours, 12 Minutes), and under an hour as minutes
 * (24 Minutes). Undefined under a minute, so the figure shows without a countdown rather than "0 Minutes".
 */
function untilReset(milliseconds) {
  const minutes = Math.floor(milliseconds / 60000);
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${plural(Math.floor(hours / 24), "Day")}, ${plural(hours % 24, "Hour")}`;
  if (hours >= 1) return `${plural(hours, "Hour")}, ${plural(minutes % 60, "Minute")}`;
  if (minutes >= 1) return plural(minutes, "Minute");
  return undefined;
}

/**
 * The categories the model line draws for the model in use. billing is "api" when Pi pays for the model with an
 * API key, "local" when the model runs on a local, LAN, or tailnet server, otherwise "subscription". Returns
 * undefined when there is nothing to show.
 *
 * A category (the 5-hour window, the week, a model's own bucket) is drawn only when the snapshot reports it with a
 * figure that holds now. A category the plan does not have, one with no figure, one whose window has reset since
 * the reading, and every category of a stale, unavailable, or loading snapshot is left out, so nothing reads blank.
 * When no category is left, the plan name shows alone, or "subscription" when the snapshot names no plan.
 * @param {any} snapshot
 * @param {string} provider
 * @param {number} [now]
 * @param {string} [billing]
 * @param {string | undefined} [localHost]
 */
export function quotaMetadata(snapshot, provider, now = Date.now(), billing = "subscription", localHost = undefined) {
  if (typeof provider !== "string" || !provider) return undefined;
  if (billing === "api") return { apiBilling: true, plan: "", windows: [] };
  if (billing === "local") {
    const host = clean(localHost);
    return { local: true, ...(host ? { host } : {}), plan: "", windows: [] };
  }
  // A stale reading, or one older than five minutes, keeps its plan name but none of its figures.
  const read = snapshot?.provider === provider && ["available", "stale"].includes(snapshot.status);
  const plan = read ? clean(snapshot.plan) : "";
  const usable =
    read &&
    snapshot.status === "available" &&
    Array.isArray(snapshot.rows) &&
    Number.isFinite(snapshot.observedAt) &&
    now - snapshot.observedAt < 300000;
  // A snapshot that names the quota group of the model in use counts only that group's rows. A row that lists the
  // models it applies to counts only for those models.
  const group = clean(snapshot?.selectedQuotaGroup);
  const model = typeof snapshot?.model === "string" ? snapshot.model : "";
  const rows = usable
    ? snapshot.rows.filter(
        (row) =>
          row &&
          typeof row === "object" &&
          !Array.isArray(row) &&
          (!group || row.group === group) &&
          (!Array.isArray(row.models) || row.models.includes(model)) &&
          windowFor(row),
      )
    : [];
  // Rows without a scope make the window figures, in a fixed order. Each scope adds one figure after them, from its
  // own rows only, so a model's own bucket never changes the window figures. A scope figure shows its percentage
  // with no countdown because its reset can differ from the week's. figure() still expires it by
  // its own resetAt, so once that has passed the figure is left out until a newer snapshot arrives.
  const shared = rows.filter((row) => !scopeOf(row));
  const scopes = [...new Set(rows.map(scopeOf).filter(Boolean))];
  const windows = [
    ...["5 Hour", "Week"].map((label) =>
      figure(
        label,
        shared.filter((row) => windowFor(row) === label),
        now,
      ),
    ),
    ...scopes.map((label) => {
      const own = figure(
        label,
        rows.filter((row) => scopeOf(row) === label),
        now,
      );
      return own && { label: own.label, remaining: own.remaining };
    }),
  ].filter(Boolean);
  if (!windows.length && !plan) return { subscription: true, plan: "", windows: [] };
  return { plan, windows };
}

/**
 * Keeps the newest snapshot per provider. An older generation is ignored. A newer one replaces what is
 * shown, even a stale or unavailable one, so a failed refresh never leaves old figures looking current.
 * While a read is only busy, the readers keep the last good figures themselves.
 * `state` is a Map of provider to { generation, snapshot }. `scope`, when given, is { conversation,
 * provider, model }, and a snapshot for another conversation or model is ignored. Returns the same map
 * when nothing changed.
 */
export function acceptSnapshot(state, value, scope) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return state;
  if (value.schema !== USAGE_SCHEMA || typeof value.provider !== "string" || !value.provider) return state;
  // Only a reading for this conversation and the model in use counts.
  if (
    scope &&
    (value.conversation !== scope.conversation || value.provider !== scope.provider || value.model !== scope.model)
  )
    return state;
  if (!Number.isFinite(value.generation)) return state;
  const previous = state.get(value.provider);
  if (previous && value.generation < previous.generation) return state;
  const next = new Map(state);
  next.set(value.provider, { generation: value.generation, snapshot: value });
  return next;
}

/** What the display reads. An available snapshot counts as just observed. Its sender marks it stale when it is. */
export function displaySnapshot(state, provider, now = Date.now()) {
  const snapshot = state.get(provider)?.snapshot;
  return snapshot?.status === "available" ? { ...snapshot, observedAt: now } : snapshot;
}

/**
 * How Pi pays for the model, from Pi's own information only:
 *   "subscription"  a Pi sign-in the provider marks as a subscription, or a provider that publishes usage.
 *   "local"         a zero-cost model at a local, private LAN, or tailnet endpoint, or a provider marked local.
 *   "api"           an API key Pi sends, or a sign-in that is not a subscription, such as prepaid credits.
 *   undefined       not known yet, because Pi's sign-in state has not loaded. Nothing shows.
 * hasSnapshot is checked again after getAuth resolves, so a usage reading that arrived meanwhile wins.
 *
 * @param {{
 *   usingOAuth?: boolean,
 *   subscriptionLogin?: boolean,
 *   hasSnapshot?: () => boolean,
 *   getAuth?: () => Promise<any>,
 *   local?: boolean | ((auth: any) => boolean),
 * }} [options]
 */
export async function resolveBilling({
  usingOAuth = false,
  subscriptionLogin = false,
  hasSnapshot = () => false,
  getAuth = async () => undefined,
  local = false,
} = {}) {
  if (hasSnapshot()) return "subscription";
  if (usingOAuth) return subscriptionLogin ? "subscription" : "api";
  if (local === true) return "local";
  let auth;
  try {
    auth = await getAuth();
  } catch {
    auth = undefined;
  }
  if (hasSnapshot()) return "subscription";
  if (typeof local === "function" && local(auth)) return "local";
  if (auth && auth.source !== "OAuth" && auth.auth?.apiKey) return "api";
  return undefined;
}

/**
 * What the model line shows for this provider, or undefined. A subscription with no reading shows the
 * plain "subscription" label, as does a reading with no figures and no plan name.
 * @param {{ provider?: string, billing?: string, localHost?: string, state: Map<string, any>, now?: number }} options
 */
export function quotaForModel({ provider, billing, localHost = undefined, state, now = Date.now() }) {
  if (!provider || !billing) return undefined;
  if (billing === "subscription" && !state.has(provider)) return { subscription: true, plan: "", windows: [] };
  return quotaMetadata(displaySnapshot(state, provider, now), provider, now, billing, localHost);
}
