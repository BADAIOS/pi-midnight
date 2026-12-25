// Names that Midnight did not choose, such as a folder's or a branch's, and that it draws. One can hold codes that a
// terminal obeys: write the clipboard, clear the screen, change the title, or turn the text around.
import "../helpers/pi-runtime.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { buildModel, renderCard } from "../../lib/command-card.mjs";
import { footerLines, modelLine } from "../../lib/layout.mjs";
import { usageTotals } from "../../lib/usage.mjs";

const theme = {
  fg: (/** @type {string} */ _token, /** @type {string} */ text) => text,
  bg: (/** @type {string} */ _token, /** @type {string} */ text) => text,
  bold: (/** @type {string} */ text) => text,
  getFgAnsi: () => "",
  getBgAnsi: () => "",
};
const HOSTILE = [
  "a\x1b]52;c;aGk=\x07b",
  "a\x1b]0;title\x1b\\b",
  "a\x1b[2Jb",
  "a\x1b[31mb",
  "a\x9b31mb",
  "a\x9d0;title\x9cb",
  "a\r\nb",
  "a\u202eb",
  "a\u2067b",
  "a\x1bb",
  "a\x07b",
];
const ORDINARY = ["my-project", "Müller & Söhne", "计划", "مشروع", "👩‍💻 notes", "a  b", "release/v1.2", "50% [old]"];
// What is left once the colors that Midnight itself sets are gone: nothing a terminal obeys.
const OBEYED = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u;
const color = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const footer = (/** @type {Record<string, unknown>} */ data) =>
  footerLines(
    { label: { text: "WORK", rgb: [1, 2, 3] }, theme, folder: "here", totals: usageTotals([]), ...data },
    400,
  ).join("");
const model = (/** @type {Record<string, unknown>} */ data) =>
  modelLine({ provider: "openai", modelId: "gpt-6.1-sol", thinking: "off", theme, ...data }, 400);
const card = (/** @type {string} */ cwd) => {
  const result = { content: [{ type: "text", text: "ok" }] };
  return renderCard(buildModel({ command: "ls" }, { cwd }, result, true), 400, theme).join("");
};
/** Every place that draws a name. @type {Record<string, (name: string) => string>} */
const PLACES = {
  "the label": (name) => footer({ label: { text: name, rgb: [1, 2, 3] } }),
  "the folder": (name) => footer({ folder: name }),
  "the session": (name) => footer({ sessionName: name }),
  "the branch": (name) => footer({ git: { branch: name } }),
  "the model": (name) => model({ modelId: name }),
  "the provider": (name) => model({ provider: "example", modelId: "example", providerName: name }),
  "the session's id": (name) => model({ sessionId: name }),
  "a command's folder": card,
};

for (const [place, draw] of Object.entries(PLACES))
  test(`${place} reaches the terminal without a code that it obeys`, () => {
    for (const name of HOSTILE) {
      const shown = draw(name).replace(color, "");
      assert.doesNotMatch(shown, OBEYED, JSON.stringify(name));
    }
    assert.ok(!draw("a\x1b[31mb").includes("\x1b[31m"), "a name sets no color");
  });

for (const [place, draw] of Object.entries(PLACES))
  test(`${place} looks the same as before when its name is an ordinary one`, () => {
    for (const name of ORDINARY) assert.ok(plain(draw(name)).includes(name), name);
  });

test("a branch whose name is nothing but codes leaves no branch behind", () => {
  assert.doesNotMatch(plain(footer({ git: { branch: "\x9b\x9d" } })), / on /);
});
