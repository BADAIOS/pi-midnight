// Draws the status line, the input box and its model line, the working line, and the bar beside your own
// messages. Uses only Pi's supported extension interfaces, which AGENTS.md lists.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CustomEditor, getMarkdownTheme, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { legibleAnsi, messageSurfaceFor, surfaceFor } from "../lib/colors.mjs";
import {
  contextMeter,
  METER_EVENT,
  METER_REQUEST_EVENT,
  METER_REQUEST_SCHEMA,
  meterAnswer,
  meterDrawn,
} from "../lib/context-meter.mjs";
import { readGitStatus } from "../lib/git.mjs";
import {
  bracketRgb,
  createEditorPresence,
  footerLines,
  footerRowsWith,
  modelLine,
  plainName,
  userMessageWithBracket,
} from "../lib/layout.mjs";
import { isLocalModel, resolveLocalHost, syncLocalHost } from "../lib/local.mjs";
import { MCP_STATUS_KEY, mcpCounts, mcpStatusText } from "../lib/mcp.mjs";
import { markIdFor, workingIndicatorFor } from "../lib/provider-marks.mjs";
import { acceptSnapshot, quotaForModel, resolveBilling, USAGE_EVENT, USAGE_REQUEST_EVENT } from "../lib/quota.mjs";
import { agentDir, folderName, loadSettings, resolveLabel } from "../lib/settings.mjs";
import { findCodexProgram } from "../lib/subscription-usage-reader.mjs";
import { usageTotals } from "../lib/usage.mjs";
import { PI_SIGN_IN_SOURCE, readerFor } from "../lib/usage-readers.mjs";
import { refreshUserTheme } from "../lib/user-theme.mjs";

// Marks the editor's border lines so they can be found in its rendered output. It is a private-use
// character, which a person never types.
const BORDER_TAG = "";
const GIT_REFRESH_MS = 30_000;
/**
 * How often to check that Pi's sign-in still applies to the model. Pi sends extensions no sign-out event. The same
 * check runs at each redraw of the model line (checkSignIn), so the figures go at the redraw Pi makes after /logout;
 * this timer catches what no redraw follows: a change in the sign-in state Pi has loaded (Pi reloads it from disk only at
 * start, at a new, resumed, or forked session, and when a provider or model registers, so another Pi process's sign-out
 * shows only then), and a Codex program that left PATH. It reads only Pi's model registry.
 */
const SIGN_IN_CHECK_MS = 2_000;

type State = {
  // The status key of another package's context meter, while one is drawn; this package then draws none.
  meterKey?: string;
  ctx?: ExtensionContext;
  settings: Record<string, any>;
  totals?: { count: number; value: ReturnType<typeof usageTotals> };
  folderFor?: { cwd: string; name: string };
  git?: { cwd: string; status: any };
  gitBusy: boolean;
  /** A git read was asked for while one was running, so another runs when it ends. */
  gitAgain?: boolean;
  requestRender: () => void;
  /** Usage snapshots for the selected model, keyed by provider. */
  usage: Map<string, { generation: number; snapshot: any }>;
  /** How the current model is paid for: "api", "subscription", "local", or undefined. Undefined shows nothing. */
  billing?: { provider: string; modelId: string; value?: "api" | "subscription" | "local"; host?: string };
  /** Reverse DNS lookups by canonical IP address, cached for the session. */
  reverseDns: Map<string, Promise<string | undefined>>;
  /** Completed reverse DNS results by canonical IP address, so model switches on a known IP draw the host at once. */
  reverseDnsResolved: Map<string, string | undefined>;
  /** Optional reverse DNS override for tests. */
  lookupService?: (address: string, port: number) => Promise<{ hostname: string }>;
  mcp?: { cwd: string; text?: string };
  /** Counts billing requests, so a slower, older one never overwrites a newer answer. */
  billingRequest: number;
  /** The provider and model that the render path last started a billing request for. */
  billingPendingFor?: string;
  /**
   * Whether every extension's session_start has run in this session, which Pi's resources_discover event marks. Until
   * then a provider package may not have sent its first snapshot yet, so billing shows nothing (see refreshBilling).
   */
  settled: boolean;
  /** "provider/id" of the billed model whose sign-in readings checkSignIn dropped, so a sign-in back asks again. */
  signedOutFor?: string;
  /** The Codex program found on PATH by the last two-second check, so a redraw's sign-in check scans no folders. */
  codexProgram?: string;
  /** Whether the input box drew in the current frame, so the footer can show the model line while a dialog is open. */
  editor: ReturnType<typeof createEditorPresence>;
};

