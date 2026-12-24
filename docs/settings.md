# Settings

pi-midnight keeps your choices in `pi-midnight.json` in Pi's agent folder. That folder is `~/.pi/agent` by default, or the folder that `PI_CODING_AGENT_DIR` names when it is set. Setup writes the file from your answers. You can also write or edit it yourself. After editing `theme` or `usageRefreshMinutes`, run `script/setup`. After editing colors, follow the [theme update instructions](#activity-colors). For other changes, run `/reload` in Pi.

## pi-midnight.json

| Key | Value | Default | Setup asks |
|---|---|---|---|
| `theme` | The theme setup selects in Pi: `Midnight` (dark) or `Zenith` (light) | `Midnight` | Yes |
| `label.text` | The short name that starts the status line | Your login name, as the system reports it | Yes |
| `label.color` | Your label color, such as `#FF0033`. It colors the label on the status line, headings in replies, the labels of the packages whose [activity color](for-package-authors.md#activity-colors) is `label`, the bracket beside your own messages, and optional VS Code accents | Amber `#FFB347` | Yes |
| `folders` | A list of `{ "path", "text", "color" }`: a label and color for a folder and every folder below it | No folder labels | No |
| `keepStatusColors` | Status keys for extensions whose text should keep its original colors. Other extensions' status text appears in gray. Context meters keep their own colors. | None | No |
| `keepToolDisplays` | Tool names that keep their own display instead of a card. A short name such as `search` also matches a prefixed one such as `mcp__server__search` | None | No |
| `activityColors` | A map from a package's npm name to a label color for its cards, such as `#168A7A`. Zenith darkens a color that is too light to read on white | None | No |
| `localProviders` | A map from a provider id to `true` or `false`. `true` treats the provider as local unless a usage snapshot or OAuth sign-in applies, and `false` turns off automatic local detection for that provider | Automatic detection for zero-cost models on a local, LAN, or tailnet (private Tailscale network) server | No |
| `codexUsageFile` | Where the [ChatGPT usage file](for-package-authors.md#chatgpt-usage-file) goes: an absolute path, a path starting with `~/`, or `false` for no file, even when another setting is invalid | `pi-midnight/openai-codex-usage.json` in the state folder (`$XDG_STATE_HOME` when it is an absolute path, else `~/.local/state`) | No |
| `usageRefreshMinutes` | How often the [scheduled refresh](reference.md#the-scheduled-refresh) runs `pi-midnight-usage --write`, in whole minutes. `0` removes the job at the next setup | `15` | No |

This example keeps the `task_list` tool's own display and gives cards from `example-cards` a green label:

```json
{
  "label": { "text": "WORK", "color": "#FF0033" },
  "folders": [{ "path": "~/projects/client-a", "text": "Client A", "color": "#3B68B8" }],
  "keepStatusColors": ["build-status"],
  "keepToolDisplays": ["task_list"],
  "activityColors": { "example-cards": "#168A7A" },
  "localProviders": { "ollama": true }
}
```

When two folder labels apply, the deeper folder wins. A folder path can start with `~`. Folder labels use the folders of the computer where Pi runs.

On first setup, choose `Midnight` or `Zenith`, your status-line label, and its color. Press Enter at any question to take the suggested answer (Midnight, your login name, and amber). Run `script/setup --reconfigure` to change them later.

You can also edit `pi-midnight.json` or supply an answers file. Reconfiguring preserves the settings you edit only in the file. `script/setup --answers FILE` changes those settings only when your answers supply new values.

## Answers file

`script/setup --answers FILE` reads your choices from a JSON file without asking about the theme or label. A setting you leave out keeps its saved value, or its default when none is saved. In a terminal, it can still ask about [VS Code settings](#vs-code-settings) you omit from `vscode` and the optional usage refresh described below.

For a white terminal without changing the editor, use:

```json
{
  "theme": "Zenith",
  "label": { "text": "WORK", "color": "#8E5000" },
  "vscode": { "terminalColors": true, "font": false, "glyphs": false, "window": false, "tabTitle": false }
}
```

Add `"usageRefreshJob": true` to install the [scheduled refresh](reference.md#the-scheduled-refresh) of the ChatGPT usage file, or `false` to leave it out and remove one setup installed before. Setup does not save this key in `pi-midnight.json`. If you omit it, setup can ask in a terminal when Codex and a supported scheduler are available.

Without a terminal and without `--answers`, setup installs the package and selects the theme. It saves no answers and changes nothing new in VS Code. If your theme or label color changed since setup last set the VS Code colors, it puts your earlier VS Code colors back. If no answers are saved yet, it prints the defaults the status line uses. Saved answers stay in effect.

## Tool displays

A tool that tells Pi it draws its own frame (`renderShell: "self"`) keeps its display with no setting. Pi's own file tools are the exception: `read`, `write`, `edit`, `grep`, `find`, and `ls` get pi-midnight's card unless `keepToolDisplays` names them. Name a tool in `keepToolDisplays` when it draws a frame without saying so.

Pi's `bash` and `powershell` tools always keep their command boxes. A tool whose name only ends in one of those, such as `mcp__server__bash`, gets an ordinary card.

## Activity colors

Each kind of activity has its own label color: blue for file tools, orange for skills, and gray for other tools. [Activity colors](for-package-authors.md#activity-colors) lists the shared keys. Add a package name and color to `activityColors` as in the [settings example](#pi-midnightjson).

If you set any `activityColors` or choose a `label.color` other than `#FFB347`, setup writes `themes/Midnight.json` and `themes/Zenith.json` in Pi's agent folder. Omit `label.color` to use each theme's own amber. Setting it to `#FFB347` has the same effect. Zenith displays that default as `#8E5000`, but entering `#8E5000` yourself selects a custom color for both themes.

Pi loads one theme per name. Setup sets this package's `themes` filter in Pi's `settings.json` to `[]` so Pi loads your copies instead. Setup records the earlier filter. pi-midnight updates both copies when the themes or your colors change.

| Situation | What setup does |
|---|---|
| `activityColors` is empty and `label.color` is absent or `#FFB347` | Removes both theme copies and restores the earlier `themes` filter, including an empty list. Other filters on the entry stay as you set them. |
| You changed the `themes` filter yourself since | Keeps your value and says so when setup runs again, when `--check` runs, and when setup removes the theme copies. Pi may also load the package's own themes. |
| A `Midnight.json` or `Zenith.json` that setup did not write is already in the folder | Leaves it alone and stops. |
| `script/setup --uninstall` | Removes both theme copies. For an npm installation, setup restores the earlier filter unless you edited it. For a checkout, Pi removes the whole entry. |

`script/setup --check` reports whether both theme files and the filter are in place, and prints a note when it keeps a `themes` filter you changed yourself.

After you edit `label.color` or `activityColors` in `pi-midnight.json`, run `script/setup` to update both themes. Then run `/reload` in Pi.

## Pi's settings file

To select the theme, setup sets one key, `theme`, in Pi's `settings.json` in the agent folder, or adds the key when the file has none. Apart from the `themes` filter above, setup's own edits change nothing else in the file, including other keys and formatting inside this package's entry. Setup prints the file, the key and the value it replaced. Installing the package runs Pi's own `pi install`, which rewrites the whole file in Pi's format.

`script/setup --restore-pi-theme` sets `theme` back to the value it had before setup chose `Midnight` or `Zenith`, or removes the key if the file had none. It does this only while `theme` is still `Midnight` or `Zenith`. If you have chosen another theme since, it changes nothing. The package stays installed.

## VS Code settings

Setup offers four independent choices for either theme, plus a fifth when VS Code has terminal GPU acceleration or custom glyphs turned off. You can match just the terminal or the whole window. Each question names the VS Code settings file. Setup preserves comments and unrelated settings.

Run `script/setup --reconfigure` to switch palettes. If you switch themes without accepting the new colors, setup restores the previous values for that group. Changing the theme inside Pi alone does not edit VS Code.

Setup asks about settings that differ. With `--reconfigure`, it also revisits settings it changed before. If the terminal or window colors it applied still match, setup asks whether to keep them. Answer no to restore the earlier values.

| Question | Answers key | What changes | If you press Enter |
|---|---|---|---|
| Terminal colors | `vscode.terminalColors` | A black terminal for `Midnight` or a white one for `Zenith`, with matching text, 16 shell colors, and cursor and selection colors from `label.color`. Setup sets `terminal.integrated.minimumContrastRatio` to `1` so VS Code leaves those colors alone. | Yes |
| Terminal font | `vscode.font` | `terminal.integrated.fontFamily`, to JetBrains Mono. Setup asks macOS whether it can use the font. If the font is missing, setup installs it on macOS with `brew install --cask font-jetbrains-mono`, and only when Homebrew confirms the font package is absent. On Linux it links to the download. If the files exist but macOS cannot use the font, setup and `--check` point to Font Book. Setup does not install a second copy. | Yes |
| Terminal box drawing | `vscode.glyphs` | Offered only when `terminal.integrated.gpuAcceleration` is `"off"` or `terminal.integrated.customGlyphs` is `false`. Sets whichever is disabled to `"auto"` or `true` so VS Code draws seamless user-message brackets and box lines itself. | Yes |
| Window colors | `vscode.window` | `Midnight` uses black surfaces and dark gray borders. `Zenith` selects VS Code's built-in `Light Modern` theme for syntax and controls, with a white editor and light gray side bar and tabs. Both take their accents from `label.color` (amber by default, adjusted for readability in `Zenith`). | No |
| Terminal tab title | `vscode.tabTitle` | `terminal.integrated.tabs.title`, to `"${sequence}"`, so VS Code shows the session name in its terminal side panel. Setup shows the current value before asking. | No |

After a change, setup prints a line such as `Changed 21 VS Code settings for the terminal colors in <file>. Run script/setup --restore-vscode to put your previous VS Code settings back.` If you answer no, setup remembers. `script/setup --reconfigure` asks again, and a no there puts that group back. `script/setup --check` names every setting each group would change, or has changed.

`script/setup --restore-vscode` puts every VS Code setting that setup or Pi changed back to its earlier value, and removes the ones that were not there. A setting you changed yourself since keeps your value, and setup names it. Setup does not offer these settings again unless you run `script/setup --reconfigure`.

### The question inside Pi

Updating the package does not run setup, so Pi asks about terminal GPU acceleration too. It asks when it starts in a VS Code terminal and `terminal.integrated.gpuAcceleration` is `"off"`. Yes makes the terminal box drawing change in the table above. VS Code redraws the brackets at once, and `script/setup --restore-vscode` puts your earlier value back.

Pi asks once. No, or Esc, is remembered. So is an answer you gave in setup, and Pi does not ask again if you turn the setting off after a yes. `script/setup --reconfigure` still asks. If Pi ends before you answer, it asks at the next start.

Pi does not ask over SSH, because the settings file is on your own computer. It does not ask in VS Code Insiders or in another editor built on VS Code, because each keeps its settings in a different file. On Linux, Pi recognizes VS Code by its built-in Git support and does not ask when that is turned off. To be asked in one of those editors, set `PI_MIDNIGHT_VSCODE_SETTINGS` to the path of its settings file.
