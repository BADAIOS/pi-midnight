# Changelog

## [Unreleased]

- Ask for the status-line label and accent color during first-time interactive `script/setup` (Enter keeps the login name and amber defaults).
- Draw the user-message bracket's top arm with `▁` (`U+2581`) on its own row above a blank spine row instead of `▔` (`U+2594`), eliminating top-corner misalignment in Menlo and macOS Terminal.app while keeping copy-clean text rows.
- Detect disabled VS Code terminal GPU acceleration (`terminal.integrated.gpuAcceleration: "off"`) and custom glyphs (`terminal.integrated.customGlyphs: false`) in `script/setup` and `script/setup --check`, and offer a reversible switch so VS Code draws seamless brackets and box lines.

## [1.0.0] - 2026-12-22

This is the first public release of pi-midnight. See the [README](README.md) for features, installation and settings.
