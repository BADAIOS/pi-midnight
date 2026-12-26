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
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import promises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { after, before, test } from "node:test";
import { parsePorcelain, readGitStatus } from "../../lib/git.mjs";
import { exited } from "../helpers/processes.mjs";
import { processTempDir, tempDir } from "../helpers/temp-dir.mjs";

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
  mkdirSync(join(root, ".config/git"), { recursive: true });
  writeFileSync(join(root, ".config/git/ignore"), "*.mine\n");
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  // The person's own config is found through HOME, which every Git version reads.
  process.env.HOME = root;
  delete process.env.XDG_CONFIG_HOME;
  // The computer's own system config must not decide what a test finds.
  process.env.GIT_CONFIG_NOSYSTEM = "1";
});
after(() => {
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  Object.assign(process.env, kept);
  rmSync(root, { recursive: true, force: true });
});

const realGit = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
/** Shows that the program a folder names would start: plain Git starts it. @param {string} dir @param {string} [what] */
function live(dir, what = "") {
  rmSync(ran, { force: true });
  // Without the lock, this leaves the index alone, so the next reading has to look at the file again.
  spawnSync(realGit, ["--no-optional-locks", "status"], { cwd: dir, stdio: "ignore" });
  assert.ok(existsSync(ran), `plain Git starts the program, so this case tests something ${what}`);
  rmSync(ran, { force: true });
}
/** For a stand-in for Git: goes to the folder that `-C` names, as Git does. */
const GO = '[ "$1" = -C ] && { cd "$2" || exit 1; shift 2; }\n';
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
/** One changed, one new and one unchanged file. @param {string[]} [setting] @param {string[]} init */
function changed(setting = [], ...init) {
  const dir = join(root, `r${++made}`);
  mkdirSync(dir);
  git(dir, "init", "-q", ...init);
  for (const name of ["f", "same"]) writeFileSync(join(dir, name), `${name[0]}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "a");
  if (setting.length) git(dir, "config", ...setting);
  writeFileSync(join(dir, "f"), "changed\n");
  writeFileSync(join(dir, "new"), "n\n");
  return dir;
}
/** Two renamed files, each with a small change, so that Git has to compare them. @param {string} key @param {string} value */
function renamed(key, value) {
  const dir = repository();
  const text = (/** @type {string} */ name) => Array.from({ length: 40 }, (_, i) => `${name} ${i}\n`).join("");
  for (const name of ["one", "two"]) writeFileSync(join(dir, name), text(name));
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "b");
  for (const name of ["one", "two"]) {
    git(dir, "mv", name, `${name} moved`);
    appendFileSync(join(dir, `${name} moved`), "more\n");
  }
  git(dir, "add", ".");
  const count = () => git(dir, "status", "--porcelain").match(/^R/gm)?.length ?? 0;
  assert.equal(count(), 2, "without the setting, plain Git finds both");
  git(dir, "config", key, value);
  assert.equal(count(), 0, "with it, none");
  return dir;
}
/**
 * A file that Git changes on its way into the index, committed and then saved again. Only Git with the same settings sees
 * that nothing changed.
 * @param {(dir: string) => void} prepare @param {string} [text]
 */
function savedAgain(prepare, text = "s\r\n") {
  const dir = join(root, `r${++made}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  prepare(dir);
  writeFileSync(join(dir, "same"), text);
  git(dir, "add", "same");
  git(dir, "commit", "-qm", "a");
  touched(join(dir, "same"));
  // Without the lock, this leaves the index alone, so Git reads the file again next time.
  assert.equal(git(dir, "--no-optional-locks", "status", "--porcelain", "-uno"), "", "plain Git sees no change");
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
  "a filter whose name holds a control character"() {
    const dir = repository();
    appendFileSync(join(dir, ".git/config"), `[filter "a\x7fb"]\n\tclean = ${program}\n`);
    attributes(dir, "a\x7fb");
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

test("a filter added in the moment before Git compares the files does not run", async () => {
  // A folder that another computer or a sync client writes can change between any two Git calls. This stand-in for Git
  // makes the change at the last possible moment: when `git status` is called, before the real one starts.
  const bin = join(root, "changing-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const dir = repository();
  // As long as the committed text, so that Git has to read the file, through the filter, to see the change.
  writeFileSync(join(dir, "f"), "y\n");
  attributes(dir, "late");
  const added = join(bin, "added");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nfor word; do\n  if [ "$word" = status ]; then\n    "${real}" config --file "${dir}/.git/config" filter.late.clean "${program}"\n    echo x >> "${added}"\n    break\n  fi\ndone\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  rmSync(ran, { force: true });
  await withEnv({ PATH: `${bin}:${process.env.PATH}` }, async () => {
    const shown = await readGitStatus(dir);
    assert.ok(existsSync(added), "the filter was added during the reading");
    assert.ok(!existsSync(ran), "the filter of the folder started a program");
    assert.equal(shown?.modified, 1);
    execFileSync("git", ["-C", dir, "status"], { stdio: "ignore" });
    assert.ok(existsSync(ran), "plain Git starts the program");
  });
});

test("no program of the folder runs when PATH names the folder itself", async () => {
  // A relative or an empty entry on PATH means the folder that Git runs in.
  const dir = repository();
  // As long as the committed text, so that Git has to read the file, through the filter below.
  writeFileSync(join(dir, "f"), "y\n");
  touched(join(dir, "f"));
  const plain = await readGitStatus(dir);
  assert.equal(plain?.modified, 1);
  mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
  // A name that no computer has, so that only the folder can answer for it.
  for (const name of ["git", "only-in-this-folder"])
    for (const folder of [dir, join(dir, "node_modules/.bin")]) {
      writeFileSync(join(folder, name), `#!/bin/sh\necho ${name} >> "${ran}"\ncat\n`);
      chmodSync(join(folder, name), 0o755);
    }
  writeFileSync(join(dir, ".git/info/exclude"), "git\nonly-in-this-folder\nnode_modules\n");
  // A filter of the person, by its bare name, as Git LFS installs it. It is off, so nothing looks for it.
  writeFileSync(join(dir, ".git/info/attributes"), "* filter=mine\n");
  const config = readFileSync(globalConfig, "utf8");
  appendFileSync(globalConfig, `[filter "mine"]\n\tclean = only-in-this-folder\n`);
  const path = process.env.PATH;
  try {
    for (const entry of [`./node_modules/.bin:${path}`, `:${path}`, `${path}:`, `.:${path}`]) {
      process.env.PATH = entry;
      live(dir, entry);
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

const LFS =
  '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n';
const hasLfs = spawnSync("git", ["lfs", "version"], { stdio: "ignore" }).status === 0;
/** A repository with one file that Git LFS keeps, saved again without a change. */
function withLfs() {
  const dir = repository();
  writeFileSync(join(dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  writeFileSync(join(dir, "a.bin"), "large\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "lfs");
  touched(join(dir, "a.bin"));
  return dir;
}
/** Runs `body` with more in the person's own config, and with more variables. @param {string} config @param {Record<string, string>} env @param {() => Promise<void>} body */
async function asPerson(config, env, body) {
  const before = readFileSync(globalConfig, "utf8");
  appendFileSync(globalConfig, config);
  Object.assign(process.env, env);
  try {
    await body();
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
    writeFileSync(globalConfig, before);
  }
}

// The person's own filters are harmless, but the folder decides what they work on, and what they start in turn.
/** @type {Record<string, { config?: string, env?: Record<string, string>, make: () => string, lfs?: boolean }>} */
const THROUGH_OWN_FILTER = {
  "an alias that the filter calls": {
    config: '[alias]\n\ttidy = !cat\n[filter "mine"]\n\tclean = git tidy\n',
    make() {
      const dir = repository();
      git(dir, "config", "alias.tidy", `!${program}`);
      attributes(dir, "mine");
      return dir;
    },
  },
  "a filter that has only a process": {
    config: '[alias]\n\ttidy = !cat\n[filter "mine"]\n\tprocess = git tidy\n',
    make() {
      const dir = repository();
      git(dir, "config", "alias.tidy", `!${program}`);
      attributes(dir, "mine");
      return dir;
    },
  },
  // Git prefers a process to the other commands, so only a process shows that the variable wins.
  "a filter from GIT_CONFIG_PARAMETERS, which wins over GIT_CONFIG_COUNT": {
    env: { GIT_CONFIG_PARAMETERS: "'filter.mine.process=git tidy'" },
    make() {
      const dir = repository();
      git(dir, "config", "alias.tidy", `!${program}`);
      attributes(dir, "mine");
      return dir;
    },
  },
  "a program for Git LFS to run": {
    config: LFS,
    lfs: true,
    make() {
      const dir = withLfs();
      git(dir, "config", "lfs.extension.x.clean", program);
      git(dir, "config", "lfs.extension.x.smudge", program);
      git(dir, "config", "lfs.extension.x.priority", "0");
      return dir;
    },
  },
};
for (const [name, { config = "", env = {}, make, lfs }] of Object.entries(THROUGH_OWN_FILTER))
  test(`no program of the folder runs through the person's own filter: ${name}`, async (t) => {
    if (lfs && !hasLfs) return t.skip("git-lfs is not installed");
    await asPerson(config, env, async () => {
      const [plain, dir] = [make(), make()];
      rmSync(ran, { force: true });
      spawnSync("git", ["status", "--porcelain=2"], { cwd: plain, stdio: "ignore" });
      assert.ok(existsSync(ran), "plain Git starts it, so this case tests something");
      rmSync(ran, { force: true });
      assert.equal((await readGitStatus(dir))?.unread, false);
      assert.ok(!existsSync(ran), "the status line does not");
    });
  });

test("Git LFS writes nothing while the status is read, also not through a link out of the folder", async (t) => {
  if (!hasLfs) return t.skip("git-lfs is not installed");
  await asPerson(LFS, {}, async () => {
    const make = () => {
      const [dir, outside] = [withLfs(), join(root, `outside${made}`)];
      mkdirSync(outside);
      rmSync(join(dir, ".git/lfs"), { recursive: true, force: true });
      symlinkSync(outside, join(dir, ".git/lfs"));
      return { dir, outside };
    };
    const [plain, read] = [make(), make()];
    spawnSync("git", ["status", "--porcelain=2"], { cwd: plain.dir, stdio: "ignore" });
    assert.notDeepEqual(readdirSync(plain.outside), [], "plain Git lets Git LFS write there");
    assert.equal((await readGitStatus(read.dir))?.unread, false);
    assert.deepEqual(readdirSync(read.outside), []);
  });
});

test("no filter of the person runs, so a file it changes can show as modified after it was saved again", async () => {
  await asPerson(`[filter "mine"]\n\tclean = tr a-z A-Z\n`, {}, async () => {
    const dir = repository();
    writeFileSync(join(dir, ".gitattributes"), "f filter=mine\n");
    git(dir, "add", ".gitattributes");
    git(dir, "add", "--renormalize", ".");
    git(dir, "commit", "-qm", "filtered");
    touched(join(dir, "f"));
    assert.equal((await readGitStatus(dir))?.modified, 1);
    assert.equal(git(dir, "status", "--porcelain"), "", "with the filter, plain Git sees no change");
  });
});

test("a file that only another program touched shows no change where the folder says so", async () => {
  // Such as a backup. With Git LFS and other filters, a file that Git reads again shows as modified.
  for (const setting of [
    ["core.trustctime", "false"],
    ["core.checkStat", "minimal"],
  ]) {
    const dir = repository();
    writeFileSync(join(dir, ".gitattributes"), "f filter=mine\n");
    git(dir, "config", "filter.mine.clean", "tr a-z A-Z");
    git(dir, "add", ".gitattributes");
    git(dir, "add", "--renormalize", ".");
    git(dir, "commit", "-qm", "filtered");
    touched(join(dir, "f"));
    git(dir, "status");
    // Times count in whole seconds here.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    chmodSync(join(dir, "f"), 0o600);
    assert.equal((await readGitStatus(dir))?.modified, 1, "without the setting, Git reads the file again");
    git(dir, "config", ...setting);
    assert.equal((await readGitStatus(dir))?.modified, 0, setting[0]);
  }
});

test("an unusual filter name takes no marks away, and its program does not run", async () => {
  for (const name of ["plain-name", "", "two words", "a=b", "d\u00e9but", "a\x01b", "a\x7fb"]) {
    const what = JSON.stringify(name);
    const filter = `[filter "${name}"]\n\tclean = ${program}\n`;
    const withChange = () => {
      const dir = repository();
      writeFileSync(join(dir, "f"), "y\n");
      attributes(dir, name);
      return dir;
    };
    await asPerson(filter, {}, async () => {
      const dir = withChange();
      // An attributes file cannot name a filter with a space in it, so Git never starts that one.
      if (!name.includes(" ")) live(dir, what);
      assert.equal((await readGitStatus(dir))?.modified, 1, `yours: ${what}`);
      assert.ok(!existsSync(ran), `yours: ${what}`);
    });
    const dir = withChange();
    appendFileSync(join(dir, ".git/config"), filter);
    if (!name.includes(" ")) live(dir, what);
    assert.equal((await readGitStatus(dir))?.modified, 1, `the folder's: ${what}`);
    assert.ok(!existsSync(ran), `the folder's: ${what}`);
  }
});

/**
 * Runs `body` with these variables, and puts back what was there.
 * @template T @param {Record<string, string>} env @param {() => Promise<T>} body
 */
async function withEnv(env, body) {
  const before = { ...process.env };
  Object.assign(process.env, env);
  try {
    return await body();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  }
}

test("Git gets only the known variables, and starts outside the opened folder", async () => {
  const bin = join(root, "git-environment");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const log = join(bin, "log");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nstart=$PWD\n${GO}{ echo "$1 folder=$start"; env | sed "s/^/$1 /"; } >> "${log}"\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const dir = repository();
  const known = {
    GIT_DIR: join(dir, ".git"),
    GIT_WORK_TREE: dir,
    GIT_CEILING_DIRECTORIES: root,
    GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.abbrev",
    GIT_CONFIG_VALUE_0: "12",
    XDG_CONFIG_HOME: join(root, "no config here"),
    SUDO_UID: "501",
  };
  const lists = {
    PATH: `./node_modules/.bin:${bin}::${process.env.PATH}:.`,
    LD_LIBRARY_PATH: "/no such/a;.:/no such/b:relative:",
    DYLD_LIBRARY_PATH: ":/no such/c:.",
  };
  const others = {
    GIT_CONFIG: globalConfig,
    GIT_CONFIG_PARAMETERS: "'core.abbrev=13'",
    GIT_INDEX_FILE: join(dir, ".git/index"),
    GIT_EXEC_PATH: "",
    GIT_TRACE: join(bin, "trace"),
    GIT_SSH_COMMAND: program,
    GCONV_PATH: ".",
    LD_PRELOAD: "",
    DYLD_INSERT_LIBRARIES: "",
    NODE_OPTIONS: "",
    PAGER: program,
    TMPDIR: ".",
    INVENTED_LATER: "1",
  };
  // A Mac's git needs a real folder here. Elsewhere nothing reads it.
  const tools = spawnSync("xcode-select", ["-p"], { encoding: "utf8" }).stdout?.trim() || "/no such/tools";
  for (const DEVELOPER_DIR of [tools, "relative"]) {
    rmSync(log, { force: true });
    await withEnv({ ...known, ...lists, ...others, DEVELOPER_DIR }, async () => {
      assert.equal((await readGitStatus(dir))?.unread, false);
    });
    /** @type {Record<string, Record<string, string>>} */
    const given = {};
    for (const line of readFileSync(log, "utf8").trim().split("\n")) {
      const [, command, name, value] = /^(\S+) ([A-Za-z_0-9]+)=(.*)$/.exec(line) ?? [];
      given[command] = { ...given[command], [name]: value };
    }
    // The version is remembered for each PATH.
    const calls = ["config", "rev-parse", "status", "symbolic-ref"];
    assert.deepEqual(Object.keys(given).sort(), DEVELOPER_DIR === tools ? ["--version", ...calls] : calls);
    const quiet = ["GIT_OPTIONAL_LOCKS", "GIT_NO_LAZY_FETCH", "GIT_ALLOW_PROTOCOL"];
    // Only the comparison gets these, with values of pi-midnight's own.
    const own = {
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_WORK_TREE: realpathSync(dir),
      GIT_INDEX_FILE: join(realpathSync(dir), ".git/index"),
      GIT_OBJECT_DIRECTORY: join(realpathSync(dir), ".git/objects"),
      HOME: "/dev/null",
    };
    // The shell sets these itself, and macOS the last one.
    const shell = ["_", "OLDPWD", "PWD", "SHLVL", "__CF_USER_TEXT_ENCODING"];
    for (const [command, got] of Object.entries(given)) {
      assert.equal(got.folder, "/", command);
      const names = Object.keys(got).filter((name) => name !== "folder" && !shell.includes(name));
      const compares = command === "status";
      // A Mac's own shell drops DYLD_LIBRARY_PATH, so only Linux shows here what became of it.
      const expected = ["PATH", "LD_LIBRARY_PATH", ...quiet];
      expected.push(...(compares ? ["GIT_DIR", ...Object.keys(own)] : ["HOME", ...Object.keys(known)]));
      if (DEVELOPER_DIR === tools) expected.push("DEVELOPER_DIR");
      assert.deepEqual(names.filter((name) => name !== "DYLD_LIBRARY_PATH").sort(), expected.sort(), command);
      if (compares) {
        assert.deepEqual(Object.fromEntries(Object.keys(own).map((name) => [name, got[name]])), own);
        // TMPDIR is relative here, and would lead into the folder where Pi runs.
        assert.equal(dirname(got.GIT_DIR), realpathSync("/tmp"));
        assert.ok(!existsSync(got.GIT_DIR), "the repository of our own is gone");
      }
      assert.equal(got.PATH, `${bin}:${(process.env.PATH ?? "").split(":").filter(isAbsolute).join(":")}`, command);
      assert.equal(got.LD_LIBRARY_PATH, "/no such/a:/no such/b", command);
      assert.equal(got.DYLD_LIBRARY_PATH, process.platform === "darwin" ? undefined : "/no such/c", command);
    }
  }
});

test("Apple's git takes no helper from the opened folder through DEVELOPER_DIR", async (t) => {
  const make = (/** @type {string} */ dir) => {
    mkdirSync(join(dir, "usr/bin"), { recursive: true });
    copyFileSync(program, join(dir, "usr/bin/xcrun"));
    chmodSync(join(dir, "usr/bin/xcrun"), 0o755);
    return dir;
  };
  // Made first, because with this variable the test's own Git fails too.
  const [plainGit, read, plain] = [make(repository()), make(repository()), make(join(root, "no-repository"))];
  await withEnv({ DEVELOPER_DIR: "." }, async () => {
    rmSync(ran, { force: true });
    spawnSync("git", ["status"], { cwd: plainGit, stdio: "ignore" });
    if (!existsSync(ran)) return t.skip("this git is not the one that Apple ships");
    rmSync(ran, { force: true });
    assert.equal((await readGitStatus(read))?.unread, false);
    assert.equal(await readGitStatus(plain), undefined);
    assert.ok(!existsSync(ran), "the status line does not start it");
  });
});

// The variables that could lead Git to a filter of the folder.
/** @type {Record<string, () => { dir: string, env: Record<string, string>, since?: number, outside?: boolean }>} */
const WITH_VARIABLE = {
  "GIT_CONFIG, which hides the folder's settings from git config"() {
    return { dir: withFilter(), env: { GIT_CONFIG: globalConfig } };
  },
  "GIT_DIR and GIT_WORK_TREE, which lead to another repository"() {
    const other = withFilter();
    return { dir: repository(), env: { GIT_DIR: join(other, ".git"), GIT_WORK_TREE: other } };
  },
  "a relative GIT_DIR"() {
    return { dir: withFilter(), env: { GIT_DIR: ".git" } };
  },
  "GIT_CEILING_DIRECTORIES above the repository"() {
    return { dir: withFilter(), env: { GIT_CEILING_DIRECTORIES: root } };
  },
  GIT_DISCOVERY_ACROSS_FILESYSTEM() {
    return { dir: withFilter(), env: { GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" } };
  },
  GIT_CONFIG_NOSYSTEM() {
    return { dir: withFilter(), env: { GIT_CONFIG_NOSYSTEM: "1" } };
  },
  "a filter in the file of GIT_CONFIG_GLOBAL"() {
    return { dir: named("mine"), env: { GIT_CONFIG_GLOBAL: configWithFilter() }, since: 2032 };
  },
  "a filter in the file of GIT_CONFIG_SYSTEM"() {
    return {
      dir: named("mine"),
      env: { GIT_CONFIG_SYSTEM: configWithFilter(), GIT_CONFIG_NOSYSTEM: "0" },
      since: 2032,
    };
  },
  "a filter from GIT_CONFIG_COUNT"() {
    return {
      dir: named("mine"),
      env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "filter.mine.clean", GIT_CONFIG_VALUE_0: program },
    };
  },
};
/** A repository whose files go through a filter of this name. @param {string} name */
function named(name) {
  const dir = repository();
  attributes(dir, name);
  return dir;
}
function withFilter() {
  const dir = named("x");
  git(dir, "config", "filter.x.clean", program);
  return dir;
}
function configWithFilter() {
  const file = join(root, `config${++made}`);
  writeFileSync(file, `[filter "mine"]\n\tclean = ${program}\n`);
  return file;
}
for (const [name, make] of Object.entries(WITH_VARIABLE))
  test(`no filter runs, whatever the environment gives: ${name}`, async (t) => {
    const [plain, read] = [make(), make()];
    if (version < (plain.since ?? 0)) return t.skip("this Git does not read the variable");
    await withEnv(plain.env, async () => {
      rmSync(ran, { force: true });
      spawnSync("git", ["status", "--porcelain=2"], { cwd: plain.dir, stdio: "ignore" });
      assert.ok(existsSync(ran), "plain Git starts it, so this case tests something");
    });
    await withEnv(read.env, async () => {
      rmSync(ran, { force: true });
      assert.equal((await readGitStatus(read.dir))?.unread, false);
      assert.ok(!existsSync(ran), "the status line does not");
    });
  });

test("a relative path in the environment makes no file of the folder the person's own config", async () => {
  /** @type {[Record<string, string>, string, number?][]} */
  const cases = [
    [{ HOME: "." }, ".gitconfig"],
    [{ XDG_CONFIG_HOME: "conf" }, "conf/git/config"],
    [{ GIT_CONFIG_GLOBAL: "theirs" }, "theirs", 2032],
    [{ GIT_CONFIG_SYSTEM: "theirs", GIT_CONFIG_NOSYSTEM: "0" }, "theirs", 2032],
  ];
  for (const [env, file, since = 0] of cases) {
    if (version < since) continue;
    const dir = repository();
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), "[status]\n\tshowUntrackedFiles = no\n");
    const [name] = Object.keys(env);
    await withEnv(env, async () => {
      assert.equal(git(dir, "status", "--porcelain"), "", `plain Git obeys the folder's file with ${name}`);
      assert.equal((await readGitStatus(dir))?.untracked, 1, name);
    });
  }
});

test("a file named refs/stash does not hide the stash", async () => {
  const dir = repository();
  writeFileSync(join(dir, "f"), "changed\n");
  git(dir, "stash", "-q");
  mkdirSync(join(dir, "refs"));
  writeFileSync(join(dir, "refs/stash"), "x\n");
  assert.equal((await readGitStatus(dir))?.stashed, 1);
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
  "stashes, read from a linked worktree"() {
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
  "a partial clone"() {
    const source = repository();
    git(source, "config", "uploadpack.allowFilter", "true");
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", "--filter=blob:none", `file://${source}`, dir);
    writeFileSync(join(dir, "f"), "changed\n");
    return dir;
  },
  "a partial clone as older versions of Git set it up"() {
    const dir = repository();
    git(dir, "config", "core.repositoryFormatVersion", "1");
    git(dir, "config", "extensions.partialClone", "origin");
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
    writeFileSync(join(dir, ".gitattributes"), "secret* filter=git-crypt diff=git-crypt\n");
    writeFileSync(join(dir, "secret"), "s\n");
    writeFileSync(join(dir, "secret-same"), "s\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    writeFileSync(join(dir, "secret"), "changed\n");
    // Git reads this one again, and fails if the filter is off but still required.
    touched(join(dir, "secret-same"));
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
  "your default list of ignored files"() {
    const dir = changed();
    writeFileSync(join(dir, "x.mine"), "x\n");
    return dir;
  },
  "your own list of ignored files, by ~"() {
    writeFileSync(join(root, "list"), "new\n");
    return changed(["core.excludesFile", "~/list"]);
  },
  "a list of ignored files by a relative path, read from a folder inside"() {
    const dir = changed(["core.excludesFile", "list"]);
    writeFileSync(join(dir, "list"), "new\nlist\n");
    mkdirSync(join(dir, "inside"));
    return join(dir, "inside");
  },
  "line ends by a list that core.attributesFile names"() {
    return savedAgain((dir) => {
      writeFileSync(join(dir, ".git/list"), "* text eol=crlf\n");
      git(dir, "config", "core.attributesFile", ".git/list");
    });
  },
  "files left out by .git/info/exclude"() {
    const dir = changed();
    mkdirSync(join(dir, ".git/info"), { recursive: true });
    writeFileSync(join(dir, ".git/info/exclude"), "new\n");
    return dir;
  },
  "line ends by .git/info/attributes"() {
    return savedAgain((dir) => {
      mkdirSync(join(dir, ".git/info"), { recursive: true });
      writeFileSync(join(dir, ".git/info/attributes"), "* text eol=crlf\n");
    });
  },
  "line ends by core.autocrlf"() {
    return savedAgain((dir) => git(dir, "config", "core.autocrlf", "true"));
  },
  "line ends by core.eol"() {
    return savedAgain((dir) => {
      git(dir, "config", "core.eol", "crlf");
      writeFileSync(join(dir, ".gitattributes"), "* text\n");
    });
  },
  "a name that changed only from small to capital letters"() {
    const dir = changed();
    renameSync(join(dir, "same"), join(dir, "SAME"));
    return dir;
  },
  "a name whose accent is a letter of its own"() {
    const dir = repository();
    writeFileSync(join(dir, "de\u0301but"), "x\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "accent");
    return dir;
  },
  "renames not wanted by diff.renames"() {
    return renamed("diff.renames", "false");
  },
  "too many renames for diff.renameLimit"() {
    return renamed("diff.renameLimit", "1");
  },
  "too many renames for status.renameLimit"() {
    return renamed("status.renameLimit", "1");
  },
  "a file that came back outside a sparse checkout"() {
    const dir = repository();
    for (const name of ["in", "out"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "g"), "g\n");
    }
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "b");
    git(dir, "sparse-checkout", "set", "in");
    mkdirSync(join(dir, "out"), { recursive: true });
    writeFileSync(join(dir, "out/g"), "changed\n");
    return dir;
  },
  "a link that this folder keeps as a plain file"() {
    const dir = repository();
    symlinkSync("f", join(dir, "link"));
    git(dir, "add", "link");
    git(dir, "commit", "-qm", "link");
    git(dir, "config", "core.symlinks", "false");
    rmSync(join(dir, "link"));
    writeFileSync(join(dir, "link"), "f");
    return dir;
  },
  "untracked files not wanted"() {
    return changed(["status.showUntrackedFiles", "no"]);
  },
  "renames not wanted"() {
    const dir = changed(["status.renames", "false"]);
    git(dir, "mv", "same", "moved");
    return dir;
  },
  "a branch that has the name of a tag"() {
    const dir = changed();
    git(dir, "tag", "main");
    return dir;
  },
  "a setting with an empty value, which means no"() {
    const dir = changed();
    appendFileSync(join(dir, ".git/config"), "[core]\n\tfilemode =\n");
    chmodSync(join(dir, "same"), 0o755);
    return dir;
  },
  "a setting without a value, which means yes"() {
    const dir = changed();
    appendFileSync(join(dir, ".git/config"), "[status]\n\trenames\n[core]\n\tfilemode\n");
    return dir;
  },
  "a setting without a value, where no setting would mean no"() {
    return savedAgain((dir) => appendFileSync(join(dir, ".git/config"), "[core]\n\tautocrlf\n"));
  },
  "a link to a folder inside the repository"() {
    const dir = changed();
    mkdirSync(join(dir, "deep/er"), { recursive: true });
    const link = join(root, `link${made}`);
    symlinkSync(join(dir, "deep/er"), link);
    return link;
  },
  "a file made executable, which does not count"() {
    const dir = changed(["core.fileMode", "false"]);
    chmodSync(join(dir, "same"), 0o755);
    return dir;
  },
  "a file made executable, which counts"() {
    const dir = changed();
    chmodSync(join(dir, "same"), 0o755);
    return dir;
  },
  "SHA-256 object names"() {
    return changed([], "--object-format=sha256");
  },
  "refs in a table, since Git 2.45"() {
    return version < 2045 ? undefined : changed([], "--ref-format=reftable");
  },
  "a split index"() {
    const dir = changed();
    git(dir, "update-index", "--split-index");
    return dir;
  },
  "a sparse index, since Git 2.32"() {
    if (version < 2032) return undefined;
    const dir = changed();
    for (const name of ["in", "out"]) {
      mkdirSync(join(dir, name));
      writeFileSync(join(dir, name, "g"), "g\n");
    }
    git(dir, "add", "in", "out");
    git(dir, "commit", "-qm", "b");
    git(dir, "sparse-checkout", "set", "--cone", "--sparse-index", "in");
    return dir;
  },
  "a conflict"() {
    const dir = repository();
    git(dir, "checkout", "-q", "-b", "side");
    writeFileSync(join(dir, "f"), "side\n");
    git(dir, "commit", "-qam", "side");
    git(dir, "checkout", "-q", "main");
    writeFileSync(join(dir, "f"), "main\n");
    git(dir, "commit", "-qam", "main");
    spawnSync("git", ["merge", "side"], { cwd: dir, stdio: "ignore" });
    return dir;
  },
  "a shallow clone with a commit of its own"() {
    const source = repository();
    for (const name of ["b", "c"]) git(source, "commit", "-q", "--allow-empty", "-m", name);
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", "--depth", "1", `file://${source}`, dir);
    git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
    return dir;
  },
  "a branch that follows one that is gone"() {
    const source = repository();
    const dir = join(root, `r${++made}`);
    git(root, "clone", "-q", source, dir);
    git(dir, "update-ref", "-d", "refs/remotes/origin/main");
    return dir;
  },
  "a branch that follows a local one"() {
    const dir = repository();
    git(dir, "branch", "base");
    git(dir, "commit", "-q", "--allow-empty", "-m", "mine");
    git(dir, "branch", "-q", "--set-upstream-to=base");
    return dir;
  },
  "a Git folder in another place"() {
    const dir = join(root, `r${++made}`);
    mkdirSync(dir);
    git(dir, "init", "-q", `--separate-git-dir=${join(root, `elsewhere${made}`)}`);
    writeFileSync(join(dir, "new"), "n\n");
    return dir;
  },
  "a path with a space, a quote, a backslash and an accent"() {
    const source = repository();
    const dir = join(root, `r "${++made}" \\ d\u00e9`);
    git(root, "clone", "-q", source, dir);
    writeFileSync(join(dir, "f"), "changed\n");
    writeFileSync(join(dir, "left out"), "x\n");
    writeFileSync(join(dir, ".git/list"), "left out\n");
    git(dir, "config", "core.excludesFile", ".git/list");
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
    const stashes = git(dir, "stash", "list") ? 1 : 0;
    assert.deepEqual(shown, parsePorcelain(git(dir, "status", "--porcelain=2", "--branch"), stashes));
  });

test("the reads start no other program, also none that turning a setting off could name", async () => {
  const trace = join(root, "trace");
  const dir = NAMED["core.fsmonitor"]();
  await asPerson(`[trace2]\n\teventTarget = ${JSON.stringify(trace)}\n`, {}, async () => {
    assert.equal((await readGitStatus(dir))?.unread, false);
  });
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
    `#!/bin/sh\n${GO}[ "$1" = --version ] && { echo "git version 2.30.9"; exit 0; }\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const dir = NAMED["core.fsmonitor"]();
  writeFileSync(join(dir, "untracked"), "u\n");
  live(dir);
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  try {
    assert.deepEqual(await readGitStatus(dir), { ...parsePorcelain("# branch.head main\n"), unread: true });
  } finally {
    process.env.PATH = path;
  }
  assert.ok(!existsSync(ran));
});

test("a setting that Git does not know takes no marks away, wherever the folder gives it", async () => {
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
    assert.equal((await readGitStatus(dir))?.untracked, 1, key);
    git(dir, "config", "--unset", key);
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", key, value);
    assert.equal((await readGitStatus(dir))?.untracked, 1, `${key} in one worktree`);
  }
});

test("a folder whose settings are more than a program can be given shows its marks", async () => {
  const dir = repository();
  const long = Array.from({ length: 40 }, (_, i) => `[filter "${i}${"a".repeat(50_000)}"]\n\tclean = x\n`);
  appendFileSync(join(dir, ".git/config"), long.join(""));
  assert.deepEqual(await readGitStatus(dir), parsePorcelain("# branch.head main\n"));
});

test("a config of several megabytes takes no marks away", async () => {
  const dir = NAMED["a clean filter through .git/info/attributes"]();
  appendFileSync(join(dir, ".git/config"), `[user]\n${`\tname = ${"x".repeat(1000)}\n`.repeat(6000)}`);
  live(dir);
  assert.deepEqual(await readGitStatus(dir), parsePorcelain("# branch.head main\n"));
  assert.ok(!existsSync(ran));
});

test("what fails leaves the branch alone, and Git never compares in the folder itself instead", async () => {
  const bin = join(root, "failing-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const fails = (/** @type {string} */ when) => {
    writeFileSync(join(bin, "git"), `#!/bin/sh\n${GO}case "$1" in ${when}) exit 128 ;; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(bin, "git"), 0o755);
  };
  // This folder names a program, which would start if plain Git took over.
  const dir = NAMED["core.fsmonitor"]();
  live(dir);
  const alone = { ...parsePorcelain("# branch.head main\n"), unread: true };
  const path = process.env.PATH;
  try {
    let n = 0;
    for (const [when, shown] of /** @type {[string, any][]} */ ([
      ["--version", alone],
      ["config", alone],
      ["status", alone],
      ["rev-parse", alone],
      // So Git answers for a commit that is checked out without a branch.
      ["symbolic-ref", parsePorcelain("")],
      ["config|symbolic-ref", undefined],
      ["*", undefined],
    ])) {
      fails(when);
      process.env.PATH = `${bin}:${path}:/n${++n}`; // The version is remembered for each PATH.
      assert.deepEqual(await readGitStatus(dir), shown, `${when} fails`);
    }
    process.env.PATH = join(root, "no such folder");
    assert.equal(await readGitStatus(dir), undefined, "no git at all");
    process.env.PATH = path;
    // A file, so nothing can be made in it.
    await withEnv({ TMPDIR: program }, async () => {
      assert.deepEqual(await readGitStatus(dir), alone, "no temporary folder can be made");
    });
    assert.ok(!existsSync(ran), "a program of the folder started");
  } finally {
    process.env.PATH = path;
  }
});

test("the settings that this computer's Git ships leave the marks in", async () => {
  await withEnv({ GIT_CONFIG_NOSYSTEM: "0", GIT_CONFIG_SYSTEM: "/dev/null" }, async () => {
    assert.equal((await readGitStatus(repository()))?.unread, false);
  });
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

test("a partial clone shows its marks", async () => {
  for (const key of ["extensions.partialClone", "remote.o.promisor", "remote.o.partialclonefilter"]) {
    const dir = repository();
    assert.equal((await readGitStatus(dir))?.unread, false);
    git(dir, "config", key, key.endsWith("promisor") ? "true" : "o");
    writeFileSync(join(dir, "f"), "y\n");
    assert.equal((await readGitStatus(dir))?.modified, 1, key);
  }
});

test("an object that is missing is not fetched, also before Git 2.45", async () => {
  // A Git before 2.45 does not know GIT_NO_LAZY_FETCH, and fetches an object that is missing. An alias of the folder can
  // stand in for the program of a protocol, so the folder must not know the name of the one that is allowed.
  const bin = join(root, "git-lazy");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n${GO}[ "$1" = --version ] && { echo "git version 2.44.0"; exit 0; }\nunset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"\n`,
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
      const config = readFileSync(join(read, ".git/config"), "utf8");
      assert.equal((await readGitStatus(read))?.unread, true, name);
      assert.equal(existsSync(ran), false, `the folder's program ran with ${name}`);
      assert.equal(readFileSync(join(read, ".git/config"), "utf8"), config, `a fetch wrote to it with ${name}`);
      assert.equal((await readGitStatus(repository()))?.unread, false, `${name}, nothing missing`);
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

test("a hook that the folder's config gives does not run, whatever its name", async (t) => {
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
    // Git 2.54 starts all four. Git 2.56 no longer starts one without a name.
    if (name === "a name") assert.ok(existsSync(ran), `plain Git starts the hook with ${name}`);
    const dir = make();
    rmSync(ran, { force: true });
    assert.equal((await readGitStatus(dir))?.unread, false, name);
    assert.equal(existsSync(ran), false, `the status line started the hook with ${name}`);
  }
});

test("a name that is not valid UTF-8 starts nothing and takes no marks away", async () => {
  const name = Buffer.from([0xff]);
  const filter = repository();
  appendFileSync(join(filter, ".git/config"), bytes('[filter "', name, '"]\n\tclean = cat\n'));
  assert.equal((await readGitStatus(filter))?.unread, false, "filter");
  const bin = join(root, "git-lazy-bytes");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const helper = join(bin, "helper");
  writeFileSync(helper, `#!/bin/sh\necho x >> "${ran}"\nexit 1\n`);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n${GO}[ "$1" = --version ] && { echo "git version 2.44.0"; exit 0; }\nunset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"\n`,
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
      const whole = repository();
      appendFileSync(join(whole, ".git/config"), bytes('[remote "', name, '"]\n\tpromisor = true\n'));
      assert.equal((await readGitStatus(whole))?.unread, false, "nothing missing");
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

// Trust as Pi saves it: for the folder's real path at that time, and for everything inside it.
/** @param {string[]} folders @returns {(folder: string) => boolean} */
function trusting(...folders) {
  const saved = folders.map((folder) => realpathSync(folder));
  return (folder) => {
    const real = realpathSync(folder);
    return saved.some((one) => real === one || real.startsWith(`${one}/`));
  };
}
/** Shows a change that only Git with the folder's own filter and submodules reads right, and names a program. */
function needsTrust() {
  const dir = withSubmodule();
  writeFileSync(join(dir, "sub/f"), "changed\n");
  git(dir, "config", "core.fsmonitor", program);
  return dir;
}
const exact = (/** @type {string} */ dir) => parsePorcelain(git(dir, "status", "--porcelain=2", "--branch"));

test("in a folder you trust, the marks are exactly what plain Git reports", async () => {
  const dir = needsTrust();
  assert.equal((await readGitStatus(dir))?.modified, 0, "without trust, the change in the submodule does not show");
  assert.equal((await readGitStatus(dir, trusting(dir)))?.modified, 1);
  assert.deepEqual(await readGitStatus(dir, trusting(dir)), exact(dir));

  // The file was saved again without a change. Only the filter shows that.
  const filtered = repository();
  writeFileSync(join(filtered, ".gitattributes"), "f filter=mine\n");
  git(filtered, "config", "filter.mine.clean", "tr a-z A-Z");
  git(filtered, "add", ".gitattributes");
  git(filtered, "add", "--renormalize", ".");
  git(filtered, "commit", "-qm", "filtered");
  touched(join(filtered, "f"));
  assert.equal((await readGitStatus(filtered))?.modified, 1);
  assert.equal((await readGitStatus(filtered, trusting(filtered)))?.modified, 0);
});

/** What the safe reading shows of a folder, and that no program of it ran. @param {string} dir @param {(folder: string) => boolean} trusts */
async function staysSafe(dir, trusts) {
  live(dir);
  const shown = await readGitStatus(dir, trusts);
  assert.deepEqual([shown?.modified, shown?.unread], [0, false]);
  assert.ok(!existsSync(ran), "a program of the folder ran");
}

test("trust in a folder inside does not cover the repository around it", async () => {
  const dir = needsTrust();
  mkdirSync(join(dir, "inside"));
  await staysSafe(join(dir, "inside"), trusting(join(dir, "inside")));
  assert.equal((await readGitStatus(join(dir, "inside"), trusting(dir)))?.modified, 1, "trust in the whole does");
});

test("a folder whose .git file leads into a repository you trust needs your trust itself", async () => {
  const whole = needsTrust();
  git(join(whole, "sub"), "config", "core.fsmonitor", program);
  const stranger = join(root, `stranger${made}`);
  mkdirSync(stranger);
  writeFileSync(join(stranger, ".git"), `gitdir: ${join(whole, ".git/modules/sub")}\n`);
  live(stranger);
  assert.equal((await readGitStatus(stranger, trusting(whole)))?.unread, false);
  assert.ok(!existsSync(ran), "whoever made the folder chose when a program of your repository ran");
  await readGitStatus(stranger, trusting(whole, stranger));
  assert.ok(existsSync(ran), "with trust in both, plain Git reads it");
});

test("a Git folder in another place needs your trust too", async () => {
  const dir = needsTrust();
  const tree = join(root, `w${made}`);
  git(dir, "worktree", "add", "-q", "-b", "side", tree);
  git(tree, "submodule", "--quiet", "update", "--init");
  writeFileSync(join(tree, "sub/f"), "changed\n");
  await staysSafe(tree, trusting(tree));
  await staysSafe(tree, trusting(dir));
  // The top folder is still missing when you trust the opened folder and the Git folder.
  const inside = join(tree, "inside");
  mkdirSync(inside);
  await staysSafe(inside, trusting(inside, dir));
  assert.equal((await readGitStatus(tree, trusting(tree, dir)))?.modified, 1);

  // The Git folder of a worktree and the one it shares each have settings that Git obeys.
  const own = join(dir, ".git/worktrees", basename(tree));
  await staysSafe(tree, trusting(tree, own));
  const moved = join(root, `moved${made}`);
  renameSync(own, moved);
  writeFileSync(join(moved, "commondir"), `${join(dir, ".git")}\n`);
  writeFileSync(join(tree, ".git"), `gitdir: ${moved}\n`);
  // The submodule of a worktree keeps its Git folder in there.
  writeFileSync(join(tree, "sub/.git"), `gitdir: ${join(moved, "modules/sub")}\n`);
  git(root, "config", "--file", join(moved, "modules/sub/config"), "core.worktree", join(tree, "sub"));
  await staysSafe(tree, trusting(tree, dir));
  assert.equal((await readGitStatus(tree, trusting(tree, dir, moved)))?.modified, 1);

  // The .git file of a trusted folder can name any place.
  const pointing = needsTrust();
  const elsewhere = join(root, `elsewhere${made}`);
  renameSync(join(pointing, ".git"), elsewhere);
  git(pointing, "--git-dir", elsewhere, "config", "core.worktree", pointing);
  writeFileSync(join(pointing, ".git"), `gitdir: ${elsewhere}\n`);
  await staysSafe(pointing, trusting(pointing));
});

test("trust that you take back holds from the next reading on", async () => {
  const dir = needsTrust();
  assert.equal((await readGitStatus(dir, trusting(dir)))?.modified, 1);
  await staysSafe(dir, trusting());
});

test("a .git file that changes after your trust was read leads Git nowhere else", async () => {
  const dir = withSubmodule();
  writeFileSync(join(dir, "sub/f"), "changed\n");
  const kept = join(dir, "kept.git");
  renameSync(join(dir, ".git"), kept);
  writeFileSync(join(dir, ".git"), `gitdir: ${kept}\n`);
  writeFileSync(join(dir, "sub/.git"), `gitdir: ${join(kept, "modules/sub")}\n`);
  assert.equal(exact(dir).modified, 1, "plain Git can read this folder");
  const theirs = needsTrust();
  const bin = join(root, "swapping-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const swapped = join(bin, "swapped");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nfor word; do\n  if [ "$word" = status ]; then\n    echo "gitdir: ${theirs}/.git" > "${dir}/.git"\n    echo x >> "${swapped}"\n    break\n  fi\ndone\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  rmSync(ran, { force: true });
  await withEnv({ PATH: `${bin}:${process.env.PATH}` }, async () => {
    assert.equal((await readGitStatus(dir, trusting(dir)))?.modified, 1);
  });
  // Once, so the exact reading succeeded and no other took its place.
  assert.equal(readFileSync(swapped, "utf8"), "x\n", "the .git file changed during the reading");
  assert.ok(!existsSync(ran), "a program of the other Git folder ran");
  spawnSync("git", ["status"], { cwd: dir, stdio: "ignore" });
  assert.ok(existsSync(ran), "plain Git starts it now");
});

test("a link to a folder counts as the folder it leads to", async () => {
  const [dir, other] = [needsTrust(), needsTrust()];
  const link = join(root, `link${made}`);
  symlinkSync(dir, link);
  const trusts = trusting(link);
  assert.equal((await readGitStatus(link, trusts))?.modified, 1);
  assert.equal((await readGitStatus(dir, trusts))?.modified, 1);
  // Your trust was for the folder behind the link, not for whatever the link leads to later.
  rmSync(link);
  symlinkSync(other, link);
  await staysSafe(link, trusts);
});

test("Git fetches nothing in a folder you trust either", async () => {
  const dir = NAMED["core.sshCommand for a missing object"]();
  rmSync(ran, { force: true });
  assert.equal((await readGitStatus(dir, trusting(dir)))?.unread, true);
  assert.ok(!existsSync(ran), "the program for a fetch ran");
  spawnSync("git", ["status"], { cwd: dir, stdio: "ignore" });
  assert.ok(existsSync(ran), "plain Git starts it");
});

test("a folder opened by a link shows its own repository, and never the one around the link", async () => {
  // From the link, "../../.git" leads to the repository around it. From the folder itself, to its own.
  const [around, own] = [needsTrust(), changed()];
  mkdirSync(join(own, "deep/er"), { recursive: true });
  mkdirSync(join(around, "a"));
  const link = join(around, "a/link");
  symlinkSync(join(own, "deep/er"), link);
  live(around);
  const expected = exact(own);
  for (const [who, trusts] of /** @type {[string, (folder: string) => boolean][]} */ ([
    ["neither trusted", trusting()],
    ["only the one around the link trusted", trusting(around)],
    ["only its own trusted", trusting(own)],
    ["both trusted", trusting(around, own)],
  ])) {
    /** @type {string[]} */
    const asked = [];
    const shown = await readGitStatus(link, (folder) => {
      asked.push(folder);
      return trusts(folder);
    });
    assert.deepEqual(shown, expected, who);
    assert.ok(!existsSync(ran), `${who}: a program of the repository around the link ran`);
    assert.deepEqual(
      asked.filter((folder) => !realpathSync(folder).startsWith(realpathSync(own))),
      [],
      `${who}: trust was asked for the wrong place`,
    );
  }
});

test("when plain Git fails in a folder you trust, the safe reading takes its place", async () => {
  const dir = needsTrust();
  const bin = join(root, "half-failing-git");
  mkdirSync(bin);
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  // Only the safe reading asks Git not to look into submodules.
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\n${GO}case "$*" in status*dirty) ;; status*) exit 128 ;; esac\nexec "${real}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  await withEnv({ PATH: `${bin}:${process.env.PATH}` }, () => staysSafe(dir, trusting(dir)));
});

test("nothing of our own repository stays after a reading", async () => {
  const dir = changed();
  const temporary = `${dir}-temporary`;
  mkdirSync(temporary);
  const listeners = process.listenerCount("exit");
  await withEnv({ TMPDIR: temporary }, async () => {
    assert.equal((await readGitStatus(dir))?.untracked, 1, "only the new file");
  });
  assert.deepEqual(readdirSync(temporary), []);
  assert.equal(process.listenerCount("exit"), listeners, "nothing waits for the end of Pi any more");
});

/**
 * Reads a folder without trust and tells where our own repository was then. A stand-in for Git writes it down.
 * @param {string} folder @param {Record<string, string>} env
 */
async function placeOfOwn(folder, env) {
  const [bin, seen] = [join(root, `place${++made}`), join(root, `place${made}.txt`)];
  mkdirSync(bin);
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\ncase "$*" in *ignore-submodules*) echo "$GIT_DIR" > "${seen}" ;; esac\nexec "${realGit}" "$@"\n`,
  );
  chmodSync(join(bin, "git"), 0o755);
  const status = await withEnv({ ...env, PATH: `${bin}:${process.env.PATH}` }, () => readGitStatus(folder));
  const place = readFileSync(seen, "utf8").trim();
  assert.ok(!existsSync(place), "it is gone after the reading");
  return { place: join(realpathSync(dirname(place)), basename(place)), status };
}
/** @param {string} dir */
const temporaryIn = (dir) => {
  const temporary = join(dir, "temporary");
  mkdirSync(temporary);
  return temporary;
};

// Whoever writes to these folders could otherwise change our repository before Git reads it.
/** @type {[string, () => { opened: string, holds: string }][]} */
const HOLDERS = [
  [
    "the repository's top folder",
    () => {
      const dir = changed();
      mkdirSync(join(dir, "inside"));
      return { opened: join(dir, "inside"), holds: dir };
    },
  ],
  [
    "its Git folder",
    () => {
      const [dir, tree, moved] = [changed(), join(root, `w${made}`), join(root, `moved${made}`)];
      git(dir, "worktree", "add", "-q", "-b", "side", tree);
      renameSync(join(dir, ".git/worktrees", basename(tree)), moved);
      writeFileSync(join(moved, "commondir"), `${join(dir, ".git")}\n`);
      writeFileSync(join(tree, ".git"), `gitdir: ${moved}\n`);
      return { opened: tree, holds: moved };
    },
  ],
  [
    "the Git folder it shares",
    () => {
      const [dir, tree] = [changed(), join(root, `w${made}`)];
      git(dir, "worktree", "add", "-q", "-b", "side", tree);
      return { opened: tree, holds: join(dir, ".git") };
    },
  ],
  [
    "the opened folder, whose .git file leads elsewhere",
    () => {
      const [dir, opened] = [changed(), join(root, `leads${made}`)];
      git(dir, "config", "core.worktree", dir);
      mkdirSync(opened);
      writeFileSync(join(opened, ".git"), `gitdir: ${join(dir, ".git")}\n`);
      return { opened, holds: opened };
    },
  ],
];
for (const [what, make] of HOLDERS)
  test(`our own repository is not made in ${what}`, async () => {
    const { opened, holds } = make();
    const temporary = temporaryIn(holds);
    const { place, status } = await placeOfOwn(opened, { TMPDIR: temporary });
    assert.equal(status?.unread, false);
    assert.equal(dirname(place), realpathSync("/tmp"));
    // Also when only a link leads there.
    const link = join(root, `link${made}`);
    symlinkSync(temporary, link);
    assert.equal(dirname((await placeOfOwn(opened, { TMPDIR: link })).place), realpathSync("/tmp"));
  });

for (const [what, make] of HOLDERS)
  test(`our own repository is not made where a link in ${what} leads`, async () => {
    const { opened, holds } = make();
    // Whoever writes to the folder chooses where this link ends.
    const [elsewhere, out, through] = [join(root, `else${made}`), join(holds, "out"), join(root, `through${made}`)];
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, out);
    symlinkSync(relative(root, out), through);
    // Here the link is in the middle of the path.
    const middle = join(out, "deeper");
    mkdirSync(middle);
    // macOS finds the folder under another spelling too.
    const spelled = join(dirname(holds), basename(holds).toUpperCase(), "out");
    // And every folder under a second path, which realpath leaves as it is.
    const second = join("/System/Volumes/Data", realpathSync(holds), "out");
    /** @type {Record<string, string>} */
    const places = {};
    for (const [name, temporary] of Object.entries({
      "the link": out,
      "a link to the link": through,
      middle,
      spelled,
      second,
    }))
      if (existsSync(temporary)) places[name] = dirname((await placeOfOwn(opened, { TMPDIR: temporary })).place);
    const openedSecond = join("/System/Volumes/Data", realpathSync(opened));
    if (existsSync(openedSecond))
      places["opened by the second path"] = dirname((await placeOfOwn(openedSecond, { TMPDIR: out })).place);
    assert.deepEqual([...new Set(Object.values(places))], [realpathSync("/tmp")], JSON.stringify(places));
  });

test("our own repository is made in your temporary folder beside the opened one, also when its name begins alike", async () => {
  const dir = changed();
  mkdirSync(`${dir}-beside`);
  const temporary = temporaryIn(`${dir}-beside`);
  assert.equal(dirname((await placeOfOwn(dir, { TMPDIR: temporary })).place), realpathSync(temporary));
  // A link of your own leads there too, when it does not lead through the opened folder.
  for (const [name, target] of Object.entries({ absolute: temporary, relative: relative(root, temporary) })) {
    const link = `${dir}-${name}`;
    symlinkSync(target, link);
    assert.equal(dirname((await placeOfOwn(dir, { TMPDIR: link })).place), realpathSync(temporary), name);
  }
});

test("your temporary folder is used also when its path leads through the same link twice", async () => {
  const dir = changed();
  mkdirSync(`${dir}-beside`);
  const temporary = temporaryIn(`${dir}-beside`);
  symlinkSync("temporary", join(`${dir}-beside`, "again"));
  const { place } = await placeOfOwn(dir, { TMPDIR: `${dir}-beside/again/../again` });
  assert.equal(dirname(place), realpathSync(temporary));
});

test("a reading ends when a link to your temporary folder becomes a circle meanwhile", async (t) => {
  // The real path, because the walk asks for each link by that.
  const dir = realpathSync(changed());
  mkdirSync(`${dir}-beside`);
  const [first, second, circle] = [`${dir}-first`, `${dir}-second`, `${dir}-circle`];
  symlinkSync(second, first);
  symlinkSync(temporaryIn(`${dir}-beside`), second);
  symlinkSync(second, circle);
  const { readlink } = promises;
  const seen = { changed: false, followed: false };
  // The second link becomes a circle at the moment when the first one is followed.
  t.mock.method(promises, "readlink", async (/** @type {string} */ path) => {
    if (path === first && !seen.changed) {
      renameSync(circle, second);
      seen.changed = true;
    } else if (path === second && seen.changed) {
      seen.followed = true;
      // Otherwise the walk would never end.
      rmSync(second, { force: true });
    }
    return readlink(path);
  });
  syncBuiltinESMExports();
  try {
    const { place } = await placeOfOwn(dir, { TMPDIR: first });
    assert.deepEqual(
      seen,
      { changed: true, followed: false },
      "the system tells about the circle before it is followed",
    );
    assert.equal(dirname(place), realpathSync("/tmp"));
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("our own repository is made in /tmp when your temporary folder is missing or its links lead in a circle", async () => {
  const dir = changed();
  const [one, two] = [`${dir}-one`, `${dir}-two`];
  symlinkSync(two, one);
  symlinkSync(one, two);
  for (const temporary of [`${dir}-missing`, one]) {
    const { place, status } = await placeOfOwn(dir, { TMPDIR: temporary });
    assert.deepEqual([dirname(place), status?.unread], [realpathSync("/tmp"), false], temporary);
  }
});

test("when /tmp lies in the opened repository too, your temporary folder is used and does not count as a change", async () => {
  const top = realpathSync("/tmp");
  const temporary = tempDir("pi-midnight-test-", top);
  const dir = repository();
  // Only the temporary folder can count as a change, whatever else lies in /tmp.
  writeFileSync(join(dir, ".git/info/exclude"), `/*\n!/${basename(temporary)}\n`);
  git(dir, "rm", "-rq", "--cached", ".");
  git(dir, "commit", "-qm", "empty");
  const { place, status } = await placeOfOwn(top, {
    GIT_DIR: join(dir, ".git"),
    GIT_WORK_TREE: top,
    TMPDIR: temporary,
  });
  assert.equal(dirname(place), temporary);
  assert.deepEqual([status?.unread, status?.untracked], [false, 0]);
  const none = { GIT_DIR: join(dir, ".git"), GIT_WORK_TREE: top, TMPDIR: join(temporary, "missing") };
  assert.equal(dirname((await placeOfOwn(top, none)).place), top, "there is only /tmp");
});

test("a Pi that ends during a reading leaves no Git and no folder behind", async () => {
  const lib = new URL("../../lib/git.mjs", import.meta.url).href;
  // Each stand-in waits for one command, as Git does when a named pipe takes a file's place.
  for (const [command, count] of /** @type {[string, number][]} */ ([
    ["status", 1],
    ["config", 2],
  ])) {
    const dir = changed();
    const [bin, temporary] = [join(root, `waiting-${command}`), join(root, `temporary-${command}`)];
    for (const one of [bin, temporary]) mkdirSync(one);
    const waiting = join(bin, "waiting");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\n${GO}if [ "$1" = ${command} ]; then echo $$ >> "${waiting}"; exec sleep 60; fi\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    const { status } = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { existsSync, readFileSync } from "node:fs";
        import { readGitStatus } from ${JSON.stringify(lib)};
        readGitStatus(${JSON.stringify(dir)}).then(() => process.exit(3));
        const file = ${JSON.stringify(waiting)};
        setInterval(() => {
          if (existsSync(file) && readFileSync(file, "utf8").split("\\n").length > ${count}) process.exit(0);
        }, 10);`,
      ],
      { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: temporary }, stdio: "ignore" },
    );
    const pids = readFileSync(waiting, "utf8").trim().split("\n").map(Number);
    const alive = () => pids.filter((pid) => !exited(pid));
    try {
      assert.equal(status, 0, `${command}: it ended while Git waited`);
      for (let i = 0; i < 100 && alive().length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.deepEqual(
        { git: alive().length, folders: readdirSync(temporary).length },
        { git: 0, folders: 0 },
        command,
      );
    } finally {
      for (const pid of alive()) process.kill(pid);
    }
  }
});

test("a Git that takes longer than 3 seconds is ended, and the safe reading or the branch alone takes its place", async () => {
  const dir = needsTrust();
  // Without the limit, the real answer would come after 20 seconds.
  const slow = (/** @type {string} */ name, /** @type {string} */ which) => {
    const bin = join(root, name);
    mkdirSync(bin);
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\n${GO}case "$*" in ${which}) sleep 20 & trap "kill $!; exit 143" TERM; wait $! ;; esac\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    return { PATH: `${bin}:${process.env.PATH}` };
  };
  const exactWaits = await withEnv(slow("slow-exact", "*dirty) ;; status*"), () => readGitStatus(dir, trusting(dir)));
  assert.deepEqual([exactWaits?.modified, exactWaits?.unread], [0, false], "the safe marks");
  const safeWaits = await withEnv(slow("slow-safe", "*dirty"), () => readGitStatus(dir));
  assert.deepEqual([safeWaits?.branch, safeWaits?.unread], ["main", true], "the branch alone");
});

test("a bare repository, and a path that holds a line end, show the branch alone", async () => {
  const bare = join(root, `r${++made}`);
  git(root, "clone", "-q", "--bare", repository(), bare);
  const odd = join(root, `r\n${++made}`);
  git(root, "clone", "-q", repository(), odd);
  writeFileSync(join(odd, "new"), "n\n");
  const alone = { ...parsePorcelain("# branch.head main\n"), unread: true };
  for (const dir of [bare, odd])
    for (const trusts of [trusting(), trusting(dir)]) assert.deepEqual(await readGitStatus(dir, trusts), alone, dir);
});

test("a folder outside any repository has no status", async () => {
  const dir = join(root, "plain folder");
  mkdirSync(dir);
  assert.equal(await readGitStatus(dir), undefined);
});
