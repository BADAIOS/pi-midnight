// Detection of locally served models and derivation of the computer name they run on.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isLocalModel,
  isZeroCost,
  parseEndpoint,
  resolveLocalHost,
  shortHostName,
  syncLocalHost,
} from "../../lib/local.mjs";

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

test("shortHostName keeps the first label with its reported casing and rejects non-names", () => {
  assert.equal(shortHostName("Workstation.local"), "Workstation");
  assert.equal(shortHostName("studio.tail1234.ts.net."), "studio");
  assert.equal(shortHostName("gpu-box"), "gpu-box");
  assert.equal(shortHostName("  \u001bserver-1\n "), "server-1");
  assert.equal(shortHostName("A".repeat(80)), "A".repeat(63));
  for (const bad of [
    "",
    "   ",
    "localhost",
    "Localhost.local",
    "127.0.0.1",
    "100.64.0.5",
    "::1",
    "host/path",
    "two words",
    null,
    42,
  ]) {
    assert.equal(shortHostName(bad), undefined, JSON.stringify(bad));
  }
});

test("parseEndpoint classifies loopback, private LAN, tailnet, and local-domain endpoints", () => {
  for (const url of [
    "http://127.0.0.1:8000/v1",
    "http://127.0.0.2:11434/v1",
    "http://0.0.0.0:8000/v1",
    "http://localhost:8000/v1",
    "http://localhost.:8000/v1",
    "http://api.localhost:8000/v1",
    "http://[::1]:8000/v1",
    "http://[::]:8000/v1",
    "http://[::ffff:127.0.0.1]:8000/v1",
  ]) {
    const parsed = parseEndpoint(url);
    assert.equal(parsed?.local, true, url);
    assert.equal(parsed?.kind, "loopback", url);
  }

  for (const [url, expectedIp] of [
    ["http://10.0.0.12:8000/v1", "10.0.0.12"],
    ["http://172.16.0.5:8000/v1", "172.16.0.5"],
    ["http://172.31.255.1:8000/v1", "172.31.255.1"],
    ["http://192.168.1.42:8000/v1", "192.168.1.42"],
    ["http://169.254.10.2:8000/v1", "169.254.10.2"],
    ["http://100.64.0.5:8182/v1", "100.64.0.5"],
    ["http://100.127.255.254:8182/v1", "100.127.255.254"],
    ["http://[::ffff:10.0.0.5]:8000/v1", "10.0.0.5"],
    ["http://[fc00::1]:8000/v1", "fc00::1"],
    ["http://[fd7a:115c:a1e0::1]:8000/v1", "fd7a:115c:a1e0::1"],
    ["http://[fe80::1]:8000/v1", "fe80::1"],
  ]) {
    const parsed = parseEndpoint(url);
    assert.equal(parsed?.local, true, url);
    assert.equal(parsed?.kind, "ip", url);
    assert.equal(parsed?.ip, expectedIp, url);
  }

  for (const [url, expectedHost] of [
    ["http://studio.local:8000/v1", "studio"],
    ["http://gpu-box.tail99.ts.net:8182/v1", "gpu-box"],
    ["https://inference.home.arpa/v1", "inference"],
    ["http://render.lan:8000/v1", "render"],
    ["http://worker.internal:8000/v1", "worker"],
    ["http://ollama:11434/v1", "ollama"],
  ]) {
    const parsed = parseEndpoint(url);
    assert.equal(parsed?.local, true, url);
    assert.equal(parsed?.kind, "hostname", url);
    assert.equal(parsed?.host, expectedHost, url);
  }
});

test("parseEndpoint rejects public addresses, non-HTTP URLs, and invalid text", () => {
  for (const url of [
    "https://api.openai.com/v1",
    "https://openrouter.ai/api/v1",
    "https://8.8.8.8/v1",
    "http://100.63.255.255:8000/v1",
    "http://100.128.0.1:8000/v1",
    "http://172.15.0.1:8000/v1",
    "http://172.32.0.1:8000/v1",
    "http://[2001:db8::1]:8000/v1",
    "http://[::ffff:8.8.8.8]:8000/v1",
    "http://[::fd00:1]:8000/v1",
  ]) {
    const parsed = parseEndpoint(url);
    assert.equal(parsed?.local, false, url);
  }
  for (const bad of ["", "not-a-url", "ftp://localhost/v1", "file:///tmp/model", null, undefined]) {
    assert.equal(parseEndpoint(bad), undefined, JSON.stringify(bad));
  }
});

test("isZeroCost requires explicit zero rates across every token rate and tier", () => {
  assert.equal(isZeroCost(ZERO_COST), true);
  assert.equal(isZeroCost({ input: 0, output: 0 }), true);
  assert.equal(isZeroCost({ ...ZERO_COST, tiers: [{ input: 0, output: 0 }] }), true);

  for (const nonZero of [
    undefined,
    null,
    {},
    [],
    { input: 0.28, output: 0.42, cacheRead: 0, cacheWrite: 0 },
    { input: 0, output: 0, cacheRead: 0.01, cacheWrite: 0 },
    { input: 0, output: Number.NaN },
    { input: 0, output: Number.POSITIVE_INFINITY },
    { ...ZERO_COST, tiers: "bad" },
    { ...ZERO_COST, tiers: [{ input: 0, output: 1 }] },
    { ...ZERO_COST, tiers: [{}] },
  ]) {
    assert.equal(isZeroCost(nonZero), false, JSON.stringify(nonZero));
  }
});

