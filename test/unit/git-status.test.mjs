// What the status line's Git calls may start. A folder's own Git config and attributes can name programs that
// `git status` runs. Each case here names one, and shows first that plain Git starts it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { parsePorcelain, readGitStatus } from "../../lib/git.mjs";
import { processTempDir } from "../helpers/temp-dir.mjs";

const root = processTempDir("git-status-");
const program = join(root, "program");
const ran = join(root, "ran");
const globalConfig = join(root, ".gitconfig");
const kept = { ...process.env };
let made = 0;
const [, major, minor] = /(\d+)\.(\d+)/.exec(execFileSync("git", ["--version"], { encoding: "utf8" })) ?? [];
const version = Number(major) * 1000 + Number(minor);

before(() => {
  // As the ssh program it must not wait for Git, which waits for it.
  writeFileSync(
    program,
    `#!/bin/sh\necho x >> "${ran}"\ncase "$*" in *example.invalid*) exit 1 ;; esac\ncat 2>/dev/null\nexit 0\n`,
  );
  chmodSync(program, 0o755);
  writeFileSync(
    globalConfig,
    '[user]\n\tname = A\n\temail = a@example.com\n[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n',
  );
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  // The person's own config is found through HOME, which every Git version reads.
  process.env.HOME = root;
  delete process.env.XDG_CONFIG_HOME;
});
after(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  Object.assign(process.env, kept);
  rmSync(root, { recursive: true, force: true });
});

