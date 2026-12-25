// Warning and error cards: Pi's own showWarning and showError, wrapped so each notice draws as a card, with Pi's own
// text whenever anything differs from the shape the wrapper expects.
import assert from "node:assert/strict";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { contrastRatio } from "../../lib/card-colors.mjs";
import { piRoot } from "../helpers/pi-runtime.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const sdk = await import("@earendil-works/pi-coding-agent");
const { Container, Spacer, Text, visibleWidth, stripTerminalSequences, getOsc8LinkAtColumn } = await import(
  "@earendil-works/pi-tui"
);
const themes = await import(join(piRoot, "dist/modes/interactive/theme/theme.js"));
// showExtensionError is private in Pi's types; the cards wrap it on the prototype all the same.
const piMode = /** @type {any} */ (sdk.InteractiveMode.prototype);
const {
  default: register,
  installNotificationCards,
  cardColors,
  TINT,
} = await import("../../extensions/notification-cards.ts");

const midnight = themes.loadThemeFromPath(new URL("../../themes/Midnight.json", import.meta.url).pathname);
themes.setThemeInstance(midnight);
const onMidnight = () => midnight;

/** An object with Pi's own showError, showWarning, and expansion methods, as Pi's interactive mode has them. */
function host(toolOutputExpanded = false) {
  const prototype = {
    showError: sdk.InteractiveMode.prototype.showError,
    showWarning: sdk.InteractiveMode.prototype.showWarning,
    showExtensionError: piMode.showExtensionError,
    toggleToolOutputExpansion: piMode.toggleToolOutputExpansion,
    setToolsExpanded: piMode.setToolsExpanded,
  };
  let renders = 0;
  const value = Object.assign(Object.create(prototype), {
    chatContainer: new Container(),
    loadedResourcesContainer: new Container(),
    pendingMessagesContainer: new Container(),
    outputPad: 1,
    toolOutputExpanded,
    showStatus() {},
    ui: {
      requestRender() {
        renders++;
      },
    },
  });
  return { prototype, value, renders: () => renders };
}

for (const [method, label, color] of [
  ["showError", "Error:", "255;0;51"],
  ["showWarning", "Warning:", "245;184;61"],
]) {
  test(`${method} draws a card in the theme's color, and Pi still adds and draws the notice once`, (t) => {
    const h = host();
    const cleanup = installNotificationCards(h.prototype, onMidnight);
    t.after(cleanup);
    const message = "Original failure details\nnext line and path ~/projects/client-a/example.ts";
    h.value[method](message);
    assert.equal(h.renders(), 1, "Pi's method still asks for one redraw");
    assert.equal(h.value.chatContainer.children.length, 2);
    assert.ok(h.value.chatContainer.children[0] instanceof Spacer);
    const component = h.value.chatContainer.children[1];
    component.setExpanded(true);
    for (const width of [80, 100, 120, 160]) {
      const lines = component.render(width);
      const plain = lines.map(stripTerminalSequences).join("\n");
      assert.match(plain, /▁/);
      assert.match(plain, /▔/);
      assert.match(plain, /▏ !/);
      assert.ok(lines[1].indexOf("\x1b[48;") < lines[1].indexOf("▏"), "the side strokes share the inside's fill");
      assert.ok(plain.includes(`! ${label}`));
      assert.ok(plain.includes("Original failure details"));
      assert.ok(plain.includes("client-a/example.ts"));
      assert.ok(lines.join("").includes(`\x1b[38;2;${color}m`), "the stroke is the theme's color");
      assert.ok(lines.join("").includes("\x1b[38;2;255;255;255m"), "the text is Midnight's strongest text color");
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.match(stripTerminalSequences(lines[1]), /^ ▏ +▕ $/, "one filled blank row above the text");
      assert.match(stripTerminalSequences(lines.at(-2)), /^ ▏ +▕ $/, "one filled blank row below the text");
      assert.ok(lines.join("").includes("\x1b[1m!\x1b[22m"), "only the exclamation mark is bold");
      assert.ok(!lines[0].includes("\x1b[48;"), "the top stroke has no fill");
      assert.ok(!lines.at(-1).includes("\x1b[48;"), "the bottom stroke has no fill");
      assert.ok(
        lines.every((line) => line.startsWith("\x1b[0m ")),
        "the left margin starts from a reset",
      );
      assert.ok(
        lines.every((line) => line.endsWith("\x1b[0m ")),
        "the right margin is the terminal's background",
      );
    }
    component.invalidate();
    cleanup();
    assert.ok(
      !component.render(80).map(stripTerminalSequences).join("\n").includes("▁"),
      "taking the wrappers off gives a drawn notice Pi's own text again",
    );
  });
}

