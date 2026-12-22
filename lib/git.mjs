// Reads the git branch and change markers for the status line, in the background and never while drawing.

import { execFile } from "node:child_process";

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

function run(args, cwd) {
  return new Promise((resolve) => {
    execFile("git", args, { cwd, timeout: 3000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      resolve(error ? undefined : String(stdout));
    });
  });
}

/** The status for a folder, or undefined outside a repository or when git is unavailable. */
export async function readGitStatus(cwd) {
  const [status, stash] = await Promise.all([
    run(["status", "--porcelain=2", "--branch"], cwd),
    run(["stash", "list"], cwd),
  ]);
  if (status === undefined) return undefined;
  const stashCount = (stash ?? "").split(/\r?\n/).filter((l) => l.trim()).length;
  return parsePorcelain(status, stashCount);
}