/** @param {string} dir @param {string[]} args */
const git = (dir, ...args) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
function repository() {
  const dir = join(root, `r${++made}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeFileSync(join(dir, "f"), "x\n");
  git(dir, "add", "f");
  git(dir, "commit", "-qm", "a");
  return dir;
}
/** Gives a file another time than the index holds, so Git reads the file again. @param {string} path */
const touched = (path) => utimesSync(path, 1577836800, 1577836800);
/** @param {string} dir @param {string} name */
function attributes(dir, name) {
  mkdirSync(join(dir, ".git/info"), { recursive: true });
  writeFileSync(join(dir, ".git/info/attributes"), `* filter=${name}\n`);
  touched(join(dir, "f"));
}
function withSubmodule() {
  const source = repository();
  const dir = repository();
  git(dir, "submodule", "--quiet", "add", source, "sub");
  git(dir, "commit", "-qm", "sub");
  return dir;
}

/** @type {Record<string, () => string>} */
const NAMED = {
  "core.fsmonitor"() {
    const dir = repository();
    git(dir, "config", "core.fsmonitor", program);
    return dir;
  },
  "a clean filter through .gitattributes"() {
    const dir = repository();
    writeFileSync(join(dir, ".gitattributes"), "* filter=x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    git(dir, "config", "filter.x.clean", program);
    touched(join(dir, "f"));
    return dir;
  },
  "a clean filter through .git/info/attributes"() {
    const dir = repository();
    git(dir, "config", "filter.x.clean", program);
    attributes(dir, "x");
    return dir;
  },
  "a process filter"() {
    const dir = repository();
    git(dir, "config", "filter.x.process", program);
    attributes(dir, "x");
    return dir;
  },
  "a required filter whose name holds ="() {
    const dir = repository();
    git(dir, "config", "filter.a=b.clean", program);
    git(dir, "config", "filter.a=b.required", "true");
    attributes(dir, "a=b");
    return dir;
  },
  "a filter whose name is empty"() {
    const dir = repository();
    appendFileSync(join(dir, ".git/config"), `[filter ""]\n\tclean = ${program}\n`);
    attributes(dir, "");
    return dir;
  },
  "a filter whose name holds a line separator"() {
    const dir = repository();
    appendFileSync(join(dir, ".git/config"), `[filter "a\u2028b\u2029c"]\n\tclean = ${program}\n`);
    attributes(dir, "a\u2028b\u2029c");
    return dir;
  },
  "a filter whose name is not valid UTF-8"() {
    const dir = repository();
    const name = Buffer.from([0x61, 0xff, 0xfe]);
    const bytes = (/** @type {(string | Buffer)[]} */ ...parts) =>
      Buffer.concat(parts.map((part) => Buffer.from(part)));
    appendFileSync(join(dir, ".git/config"), bytes('[filter "', name, `"]\n\tclean = ${program}\n`));
    attributes(dir, "x");
    writeFileSync(join(dir, ".git/info/attributes"), bytes("* filter=", name, "\n"));
    return dir;
  },
  "a filter from a file the config includes"() {
    const dir = repository();
    writeFileSync(join(dir, "more"), `[filter "x"]\n\tclean = ${program}\n`);
    git(dir, "config", "include.path", join(dir, "more"));
    attributes(dir, "x");
    return dir;
  },
  "a filter in the config of one worktree"() {
    const dir = repository();
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", "filter.x.clean", program);
    attributes(dir, "x");
    return dir;
  },
  "the post-index-change hook"() {
    const dir = repository();
    copyFileSync(program, join(dir, ".git/hooks/post-index-change"));
    chmodSync(join(dir, ".git/hooks/post-index-change"), 0o755);
    touched(join(dir, "f"));
    return dir;
  },
  "core.hooksPath"() {
    const dir = repository();
    mkdirSync(join(dir, "h"));
    copyFileSync(program, join(dir, "h/post-index-change"));
    chmodSync(join(dir, "h/post-index-change"), 0o755);
    git(dir, "config", "core.hooksPath", join(dir, "h"));
    touched(join(dir, "f"));
    return dir;
  },
  "core.fsmonitor in a submodule"() {
    const dir = withSubmodule();
    git(join(dir, "sub"), "config", "core.fsmonitor", program);
    return dir;
  },
  "a clean filter in a submodule"() {
    const dir = withSubmodule();
    git(join(dir, "sub"), "config", "filter.x.clean", program);
    mkdirSync(join(dir, ".git/modules/sub/info"), { recursive: true });
    writeFileSync(join(dir, ".git/modules/sub/info/attributes"), "* filter=x\n");
    touched(join(dir, "sub/f"));
    return dir;
  },
  "gpg.program for a signed stash"() {
    const dir = repository();
    writeFileSync(join(dir, "f"), "y\n");
    git(dir, "stash", "-q");
    const signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n \n made-up\n -----END PGP SIGNATURE-----";
    const body = `${git(dir, "cat-file", "commit", "refs/stash").replace("\n\n", `\n${signature}\n\n`)}\n`;
    const commit = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], { cwd: dir, input: body });
    git(dir, "update-ref", "--create-reflog", "-m", "made", "refs/stash", String(commit).trim());
    git(dir, "config", "log.showSignature", "true");
    git(dir, "config", "gpg.program", program);
    return dir;
  },
  "core.sshCommand for a missing object"() {
    const dir = repository();
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    for (const [key, value] of [
      ["core.repositoryFormatVersion", "1"],
      ["extensions.partialClone", "o"],
      ["remote.o.promisor", "true"],
      ["remote.o.url", "ssh://example.invalid/r"],
      ["core.sshCommand", program],
    ])
      git(dir, "config", key, value);
    rmSync(join(dir, ".git/objects", tree.slice(0, 2), tree.slice(2)));
    return dir;
  },
};

for (const [name, make] of Object.entries(NAMED))
  test(`the status line starts no program that a folder names: ${name}`, async () => {
    const plain = make();
    rmSync(ran, { force: true });
    for (const args of [
      ["status", "--porcelain=2", "--branch"],
      ["stash", "list"],
    ])
      spawnSync("git", args, { cwd: plain, stdio: "ignore" });
    assert.ok(existsSync(ran), "plain Git starts it, so this case tests something");
    const dir = make();
    rmSync(ran, { force: true });
    await readGitStatus(dir);
    assert.ok(!existsSync(ran), "the status line does not");
  });

