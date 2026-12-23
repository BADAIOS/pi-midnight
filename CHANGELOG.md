# Changelog

## [Unreleased]

- Show the error below a reply that failed or was cut off as a red error card, like Pi's other errors. It was plain red text.

## [1.1.1] - 2026-12-22

- Fix gaps in the brackets beside your messages when VS Code's terminal GPU acceleration is `"off"`. Pi now asks once to turn it on. If you say no, Pi doesn't ask again. `script/setup --restore-vscode` puts back a change you accept.
- In `script/setup`, pressing Enter at the terminal box-drawing question now turns on GPU acceleration and custom glyphs. It used to leave them off, which kept the gaps.
- Say when Codex's ChatGPT sign-in has expired, which used to stop ChatGPT usage figures without a word. Pi warns once in a session, and `pi-midnight-usage` and `script/setup --check` name the problem. Each says to run `codex login`.

## [1.1.0] - 2026-12-22

- Add Linux support alongside macOS and run the installed integration tests on Linux in CI.
- Ask for the status-line label and accent color during first-time interactive `script/setup` (Enter keeps the login name and amber defaults).
- Draw the user-message bracket's top thin line with `▁` (`U+2581`) on its own row above a blank band row instead of `▔` (`U+2594`), eliminating top-corner misalignment in Menlo and macOS Terminal.app while keeping copy-clean text rows.
- Detect disabled VS Code terminal GPU acceleration (`terminal.integrated.gpuAcceleration: "off"`) and custom glyphs (`terminal.integrated.customGlyphs: false`) in `script/setup` and `script/setup --check`, and offer a reversible switch so VS Code draws seamless brackets and box lines.
- Fix the zombie-process unit test fixture to work on macOS with Python 3.9 through 3.12 (`#5`).

## [1.0.0] - 2026-12-22

This is the first public release of pi-midnight. See the [README](README.md) for features, installation and settings.
