// The status line's MCP count. It reads Pi's own MCP settings in this order: ~/.pi/agent/mcp.json, or
// mcp.json in the folder that PI_CODING_AGENT_DIR names, then a trusted project's .pi/mcp.json, and then
// the servers that other extensions register. It changes nothing. Pi's built-in MCP support publishes no
// status of its own, and its connection state is not public. So the line counts configured servers, not
// connected ones.
//
// The count follows Pi 1.5's acceptance rules, in dist/extensions/mcp/config.js and core/mcp-servers.js.
// An entry that Pi rejects is not counted. Names that differ only in "-" and "_" share one namespace. A
// registered server is not counted when a configured server already uses its namespace.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "./settings.mjs";

export const MCP_STATUS_KEY = "mcp";
const SERVER_NAME = /^[A-Za-z0-9_-]+$/;
const OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"];

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
export const namespaceOf = (name) => `mcp__${name.replace(/-/g, "_")}`;
const isOverride = (value) => value.command === undefined && value.url === undefined && value.type === undefined;

const EXPOSURES = ["codemode", "deferred", "direct", "hidden"];
const EXPOSURE_ALIASES = { "codemode-deferred": "codemode" };
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const isStringRecord = (value) => isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
const alias = (value) => (typeof value === "string" ? (EXPOSURE_ALIASES[value] ?? value) : value);
const isExposure = (value) => EXPOSURES.includes(alias(value));

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

function acceptedOAuth(oauth) {
  if (oauth === undefined) return true;
  if (!isRecord(oauth)) return false;
  for (const key of ["clientId", "clientSecret", "scope"])
    if (oauth[key] !== undefined && typeof oauth[key] !== "string") return false;
  if (oauth.clientName !== undefined && (typeof oauth.clientName !== "string" || !oauth.clientName.trim()))
    return false;
  const port = oauth.callbackPort;
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535)) return false;
  if (oauth.callbackUrl !== undefined) {
    const callback = typeof oauth.callbackUrl === "string" ? parseUrl(oauth.callbackUrl) : undefined;
    // A loopback http address with no query or fragment, on the same port as callbackPort when both are set.
    if (
      callback?.protocol !== "http:" ||
      !LOOPBACK_HOSTS.includes(callback.hostname) ||
      callback.search ||
      callback.hash
    )
      return false;
    if (callback.port && port !== undefined && Number(callback.port) !== port) return false;
  }
  const registration = oauth.clientRegistration;
  if (registration !== undefined && !["auto", "dcr", "cimd"].includes(registration)) return false;
  if (registration === "cimd") {
    // Client ID metadata documents name the client themselves, and list /callback on localhost or 127.0.0.1.
    if (oauth.clientId !== undefined || oauth.clientName !== undefined) return false;
    if (typeof oauth.callbackUrl === "string") {
      const callback = parseUrl(oauth.callbackUrl);
      if (!callback || callback.hostname === "[::1]" || callback.pathname !== "/callback") return false;
    }
  }
  if (oauth.authServerMetadataUrl !== undefined) {
    const metadata =
      typeof oauth.authServerMetadataUrl === "string" ? parseUrl(oauth.authServerMetadataUrl) : undefined;
    if (
      !metadata ||
      !(metadata.protocol === "https:" || (metadata.protocol === "http:" && LOOPBACK_HOSTS.includes(metadata.hostname)))
    )
      return false;
  }
  return true;
}

/**
 * Whether Pi would accept this entry as a server definition. It checks what Pi 1.5's validator checks.
 * First come the name, exposure and its aliases, toolExposure, enabled, description, and timeout. Then
 * the entry must be an HTTP server (url, headers, oauth, and auth) or a stdio server (command, args, env,
 * and cwd). Pi rejects SSE servers.
 */
