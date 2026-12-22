// script/check's Semgrep step, with stand-in curl and semgrep commands: every rule pack must download before the
// scan runs, and a pack that cannot be downloaded skips Semgrep with a note, or fails under CHECK_REQUIRE_ALL=1.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { tempDir } from "../helpers/temp-dir.mjs";

const repo = fileURLToPath(new URL("../..", import.meta.url));

// A stand-in curl: a HEAD probe (-I) always succeeds; a pack download succeeds unless failPacks names it.
function standIns(failPacks) {
  const bin = tempDir("check-semgrep-");
  const log = join(bin, "semgrep.log");
  writeFileSync(
    join(bin, "curl"),
    `#!/bin/sh
out=""; url=""; head=0
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*I*) head=1 ;; http*) url="$1" ;; esac; shift; done
[ $head = 1 ] && exit 0
for p in ${failPacks.join(" ")}; do case "$url" in */p/$p) exit 22 ;; esac; done
[ -n "$out" ] && echo "rules: []" > "$out"
exit 0
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, "semgrep"), `#!/bin/sh\necho "$*" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return { bin, log, done: () => rmSync(bin, { recursive: true, force: true }) };
}
const run = (bin, extra = {}) =>
  spawnSync("sh", [join(repo, "script/check-semgrep")], {
    cwd: repo,
    env: { PATH: `${bin}:/usr/bin:/bin`, ...extra },
    encoding: "utf8",
  });

test("Semgrep scans with the three downloaded rule packs when every download works", () => {
  const s = standIns([]);
  try {
    const r = run(s.bin);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const args = readFileSync(s.log, "utf8");
    assert.equal((args.match(/--config \S+/g) ?? []).length, 3, args);
    assert.doesNotMatch(args, /--config p\//, "the scan reads the downloaded files, not the network");
  } finally {
    s.done();
  }
});

test("a rule pack that cannot be downloaded, while the others can, skips Semgrep with a note, or fails under CHECK_REQUIRE_ALL=1", () => {
  const s = standIns(["secrets"]);
  try {
    const r = run(s.bin);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /skipped: semgrep, because its rule packs could not be downloaded/);
    assert.equal(existsSync(s.log), false, "Semgrep did not run");
    const strict = run(s.bin, { CHECK_REQUIRE_ALL: "1" });
    assert.equal(strict.status, 1);
    assert.match(strict.stderr, /CHECK_REQUIRE_ALL=1 requires every checker/);
  } finally {
    s.done();
  }
});
