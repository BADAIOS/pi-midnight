// Edits to Pi's settings file that change one key and nothing else. Each edit is a plain text edit at the offsets
// the parser reports, so spacing, line breaks, key order, escapes, a byte-order mark and the trailing newline all
// stay as they were. Pi reads this file with JSON.parse, so these edits accept strict JSON only: a file with
// comments or trailing commas is refused and never written. Used by script/setup for the "theme" key and this
// package's entry in the package list.
import { findNodeAtLocation, parseTree } from "jsonc-parser";

const BOM = "\uFEFF";

/** The parsed tree of a settings file's text, which must be a JSON object in strict JSON. Throws for anything else. */
function objectTree(text) {
  const refuse = () => new Error("not strict JSON: a JSON object with no comments or trailing commas");
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw refuse();
  }
  /** @type {import("jsonc-parser").ParseError[]} */
  const errors = [];
  const root = parseTree(text, errors, { allowTrailingComma: false, disallowComments: true });
  if (errors.length || !root || root.type !== "object" || !value || Array.isArray(value)) throw refuse();
  return root;
}

const splice = (text, start, end, insert = "") => text.slice(0, start) + insert + text.slice(end);

/**
 * The exact raw JSON text of the value at `path`, or undefined when absent.
 * @param {string} text @param {(string | number)[]} path
 */
export function getRawValue(text, path) {
  const bom = text.startsWith(BOM) ? BOM : "";
  const body = bom ? text.slice(1) : text;
  const root = objectTree(body);
  const node = findNodeAtLocation(root, path);
  return node ? body.slice(node.offset, node.offset + node.length) : undefined;
}

/** Validates that `raw` is a single strict JSON value and returns it without outer whitespace. */
function strictRawValue(raw) {
  const refuse = () => new Error("not strict JSON: expected a single JSON value");
  if (typeof raw !== "string") throw refuse();
  try {
    JSON.parse(raw);
  } catch {
    throw refuse();
  }
  /** @type {import("jsonc-parser").ParseError[]} */
  const errors = [];
  const node = parseTree(raw, errors, { allowTrailingComma: false, disallowComments: true });
  if (errors.length || !node) throw refuse();
  if (raw.slice(0, node.offset).trim() || raw.slice(node.offset + node.length).trim()) throw refuse();
  return raw.slice(node.offset, node.offset + node.length);
}

/**
 * The text with the value at `path` set to the strict JSON text `raw`. An existing value is replaced in place.
 * A key absent from an existing object at `path.slice(0, -1)` is added as that object's first key, followed by
 * ", " when other keys follow. With `raw` undefined, a key is removed from its parent object together with one
 * comma, so adding a key and removing it again gives back the exact text.
 * @param {string} text @param {(string | number)[]} path @param {string | undefined} raw
 */
export function setRawKey(text, path, raw) {
  const bom = text.startsWith(BOM) ? BOM : "";
  const body = bom ? text.slice(1) : text;
  const root = objectTree(body);
  const rendered = raw === undefined ? undefined : strictRawValue(raw);
  const node = findNodeAtLocation(root, path);
  if (rendered !== undefined && node) return bom + splice(body, node.offset, node.offset + node.length, rendered);
  if (path.length === 0) throw new Error("no key path given");
  const key = path[path.length - 1];
  const parent = path.length === 1 ? root : findNodeAtLocation(root, path.slice(0, -1));
  if (rendered === undefined && !node) return text;
  if (parent?.type !== "object" || typeof key !== "string") throw new Error(`no value at ${path.join("/")} to replace`);
  const props = parent.children ?? [];
  if (rendered !== undefined) {
    const entry = `${JSON.stringify(key)}: ${rendered}`;
    const first = props[0];
    if (first) return bom + splice(body, first.offset, first.offset, `${entry}, `);
    return bom + splice(body, parent.offset + 1, parent.offset + 1, entry);
  }
  if (!node?.parent) return text;
  const prop = node.parent;
  const i = props.indexOf(prop);
  const end = prop.offset + prop.length;
  if (props[i + 1]) {
    // Not the last key: the key, the comma after it and the spaces up to the next key go.
    const comma = commaAfter(body, end);
    let stop = comma + 1;
    while (/[ \t]/.test(body[stop] ?? "")) stop++;
    // A key on a line of its own goes with its whole line (LF or CRLF).
    let lineStart = prop.offset;
    while (lineStart > 0 && /[ \t]/.test(body[lineStart - 1])) lineStart--;
    const newlineLength = body[stop] === "\r" && body[stop + 1] === "\n" ? 2 : body[stop] === "\n" ? 1 : 0;
    if (newlineLength && body[lineStart - 1] === "\n") return bom + splice(body, lineStart, stop + newlineLength);
    return bom + splice(body, prop.offset, stop);
  }
  const prev = props[i - 1];
  if (prev) {
    // The last key: the comma after the key before it goes, and the key with the spaces and line break just
    // before it.
    const comma = commaAfter(body, prev.offset + prev.length);
    let from = prop.offset;
    while (from > comma + 1 && /\s/.test(body[from - 1])) from--;
    return bom + splice(splice(body, from, end), comma, comma + 1);
  }
  return bom + splice(body, prop.offset, end);
}

/**
 * The text with the value at `path` set. An existing value is replaced in place. A key absent from an existing
 * object is added as that object's first key, followed by ", " when other keys follow. With `value` undefined,
 * a key is removed from its parent object together with one comma, so adding a key and removing it again gives
 * back the exact text.
 * @param {string} text @param {(string | number)[]} path @param {unknown} value
 */
export function setKey(text, path, value) {
  return setRawKey(text, path, value === undefined ? undefined : JSON.stringify(value));
}

// The offset of the comma at or after `from`, past spaces. Strict JSON has only spaces between a value and its comma.
function commaAfter(text, from) {
  let i = from;
  while (i < text.length && /\s/.test(text[i])) i++;
  if (text[i] !== ",") throw new Error("no comma between keys");
  return i;
}