export function acceptedEntry(name, value) {
  if (!SERVER_NAME.test(name) || !isRecord(value)) return false;
  if (value.exposure !== undefined && !isExposure(value.exposure)) return false;
  if (
    value.toolExposure !== undefined &&
    !(isRecord(value.toolExposure) && Object.values(value.toolExposure).every(isExposure))
  )
    return false;
  if (value.enabled !== undefined && typeof value.enabled !== "boolean") return false;
  if (value.description !== undefined && typeof value.description !== "string") return false;
  if (value.timeout !== undefined && !(typeof value.timeout === "number" && value.timeout > 0)) return false;
  if (value.type === "sse") return false;
  if (typeof value.url === "string" && [undefined, "http", "streamable-http"].includes(value.type)) {
    const url = parseUrl(value.url);
    if (!url || !/^https?:$/.test(url.protocol)) return false;
    if (value.headers !== undefined && !isStringRecord(value.headers)) return false;
    if (!acceptedOAuth(value.oauth)) return false;
    if (value.auth !== undefined) {
      if (!isRecord(value.auth) || typeof value.auth.provider !== "string" || !value.auth.provider) return false;
      if (url.protocol !== "https:" && !LOOPBACK_HOSTS.includes(url.hostname)) return false;
    }
    return true;
  }
  if (typeof value.command === "string" && [undefined, "stdio"].includes(value.type)) {
    if (value.args !== undefined && !(Array.isArray(value.args) && value.args.every((arg) => typeof arg === "string")))
      return false;
    if (value.env !== undefined && !isStringRecord(value.env)) return false;
    if (value.cwd !== undefined && typeof value.cwd !== "string") return false;
    return true;
  }
  return false;
}

function readServers(path) {
  try {
    // Pi strips a leading byte-order mark before parsing, so a file saved with one still counts.
    const parsed = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    if (!isRecord(parsed) || (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))) return {};
    return parsed.mcpServers ?? {};
  } catch {
    return {};
  }
}

function addFile(servers, entries, scope) {
  for (const [name, value] of Object.entries(entries)) {
    if (scope === "project" && isRecord(value) && isOverride(value)) {
      const base = servers.get(name);
      if (!base || Object.keys(value).some((key) => !OVERRIDE_KEYS.includes(key))) continue;
      const merged = { ...base, ...value };
      if (acceptedEntry(name, merged)) servers.set(name, merged);
      continue;
    }
    if (!acceptedEntry(name, value)) continue;
    if ([...servers.keys()].some((other) => other !== name && namespaceOf(other) === namespaceOf(name))) continue;
    // Pi refuses auth in a project file whenever the entry has a url key, even a null one.
    if (scope === "project" && Object.hasOwn(value, "url") && value.auth) continue;
    servers.set(name, value);
  }
}

/**
 * Counts enabled and disabled servers as Pi would load them.
 *
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, trusted?: boolean, registered?: any[] }} [options]
 */
export function mcpCounts({ env = process.env, cwd, trusted = false, registered = [] } = {}) {
  const servers = new Map();
  addFile(servers, readServers(join(agentDir(env), "mcp.json")), "global");
  if (trusted && cwd) addFile(servers, readServers(join(cwd, ".pi", "mcp.json")), "project");
  const taken = new Set([...servers.keys()].map(namespaceOf));
  for (const server of registered) {
    const name = typeof server?.name === "string" ? server.name : undefined;
    if (!name || taken.has(namespaceOf(name))) continue;
    taken.add(namespaceOf(name));
    servers.set(name, isRecord(server.config) ? server.config : {});
  }
  let enabled = 0;
  let disabled = 0;
  for (const entry of servers.values()) {
    if (entry.enabled === false) disabled++;
    else enabled++;
  }
  return { enabled, disabled };
}

/** Returns "🔌 MCP: 5 servers enabled (1 disabled)", or undefined when no servers are configured. */
export function mcpStatusText({ enabled, disabled }) {
  if (enabled + disabled === 0) return undefined;
  let text = `${enabled} ${enabled === 1 ? "server" : "servers"} enabled`;
  if (disabled > 0) text += ` (${disabled} disabled)`;
  return `🔌 MCP: ${text}`;
}
