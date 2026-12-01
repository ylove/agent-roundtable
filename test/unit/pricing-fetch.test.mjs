import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshPrices } from "../../dist/execution/pricing-fetch.js";
import { readFetchedCache, fetchedPath } from "../../dist/execution/pricing-cache.js";
import { clearPricingMemo, loadPricing } from "../../dist/execution/pricing.js";
const row = { id: "gpt-6.2-sol", context_length: 1000000, pricing: { prompt: "0.000002", completion: "0.000010", input_cache_read: "0", input_cache_write: "0.000003" } };
const setup = () => {
  const home = mkdtempSync(join(tmpdir(), "price-fetch-"));
  return { home, env: { ROUNDTABLE_HOME: home, ROUNDTABLE_PRICE_FETCH: "1", OPENAI_COMPATIBLE_BASE_URL: "https://openrouter.ai/api/v1", TOGETHER_API_KEY: "test-key" } };
};
test("published conversion, credentials, TTL, disabling and precedence", async () => {
  const { home, env } = setup();
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal);
    if (url.includes("openrouter")) { assert.equal(init.headers.Authorization, undefined); return Response.json({ data: [row] }); }
    assert.equal(url, "https://api.together.xyz/v1/models");
    assert.equal(init.headers.Authorization, "Bearer test-key");
    return Response.json([{ id: "chat", type: "chat", context_length: 1000, pricing: { input: 4, output: 5 } }]);
  };
  try {
    await refreshPrices({ env, fetchImpl, now: 100000000 });
    const p = readFetchedCache("openrouter", env).models["openai_compatible:gpt-6.2-sol"];
    assert.equal(p.input, 2); assert.equal(p.output, 10); assert.equal(p.cache_read, null); assert.equal(p.context, 1000000);
    assert.equal(loadPricing(env)["together:chat"].input, 4);
    writeFileSync(join(home, "pricing.json"), '{"together:chat":{"input":6,"output":7}}', { mode: 0o600 });
    clearPricingMemo(); // a hand edit is picked up within PRICING_RECHECK_MS
    assert.equal(loadPricing(env)["together:chat"].input, 6);
    const override = join(home, "override.json");
    writeFileSync(override, '{"together:chat":{"input":8,"output":9}}');
    assert.equal(loadPricing({ ...env, ROUNDTABLE_PRICING_FILE: override })["together:chat"].input, 8);
    await refreshPrices({ env, fetchImpl, now: 100000001 }); assert.equal(calls, 2);
    await refreshPrices({ env, fetchImpl, now: 100000000 + 86400000 }); assert.equal(calls, 4);
    for (const off of ["0", "false", "no", "off"]) await refreshPrices({ env: { ...env, ROUNDTABLE_PRICE_FETCH: off }, fetchImpl, now: 999999999 });
    assert.equal(calls, 4);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
test("redirects, oversize bodies and invalid schemas never cache", async () => {
  for (const response of [() => new Response(null, { status: 302 }), () => new Response("x".repeat(8 * 1024 * 1024 + 1)), () => Response.json({ data: [{ ...row, id: "bad id" }] }), () => Response.json({ data: [{ ...row, pricing: null }] }), () => Response.json({ data: {} })]) {
    const { home, env } = setup(); delete env.TOGETHER_API_KEY;
    try { await refreshPrices({ env, fetchImpl: async () => response() }); assert.equal(existsSync(fetchedPath("openrouter", env)), false); }
    finally { rmSync(home, { recursive: true, force: true }); }
  }
});
test("a row with a bad context keeps its prices, and bad rows are skipped beside good ones", async () => {
  const { home, env } = setup(); delete env.TOGETHER_API_KEY;
  try {
    await refreshPrices({ env, fetchImpl: async () => Response.json({ data: [{ ...row, context_length: -1 }, { ...row, id: "bad id" }, { ...row, id: "other/model", pricing: null }] }) });
    const models = readFetchedCache("openrouter", env).models;
    assert.deepEqual(Object.keys(models), ["openai_compatible:gpt-6.2-sol"]);
    assert.equal(models["openai_compatible:gpt-6.2-sol"].input, 2);
    assert.equal(models["openai_compatible:gpt-6.2-sol"].context, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("disk cache is revalidated and cannot introduce free prices", async () => {
  const { home, env } = setup(); delete env.TOGETHER_API_KEY;
  try {
    await refreshPrices({ env, fetchImpl: async () => Response.json({ data: [{ ...row, pricing: { prompt: "0", completion: "-1" } }] }) });
    const file = fetchedPath("openrouter", env);
    assert.equal(readFetchedCache("openrouter", env).models["openai_compatible:gpt-6.2-sol"].input, null);
    writeFileSync(file, JSON.stringify({ v: 1, source: "openrouter", fetched_at: 123, models: { "openai_compatible:x": { input: 0, output: 0 } } }));
    assert.equal(readFetchedCache("openrouter", env), undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("eligibility and single-flight calls use only injected transports", async () => {
  const { home, env } = setup();
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const fetchImpl = async () => { calls++; await ready; return Response.json({ data: [row] }); };
  delete env.TOGETHER_API_KEY;
  try {
    for (const url of ["https://openrouter.ai.evil.invalid", "http://openrouter.ai", "https://openrouter.ai:444"]) await refreshPrices({ env: { ...env, OPENAI_COMPATIBLE_BASE_URL: url }, fetchImpl });
    assert.equal(calls, 0);
    const first = refreshPrices({ env, fetchImpl });
    const second = refreshPrices({ env, fetchImpl });
    assert.equal(first, second);
    release();
    await first;
    assert.equal(calls, 1);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("fetched OpenRouter prices price only calls that went to OpenRouter", async (t) => {
  const { estimateUsd, lookupPrice } = await import("../../dist/execution/pricing.js");
  const { budgetEstimate } = await import("../../dist/providers/router.js");
  const { sessionSpend } = await import("../../dist/usage/session-caps.js");
  const { endpointFingerprint } = await import("../../dist/providers/health.js");
  const { mkdirSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const model = "acme/shared-name";
  const file = fetchedPath("openrouter", process.env);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ v: 1, source: "openrouter", fetched_at: Date.now(), models: { [`openai_compatible:${model}`]: { input: 1, output: 2, cache_read: null, cache_write: null } } }), { mode: 0o600 });
  const before = process.env.OPENAI_COMPATIBLE_BASE_URL;
  t.after(() => { rmSync(file, { force: true }); if (before === undefined) delete process.env.OPENAI_COMPATIBLE_BASE_URL; else process.env.OPENAI_COMPATIBLE_BASE_URL = before; clearPricingMemo(); });
  clearPricingMemo();
  const tokens = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
  const at = (opts = {}) => estimateUsd(model, tokens, { provider: "openai_compatible", ...opts });

  process.env.OPENAI_COMPATIBLE_BASE_URL = "https://openrouter.ai/api/v1";
  assert.deepEqual(at(), { usd: 3, estimated: false }, "the configured endpoint is OpenRouter");
  assert.deepEqual(at({ baseUrl: "https://other.example/v1" }), { usd: 0, estimated: true }, "a per-call URL elsewhere is not OpenRouter's price");
  assert.deepEqual(at({ endpoint: endpointFingerprint("openai_compatible", process.env) }), { usd: 3, estimated: false }, "a ledger line recorded at the configured endpoint");
  assert.deepEqual(at({ endpoint: null }), { usd: 0, estimated: true }, "a ledger line with no known endpoint");
  assert.deepEqual(at({ endpoint: "0123456789abcdef" }), { usd: 0, estimated: true }, "a ledger line recorded elsewhere");

  process.env.OPENAI_COMPATIBLE_BASE_URL = "https://other.example/v1";
  assert.deepEqual(at(), { usd: 0, estimated: true }, "another endpoint serving a model of the same name stays unpriced");
  assert.equal(lookupPrice(model, { provider: "openai_compatible" }), undefined);
  assert.deepEqual(at({ baseUrl: "https://openrouter.ai/api/v1" }), { usd: 3, estimated: false }, "a per-call URL at OpenRouter");
  // The cap then charges the conservative estimate, as it did before prices were fetched.
  const line = { at: new Date().toISOString(), server: "srv-00000000", session: "meeting-x", kind: "meeting", agent: "a", provider: "openai_compatible", model, tokens: { input: 1_000_000, output: 1_000_000, cache_read: 0, cache_write: 0 }, tokens_prov: "measured" };
  assert.equal(sessionSpend(line), budgetEstimate("openai_compatible", "no-such-model", tokens).usd);
  assert.ok(sessionSpend(line) > 3);
});