test("isLocalModel combines zero cost and local endpoint, and respects settings overrides", () => {
  const localFree = { cost: ZERO_COST, baseUrl: "http://127.0.0.1:8000/v1" };
  const localPriced = { cost: { input: 0.28, output: 0.42 }, baseUrl: "http://127.0.0.1:18780/s/deepseek" };
  const remoteFree = { cost: ZERO_COST, baseUrl: "https://openrouter.ai/api/v1" };

  assert.equal(isLocalModel(localFree), true);
  assert.equal(isLocalModel(localPriced), false, "a local credential proxy for a priced API model is not local");
  assert.equal(isLocalModel(remoteFree), false, "a free-tier cloud endpoint is not local");
  assert.equal(isLocalModel({ cost: ZERO_COST }, { baseUrl: "http://100.64.0.5:8182/v1" }), true);

  // Explicit overrides in settings win over automatic detection.
  assert.equal(isLocalModel(localPriced, { override: true }), true);
  assert.equal(isLocalModel(remoteFree, { override: true }), true);
  assert.equal(isLocalModel({}, { override: true }), true);
  assert.equal(isLocalModel(localFree, { override: false }), false);
});

test("syncLocalHost and resolveLocalHost derive the computer name and cache bare IP lookups", async () => {
  assert.deepEqual(syncLocalHost("http://127.0.0.1:8000/v1", { hostname: () => "Studio.local" }), {
    known: true,
    host: "Studio",
  });
  assert.deepEqual(syncLocalHost("http://localhost:8000/v1", { hostname: () => "localhost" }), {
    known: true,
    host: undefined,
  });
  assert.deepEqual(syncLocalHost("http://gpu-box.ts.net:8182/v1"), { known: true, host: "gpu-box" });
  assert.deepEqual(syncLocalHost("http://100.64.0.5:8182/v1"), { known: false, ip: "100.64.0.5", port: 8182 });
  assert.deepEqual(syncLocalHost(undefined), { known: true, host: undefined });

  const cache = new Map();
  let calls = 0;
  const lookupService = async (address) => {
    calls++;
    if (address === "100.64.0.5") return { hostname: "render-node.tail99.ts.net" };
    if (address === "192.168.1.99") return { hostname: "192.168.1.99" };
    throw new Error("ENOTFOUND");
  };

  // Concurrent calls and different ports on the same IP share one cached reverse lookup.
  const [a, b] = await Promise.all([
    resolveLocalHost("http://100.64.0.5:8182/v1", { lookupService, cache }),
    resolveLocalHost("http://100.64.0.5:8000/v1", { lookupService, cache }),
  ]);
  assert.equal(a, "render-node");
  assert.equal(b, "render-node");
  assert.equal(calls, 1);

  // When reverse DNS returns the bare IP itself or fails, fall back to undefined (plain "local").
  assert.equal(await resolveLocalHost("http://192.168.1.99:8000/v1", { lookupService, cache }), undefined);
  assert.equal(await resolveLocalHost("http://10.0.0.77:8000/v1", { lookupService, cache }), undefined);
  assert.equal(calls, 3);
  assert.equal(await resolveLocalHost("http://10.0.0.77:8000/v1", { lookupService, cache }), undefined);
  assert.equal(calls, 3, "a failed lookup stays cached for the session");
});

test("locally served GLM and Qwen models resolve local @ <host> on loopback, hostname, and bare tailnet IP", async () => {
  const cache = new Map();
  const lookupService = async (address) => {
    if (address === "100.64.0.96") return { hostname: "studio.tail99.ts.net" };
    throw new Error("ENOTFOUND");
  };
  for (const modelId of ["GLM-5.3-Flash-oQ4e-mtp", "Qwen3.6-35B-A3B-oQ4e-mtp"]) {
    assert.equal(isLocalModel({ id: modelId, cost: ZERO_COST, baseUrl: "http://127.0.0.1:8000/v1" }), true);
    assert.equal(isLocalModel({ id: modelId, cost: ZERO_COST, baseUrl: "http://studio.tail99.ts.net:8000/v1" }), true);
    assert.equal(isLocalModel({ id: modelId, cost: ZERO_COST, baseUrl: "http://100.64.0.96:8000/v1" }), true);
  }
  assert.equal(await resolveLocalHost("http://127.0.0.1:8000/v1", { hostname: () => "studio.local", cache }), "studio");
  assert.equal(await resolveLocalHost("http://studio.tail99.ts.net:8000/v1", { cache }), "studio");
  assert.equal(await resolveLocalHost("http://100.64.0.96:8000/v1", { lookupService, cache }), "studio");
});
