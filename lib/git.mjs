// Reads the git branch and change markers for the status line, in the background and never while drawing.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readdir, readlink, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve as absolute, basename, dirname, isAbsolute, join } from "node:path";

export function emptyStatus() {
  return {
    branch: /** @type {string | undefined} */ (undefined),
    ahead: 0,
    behind: 0,
    staged: 0,
    modified: 0,
    deleted: 0,
    renamed: 0,
    typechanged: 0,
    untracked: 0,
    conflicted: 0,
    /** 1 when there is a stash. The status line does not say how many. */
    stashed: 0,
    /** True when only the branch was read, so the counts say nothing. */
    unread: false,
  };
}

/** Parse `git status --porcelain=2 --branch`. A detached HEAD has no branch. */
export function parsePorcelain(stdout, stashCount = 0) {
  const s = emptyStatus();
  s.stashed = stashCount;
  for (const line of String(stdout).split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const head = line.slice(14).trim();
      s.branch = head && head !== "(detached)" ? head : undefined;
      continue;
    }
    if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+)\s+-(\d+)/);
      if (m) {
        s.ahead = Number(m[1]);
        s.behind = Number(m[2]);
      }
      continue;
    }
    if (line.startsWith("#")) continue;
    if (line.startsWith("? ")) {
      s.untracked += 1;
      continue;
    }
    if (line.startsWith("u ")) {
      s.conflicted += 1;
      continue;
    }
    if (!(line.startsWith("1 ") || line.startsWith("2 "))) continue;
    const xy = line.split(" ")[1] ?? "..";
    const x = xy[0] ?? ".";
    const y = xy[1] ?? ".";
    if (x === "R") s.renamed += 1;
    else if (x === "D") s.deleted += 1;
    else if (x === "T") s.typechanged += 1;
    else if (x !== ".") s.staged += 1;
    // The worktree column: an unstaged rename or copy reads as a rename, and a file added with
    // `git add -N` as untracked, because its content is not staged yet.
    if (y === "M") s.modified += 1;
    else if (y === "D") s.deleted += 1;
    else if (y === "T") s.typechanged += 1;
    else if (y === "R" || y === "C") s.renamed += 1;
    else if (y === "A") s.untracked += 1;
  }
  return s;
}

/** The markers inside the brackets, in a fixed order, such as "!?" or "+^". Empty when nothing changed. */
export function statusMarkers(s) {
  const marks = [
    s.conflicted > 0 ? "=" : "",
    s.stashed > 0 ? "$" : "",
    s.deleted > 0 ? "x" : "",
    s.renamed > 0 ? ">" : "",
    s.modified > 0 ? "!" : "",
    s.typechanged > 0 ? "T" : "",
    s.staged > 0 ? "+" : "",
    s.untracked > 0 ? "?" : "",
  ].join("");
  const ab = s.ahead > 0 && s.behind > 0 ? "^v" : s.ahead > 0 ? "^" : s.behind > 0 ? "v" : "";
  return marks + ab;
}

