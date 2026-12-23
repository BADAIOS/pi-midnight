# pi-midnight

This package supplies the `Midnight` and `Zenith` themes, status and model lines, input box, tool and notice cards, command boxes, working marks and message brackets. `README.md` describes it for users. This file is for changing it.

## Writing

- README, CHANGELOG and docs are for people: use the `technical-writing` and `unslop` skills when installed.
- AGENTS.md, prompts and skills are for agents: use `writing-for-agents` when installed, and `skill-writing` too for a skill.
- One idea per paragraph, at most 100 words; detail goes on the reference page.
- Match the siblings of anything you add; name nothing that will go out of date.
- When behavior changes, rewrite the sentences that describe it, and check each against the code.

## Build on Pi's supported interfaces

Use Pi's supported extension interfaces. For example, set the status line with `ctx.ui.setFooter`, the title with `ctx.ui.setTitle` and the editor with `ctx.ui.setEditorComponent`. Use `ctx.getContextUsage` for the meter and `getLanguageFromPath` and `highlightCode` for highlighted file cards. If no supported interface exists, keep Pi's own display and describe the limitation.

One intentional exception: `extensions/notification-cards.ts` wraps `showWarning`, `showError`, and `showExtensionError` on Pi's `InteractiveMode.prototype`, and `updateContent` on Pi's `AssistantMessageComponent.prototype` for the error below a failed or cut-off reply, to draw warnings and errors as cards. It edits no Pi file, takes the wrappers off at `session_shutdown` and before a new instance wraps, and falls back to Pi's own text whenever the methods or the notice they add differ from the shape it expects. Keep every fallback, and add no other reach past Pi's supported interfaces.

Leave `mcp_servers_change` unhandled. Handling it would make this package responsible for connecting MCP servers, and that is the job of Pi's built-in MCP support.

## Layout

| Entry or check | Reason |
|---|---|
| `## Works well with` | No public companion to link yet. When a pairing is available, describe it at the end of the README and remove this exception. |

## Where to look

