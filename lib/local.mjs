// Detects locally served models and finds the computer name they run on.
// A model counts as local when its provider is marked local in settings, or when no setting overrides it and the
// model carries zero price at a loopback, private LAN, or tailnet endpoint. The computer name always comes from the
// computer itself (loopback), the endpoint's hostname, or one session-cached reverse lookup of a bare IP.

import { lookupService as defaultLookupService } from "node:dns/promises";
import { isIP } from "node:net";
import { hostname as defaultHostname } from "node:os";

const LOCAL_SUFFIXES = [
  ".local",
  ".localhost",
  ".localdomain",
  ".lan",
  ".home",
  ".home.arpa",
  ".internal",
  ".localnet",
  ".ts.net",
];

const HOST_MAX_LENGTH = 63;

/**
 * The short host label from a computer name or DNS name, keeping the casing the system reported.
 * Rejects empty text, IP literals, and "localhost", which is never a computer's own name.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function shortHostName(value) {
  if (typeof value !== "string") return undefined;
  const cleaned = value
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .trim()
    .replace(/\.+$/u, "");
  if (!cleaned || /[\s/[\]:]/.test(cleaned) || isIP(cleaned) !== 0) return undefined;
  const label = cleaned.split(".")[0].trim();
  if (!label || label.toLowerCase() === "localhost" || isIP(label) !== 0) return undefined;
  return [...label].slice(0, HOST_MAX_LENGTH).join("");
}

/** @param {string} host */
function parseIpv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return undefined;
  const octets = match.slice(1).map(Number);
  return octets.every((n) => n >= 0 && n <= 255) ? octets : undefined;
}

/** @param {number[]} octets @returns {"loopback" | "private" | undefined} */
function classifyIpv4(octets) {
  const [a, b, c, d] = octets;
  if (a === 127 || (a === 0 && b === 0 && c === 0 && d === 0)) return "loopback";
  // RFC 1918 private LAN, RFC 3927 link-local, and RFC 6598 CGNAT / tailnet ranges.
  if (a === 10) return "private";
  if (a === 172 && b >= 16 && b <= 31) return "private";
  if (a === 192 && b === 168) return "private";
  if (a === 169 && b === 254) return "private";
  if (a === 100 && b >= 64 && b <= 127) return "private";
  return undefined;
}

/** @param {string} host */
function ipv4FromMappedIpv6(host) {
  // WHATWG URL normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1; accept both forms.
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (hex) {
    const hi = Number.parseInt(hex[1], 16);
    const lo = Number.parseInt(hex[2], 16);
    return [hi >> 8, hi & 255, lo >> 8, lo & 255];
  }
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(host);
  return dotted ? parseIpv4(dotted[1]) : undefined;
}

/** @param {string} host @returns {{ kind: "loopback" | "private", ip: string } | undefined} */
function classifyIpv6(host) {
  const addr = host.split("%")[0];
  const mapped = ipv4FromMappedIpv6(addr);
  if (mapped) {
    const kind = classifyIpv4(mapped);
    return kind ? { kind, ip: mapped.join(".") } : undefined;
  }
  if (addr === "::1" || addr === "::") return { kind: "loopback", ip: addr };
  const colon = addr.indexOf(":");
  if (colon <= 0) return undefined;
  const first = Number.parseInt(addr.slice(0, colon), 16);
  if (Number.isNaN(first)) return undefined;
  // fc00::/7 unique local (includes tailnet IPv6) and fe80::/10 link-local.
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return { kind: "private", ip: addr };
  return undefined;
}

/**
 * Classifies an HTTP or HTTPS endpoint URL as loopback, bare IP, or hostname, and whether it sits on a local,
 * private LAN, or tailnet address.
 * @param {unknown} rawUrl
 * @returns {{ local: boolean, kind: "loopback" | "ip" | "hostname", ip?: string, host?: string, port: number } | undefined}
 */
