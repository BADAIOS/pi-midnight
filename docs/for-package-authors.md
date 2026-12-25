# For package authors

Reference for packages that send data to pi-midnight on Pi's event bus, `pi.events`, and for packages that draw their own cards. Every event below is optional. pi-midnight works without any of them.

## Activity colors

Each kind of activity has its own label color, so a glance at the screen shows what is happening. A theme names the colors in its `vars`, keyed `activity.<name>`. For a package's own display, `<name>` is the package's npm name. Pi accepts any name in a theme's `vars` and rejects unknown names under `colors`, so the colors live in `vars`.

The Midnight theme names these built-in activity colors:

| Var | Color | Activity |
|---|---|---|
| `activity.files` | `#4FC3F7` | Read, write, edit, search, find, and list cards |
| `activity.skill` | `#FF6A2B` | A skill: the model reads a `SKILL.md`, or you run `/skill:name` |
| `activity.tool` | `#B9C0C9` | Every other tool's card |

Two activity keys follow `label`, the label color you choose with `label.color` in `pi-midnight.json`. Both themes adjust that color for contrast just as the status line does.

| Var | Color | Activity |
|---|---|---|
| `activity.header` | `label` | Headers that opt in to the label color |
| `activity.todo-list` | `label` | A to-do list label. The theme does not draw the list. |

For a header that should follow the label color, use `activityColor(theme, packageName) ?? activityColor(theme, "header")`. This checks your package's own color first, so an explicit override wins. If neither key exists, use your usual readable color. For other cards, read just your package's key.

A package's own color goes in `activityColors` in `pi-midnight.json`, a map from package name to color:

```json
"activityColors": { "your-package-name": "#168A7A" }
```

Setup adds those colors to `vars` in `themes/Midnight.json` and `themes/Zenith.json` under Pi's agent folder. It tells Pi to use those files instead of the copies in the package.

Your package reads only the active theme. If it has no color for your package, as with Pi's built-in `dark` and `light`, use your own color with `labelColor` from [Shared card colors](#shared-card-colors).

### Read your color

Copy this function into your package. It depends on nothing but Node and Pi's `@earendil-works/pi-tui`, so your package does not depend on pi-midnight, and pi-midnight does not depend on yours.

```js
import { readFileSync, statSync } from "node:fs";
import { parseColor } from "@earendil-works/pi-tui";

// Theme file path → its vars and the file's modification time when they were read.
const activityCache = new Map();

// The active theme's color for an activity, from vars["activity.<key>"] in the theme's file, or undefined.
// Pi passes renderers a theme object that stays the same across theme changes, so the cache is keyed by the
// theme file's path and read again when that file changes. A built-in theme has no file and gives undefined.
export function activityColor(theme, key) {
  const path = theme?.sourcePath;
  if (!path) return undefined;
  let mtime = -1;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {}
  let entry = activityCache.get(path);
  if (!entry || entry.mtime !== mtime) {
    let vars = {};
    try {
      vars = JSON.parse(readFileSync(path, "utf8")).vars ?? {};
    } catch {}
    entry = { mtime, vars };
    activityCache.set(path, entry);
  }
  let value = entry.vars[`activity.${key}`];
  // A value may name another var, as anywhere in a theme.
  for (let i = 0; i < 8 && typeof value === "string" && Object.hasOwn(entry.vars, value); i++) value = entry.vars[value];
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  try {
    return parseColor(value) ?? undefined;
  } catch {
    return undefined;
  }
}
```

Color your card's label with it and `labelColor`, so the card keeps your color under every theme:

```js
import { labelColor } from "./card-colors.mjs";

const OWN_COLOR = "#168A7A"; // your package's own color, the one you would ask the theme to name

function label(theme, text) {
  const color = labelColor(theme, OWN_COLOR, activityColor(theme, "your-package-name"));
  return color ? theme.style(text, { fg: color, bold: true }) : theme.fg("accent", theme.bold(text));
}
```

Test both paths: a theme file you write to a temporary folder that names your var, and Pi's built-in `dark` and `light` themes, which give your own color made readable. Pi sets `sourcePath` on a theme loaded from a file. Keep a test that checks this, so a Pi change that removes it shows up as a failing test, not as a quiet return to your own color.

## Chat displays

Choose a display that fits what happened:

- **An info strip** for one fact or confirmation. Draw one row, with no frame.
- **An action card** for a returned tool call, a question, or a result. Put lists, tables, and other multi-line information in an expandable card. Warnings and errors keep their yellow and red card styles.
- **An execution panel** for work that is still running, such as a shell command, a background job, a delegated agent, or a review. It updates while the work runs.

Draw your own display with Pi's interfaces (`registerToolRenderer` with `renderShell: "self"`, `registerMessageRenderer`, or `registerEntryRenderer`) and the active theme. An info strip needs no Midnight-specific API or wrapper.

