// script/setup's VS Code settings, end to end, against a throwaway Pi agent folder and a throwaway VS Code
// settings file: what setup says, what it changes, --check, --restore-vscode, and a no on --reconfigure.
// Every comparison is exact. Needs pi on PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as vs from "../../lib/vscode.mjs";
import { answerGpuQuestion } from "../../lib/vscode-question.mjs";
import { coreTextEnv } from "../helpers/coretext.mjs";
import { tempDir } from "../helpers/temp-dir.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const COLORS = "workbench.colorCustomizations";
// A person's settings: their own values for two settings setup touches, unrelated settings, comments, trailing
// commas, and their own key order.
const FIXTURE = `{
    // Editor
    "editor.fontSize": 13,
    "workbench.colorCustomizations": {
        "editor.selectionBackground": "#264F78", // mine
        "terminal.background": "#1E1E1E",
        "tab.activeBackground": "#252526",
    },
    /* Terminal */
    "terminal.integrated.scrollback": 5000,
    "files.autoSave": "afterDelay",
}
`;

function fresh(vscodeText = FIXTURE) {
  const base = tempDir("theme-vscode-");
  const agent = join(base, "agent");
  const fonts = join(base, "fonts");
  mkdirSync(agent);
  mkdirSync(fonts);
  // The font counts as installed, so the font group applies without Homebrew.
  writeFileSync(join(fonts, "JetBrainsMono-Regular.ttf"), "");
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ theme: "dark" }));
  const path = join(base, "Code", "User", "settings.json");
  mkdirSync(dirname(path), { recursive: true });
  if (vscodeText !== null) writeFileSync(path, vscodeText);
  const env = {
    ...process.env,
    PI_CODING_AGENT_DIR: agent,
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    PI_TELEMETRY: "0",
    PI_MIDNIGHT_VSCODE_SETTINGS: path,
    PI_MIDNIGHT_FONT_DIRS: fonts,
    ...coreTextEnv(),
    TERM_PROGRAM: "vscode",
  };
  const run = (...args) => {
    const r = spawnSync(join(repo, "script/setup"), args, { env, encoding: "utf8", input: "" });
    return { ...r, out: r.stdout + r.stderr };
  };
  const answer = (vscode, theme = "Midnight") => {
    const file = join(base, `answers-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(file, JSON.stringify({ theme, label: { text: "WORK" }, vscode }));
    return run("--answers", file);
  };
  const record = () => JSON.parse(readFileSync(join(agent, "pi-midnight.install.json"), "utf8"));
  const text = () => readFileSync(path, "utf8");
  return { base, path, run, answer, record, text, done: () => rmSync(base, { recursive: true, force: true }) };
}

/** Every setting as one flat map: top-level names, and "workbench.colorCustomizations/<key>" for the colors. */
function flat(text) {
  const out = new Map();
  for (const [key, value] of Object.entries(vs.parseSettings(text))) {
    if (key === COLORS && value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) out.set(`${COLORS}/${k}`, JSON.stringify(v));
    else out.set(key, JSON.stringify(value));
  }
  return out;
}
const changed = (before, after) => {
  const [a, b] = [flat(before), flat(after)];
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
};
const names = (groups) => groups.flatMap((g) => vs.groupKeys(g).map(vs.settingName)).sort();
const ALL = { terminalColors: true, font: true, window: true, tabTitle: true };

test("switching to matching Midnight window colors still undoes the Zenith base theme", (t) => {
  const f = fresh('{"workbench.colorTheme":"Dark+"}\n');
  t.after(f.done);
  assert.equal(f.answer({ window: true }, "Zenith").status, 0);
  const synced = vs.parseSettings(f.text());
  assert.equal(synced["workbench.colorTheme"], "Light Modern");
  synced[COLORS] = vs.WINDOW_COLORS;
  writeFileSync(f.path, JSON.stringify(synced));
  const r = f.answer({ window: true }, "Midnight");
  assert.equal(r.status, 0, r.out);
  assert.equal(vs.parseSettings(f.text())["workbench.colorTheme"], "Dark+");
  assert.match(r.out, /Changed 1 VS Code setting for the window colors/);
  assert.equal(f.run("--uninstall").status, 0);
  assert.deepEqual(vs.parseSettings(f.text())[COLORS], vs.WINDOW_COLORS);
});

test("Zenith terminal and window colors are independent, and repeated switches undo exactly", (t) => {
  const f = fresh(FIXTURE);
  t.after(f.done);
  const colors = () => vs.parseSettings(f.text())[COLORS];
  const apply = (theme, terminalColors, window) => {
    const r = f.answer({ terminalColors, window, font: false, tabTitle: false }, theme);
    assert.equal(r.status, 0, r.out);
  };
  apply("Zenith", true, false);
  assert.equal(colors()["terminal.background"], "#FFFFFF");
  assert.equal(colors()["terminal.foreground"], "#1B1F24");
  assert.equal(Object.keys(colors()).filter((k) => k.startsWith("terminal.ansi")).length, 16);
  assert.deepEqual(changed(FIXTURE, f.text()), names(["colors"]));
  apply("Zenith", false, true);
  assert.equal(colors()["terminal.background"], "#1E1E1E");
  assert.equal(colors()["editor.background"], "#FFFFFF");
  assert.equal(vs.parseSettings(f.text())["workbench.colorTheme"], "Light Modern");
  for (const theme of ["Midnight", "Zenith", "Midnight", "Zenith"]) {
    apply(theme, true, true);
    const bg = theme === "Zenith" ? "#FFFFFF" : "#000000";
    assert.equal(colors()["terminal.background"], bg);
    assert.equal(colors()["editor.background"], bg);
    assert.equal(vs.parseSettings(f.text())["workbench.colorTheme"], theme === "Zenith" ? "Light Modern" : undefined);
    const check = f.run("--check");
    assert.equal(check.status, 0, check.out);
    assert.doesNotMatch(check.out, /for the (terminal|window) colors differ/);
  }
  assert.equal(f.run("--restore-vscode").status, 0);
  assert.equal(f.text(), FIXTURE);
});

test("Zenith uninstall preserves later edits, including the user's own choice of black", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer(ALL).status, 0);
  assert.equal(f.answer(ALL, "Zenith").status, 0);
  const edited = vs.parseSettings(f.text());
  edited[COLORS]["terminal.background"] = "#000000";
  edited["workbench.colorTheme"] = "Light+";
  writeFileSync(f.path, JSON.stringify(edited));
  assert.equal(f.run("--uninstall").status, 0);
  assert.deepEqual(changed(FIXTURE, f.text()), [`${COLORS}/terminal.background`, "workbench.colorTheme"]);
  assert.equal(vs.parseSettings(f.text())[COLORS]["terminal.background"], "#000000");
  assert.equal(vs.parseSettings(f.text())["workbench.colorTheme"], "Light+");
});

test("yes to all four changes exactly the documented settings, says so for each group, and --check lists them", (t) => {
  const f = fresh();
  t.after(f.done);
  const r = f.answer(ALL);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(changed(FIXTURE, f.text()), names(["colors", "font", "window", "tabTitle"]));
  for (const comment of ["// Editor", "// mine", "/* Terminal */"]) assert.ok(f.text().includes(comment), comment);
  const restore = "Run script/setup --restore-vscode to put your previous VS Code settings back.";
  for (const line of [
    `Changed 21 VS Code settings for the terminal colors in ${f.path}. ${restore}`,
    `Changed 1 VS Code setting for the terminal font in ${f.path}. ${restore}`,
    `Changed 39 VS Code settings for the window colors in ${f.path}. ${restore}`,
    `Changed 1 VS Code setting for the terminal tab title in ${f.path}. ${restore}`,
  ])
    assert.ok(r.out.includes(line), `${line}\n---\n${r.out}`);
  const check = f.run("--check");
  for (const group of ["colors", "font", "window", "tabTitle"]) {
    const keys = vs.groupKeys(group);
    assert.match(
      check.out,
      new RegExp(
        `ok: changed ${keys.length} VS Code settings? for the [a-z ]+ in .*: ${keys.join(", ").replace(/\./g, "\\.")}\\.`,
      ),
    );
  }
  assert.ok(check.out.includes(`ok: ${restore}`), check.out);
});

test("--restore-vscode gives the file back byte for byte, keeps the theme, and a second run has nothing to do", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer(ALL).status, 0);
  const r = f.run("--restore-vscode");
  assert.equal(r.status, 0, r.out);
  assert.equal(f.text(), FIXTURE, "byte for byte, with the person's own #1E1E1E and #252526");
  assert.ok(
    r.out.includes(
      `Put back 62 VS Code settings in ${f.path} to the values you had before: terminal colors (21), terminal font (1), window colors (39), terminal tab title (1).`,
    ),
    r.out,
  );
  assert.match(r.out, /Pi's theme and everything else stay installed/);
  assert.equal(JSON.parse(readFileSync(join(f.base, "agent", "settings.json"), "utf8")).theme, "Midnight");
  assert.deepEqual(f.record().vscodeTargets[f.path], {
    previous: {},
    declined: ["colors", "font", "window", "tabTitle"],
  });
  const again = f.run("--restore-vscode");
  assert.equal(again.status, 0);
  assert.match(again.out, /Setup has not changed any VS Code settings, so there is nothing to put back\./);
  assert.equal(f.text(), FIXTURE);
  // The groups count as declined, so setup without answers leaves VS Code alone and --check reports nothing changed.
  assert.equal(f.run().status, 0);
  assert.equal(f.text(), FIXTURE);
  assert.doesNotMatch(f.run("--check").out, /ok: changed/);
});

test("a setting edited after setup keeps the edit under --restore-vscode, and setup names it", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer(ALL).status, 0);
  writeFileSync(f.path, f.text().replace('"tab.activeBackground": "#000000"', '"tab.activeBackground": "#123456"'));
  const r = f.run("--restore-vscode");
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(changed(FIXTURE, f.text()), [`${COLORS}/tab.activeBackground`]);
  assert.equal(vs.parseSettings(f.text())[COLORS]["tab.activeBackground"], "#123456");
  assert.ok(
    r.out.includes("Left 1 VS Code setting you changed after setup as you set them: tab.activeBackground."),
    r.out,
  );
});

test("a no on --reconfigure puts that group back and leaves the others changed", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer(ALL).status, 0);
  const file = join(f.base, "no-window.json");
  writeFileSync(
    file,
    JSON.stringify({ label: { text: "WORK" }, vscode: { terminalColors: true, font: true, window: false } }),
  );
  const r = f.run("--reconfigure", "--answers", file);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(changed(FIXTURE, f.text()), names(["colors", "font", "tabTitle"]));
  assert.ok(r.out.includes(`Put back 39 VS Code settings for the window colors in ${f.path}.`), r.out);
  assert.ok(f.record().vscodeTargets[f.path].declined.includes("window"));
  // Uninstall then puts back the rest, byte for byte.
  assert.equal(f.run("--uninstall").status, 0);
  assert.equal(f.text(), FIXTURE);
});

test("without a terminal and without a window answer, the window colors stay as they are", (t) => {
  const f = fresh();
  t.after(f.done);
  const r = f.answer({ terminalColors: true, font: false });
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(changed(FIXTURE, f.text()), names(["colors"]));
  assert.doesNotMatch(r.out, /(Changed|Put back) .* window colors/);
  const plain = f.run();
  assert.equal(plain.status, 0);
  assert.deepEqual(changed(FIXTURE, f.text()), names(["colors"]), "a run with no answers changes nothing more");
});

test("a VS Code settings file that setup created is removed again by --restore-vscode", (t) => {
  const f = fresh(null);
  t.after(f.done);
  assert.equal(f.answer({ window: true }).status, 0);
  assert.deepEqual(changed("{}", f.text()), names(["window"]));
  const r = f.run("--restore-vscode");
  assert.equal(r.status, 0, r.out);
  assert.equal(existsSync(f.path), false, r.out);
});

test("a compact settings file, written on one line, comes back byte for byte after --restore-vscode and after uninstall", (t) => {
  const compact = `{"editor.fontSize":13,"workbench.colorCustomizations":{"terminal.background":"#191A1B"}}\n`;
  for (const undo of ["--restore-vscode", "--uninstall"]) {
    const f = fresh(compact);
    t.after(f.done);
    assert.equal(f.answer(ALL).status, 0);
    assert.notEqual(f.text(), compact);
    const r = f.run(undo);
    assert.equal(r.status, 0, r.out);
    assert.equal(f.text(), compact, `${undo} gives the file back exactly`);
  }
});

test("a setting the person changed between two setup runs survives undoing everything", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer({ terminalColors: true, font: false, window: false }).status, 0);
  // The person changes an unrelated setting, then a later setup run adds the window colors.
  writeFileSync(f.path, f.text().replace('"editor.fontSize": 13', '"editor.fontSize": 15'));
  const file = join(f.base, "window.json");
  writeFileSync(file, JSON.stringify({ label: { text: "WORK" }, vscode: { window: true } }));
  assert.equal(f.run("--reconfigure", "--answers", file).status, 0);
  const r = f.run("--restore-vscode");
  assert.equal(r.status, 0, r.out);
  assert.equal(vs.parseSettings(f.text())["editor.fontSize"], 15, "the person's change stays");
  assert.deepEqual(changed(FIXTURE, f.text()), ["editor.fontSize"], "everything setup changed is back");
});

test("tabTitle applies independently, works with Zenith, declines unchanged, and restores on reconfigure and uninstall", (t) => {
  const withTab = FIXTURE.replace(
    '"files.autoSave": "afterDelay",',
    `"terminal.integrated.tabs.title": "\${process}",`,
  );
  const f = fresh(withTab);
  t.after(f.done);
  // Decline leaves the user's setting untouched.
  const declined = f.answer({ terminalColors: false, font: false, window: false, tabTitle: false });
  assert.equal(declined.status, 0, declined.out);
  assert.equal(f.text(), withTab);
  assert.deepEqual(f.record().vscodeTargets[f.path].declined, ["colors", "font", "window", "tabTitle"]);

  // Zenith allows tabTitle without touching black terminal or window colors.
  const zenithFile = join(f.base, "zenith-tab.json");
  writeFileSync(zenithFile, JSON.stringify({ theme: "Zenith", label: { text: "DAY" }, vscode: { tabTitle: true } }));
  const applied = f.run("--reconfigure", "--answers", zenithFile);
  assert.equal(applied.status, 0, applied.out);
  assert.deepEqual(changed(withTab, f.text()), ["terminal.integrated.tabs.title"]);
  assert.equal(vs.parseSettings(f.text())["terminal.integrated.tabs.title"], `\${sequence}`);

  // Declining on reconfigure restores the exact earlier value.
  const undoFile = join(f.base, "undo-tab.json");
  writeFileSync(undoFile, JSON.stringify({ theme: "Zenith", label: { text: "DAY" }, vscode: { tabTitle: false } }));
  const reverted = f.run("--reconfigure", "--answers", undoFile);
  assert.equal(reverted.status, 0, reverted.out);
  assert.equal(f.text(), withTab);

  // Re-apply and uninstall puts the exact earlier value back.
  assert.equal(f.run("--reconfigure", "--answers", zenithFile).status, 0);
  assert.equal(vs.parseSettings(f.text())["terminal.integrated.tabs.title"], `\${sequence}`);
  assert.equal(f.run("--uninstall").status, 0);
  assert.equal(f.text(), withTab);
});

test("glyphs detects disabled gpuAcceleration and customGlyphs, notes them in --check, applies, and restores byte for byte", (t) => {
  const gpuOff = FIXTURE.replace(
    '"files.autoSave": "afterDelay",',
    '"terminal.integrated.gpuAcceleration": "off",\n    "files.autoSave": "afterDelay",',
  );
  const f = fresh(gpuOff);
  t.after(f.done);

  // Without glyphs enabled in answers, non-interactive setup leaves gpuAcceleration: "off" alone and --check notes it.
  const initial = f.answer({ terminalColors: false, font: false, window: false, tabTitle: false });
  assert.equal(initial.status, 0, initial.out);
  assert.equal(f.text(), gpuOff);
  const checkOff = f.run("--check");
  assert.equal(checkOff.status, 0, checkOff.out);
  assert.match(
    checkOff.out,
    /1 VS Code setting for the terminal box drawing differs from the recommended one in .*terminal\.integrated\.gpuAcceleration/,
  );

  // Explicit glyphs: true flips only gpuAcceleration to "auto" and clears the --check note.
  const applyFile = join(f.base, "glyphs-on.json");
  writeFileSync(applyFile, JSON.stringify({ label: { text: "WORK" }, vscode: { glyphs: true } }));
  const applied = f.run("--reconfigure", "--answers", applyFile);
  assert.equal(applied.status, 0, applied.out);
  assert.deepEqual(changed(gpuOff, f.text()), ["terminal.integrated.gpuAcceleration"]);
  assert.equal(vs.parseSettings(f.text())["terminal.integrated.gpuAcceleration"], "auto");
  assert.equal("terminal.integrated.customGlyphs" in vs.parseSettings(f.text()), false);
  const checkOn = f.run("--check");
  assert.equal(checkOn.status, 0, checkOn.out);
  assert.doesNotMatch(checkOn.out, /terminal box drawing differs/);

  // --restore-vscode puts back the exact earlier "off" value byte for byte.
  const restored = f.run("--restore-vscode");
  assert.equal(restored.status, 0, restored.out);
  assert.equal(f.text(), gpuOff);

  // Re-apply and decline on --reconfigure also puts back the exact earlier value.
  assert.equal(f.run("--reconfigure", "--answers", applyFile).status, 0);
  const declineFile = join(f.base, "glyphs-off.json");
  writeFileSync(declineFile, JSON.stringify({ label: { text: "WORK" }, vscode: { glyphs: false } }));
  assert.equal(f.run("--reconfigure", "--answers", declineFile).status, 0);
  assert.equal(f.text(), gpuOff);
});

test("VS Code accents follow label.color, update when reconfigured, and restore byte for byte", (t) => {
  const f = fresh();
  t.after(f.done);
  const applyColor = (color, theme = "Midnight", extra = []) => {
    const file = join(f.base, `color-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(
      file,
      JSON.stringify({
        theme,
        label: { text: "WORK", color },
        vscode: { terminalColors: true, font: false, window: true, tabTitle: false },
      }),
    );
    return f.run(...extra, "--answers", file);
  };

  const blue = applyColor("#3B82F6");
  assert.equal(blue.status, 0, blue.out);
  const colors1 = vs.parseSettings(f.text())[COLORS];
  assert.equal(colors1["tab.activeBorderTop"], "#3B82F6");
  assert.equal(colors1["terminalCursor.foreground"], "#3B82F6");
  assert.equal(colors1["terminal.selectionBackground"], "#3B82F64D");
  assert.equal(colors1["terminal.ansiRed"], "#E11D2A");
  const checkBlue = f.run("--check");
  assert.equal(checkBlue.status, 0, checkBlue.out);
  assert.doesNotMatch(checkBlue.out, /for the (terminal|window) colors differ/);

  // Reconfiguring to red updates the accent keys cleanly.
  const red = applyColor("#FF0033", "Midnight", ["--reconfigure"]);
  assert.equal(red.status, 0, red.out);
  const colors2 = vs.parseSettings(f.text())[COLORS];
  assert.equal(colors2["tab.activeBorderTop"], "#FF0033");
  assert.equal(colors2["terminalCursor.foreground"], "#FF0033");
  assert.equal(colors2["list.activeSelectionBackground"], "#FF003333");
  assert.equal(colors2.focusBorder, "#FF003380");

  // Restoring puts back the exact original settings file byte for byte.
  const undone = f.run("--restore-vscode");
  assert.equal(undone.status, 0, undone.out);
  assert.equal(f.text(), FIXTURE);
});

