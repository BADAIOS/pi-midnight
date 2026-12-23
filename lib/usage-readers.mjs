// The session's usage controller: it chooses which reading the model line shows and publishes it on Pi's event bus.
// The readers, the Codex program reader and the shared cache live in lib/subscription-usage-reader.mjs, the file
// other packages copy; this module re-exports them.
import { readFileSync } from "node:fs";
import { codexUsageFilePath, codexUsageRecord, writeCodexUsageFile } from "./codex-usage-file.mjs";
import { loadSettings } from "./settings.mjs";
import {
  BUSY,
  CODEX_SIGN_IN_EXPIRED,
  findCodexProgram,
  identify,
  PI_SIGN_IN_SOURCE,
  parseSnapshot,
  presentReading,
  QUOTA_EVENT,
  QUOTA_REQUEST,
  readerFor,
  SCHEMA,
  startLookup,
  TICK_MS,
  unavailable,
} from "./subscription-usage-reader.mjs";

export * from "./subscription-usage-reader.mjs";

const messages = JSON.parse(readFileSync(new URL("./messages.json", import.meta.url), "utf8"));

// ---------- The session controller

/**
 * Publishes usage for the selected model while Pi's terminal interface is open. Models without Pi's own
 * subscription login publish nothing. Every snapshot carries the conversation and model it is for.
 *
 * A provider request belongs to the account, never to a model. Switching models, or leaving the provider,
 * does not stop it, and its result still goes into the shared cache. Only an explicit cancel or session
 * shutdown stops requests in flight.
 */