test("no program of the folder runs when PATH names the folder itself", async () => {
  // A relative or an empty entry on PATH means the folder that Git runs in.
  const dir = repository();
  writeFileSync(join(dir, "f"), "changed\n");
  const plain = await readGitStatus(dir);
  assert.equal(plain?.modified, 1);
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  for (const name of ["git", "tidy"])
    for (const folder of [dir, join(dir, "node_modules/.bin")]) {
      writeFileSync(join(folder, name), `#!/bin/sh\necho ${name} >> "${ran}"\ncat\n`);
      chmodSync(join(folder, name), 0o755);
    }
  writeFileSync(join(dir, ".git/info/exclude"), "git\ntidy\nnode_modules\n");
  // The person's own filter, by its bare name, as Git LFS installs it.
  writeFileSync(join(dir, ".git/info/attributes"), "* filter=mine\n");
  const config = readFileSync(globalConfig, "utf8");
  appendFileSync(globalConfig, `[filter "mine"]\n\tclean = tidy\n`);
  const path = process.env.PATH;
  try {
    for (const entry of [`./node_modules/.bin:${path}`, `:${path}`, `${path}:`, `.:${path}`]) {
      rmSync(ran, { force: true });
      process.env.PATH = entry;
      const shown = await readGitStatus(dir);
      assert.equal(existsSync(ran) ? readFileSync(ran, "utf8") : "", "", entry);
      assert.deepEqual([shown?.branch, shown?.unread], ["main", false], entry);
    }
    process.env.PATH = "./node_modules/.bin:";
    assert.equal(await readGitStatus(dir), undefined, "no Git but the folder's own");
    assert.ok(!existsSync(ran));
  } finally {
    process.env.PATH = path;
    writeFileSync(globalConfig, config);
  }
});

