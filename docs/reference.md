# Reference

See [Settings](settings.md) to change your setup. [For package authors](for-package-authors.md) describes the events other packages can send.

## Status line

| Part | What it shows |
|---|---|
| Label | `label.text` in `label.color`, or a folder label when one applies |
| Folder | The git repository's folder name inside a repository, otherwise the working folder's name |
| Session name | The session's name, when it has one |
| Branch | `on * <branch>` and the git marks, when the folder is in a git repository. A detached HEAD shows no branch. |
| Statuses | MCP count and extension status text, gray by default. Status keys in `keepStatusColors` and context meters keep their own colors. |
| Context meter | Such as `[██░░…] 54.0k/200.0k (27%)`: how much of the model's context window the conversation uses |
| Token counts | `↑` sent, `↓` received, and `c` cache reuse: cache reads as a percentage of the session's prompt tokens, counting cache reads and writes. The figure covers the whole session, including entries before a compaction, for every provider. |
| Cost | The session cost |

When the line is too narrow for both halves, the right half moves to a second row.

pi-midnight reads git in the background, never while drawing. It runs `git --version`, `git rev-parse`, `git symbolic-ref`, `git config` for single settings, and `git status`. Without git, the status line leaves the branch out.

If another package draws its own context meter and says so, pi-midnight draws none while that meter is on the status line, and that meter keeps its own colors. [Context meter](for-package-authors.md#context-meter) has the event.

The MCP part counts the servers in Pi's MCP settings: `mcp.json` in Pi's agent folder, a trusted project's `.pi/mcp.json`, and servers that extensions register. Pi does not make connection state public, so the count is of configured servers, not connected ones.

### Git marks

In `WORK  my-project | fix-login on * main [!?^]`, the branch is `main`. The marks mean you have unstaged changes, untracked files and commits ahead of the upstream branch. Only the marks that apply appear, in this order:

| Mark | Means |
|---|---|
| `=` | Files with merge conflicts |
| `$` | At least one stash |
| `x` | Deleted files |
| `>` | Renamed files |
| `!` | Modified files, not staged |
| `T` | Files whose type changed |
| `+` | Staged changes |
| `?` | Untracked files |
| `^` | Commits ahead of the upstream branch |
| `v` | Commits behind the upstream branch |

A folder's own Git config can name programs that `git status` starts, and Pi reads the status as soon as it opens a folder. pi-midnight therefore does not run `git status` in the folder's own repository. It makes an empty repository in your temporary folder for each reading, compares the folder's files there, and then deletes that repository.

Nobody else may write to that repository. So pi-midnight uses `/tmp` when your temporary folder lies inside one of these folders, or when a link in one of them leads to it: the folder you open, the top folder of its repository, its Git folder, and the Git folder that linked worktrees share. The working copies of other worktrees are not among these folders. pi-midnight also uses `/tmp` when your temporary folder does not exist.

When `/tmp` does not exist, or lies inside one of these folders too, for example because you open `/` as a repository, your temporary folder is used after all. pi-midnight also cannot tell when your temporary folder is a mount that shows only a part of one of these folders under another path. The same goes when someone can replace one of these folders during the reading, because they can write to the folder above it. Someone who can write to your temporary folder during the reading can then still start a program.

When Pi exits during a reading, pi-midnight ends the Git processes it started and deletes the repository. If Pi is killed with `SIGKILL` or crashes, a folder named `pi-midnight-git-` and six characters can stay in your temporary folder or in `/tmp`. You can delete it.

That repository knows none of the folder's filters, hooks or other programs, also not one that is added during the reading. It fetches nothing and checks no signatures. The filters in your own Git config, such as Git LFS, are off too, because the folder decides which files they read and what they start.

So the marks can differ from what `git status` shows in a terminal:

- Uncommitted changes inside a submodule do not set `!`. A submodule at another commit does, also one that the folder's settings tell Git to ignore.
- In a repository that uses Git LFS, `!` shows right after you clone it, although nothing changed, until you or a tool runs `git status` there. It also shows after a file is saved without changes. The same can happen with any other filter, such as git-crypt.
- After `git replace` on the checked-out commit, the marks compare with the original commit.

When a folder's `.git` file leads to another repository, the status line shows the branch and marks of that repository, as Git does. Linked worktrees and submodules work this way.

#### Exact marks in a folder you trust

Run `/trust` in Pi and choose to trust the folder. From the next reading on, the marks are what `git status` reports there, with its filters and submodules. Git then also starts the programs that the folder names, so trust only a folder that nobody else can change or replace without your knowledge. The same goes for the folders above it.

- Your decision has to cover the folder you open, under the name you open it with, and the top folder of the repository. Trust in a folder inside the repository is not enough, because Git obeys the settings of the whole repository.
- When the repository's Git folder lies elsewhere, as in a linked worktree, your decision has to cover that place too.
- Trust covers every folder inside the one you trust. When you trust the folder that holds all your projects, that includes an archive you unpack there.
- Trust in a repository covers its submodules, also one you marked "Do not trust". Git reads them for the marks and starts the programs that they name.
- When you take your trust back with `/trust`, or start Pi with `--no-approve`, the next reading is the safe one again.
- Pi asks about few folders by itself, and treats the others as trusted. pi-midnight does not count that. Only a decision you saved gives exact marks.

Git still fetches nothing in a trusted folder. If it cannot give the marks there within 3 seconds, pi-midnight ends it and reads them the safe way. A program that Git started there can go on until it is done, also after Pi exits.

#### When the marks are missing

The branch appears with `[no marks]` in place of the marks in these cases:

- Git is older than 2.31.
- The repository is bare, or its path holds a line end.
- A partial clone lacks an object that the comparison needs.
- pi-midnight cannot make its repository, for example because you may not write to your temporary folder.
- Git lists more than 4 MB of changes, as with tens of thousands of untracked files.
- Git cannot read the changes for another reason, or takes longer than 3 seconds.

pi-midnight does not run `git status` in the folder itself instead.

#### What Git gets from your environment

pi-midnight looks for Git only in the absolute entries of `PATH`, and hands only those on to Git. A relative or an empty entry names the folder you open, which must not choose the program. An absolute entry inside that folder, such as a project's own `bin` folder, does count, as it does in a terminal. The folder can then supply the `git` that pi-midnight starts. `npm run` and `npx` add such an entry. When no absolute entry holds Git, the status line leaves the branch out.

Git starts in `/` and goes to the folder from there. Of your environment it gets only these variables:

- `PATH`, `LD_LIBRARY_PATH` and `DYLD_LIBRARY_PATH`, with their absolute entries.
- `HOME`, `XDG_CONFIG_HOME`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM` and Apple's `DEVELOPER_DIR`, when they hold an absolute path.
- `GIT_DIR`, `GIT_WORK_TREE`, `GIT_CEILING_DIRECTORIES`, `GIT_DISCOVERY_ACROSS_FILESYSTEM` and `SUDO_UID`.
- `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_COUNT`, and the numbered `GIT_CONFIG_KEY_` and `GIT_CONFIG_VALUE_` variables.

In the first two groups, a relative path would lead into the folder you open. The marks ignore every other variable, such as `GIT_INDEX_FILE`, and the settings you give with `git -c` when you start Pi through Git. For the comparison in pi-midnight's temporary repository, Git gets only the first group and `DEVELOPER_DIR` from you. If your Git needs another variable to run, the status line leaves the branch out.

pi-midnight cannot protect Pi itself. On Linux, a relative or an empty entry in `LD_LIBRARY_PATH` lets Node load a library from the folder you start Pi in, before any package loads. A line such as `export LD_LIBRARY_PATH=/x:$LD_LIBRARY_PATH` leaves an empty entry when the variable was not set before.

No setting turns this protection off for every folder. Only your trust in a folder does, for that folder. `test/unit/git-status.test.mjs` and `test/unit/git-trust.test.mjs` prove it.

### Terminal title

Use `/name` to show the session name in your terminal title. Unnamed sessions keep Pi's title. If another extension delays startup, Pi's title may stay until your first prompt.

## Model line

The name beside the model and the animated mark identify the company that makes the model. pi-midnight checks the model name first, then the provider id. If neither matches, Pi keeps its spinner and shows the registered provider name beside the model, or the provider id if no name is registered.

Model names from Anthropic, OpenAI, xAI, DeepSeek, Meta, Moonshot AI, Alibaba, OpenBMB, and Z.ai take that company's color, and Google models cycle through Google's four logo colors. Any deep brand color below 4.5:1 contrast against the theme's background is mixed toward the theme's text color until it reaches 4.5:1.

The plan name is in the colors of the company that sells the subscription, the one the provider id names. A Claude model on a Google subscription shows its own name in Anthropic's orange and the plan name in Google's four colors. When the provider id names no company, the plan name takes the model's colors.

The model line normally shows your selection. If a reply reports a more specific version, that version appears until you switch models or another reply arrives. Usage figures still belong to the selected model.

On a narrow line, the session id disappears first. The allowance figures then drop from the right, with `…` marking the cut. If no figure fits, the model line leaves out billing and shortens the model text as needed.

### Providers and billing

| Provider (Pi's id) | Signed in with | The model line shows |
|---|---|---|
| Grok (`xai`) | Pi sign-in | plan and allowance left, read from xAI with Pi's sign-in. The credit meter shows as `Week` only when xAI reports a seven-day period. |
| ChatGPT (`openai` or `openai-codex`) | Pi sign-in | plan and allowance left for each reported window, or `subscription` if no figures are available. pi-midnight checks the signed-in Codex program first, then Pi's OpenAI Codex sign-in. |
| Any other subscription sign-in | Pi sign-in | `subscription` |
| Any provider used with an API key, such as OpenAI, Anthropic, or OpenRouter | API key | `api billing` |
| A zero-cost model on a local, LAN, or tailnet (private Tailscale network) server | local server | `local @ <computer>`, or `local` when no computer name is found. Priced models behind a local proxy keep `api billing`. Set [`localProviders`](settings.md#pi-midnightjson) to override a provider. |
| A provider package that publishes its own usage on the `subscription-usage` event | the package | plan and allowance left, as the package reports them |

A separate allowance for one model shows only its name and the percentage left. The [ChatGPT usage file](for-package-authors.md#chatgpt-usage-file) lets other programs read the figures.

### Usage figures

| Case | What the model line does |
|---|---|
| The plan has no 5-hour window | Leaves `5 Hour` out. Other windows or a model's own allowance show only when they have valid figures |
| The reading gives no figure for an allowance | Leaves the allowance out, with no placeholder |
| An allowance's window has reset since the reading | Leaves it out |
| The reading is stale or failed | Leaves out every figure |
| Codex's ChatGPT sign-in has expired, and no other source gave figures | Leaves out every figure. Pi warns once in the session to run `codex login` |
| The reset time is not known | Shows the figure without the time in parentheses |
| No figure is left | Shows the plan name alone, or `subscription` when the provider names no plan |
| A provider package also reports one model's own allowance | Shows it after the windows, named for the model, with no reset time, such as `example-model: 100%` |
| You sign out, or the model stops using the sign-in the figures came through | Drops the figures pi-midnight read at the next redraw, such as the one Pi makes when `/logout` prints `Logged out of ...`. Figures a provider package sent stay. When you sign in again, pi-midnight reads the figures again. A sign-out in another Pi process takes longer, as the paragraph after this table says. |
| Pi has not loaded its sign-in state yet | Shows neither `api billing` nor `subscription` |
| A session starts, after `/reload` too | Shows no billing word at first. For a provider package that sends usage, `subscription` shows when the package's first snapshot arrives, which it sends at its own `session_start`. Any other model shows what Pi's sign-in state says, such as `api billing` for an API key, once every package's `session_start` has run |
| You switch models | Clears the old figures, even if the provider stays the same. Shows the new figures when they arrive. |

A sign-out in another Pi process shows only when this Pi loads its sign-in state again. This Pi loads it at its next start, at a new, resumed, or forked session, and at `/reload` when a package registers a provider or a model. The figures then go at the next redraw, or within two seconds without one.

The allowance percentage is green at 80% or more, yellow at 50% or more, orange at 20% or more, and red below 20%.

The time in parentheses follows the time left, whatever the window's length. A day or more reads as days and hours (`2 Days, 3 Hours`), under a day as hours and minutes (`3 Hours, 12 Minutes`), and under an hour as minutes (`24 Minutes`). A count of one is singular (`1 Hour, 1 Minute`). Under a minute, the figure shows without the time.

pi-midnight checks Pi's sign-in state each time it draws the model line and every two seconds, with no network request. The check at a redraw reads no file. The two-second check catches sign-in changes even when the screen hasn't redrawn. It also notices when Codex leaves your `PATH`. The lookup reuses its result for up to 30 seconds unless `PATH` changes. A sign-in that Pi does not mark as a subscription, such as OpenRouter's prepaid credits, shows `api billing`.

For both chat and usage figures with one Pi sign-in, run `/login openai-codex` and select a model tagged `[openai-codex]`. The regular `/login openai` sign-in supports chat but does not report your remaining allowance. If you use it without Codex, you can check [Usage in ChatGPT](https://chatgpt.com/settings/usage).

For models on either Pi sign-in, pi-midnight checks these sources in order:

1. The Codex command-line program: the first runnable `codex` in the absolute folders your `PATH` names. pi-midnight skips empty and relative `PATH` entries, so a shell with `.` in its `PATH` can pick a different `codex`. It looks again when `PATH` changes, otherwise at most every 30 seconds. pi-midnight starts `codex app-server` in `/`, with only the absolute `PATH` entries, asks for the rate limits, and ends it. No setting changes which entries count. This is a fixed promise, and `test/unit/codex-program.test.mjs` proves it. Checked with codex-cli 0.167.0. The program need not be open.

   A small `/bin/sh` keeper starts Codex in a process group of its own, and only the keeper signals that group. pi-midnight asks the keeper to end Codex once it has an answer, an error, no answer after Codex has exited and its output has ended, no answer after 10 seconds, or a stop. The keeper's part is to send TERM to the group: Codex and whatever Codex started that stayed in it.

   Once Codex has exited, or one second after that request, pi-midnight closes the keeper's pipe, and the keeper sends KILL to the group, itself included. A reading that gets no answer is therefore told to end after about 11 seconds. pi-midnight does not check that the processes have stopped.

   When Pi's process ends, however it ends, the pipe closes too. A process that started a session of its own has left the group and is out of reach.
2. Pi's OpenAI Codex sign-in (`/login openai-codex`). This works without the Codex command-line program.

With neither source, the model line shows `subscription`. The [shared usage reader](for-package-authors.md#shared-subscription-usage-reader) groups readings by the Codex program's path and the "OpenAI Codex" sign-in, including the absence of either. Pi sessions and packages that share both folders below take at most one reading per source combination every five minutes. If the program fails, the reader waits until the next reading to try it again.

- Readings live in `subscription-usage` under `$XDG_CACHE_HOME` if it is absolute, otherwise under `~/.cache`.
- Locks live in `subscription-usage` under `$XDG_STATE_HOME` if it is absolute, otherwise under `~/.local/state`.

No single package owns these folders. Sessions with separate caches take separate readings. Sessions that share the cache but not the locks can reuse each other's readings but may read at the same time.

Earlier versions kept readings in `pi-midnight/subscription-usage` under the cache folder, which this version neither reads nor writes. Versions that name their sources differently, as this one does for ChatGPT, also keep separate readings and locks. So while two such versions both run during an upgrade, each can start the Codex program once in the same five minutes.

If the Codex program names an account and Pi's OpenAI Codex sign-in does not contradict it, pi-midnight uses the program's figures. If the accounts differ, the program reports no account or the request fails, pi-midnight asks Pi's OpenAI Codex sign-in instead. If that fails too, it can still use the program's figures.

Pi's regular OpenAI sign-in gives pi-midnight no account id to compare. The model line can therefore show another account's figures. Pi's OpenAI Codex sign-in identifies its account, so pi-midnight hides figures known to belong to a different account. It still shows figures from an unidentified account.

### Local models

A locally served model shows `local @ <computer>` in the model's company color instead of `api billing`, or plain `local` when no computer name is found.

A model counts as local when its provider is set to `true` in `localProviders` in `pi-midnight.json`, or when no override is set and the model meets both checks:

- Its cost table carries zero price across every token rate and tier. Priced models behind a local proxy keep `api billing`. Because Pi fills an omitted `cost` on a custom model in `models.json` with zeros, a custom provider that forwards to a paid API needs either its `cost` rates or `false` in `localProviders`.
- Its endpoint URL points to a loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `0.0.0.0`, `::1`, `::`), a private LAN or link-local address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `fe80::/10`), a tailnet or unique-local address (`100.64.0.0/10`, `fc00::/7`), a single-label host name, or a local domain suffix (`.local`, `.localdomain`, `.lan`, `.home`, `.home.arpa`, `.internal`, `.localnet`, `.ts.net`).

A provider package that sends `subscription-usage` snapshots, or an OAuth sign-in, always takes precedence over local detection. Setting a provider id to `false` in `localProviders` turns off automatic local detection for that provider.

pi-midnight derives `<computer>` from the endpoint itself and never stores host names in settings:

| Endpoint | Where `<computer>` comes from |
|---|---|
| Loopback | This computer's own short host name, keeping the casing the system reports |
| Host name | The first DNS label of the endpoint URL |
| Bare IP address | One session-cached reverse DNS lookup (`getnameinfo`) through the system resolver, keeping the first label. While the lookup runs, or when it finds no name, the line shows plain `local`. |

## Your own messages

A bracket marks each message you send. Its left edge is a one-cell band of spaces with a background color, starting with a blank band row above the message. A thin line spans the band column and extends right on a row above that blank band row, and another extends right from the band below the message. Each thin line extends a fifth of the message width, from 6 to 16 cells (16 cells at 80 columns or more). The message keeps the theme's own background, which Midnight and Zenith leave unset.

### The bracket's color

The band starts from the color the status line draws the label in (`label.color`, or a folder label's color inside that folder), after ensuring 4.5:1 readability on the active theme. It mixes that color toward the background behind your message, keeping 48% of the label color. On Midnight, default amber `#FFB347` dims to `#7A5622`. On mid-tone message backgrounds, pi-midnight adjusts the band so its contrast against that background stays within 1.65:1 to 5:1 on dark themes and 1.9:1 to 4:1 on light themes.

The top thin line begins in the dimmed band color over the band column, and both thin lines fade from that color toward the background behind your message, one cell at a time. Every cell takes the same step in red, green, and blue, so the last cell nearly reaches the background. The background behind your message depends on the theme:

| Theme | Background behind your message |
|---|---|
| Midnight | None of its own, so the terminal's black |
| Zenith | None of its own, so the terminal's white |
| Pi's `dark` | `#213B49`, the theme's `userMessageBg` color |
| Pi's `light` | `#DFE7EC`, the theme's `userMessageBg` color |

On a light theme with no message background of its own, the thin lines fade toward white.

pi-midnight measures the background as the color the terminal is told to draw. In a terminal with 24-bit color, that is the theme's own color. In a 256-color terminal, or for a theme that names a color by its number, it is a color from the 256-color palette. The 6×6×6 cube and the 24 grays in that palette have fixed values. For the 16 base colors, numbers 0 to 15, pi-midnight takes the standard values Pi takes:

| Numbers | Colors |
|---|---|
| 0 to 7 | `#000000`, `#800000`, `#008000`, `#808000`, `#000080`, `#800080`, `#008080`, `#C0C0C0` |
| 8 to 15 | `#808080`, `#FF0000`, `#00FF00`, `#FFFF00`, `#0000FF`, `#FF00FF`, `#00FFFF`, `#FFFFFF` |

A terminal can show the base colors differently. The thin lines then fade toward the standard value, not the color you see.

pi-midnight reads `pi-midnight.json` when a session starts. A new color shows after `/reload`, on the status line and on messages drawn from then on.

### Inside the bracket

Inside the bracket, your message looks as Pi draws it with no bracket. Headings, lists, quotes, tables, code with Pi's code colors, rules, links, and math all show as Pi shows them. Pi keeps the `#` signs only on headings of level 3 and below. It draws a code block's fence lines in the theme's code border color. Pi wraps the message to the width left after its margins, the band, and the gap after the band.

### What a copy holds

When you select rows of your message and copy them, the clipboard holds what a copy of Pi's own drawing of that message holds. It has no bracket character in it. Each row starts with three spaces: Pi's margin, the band, and the gap after it. The text differs from what you typed in these ways:

- Inline Markdown is drawn, not copied. `**hello**` copies as `hello`, and inline code loses its backticks. A link copies as its text. In a terminal without clickable links, its address follows in parentheses.
- Block Markdown is drawn too. A level 1 or 2 heading copies without its `#`. List items copy with Pi's markers and indents, and a quote copies with Pi's `│` border. A table copies with Pi's box lines. Code copies with Pi's two-space indent, between its fence lines. A link reference definition draws nothing and copies as nothing.
- Each row Pi wrapped ends in a line break.

The thin lines are `▁` characters. A copy picks them up only when the selection reaches their rows.

### Narrow terminals and long messages

Below 20 columns the bracket keeps its shape. Each thin line stays 6 cells long while the message is at least 7 cells wide. Below that, each line is one cell shorter than the message. Pi wraps the text to the cells left after the band and its gap, as it wraps any message.

pi-midnight draws a message again only when Pi needs it at a new width, not at every frame. The time grows in step with the message's length. On an Apple silicon Mac, a 110,000-character message takes about 80 milliseconds with the bracket and 18 without.

## Headings and inline code

In Midnight and Zenith, reply headings use the same color as your status label. Both themes adjust your choice for contrast when necessary. Inline code takes the folder name's color. Links and list bullets are amber, and code blocks use the theme's own code colors.

A label color other than amber reaches headings through the copies of Midnight and Zenith that `script/setup` writes. With the package installed by `pi install` alone, without `script/setup`, headings stay amber.

A folder label's color changes the status line and the bracket inside that folder, not headings. Headings come from the theme file, which every Pi session on the computer shares, so they take `label.color` in every folder.

## Tool cards

A closed file-tool card shows its title, path, status, and requested read range. Click it or press Ctrl+O to open its body. For a write with non-whitespace content, an expanded card shows the source in the theme's code colors when the file type is recognized. Markdown keeps its source markers, and literal backslashes stay literal. Empty writes show `(empty file)`. Whitespace-only writes show `(whitespace-only source)`.

Read, skill, search, find, and list cards show their output once. Edit cards show Pi's colored result diff, without serialized metadata or the routine success receipt. Edit cards do not preview changes from the filesystem before a result arrives.

When a result renderer is missing or draws nothing, the card shows returned text that the renderer did not display. A successful write's standard receipt is omitted when the card shows source text, `(empty file)`, or `(whitespace-only source)`. Errors and partial output remain visible. A truncated result keeps its disclosure and warns that expansion cannot recover omitted content. Read images follow Pi's image setting and terminal support. An image-only read adds no `(no text returned)` message or second image note when Pi displays its image inline. Pi's text fallback remains when images are hidden or unsupported.

Other tool cards keep their diagnostic details: arguments, the tool's own rendering when present, returned content, and result metadata. Pi's shell tools and tools named in `keepToolDisplays` keep their displays. A self-framed tool outside Pi's native file set keeps its display too.

## Warnings and errors

Pi's warning and error notices and those a package sends with `ctx.ui.notify` appear as cards. An extension error keeps its stack trace below the card. The error below a reply that failed or was cut off is a card too, always shown in full, and Pi's `/bug` hint stays below it as plain text. When a failed reply had asked for tools, Pi shows the error on their cards instead. A reply you cancel keeps Pi's own line.

When a notice has several lines, the first line stays visible. Press Ctrl+O to expand or collapse details with the tool output. In fullscreen mode, click the card to toggle just that notice. A long line that wraps stays visible in full.

The frame uses the theme's warning or error color. The inside mixes 22% of that color with the theme's `vars.background`, or with white on a light theme and black on a dark theme if that variable is absent. The text starts with `! Warning:` or `! Error:`. Links keep their targets.

| Theme | Warning: stroke, inside, text | Error: stroke, inside, text |
|---|---|---|
| Midnight | `#F5B83D`, `#36280D`, `#FFFFFF` (14.3:1) | `#FF0033`, `#38000B`, `#FFFFFF` (17.9:1) |
| Zenith | `#845500`, `#E4DAC7`, `#000000` (15.2:1) | `#C40028`, `#F2C7D0`, `#000000` (13.9:1) |
| Pi's `dark` | `#CD9A22`, `#2D2207`, `#DEE0E1` (11.8:1) | `#EA7F81`, `#331C1C`, `#DEE0E1` (12.0:1) |
| Pi's `light` | `#8F6802`, `#E6DEC7`, `#3B3F41` (7.9:1) | `#C8253D`, `#F3CFD4`, `#3B3F41` (7.4:1) |

The figure in parentheses is the text's contrast with the inside.

No Pi interface lets a package draw Pi's own notices, so this is the one place pi-midnight reaches past them. It wraps three methods of Pi's interactive mode, `showWarning`, `showError`, and `showExtensionError`, and the `updateContent` method of Pi's assistant message. Pi adds the notice first. The card changes only how it looks. pi-midnight edits no Pi file. When a notice is not the shape Pi 1.5.0 gives it, or the theme gives no color, the notice shows as Pi's own text.

`/reload` and session shutdown take the wrappers off. To return to Pi's own notices, [uninstall the package](#uninstall) and restart Pi. For an npm installation, run `pi remove npm:pi-midnight`. If you also ran `script/setup`, run `script/setup --uninstall` first.

## What a copy of a card holds

Tool cards and command boxes draw their frames and marks as characters. A copy of a card's rows takes them along with the text.

A tool card's top row copies as `╭─`, the label such as `READ:`, and `─` up to `╮`. When the card is too narrow for the label and four more columns, the row starts with `╭` alone, right before the label. Its bottom row copies as `╰`, `─`, and `╯`. Every row between them starts with the margin, `│`, and a space, and ends with a space, `│`, and the margin, with spaces up to the right side.

The summary row holds the result sign, one of `✓`, `!`, `×`, or `●`, and then `▸`, or `▾` while the card is open. Read and skill cards can show the requested line range next. The detail row joins its parts with ` · `. An open card's body starts with a row of `─`. A cut line ends in `...`.

Below 12 columns a tool card draws no frame, so its rows copy as their text and marks alone. Below 3 columns the summary row has no `▸` or `▾`. In a single column, a character two columns wide shows as an escape such as `\u{754c}`.

A command box's rows each start with the margin, `▌`, and a space. The first row holds the box's mark, one of `●`, `✓`, `✗`, `↗`, or `?`, and its parts join with ` · `. The rows below are indented three more spaces. The command starts with `$ `. Work moved to the background shows a row that starts with `→`. A cut line ends in `…`.

## pi-midnight-usage

In a checkout, the command is `bin/pi-midnight-usage`. After `pi install npm:pi-midnight`, it is `npm/node_modules/.bin/pi-midnight-usage` in Pi's agent folder, which is `~/.pi/agent` by default.

`bin/pi-midnight-usage --write` takes one ChatGPT usage reading from the Codex command-line program and writes the [ChatGPT usage file](for-package-authors.md#chatgpt-usage-file). It is for when no Pi session is open: a session writes the file itself. If Pi already has the npm package, the scheduled job runs that package's command even when you run setup from a separate checkout.

It reads through the Codex program only, never through Pi's sign-ins. It shares the five-minute reading window and lock with Pi sessions, so a run inside the window reuses the last reading instead of asking ChatGPT again. While a session also has Pi's "OpenAI Codex" sign-in active, the session and the command keep separate windows. No Pi sign-in proves whose figures a command reading is, so the file it writes has no `account`.

| Option | What it does |
|---|---|
| `--write` | Takes the reading and writes the file. Required |
| `--json` | Prints the result as one JSON line instead of a sentence, such as `{"outcome":"written","path":"/example/state/pi-midnight/openai-codex-usage.json"}`. `path` is `null` when the outcome is `off` |
| `--help`, `-h` | Shows the options |

| Outcome | Meaning | Exit code |
|---|---|---|
| `written` | The file holds the new reading, or the window's last one | 0 |
| `busy` | Another process holds the read lock, so this run took no reading and wrote nothing | 0 |
| `off` | `codexUsageFile` is `false`, so nothing was written | 0 |
| `sign-in-expired` | ChatGPT refused the Codex program's sign-in, which expires. Run `codex login`. The last good file stays | 1 |
| `no-sign-in` | The Codex program is not signed in to ChatGPT. Run `codex login`. The last good file stays | 1 |
| `unavailable` | No reading came back for another reason, or the file could not be written. The last good file stays | 1 |
| `no-program` | No Codex program on `PATH` | 1 |

An unknown option, or no `--write`, exits with code 2 and writes nothing. The exception is `--help` or `-h`, which shows the options and exits with code 0 whatever else is given.

### The scheduled refresh

Setup offers to run `pi-midnight-usage --write` every `usageRefreshMinutes` minutes (15 by default). It asks only in a terminal and only when a Codex program is on `PATH`, or takes `usageRefreshJob` from an answers file. On macOS the job is the LaunchAgent `~/Library/LaunchAgents/pi-midnight-usage-refresh.plist`. On Linux it is the systemd user service and timer `pi-midnight-usage-refresh` in `~/.config/systemd/user`. The job gets setup's `PATH`, `PI_CODING_AGENT_DIR`, `XDG_STATE_HOME`, and `XDG_CACHE_HOME`, and nothing else from setup's environment.

Setup reinstalls a job it installed before, so a changed interval takes effect. To remove just the job, set `usageRefreshMinutes` to `0`, or answer `"usageRefreshJob": false`, and run setup again. Setup writes only regular files it owns. When anything is in a job file's place that setup's record does not name, or a link is there, setup leaves it alone, adds no job, and names it.

Setup records the interval it asked for as pending. The interval becomes the confirmed one only when the scheduler reports the job running after the install. Setup asks launchd with `launchctl print` whether it has the job loaded, or systemd with `systemctl --user show` whether the timer is active. It builds that query from the platform and the job's name, never from the install record.

`script/setup --check` reports the confirmed interval. While a new one is pending, it says the current interval is unknown, and reports the last confirmed interval when there is one. It fails when a job file is missing or cannot be inspected, when Node or the usage command is no longer where the job runs it, when the job is not loaded (macOS) or not active (Linux), or when the scheduler cannot say. It also fails while a timer is starting or stopping.

The check reports the schedule, not whether runs succeed. With `codexUsageFile` set to `false`, the check says the job is scheduled but its runs write no file.

The check also says when the last reading failed because the Codex program's ChatGPT sign-in has expired or is missing. It reads the saved result and does not ask Codex again.

## Uninstall

`script/setup --uninstall` undoes what setup did, from the undo entries in `pi-midnight.install.json`. Setup writes each entry before it makes the change, and so does Pi when you let it change VS Code. An interrupted setup can be undone the same way.

| What | What uninstall does |
|---|---|
| The package | Removes the local checkout through `pi remove`. For an existing npm installation, setup keeps the registration. Run `pi remove npm:pi-midnight` separately after undoing setup. |
| `pi-midnight.json` | Deletes it, unless you add `--keep-settings` |
| `theme` in Pi's settings | While it is still `Midnight` or `Zenith`, puts back its earlier value, or removes the key if there was none |
| Pi's `settings.json` | Removes the file if setup created it and only an empty package list is left in it |
| VS Code settings | Puts back every setting setup changed, or that you let Pi change. A setting you changed yourself since stays as you set it. |
| Theme copies from `activityColors` or a custom `label.color` | Removes the Midnight and Zenith copies setup wrote. For npm, restores the earlier `themes` filter unless you edited it. |
| JetBrains Mono | Removes it if setup installed it |
| The scheduled refresh | Stops the `pi-midnight-usage-refresh` job and removes its files after confirming the job is inactive or gone. On Linux, a refresh that the timer started earlier may finish. If setup cannot confirm that the job stopped, it keeps the files and undo entry and reports the problem. Run uninstall again to retry. The ChatGPT usage file stays. |

Setup counts the font as its own only when Homebrew said it did not have the font package before setup started installing it. Uninstall then removes it if Homebrew has it at that time, also when setup was stopped during the install or could not ask Homebrew afterwards. When Homebrew cannot be asked, uninstall leaves the font, says why, and exits with an error, so you can run it again. A copy you installed yourself stays.

Setup stops with exit code 2 at an option it doesn't know, before it changes anything. A mistyped `--keep-settings` therefore removes nothing. `script/setup --help` lists the options.

If something cannot be put back, uninstall says what and exits with an error. Fix the cause and run `script/setup --uninstall` again.

## Tests

Run `script/test` from a Git checkout with `git` on your `PATH`. The unit tests use `git ls-files` to check the package contents and scan tracked files. A source archive lacks the Git index.

The unit tests and the type check use the Pi that npm installed globally, in the folder that `npm root -g` prints. To use a Pi installed somewhere else, set `PI_TEST_PACKAGE_DIR` to the folder of its `@earendil-works/pi-coding-agent` package:

```sh
PI_TEST_PACKAGE_DIR=/path/to/@earendil-works/pi-coding-agent script/test
```

The setup tests and real-terminal checks run the `pi` command on your `PATH`. They also need `python3` and `git`. If a command is missing, `--installed` names it and skips those tests.

The terminal checks start Pi with this checkout in a temporary profile. They wait up to six seconds for startup and two seconds after each set of keys. They compare the input box, status line, notices and expanded file cards cell by cell with the screens in `test/visual/reference/`. The file-card checks cover Pi's dark and light themes and Midnight at 80 and 120 columns.