function cwdOf(ctx: ExtensionContext): string {
  return (ctx.sessionManager as any).getCwd?.() ?? ctx.cwd;
}

function folderOf(state: State, cwd: string): string {
  if (state.folderFor?.cwd !== cwd) state.folderFor = { cwd, name: folderName(cwd) };
  return state.folderFor.name;
}

/**
 * Whether you saved trust in this folder, or in one around it, with /trust. Pi's own answer for the session is not
 * enough: it also says yes for a folder that it never asked you about. It can only take trust away here.
 */
function savedTrust(ctx: ExtensionContext, folder: string): boolean {
  try {
    return ctx.isProjectTrusted() && new ProjectTrustStore(agentDir()).get(folder) === true;
  } catch {
    return false;
  }
}

async function refreshGit(state: State) {
  const ctx = state.ctx;
  if (!ctx) return;
  // The running read may have started before the branch changed, so one more read follows it.
  if (state.gitBusy) {
    state.gitAgain = true;
    return;
  }
  state.gitBusy = true;
  try {
    const cwd = cwdOf(ctx);
    const status = await readGitStatus(cwd, (folder) => savedTrust(ctx, folder));
    state.git = { cwd, status };
    state.requestRender();
  } finally {
    state.gitBusy = false;
    if (state.gitAgain) {
      state.gitAgain = false;
      void refreshGit(state);
    }
  }
}

function refreshMcp(state: State, pi: ExtensionAPI) {
  const ctx = state.ctx;
  if (!ctx) return;
  const cwd = cwdOf(ctx);
  let registered: any[] = [];
  try {
    registered = (pi as any).getMcpServers?.() ?? [];
  } catch {
    registered = [];
  }
  const text = mcpStatusText(mcpCounts({ cwd, trusted: ctx.isProjectTrusted?.() === true, registered }));
  if (state.mcp?.cwd !== cwd || state.mcp?.text !== text) {
    state.mcp = { cwd, text };
    state.requestRender();
  }
}

// Drops the reading this package took through Pi's own sign-in for a provider. A reading another package sent
// is not tied to Pi's sign-in, so it stays. Returns whether a reading was dropped.
function dropSignInReading(state: State, provider: string): boolean {
  if (state.usage.get(provider)?.snapshot?.source !== PI_SIGN_IN_SOURCE) return false;
  state.usage.delete(provider);
  return true;
}

// Whether Pi's sign-in still applies to the billed model, run at each redraw of the model line and every
// SIGN_IN_CHECK_MS. While no reading of this package's is shown and none was dropped, it costs one Map lookup. Otherwise
// it adds readerFor: Pi's isUsingOAuth, an in-memory lookup, and for an "openai" model the Codex program found by the
// last timed check (no folder scan) or, without one, Pi's list of models. No file is read and no request is made.
// After a sign-out it drops this package's reading and decides billing again; after a sign-in back it asks the readers
// for figures once.
function checkSignIn(state: State, pi: ExtensionAPI) {
  const ctx = state.ctx;
  const model = ctx?.model;
  if (!ctx || !model) return;
  const key = `${model.provider}/${model.id}`;
  const ours = state.usage.get(model.provider)?.snapshot?.source === PI_SIGN_IN_SOURCE;
  if (!ours && state.signedOutFor !== key) return;
  const reads = !!readerFor(model, ctx.modelRegistry, () => state.codexProgram);
  if (ours && reads) state.signedOutFor = undefined;
  else if (ours) {
    dropSignInReading(state, model.provider);
    state.signedOutFor = key;
    void refreshBilling(state);
    state.requestRender();
  } else if (reads) {
    state.signedOutFor = undefined;
    pi.events?.emit?.(USAGE_REQUEST_EVENT, {});
    void refreshBilling(state);
  }
}