// What Git gets of the person's environment: these variables and nothing else. A name may stand here only when the opened
// folder cannot be meant by it.
const KNOWN_VARIABLES = new Set([
  "GIT_DIR", // The repository to read.
  "GIT_WORK_TREE", // The files to compare.
  "GIT_CEILING_DIRECTORIES", // Git looks for the repository no higher than this.
  "GIT_DISCOVERY_ACROSS_FILESYSTEM", // Git looks for it on another file system too.
  "GIT_CONFIG_NOSYSTEM", // Git leaves the system's config out.
  "SUDO_UID", // Under sudo, Git then reads a repository of the person who called it.
]);
// The person's settings that Git reads from the environment itself.
const NUMBERED_SETTINGS = /^GIT_CONFIG_(COUNT|(KEY|VALUE)_\d+)$/;
// One path each: the person's own config, and where Apple's `git` finds the real one. Only an absolute path counts,
// because a relative one leads into the opened folder.
const KNOWN_PATHS = new Set(["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "HOME", "XDG_CONFIG_HOME", "DEVELOPER_DIR"]);
// Lists of folders: where Git is, and where the system finds the libraries that it loads. Only absolute entries count.
// Linux separates the libraries' folders by a semicolon too.
const KNOWN_LISTS = new Set(["PATH", "LD_LIBRARY_PATH", "DYLD_LIBRARY_PATH"]);

/** The part of the person's environment that Git gets. */
function environment() {
  /** @type {Record<string, string>} */
  const env = {};
  for (const [name, value = ""] of Object.entries(process.env)) {
    if (KNOWN_LISTS.has(name)) {
      const folders = value.split(name === "LD_LIBRARY_PATH" ? /[:;]/ : ":").filter(isAbsolute);
      if (folders.length) env[name] = folders.join(":");
    } else if (KNOWN_PATHS.has(name) ? isAbsolute(value) : KNOWN_VARIABLES.has(name) || NUMBERED_SETTINGS.test(name))
      env[name] = value;
  }
  return env;
}

// The only protocol that Git may use, which is none. A folder can make an alias stand in for a protocol whose name it
// knows, so each process makes up its own.
const NO_PROTOCOL = randomBytes(16).toString("hex");
const QUIET = {
  // Without the index lock, no hook runs, and a commit made at the same moment does not fail.
  GIT_OPTIONAL_LOCKS: "0",
  // Two ways to say: fetch nothing. The first needs Git 2.45.
  GIT_NO_LAZY_FETCH: "1",
  GIT_ALLOW_PROTOCOL: NO_PROTOCOL,
};

// What to undo when Pi's process ends during a reading: nothing else would end a Git that waits, or delete our folder.
/** @type {Set<() => void>} */
const unfinished = new Set();
function undoAll() {
  for (const undo of unfinished) {
    try {
      undo();
    } catch {
      // The others still have their turn.
    }
  }
}
/** Has `undo` run if the process ends before the returned function is called. @param {() => void} undo */
function untilDone(undo) {
  if (unfinished.size === 0) process.on("exit", undoAll);
  unfinished.add(undo);
  return () => {
    unfinished.delete(undo);
    if (unfinished.size === 0) process.off("exit", undoAll);
  };
}

/**
 * Runs Git for a folder and resolves with its exit code and what it printed. Git starts in `/` and goes to the folder
 * itself, so nothing that acts before Git does can take a file of that folder for its own.
 * @param {string[]} args @param {string} folder @param {Record<string, string>} env
 * @returns {Promise<{ code: number, text: string }>}
 */
function run(args, folder, env) {
  return new Promise((resolve) => {
    const failed = { code: -1, text: "" };
    if (!env.PATH) return resolve(failed);
    const options = { cwd: "/", timeout: 3000, maxBuffer: 4 * 1024 * 1024, env: { ...env, ...QUIET } };
    try {
      const git = execFile("git", ["-C", absolute(folder), ...args], options, (error, stdout) => {
        done();
        resolve(
          error ? { code: typeof error.code === "number" ? error.code : -1, text: "" } : { code: 0, text: stdout },
        );
      });
      const done = untilDone(() => git.kill());
      // A program of a trusted folder can read what Git was given, and would wait here for more.
      git.stdin?.end();
    } catch {
      resolve(failed);
    }
  });
}

/** The marks need this version, 2.31. */
const MARKS_SINCE = 2031;
/** The version of the `git` on PATH, asked once: 2031 for 2.31, or 0 when it cannot be read. */
const versions = new Map();
async function gitVersion() {
  const path = process.env.PATH ?? "";
  if (!versions.has(path)) {
    const { text } = await run(["--version"], "/", environment());
    const [, major, minor] = /^git version (\d+)\.(\d+)/.exec(text) ?? [];
    if (major === undefined) return 0;
    versions.set(path, Number(major) * 1000 + Number(minor));
  }
  return versions.get(path);
}

/**
 * Asks Git in the opened folder itself. Only for paths, for the commit that one name stands for, and for the value of
 * settings: these compare no file, open no object and start no program, whatever the folder's settings say.
 * @param {string} folder @param {string[]} args
 */
const ask = (folder, ...args) => run(args, folder, environment());

/** Text that Git ended with a line end. @param {{ code: number, text: string }} answer */
const line = ({ code, text }) => (code === 0 ? text.replace(/\n$/, "") : undefined);

// The folder's settings that decide what counts as a change. Each of them holds one word, or the path of a list. None
// can name a program, and no other setting of the folder reaches the comparison.
const LISTS = ["core.excludesfile", "core.attributesfile"];
const WORDS = [
  ..."autocrlf checkstat filemode ignorecase precomposeunicode sparsecheckout symlinks trustctime"
    .split(" ")
    .map((name) => `core.${name}`),
  "diff.renamelimit",
  "diff.renames",
  "status.renamelimit",
  "status.renames",
  "status.showuntrackedfiles",
];
// Only these two say which kind of object names the repository holds.
const FORMAT = ["core.repositoryformatversion", "extensions.objectformat"];

/**
 * Each of these settings with its last value, or undefined when Git cannot read them. A setting without a value means yes.
 * @param {string} folder @param {string[]} keys @param {string[]} [how]
 */
async function settingsOf(folder, keys, how = []) {
  const { code, text } = await ask(
    folder,
    "config",
    "--null",
    ...how,
    "--get-regexp",
    `^(${keys.join("|").replaceAll(".", "\\.")})$`,
  );
  // 1: the folder gives none of them.
  if (code !== 0 && code !== 1) return undefined;
  return text
    .split("\0")
    .slice(0, -1)
    .map((one) => {
      const end = one.indexOf("\n");
      return /** @type {[string, string]} */ (end < 0 ? [one, "true"] : [one.slice(0, end), one.slice(end + 1)]);
    });
}

/** A path as one quoted value of a config file. @param {string} path */
const quoted = (path) => `"${path.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\n")}"`;

/** Whether a regular file is there. @param {string} path */
const isFile = async (path) => (await stat(path).catch(() => undefined))?.isFile() ?? false;

/**
 * The config of our own repository: the asked settings, and nothing else of the folder.
 * @param {Map<string, string>} settings @param {string} top @param {boolean} tracked
 */
function ownConfig(settings, top, tracked) {
  const { HOME = "/dev/null", XDG_CONFIG_HOME = join(HOME, ".config") } = environment();
  const word = (/** @type {string} */ key) => {
    const value = settings.get(key);
    return value !== undefined && /^[\w-]*$/.test(value)
      ? [`[${key.split(".")[0]}]\n${key.split(".")[1]} = ${value}`]
      : [];
  };
  const versioned = Number(settings.get(FORMAT[0])) >= 1;
  return [
    `[core]\nbare = false\nrepositoryformatversion = ${versioned ? 1 : 0}`,
    ...(versioned ? word(FORMAT[1]) : []),
    ...WORDS.flatMap(word),
    // Without the setting, Git reads the person's own list from here.
    ...LISTS.map((key, i) => {
      const path = settings.get(key) ?? join(XDG_CONFIG_HOME, "git", ["ignore", "attributes"][i]);
      return `[core]\n${key.split(".")[1]} = ${quoted(path && absolute(top, path))}`;
    }),
    ...(tracked
      ? ['[remote "o"]\nfetch = +refs/heads/*:refs/remotes/o/*\n[branch "b"]\nremote = o\nmerge = refs/heads/b']
      : []),
    "",
  ].join("\n");
}

// What Git keeps beside the index and reads for the comparison. These files hold plain data.
const BESIDE = ["info/attributes", "info/exclude", "shallow"];

/**
 * All that a reading asks the folder, at once. `paths` is undefined outside a working copy, and when a path holds a line
 * end, which gives more lines.
 * @param {string} folder
 */
async function questions(folder) {
  const places = ["objects", "index", ...BESIDE].flatMap((name) => ["--git-path", name]);
  const [paths, branch, commit, upstream, stash, lists, words] = await Promise.all([
    // Absolute, because Git counts a relative path from the real folder, which a link can lead to.
    ask(
      folder,
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--absolute-git-dir",
      "--git-common-dir",
      ...places,
    ),
    ask(folder, "symbolic-ref", "--quiet", "HEAD"),
    ask(folder, "rev-parse", "--verify", "--quiet", "HEAD"),
    ask(folder, "rev-parse", "--verify", "--quiet", "@{upstream}"),
    ask(folder, "rev-parse", "--verify", "--quiet", "refs/stash"),
    // Only a path needs its "~" written out, and Git takes no path without a value.
    settingsOf(folder, LISTS, ["--type=path"]),
    settingsOf(folder, [...WORDS, ...FORMAT]),
  ]);
  const found = line(paths)?.split("\n");
  return {
    folder,
    paths: found?.length === 5 + BESIDE.length ? found : undefined,
    // Git's own short name of a branch that shares its name with a tag would be heads/name.
    branch: line(branch)?.replace(/^refs\/heads\//, ""),
    commit: line(commit),
    upstream: line(upstream),
    stashed: stash.code === 0 ? 1 : 0,
    settings: lists && words && new Map([...lists, ...words]),
  };
}
/** @typedef {Awaited<ReturnType<typeof questions>>} Answers */

/**
 * What the system knows a folder by. Its name does not tell, because macOS finds a folder under several.
 * @param {string} path
 */
async function identity(path) {
  const { dev, ino } = await stat(path, { bigint: true });
  return `${dev}:${ino}`;
}

/**
 * Where a path ends, or undefined when it leads into or through one of these folders. Whoever writes there chooses where
 * a link there ends, so the end alone does not tell.
 * @param {string} path @param {Set<string>} folders
 */
async function endOutside(path, folders) {
  const names = path.split("/");
  let at = "/";
  while (names.length > 0) {
    const next = join(at, names.shift() ?? "");
    // This fails for a link that leads in a circle. It is asked at every step, because a link can change meanwhile.
    if (folders.has(await identity(next))) return undefined;
    const link = await readlink(next).catch(() => undefined);
    if (link === undefined) at = next;
    else {
      names.unshift(...link.split("/"));
      if (isAbsolute(link)) at = "/";
    }
  }
  return at;
}

/**
 * Where our own repository is made: in the temporary folder, or in /tmp when that leads through one of these folders.
 * Whoever writes there could otherwise change our repository before Git reads it. With /tmp in them too, nothing is
 * gained.
 * @param {string[]} folders
 */
async function placeOutside(folders) {
  // A relative TMPDIR would lead into the folder where Pi runs.
  const places = isAbsolute(tmpdir()) ? [tmpdir(), "/tmp"] : ["/tmp"];
  const known = new Set(await Promise.all(folders.map(identity)));
  for (const place of places) {
    // A temporary folder that is missing, or whose links lead in a circle, is none.
    const end = await endOutside(place, known).catch(() => undefined);
    if (end) return end;
  }
  return realpath(places[0]).catch(() => realpath("/tmp"));
}

/**
 * What `git status` prints for the folder, read in an empty repository of our own. That repository is given the folder's
 * files, index and objects, and its commits by name. So a filter, a hook or any other program that the folder names is
 * unknown there, whatever its name is and whenever it is added. Undefined when the changes cannot be read this way.
 * @param {Answers} answers
 */
async function statusInOwnRepository({ folder, paths, branch, commit, upstream, settings }) {
  if (!paths || !settings) return undefined;
  const [top, gitFolder, common, objects, index, ...beside] = paths;
  const own = mkdtempSync(join(await placeOutside([folder, top, gitFolder, common]), "pi-midnight-git-"));
  const done = untilDone(() => rmSync(own, { recursive: true, force: true }));
  try {
    for (const name of ["info", "objects", "refs/heads", "refs/remotes/o"])
      await mkdir(join(own, name), { recursive: true });
    const shared = (await readdir(dirname(index))).filter((name) => name.startsWith("sharedindex."));
    const links = [
      ...beside.map((path, i) => [path, BESIDE[i]]),
      // Git 2.31 looks for the second part of a split index here.
      ...shared.map((name) => [join(dirname(index), name), basename(name)]),
    ];
    await Promise.all([
      // The temporary folder can lie inside the opened one.
      writeFile(join(own, ".gitignore"), "*\n"),
      writeFile(join(own, "config"), ownConfig(settings, top, upstream !== undefined)),
      writeFile(join(own, "HEAD"), branch === undefined && commit ? `${commit}\n` : "ref: refs/heads/b\n"),
      commit && writeFile(join(own, "refs/heads/b"), `${commit}\n`),
      upstream && writeFile(join(own, "refs/remotes/o/b"), `${upstream}\n`),
      ...links.map(async ([path, name]) => ((await isFile(path)) ? symlink(path, join(own, name)) : undefined)),
    ]);
    // Only what it takes to find Git and its libraries.
    const program = Object.entries(environment()).filter(([name]) => KNOWN_LISTS.has(name) || name === "DEVELOPER_DIR");
    const { code, text } = await run(SAFE_STATUS, top, {
      ...Object.fromEntries(program),
      // No config but our own. Git 2.31 does not know the third.
      HOME: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_DIR: own,
      GIT_WORK_TREE: top,
      GIT_INDEX_FILE: index,
      // Named and not borrowed through a list of lenders: counting commits takes Git twice as long in borrowed objects.
      GIT_OBJECT_DIRECTORY: objects,
    });
    return code === 0 ? text : undefined;
  } finally {
    await rm(own, { recursive: true, force: true });
    done();
  }
}
const STATUS = ["status", "--porcelain=2", "--branch"];
// A submodule has settings of its own, so the safe reading compares its commit and does not look inside.
const SAFE_STATUS = [...STATUS, "--ignore-submodules=dirty"];

/**
 * What `git status` prints in the folder itself, with every setting, filter and submodule of it. Undefined unless the
 * person trusts the opened folder and all that Git then obeys: the repository's top folder, and its Git folder where
 * that lies elsewhere.
 * @param {Answers} answers @param {(folder: string) => boolean} trusts
 */
async function statusInTrustedFolder({ folder, paths }, trusts) {
  if (!paths) return undefined;
  // The opened folder can lead to a trusted repository without being trusted. Pi saves a decision under the spelling a
  // folder was opened with, and macOS finds it under several. So the name Pi gives counts, and the one on disk too.
  const real = await Promise.all([folder, ...paths.slice(0, 3)].map((path) => realpath(path)));
  if (![folder, ...real].every((one) => trusts(one))) return undefined;
  const [, top, gitFolder, common] = real;
  // Git gets the very folders that were trusted. A .git file that changes now leads it nowhere else.
  const places = { GIT_DIR: gitFolder, GIT_COMMON_DIR: common, GIT_WORK_TREE: top };
  const { code, text } = await run(STATUS, top, { ...environment(), ...places });
  return code === 0 ? text : undefined;
}

/**
 * The status for a folder, or undefined outside a repository or when git is unavailable. `unread` is true when only the
 * branch could be read, so the counts say nothing.
 * @param {string} cwd
 * @param {(folder: string) => boolean} [trusts] Whether the person trusts a folder: `cwd` as given here, and the
 *   repository's folders by their real paths. It is asked at each reading. Without trust, no program that the folder
 *   names can start.
 */
export async function readGitStatus(cwd, trusts = () => false) {
  const [version, answers] = await Promise.all([gitVersion(), questions(cwd)]);
  const { branch, stashed } = answers;
  if (version >= MARKS_SINCE)
    // The safe reading takes over from the trusted one, and nothing takes over from the safe one.
    for (const read of [() => statusInTrustedFolder(answers, trusts), () => statusInOwnRepository(answers)]) {
      const text = await read().catch(() => undefined);
      if (text !== undefined) return { ...parsePorcelain(text, stashed), branch };
    }
  return branch === undefined ? undefined : { ...emptyStatus(), branch, unread: true };
}