const ENOENT =
  "ENOENT: no such file or directory, open '~/projects/client-a/sessions/2026-01-01T00-00-00-000Z_0001.jsonl'";
const builtInTheme = (name) => themes.loadThemeFromPath(join(piRoot, `dist/modes/interactive/theme/${name}.json`));

for (const [name, theme, stroke] of [
  ["Midnight", midnight, "255;0;51"],
  ["Pi's dark theme", builtInTheme("dark"), undefined],
  ["Pi's light theme", builtInTheme("light"), undefined],
]) {
  test(`an extension error draws as the same error card as showError's, on ${name}`, (t) => {
    themes.setThemeInstance(theme);
    t.after(() => themes.setThemeInstance(midnight));
    const h = host();
    t.after(installNotificationCards(h.prototype, () => theme));
    h.value.showExtensionError("<runtime>", ENOENT);
    assert.equal(h.renders(), 1, "Pi's method still asks for one redraw");
    assert.equal(h.value.chatContainer.children.length, 1, "Pi's method still adds its one component");
    const lines = h.value.chatContainer.children[0].render(100);
    const plain = lines.map(stripTerminalSequences);
    assert.equal(plain[0], "", "one blank row above the card, as showError's Spacer gives");
    const card = lines.slice(1);
    h.value.showError(`Extension "<runtime>" error: ${ENOENT}`);
    assert.deepEqual(
      card,
      h.value.chatContainer.children.at(-1).render(100),
      "the card showError draws for the same text",
    );
    assert.match(plain.join("\n"), /▏ ! Error: Extension "<runtime>" error: ENOENT/);
    const { stroke: rgb } = cardColors(theme, "error");
    assert.ok(
      lines.join("").includes(`\x1b[38;2;${stroke ?? rgb.join(";")}m`),
      "the stroke is the theme's error color",
    );
    assert.ok(lines.every((line) => visibleWidth(line) <= 100));
  });
}

test("an extension error with a stack keeps the stack lines as Pi draws them", (t) => {
  const own = host();
  own.value.showExtensionError(
    "command:example",
    ENOENT,
    `Error: ${ENOENT}\n    at handler (index.ts:3:9)\n    at run (runner.js:10:2)`,
  );
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  h.value.showExtensionError(
    "command:example",
    ENOENT,
    `Error: ${ENOENT}\n    at handler (index.ts:3:9)\n    at run (runner.js:10:2)`,
  );
  assert.equal(h.value.chatContainer.children.length, 2, "the notice and its stack, as Pi adds them");
  assert.match(
    h.value.chatContainer.children[0].render(80).map(stripTerminalSequences).join("\n"),
    /▏ ! Error: Extension/,
  );
  for (const width of [40, 80, 120])
    assert.deepEqual(
      h.value.chatContainer.children[1].render(width),
      own.value.chatContainer.children[1].render(width),
      "the stack lines are Pi's own",
    );
});

test("an extension error of another shape keeps Pi's own text, and the other notices still become cards", (t) => {
  const prototype = {
    showError: sdk.InteractiveMode.prototype.showError,
    showWarning: sdk.InteractiveMode.prototype.showWarning,
    // Another Pi version: a Spacer before the text.
    showExtensionError(path, error, _stack) {
      this.chatContainer.addChild(new Spacer(1));
      this.chatContainer.addChild(new Text(`Extension "${path}" error: ${error}`, 1, 0));
    },
  };
  t.after(installNotificationCards(prototype, onMidnight));
  const h = Object.assign(Object.create(prototype), {
    chatContainer: new Container(),
    outputPad: 1,
    ui: { requestRender() {} },
  });
  h.showExtensionError("<runtime>", ENOENT);
  const plain = h.chatContainer.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(plain.includes('Extension "<runtime>" error: ENOENT'));
  assert.ok(!plain.includes("▁"));
  h.showError("still a card");
  assert.ok(h.chatContainer.render(80).map(stripTerminalSequences).join("\n").includes("! Error: still a card"));

  // A method that takes other arguments, or none at all, is left as it is.
  for (const showExtensionError of [(_message) => {}, undefined]) {
    const other = { ...prototype, showExtensionError };
    const cleanup = installNotificationCards(other, onMidnight);
    assert.equal(other.showExtensionError, showExtensionError);
    assert.notEqual(other.showError, prototype.showError, "showError is still wrapped");
    cleanup();
  }
});

