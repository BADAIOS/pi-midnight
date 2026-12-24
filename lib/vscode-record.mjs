// How a change to VS Code's settings file is recorded so it can be undone. script/setup and the question inside Pi
// (lib/vscode-question.mjs) both write through here, so either one's change can be put back by
// script/setup --restore-vscode or --uninstall.

import { rmSync } from "node:fs";
import { linkedPath, writeTextAtomic } from "./user-theme.mjs";
import { groupOf, readSettingsText } from "./vscode.mjs";

/**
 * What the install record holds for one VS Code settings file: the values before each change, the groups the person
 * declined, and the file's text before the first change and after the last one.
 * @typedef {{ previous?: Record<string, any>, declined?: string[], palette?: string, accent?: string, created?: boolean,
 *   original?: string, written?: string, pending?: { next: any, written: string } }} Target
 */

const hasChanges = (/** @type {Target} */ target) => Object.keys(target.previous ?? {}).some((key) => groupOf(key));

/**
 * Settles changes that stopped between writing the record and writing VS Code's file: the file's own text says
 * whether the change was made.
 * @param {Record<string, Target>} targets
 */
export function settlePending(targets) {
  for (const [path, target] of Object.entries(targets)) {
    if (!target?.pending) continue;
    const { pending } = target;
    if (readSettingsText(path) === pending.written) targets[path] = pending.next;
    else delete target.pending;
  }
}

/**
 * The file's exact text before the first change, and the text last written. While the file still holds what was
 * written, undoing every change gives back the original text byte for byte, whatever its layout. After the person
 * changes the file, undo goes setting by setting so their change is kept, and neither text is recorded.
 * @param {Target} saved the record before this change
 * @param {Target} target the record after it
 * @param {string} startText the file's text before this change
 * @param {string | undefined} text the file's text after it, or undefined when nothing changed
 * @returns {{ original?: string, written?: string }}
 */
export function originalText(saved, target, startText, text) {
  if (!hasChanges(target)) return {};
  if (!hasChanges(saved)) return { original: startText, written: text };
  if (typeof saved.original === "string" && startText === saved.written)
    return { original: saved.original, written: text ?? saved.written };
  return {};
}

/**
 * Writes the record, then VS Code's file, so an interruption in between can still be undone. Until the file is
 * written, a record that already held changes keeps them, with the new one beside it as `pending`.
 * @param {{ targets: Record<string, Target>, path: string, saved: Target, target: Target, text?: string,
 *   remove?: boolean, saveRecord: () => void, step?: (name: string) => void }} change `text` is undefined when only the
 *   record changes; `remove` deletes the file instead of writing it; `step` is called after each write
 */
export function writeVscodeChange({ targets, path, saved, target, text, remove = false, saveRecord, step }) {
  const transitioning = text !== undefined && Object.keys(saved.previous ?? {}).length > 0;
  targets[path] = transitioning ? { ...saved, pending: { next: target, written: text } } : target;
  saveRecord();
  step?.("vscode-record");
  if (text === undefined) return;
  if (remove) rmSync(linkedPath(path), { force: true });
  else writeTextAtomic(path, text);
  if (transitioning) {
    targets[path] = target;
    saveRecord();
  }
  step?.("vscode-write");
}