// Discard stale figures before requesting a reading: a provider may answer synchronously.
function requestUsage(state: State, pi: ExtensionAPI) {
  state.usage = new Map();
  state.billing = undefined;
  state.signedOutFor = undefined;
  pi.events?.emit?.(USAGE_REQUEST_EVENT, {});
  void refreshBilling(state);
}

// How the billed model is paid for, from Pi's own information (see resolveBilling).
async function refreshBilling(state: State) {
  const ctx = state.ctx;
  const model = ctx?.model;
  const request = ++state.billingRequest;
  if (!ctx || !model) {
    state.billing = undefined;
    return;
  }
  const { provider, id } = model;
  const registry: any = ctx.modelRegistry;
  const usingOAuth = registry.isUsingOAuth?.(model) === true;
  // The sign-in a reading came through no longer applies to this model, so its figures no longer belong to it.
  if (!readerFor(model, registry)) dropSignInReading(state, provider);
  const localSetting = state.settings.localProviders?.[provider];
  const override = typeof localSetting === "boolean" ? localSetting : undefined;
  let resolvedBaseUrl: unknown = model.baseUrl || registry.getProvider?.(provider)?.baseUrl;
  const directLocal = isLocalModel(model, { baseUrl: resolvedBaseUrl, override });
  // At the start of a session a provider package whose session_start runs after this one's has not sent its first
  // snapshot yet, and Pi's sign-in state would read its API key as "api billing". So until a snapshot arrives or every
  // session_start has run (state.settled), billing shows nothing. A snapshot arriving decides again (see the usage
  // listener), and so does resources_discover.
  const value =
    state.settled || state.usage.has(provider)
      ? await resolveBilling({
          usingOAuth,
          subscriptionLogin: registry.getProvider?.(provider)?.auth?.oauth?.isSubscription === true,
          hasSnapshot: () => state.usage.has(provider),
          getAuth: () => registry.getProviderAuth(provider),
          local: directLocal
            ? true
            : override === false
              ? false
              : (auth) => {
                  const authUrl = auth?.auth?.baseUrl;
                  if (typeof authUrl === "string" && authUrl && isLocalModel(model, { baseUrl: authUrl, override })) {
                    resolvedBaseUrl = authUrl;
                    return true;
                  }
                  return false;
                },
        })
      : undefined;
  // Sign-in and host lookups can both finish after the user has switched models.
  const stillCurrent = () => {
    if (request !== state.billingRequest) return false;
    const selected = state.ctx?.model;
    if (selected?.provider === provider && selected.id === id) return true;
    if (state.billingPendingFor === `${provider}/${id}`) state.billingPendingFor = undefined;
    return false;
  };
  if (!stillCurrent()) return;
  if (value === "local") {
    const immediate = syncLocalHost(resolvedBaseUrl);
    if (immediate.known) {
      state.billing = { provider, modelId: id, value: "local", host: immediate.host };
      state.requestRender();
      return;
    }
    if (immediate.ip && state.reverseDnsResolved.has(immediate.ip)) {
      state.billing = { provider, modelId: id, value: "local", host: state.reverseDnsResolved.get(immediate.ip) };
      state.requestRender();
      return;
    }
    const alreadyLocal =
      state.billing?.provider === provider && state.billing?.modelId === id && state.billing?.value === "local";
    if (!alreadyLocal) {
      state.billing = { provider, modelId: id, value: "local" };
      state.requestRender();
    }
    const pending = resolveLocalHost(resolvedBaseUrl, {
      cache: state.reverseDns,
      lookupService: state.lookupService,
    });
    const cached = immediate.ip ? state.reverseDns.get(immediate.ip) : undefined;
    const host = await pending;
    if (immediate.ip && cached && state.reverseDns.get(immediate.ip) === cached) {
      state.reverseDnsResolved.set(immediate.ip, host);
    }
    if (!stillCurrent()) return;
    state.billing = { provider, modelId: id, value: "local", host };
    state.requestRender();
    return;
  }
  state.billing = { provider, modelId: id, value };
  state.requestRender();
}