test("a notice drawn when the theme can no longer be read keeps Pi's own text", (t) => {
  const h = host();
  t.after(
    installNotificationCards(h.prototype, () => {
      throw new Error("stale");
    }),
  );
  h.value.showExtensionError("<runtime>", ENOENT);
  h.value.showError("plain");
  const plain = h.value.chatContainer.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(plain.includes('Extension "<runtime>" error: ENOENT'));
  assert.ok(plain.includes("Error: plain"));
  assert.ok(!plain.includes("▁"));
});

test("the inside is a tint of the stroke over the theme's background, and the text reads on it", () => {
  const builtIn = (name) => themes.loadThemeFromPath(join(piRoot, `dist/modes/interactive/theme/${name}.json`));
  const dark = builtIn("dark");
  const light = builtIn("light");
  for (const [name, theme, page] of [
    ["Midnight", midnight, [0, 0, 0]],
    ["dark", dark, [0, 0, 0]],
    ["light", light, [255, 255, 255]],
  ])
    for (const level of /** @type {const} */ (["warning", "error"])) {
      const { stroke, inside, text } = cardColors(theme, level);
      assert.deepEqual(
        inside,
        stroke.map((c, i) => Math.round(c * TINT + page[i] * (1 - TINT))),
        `${name} ${level}`,
      );
      assert.ok(contrastRatio(text, inside) >= 4.5, `${name} ${level}: text at ${contrastRatio(text, inside)}:1`);
    }
});

test("card interior uses vars.background, ignores HTML export.pageBg, and reloads when the file changes", () => {
  const dir = tempDir("notification-theme-");
  const path = join(dir, "custom.json");
  const themeJson = (name) =>
    JSON.parse(readFileSync(join(piRoot, `dist/modes/interactive/theme/${name}.json`), "utf8"));
  const darkJson = themeJson("dark");
  const lightJson = themeJson("light");
  const base = { $schema: "https://pi.dev/schemas/theme.schema.json", name: "Custom" };

  // HTML export.pageBg alone must not alter terminal card tinting.
  writeFileSync(
    path,
    JSON.stringify({
      ...base,
      appearance: "light",
      vars: lightJson.vars,
      colors: lightJson.colors,
      export: { pageBg: "#123456" },
    }),
  );
  const htmlOnlyLight = themes.loadThemeFromPath(path);
  const { stroke: lightStroke, inside: lightInside } = cardColors(htmlOnlyLight, "warning");
  assert.deepEqual(
    lightInside,
    lightStroke.map((c, i) => Math.round(c * TINT + [255, 255, 255][i] * (1 - TINT))),
    "export.pageBg does nothing on a light theme without vars.background",
  );

  // Explicit vars.background changes the tint and overrides export.pageBg.
  writeFileSync(
    path,
    JSON.stringify({
      ...base,
      appearance: "dark",
      vars: { ...darkJson.vars, background: "#1A2B3C" },
      colors: darkJson.colors,
      export: { pageBg: "#FDF6E3" },
    }),
  );
  const future1 = new Date(Date.now() + 10_000);
  utimesSync(path, future1, future1);
  const withVar = themes.loadThemeFromPath(path);
  const { stroke: errStroke, inside: errInside } = cardColors(withVar, "error");
  assert.deepEqual(
    errInside,
    errStroke.map((c, i) => Math.round(c * TINT + [0x1a, 0x2b, 0x3c][i] * (1 - TINT))),
    "uses vars.background and ignores export.pageBg",
  );

  // Updating the same path via a var alias and bumping mtime refreshes through themeVar.
  writeFileSync(
    path,
    JSON.stringify({
      ...base,
      appearance: "light",
      vars: { ...lightJson.vars, background: "canvas", canvas: "#FDF6E3" },
      colors: lightJson.colors,
    }),
  );
  const future2 = new Date(Date.now() + 20_000);
  utimesSync(path, future2, future2);
  const withAlias = themes.loadThemeFromPath(path);
  const { stroke: warnStroke, inside: warnInside } = cardColors(withAlias, "warning");
  assert.deepEqual(
    warnInside,
    warnStroke.map((c, i) => Math.round(c * TINT + [0xfd, 0xf6, 0xe3][i] * (1 - TINT))),
    "uses vars.background alias after mtime change",
  );

  // Without vars.background, falls back to shared themeBackground (white/black by appearance).
  const plainPath = join(dir, "plain.json");
  writeFileSync(
    plainPath,
    JSON.stringify({ ...base, appearance: "dark", vars: darkJson.vars, colors: darkJson.colors }),
  );
  const plainTheme = themes.loadThemeFromPath(plainPath);
  const { stroke: fallbackStroke, inside: fallbackInside } = cardColors(plainTheme, "error");
  assert.deepEqual(
    fallbackInside,
    fallbackStroke.map((c, i) => Math.round(c * TINT + [0, 0, 0][i] * (1 - TINT))),
    "falls back to black on a dark theme without vars.background",
  );

  // Unreadable sourcePath does not throw and falls back by appearance.
  const missingTheme = /** @type {any} */ ({
    appearance: "dark",
    sourcePath: join(dir, "missing.json"),
    colors: withVar.colors,
  });
  const { stroke: missStroke, inside: missInside } = cardColors(missingTheme, "error");
  assert.deepEqual(
    missInside,
    missStroke.map((c, i) => Math.round(c * TINT + [0, 0, 0][i] * (1 - TINT))),
    "falls back to black when sourcePath cannot be read",
  );
});