export function parseEndpoint(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  host = host.replace(/\.+$/u, "");
  if (!host) return undefined;

  const v4 = parseIpv4(host);
  if (v4) {
    const cls = classifyIpv4(v4);
    if (cls === "loopback") return { local: true, kind: "loopback", port };
    return { local: cls === "private", kind: "ip", ip: host, port };
  }
  if (host.includes(":")) {
    const v6 = classifyIpv6(host);
    if (v6?.kind === "loopback") return { local: true, kind: "loopback", port };
    return { local: v6?.kind === "private", kind: "ip", ip: v6?.ip ?? host, port };
  }
  if (host === "localhost" || host.endsWith(".localhost")) return { local: true, kind: "loopback", port };
  const isLocalName = !host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
  return { local: isLocalName, kind: "hostname", host: shortHostName(host), port };
}

const RATE_FIELDS = ["input", "output", "cacheRead", "cacheWrite"];

/** @param {any} entry */
function zeroRates(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  let seen = false;
  for (const field of RATE_FIELDS) {
    if (entry[field] === undefined) continue;
    if (typeof entry[field] !== "number" || !Number.isFinite(entry[field]) || entry[field] !== 0) return false;
    seen = true;
  }
  return seen;
}

/**
 * Whether a model's cost table carries zero price across all token rates and tiers.
 * Missing cost information returns false so unpriced stubs or unknown entries are not assumed local.
 * @param {any} cost
 */
export function isZeroCost(cost) {
  if (!zeroRates(cost)) return false;
  if (cost.tiers !== undefined) {
    if (!Array.isArray(cost.tiers)) return false;
    for (const tier of cost.tiers) if (!zeroRates(tier)) return false;
  }
  return true;
}

/**
 * Whether a model is locally served. An explicit boolean override in settings wins; otherwise the model must
 * carry zero price and point at a loopback, private LAN, or tailnet endpoint.
 * @param {any} model
 * @param {{ baseUrl?: unknown, override?: boolean }} [options]
 */
export function isLocalModel(model, { baseUrl, override } = {}) {
  if (override === true) return true;
  if (override === false) return false;
  if (!isZeroCost(model?.cost)) return false;
  const endpoint = parseEndpoint(baseUrl || model?.baseUrl);
  return endpoint?.local === true;
}

/** @param {() => string} hostname */
function ownShortHost(hostname) {
  try {
    return shortHostName(hostname());
  } catch {
    return undefined;
  }
}

/**
 * Resolves the computer name synchronously when the endpoint needs no reverse DNS lookup (loopback or hostname).
 * For a bare IP, returns `known: false` with the canonical IP and port to look up.
 * @param {unknown} rawUrl
 * @param {{ hostname?: () => string }} [options]
 * @returns {{ known: boolean, host?: string, ip?: string, port?: number }}
 */
export function syncLocalHost(rawUrl, { hostname = defaultHostname } = {}) {
  const endpoint = parseEndpoint(rawUrl);
  if (!endpoint) return { known: true, host: undefined };
  if (endpoint.kind === "loopback") return { known: true, host: ownShortHost(hostname) };
  if (endpoint.kind === "hostname") return { known: true, host: endpoint.host };
  return { known: false, ip: endpoint.ip ?? "", port: endpoint.port };
}

/**
 * Resolves the short computer name for a local model's endpoint: this computer's name for loopback, the URL's
 * first label for a hostname, or one session-cached reverse DNS lookup (`getnameinfo`) for a bare IP.
 * Returns undefined when no name is found, so the model line shows plain "local".
 * @param {unknown} rawUrl
 * @param {{
 *   hostname?: () => string,
 *   lookupService?: (address: string, port: number) => Promise<{ hostname: string }>,
 *   cache?: Map<string, Promise<string | undefined>>,
 * }} [options]
 * @returns {Promise<string | undefined>}
 */
export async function resolveLocalHost(
  rawUrl,
  { hostname = defaultHostname, lookupService = defaultLookupService, cache } = {},
) {
  const immediate = syncLocalHost(rawUrl, { hostname });
  if (immediate.known) return immediate.host;
  const { ip, port } = immediate;
  if (!ip || port === undefined) return undefined;
  const existing = cache?.get(ip);
  if (existing) return existing;
  const pending = Promise.resolve()
    .then(() => lookupService(ip, port))
    .then((result) => shortHostName(result?.hostname))
    .catch(() => undefined);
  cache?.set(ip, pending);
  return pending;
}