export function createUsageController(pi, deps = {}) {
  const now = deps.now ?? Date.now;
  let current;
  const report = (problem) => {
    try {
      current?.ui?.notify?.(`Subscription usage: ${problem}`, "warning");
    } catch {
      /* the notice is best effort, and the read already failed */
    }
    deps.report?.(problem);
  };
  const start =
    deps.start ??
    ((reader, provider, fingerprint, ctx, model) =>
      startLookup(reader, provider, fingerprint, ctx, { ...deps, report, model }));
  let selectedReader;
  let selectedProvider;
  let generation = Date.now();
  let timer;
  const inflight = new Set();
  let pendingAuth;
  let resolving = false;
  let lastEvent = "";
  let lastValue;
  let lastFingerprint;
  let nextRefresh = 0;
  let expiredSaid = false;
  // A snapshot is stamped with the provider it was read for. If the model has moved to another provider
  // without a model_select (for example after a sign-in change), nothing is published for it.
  const publish = (value) => {
    if (!current?.model || !current.hasUI || current.mode !== "tui") return;
    if (current.model.provider !== selectedProvider) return;
    if (value.status !== "loading") lastValue = value;
    const packet = {
      ...value,
      source: PI_SIGN_IN_SOURCE,
      provider: selectedProvider,
      conversation: current.sessionManager?.getSessionId?.(),
      model: current.model.id,
      generation,
    };
    const encoded = JSON.stringify(packet);
    if (encoded === lastEvent) return;
    lastEvent = encoded;
    pi.events?.emit?.(QUOTA_EVENT, packet);
  };
  const loading = () => ({ schema: SCHEMA, provider: current?.model?.provider, status: "loading" });
  // Every sign-in check in progress, so session_shutdown can stop each one before it touches the ctx again.
  const authChecks = new Set();
  const checkSignal = () => {
    const controller = new AbortController();
    authChecks.add(controller);
    return controller;
  };
  const findProgram = deps.findProgram ?? findCodexProgram;
  // Where a ChatGPT reading is also written for programs outside Pi (lib/codex-usage-file.mjs). A test names the path,
  // or null for none; otherwise codexUsageFile in pi-midnight.json decides, read at each write.
  const usageFile = () =>
    deps.codexUsageFile !== undefined ? deps.codexUsageFile : codexUsageFilePath(loadSettings().settings);
  // The file is a copy for other programs: a fault writing it never changes what the model line shows.
  const saveChatgpt = (/** @type {any} */ checked, /** @type {any} */ identity) => {
    try {
      const path = usageFile();
      if (!path) return;
      const account = checked.accountProven === true ? identity.account : undefined;
      writeCodexUsageFile(codexUsageRecord(checked, { account }), path);
    } catch {
      /* the model line already has the reading */
    }
  };
  const readerOf = (model, registry) => readerFor(model, registry, findProgram);
  // Who asks and from which sources (identify). Its binding says whose figures they are; its source key names the
  // shared read.
  const identityFor = async (reader, ctx, signal) => {
    const identity = await identify(ctx, { signal, findProgram });
    if (!identity || identity.reader !== reader) throw new Error("No usage binding");
    return identity;
  };
  const refresh = async () => {
    const ctx = current;
    const model = ctx?.model;
    if (!ctx || !model || ctx.mode !== "tui" || !ctx.hasUI || resolving) return;
    // The model changed provider, or its sign-in stopped qualifying, without a model_select. Figures
    // already shown are withdrawn first, then the reader is chosen again for the model in use.
    const reader = readerOf(model, ctx.modelRegistry);
    if (model.provider !== selectedProvider || reader !== selectedReader) {
      withdraw();
      controller.select(ctx);
      return;
    }
    if (!reader) return;
    const startedAt = now();
    if (startedAt < nextRefresh) return;
    nextRefresh = startedAt + TICK_MS;
    const token = generation;
    resolving = true;
    let fingerprint;
    try {
      const authController = new AbortController();
      pendingAuth = authController;
      // The account binding comes first. Without it, no provider request starts.
      const identity = await identityFor(reader, ctx, authController.signal);
      fingerprint = identity.binding;
      if (pendingAuth === authController) pendingAuth = undefined;
      if (token !== generation) return;
      // After a login change, the figures on screen belong to the previous account. They go now,
      // before the new account's read finishes.
      if (lastValue && lastValue.status !== "unavailable" && lastFingerprint !== fingerprint) {
        lastFingerprint = undefined;
        publish(unavailable(model.provider, now()));
      }
      const lookup = start(reader, model.provider, identity.sourceKey, ctx, model);
      inflight.add(lookup);
      let value;
      try {
        value = await lookup.result;
      } finally {
        inflight.delete(lookup);
      }
      if (token !== generation) return;
      if (value === BUSY || value?.busy) {
        // Another session is reading. Keep the last figures only if they are this account's.
        if (!(lastValue && lastFingerprint === fingerprint)) {
          lastFingerprint = undefined;
          publish(unavailable(model.provider, now()));
        }
        return;
      }
      // Every result, a cache hit included, is checked against Pi's current login again.
      const recheck = checkSignal();
      try {
        if (!current || (await identityFor(reader, current, recheck.signal)).binding !== fingerprint) throw new Error();
      } finally {
        authChecks.delete(recheck);
      }
      if (token !== generation) return;
      // Figures for an account the sign-in proves is another are refused; unproven figures are shown.
      const checked = parseSnapshot(presentReading(identity, value, now()), model.provider, now());
      lastFingerprint = checked.status === "unavailable" ? undefined : fingerprint;
      publish(checked);
      if (reader === "chatgpt") saveChatgpt(checked, identity);
      // Said once in a Pi session, and only when no other source gave figures.
      if (checked.reason === CODEX_SIGN_IN_EXPIRED && !expiredSaid) {
        expiredSaid = true;
        current?.ui?.notify?.(messages.codexSignInExpired, "warning");
      }
    } catch {
      if (token === generation) {
        lastFingerprint = undefined;
        publish(unavailable(model.provider, now()));
      }
    } finally {
      if (token === generation) resolving = false;
    }
  };
  // Forget the selection. Reads in flight still finish into the shared cache.
  const reset = () => {
    generation += 1;
    clearInterval(timer);
    timer = undefined;
    pendingAuth?.abort();
    pendingAuth = undefined;
    for (const check of authChecks) check.abort();
    authChecks.clear();
    resolving = false;
    current = undefined;
    selectedReader = undefined;
    selectedProvider = undefined;
    lastEvent = "";
    lastValue = undefined;
    lastFingerprint = undefined;
    nextRefresh = 0;
  };
  const cancel = () => {
    for (const lookup of inflight) lookup.cancel();
    inflight.clear();
  };
  // Replaces figures already shown for the selected provider with an unavailable reading.
  const withdraw = () => {
    if (!lastValue || lastValue.status === "unavailable" || !selectedProvider) return;
    lastFingerprint = undefined;
    publish(unavailable(selectedProvider, now()));
  };
  // Shows the last figures again, but only after Pi's current login is checked against the login
  // they were read under. No provider request starts.
  const replay = () => {
    lastEvent = "";
    if (!current) return;
    if (!lastValue) return publish(loading());
    const ctx = current;
    const token = generation;
    const value = lastValue;
    const bound = lastFingerprint;
    const reader = readerOf(ctx.model, ctx.modelRegistry);
    if (value.status === "unavailable") return publish(value);
    // No reader applies any more, so the last figures are not shown again.
    if (!reader) return withdraw();
    const check = checkSignal();
    void identityFor(reader, ctx, check.signal)
      .finally(() => authChecks.delete(check))
      .then(({ binding: fingerprint }) => {
        if (token !== generation || lastValue !== value || current !== ctx) return;
        if (fingerprint !== bound) throw new Error();
        publish(value);
      })
      .catch(() => {
        if (token === generation && lastValue === value && current === ctx) {
          lastFingerprint = undefined;
          publish(unavailable(ctx.model.provider, now()));
        }
      });
  };
  const controller = {
    select(ctx) {
      const reader = ctx?.mode === "tui" && ctx.hasUI ? readerOf(ctx.model, ctx.modelRegistry) : undefined;
      if (
        reader &&
        current &&
        selectedReader === reader &&
        selectedProvider === ctx.model.provider &&
        current.sessionManager?.getSessionId?.() === ctx.sessionManager?.getSessionId?.()
      ) {
        // The provider is the same. Reads are keyed by account, so a new model needs no new read. The
        // figures show again only after the login is checked.
        current = ctx;
        replay();
        return;
      }
      reset();
      if (!reader) {
        // No reader applies, but the session goes on. Check now and then whether one applies again,
        // for example after a sign-in, without waiting for a model_select.
        if (ctx?.mode === "tui" && ctx.hasUI) {
          current = ctx;
          timer = setInterval(() => controller.check(), TICK_MS);
          timer.unref?.();
        }
        return;
      }
      current = ctx;
      selectedReader = reader;
      selectedProvider = ctx.model.provider;
      publish(loading());
      void refresh();
      timer = setInterval(() => void refresh(), TICK_MS);
      timer.unref?.();
    },
    /** Starts collection when a reader applies again to the session's model. */
    check() {
      if (!selectedReader && current && readerOf(current.model, current.modelRegistry)) controller.select(current);
    },
    refresh,
    replay,
    /** Stops reads in flight. */
    cancel,
    inflight: () => inflight.size,
    dispose() {
      cancel();
      reset();
    },
  };
  return controller;
}

export function installUsageReaders(pi, deps = {}) {
  const controller = createUsageController(pi, deps);
  for (const event of ["session_start", "model_select", "session_tree"])
    pi.on(event, (_event, ctx) => controller.select(ctx));
  const unsubscribe = pi.events?.on?.(QUOTA_REQUEST, () => controller.replay());
  pi.on("session_shutdown", () => {
    controller.dispose();
    unsubscribe?.();
  });
  return controller;
}