const leftClick = (y = 0) => ({
  type: "click",
  button: "left",
  x: 2,
  y,
  screenX: 2,
  screenY: y,
  width: 80,
  height: 5,
  shift: false,
  alt: false,
  ctrl: false,
});

test("multi-line warning and error cards follow toolOutputExpanded so the first ctrl+o changes visible state, and left click toggles", (t) => {
  for (const method of ["showWarning", "showError"]) {
    // Fresh session (toolOutputExpanded = false): card starts collapsed showing the summary line, and first ctrl+o expands it.
    const h = host(false);
    const cleanup = installNotificationCards(h.prototype, onMidnight);
    t.after(cleanup);
    h.value[method]("Summary headline\ndetail line one\ndetail line two");
    const component = /** @type {any} */ (h.value.chatContainer.children[1]);
    assert.equal(typeof component.setExpanded, "function", `${method}: supports Pi ctrl+o expansion`);
    assert.equal(typeof component.handleMouse, "function", `${method}: supports mouse click toggling`);

    const initial = component.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(initial.includes("Summary headline"), `${method}: first line readable when collapsed`);
    assert.ok(!initial.includes("detail line one"), `${method}: detail lines hidden initially when collapsed`);
    assert.ok(!initial.includes("detail line two"));
    assert.ok(initial.includes("▸"), `${method}: collapsed indicator shown initially`);
    assert.ok(!initial.includes("▾"), `${method}: expanded indicator hidden initially`);

    // First ctrl+o via Pi's own toggleToolOutputExpansion() visibly expands the card.
    h.value.toggleToolOutputExpansion();
    const afterFirstCtrlO = component.render(80).map(stripTerminalSequences).join("\n");
    assert.notEqual(afterFirstCtrlO, initial, `${method}: first ctrl+o changes visible state`);
    assert.ok(afterFirstCtrlO.includes("Summary headline"));
    assert.ok(afterFirstCtrlO.includes("detail line one"));
    assert.ok(afterFirstCtrlO.includes("detail line two"));
    assert.ok(afterFirstCtrlO.includes("▾"), "expanded indicator shown");
    assert.ok(!afterFirstCtrlO.includes("▸"), "collapsed indicator hidden when expanded");

    // Second ctrl+o collapses back.
    h.value.toggleToolOutputExpansion();
    const afterSecondCtrlO = component.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(afterSecondCtrlO.includes("Summary headline"));
    assert.ok(!afterSecondCtrlO.includes("detail line one"), "detail lines hidden when collapsed");
    assert.ok(!afterSecondCtrlO.includes("detail line two"));
    assert.ok(afterSecondCtrlO.includes("▸"), "collapsed indicator shown");

    // Right click and non-click events do not toggle.
    const rendersBefore = h.renders();
    assert.equal(component.handleMouse({ ...leftClick(1), button: "right" }), undefined);
    assert.equal(component.handleMouse({ ...leftClick(1), type: "move" }), undefined);
    assert.equal(h.renders(), rendersBefore);
    assert.ok(!component.render(80).map(stripTerminalSequences).join("\n").includes("detail line one"));

    // Left click expands and requests a render.
    assert.deepEqual(component.handleMouse(leftClick(2)), { handled: true });
    assert.equal(h.renders(), rendersBefore + 1);
    assert.ok(component.render(80).map(stripTerminalSequences).join("\n").includes("detail line one"));

    // Left click again collapses.
    assert.deepEqual(component.handleMouse(leftClick(2)), { handled: true });
    assert.equal(h.renders(), rendersBefore + 2);
    assert.ok(!component.render(80).map(stripTerminalSequences).join("\n").includes("detail line one"));

    // Narrow widths stay inside width when both expanded and collapsed.
    for (const expanded of [true, false]) {
      component.setExpanded(expanded);
      for (const width of [1, 2, 3, 4, 8, 12, 20, 80]) {
        assert.ok(
          component.render(width).every((line) => visibleWidth(line) <= width),
          `${method} expanded=${expanded} width=${width}`,
        );
      }
    }

    // After cleanup, Pi's own text returns and setExpanded / handleMouse are inert.
    cleanup();
    assert.equal(component.handleMouse(leftClick(2)), undefined);
    component.setExpanded(false);
    const stock = component.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(!stock.includes("▁"));
    assert.ok(stock.includes("detail line one"), "cleanup restores Pi's own text");

    // Already-expanded session (toolOutputExpanded = true): card starts expanded and first ctrl+o collapses it.
    const expandedHost = host(true);
    const cleanup2 = installNotificationCards(expandedHost.prototype, onMidnight);
    t.after(cleanup2);
    expandedHost.value[method]("Summary headline\ndetail line one");
    const expandedComponent = /** @type {any} */ (expandedHost.value.chatContainer.children[1]);
    const open = expandedComponent.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(open.includes("detail line one"), `${method}: starts expanded when toolOutputExpanded is true`);
    expandedHost.value.toggleToolOutputExpansion();
    const closed = expandedComponent.render(80).map(stripTerminalSequences).join("\n");
    assert.notEqual(closed, open, `${method}: first ctrl+o collapses when starting expanded`);
    assert.ok(closed.includes("Summary headline"));
    assert.ok(!closed.includes("detail line one"));
    cleanup2();
  }
});