// Keep Pi's spinner when the selected model has no provider mark.
function followModel(ctx: ExtensionContext | undefined, model = ctx?.model) {
  if (ctx?.mode !== "tui" || !ctx.hasUI) return;
  // A company's mark is made for a dark terminal; on a light theme a faint frame color gives way (lib/colors.mjs).
  const indicator = workingIndicatorFor(markIdFor(model?.provider, model?.id));
  const surface = surfaceFor(ctx.ui.theme);
  ctx.ui.setWorkingIndicator?.(
    indicator ? { ...indicator, frames: indicator.frames.map((f: string) => legibleAnsi(f, 3, surface)) } : indicator,
  );
  ctx.ui.setWorkingMessage?.(ctx.ui.theme.fg("muted", "Working"));
}

function quotaFor(state: State, provider: string | undefined, modelId: string | undefined) {
  const billing = state.billing;
  if (!billing || billing.provider !== provider || billing.modelId !== modelId) {
    // A sign-in change can change the model without a model_select. Decide again, once.
    const key = `${provider}/${modelId}`;
    if (provider && state.billingPendingFor !== key) {
      state.billingPendingFor = key;
      followModel(state.ctx);
      void refreshBilling(state);
    }
    return undefined;
  }
  return quotaForModel({ provider, billing: billing.value, localHost: billing.host, state: state.usage });
}

// A provider may report a specific version behind the selected model's alias.
function servedModel(ctx: ExtensionContext): string | undefined {
  const model = ctx.model;
  if (!model) return undefined;
  const session = ctx.sessionManager;
  // Follow parents only as far as the latest reply, without copying the branch on each frame.
  for (
    let entry = session.getLeafEntry?.();
    entry;
    entry = entry.parentId ? session.getEntry(entry.parentId) : undefined
  ) {
    if (entry.type === "model_change") return undefined;
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message;
    if (message.provider !== model.provider || message.model !== model.id) return undefined;
    return message.responseModel || undefined;
  }
  return undefined;
}

// The model line for the current model, or "" before a session context exists.
function modelLineFor(state: State, pi: ExtensionAPI, width: number): string {
  const ctx = state.ctx;
  if (!ctx) return "";
  const model = ctx.model;
  // A redraw never throws for the sign-in check; the two-second check tries again.
  try {
    checkSignIn(state, pi);
  } catch {
    /* the timed check runs it again */
  }
  return modelLine(
    {
      provider: model?.provider,
      providerName: model && ctx.modelRegistry?.getProviderDisplayName?.(model.provider),
      modelId: servedModel(ctx) ?? model?.id,
      thinking: pi.getThinkingLevel?.(),
      sessionId: ctx.sessionManager.getSessionId(),
      quota: model ? quotaFor(state, model.provider, model.id) : undefined,
      theme: ctx.ui.theme,
    },
    width,
  );
}

class ThemeEditor extends CustomEditor {
  private readonly lookState: State;
  private readonly piApi: ExtensionAPI;
  private contentRows = 0;

  constructor(tui: any, theme: any, keybindings: any, state: State, pi: ExtensionAPI) {
    super(tui, theme, keybindings);
    this.lookState = state;
    this.piApi = pi;
    // Pi assigns borderColor when the thinking level changes. Keep tagging whatever it assigns.
    let assigned: (text: string) => string = theme.borderColor;
    Object.defineProperty(this, "borderColor", {
      configurable: true,
      enumerable: true,
      get: () => (text: string) => `${BORDER_TAG}${assigned(text)}`,
      set: (fn: (text: string) => string) => {
        assigned = fn;
      },
    });
  }

  render(width: number): string[] {
    const lines = super.render(width);
    const borders: number[] = [];
    lines.forEach((line, i) => {
      if (line.startsWith(BORDER_TAG)) borders.push(i);
    });
    if (borders.length < 2) return lines.map((line) => line.replace(BORDER_TAG, ""));
    const [top, bottom] = borders;
    const content = lines.slice(top + 1, bottom);
    this.contentRows = content.length;
    this.lookState.editor.markDrawn();
    const meta = modelLineFor(this.lookState, this.piApi, width);
    // The borders, including any "↑ 3 more" marker on them, are drawn as blank rows.
    return ["", "", ...content, "", meta, "", ...lines.slice(bottom + 1)];
  }