test("legacy VS Code install records without a saved accent still restore the earlier red values cleanly", (t) => {
  const f = fresh();
  t.after(f.done);
  assert.equal(f.answer({ terminalColors: true, window: true }).status, 0);
  // Simulate an older install record (no accent key) whose VS Code file holds the earlier hardcoded red accents.
  const recPath = join(f.base, "agent", "pi-midnight.install.json");
  const rec = f.record();
  delete rec.vscodeTargets[f.path].accent;
  delete rec.vscodeTargets[f.path].written;
  writeFileSync(recPath, JSON.stringify(rec, null, 2));
  const parsedLegacy = vs.parseSettings(f.text());
  parsedLegacy[COLORS]["terminalCursor.foreground"] = "#E11D2A";
  parsedLegacy[COLORS]["terminal.selectionBackground"] = "#E11D2A4D";
  parsedLegacy[COLORS]["tab.activeBorderTop"] = "#E11D2A";
  parsedLegacy[COLORS]["activityBar.activeBorder"] = "#E11D2A";
  parsedLegacy[COLORS]["activityBarBadge.background"] = "#E11D2A";
  parsedLegacy[COLORS]["panelTitle.activeBorder"] = "#E11D2A";
  parsedLegacy[COLORS]["list.activeSelectionBackground"] = "#E11D2A33";
  parsedLegacy[COLORS].focusBorder = "#E11D2A80";
  writeFileSync(f.path, `${JSON.stringify(parsedLegacy, null, 2)}\n`);

  const undone = f.run("--restore-vscode");
  assert.equal(undone.status, 0, undone.out);
  assert.deepEqual(vs.parseSettings(f.text()), vs.parseSettings(FIXTURE));
});