test("single-line notices have no toggle indicator and ignore clicks", (t) => {
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  h.value.showWarning("Single line notice");
  const component = /** @type {any} */ (h.value.chatContainer.children[1]);
  const plain = component.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(plain.includes("Single line notice"));
  assert.ok(!plain.includes("▸") && !plain.includes("▾"), "no toggle mark on a single-line notice");
  assert.equal(component.handleMouse?.(leftClick(2)), undefined);
});

test("multi-line extension error folds only its message card and ignores clicks on the blank row above it", (t) => {
  const own = host();
  own.value.showExtensionError(
    "command:example",
    "Line one\nLine two",
    "Error: Line one\n    at handler (index.ts:3:9)",
  );
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  h.value.showExtensionError("command:example", "Line one\nLine two", "Error: Line one\n    at handler (index.ts:3:9)");
  const component = /** @type {any} */ (h.value.chatContainer.children[0]);
  assert.equal(typeof component.handleMouse, "function");
  assert.equal(component.handleMouse(leftClick(0)), undefined, "blank spacer row does not toggle");
  assert.deepEqual(component.handleMouse(leftClick(2)), { handled: true });
  const expanded = component.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(expanded.includes("Line one"));
  assert.ok(expanded.includes("Line two"));
  assert.ok(expanded.includes("▾"));
  assert.deepEqual(component.handleMouse(leftClick(2)), { handled: true });
  const collapsed = component.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(collapsed.includes("Line one"));
  assert.ok(!collapsed.includes("Line two"));
  assert.ok(collapsed.includes("▸"));
  assert.deepEqual(
    h.value.chatContainer.children[1].render(80),
    own.value.chatContainer.children[1].render(80),
    "stack component stays Pi's own",
  );
});

test("narrow, long, empty, wide and control-filled notices stay readable and inside the width", (t) => {
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  for (const message of [
    "",
    "x".repeat(2000),
    "line one\n\nline three",
    "wide 界 and emoji 🙂",
    "keycap 1\uFE0F\u20E3 and flag \u{1F1EF}\u{1F1F5}",
    "tab\there\rreturn\x1b[31mred\x1b[0m",
  ]) {
    h.value.showError(message);
    const component = h.value.chatContainer.children.at(-1);
    assert.deepEqual(component.render(0), []);
    for (const width of [1, 2, 3, 4, 8, 12, 20, 80])
      assert.ok(
        component.render(width).every((line) => visibleWidth(line) <= width),
        `${width}: ${message}`,
      );
  }
});

test("a link's target survives the card and its wrapping", (t) => {
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  const link = "https://example.invalid/help";
  h.value.showError(`Open \x1b]8;;${link}\x07help page\x1b]8;;\x07 now`);
  const lines = h.value.chatContainer.children.at(-1).render(80);
  const row = lines.find((line) => stripTerminalSequences(line).includes("help page"));
  assert.ok(row);
  const column = stripTerminalSequences(row).indexOf("help page");
  assert.equal(getOsc8LinkAtColumn(row, column), link);
  assert.equal(getOsc8LinkAtColumn(row, 1), undefined);
});