test("Git LFS stays on, unless the folder names a program for LFS to run", async (t) => {
  if (spawnSync("git", ["lfs", "version"], { stdio: "ignore" }).status !== 0) return t.skip("git-lfs is not installed");
  const before = readFileSync(globalConfig, "utf8");
  appendFileSync(
    globalConfig,
    '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
  );
  try {
    const lfs = () => {
      const dir = repository();
      writeFileSync(join(dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
      writeFileSync(join(dir, "a.bin"), "large\n");
      git(dir, "add", ".");
      git(dir, "commit", "-qm", "lfs");
      touched(join(dir, "a.bin"));
      return dir;
    };
    assert.equal((await readGitStatus(lfs()))?.modified, 0, "a touched LFS file is not modified");
    const named = () => {
      const dir = lfs();
      git(dir, "config", "lfs.extension.x.clean", program);
      git(dir, "config", "lfs.extension.x.smudge", program);
      git(dir, "config", "lfs.extension.x.priority", "0");
      return dir;
    };
    const plain = named();
    rmSync(ran, { force: true });
    spawnSync("git", ["status", "--porcelain=2"], { cwd: plain, stdio: "ignore" });
    assert.ok(existsSync(ran), "plain Git starts it, so this case tests something");
    const dir = named();
    rmSync(ran, { force: true });
    await readGitStatus(dir);
    assert.ok(!existsSync(ran), "the status line does not");
  } finally {
    writeFileSync(globalConfig, before);
  }
});

test("a filter from the person's own config stays on", async () => {
  const before = readFileSync(globalConfig, "utf8");
  appendFileSync(globalConfig, `[filter "mine"]\n\tclean = ${program}\n`);
  try {
    const dir = repository();
    attributes(dir, "mine");
    rmSync(ran, { force: true });
    assert.equal((await readGitStatus(dir))?.modified, 0);
    assert.ok(existsSync(ran));
  } finally {
    writeFileSync(globalConfig, before);
  }
});

/** @type {Record<string, () => string | undefined>} */
const ORDINARY = {
  "nothing changed": repository,
  "every kind of change"() {
    const dir = repository();
    for (const name of ["gone", "old", "staged"]) writeFileSync(join(dir, name), `${name} ${"text ".repeat(20)}\n`);
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    rmSync(join(dir, "gone"));
    git(dir, "mv", "old", "new");
    writeFileSync(join(dir, "staged"), "other\n");
    git(dir, "add", "staged");
    writeFileSync(join(dir, "f"), "changed\n");
    writeFileSync(join(dir, "untracked"), "u\n");
    return dir;
  },
  "a linked worktree"() {
    const dir = repository();
    git(dir, "worktree", "add", "-q", "-b", "side", join(root, `w${made}`));
    writeFileSync(join(root, `w${made}`, "f"), "changed\n");
    return join(root, `w${made}`);
  },
  "a detached head"() {
    const dir = repository();
    git(dir, "checkout", "-q", "--detach");
    return dir;
  },
  "no commit yet"() {
    const dir = join(root, `r${++made}`);
    mkdirSync(dir);
    git(dir, "init", "-q");
    writeFileSync(join(dir, "f"), "x\n");
    return dir;
  },
  "two stashes, read from a linked worktree"() {
    const dir = repository();
    for (const text of ["y\n", "z\n"]) {
      writeFileSync(join(dir, "f"), text);
      git(dir, "stash", "-q");
    }
    git(dir, "worktree", "add", "-q", "-b", "side", join(root, `w${made}`));
    return join(root, `w${made}`);
  },
  "commits ahead and behind"() {
    const source = repository();
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", source, dir);
    writeFileSync(join(source, "f"), "theirs\n");
    git(source, "commit", "-qam", "theirs");
    git(dir, "fetch", "-q");
    for (const n of [1, 2]) git(dir, "commit", "-q", "--allow-empty", "-m", `mine ${n}`);
    return dir;
  },
  "a submodule at another commit"() {
    const dir = withSubmodule();
    git(join(dir, "sub"), "commit", "-q", "--allow-empty", "-m", "next");
    return dir;
  },
  "a sparse checkout"() {
    const dir = repository();
    for (const name of ["in", "out"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "g"), "g\n");
    }
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    git(dir, "sparse-checkout", "set", "in");
    writeFileSync(join(dir, "in/g"), "changed\n");
    return dir;
  },
  "a partial clone, since Git 2.45"() {
    if (version < 2045) return undefined;
    const source = repository();
    git(source, "config", "uploadpack.allowFilter", "true");
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", "--filter=blob:none", `file://${source}`, dir);
    writeFileSync(join(dir, "f"), "changed\n");
    return dir;
  },
  "settings as git-crypt makes them"() {
    const dir = repository();
    for (const [key, value] of [
      ["filter.git-crypt.clean", "cat"],
      ["filter.git-crypt.smudge", "cat"],
      ["filter.git-crypt.required", "true"],
      ["diff.git-crypt.textconv", "cat"],
    ])
      git(dir, "config", key, value);
    writeFileSync(join(dir, ".gitattributes"), "secret filter=git-crypt diff=git-crypt\n");
    writeFileSync(join(dir, "secret"), "s\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    writeFileSync(join(dir, "secret"), "changed\n");
    return dir;
  },
  "settings as husky makes them"() {
    const dir = repository();
    git(dir, "config", "core.hooksPath", ".husky/_");
    writeFileSync(join(dir, "f"), "changed\n");
    return dir;
  },
  "settings as Git LFS makes them"() {
    const dir = repository();
    git(dir, "config", "lfs.repositoryformatversion", "0");
    git(dir, "config", "lfs.https://example.com/a.git/info/lfs.access", "basic");
    git(dir, "config", "lfs.https://example.com/a.git/info/lfs.locksverify", "true");
    return dir;
  },
  "a branch whose name holds other letters and signs"() {
    const source = repository();
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", source, dir);
    git(dir, "checkout", "-q", "-b", "d\u00e9but/a=b.c", "--track", "origin/main");
    git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
    return dir;
  },
  "a folder inside the repository"() {
    const dir = repository();
    mkdirSync(join(dir, "deep/er"), { recursive: true });
    writeFileSync(join(dir, "deep/er/g"), "g\n");
    return join(dir, "deep/er");
  },
};
for (const [name, make] of Object.entries(ORDINARY))
  test(`the status is what plain Git reports: ${name}`, async (t) => {
    const dir = make();
    if (dir === undefined) return t.skip("this Git is too old");
    const shown = await readGitStatus(dir);
    const stashes = git(dir, "stash", "list").split("\n").filter(Boolean).length;
    assert.deepEqual(shown, parsePorcelain(git(dir, "status", "--porcelain=2", "--branch"), stashes));
  });

test("the reads start no other program, also none that turning a setting off could name", async () => {
  const trace = join(root, "trace");
  const dir = NAMED["core.fsmonitor"]();
  process.env.GIT_TRACE2_EVENT = trace;
  try {
    assert.equal((await readGitStatus(dir))?.unread, false);
  } finally {
    delete process.env.GIT_TRACE2_EVENT;
  }
  const events = readFileSync(trace, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(
    events.some(({ event }) => event === "start"),
    "Git wrote its record",
  );
  assert.deepEqual(
    events.filter(({ event }) => event === "child_start" || event === "exec").map(({ argv }) => argv),
    [],
  );
});

test("reading the status leaves the index alone, so it never holds the lock a commit needs", async () => {
  const dir = repository();
  touched(join(dir, "f"));
  const index = readFileSync(join(dir, ".git/index"));
  await readGitStatus(dir);
  assert.deepEqual(readFileSync(join(dir, ".git/index")), index);
});

test("a Git older than 2.31 says that the changes were not read, and starts nothing", async () => {
  const bin = join(root, "old-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n[ "$1" = --version ] && { echo "git version 2.30.9"; exit 0; }\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const dir = NAMED["core.fsmonitor"]();
  writeFileSync(join(dir, "untracked"), "u\n");
  rmSync(ran, { force: true });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.deepEqual(await readGitStatus(dir), { ...parsePorcelain("# branch.head main\n"), unread: true });
  } finally {
    process.env.PATH = path;
  }
  assert.ok(!existsSync(ran));
});

test("a folder cannot pretend that Git reads settings from the environment", async () => {
  const bin = join(root, "git-2.26");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nunset GIT_CONFIG_COUNT\n[ "$1" = --version ] && { echo "git version 2.26.2"; exit 0; }\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const dir = NAMED["core.fsmonitor"]();
  git(dir, "config", "pi-midnight.probe", "1");
  rmSync(ran, { force: true });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.equal((await readGitStatus(dir))?.unread, true);
  } finally {
    process.env.PATH = path;
  }
  assert.ok(!existsSync(ran));
});

test("a setting that pi-midnight does not know leaves the marks out, wherever the folder gives it", async () => {
  for (const [key, value] of [
    ["example.invented", "x"],
    ["constructor.x", "x"], // a name that every JavaScript object has
    ["constructor.x.y", "x"],
    ["core.invented", "x"],
    ["remote.origin.invented", "x"],
    ["filter.x.invented", "x"],
    ["invented.with a middle.part", "x"],
  ]) {
    const dir = repository();
    writeFileSync(join(dir, "untracked"), "u\n");
    assert.equal((await readGitStatus(dir))?.untracked, 1);
    git(dir, "config", key, value);
    assert.deepEqual(await readGitStatus(dir), { ...parsePorcelain("# branch.head main\n"), unread: true }, key);
    git(dir, "config", "--unset", key);
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", key, value);
    assert.equal((await readGitStatus(dir))?.unread, true, `${key} in one worktree`);
  }
});

test("a folder's filter leaves the marks out when its name cannot be given back to Git unchanged", async () => {
  for (const [name, unread] of /** @type {[string, boolean][]} */ ([
    ["plain-name", false],
    ["", true],
    ["two words", true],
    ["a=b", true],
    ["d\u00e9but", true],
  ])) {
    const dir = repository();
    appendFileSync(join(dir, ".git/config"), `[filter "${name}"]\n\tclean = cat\n`);
    assert.equal((await readGitStatus(dir))?.unread, unread, JSON.stringify(name));
  }
});

test("a folder that names more than a program can be given leaves the marks out", async () => {
  const dir = repository();
  const long = Array.from({ length: 40 }, (_, i) => `[filter "${i}${"a".repeat(50_000)}"]\n\tclean = x\n`);
  appendFileSync(join(dir, ".git/config"), long.join(""));
  assert.deepEqual(await readGitStatus(dir), { ...parsePorcelain("# branch.head main\n"), unread: true });
});

test("a config of several megabytes leaves the marks out", async () => {
  const dir = NAMED["a clean filter through .git/info/attributes"]();
  appendFileSync(join(dir, ".git/config"), `[user]\n${`\tname = ${"x".repeat(1000)}\n`.repeat(6000)}`);
  rmSync(ran, { force: true });
  assert.deepEqual(await readGitStatus(dir), { ...parsePorcelain("# branch.head main\n"), unread: true });
  assert.ok(!existsSync(ran));
});

test("each call that fails leaves the branch, and no Git part when the branch cannot be read either", async () => {
  const bin = join(root, "failing-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const fails = (/** @type {string} */ when) => {
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$1" in ${when}) exit 1 ;; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
  };
  const dir = repository();
  const alone = { ...parsePorcelain("# branch.head main\n"), unread: true };
  const path = process.env.PATH;
  try {
    let n = 0;
    for (const [when, shown] of /** @type {[string, any][]} */ ([
      ["--version", alone],
      ["config", alone],
      ["status", alone],
      ["rev-list", parsePorcelain("# branch.head main\n")],
      ["config|symbolic-ref", undefined],
      ["*", undefined],
    ])) {
      fails(when);
      process.env.PATH = `${bin}:${path}:/n${++n}`; // The version is remembered for each PATH.
      assert.deepEqual(await readGitStatus(dir), shown, `${when} fails`);
    }
    process.env.PATH = join(root, "no such folder");
    assert.equal(await readGitStatus(dir), undefined, "no git at all");
  } finally {
    process.env.PATH = path;
  }
});

test("a setting whose source Git does not name counts as the folder's, unless Git gives it everywhere", async () => {
  // Apple's Git lists the settings it ships under the scope "unknown".
  const bin = join(root, "shipped-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const dir = repository();
  const path = process.env.PATH;
  try {
    for (const [everywhere, unread] of /** @type {[boolean, boolean][]} */ ([
      [true, false],
      [false, true],
    ])) {
      const extra = `printf 'unknown\\000example.shipped\\nx\\000'`;
      const when = everywhere ? extra : `[ "$PWD" = / ] || ${extra}`;
      writeFileSync(join(bin, "git"), `#!/bin/sh\nif [ "$1" = config ]; then ${when}; fi\nexec "${real}" "$@"\n`);
      chmodSync(join(bin, "git"), 0o755);
      process.env.PATH = `${bin}:${path}:/shipped-${everywhere}`; // The answer is remembered for each PATH.
      assert.equal((await readGitStatus(dir))?.unread, unread);
    }
  } finally {
    process.env.PATH = path;
  }
});

test("a setting that pi-midnight does not know may stand in the person's own config", async () => {
  const before = readFileSync(globalConfig, "utf8");
  appendFileSync(globalConfig, "[example]\n\tinvented = x\n");
  try {
    assert.deepEqual(await readGitStatus(repository()), parsePorcelain("# branch.head main\n"));
  } finally {
    writeFileSync(globalConfig, before);
  }
});

test("changes inside a submodule set no mark until they are committed there", async () => {
  const dir = withSubmodule();
  const sub = join(dir, "sub");
  writeFileSync(join(sub, "f"), "changed\n");
  writeFileSync(join(sub, "new"), "x\n");
  assert.match(git(dir, "status", "--porcelain"), /sub/, "plain Git reports them");
  const before = await readGitStatus(dir);
  assert.deepEqual([before?.modified, before?.untracked, before?.unread], [0, 0, false]);
  git(sub, "commit", "-qam", "next");
  assert.equal((await readGitStatus(dir))?.modified, 1);
});

test("a partial clone leaves the marks out before Git 2.45, which can still start a fetch", async () => {
  const bin = join(root, "git-2.44");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n[ "$1" = --version ] && { echo "git version 2.44.0"; exit 0; }\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    for (const key of ["extensions.partialClone", "remote.o.promisor", "remote.o.partialclonefilter"]) {
      const dir = repository();
      assert.equal((await readGitStatus(dir))?.unread, false);
      git(dir, "config", key, key.endsWith("promisor") ? "true" : "o");
      assert.equal((await readGitStatus(dir))?.unread, true, key);
    }
  } finally {
    process.env.PATH = path;
  }
});

test("a partial clone in the person's own config starts no program of the folder before Git 2.45", async () => {
  // A Git before 2.45 does not know GIT_NO_LAZY_FETCH, and fetches an object that is missing. An alias of the folder can
  // stand in for the program of a protocol, so the folder must not know the name of the one that is allowed.
  const bin = join(root, "git-lazy");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n[ "$1" = --version ] && { echo "git version 2.44.0"; exit 0; }\nunset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  // It ends at once, because Git waits for the answer of a protocol's program.
  const helper = join(bin, "helper");
  writeFileSync(helper, `#!/bin/sh\necho x >> "${ran}"\nexit 1\n`);
  chmodSync(helper, 0o755);
  // A new folder each time, because this fetch writes a partial-clone setting into the folder's own config.
  const lacking = () => {
    const dir = repository();
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    rmSync(join(dir, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true });
    git(dir, "config", "remote.o.url", "none::x");
    git(dir, "config", "alias.remote-none", `!${helper}`);
    return dir;
  };
  const path = process.env.PATH;
  const person = readFileSync(globalConfig, "utf8");
  try {
    for (const [name, value] of [
      ["promisor", "true"],
      ["partialclonefilter", "blob:none"],
    ]) {
      writeFileSync(globalConfig, `${person}[remote "o"]\n\t${name} = ${value}\n`);
      const [plain, read] = [lacking(), lacking()];
      process.env.PATH = `${bin}:${path}`;
      rmSync(ran, { force: true });
      spawnSync("git", ["status"], { cwd: plain, env: { ...process.env, GIT_ALLOW_PROTOCOL: "none" } });
      assert.equal(existsSync(ran), true, `plain Git starts the program with ${name}`);
      rmSync(ran, { force: true });
      assert.equal((await readGitStatus(read))?.unread, true, name);
      assert.equal(existsSync(ran), false, `the folder's program ran with ${name}`);
      process.env.PATH = path;
    }
  } finally {
    process.env.PATH = path;
    writeFileSync(globalConfig, person);
    rmSync(ran, { force: true });
  }
});

/** Text and bytes as one, for a name that is not valid UTF-8. @param {(string | Buffer)[]} parts */
const bytes = (...parts) => Buffer.concat(parts.map((part) => Buffer.from(part)));

test("a hook that the folder's config gives leaves the marks out, whatever its name", async (t) => {
  if (version < 2054) return t.skip("Git reads hooks from its config since 2.54");
  for (const [name, section] of /** @type {[string, Buffer][]} */ ([
    ["a name", bytes('[hook "x"]')],
    ["no name", bytes("[hook]")],
    ["an empty name", bytes('[hook ""]')],
    ["a name that is not valid UTF-8", bytes('[hook "', Buffer.from([0xff]), '"]')],
  ])) {
    const make = () => {
      const dir = repository();
      appendFileSync(
        join(dir, ".git/config"),
        bytes(section, `\n\tevent = post-index-change\n\tcommand = ${program}\n`),
      );
      touched(join(dir, "f"));
      return dir;
    };
    rmSync(ran, { force: true });
    spawnSync("git", ["status"], { cwd: make(), stdio: "ignore" });
    assert.ok(existsSync(ran), `plain Git starts the hook with ${name}`);
    const dir = make();
    rmSync(ran, { force: true });
    assert.equal((await readGitStatus(dir))?.unread, true, name);
    assert.equal(existsSync(ran), false, `the status line started the hook with ${name}`);
  }
});

test("a name that is not valid UTF-8 hides no filter and no partial clone", async () => {
  const name = Buffer.from([0xff]);
  const filter = repository();
  appendFileSync(join(filter, ".git/config"), bytes('[filter "', name, '"]\n\tclean = cat\n'));
  assert.equal((await readGitStatus(filter))?.unread, true, "filter");
  const bin = join(root, "git-lazy-bytes");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const helper = join(bin, "helper");
  writeFileSync(helper, `#!/bin/sh\necho x >> "${ran}"\nexit 1\n`);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n[ "$1" = --version ] && { echo "git version 2.44.0"; exit 0; }\nunset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"\n`,
  );
  for (const file of ["helper", "git"]) chmodSync(join(bin, file), 0o755);
  const lacking = () => {
    const dir = repository();
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    rmSync(join(dir, ".git/objects", tree.slice(0, 2), tree.slice(2)));
    git(dir, "config", "alias.remote-none", `!${helper}`);
    appendFileSync(join(dir, ".git/config"), bytes('[remote "', name, '"]\n\turl = none::x\n\tpromisor = true\n'));
    return dir;
  };
  const path = process.env.PATH;
  try {
    for (const PATH of [`${bin}:${path}`, path]) {
      process.env.PATH = PATH;
      const [plain, dir] = [lacking(), lacking()];
      rmSync(ran, { force: true });
      if (PATH !== path) {
        spawnSync("git", ["status"], {
          cwd: plain,
          stdio: "ignore",
          env: { ...process.env, GIT_ALLOW_PROTOCOL: "none" },
        });
        assert.ok(existsSync(ran), "plain Git before 2.45 starts the program of that remote");
        rmSync(ran, { force: true });
      }
      assert.equal((await readGitStatus(dir))?.unread, true, "remote");
      assert.equal(existsSync(ran), false, "the status line starts nothing");
    }
  } finally {
    process.env.PATH = path;
  }
});

test("a clone that lacks an object shows its branch, and says that the changes were not read", async () => {
  assert.deepEqual(await readGitStatus(NAMED["core.sshCommand for a missing object"]()), {
    ...parsePorcelain("# branch.head main\n"),
    unread: true,
  });
});

test("a folder outside any repository has no status", async () => {
  const dir = join(root, "plain folder");
  mkdirSync(dir);
  assert.equal(await readGitStatus(dir), undefined);
});