### Info strip

Draw the strip on the theme's `toolPendingBg`, the same background as a foreground command box (`#131114` under Midnight). Start with `i`, then the package name in its [activity color](#activity-colors), then the message in the theme's `text` color. Use the active theme's colors on stock Pi as well as Midnight. Check the strip on dark and light backgrounds. Do not send it as a plain `ctx.ui.notify` info line.

### One frame

To draw your own frame, set `renderShell: "self"` on your tool. Otherwise pi-midnight draws a card around its output. Pi's own file tools (`read`, `write`, `edit`, `grep`, `find`, and `ls`) get pi-midnight's card even if they set that flag, unless `keepToolDisplays` names them.

Pi runs the call renderer and then the result renderer on each update. They share `ctx.state` and Pi stacks their output. Draw the call until the result arrives. Then return `[]` from the call renderer and draw only the result, so one frame shows at a time.

### Action card

```
╭─READ: ───────────────────────────────────────────╮
│ ✓ Read setup.md ▸                                │
│ docs/setup.md · Returned · Details               │
╰──────────────────────────────────────────────────╯
```

| Part | How it looks |
|---|---|
| Margin | `outputPad` spaces on each side, at most `floor((width - 10) / 2)`. Below 12 columns, draw the same rows unframed. |
| Frame | `╭ ╮ ╰ ╯ │ ─` in the color `frameToken(theme)` returns from [Shared card colors](#shared-card-colors): the theme's `borderMuted` token (`#2A2F37` under Midnight), or `muted` on a light theme where `borderMuted` is too faint. One space inside each side. |
| Label | `NAME:` in capitals, bold, in your activity color (see [Activity colors](#activity-colors)), right after `╭─` in the top border. When the border is too short for the label and four more columns, it starts with `╭` alone. |
| Title row | A sign, a space, the title in bold in the theme's `textStrong` var or `text` token, then `▸` while closed or `▾` while open, in `muted`. Cut the title, never the sign, to fit. |
| Sign | `●` in the theme's `textStrong` var or `text` token while waiting or running, `✓` in `success` when it returned, `!` in `warning` when the result is partial or cut short, `×` in `error` when it failed. Under Midnight the latter three are `#3DD68C`, `#F5B83D`, and `#FF0033`. All bold. |
| Detail row | `muted`: what it acted on, then its status (`Waiting`, `Running`, `Returned`, `Empty`, `Partial`, `Truncated`, or `Error`), then `Details`, separated by ` · `. |
| Open | A `muted` rule across the inside, then the full details. Closed is the default. A left click, or Pi's expand key (Ctrl+O), toggles it. Wrap the card in pi-tui's `MouseRegion` for the click. |

A card scrolls with the conversation. Draw its frame with `frameToken(theme)`, which returns `borderMuted` on a dark theme. Warning and error cards keep their own colored strokes.

A prompt panel stays beside the input box. Examples include a list of running agents, a to-do list and a question awaiting an answer. Draw its frame in `muted` (`#6B7480` under Midnight) to distinguish it from the cards. If it becomes a card when finished, switch to the card frame.

### Execution panel

An execution panel scrolls with the conversation. pi-midnight uses this layout for command boxes. This example shows one frame of Pi's spinner for a model with no matching mark.

```
▌ ⠋  REVIEW: Reviewer · example-model             10:42 AM · running 12.0s
▌    $ review the diff on branch main
```

Every row of the panel is exactly the available width, on the theme's `toolPendingBg` background (`#131114` under Midnight).

| Part | How it looks |
|---|---|
| Margin | `outputPad` spaces on each side, at most `floor((width - 4) / 2)`, on the panel background. |
| Edge bar | `▌` and a space at the start of every row, in the panel's status color. |
| Status color | Use the theme's `textStrong` var or `text` token while starting or running. Use `success` on completion and `error` on failure or cancellation. A canceled run appends `stopped` after the available timing details. While background work runs, use the theme's `blue` var (`#4FC3F7` in Midnight and `#095CA3` in Zenith). Fall back to the `accent` token if that variable is absent. When the work ends, use `success` or `error`, or `muted` if the outcome is unknown. |
| First row, left | Reserve three columns for the mark. `markAt()` already fills all three, so put the tag immediately after it. For a one-column status sign, add two spaces after the sign. Draw the title in bold in the status color. |
| First row, right | Aligned to the right edge, in the `toolOutput` token: the start time, then the state. |
| Start time | US English, hour and minutes, such as `10:42 AM`. |
| State | `starting`, `running 12.0s`, `running in background 1m 5s`, `finished in background · 2m 3s · exit 0`, or the time it took and how it ended. |
| Narrow width | The title is truncated to make room for the time. If fewer than 12 columns remain for the title, or fewer than its full width when it is shorter than 12 columns, the time moves to its own row, indented three columns. |
| Tag | `NAME:` in capitals, bold, in your activity color, then a space, at the start of the title, so a glance shows which package's work it is. pi-midnight's own command boxes are Pi's shell and carry no tag. |
| Mark | Running model work, such as a delegated agent or a review run, shows the animated mark of the company that makes the model, from [Shared marks](#shared-marks): `markAt(markIdFor(provider, model), Date.now())`. Other running work shows `●`. When it ends: `✓` finished, `✗` failed, `↗` moved to or started in the background. Background work that ended shows `✓`, `✗`, or `?` for an unknown outcome. |
| Second row | After the edge bar and its space, indent three more spaces to line up with the tag. Show the command in `muted`, starting with `$ ` and the first line. When expanded, wrap the full command. |
| Background tag | For a background job, show three spaces and `→ background job ` followed by the first 8 characters of its id. Keep the running color (`blue` var or `accent` token) for this tag even when the edge bar changes color. |
| Closed | Those rows, plus the first error line of failed work in `error`. Closed is the default. |
| Open | Rows in `toolOutput` for where it ran and when (`started 10:42:07 AM · took 12.0s · exit 0`), error lines in `error`, an empty row, then the output in `toolOutput`. |
| Durations | Under a minute, seconds with one decimal (`12.0s`). Under an hour, `1m 5s`. Longer, `1h 2m 5s`. |
| Cut rows | Cut each row to the width with `…`. Reset only bold, italic, underline, and color inside a row, never the background, so the panel color runs to the edge. |

How a panel updates:

- While it runs, redraw it once a second, so the time stays current. A row with an animated mark redraws every `MARK_REDRAW_MS` (80 ms), so the mark moves.
- Work moved to the background keeps redrawing once a second until its end arrives. For shell jobs that is the `shell-job-end` event, described under [Command titles and background jobs](#command-titles-and-background-jobs).
- Background work's panel that has not been drawn for 10 seconds in a row has left the chat, so stop its timer. Start it again when the panel is drawn again. Pi draws every row of the chat, including rows scrolled out of view, so scrolling alone does not stop it.
- When the final result arrives, stop the running timer.
- Stop every timer at `session_shutdown`.

## Shared marks

If you redistribute the shared marks, card colors or subscription usage reader, include the copyright and permission notice from the [MIT license](../LICENSE) with your copy.

Pi's working line shows an animated mark for the company that makes the model. Use the same mark beside each background or delegated agent that runs one of its models.

The marks live in one file, `lib/provider-marks.mjs`. It depends on nothing. `lib/provider-marks.json` records its version and sha256:

```json
{ "file": "provider-marks.mjs", "version": "1.2.1", "sha256": "<the file's sha256>" }
```

To show marks in your package:

1. Copy both files into your package unchanged.
2. Add a test that computes the copy's sha256 and compares it with the recorded `sha256`, so an edited copy fails. `script/marks-digest` here prints the version and digest.
3. Update both files together when a new version comes out here. Never edit the copy. A change goes into this repository first.

What the file exports:

| Export | What it is |
|---|---|
| `markIdFor(provider, model)` | The mark for a model: `claude`, `gpt`, `grok`, `deepseek`, `meta`, `gemini`, `kimi`, `qwen`, `openbmb`, `glm`, or `undefined` for none. See the rules below. |
| `companyName(providerId, modelName, registeredName)` | The company's name, chosen by the same rules as the mark. A Claude model on another company's subscription still shows Anthropic. If no company matches, the function returns `registeredName` or, if that is blank, the provider id. |
| `markAt(id, now)` | The mark's colored frame at `now` milliseconds, padded with spaces to `MARK_SLOT` columns. For `undefined`, Pi's braille spinner. |
| `MARK_SLOT` | `3`. Every mark takes this many columns, so the text after it lines up. |
| `MARK_REDRAW_MS` | `80`. Redraw a row with a running mark this often, so the mark moves. |
| `markRgb(id)` | The mark's main color as `"r;g;b"`, for a panel's edge bar. For `undefined`, the spinner's amber. |
| `workingIndicatorFor(id)` | `{ frames, intervalMs }` for `ctx.ui.setWorkingIndicator`, or `undefined` for none, which leaves Pi's spinner. |
| `PI_SPINNER_FRAMES`, `PI_SPINNER_MS` | Pi's own spinner, for a provider with no mark. |
| `MARK_IDS`, `rawFrames(id)`, `baseColors(id)`, `GLOW_RANGE` | The marks' ids, glyphs, colors, and glow range, for tests. |

How `markIdFor` chooses:

1. **The model name first.** For a recognizable family such as `claude`, `gpt`, or `gemini`, `markIdFor` chooses that company's mark even through a local runner or subscription bridge.
2. **Then the provider.** A name that names no company, such as a new model's, gets its provider's company mark. A provider id counts when it starts with the company's id (`anthropic`, `openai`, `xai`, `google`, `meta`) or contains the company's or its models' name anywhere (`my-claude-bridge` shows the Claude mark, `my-codex-proxy` the GPT mark). The short ids `xai`, `meta`, and `zai` count only at the start, and `glm`, `z-ai`, and `z.ai` count only as a separate part of the id, such as `local-glm` or `team-z-ai`. Local runners such as `ollama` and `llama.cpp` do not count as Llama.
3. **Otherwise none.** A model and provider that name no company get no mark, and the display shows Pi's spinner. A mark is never guessed.

Show a mark only for work a model does. Work no model does, such as a shell command, keeps its status sign.

## Shared card colors

The colors every package's cards share live in one file, `lib/card-colors.mjs`, and `lib/card-colors.json` records its version and sha256. It depends only on Node and Pi's `@earendil-works/pi-tui`. Vendor it the way you vendor the shared marks: copy both files unchanged, test the copy's sha256 against the record, and update both together. `script/marks-digest` prints the version and digest of each shared file.

| Export | What it is |
|---|---|
| `frameToken(theme)` | The theme token for a card's frame. It is `borderMuted`, except on a light theme (`theme.appearance` is `light`) where `borderMuted` has under 3:1 contrast against white. There it is `muted`. A dark theme always gets `borderMuted`. |
| `FRAME_CONTRAST` | `3`, the contrast the frame needs against white on a light theme. |
| `labelColor(theme, own, themed, light)` | A label's color as a pi-tui color. It is `themed`, the theme's color for your package from `activityColor`, when the theme names one. On a light theme it is `light`, your package's color for light themes as `#RRGGBB`, when you pass one with 4.5:1 contrast against white. Otherwise it is `own`, your package's color as `#RRGGBB`, passed through `readableShade` against `themeBackground(theme)`. It is `undefined` when `own` is not a six-digit hex color and neither of the others applies. |
| `readableShade(rgb, background, min)` | `rgb` unchanged when it has `min` contrast with `background` (default `LABEL_CONTRAST`). Otherwise, the nearest shade of the same hue and saturation that has it: darker on a light background, lighter on a dark one. Colors are `[r, g, b]`. |
| `themeBackground(theme)` | What a theme's cards are checked against: white for a light theme, black for any other. |
| `LABEL_CONTRAST` | `4.5`, WCAG's contrast for text, which a label needs against the theme's background. |
| `contrastRatio(a, b)` | The WCAG contrast ratio of two `[r, g, b]` colors, from 1 to 21. |

Draw the frame with `theme.fg(frameToken(theme), text)`. Under Pi's light theme, `borderMuted` is about 2.6:1 against white, so cards there take `muted`.

A label keeps its package's color family on every theme. A color that already has 4.5:1 against the theme's background is unchanged. Any other color moves to the nearest shade of its hue that has it: darker on a light theme, lighter on a dark one. pi-midnight's own colors all have 4.5:1 against black, so on a dark theme they are unchanged. Under Pi's light theme, pi-midnight's READ is `#087EB3`, SKILL `#D84000`, and TOOL `#6A7889`. A theme that names your color in its `vars` gets exactly that color.

When the darker shade of your color reads as a different color, name your own color for light themes as `light`, the fourth argument of `labelColor`. A light theme then shows that color when it has 4.5:1 contrast against white, and the darker shade otherwise. A dark theme never uses it. A package whose own color is white can pass black, `#000000`, because the darker shade of white is a gray.

## Shared subscription usage reader

Use the same reader as pi-midnight to check Grok and ChatGPT subscription usage. The reader is one file, `lib/subscription-usage-reader.mjs`, which imports only Node. `lib/subscription-usage-reader.json` records its version and sha256. Vendor it the way you vendor the shared marks: copy both files unchanged, test the copy's sha256 against the record, and update both together.

Copies that share the cache and lock folders share one reading per set of sources every five minutes. Both folders are named `subscription-usage`. The cache lives under `$XDG_CACHE_HOME` if it is absolute, otherwise under `~/.cache`. Locks live under `$XDG_STATE_HOME` if it is absolute, otherwise under `~/.local/state`.

Separate caches give separate readings. Separate lock folders allow duplicate reads. No one package owns these folders. The reader uses regular files only. Files are private to the user (`0600` in `0700` folders).

### How a reading is bound

`identify(ctx)` reads who is asking and from which sources: `ctx.model`, then for ChatGPT the Codex program on `PATH` and Pi's "OpenAI Codex" sign-in, and last the model's own sign-in token and the ChatGPT account it names. It reads them in two passes, each with the requesting sign-in last, and uses them only when both passes give the same binding: the reader, the provider, the account the sign-in's token names (or the token when it names no account), and the source key.

Comparing the two passes detects only a difference between their bindings. A token refreshed for the same named account gives the same binding, so callers must not rely on the check to detect token rotation. An input change that affects the binding shows in both bindings when it happens before that input's first-pass read and stays in place. A change after an input's second-pass read, or a change that reverts between its two reads, is not seen unless a pass's final check catches it.

After each pass's last lookup, `identify` requires the same `modelRegistry`, provider, model, and, for ChatGPT, Codex path, still on the same reader's sign-in. Every check below uses what `identify` returns.

- **Source key.** What a collection reads, and so its cache record and lock: the xAI token for Grok, or the Codex program's path and the account from Pi's OpenAI Codex sign-in for ChatGPT. Both of Pi's ChatGPT sign-ins of one account share it.
- **Binding.** Whose reading it is: the reader, the provider, the account the sign-in's token names (or the token), and the source key. `readUsage` checks the binding again after the read. If it changed, the result has `status: "unavailable"`.
- **Sign-in problems.** When the Codex program's ChatGPT sign-in does not work and no other source gives figures, the result's `reason` is the exported `CODEX_SIGN_IN_EXPIRED` or `CODEX_SIGN_IN_MISSING`.
- **Collection.** The reader uses the Codex program's figures if it reports an account and Pi's OpenAI Codex sign-in does not contradict it. Otherwise the reader tries Pi's OpenAI Codex sign-in for the same source key. If that fails, it can still use the program's figures without proof of the account.
- **Proof.** `accountProof` compares the account a reading came from with the account the caller's token names: `proven` when they match, `refused` when both are known and differ, `unproven` otherwise. A Grok reading is always proven. `presentReading` turns a refused reading into an unavailable one.
- **Codex helper.** The helper is `codex app-server`. It runs in the folder `/` with only the absolute entries of `PATH`, so the current folder chooses nothing that it starts. A `/bin/sh` keeper leads the helper's process group. Only the keeper signals that group. Once the reading has an outcome, the reader requests shutdown through the keeper's control pipe. The keeper sends SIGTERM to its group. The reader closes the pipe when the keeper reports that the helper exited or after `KILL_GRACE_MS`, whichever comes first. Closing the pipe tells the keeper to send SIGKILL to its group, including itself.

  `CODEX_PROGRAM_TIMEOUT_MS` (10,000 ms) plus `KILL_GRACE_MS` (1,000 ms) is the nominal deadline for closing the pipe. It does not bound the helper's lifetime. The reading settles when the reader sees the keeper exit or `KILL_GRACE_MS` after pipe closure. The keeper may not yet have sent SIGKILL, and sending it does not confirm that the processes stopped. The helper's exit counts as no answer only after its output ends.

| Export | What it is |
|---|---|
| `readUsage(ctx, options)` | Reads usage for `ctx.model` through Pi's `modelRegistry`. It resolves to a `subscription-usage.v1` snapshot, to `BUSY` when another process is reading the same sources or to `undefined` if the provider is unsupported, the model does not use Pi's subscription sign-in or a regular OpenAI sign-in has neither usage source. Pass `options.signal` to stop a read. A stopped read or changed binding gives an unavailable snapshot. Check the returned `binding` and `accountProven` before using the figures. |
| `identify(ctx, options)`, `accountProof(identity, reading)`, `presentReading(identity, reading)` | The rules above, for a package that keeps its own read loop, as pi-midnight's model line does. |
| `BUSY` | Import this value from the same reader and test `result === BUSY` before reading snapshot fields. |
| `usageBinding(ctx, options)` | Resolves to the sign-in binding for `ctx.model` now, or `undefined`. A reading belongs to the current sign-in only while its `binding` equals `await usageBinding(ctx)`. |
| `READ_PROVIDERS` | The providers it reads: `xai`, `openai-codex`, and `openai`. |
| `defaultCacheDir()`, `defaultLockDir()` | The shared folders above. |

If your package uses these figures to make decisions, treat the allowance as unknown unless `accountProven` is true. The model line can display unverified figures because it makes no decisions.

Copies share readings only when they compute the same source key. A version that changes the key, as 1.1.0 did for ChatGPT, locks a different key than older copies for the same Codex program. So during a staggered update, an older and a newer copy can each start a helper once in the same five-minute window.

To change the reader, change it in pi-midnight: raise the version in the file's header, then run `script/marks-digest --write`. Its unit tests use stand-in programs, and `test/helpers/pi-runtime.mjs` puts a `codex` that exits at once first on `PATH`, so no test starts the real one.

Inside a Pi session where pi-midnight also runs, send `subscription-usage-request` and listen to `subscription-usage` first. Read with your copy only for a provider that sent no reading, so the two packages never both poll.

## Subscription usage

Event: `subscription-usage`. Request event: `subscription-usage-request`.

A provider package that bills by subscription sends a snapshot to show its usage on the model line. pi-midnight accepts a snapshot only for the current session and model, so set these fields from the extension context:

| Field | Value |
|---|---|
| `conversation` | `ctx.sessionManager.getSessionId()` |
| `provider` | `ctx.model.provider` |
| `model` | `ctx.model.id` |

Send a snapshot at `session_start` and at `model_select`, and again when `subscription-usage-request` arrives. Send each one from the handler or listener itself, before it returns. If nothing is known yet, send `status: "loading"`. From a provider's first snapshot on, its models count as paid by subscription.

At session start, the model line leaves out the billing label until your first snapshot or until Pi emits `resources_discover` after every `session_start` handler has run. This also applies after `/reload` and to new, resumed, or forked sessions. At `model_select`, pi-midnight sends `subscription-usage-request` and reads the response before its handler returns.

Without a provider snapshot, an OAuth sign-in takes precedence. The line shows `subscription` when the provider marks the sign-in as a subscription, and `api billing` otherwise. Without OAuth, a local model shows `local @ <computer>` if the host is known, or `local` if it is not, even when the endpoint uses an API key. A model that is not local shows `api billing` for an API key. Until the billing type is known, the line shows no label.

A complete snapshot:

```json
{
  "schema": "subscription-usage.v1",
  "conversation": "<the session id>",
  "provider": "example-provider",
  "model": "example-model",
  "generation": 12,
  "status": "available",
  "observedAt": 1794024001000,
  "plan": "Example plan",
  "rows": [
    {
      "id": "weekly",
      "group": "Default",
      "label": "Weekly",
      "kind": "allowance",
      "windowMinutes": 10080,
      "usedPercent": 28.4,
      "resetState": "known",
      "resetAt": "2026-11-10T12:00:00Z"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `schema` | Required. `subscription-usage.v1`. pi-midnight ignores a snapshot without this value. |
| `generation` | Required. A number that only increases. pi-midnight ignores a snapshot older than one it has shown. |
| `status` | `loading`, `available`, `stale`, or `unavailable`. Only an `available` snapshot shows figures. A `loading`, `stale`, or `unavailable` snapshot replaces the figures shown, and the model line shows the plan name of a `stale` snapshot, or `subscription`. |
| `observedAt` | When the figures were read, in milliseconds since the epoch. The model line does not age an available snapshot by this time. It shows the figures until a newer snapshot arrives. When your figures stop being current, publish `stale` or `unavailable`. |
| `plan` | The plan name to show, as the provider spells it. Optional. The model line draws it in the colors of the company your provider id names, such as `google` in `example-google-sub`, whatever model is selected. |
| `rows[].kind` | `allowance` for a usage window. Other kinds are not shown as windows. |
| `rows[].windowMinutes` | `300` shows as `5 Hour` and `10080` as `Week`. Other lengths are not shown. The model line shows each window a snapshot reports with a figure. |
| `rows[].usedPercent` | 0 to 100. pi-midnight shows what is left. A row without a number in this range is left out. |
| `rows[].resetState` | `known` with `resetAt`, `unreported`, or `invalid`. Without a known `resetAt`, the figure shows with no reset time. When the row chosen for a window has a `resetAt` that has passed, pi-midnight leaves the whole window out until a newer snapshot arrives. |
| `rows[].models` | Optional. The model ids the row applies to. A row with `models` counts only when the list includes the snapshot's `model`. A row without it applies to every model. |
| `rows[].scope` | Optional. A short label for a row that is one model's own allowance, such as `example-model`. See [A model's own allowance](#a-models-own-allowance). |

For each window, pi-midnight shows the row with the least allowance left, and that row's reset time when it is known. Rows with a `scope` do not count toward the windows.

The model line shows a category (the 5-hour window, the week, or a model's own allowance) only when the snapshot has a row for it with a figure. To show the 5-hour window, send an `allowance` row with `windowMinutes: 300` and a `usedPercent`. For a plan without one, send no such row: the model line leaves the category out, with no label, gap, or placeholder. A category whose row has no figure is left out the same way. When no category has a figure, the model line shows the plan name alone, or `subscription` when the snapshot has no `plan`.

When one account holds several quota groups and only one applies to the model in use, name that group in `selectedQuotaGroup`. pi-midnight then counts only the rows whose `group` matches it.

```json
{
  "selectedQuotaGroup": "Large models",
  "rows": [
    { "id": "large-5h", "group": "Large models", "label": "5 hours", "kind": "allowance", "windowMinutes": 300, "usedPercent": 40, "resetState": "known", "resetAt": "2026-11-07T18:00:00Z" },
    { "id": "small-5h", "group": "Small models", "label": "5 hours", "kind": "allowance", "windowMinutes": 300, "usedPercent": 90, "resetState": "known", "resetAt": "2026-11-07T18:00:00Z" }
  ]
}
```

Here the model line shows 60% left for `5 Hour`, from the `Large models` row only. The example shows only the fields that differ from the complete snapshot above.

### A model's own allowance

Some plans give one model an allowance of its own on top of the plan's overall weekly allowance. To show both, send the overall row without `scope` and the model's row with `scope`:

```json
{
  "rows": [
    { "id": "weekly", "group": "Default", "label": "Weekly", "kind": "allowance", "windowMinutes": 10080, "usedPercent": 49, "resetState": "known", "resetAt": "2026-11-10T12:00:00Z" },
    { "id": "weekly-example", "group": "Default", "label": "Weekly (example-model)", "scope": "example-model", "kind": "allowance", "windowMinutes": 10080, "usedPercent": 0, "resetState": "known", "resetAt": "2026-11-13T09:00:00Z" }
  ]
}
```

Two days and three hours before the overall reset, the model line reads `Week: 51% (2 Days, 3 Hours)  example-model: 100%`. The model's figure comes after the window figures, in the same colors, and shows no reset time. Only the plan's windows show a countdown. pi-midnight still reads the row's `resetAt`, and leaves the figure out once it has passed. A model's row that is tighter than the overall row does not change the `Week` figure.

The rules for scoped rows:

- Each distinct `scope` adds one figure, in the order the rows list them. When several rows share a scope, the figure shows the one with the least allowance left.
- A scoped row counts only when it is an `allowance` row with a `windowMinutes` the model line shows. With `selectedQuotaGroup`, only scoped rows of that group count.
- A window shows only when a row without `scope` reports it with a figure. When no such row reports any window, only the scoped figures show.
- pi-midnight turns control characters in `scope` into spaces, trims the ends, and cuts it to 24 characters. A `scope` that is empty after that counts as no scope.
- A stale, unavailable, or loading snapshot shows no figures, the scoped ones included.

## ChatGPT usage file

Schema: `pi-openai-codex.usage.v1`. File: `pi-midnight/openai-codex-usage.json` in the state folder, which is `$XDG_STATE_HOME` when it is an absolute path, else `~/.local/state`. `codexUsageFile` in `pi-midnight.json` names another path, or `false` for no file ([Settings](settings.md#pi-midnightjson)).

Other programs can read the ChatGPT allowance from this file even when Pi is closed. pi-midnight writes it each time a Pi session publishes a ChatGPT reading, and each time `pi-midnight-usage --write` ends with the outcome `written` ([Reference](reference.md#pi-midnight-usage)). Any other outcome leaves the file as it was, so a caller checks the outcome. Setup can schedule that command, so the file stays current while Pi is closed.

| Field | Value |
|---|---|
| `schema` | `pi-openai-codex.usage.v1` |
| `provider` | `openai-codex` |
| `providers` | `["openai-codex", "openai"]`, the ids of Pi's two ChatGPT providers. The list does not show whose account the figures belong to. Only `account` does, when it is present |
| `status` | `available`. The file only ever holds a reading with figures |
| `observedAt` | When the reading was taken, in milliseconds since the epoch |
| `account` | `chatgpt:` and 32 hexadecimal digits, the same for one ChatGPT account on every computer. Present only when a Pi session proved the reading is its sign-in's account. A reading from `pi-midnight-usage` has none |
| `plan` | The plan ChatGPT reports, when it reports one |
| `rows` | One row per window ChatGPT reports. See the next table |

| Row field | Value |
|---|---|
| `id` | `primary` or `secondary`, as ChatGPT names the window |
| `group` | `ChatGPT` |
| `label` | `5 hours`, `Weekly`, or `Reported window` |
| `kind` | `allowance` for a 5-hour or weekly window, else `unclassified` |
| `windowMinutes` | `300`, `10080`, another length, or `null` |
| `usedPercent` | The share used, from 0 to 100 |
| `resetState` | `known`, `unreported`, or `invalid` |
| `resetAt` | The reset time as ISO 8601 text, or `null` |
| `models` | `null`: every window applies to every ChatGPT model |

The file is mode `0600`, in a folder pi-midnight creates as `0700`. pi-midnight writes a new file beside it and renames it into place, so a reader sees one whole reading. A failed reading leaves the last good file as it was, so check `observedAt` for age. pi-midnight never replaces a link or anything else that is not a regular file in the file's place.

A change to a field's meaning, or a removed field, comes with a new schema version. New optional fields keep this one.

## Command titles and background jobs

A command box's title is the call's `description` argument when the call has one. Without it, the title is "Ran a shell command (program)", where program is the first real command after `cd`, `VAR=` assignments, `sudo`, `env`, and `exec`.

A package that runs commands in the background reports the end of a job with the event `shell-job-end`:

```json
{
  "schema": "shell-job-end.v1",
  "jobId": "job-42",
  "phase": "ended",
  "exitCode": 0,
  "signal": null,
  "completedAt": 1794024001000,
  "elapsedMs": 5200
}
```

| Field | Meaning |
|---|---|
| `schema` | Required. `shell-job-end.v1`. |
| `jobId` | Required. The `jobId` the tool result's `details` gave for this job. |
| `phase` | Required. `ended`, or `unknown` when the outcome cannot be known. |
| `exitCode` | The exit code, or `null` when a signal stopped the job. When `phase` is `ended`, `exitCode` or `signal` must be set. |
| `signal` | The signal name, or `null`. |
| `completedAt` | Required. When the job ended, in milliseconds since the epoch. |
| `elapsedMs` | Required. How long the job ran, 0 or more. |
| `errorLine` | Optional. One line to show for a failed job. |

pi-midnight ignores an event that lacks a required field. A later event for the same job replaces the earlier one, and an open box shows the newest, so a package may report `unknown` first and the real outcome when it learns it.

pi-midnight learns about a background job from the tool result's `details` and from the call's arguments. It never reads job files.

| Input | Meaning |
|---|---|
| `details.jobId` | The job's id. Without it, pi-midnight treats the call as an ordinary command. |
| `details.movedToBackground` | `true` when a running command moved to the background. With a `jobId`, the box shows the job as moved. |
| `run_in_background` argument | `true` when the call started the command in the background. With a `jobId`, the box shows the job as started in the background. |
| `details.startedAt` | When the command started, in milliseconds since the epoch. |
| `details.error` | A reason the call was refused. A result with `error` and no `jobId` shows as refused, never as a success. |

## Context meter

pi-midnight draws a context meter on its status line, from Pi's `ctx.getContextUsage()`, unless another package draws one. A package that draws its own context meter says so on `pi.events`, so the person sees one meter, not two:

| Event | Payload | Who sends it |
|---|---|---|
| `context-meter-capabilities-request` | `{ schema: "context-meter-capabilities-request.v1" }` | pi-midnight, at each `session_start` |
| `context-meter-capabilities` | `{ schema: "context-meter-capabilities.v1", statusKey }` | your package, in the same call as the request, and once at its own `session_start` |

`statusKey` is the key your package passes to `ctx.ui.setStatus` for its meter. pi-midnight draws that status in its own colors, where it draws other statuses gray, so your meter can show how full the context is. pi-midnight leaves out its own meter only while that status is set and shows text. Before your package first sets it, after it clears it, and after a reload without your package, pi-midnight draws its own meter again. Register the request listener when your package loads, so the answer arrives however the packages are ordered:

```js
const answer = () =>
  pi.events.emit("context-meter-capabilities", { schema: "context-meter-capabilities.v1", statusKey: "my-meter" });
pi.events.on("context-meter-capabilities-request", answer);
pi.on("session_start", () => answer());
```

pi-midnight's meter shows `[bar] used/limit (pct%)` in the theme's `success`, `warning` and `error` colors. With no known context window, it shows the tokens used and `--%`.

## MCP

The status line counts the servers in Pi's MCP settings: `mcp.json` in Pi's agent folder (`~/.pi/agent` unless `PI_CODING_AGENT_DIR` names another), a trusted project's `.pi/mcp.json`, and servers that extensions register. It shows `🔌 MCP: 5 servers enabled (1 disabled)`. Pi does not make connection state public, so the count is of configured servers, not connected ones.

A package that publishes its own `mcp` status with `ctx.ui.setStatus("mcp", text)` replaces this line.

## Test your display

1. **Bare Pi first.** Test your cards with Pi alone, in Pi's `dark` and `light` themes. Labels use your own color, made readable, when the theme names no activity color for your package.
2. **Then with other packages.** Test again with pi-midnight and every other package you expect beside yours, with the `Midnight` theme selected. Check that each card has exactly one frame, that each label has its activity color, and that no package draws another package's card.
3. **Check the cells, not only the text.** Run the installed Pi in a pseudo-terminal of a fixed size, replay what it drew into `@xterm/headless`, and compare each cell's character, foreground, bold, background, and inverse video with a stored reference. pi-midnight's `test/visual/` does this. Start with `screen.mjs` and `pty-run.py`.
4. **Look at it once.** A cell check proves the colors and layout. A look in a real terminal, at two widths, confirms what a person sees.