test("a link in a notice brings no other terminal code along", (t) => {
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  // U+009C ends the link for some terminals, and U+009B then starts a code that clears the screen.
  h.value.showError("Open \x1b]8;;https://example.invalid/\x9c\x9b2J\x07help page\x1b]8;;\x07 now");
  const shown = h.value.chatContainer.children.at(-1).render(80).join("");
  assert.match(stripTerminalSequences(shown), /Open help page now/);
  assert.doesNotMatch(shown, /[\u0080-\u009f]/);
});

test("a link that a notice never closes ends with its row, and a long one works on each of its rows", (t) => {
  const h = host();
  t.after(installNotificationCards(h.prototype, onMidnight));
  const link = "https://example.invalid/help";
  const rows = (/** @type {string} */ message, /** @type {number} */ width) => {
    h.value.showError(message);
    return h.value.chatContainer.children.at(-1).render(width);
  };
  for (const row of rows(`Open \x1b]8;;${link}\x07help`, 60))
    assert.equal(getOsc8LinkAtColumn(row, 59), undefined, "the frame is no part of the link");
  const ends = rows(`Open \x1b]8;;${link}\x07help`, 60).join("");
  assert.ok(ends.lastIndexOf("\x1b]8;;\x07") > ends.lastIndexOf(link), "nothing below the notice is a link");
  const long = rows(`\x1b]8;;${link}\x07${"word ".repeat(30)}\x1b]8;;\x07`, 40).filter((row) => row.includes("word"));
  assert.ok(long.length > 2);
  for (const row of long) assert.equal(getOsc8LinkAtColumn(row, stripTerminalSequences(row).indexOf("word")), link);
});

test("methods of an unexpected shape are left as they are", () => {
  const calls = [];
  const prototype = {
    showError(value) {
      calls.push([this, value]);
      return "own";
    },
    showWarning: null,
  };
  const original = prototype.showError;
  const cleanup = installNotificationCards(prototype, onMidnight);
  const h = Object.create(prototype);
  assert.equal(h.showError("unchanged"), "own");
  assert.deepEqual(calls, [[h, "unchanged"]]);
  cleanup();
  assert.equal(prototype.showError, original);
});

test("a notice that does not add what Pi adds keeps Pi's own drawing", (t) => {
  const prototype = {
    showError(text) {
      this.chatContainer.addChild(new Text(text, 0, 0));
    },
    showWarning(_text) {},
  };
  t.after(installNotificationCards(prototype, onMidnight));
  const h = Object.assign(Object.create(prototype), { chatContainer: new Container() });
  h.showError("literal fallback");
  assert.equal(h.chatContainer.children.length, 1);
  assert.equal(
    h.chatContainer.render(80).map(stripTerminalSequences).join("\n"),
    new Text("literal fallback", 0, 0).render(80).map(stripTerminalSequences).join("\n"),
  );
});

test("with no theme, or a theme with no colors, the notice keeps Pi's own text", (t) => {
  for (const theme of [() => undefined, () => ({ colors: {}, fg: () => "" })]) {
    const h = host();
    const cleanup = installNotificationCards(h.prototype, theme);
    t.after(cleanup);
    h.value.showWarning("plain");
    const plain = h.value.chatContainer.render(80).map(stripTerminalSequences).join("\n");
    assert.ok(plain.includes("Warning: plain"));
    assert.ok(!plain.includes("▁"));
    cleanup();
  }
});

test("methods that cannot be written are left as they are, and nothing throws", () => {
  const h = host();
  const original = h.prototype.showError;
  Object.defineProperty(h.prototype, "showError", { value: original, writable: false, configurable: false });
  assert.doesNotThrow(() => installNotificationCards(h.prototype, onMidnight)());
  assert.equal(h.prototype.showError, original);
});

test("wrapping again or taking off twice never stacks wrappers or takes off another's", () => {
  const h = host();
  const original = h.prototype.showError;
  const first = installNotificationCards(h.prototype, onMidnight);
  const second = installNotificationCards(h.prototype, onMidnight);
  first();
  h.value.showError("once");
  assert.equal(h.renders(), 1);
  assert.ok(h.value.chatContainer.render(80).map(stripTerminalSequences).join("\n").includes("! Error:"));
  const peer = (_message) => {};
  h.prototype.showError = peer;
  second();
  assert.equal(h.prototype.showError, peer, "a method someone else set is kept");
  h.prototype.showError = original;
});

/** The extension's handlers, as Pi registers them. */
function registered() {
  const events = new Map();
  register(
    /** @type {any} */ ({
      on(name, callback) {
        events.set(name, callback);
      },
    }),
  );
  return events;
}
const tuiContext = { mode: "tui", hasUI: true, ui: { theme: midnight } };

