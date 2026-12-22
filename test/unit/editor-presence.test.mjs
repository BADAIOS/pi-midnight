// The model line moves to the status line's footer only while a dialog has taken the input box's place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorPresence, footerRowsWith } from "../../lib/layout.mjs";

test("a frame where the input box drew shows no fallback; a frame without it does", () => {
  const presence = createEditorPresence();
  // Pi draws each frame top to bottom: the input box, then the widgets below it, then the footer.
  presence.markDrawn();
  assert.equal(presence.takeEditorOut(), false, "input box drawn this frame");
  assert.equal(presence.takeEditorOut(), true, "a dialog replaced it: the next frame has no input box");
  presence.markDrawn();
  assert.equal(presence.takeEditorOut(), false, "the input box is back");
});

test("a dialog keeps the model line between blank rows above the status", () => {
  const footer = ["status line"];
  assert.deepEqual(footerRowsWith(footer, "model line"), ["", "model line", "", "status line"]);
  assert.deepEqual(footerRowsWith(footer, ""), footer, "no model, no fallback");
});
