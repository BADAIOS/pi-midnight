# pi-midnight

pi-midnight replaces [Pi](https://pi.dev)'s standard footer with a model line and a status line. See your session name and Git changes at a glance. If your provider reports a usage allowance, you can see how much you have left. Both Midnight (dark) and Zenith (light) frame tool results in expandable cards.

![The same Pi session in Midnight on the left and Zenith on the right, with an expanded file card and the status line below](docs/midnight-and-zenith.png)

## What it needs

- macOS or Linux.
- [Pi](https://pi.dev) 1.5.0 or later.
- Node 22.19 or later, which Pi needs, and npm.
- Git 2.11 or later to show the branch on the status line, and 2.31 or later for the change marks. To [choose your own label and color](#choose-your-label-and-color), you also need Git to clone the repository, or [a source archive](#install-without-cloning).

## Install

```sh
pi install npm:pi-midnight
```

Start `pi`, open `/settings`, select **Theme** and choose Midnight or Zenith. The status line and the model line work with any theme.

### Choose your label and color

To pick your own label and label color, set up from a copy of the repository instead:

```sh
git clone https://github.com/benjamindubin/pi-midnight.git
cd pi-midnight
script/setup
```

Press Enter to keep the defaults (Midnight, your login name, and amber), or pick Zenith and your own label and color. The label color also colors headings, the bracket beside your messages and the VS Code accents. If you already ran `pi install npm:pi-midnight`, setup keeps that installation. Otherwise, Pi loads the package from this folder, so keep it in place.

Setup asks before changing [VS Code colors, font, box drawing or terminal titles](docs/settings.md#vs-code-settings). For the optional JetBrains Mono font, setup can use Homebrew on macOS. If you use Codex, setup may also offer to [refresh usage while Pi is closed](docs/reference.md#the-scheduled-refresh).

### Install without cloning

On GitHub, open [Releases](https://github.com/benjamindubin/pi-midnight/releases) and download the source archive for [`v1.1.2`](https://github.com/benjamindubin/pi-midnight/releases/tag/v1.1.2) rather than the `main` branch, which may hold unreleased code. Extract it, run `script/setup` in that folder and keep the folder in place.

## Use

Start `pi` or run `/reload` in an open session. Look for your label beside the folder on the status line.

Press Ctrl+O to expand or collapse all tool output. In fullscreen mode, click a card or command box to toggle just that one.

### Commands and shortcuts

Run setup commands from the folder you cloned or extracted. pi-midnight adds no slash commands to Pi.

| Command or key | What it does |
|---|---|
| `script/setup` | Installs pi-midnight and sets up the theme, label and label color |
| `script/setup --reconfigure` | Changes the theme, label or label color and revisits VS Code choices |
| `script/setup --answers FILE` | Reads [setup choices](docs/settings.md#answers-file) from a JSON file |
| `script/setup --check` | Checks the installation and reports differences without changing anything |
| `script/setup --restore-pi-theme` | Restores your previous Pi theme if Midnight or Zenith is still selected |
| `script/setup --restore-vscode` | Restores the VS Code settings that setup or Pi changed |
| `script/setup --uninstall` | Undoes setup's changes without [removing the npm package](#uninstall) |
| `script/setup --help` | Lists these options without changing anything |
| `script/setup --uninstall --keep-settings` | Undoes setup's changes but keeps `pi-midnight.json` |
| [`bin/pi-midnight-usage --write`](docs/reference.md#pi-midnight-usage) | Saves one ChatGPT usage reading from Codex |
| Ctrl+O | Expands or collapses tool output |

To change folder labels, status colors or tool displays, edit [pi-midnight.json](docs/settings.md#pi-midnightjson), then run `/reload` in Pi. If you edit [label or activity colors](docs/settings.md#activity-colors), run `script/setup` first.

### Read the status and model lines

In `WORK  my-project | fix-login on * main [!?^]`, `WORK` is your label, `my-project` is the folder, `fix-login` is the session and `main` is the branch. See [Git marks](docs/reference.md#git-marks) and [context and token counts](docs/reference.md#status-line).

The [model line](docs/reference.md#model-line) shows the provider and how you're billed. An allowance such as `5 Hour: 60% (1 Hour, 27 Minutes)` means you have 60% left and the window resets in 1 hour and 27 minutes.

For ChatGPT, run `/login openai-codex` in Pi and select a model tagged `[openai-codex]`. One sign-in covers chat and usage. If you already use `/login openai`, you can get usage figures from the signed-in Codex command-line program instead. [Check which account supplies the figures](docs/reference.md#usage-figures).

### Get help

If the brackets beside your messages look broken in VS Code, set `terminal.integrated.gpuAcceleration` to `"auto"` in VS Code's settings. Pi [asks once](docs/settings.md#the-question-inside-pi) to do this for you, but it can't see the setting over a remote connection.

If you set up from a copy of the repository, run `script/setup --check` there. It reports what is wrong and changes nothing. If you open an issue, include your Pi version, terminal, theme and steps to reproduce the problem. Replace private paths and text with examples.

## Limits

- If two packages replace Pi's status line or input box, the last one loaded wins.
- The MCP count shows configured servers, not active connections.
- Only [supported providers](docs/reference.md#providers-and-billing) and [packages that report usage](docs/for-package-authors.md) supply allowance figures.

## Run the tests

Use a Git checkout with Git on your `PATH`, Node 22.19 or later and Python 3.9 or later. The checks look for Pi in the global npm folder. If yours is elsewhere, [name its folder](docs/reference.md#tests).

```sh
script/test               # checks and unit tests
script/test --installed   # also tests setup and the installed Pi in a terminal
```

The [tests](docs/reference.md#tests) don't call a model or change an account.

## Uninstall

From the folder where you ran setup:

```sh
script/setup --uninstall
```

This unregisters a checkout, restores your previous theme and VS Code settings, preserves later edits and removes JetBrains Mono if setup installed it. Add `--keep-settings` to keep `pi-midnight.json`.

If you installed via npm, run `pi remove npm:pi-midnight` after undoing setup.

If you used npm alone and never ran setup, run only that removal command. If you let Pi turn on VS Code's terminal GPU acceleration, also set `terminal.integrated.gpuAcceleration` back to `"off"` yourself. If `terminal.integrated.customGlyphs` was `false` before, set that back too.

Restart Pi when you're done.

If [uninstall](docs/reference.md#uninstall) reports a change it couldn't undo, fix the cause and run it again.

## Works well with

These packages work beside pi-midnight. Each is optional: pi-midnight needs none of them, and none of them needs pi-midnight.

- [pi-claude-sub](https://github.com/benjamindubin/pi-claude-sub) lets Pi use a Claude subscription. The model line then shows how much of your Claude plan is left.