test("the extension wraps Pi's methods at session start and takes them off at shutdown", async () => {
  const events = registered();
  const original = sdk.InteractiveMode.prototype.showWarning;
  try {
    await events.get("session_start")({}, tuiContext);
    assert.notEqual(sdk.InteractiveMode.prototype.showWarning, original);
    const value = Object.assign(Object.create(sdk.InteractiveMode.prototype), {
      chatContainer: new Container(),
      outputPad: 1,
      ui: { requestRender() {} },
    });
    value.showWarning("A package's warning");
    assert.ok(value.chatContainer.render(80).map(stripTerminalSequences).join("\n").includes("! Warning:"));
  } finally {
    await events.get("session_shutdown")({}, {});
  }
  assert.equal(sdk.InteractiveMode.prototype.showWarning, original);
});

test("after a reload the new instance wraps once and the old one's wrappers are gone", async () => {
  const original = sdk.InteractiveMode.prototype.showError;
  const originalExtensionError = piMode.showExtensionError;
  const old = registered();
  const fresh = registered();
  try {
    await old.get("session_start")({}, tuiContext);
    const first = sdk.InteractiveMode.prototype.showError;
    // A reload starts the new instance without the old one's shutdown having run.
    await fresh.get("session_start")({}, tuiContext);
    const second = sdk.InteractiveMode.prototype.showError;
    assert.notEqual(second, first, "the new instance's wrapper replaced the old one's");
    const value = Object.assign(Object.create(sdk.InteractiveMode.prototype), {
      chatContainer: new Container(),
      outputPad: 1,
      ui: { requestRender() {} },
    });
    value.showError("once");
    assert.equal(value.chatContainer.children.length, 2, "one notice, drawn by one wrapper");
    value.showExtensionError("<runtime>", "once");
    assert.equal(value.chatContainer.children.length, 3, "one extension error, drawn by one wrapper");
    assert.equal(
      value.chatContainer.children[2]
        .render(80)
        .map(stripTerminalSequences)
        .filter((l) => l.includes("! Error:")).length,
      1,
    );
    await old.get("session_shutdown")({}, {});
    assert.equal(sdk.InteractiveMode.prototype.showError, second, "the old shutdown leaves the new wrapper");
  } finally {
    await fresh.get("session_shutdown")({}, {});
  }
  assert.equal(sdk.InteractiveMode.prototype.showError, original);
  assert.equal(piMode.showExtensionError, originalExtensionError);
});

test("outside the interactive terminal nothing is wrapped", async () => {
  const events = registered();
  const original = sdk.InteractiveMode.prototype.showError;
  await events.get("session_start")({}, { mode: "rpc", hasUI: true, ui: { theme: midnight } });
  assert.equal(sdk.InteractiveMode.prototype.showError, original);
  await events.get("session_shutdown")({}, {});
});

test("the cards load first, so a warning another of this package's handlers gives at session start is a card", async () => {
  const { readFileSync } = await import("node:fs");
  const extensions = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).pi.extensions;
  assert.equal(extensions[0], "./extensions/notification-cards.ts", "Pi runs session_start handlers in load order");
});

// The error line of a failed turn: Pi's assistant-message component adds a Spacer and one text line, "Error: …", when
// the turn ends with an error and has no tool calls.
const { installErrorLineCards } = await import("../../extensions/notification-cards.ts");
const assistantProto = /** @type {any} */ (sdk.AssistantMessageComponent.prototype);

/** A finished assistant message. */
function turn(fields) {
  return { role: "assistant", content: [], stopReason: "stop", ...fields };
}

/**
 * Pi's own assistant-message component for `message`, at the output margin of one. Typed loosely, as its content
 * container is private in Pi's types.
 * @returns {any}
 */
function assistant(message) {
  return new sdk.AssistantMessageComponent(message, false, themes.getMarkdownTheme(), "Thinking...", 1, []);
}

for (const [name, theme] of [
  ["Midnight", midnight],
  ["Pi's dark theme", builtInTheme("dark")],
  ["Pi's light theme", builtInTheme("light")],
]) {
  test(`a failed turn's error line draws as the same error card as showError's, on ${name}`, (t) => {
    themes.setThemeInstance(theme);
    t.after(() => themes.setThemeInstance(midnight));
    t.after(installErrorLineCards(assistantProto, () => theme));
    const component = assistant(turn({ stopReason: "error", errorMessage: ENOENT }));
    const children = component.contentContainer.children;
    assert.equal(children.length, 2, "Pi still adds its Spacer and its one line");
    assert.ok(children[0] instanceof Spacer);
    const lines = children[1].render(100);
    const h = host();
    t.after(installNotificationCards(h.prototype, () => theme));
    h.value.showError(ENOENT);
    assert.deepEqual(
      lines,
      h.value.chatContainer.children[1].render(100),
      "the card showError draws for the same text",
    );
    assert.match(lines.map(stripTerminalSequences).join("\n"), /▏ ! Error: ENOENT/);
    assert.ok(lines.every((line) => visibleWidth(line) <= 100));
  });
}