test("interactive setup names the chosen accent color instead of red in the VS Code window prompt", (t) => {
  const f = fresh();
  t.after(f.done);
  // First seed blue label.color and decline VS Code so --reconfigure asks interactively in a PTY.
  const seed = join(f.base, "seed-blue.json");
  writeFileSync(
    seed,
    JSON.stringify({
      theme: "Midnight",
      label: { text: "WORK", color: "#3B82F6" },
      vscode: { terminalColors: false, font: false, window: false, tabTitle: false },
    }),
  );
  assert.equal(f.run("--answers", seed).status, 0);

  // Run script/setup --reconfigure in a Python PTY keeping Midnight, WORK, #3B82F6, declining all VS Code prompts.
  const ptyScript = `
import os, pty, select, subprocess, sys, time
master, slave = pty.openpty()
proc = subprocess.Popen([sys.argv[1], "--reconfigure"], stdin=slave, stdout=slave, stderr=slave, close_fds=True)
os.close(slave)
buf = b""
prompts = [
    (b"Type 1, 2, or a theme name: ", b"\\n"),
    (b'Label (press Enter to keep "WORK"): ', b"\\n"),
    (b"Type a number, or a color code like #FF0033: ", b"\\n"),
    (b"(Y/n, Enter for yes): ", b"n\\n"),
    (b"(Y/n, Enter for yes): ", b"n\\n"),
    (b"(y/N, Enter for no): ", b"n\\n"),
    (b"(y/N, Enter for no): ", b"n\\n"),
    (b"(Y/n, Enter for yes): ", b"n\\n"),
]
pos = 0
sent = 0
deadline = time.time() + 15
while time.time() < deadline:
    r, _, _ = select.select([master], [], [], 0.2)
    if r:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            break
        if not chunk:
            break
        buf += chunk
        while sent < len(prompts):
            idx = buf.find(prompts[sent][0], pos)
            if idx < 0:
                break
            pos = idx + len(prompts[sent][0])
            os.write(master, prompts[sent][1])
            sent += 1
    if proc.poll() is not None and not r:
        break
os.close(master)
proc.wait(timeout=5)
sys.stdout.buffer.write(buf)
sys.exit(proc.returncode)
`;
  const env = {
    ...process.env,
    PI_CODING_AGENT_DIR: join(f.base, "agent"),
    PI_OFFLINE: "1",
    PI_SKIP_VERSION_CHECK: "1",
    PI_TELEMETRY: "0",
    PI_MIDNIGHT_VSCODE_SETTINGS: f.path,
    PI_MIDNIGHT_FONT_DIRS: join(f.base, "fonts"),
    ...coreTextEnv(),
    TERM_PROGRAM: "vscode",
  };
  const r = spawnSync("python3", ["-c", ptyScript, join(repo, "script/setup")], { env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /dark gray borders and blue accents\./);
  assert.doesNotMatch(r.stdout, /dark gray borders and red accents\./);
});

test("--restore-vscode and --uninstall undo a yes given inside Pi byte for byte, with or without earlier changes", (t) => {
  const gpuOff = FIXTURE.replace("5000,", '5000,\n    "terminal.integrated.gpuAcceleration": "off",');
  for (const earlier of [false, true])
    for (const undo of ["--restore-vscode", "--uninstall"]) {
      const f = fresh(gpuOff);
      t.after(f.done);
      if (earlier) {
        const setup = f.answer({ terminalColors: true, font: false });
        assert.equal(setup.status, 0, setup.out);
      }
      const before = f.text();
      answerGpuQuestion(true, { PI_CODING_AGENT_DIR: join(f.base, "agent"), PI_MIDNIGHT_VSCODE_SETTINGS: f.path });
      assert.deepEqual(changed(before, f.text()), ["terminal.integrated.gpuAcceleration"]);
      const undone = f.run(undo);
      assert.equal(undone.status, 0, undone.out);
      assert.equal(f.text(), gpuOff, `${undo}, earlier changes: ${earlier}`);
    }
});
