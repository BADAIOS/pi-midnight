// Whether to ask, inside Pi, to turn on VS Code's terminal GPU acceleration, and what each answer writes. Without it
// VS Code draws the bracket's thin lines from the font, and they miss the ends of the band. An update of the package
// does not run script/setup, so Pi asks too. Both keep the answer in the install record, so a person answers once.

import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { recordPath, writeTextAtomic } from "./user-theme.mjs";
import { applyGroup, differing, groupOf, readSettingsText, vscodeSettingsPath } from "./vscode.mjs";
import { originalText, settlePending, writeVscodeChange } from "./vscode-record.mjs";

const GROUP = "glyphs";
const GPU = "terminal.integrated.gpuAcceleration";
const messages = JSON.parse(readFileSync(new URL("./messages.json", import.meta.url), "utf8"));

/**
 * Whether this terminal belongs to the VS Code whose settings file this computer holds. Over SSH the file is on the
 * person's own computer. Every editor built on VS Code also calls its terminal "vscode" but keeps its settings
 * elsewhere, so VS Code itself must be named: by its bundle on macOS, and elsewhere by the program its Git support
 * puts in the terminal's environment. PI_MIDNIGHT_VSCODE_SETTINGS names the file for any other editor.
 */
function inLocalVscode(env, platform) {
  if (env.TERM_PROGRAM !== "vscode" || env.SSH_CONNECTION || env.SSH_TTY) return false;
  if (env.PI_MIDNIGHT_VSCODE_SETTINGS) return true;
  if (platform === "darwin") return env.__CFBundleIdentifier === "com.microsoft.VSCode";
  return basename(env.VSCODE_GIT_ASKPASS_NODE ?? "") === "code";
}

function readRecord(env) {
  const path = recordPath(env);
  const record = existsSync(path) ? JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) : {};
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error(`${path} is not a JSON object`);
  record.vscodeTargets ??= {};
  settlePending(record.vscodeTargets);
  return record;
}

/**
 * The question to ask, or undefined when there is none: the setting is not "off", the person already answered here or
 * in script/setup, or a file cannot be read.
 * @returns {{ title: string, body: string } | undefined}
 */
export function gpuQuestion(env = process.env, platform = process.platform) {
  if (!inLocalVscode(env, platform)) return undefined;
  try {
    const path = vscodeSettingsPath(env, platform);
    if (!differing(readSettingsText(path), GROUP).includes(GPU)) return undefined;
    const saved = readRecord(env).vscodeTargets[path] ?? {};
    // An earlier yes counts as an answer too: a person who then turned it off by hand did so on purpose.
    const answered =
      saved.declined?.includes(GROUP) || Object.keys(saved.previous ?? {}).some((k) => groupOf(k) === GROUP);
    return answered ? undefined : { title: messages.gpuQuestionTitle, body: messages.gpuQuestionBody };
  } catch {
    return undefined;
  }
}

/**
 * Saves the answer. The files are read again, because they may have changed while the question waited.
 * @param {boolean} yes
 */
export function answerGpuQuestion(yes, env = process.env) {
  const path = vscodeSettingsPath(env);
  const record = readRecord(env);
  const targets = record.vscodeTargets;
  const saved = targets[path] ?? {};
  const saveRecord = () => writeTextAtomic(recordPath(env), `${JSON.stringify(record, null, 2)}\n`);
  if (!yes) {
    targets[path] = {
      ...saved,
      previous: saved.previous ?? {},
      declined: [...new Set([...(saved.declined ?? []), GROUP])],
    };
    saveRecord();
    return;
  }
  const startText = readSettingsText(path);
  const applied = applyGroup(startText, GROUP);
  if (!Object.keys(applied.previous).length) return;
  const { original: _original, written: _written, ...kept } = saved;
  const target = { ...kept, previous: { ...applied.previous, ...saved.previous }, declined: saved.declined ?? [] };
  Object.assign(target, originalText(saved, target, startText, applied.text));
  const had = path in targets;
  try {
    writeVscodeChange({ targets, path, saved, target, text: applied.text, saveRecord });
  } catch (error) {
    // Nothing changed in VS Code, so the record must not say it did.
    if (readSettingsText(path) === startText) {
      if (had) targets[path] = saved;
      else delete targets[path];
      saveRecord();
    }
    throw error;
  }
}

/** What to tell the person when the answer could not be saved. @param {unknown} error */
export function gpuAnswerFailed(error) {
  const detail = error instanceof Error ? error.message : String(error);
  return messages.gpuAnswerFailed.replace("{detail}", () => detail);
}