test("the error card survives Pi drawing the message again, and other turns keep Pi's drawing", (t) => {
  const own = (message) => assistant(message).render(80);
  const plainTurn = turn({ content: [{ type: "text", text: "A reply." }] });
  const aborted = turn({ stopReason: "aborted", errorMessage: "Request was aborted" });
  const withTool = turn({
    stopReason: "error",
    errorMessage: ENOENT,
    content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }],
  });
  const before = [plainTurn, aborted, withTool].map(own);
  t.after(installErrorLineCards(assistantProto, onMidnight));
  assert.deepEqual(
    [plainTurn, aborted, withTool].map(own),
    before,
    "a reply, a cancel and a turn with tool calls are Pi's own",
  );
  const failed = assistant(turn({ stopReason: "error", errorMessage: ENOENT }));
  failed.invalidate();
  assert.match(failed.render(80).map(stripTerminalSequences).join("\n"), /▏ ! Error: ENOENT/);
  const unknown = assistant(turn({ stopReason: "error" }));
  assert.match(
    unknown.render(80).map(stripTerminalSequences).join("\n"),
    /! Error: Unknown error/,
    "Pi's own words when no message is given",
  );
  const cut = assistant(turn({ stopReason: "length", content: [{ type: "text", text: "Half a reply" }] }));
  const cutRows = cut.render(80).map(stripTerminalSequences).join("\n");
  assert.match(cutRows, /Half a reply/);
  assert.match(cutRows, /▏ ! Error: Response was truncated before completion\./);
});

test("a failed reply's error of several lines shows in full, with no arrow, since nothing folds it", (t) => {
  t.after(installErrorLineCards(assistantProto, onMidnight));
  const failed = assistant(turn({ stopReason: "error", errorMessage: "First line\nSecond line\nThird line" }));
  const rows = failed.render(80).map(stripTerminalSequences);
  for (const line of ["! Error: First line", "Second line", "Third line"])
    assert.ok(
      rows.some((row) => row.includes(line)),
      line,
    );
  assert.ok(!/[▾▸]/.test(rows.join("\n")), "no fold arrow");
});

test("an error line of another shape keeps Pi's own text", (t) => {
  const prototype = {
    updateContent(message) {
      this.contentContainer.clear();
      this.contentContainer.addChild(new Text(`Error: ${message.errorMessage}`, 1, 0));
    },
  };
  t.after(installErrorLineCards(prototype, onMidnight));
  const value = Object.assign(Object.create(prototype), { contentContainer: new Container() });
  value.updateContent(turn({ stopReason: "error", errorMessage: ENOENT }));
  const plain = value.contentContainer.render(80).map(stripTerminalSequences).join("\n");
  assert.ok(plain.includes("Error: ENOENT"));
  assert.ok(!plain.includes("▁"));
  for (const updateContent of [undefined, (_a, _b) => {}]) {
    const other = { updateContent };
    const cleanup = installErrorLineCards(other, onMidnight);
    assert.equal(other.updateContent, updateContent, "a method of another shape is left as it is");
    cleanup();
  }
});

test("the extension wraps the error line at session start, once after a reload, and takes it off at shutdown", async () => {
  const original = assistantProto.updateContent;
  const bugHint = piMode.suggestBugReport;
  const old = registered();
  const fresh = registered();
  try {
    await old.get("session_start")({}, tuiContext);
    const first = assistantProto.updateContent;
    assert.notEqual(first, original);
    await fresh.get("session_start")({}, tuiContext);
    assert.notEqual(assistantProto.updateContent, first, "the new instance's wrapper replaced the old one's");
    const lines = assistant(turn({ stopReason: "error", errorMessage: "once" })).render(80);
    assert.equal(lines.map(stripTerminalSequences).filter((line) => line.includes("! Error: once")).length, 1);
    assert.equal(piMode.suggestBugReport, bugHint, "the /bug line stays Pi's");
    await old.get("session_shutdown")({}, {});
    assert.notEqual(assistantProto.updateContent, original, "the old shutdown leaves the new wrapper");
  } finally {
    await fresh.get("session_shutdown")({}, {});
  }
  assert.equal(assistantProto.updateContent, original);
});