| Path | Holds |
|---|---|
| `extensions/theme.ts` | The wiring from Pi events to the status line, input box, model line, message bracket, and working line |
| `lib/layout.mjs` | Status-line rows, the model line, and the message bracket. They return lines, and set the background that `lib/colors.mjs` checks fixed colors against from the theme they are given. The bracket draws the message with Pi's Markdown renderer and hands Pi each drawn row as one code span, the spans joined by hard line breaks. The comment on `userMessageWithBracket` holds why Pi shows each row unchanged; keep those mechanics there, and keep `docs/reference.md` to what a user sees and copies |
| `test/helpers/cells.mjs` | Reads drawn rows back as styled cells, and compares the bracket's rows with Pi's own drawing of the same message, cell for cell. Use it for any test of how a message looks inside the bracket |
| `test/helpers/processes.mjs` | `exited(pid)`: whether a process a test started has ended, counting one that waits for its parent to collect it. A test waits for this, never for a process to leave the process list, which depends on whether its adopter collects it |
| `test/helpers/codex-stand-in.mjs` | A stand-in Codex program written fresh for a test. No test starts the real one |
| `test/visual/run.mjs`, `test/visual/pty-run.py`, `test/visual/parts.mjs` | The real-terminal checks. `run.mjs` holds every scenario and its check. `pty-run.py` runs Pi in a pseudo-terminal, and ends a capture once Pi has drawn the texts `run.mjs` passes it with `waitFor`: a reference's rows, or the texts the check looks for. Give every new capture its texts. `parts.mjs` divides the scenarios among the `part-N.test.mjs` files that `script/test --installed` runs |
| `test/integration/setup-tests.mjs`, `test/helpers/test-parts.mjs` | The setup tests, in parts marked `part(n)`. `setup-N.test.mjs` runs part N, so the parts run at the same time. The tests of part 1 share one agent folder and run in order. A test in a later part makes its own with `freshEnv()`, so a new test goes in any later part |
| `test/helpers/temp-dir.mjs`, `script/temp-left` | The one way a test makes a temporary folder: `tempDir(prefix)` inside a test, removed when that test ends, and `processTempDir(prefix)` for a folder the whole file or a script outside the tests uses, removed when the process exits. `script/test` gives the tests a `TMPDIR` of their own and fails, naming each entry, when a test leaves anything in it |
| `lib/quota.mjs` | How the model is paid for, and the allowance windows |
| `lib/usage-readers.mjs`, `extensions/usage.ts` | The model line's usage controller: which reading it shows, published on Pi's event bus |
| `lib/codex-usage-file.mjs`, `bin/pi-midnight-usage` | The ChatGPT usage file: the record a session or the command writes, where it goes, and the headless refresh through the shared reader. `docs/for-package-authors.md`, "ChatGPT usage file", is its contract; change the two together |
| `lib/usage-refresh-job.mjs` | The scheduled refresh setup offers: its LaunchAgent or systemd files, and how setup starts and removes it |
| `lib/subscription-usage-reader.mjs`, `lib/subscription-usage-reader.json` | The Grok and ChatGPT usage readers, which other packages copy unchanged. Before changing either file, read [the shared reader's guide](docs/for-package-authors.md#shared-subscription-usage-reader): it holds the binding rules and the version and digest steps |
| `lib/command-card.mjs`, `extensions/command-card.ts` | Command boxes |
| `extensions/notification-cards.ts` | Warning and error cards: the one reach past Pi's supported interfaces, described above. `test/visual/run.mjs` checks the cards on Midnight and Pi's light theme against `reference/notice-*.json` |
| `extensions/terminal-cards.ts` | Tool cards. Pi's shell tools, tools that draw their own frame (`renderShell: "self"`) other than Pi's own file tools, and the names in the `keepToolDisplays` setting keep their own display |
| `lib/activity-colors.mjs` | Each activity's label color, read from the active theme's `vars`. `docs/for-package-authors.md` holds the copy other packages use |
| `lib/user-theme.mjs` | Both theme copies that setup writes for `activityColors` or a custom `label.color` and refreshes at session start |
| `lib/provider-marks.mjs`, `lib/provider-marks.json`, `script/marks-digest` | The company marks, shared with other packages: they vendor the file unchanged and check its sha256. Change the marks only here, raise the version in the file's header, and run `script/marks-digest --write` |
| `lib/card-colors.mjs`, `lib/card-colors.json` | The shared card colors: the frame's color token and a label's readable shade of its own color, each by a contrast rule. Shared with other packages and changed as the marks are: raise the version in the file's header, then run `script/marks-digest --write` |
| `lib/mcp.mjs` | The MCP count, following Pi's own acceptance rules |
| `lib/vscode.mjs`, `script/setup.mjs` | Setup and the VS Code terminal settings |
| `lib/vscode-record.mjs` | The undo record for a change to VS Code's settings file. Setup and the question inside Pi both write through it |
| `lib/vscode-question.mjs`, `extensions/vscode-gpu.ts` | The question inside Pi about VS Code's terminal GPU acceleration: when Pi asks, and what each answer saves |
| `docs/for-package-authors.md` | The events other packages send. Update it when an event format changes. |
| `script/check`, `script/check-package.mjs`, `biome.jsonc`, `tsconfig.json`, `tsconfig.mjs.json`, `tsconfig.test.json`, `ruff.toml` | Format, lint, type, package, security, secret, and dependency checks, run by `script/test` beside the tests |
| `.github/workflows/check.yml`, `.github/workflows/publish.yml` | Continuous integration and tag-triggered npm Trusted Publishing, gated by the `release` environment |

## Change it

1. Make the change, with a unit test that fails without it.
2. Run `script/test` while you work. The standard Node pool runs `script/check` beside the tests and prints the output of a failed job. Run one file with `script/test --only test/unit/test-script.test.mjs`. `script/check` lists its checkers in its header. A missing system checker is skipped with a note. Under `CHECK_REQUIRE_ALL=1`, as in CI, it fails instead. `script/test` runs every test file in one pool with `COLORTERM=truecolor`, so the exact colors match in any terminal. `node_modules/.bin/biome check --write` fixes format and import order.

   Biome and TypeScript install with the dev dependencies. Ruff, mypy, and Bandit run pinned through uv. Semgrep downloads its default, secrets, and command-injection rule packs each time `script/check` runs. Never commit a copy: their license allows only internal use and forbids distributing them.

   `script/test` starts each unit file with `test/helpers/test-runtime.mjs`. That module loads `test/helpers/pi-runtime.mjs`, which supplies Pi's modules and gives each test process an empty Pi agent folder (`PI_CODING_AGENT_DIR`), so no test reads your settings or rewrites your theme copy. The setup and real-terminal tests in `test/integration` and `test/visual` run `pi` from `PATH` without the unit runtime. The pool gives every job its own `HOME` and `TMPDIR`.

   `pi-runtime.mjs` and the type check find Pi in the global npm folder that `npm root -g` prints. To use a Pi installed somewhere else, set `PI_TEST_PACKAGE_DIR` to the folder of its `@earendil-works/pi-coding-agent` package.
3. If the status line or input box looks different, a real-terminal check fails. Run `node test/visual/run.mjs --show` to see the rows. Re-capture with `--update` only for an intended change to the look, and say what changed in the commit message. Add a new scenario's name to one part in `test/visual/parts.mjs`. A unit test fails until every scenario is in exactly one part.
4. For a new setup question, update the preference in `repo.json`, the prompt and preview in `script/setup.mjs`, and the matching check in `validateSettings` or `validateVscodeAnswers`. Describe the choice in `docs/settings.md`. If it affects installation, update the README's Install section too.
5. The change is done when `script/test --installed` passes and the checks, unit tests, setup tests, and real-terminal checks all ran. A successful exit with installed-program tests skipped is not a pass for those groups.

Two rules hold for every commit. Setup writes each undo entry to `pi-midnight.install.json` before it touches the system, so `--uninstall` can undo an interrupted setup, including a font it installed. Code, tests, and references use placeholder paths such as `~/projects/client-a`, never real ones.


## Platforms and tests

Before committing, check the changed behavior with the smallest relevant test. For wording alone, check the edited passage. Run installed tests when the change depends on the installed program. Before merging, verify the required checks on the final commit. Run `script/test --installed` to exercise the installed program locally.

- **Languages.** TypeScript for the extensions and a test fixture, plain JavaScript for `lib/`, `script/`, and the tests, Python for the real-terminal helper, and POSIX `sh` for `script/`.
- **Platforms.** Supports macOS and Linux. macOS font setup tests run only on macOS; the remaining integration tests run on both macOS and Linux.
- **CI.** The workflow runs `script/test` and `script/test --installed --only integration` on Linux on every push. To avoid using macOS minutes on every branch, it runs `script/test --installed --only integration` on macOS after merge to `main` and on manual runs. The final `check` job requires Linux to pass and accepts a pass or a skip on macOS.
- **Test groups.** See [Change it](#change-it) for the credential-free and installed-Pi runs. There are no live runs.

## Release

Use semantic versioning. Between releases, record user-facing changes under `## [Unreleased]` in `CHANGELOG.md`. Internal test, CI, and tooling pull requests land on `main` without a release.

When cutting a release, update `CHANGELOG.md` with a dated `## [X.Y.Z] - YYYY-MM-DD` heading and update `version` in `repo.json`, `package.json`, and `package-lock.json` in one commit. Update the README's Install without cloning section to name and link the new tag and distinguish it from unreleased code. After `script/test`, `node script/check-package.mjs --release`, and the GitHub Actions `check` workflow pass on that `main` commit, confirm npm Trusted Publishing is enabled for this repository (`publish.yml` and environment `release`) on npmjs.com, then tag `vX.Y.Z` and push the tag. `.github/workflows/publish.yml` runs `verify` and pauses on the `release` environment until a required reviewer approves publishing to npm.