  // The input box adds one row above the text and two below. Map mouse rows back to the editor's own rows.
  handleMouse(event: any): any {
    const y = event?.y;
    if (typeof y !== "number") return super.handleMouse?.(event);
    const n = this.contentRows;
    let mapped: number | undefined;
    if (y === 0) mapped = 0;
    else if (y >= 2 && y <= n + 1) mapped = y - 1;
    else if (y >= n + 5) mapped = y - 3;
    if (mapped === undefined) return undefined;
    return super.handleMouse?.({ ...event, y: mapped });
  }
}

// Another package's own "mcp" status wins. Otherwise, the line read from Pi's MCP settings is added.
function withMcp(statuses: ReadonlyMap<string, string>, text: string | undefined): ReadonlyMap<string, string> {
  if (!text || statuses.has(MCP_STATUS_KEY)) return statuses;
  return new Map([...statuses, [MCP_STATUS_KEY, text]]);
}

function sessionTitleOf(ctx: ExtensionContext, event?: { name?: unknown }): string | undefined {
  const name = event && "name" in event ? event.name : ctx.sessionManager?.getSessionName?.();
  return (typeof name === "string" && plainName(name).trim()) || undefined;
}

// Sets the terminal title to the session name, without codes the terminal obeys, when Pi exposes setTitle (TUI and RPC).
// Unnamed sessions leave Pi's usual title untouched.
function applySessionTitle(ctx: ExtensionContext, event?: { name?: unknown }) {
  if (!ctx?.hasUI || typeof ctx.ui?.setTitle !== "function") return;
  const name = sessionTitleOf(ctx, event);
  if (name) ctx.ui.setTitle(name);
}

