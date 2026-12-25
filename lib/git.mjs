// Reads the git branch and change markers for the status line, in the background and never while drawing.

import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve as absolute, isAbsolute } from "node:path";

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
    else if (x !== "." && x !== " ") s.staged += 1;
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

// What Git gets of the person's environment: these variables and nothing else. A name may stand here only when it means
// the same to `git config --list` as to `git status`, and when the opened folder cannot be meant by it. GIT_CONFIG fails
// the first: it hides the folder's settings from the listing.
const KNOWN_VARIABLES = new Set([
  "GIT_DIR", // Both read the config of this repository.
  "GIT_WORK_TREE", // It names the files to compare, and no other config.
  "GIT_CEILING_DIRECTORIES", // Both look for the repository no higher than this.
  "GIT_DISCOVERY_ACROSS_FILESYSTEM", // Both look for it on another file system too.
  "GIT_CONFIG_NOSYSTEM", // Both leave the system's config out.
  "SUDO_UID", // Under sudo, both then read a repository of the person who called it.
]);
// The person's settings that Git reads from the environment itself. Both read them, and `configured` adds to them.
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

/**
 * Runs Git for a folder and resolves with what it printed, or undefined when it failed. Git starts in `/` and goes to the
 * folder itself, so nothing that acts before Git does can take a file of that folder for its own.
 * @param {string[]} args @param {string} folder @param {Record<string, string>} [more]
 */
function run(args, folder, more = {}) {
  return new Promise((resolve) => {
    const env = { ...environment(), ...more };
    if (!env.PATH) return resolve(undefined);
    const options = { cwd: "/", timeout: 3000, maxBuffer: 4 * 1024 * 1024, env };
    try {
      execFile("git", ["-C", absolute(folder), ...args], options, (error, stdout) =>
        resolve(error ? undefined : String(stdout)),
      );
    } catch {
      // Node throws at once when the settings are more than the system lets one program be given.
      resolve(undefined);
    }
  });
}

/**
 * Settings for one Git call, as environment variables. They win over every config file, and follow the ones the person's
 * environment already gives. Git reads them since 2.31.
 * @param {[string, string][]} settings @returns {Record<string, string>}
 */
