// script/marks-digest prints and records the version and sha256 of each shared file other packages vendor.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/temp-dir.mjs";

const script = fileURLToPath(new URL("../../script/marks-digest", import.meta.url));
const sha = (text) => createHash("sha256").update(text).digest("hex");

test("marks-digest prints each shared file's record, and --write updates every record", () => {
  const root = tempDir("marks-digest-");
  try {
    mkdirSync(join(root, "script"));
    mkdirSync(join(root, "lib"));
    copyFileSync(script, join(root, "script", "marks-digest"));
    const marks = "/**\n * Shared marks version 2.3.4.\n */\nexport const x = 1;\n";
    const cards = "/**\n * Shared card colors version 5.6.7.\n */\nexport const y = 2;\n";
    const reader =
      "// Shared subscription usage reader, version 8.9.0. Packages copy this file unchanged.\nexport const z = 3;\n";
    writeFileSync(join(root, "lib", "provider-marks.mjs"), marks);
    writeFileSync(join(root, "lib", "card-colors.mjs"), cards);
    writeFileSync(join(root, "lib", "subscription-usage-reader.mjs"), reader);
    // Stale records, as after an edit that was not recorded.
    const stale = (file) => `${JSON.stringify({ file, version: "0.0.0", sha256: "0" })}\n`;
    writeFileSync(join(root, "lib", "provider-marks.json"), stale("provider-marks.mjs"));
    writeFileSync(join(root, "lib", "card-colors.json"), stale("card-colors.mjs"));
    writeFileSync(join(root, "lib", "subscription-usage-reader.json"), stale("subscription-usage-reader.mjs"));
    const run = (...args) => execFileSync("sh", [join(root, "script", "marks-digest"), ...args], { encoding: "utf8" });

    const printed = run().trim().split("\n");
    assert.deepEqual(printed, [
      `provider-marks.mjs 2.3.4 ${sha(marks)}`,
      `card-colors.mjs 5.6.7 ${sha(cards)}`,
      `subscription-usage-reader.mjs 8.9.0 ${sha(reader)}`,
    ]);
    const record = (name) => JSON.parse(readFileSync(join(root, "lib", `${name}.json`), "utf8"));
    assert.equal(record("card-colors").version, "0.0.0", "without --write, the records stay as they were");

    run("--write");
    assert.deepEqual(record("provider-marks"), { file: "provider-marks.mjs", version: "2.3.4", sha256: sha(marks) });
    assert.deepEqual(record("card-colors"), { file: "card-colors.mjs", version: "5.6.7", sha256: sha(cards) });
    assert.deepEqual(record("subscription-usage-reader"), {
      file: "subscription-usage-reader.mjs",
      version: "8.9.0",
      sha256: sha(reader),
    });

    // A shared file without its version line is refused, with the file named.
    writeFileSync(join(root, "lib", "card-colors.mjs"), "export const y = 2;\n");
    assert.throws(
      () => execFileSync("sh", [join(root, "script", "marks-digest")], { stdio: "pipe" }),
      (/** @type {any} */ error) =>
        /card-colors\.mjs has no "Shared card colors version" line/.test(String(error.stderr)),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