export default function look(
  pi: ExtensionAPI,
  options?: { lookupService?: (address: string, port: number) => Promise<{ hostname: string }> },
) {
  const state: State = {
    settings: {},
    gitBusy: false,
    requestRender: () => {},
    usage: new Map(),
    reverseDns: new Map(),
    reverseDnsResolved: new Map(),
    lookupService: options?.lookupService,
    billingRequest: 0,
    settled: false,
    editor: createEditorPresence(),
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  let signInTimer: ReturnType<typeof setInterval> | undefined;
  let titleImmediate: ReturnType<typeof setImmediate> | undefined;
  let titleNeedsRecovery = false;
  let unsubscribeUsage: (() => void) | undefined;
  // Another package that draws a context meter says so on the event bus, when asked or when it loads; then this
  // package draws none of its own (lib/context-meter.mjs).
  let unsubscribeMeter: (() => void) | undefined;
  const listenForMeters = () => {
    if (unsubscribeMeter) return;
    unsubscribeMeter = pi.events?.on?.(METER_EVENT, (data: unknown) => {
      const key = meterAnswer(data);
      if (!key) return;
      state.meterKey = key;
      state.requestRender();
    });
  };
  listenForMeters();
  let warned = false;

  const remember = (_event: unknown, ctx: ExtensionContext) => {
    state.ctx = ctx;
    state.requestRender();
  };
  // A new model or branch starts from no usage reading and asks the readers for a fresh one.
  const resetUsage = (event: { model?: ExtensionContext["model"] }, ctx: ExtensionContext) => {
    state.ctx = ctx;
    followModel(ctx, event.model);
    requestUsage(state, pi);
    state.requestRender();
  };

  pi.on("session_start", (_event, ctx) => {
    state.ctx = ctx;
    state.settled = false;
    titleNeedsRecovery = false;
    applySessionTitle(ctx);
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    const loaded = loadSettings();
    state.settings = loaded.settings;
    // Refresh only the Midnight and Zenith copies setup wrote. Pi reloads the active theme when its file changes.
    try {
      refreshUserTheme(loaded.settings);
    } catch {
      // A theme file that cannot be written keeps its last colors. script/setup --check reports it.
    }
    if (loaded.problems.length && !warned) {
      warned = true;
      ctx.ui.notify(
        `theme: ${loaded.problems.join("; ")}. Using the defaults; run script/setup --reconfigure.`,
        "warning",
      );
    }
    state.totals = undefined;
    void refreshGit(state);
    listenForMeters();
    state.meterKey = undefined;
    pi.events?.emit?.(METER_REQUEST_EVENT, { schema: METER_REQUEST_SCHEMA });
    followModel(ctx);
    unsubscribeUsage?.();
    unsubscribeUsage = pi.events?.on?.(USAGE_EVENT, (data: unknown) => {
      const current = state.ctx;
      const billed = current?.model;
      if (!current || !billed) return;
      // A reading this package took through Pi's own sign-in counts only while that sign-in still applies to the
      // model. Once it stops, as after a sign-out, the snapshot that withdraws the figures clears them at once,
      // and it cannot turn the model line back to subscription.
      if ((data as any)?.source === PI_SIGN_IN_SOURCE && !readerFor(billed, current.modelRegistry)) {
        if (dropSignInReading(state, billed.provider)) {
          void refreshBilling(state);
          state.requestRender();
        }
        return;
      }
      const scope = {
        conversation: current.sessionManager.getSessionId(),
        provider: billed.provider,
        model: billed.id,
      };
      const next = acceptSnapshot(state.usage, data, scope);
      if (next === state.usage) return;
      const known = state.usage.has((data as any).provider);
      state.usage = next;
      if (!known) void refreshBilling(state);
      state.requestRender();
    });
    requestUsage(state, pi);
    refreshMcp(state, pi);
    if (timer) clearInterval(timer);
    timer = setInterval(() => {
      void refreshGit(state);
      refreshMcp(state, pi);
    }, GIT_REFRESH_MS);
    timer.unref?.();
    if (signInTimer) clearInterval(signInTimer);
    state.codexProgram = findCodexProgram();
    signInTimer = setInterval(() => {
      try {
        state.codexProgram = findCodexProgram();
        checkSignIn(state, pi);
      } catch {
        /* the next check tries again */
      }
    }, SIGN_IN_CHECK_MS);
    signInTimer.unref?.();

    ctx.ui.setFooter((tui, theme, footerData) => {
      state.requestRender = () => tui.requestRender();
      const unsubscribe = footerData.onBranchChange(() => void refreshGit(state));
      return {
        render(width: number): string[] {
          // After session_shutdown (a /reload or a session switch) the captured ctx is stale, and touching it
          // throws, so a footer still on screen for one more frame draws nothing.
          const current = state.ctx;
          if (!current) return [];
          const cwd = cwdOf(current);
          // Pi appends usage even while idle. Read one snapshot and recount only after a change.
          const entries = current.sessionManager.getEntries();
          if (state.totals?.count !== entries.length) {
            state.totals = { count: entries.length, value: usageTotals(entries) };
          }
          const statuses = footerData.getExtensionStatuses();
          const lines = footerLines(
            {
              label: resolveLabel(cwd, state.settings),
              folder: folderOf(state, cwd),
              sessionName: current.sessionManager.getSessionName?.(),
              git: state.git?.cwd === cwd ? state.git.status : undefined,
              statuses: withMcp(statuses, state.mcp?.cwd === cwd ? state.mcp.text : undefined),
              // A package's context meter keeps its own colors, which tell how full the context is.
              keepStatusColors: new Set([
                ...(state.settings.keepStatusColors ?? []),
                ...(state.meterKey ? [state.meterKey] : []),
              ]),
              totals: state.totals.value,
              theme,
              // Only while the announcing package's status is on screen; otherwise this package draws its own.
              contextMeter: meterDrawn(statuses, state.meterKey)
                ? ""
                : contextMeter(current.getContextUsage?.(), theme),
            },
            width,
          );
          // Don't render the model line twice. The footer only draws it in place of a hidden editor.
          const rows = state.editor.takeEditorOut() ? footerRowsWith(lines, modelLineFor(state, pi, width)) : lines;
          return rows.map((line) => (visibleWidth(line) > width ? truncateToWidth(line, width, "") : line));
        },
        invalidate() {},
        dispose() {
          unsubscribe();
        },
      };
    });

    ctx.ui.setEditorComponent((tui, theme, keybindings) => new ThemeEditor(tui, theme, keybindings, state, pi));
  });

  const finishTurn = (event: unknown, ctx: ExtensionContext) => {
    remember(event, ctx);
    void refreshGit(state);
    // The sign-in can change without a model selection.
    void refreshBilling(state);
  };
  pi.on("message_end", remember);
  pi.on("session_compact", remember);
  pi.on("turn_end", finishTurn);
  pi.on("agent_end", finishTurn);
  // Your own messages get a bracket: a spine of spaces in a dimmed, contrast-adjusted label color, and an arm above and below
  // that fades smoothly into the background behind the message. Inside it the message is drawn as Pi draws it, with
  // Pi's Markdown theme and the message's text color. The bracket is display only, and the message is unchanged.
  pi.registerMarkdownTransformer?.((markdown: string, info: { messageType: string; availableWidth?: number }) => {
    const ctx = state.ctx;
    const theme = ctx?.ui.theme;
    if (info.messageType !== "user" || !ctx || !theme) return markdown;
    // The label always has a color: its own, or the default amber.
    const label = resolveLabel(cwdOf(ctx), state.settings).rgb;
    if (!label) return markdown;
    return userMessageWithBracket(markdown, info.availableWidth ?? 80, {
      rgb: bracketRgb(label, theme),
      fadeTo: messageSurfaceFor(theme).rgb,
      background: theme.getBgAnsi("userMessageBg"),
      markdownTheme: getMarkdownTheme(),
      color: (text: string) => theme.fg("userMessageText", text),
    });
  });

  pi.on("model_select", resetUsage);
  pi.on("session_tree", (_event, ctx) => {
    state.totals = undefined;
    resetUsage({}, ctx);
  });
  pi.on("thinking_level_select", remember);
  pi.on("session_info_changed", (event: any, ctx: ExtensionContext) => {
    remember(event, ctx);
    titleNeedsRecovery = false;
    applySessionTitle(ctx, event);
    void refreshBilling(state);
  });
  // One-shot recovery when a delayed resources_discover handler in another extension lets Pi's
  // rebindCurrentSession() overwrite the title after the best-effort setImmediate below runs.
  pi.on("input", (_event: any, ctx: ExtensionContext) => {
    if (titleNeedsRecovery) {
      titleNeedsRecovery = false;
      applySessionTitle(ctx);
    }
    return { action: "continue" as const };
  });
  // Pi fires resources_discover once every extension's session_start has run, at startup, after /reload, and for a
  // new, resumed, or forked session. A provider package has then had its chance to send a snapshot, so billing is
  // decided from here on as usual. It reads no ctx: after a shutdown, state.ctx is undefined and nothing happens.
  pi.on("resources_discover", (event: any) => {
    if (!state.ctx) return;
    state.settled = true;
    // The blank shown until now is no decision: if the model moves before this one is made, the model line asks again.
    state.billing = undefined;
    state.billingPendingFor = undefined;
    void refreshBilling(state);
    // On startup, new, resume, and fork, Pi calls updateTerminalTitle() after extensions bind and resources_discover
    // resolves. Reload does not call updateTerminalTitle() after session_start, so it needs no second write.
    // Pi has no post-rebind extension event, so keep a best-effort one-shot setImmediate and arm a single
    // recovery on the first input in case a later extension's resources_discover outlasts that turn.
    if (event?.reason !== "reload") {
      const ctx = state.ctx;
      if (ctx.hasUI && typeof ctx.ui?.setTitle === "function" && sessionTitleOf(ctx)) {
        titleNeedsRecovery = true;
        if (titleImmediate) clearImmediate(titleImmediate);
        titleImmediate = setImmediate(() => {
          titleImmediate = undefined;
          if (state.ctx === ctx) applySessionTitle(ctx);
        });
        titleImmediate.unref?.();
      }
    }
  });
  pi.on("session_shutdown", () => {
    state.settled = false;
    state.signedOutFor = undefined;
    if (timer) clearInterval(timer);
    timer = undefined;
    if (signInTimer) clearInterval(signInTimer);
    signInTimer = undefined;
    if (titleImmediate) clearImmediate(titleImmediate);
    titleImmediate = undefined;
    titleNeedsRecovery = false;
    state.ctx = undefined;
    state.totals = undefined;
    state.git = undefined;
    state.mcp = undefined;
    state.billingRequest++;
    state.billing = undefined;
    state.billingPendingFor = undefined;
    state.usage = new Map();
    state.reverseDns.clear();
    state.reverseDnsResolved.clear();
    unsubscribeUsage?.();
    unsubscribeUsage = undefined;
    unsubscribeMeter?.();
    unsubscribeMeter = undefined;
    state.meterKey = undefined;
    state.requestRender = () => {};
  });
}