function configured(settings) {
  const first = Number(process.env.GIT_CONFIG_COUNT) || 0;
  /** @type {Record<string, string>} */
  const env = { GIT_CONFIG_COUNT: String(first + settings.length) };
  settings.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${first + i}`] = key;
    env[`GIT_CONFIG_VALUE_${first + i}`] = value;
  });
  return env;
}

// Where the person's own settings come from. Every other scope belongs to the folder.
const OWN_SCOPES = new Set(["system", "global", "command"]);

// The settings a folder may give while its changes are read. Each names no program, or a program that these reads do not
// start: they turn off filters, the file-system monitor, hooks and fetching, and never page, edit, sign or show a diff.
// A name that is not here may belong to a Git setting that starts one, so only the branch is read. Before you add a
// name, read what Git's documentation says it does, and try it in test/unit/git-status.test.mjs.
const words = (/** @type {string} */ text) => text.trim().split(/\s+/);
const KNOWN_PLAIN = new Map(
  Object.entries({
    core: words(`abbrev attributesfile autocrlf bare checkstat commentchar compression editor eol excludesfile filemode
    fsmonitor hidedotfiles hookspath ignorecase logallrefupdates pager precomposeunicode preloadindex protecthfs
    protectntfs quotepath repositoryformatversion safecrlf sharedrepository sparsecheckout sparsecheckoutcone sshcommand
    symlinks trustctime untrackedcache whitespace worktree`),
    extensions: words("objectformat preciousobjects refstorage relativeworktrees worktreeconfig"),
    user: words("email name signingkey useconfigonly"),
    commit: words("gpgsign template verbose"),
    tag: words("gpgsign sort"),
    gpg: words("format program"),
    log: words("date showsignature"),
    pull: words("ff rebase"),
    push: words("autosetupremote default followtags"),
    fetch: words("prune prunetags"),
    merge: words("conflictstyle ff"),
    rebase: words("autosquash autostash updaterefs"),
    rerere: words("autoupdate enabled"),
    diff: words("algorithm colormoved renames submodule"),
    status: words("aheadbehind renames showstash showuntrackedfiles submodulesummary"),
    submodule: words("active recurse"),
    remote: words("pushdefault"),
    index: words("skiphash sparse threads version"),
    feature: words("manyfiles"),
    gc: words("auto"),
    maintenance: words("auto strategy"),
    init: words("defaultbranch"),
    color: words("ui"),
    credential: words("username"),
    http: words("postbuffer"),
    i18n: words("commitencoding"),
    include: words("path"),
    lfs: words("repositoryformatversion"),
  }),
);
/** The same for settings with a middle part, such as `branch.main.remote`. */
const KNOWN_NAMED = new Map(
  Object.entries({
    branch: words(
      "description gh-merge-base github-pr-owner-number merge mergeoptions pushremote rebase remote vscode-merge-base",
    ),
    remote: words(`fetch followremotehead gh-resolved mirror prune prunetags push pushurl
    skipdefaultupdate skipfetchall tagopt url`),
    submodule: words("active branch fetchrecursesubmodules ignore url"),
    includeif: words("path"),
    diff: words("algorithm binary cachetextconv textconv wordregex xfuncname"),
    merge: words("driver name recursive"),
    gpg: words("allowedsignersfile program"),
    lfs: words("access clean locksverify priority smudge"),
  }),
);
// A partial clone fetches what it lacks. Git can be told not to since 2.45. Before, it starts a fetch that reads the
// folder's settings, even when every transport is refused.
const PARTIAL_CLONE = new Set(["extensions.partialclone", "remote.partialclonefilter", "remote.promisor"]);
const NO_LAZY_FETCH = 2045;
// The only protocol that Git may use, which is none. A folder can make an alias stand in for a protocol whose name it
// knows, so each process makes up its own.
const NO_PROTOCOL = randomBytes(16).toString("hex");
const FILTER = words("clean process required smudge");

/** A setting's section, its middle part when it has one, and its last part, split as Git splits them. */
function partsOf(/** @type {string} */ key) {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  return {
    section: key.slice(0, first),
    middle: first < last ? key.slice(first + 1, last) : undefined,
    name: key.slice(last + 1),
  };
}

/** Git lists settings by scope and reads them from the environment since this version. */
const SCOPED_SETTINGS = 2031;
/** The version of the `git` on PATH, asked once: 2031 for 2.31, or 0 when it cannot be read. */
const versions = new Map();
async function gitVersion() {
  const path = process.env.PATH ?? "";
  if (!versions.has(path)) {
    const [, major, minor] = /^git version (\d+)\.(\d+)/.exec((await run(["--version"], "/")) ?? "") ?? [];
    if (major === undefined) return 0;
    versions.set(path, Number(major) * 1000 + Number(minor));
  }
  return versions.get(path);
}

/** What `git config --list --show-scope -z` printed: each setting's scope, and its name and value in one text. */
function settingsOf(/** @type {string} */ listed) {
  const fields = listed.split("\0");
  const settings = [];
  for (let i = 0; i + 1 < fields.length; i += 2) settings.push({ scope: fields[i], text: fields[i + 1] });
  return settings;
}

/**
 * The settings that Git itself ships, asked once for each PATH. Apple's Git lists them under the scope "unknown". They
 * are the ones with that scope outside any folder, so a folder cannot add to them.
 */
const shipped = new Map();
async function shippedSettings() {
  const path = process.env.PATH ?? "";
  if (!shipped.has(path)) {
    const listed = await run(["config", "--list", "--show-scope", "-z"], "/");
    if (listed === undefined) return new Set();
    shipped.set(path, new Set(settingsOf(listed).flatMap(({ scope, text }) => (scope === "unknown" ? [text] : []))));
  }
  return shipped.get(path);
}

/**
 * The environment in which `git status` starts no program that the folder's own config names. Listing the config starts
 * nothing. Undefined, so that only the branch is read, when the folder gives a setting that is not known here, or when
 * Git is too old or the listing fails.
 */
async function guarded(cwd) {
  const version = await gitVersion();
  if (version < SCOPED_SETTINGS) return undefined;
  const listed = await run(["config", "--list", "--show-scope", "--includes", "-z"], cwd);
  if (listed === undefined) return undefined;
  const settings = settingsOf(listed);
  const everywhere = settings.some(({ scope }) => scope === "unknown") ? await shippedSettings() : new Set();
  // Every filter goes off, the person's own too: the folder decides which files a filter reads, where Git LFS writes, and
  // what an alias means that a filter calls.
  const filters = new Set();
  for (const { scope, text } of settings) {
    const { section, middle, name } = partsOf(text.split("\n", 1)[0]);
    const mine = OWN_SCOPES.has(scope) || (scope === "unknown" && everywhere.has(text));
    if (section === "filter" && middle !== undefined && FILTER.includes(name)) {
      // A filter is turned off by its name, so it needs one that can be given back to Git unchanged.
      if (!/^[!-<>-~]+$/.test(middle)) return undefined;
      filters.add(middle);
    } else if (PARTIAL_CLONE.has(`${section}.${name}`)) {
      // The person's own counts too, because Git then fetches what the folder lacks, from where the folder says.
      if (version < NO_LAZY_FETCH) return undefined;
    } else if (mine) {
      // The person's other settings are theirs to choose.
    } else if (section === "alias" && middle === undefined) {
      // Git never lets an alias replace one of its own commands, and these reads run no other.
    } else if (!(middle === undefined ? KNOWN_PLAIN : KNOWN_NAMED).get(section)?.includes(name)) return undefined;
  }
  return {
    ...configured([
      // Empty, because an older Git, such as 2.31, takes any other word here for the name of a program.
      ["core.fsmonitor", ""],
      ...[...filters].flatMap(
        (name) =>
          /** @type {[string, string][]} */ ([
            [`filter.${name}.clean`, ""],
            [`filter.${name}.process`, ""],
            [`filter.${name}.required`, "false"],
          ]),
      ),
    ]),
    // Without the index lock, no hook runs, and a commit made at the same moment does not fail.
    GIT_OPTIONAL_LOCKS: "0",
    // Two ways to say: fetch nothing. The second holds even if Git finds a reason to fetch that is not known here.
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: NO_PROTOCOL,
  };
}

/**
 * The status for a folder, or undefined outside a repository or when git is unavailable. `unread` is true when only the
 * branch could be read safely, so the counts say nothing.
 */
export async function readGitStatus(cwd) {
  const branchOnly = async () => {
    const branch = await run(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    return branch === undefined ? undefined : { ...emptyStatus(), branch: branch.trim(), unread: true };
  };
  const env = await guarded(cwd);
  if (!env) return branchOnly();
  const [status, stash] = await Promise.all([
    // A submodule's own config is not listed above, so Git compares its commit and does not look inside.
    run(["status", "--porcelain=2", "--branch", "--ignore-submodules=dirty"], cwd, env),
    // Unlike `git stash list`, this never checks a signature.
    run(["rev-list", "--walk-reflogs", "--count", "refs/stash", "--"], cwd, env),
  ]);
  // Git can also fail here, such as in a partial clone that lacks an object.
  if (status === undefined) return branchOnly();
  return parsePorcelain(status, Number(stash) || 0);
}
