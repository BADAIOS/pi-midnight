# Changelog

## [1.2.0] - 2026-12-26

- **Security:** someone who could write to the opened folder while pi-midnight read it, for example on a shared or synced folder, could still start a program there. pi-midnight now compares the files in an empty repository of its own, which never knows a program that the folder names. Versions 1.0.0 to 1.1.2 are affected. Update if you open folders that others can change. The [reference](docs/reference.md#git-marks) names the rare cases that stay open.
- In a folder you trust with Pi's `/trust`, the change marks are now exactly what `git status` reports, also with Git LFS and for changes inside a submodule. Git then starts the programs that the folder and its submodules name, as it does in a terminal. This includes folders you trusted before this version. The [reference](docs/reference.md#exact-marks-in-a-folder-you-trust) says what your decision has to cover.
- `[no marks]` is now rare. A Git setting that pi-midnight does not know, an unusual filter name, a very large Git config, and a partial clone with a Git older than 2.45 no longer take the marks away.
- When Pi exits while the marks are read, the Git processes that pi-midnight started end too. Before, a Git process that waited for a file could keep running.

## [1.1.2] - 2026-12-24

- **Security:** opening a folder in Pi could start a program from that folder. The status line runs `git status` there, and the folder's own Git config could name a program. pi-midnight now turns those off for its own Git calls. A plain `git clone` does not copy such a config, but an archive or a shared folder can hold one. Versions 1.0.0 to 1.1.1 are affected.
- **Security:** with a relative or empty `PATH` entry, a program named `git` in the opened folder could run, even in a clone. With an OpenAI model, so could one named `node`, when Codex needs Node. pi-midnight now gives both only the absolute entries. Git also starts outside the opened folder and gets only the variables the [reference](docs/reference.md#git-marks) lists. The path-like ones among them, such as `DEVELOPER_DIR` on a Mac and `LD_LIBRARY_PATH` on Linux, are passed with only their absolute entries, because a relative one would lead Git into that folder. Versions 1.0.0 to 1.1.1 are affected.
- **Security:** the name of a folder, a branch, a session or a model can hold codes that a terminal obeys, such as one that writes your clipboard. pi-midnight drew them unchanged, and those inside a link in an error or a warning. It now removes them. Versions 1.0.0 to 1.1.1 are affected.
- Known limit: these protections assume the folder does not change while pi-midnight reads it. On a shared or synced folder that another computer or a sync client can write, a filter added during a read can still start a program. A folder that does not change is safe. A later version closes this.
- In a folder with a Git setting it does not know, pi-midnight shows the branch with `[no marks]`, as the [reference](docs/reference.md#git-marks) describes.
- The change marks are now read without Git filters. In a repository that uses Git LFS, `!` shows right after you clone it, although nothing changed, until you or a tool runs `git status` there.
- The change marks now need Git 2.31. The branch still shows with an older Git.
- Show the error below a reply that failed or was cut off as a red error card, like Pi's other errors. It was plain red text. A reply you stop yourself keeps Pi's plain line.
- The scheduled refresh keeps running after Homebrew upgrades Node. It used to stop once Homebrew deleted the old version. If you set it up before, run `script/setup` again. `script/setup --check` now reports a scheduled program that is gone.
- `"codexUsageFile": false` holds when another setting in `pi-midnight.json` is invalid. The ChatGPT usage file used to be written then.
- A model run through Ollama or llama.cpp shows its own company's name and mark. All of them were shown as Meta's.
- `script/setup --check` writes `problem:` before each fault it finds. It wrote `missing:`, even when nothing was missing. When Node is too old, setup names the version Pi needs.
- Setup keeps a Pi or VS Code settings file that is a link, and keeps the file's permissions. It used to replace the link with a plain file that other accounts could read.
- `script/setup --restore-vscode` names a VS Code settings file that it cannot read and still restores the others. It used to end with a stack trace.
- `script/setup --answers FILE` keeps your saved theme, label and label color when the file leaves them out. It used to replace them with the defaults.
- `script/setup --help` lists the options. Setup now stops at an option it doesn't know and changes nothing. A mistyped option used to install the package, and `--uninstall --keep-setting` used to delete your settings.

## [1.1.1] - 2026-12-22

- Fix gaps in the brackets beside your messages when VS Code's terminal GPU acceleration is `"off"`. Pi now asks once to turn it on. If you say no, Pi doesn't ask again. `script/setup --restore-vscode` puts back a change you accept.
- In `script/setup`, pressing Enter at the terminal box-drawing question now turns on GPU acceleration and custom glyphs. It used to leave them off, which kept the gaps.
- Say when Codex's ChatGPT sign-in has expired, which used to stop ChatGPT usage figures without a word. Pi warns once in a session, and `pi-midnight-usage` names the problem. So does `script/setup --check` when the scheduled refresh is installed. Each says to run `codex login`.

## [1.1.0] - 2026-12-22

- Add Linux support alongside macOS and run the installed integration tests on Linux in CI.
- Ask for the status-line label and its color during first-time interactive `script/setup` (Enter keeps the login name and amber defaults).
- Line up the top corner of the bracket beside your messages in the Menlo font and in macOS Terminal.app. Copied message rows still hold no bracket characters.
- Detect disabled VS Code terminal GPU acceleration (`terminal.integrated.gpuAcceleration: "off"`) and custom glyphs (`terminal.integrated.customGlyphs: false`) in `script/setup` and `script/setup --check`, and offer a reversible switch so VS Code draws seamless brackets and box lines.

## [1.0.0] - 2026-12-22

This is the first public release of pi-midnight. See the [README](README.md) for features, installation and settings.
