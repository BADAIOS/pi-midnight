// The unit tests never touch the person's own Pi agent folder: test/helpers/pi-runtime.mjs gives each test process an
// empty one. Without it, a test that starts a session would read the person's settings and rewrite their theme copy.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import "../helpers/pi-runtime.mjs";
import { agentDir } from "../../lib/settings.mjs";
import { userThemePath } from "../../lib/user-theme.mjs";

test("the tests' agent folder is an empty temporary folder, never the person's own", () => {
  const folder = agentDir();
  assert.notEqual(folder, join(homedir(), ".pi", "agent"));
  assert.ok(folder.startsWith(resolve(tmpdir())), `${folder} is under the temporary folder`);
  assert.ok(userThemePath().startsWith(folder), "the theme copy a session refreshes is inside it");
  assert.deepEqual(readdirSync(folder), []);
});
