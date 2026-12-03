import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { json, stubFetch } from "./helpers.mjs";

process.env.OPENAI_API_KEY = "sk-test-openai";
process.env.TOGETHER_API_KEY = "sk-test-together";
process.env.SUBQ_API_KEY = "sk-test-subq";
delete process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT;
delete process.env.OPENAI_COMPATIBLE_BASE_URL;
delete process.env.OPENAI_COMPATIBLE_API_KEY;

const { callOpenAI, callTogether, callOpenAICompatible, callSubQ, parseChatCompletions } = await import(
  "../../dist/providers/openai-compatible.js"
);

const ok = (content = "hello", extra = {}) =>
  json(200, { choices: [{ message: { content }, finish_reason: "stop" }], model: "m-actual", usage: { prompt_tokens: 1, completion_tokens: 2 }, ...extra });
const messages = [
  { role: "system", content: "sys" },
  { role: "user", content: "hi" },
];
const opts = (extra = {}) => ({ model: "m", maxTokens: 32, signal: new AbortController().signal, ...extra });

describe("callOpenAI", () => {
  test("posts to api.openai.com with max_completion_tokens and the bearer key", async (t) => {
    const calls = stubFetch(t, () => ok());
    const signal = new AbortController().signal;
    const r = await callOpenAI(messages, opts({ temperature: 0.3, signal }));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal, signal, "the request carries the caller's signal");
    assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test-openai");
    assert.equal(calls[0].init.headers["Content-Type"], "application/json");
    assert.deepEqual(calls[0].body, { model: "m", messages, max_completion_tokens: 32, temperature: 0.3 });
    assert.deepEqual(r, { content: "hello", model: "m-actual", provider: "openai", usage: { inputTokens: 1, outputTokens: 2 } });
  });

  test("omits temperature when undefined", async (t) => {
    const calls = stubFetch(t, () => ok());
    await callOpenAI(messages, opts());
    assert.ok(!("temperature" in calls[0].body));
  });
});

describe("callTogether", () => {
  test("posts to api.together.xyz with max_tokens", async (t) => {
    const calls = stubFetch(t, () => ok());
    const r = await callTogether(messages, opts());
    assert.equal(calls[0].url, "https://api.together.xyz/v1/chat/completions");
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test-together");
    assert.deepEqual(calls[0].body, { model: "m", messages, max_tokens: 32 });
    assert.equal(r.provider, "together");
  });

  test("API errors are labelled Together", async (t) => {
    stubFetch(t, () => json(401, { error: { message: "bad key" } }));
    await assert.rejects(callTogether(messages, opts()), /Together API error \(401\): bad key/);
  });
});

describe("callSubQ", () => {
  test("posts to api.subq.ai with max_tokens raised to the reasoning floor and no temperature", async (t) => {
    const calls = stubFetch(t, () => ok());
    const r = await callSubQ(messages, opts({ model: "subq-savant-1.4", maxTokens: 64, temperature: 0.3 }));
    assert.equal(calls[0].url, "https://api.subq.ai/v1/chat/completions");
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test-subq");
    // Savant rejects any temperature but 1, and spends max_tokens on reasoning before the answer.
    assert.deepEqual(calls[0].body, { model: "subq-savant-1.4", messages, max_tokens: 16_384 });
    assert.equal(r.provider, "subq");
  });

  test("keeps a larger max_tokens and sends a configured reasoning_effort", async (t) => {
    const calls = stubFetch(t, () => ok());
    t.after(() => { delete process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT; });
    process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT = " Low ";
    await callSubQ(messages, opts({ maxTokens: 20_000 }));
    assert.deepEqual(calls[0].body, { reasoning_effort: "low", model: "m", messages, max_tokens: 20_000 });
  });

  test("rejects an unsupported reasoning_effort before any request", async (t) => {
    const calls = stubFetch(t, () => ok());
    t.after(() => { delete process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT; });
    process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT = "none";
    await assert.rejects(callSubQ(messages, opts()), /ROUNDTABLE_SUBQ_REASONING_EFFORT must be low, high or max/);
    assert.equal(calls.length, 0);
  });

  test("returns the answer, not the separate reasoning field", async (t) => {
    stubFetch(t, () => json(200, { choices: [{ message: { content: "4", reasoning: "2+2 is 4" }, finish_reason: "stop" }], model: "subq-savant-1.4", usage: { prompt_tokens: 10, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 29 } } }));
    const r = await callSubQ(messages, opts());
    assert.equal(r.content, "4");
    assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 30, reasoningTokens: 29 });
  });

  test("API errors are labelled SubQ", async (t) => {
    stubFetch(t, () => json(402, { error: { message: "insufficient credits", code: "insufficient_credits" } }));
    await assert.rejects(callSubQ(messages, opts()), /SubQ API error \(402\): insufficient credits/);
  });
});

describe("callOpenAICompatible", () => {
  test("baseUrl option with trailing slash → /chat/completions, max_tokens, no auth header", async (t) => {
    const calls = stubFetch(t, () => ok());
    const r = await callOpenAICompatible(messages, opts({ baseUrl: "http://localhost:1234/v1/" }));
    assert.equal(calls[0].url, "http://localhost:1234/v1/chat/completions");
    assert.deepEqual(calls[0].body, { model: "m", messages, max_tokens: 32 });
    assert.ok(!("Authorization" in calls[0].init.headers), "no Authorization header without a key");
    assert.equal(calls[0].init.headers["Content-Type"], "application/json");
    assert.equal(r.provider, "openai_compatible");
  });

  test("sends Authorization when OPENAI_COMPATIBLE_API_KEY is set and base_url is on the configured origin", async (t) => {
    process.env.OPENAI_COMPATIBLE_API_KEY = "sk-test-local";
    process.env.OPENAI_COMPATIBLE_BASE_URL = "http://localhost:1234/v1";
    t.after(() => {
      delete process.env.OPENAI_COMPATIBLE_API_KEY;
      delete process.env.OPENAI_COMPATIBLE_BASE_URL;
    });
    const calls = stubFetch(t, () => ok());
    const signal = new AbortController().signal;
    await callOpenAICompatible(messages, opts({ baseUrl: "http://localhost:1234/v1", signal }));
    assert.equal(calls[0].init.headers.Authorization, "Bearer sk-test-local");
    assert.equal(calls[0].signal, signal, "the request carries the caller's signal");
  });

  test("falls back to OPENAI_COMPATIBLE_BASE_URL when no baseUrl option is given", async (t) => {
    process.env.OPENAI_COMPATIBLE_BASE_URL = "http://vllm.internal:8000/v1";
    t.after(() => delete process.env.OPENAI_COMPATIBLE_BASE_URL);
    const calls = stubFetch(t, () => ok());
    await callOpenAICompatible(messages, opts());
    assert.equal(calls[0].url, "http://vllm.internal:8000/v1/chat/completions");
  });

  test("no baseUrl and no env → error names OPENAI_COMPATIBLE_BASE_URL and makes no request", async (t) => {
    const calls = stubFetch(t, () => ok());
    await assert.rejects(callOpenAICompatible(messages, opts()), /OPENAI_COMPATIBLE_BASE_URL/);
    assert.equal(calls.length, 0);
  });
});

describe("parseChatCompletions", () => {
  test("strips <think> blocks", () => {
    const r = parseChatCompletions("X", "together", new Response("", { status: 200 }), {
      choices: [{ message: { content: "<think>reasoning</think>\nanswer" }, finish_reason: "stop" }],
    }, "m");
    assert.equal(r.content, "answer");
    assert.equal(r.model, "m");
  });

  test("empty content with finish_reason length includes the max_tokens hint", () => {
    assert.throws(
      () =>
        parseChatCompletions("X", "openai", new Response("", { status: 200 }), {
          choices: [{ message: { content: "" }, finish_reason: "length" }],
        }, "m"),
      /X returned no text \(finish reason: length\)\..*ROUNDTABLE_MAX_TOKENS/
    );
  });

  test("HTTP errors and error envelopes surface the message", () => {
    assert.throws(
      () => parseChatCompletions("X", "openai", new Response("", { status: 500, statusText: "Server Error" }), {}, "m"),
      /X API error \(500\): Server Error/
    );
    assert.throws(
      () => parseChatCompletions("X", "openai", new Response("", { status: 200 }), { error: "quota" }, "m"),
      /X API error \(200\): quota/
    );
  });
});

test("compatible providers separate cached input and retain reasoning within output", async () => {
  const parse = usage => parseChatCompletions("test", "openai", new Response("", { status: 200 }), { choices: [{ message: { content: "ok" } }], usage }, "model");
  assert.deepEqual(parse({ prompt_tokens: 1000, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 120 } }).usage,
    { inputTokens: 400, outputTokens: 300, cacheReadTokens: 600, reasoningTokens: 120 });
  assert.deepEqual(parse({ prompt_tokens: 1000, completion_tokens: 50, prompt_cache_hit_tokens: 700, prompt_cache_miss_tokens: 300, completion_tokens_details: { reasoning_tokens: 20 } }).usage,
    { inputTokens: 300, outputTokens: 50, cacheReadTokens: 700, reasoningTokens: 20 });
  assert.deepEqual(parse({ prompt_tokens: 100, completion_tokens: 10 }).usage, { inputTokens: 100, outputTokens: 10 });
  assert.deepEqual(parse({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20, cache_write_tokens: 30 } }).usage,
    { inputTokens: 50, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 30 });
  assert.deepEqual(parse({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: -1, cache_write_tokens: Infinity }, completion_tokens_details: { reasoning_tokens: "4" } }).usage, { inputTokens: 100, outputTokens: 10 });
  const { withUsageSink, reportUsage } = await import("../../dist/providers/usage.js");
  const { lineFor } = await import("../../dist/usage/session-scope.js");
  let report;
  assert.equal(parse({ prompt_tokens: 100, completion_tokens: 10, cost: 0 }).usage.inputTokens, 100);
  const result = parseChatCompletions("test", "openai_compatible", new Response("", { status: 200 }), { choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.0123 } }, "model", false, true);
  withUsageSink(r => { report = r; }, () => reportUsage({ provider: "openai_compatible", model: "model", usage: result.usage }));
  const line = lineFor({ session: "meeting-test", kind: "meeting", agent: "a" }, report, "srv-00000000");
  assert.equal(report.usdProvenance, "reported");
  assert.equal(line.usd, 0.0123);
  assert.equal(line.usd_prov, "reported");
  assert.equal(line.tokens_prov, "measured");
});


test("a reported cost is taken from OpenRouter only, and reaches the completion sink once", async (t) => {
  const { chatCompletion } = await import("../../dist/providers/index.js");
  const { withUsageSink } = await import("../../dist/providers/usage.js");
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0 } }));
  const elsewhere = [];
  await withUsageSink(r => elsewhere.push(r), () => chatCompletion(messages, { provider: "openai", model: "m" }));
  assert.equal(elsewhere.length, 1);
  assert.equal(elsewhere[0].usdProvenance, undefined, "another endpoint cannot set its own cost (here a zero that would dodge a cap)");
  const before = process.env.OPENAI_COMPATIBLE_BASE_URL;
  process.env.OPENAI_COMPATIBLE_BASE_URL = "https://openrouter.ai/api/v1";
  t.after(() => { if (before === undefined) delete process.env.OPENAI_COMPATIBLE_BASE_URL; else process.env.OPENAI_COMPATIBLE_BASE_URL = before; });
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0.0123 } }));
  const reports = [];
  await withUsageSink(r => reports.push(r), () => chatCompletion(messages, { provider: "openai_compatible", model: "m" }));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].usd, 0.0123);
  assert.equal(reports[0].usdProvenance, "reported");
  // With your own provider key, OpenRouter's fee and the provider's charge are added.
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } } }));
  const byok = [];
  await withUsageSink(r => byok.push(r), () => chatCompletion(messages, { provider: "openai_compatible", model: "m" }));
  assert.ok(Math.abs(byok[0].usd - 0.021) < 1e-12);
  // Without the flag the larger of the two stands, so a zero fee never hides the provider's charge.
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0, cost_details: { upstream_inference_cost: 0.02 } } }));
  const fee = [];
  await withUsageSink(r => fee.push(r), () => chatCompletion(messages, { provider: "openai_compatible", model: "m" }));
  assert.equal(fee[0].usd, 0.02);
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 1000, completion_tokens: 300, cost: 0.03, cost_details: { upstream_inference_cost: 0.03 } } }));
  const same = [];
  await withUsageSink(r => same.push(r), () => chatCompletion(messages, { provider: "openai_compatible", model: "m" }));
  assert.equal(same[0].usd, 0.03, "a charge repeated in both fields is counted once");
});

test("a usage object with no token counts is no usage, so the call is estimated and never recorded as free", async (t) => {
  const { chatCompletion } = await import("../../dist/providers/index.js");
  const { withUsageSink } = await import("../../dist/providers/usage.js");
  for (const usage of [{}, { total_tokens: 1300 }, { prompt_tokens: -1, completion_tokens: "300" }]) {
    stubFetch(t, () => ok("ok", { usage }));
    const reports = [];
    await withUsageSink(r => reports.push(r), () => chatCompletion(messages, { provider: "openai", model: "m" }));
    assert.equal(reports.length, 1);
    assert.equal(reports[0].usage, undefined, JSON.stringify(usage));
  }
  stubFetch(t, () => ok("ok", { usage: { prompt_tokens: 0, completion_tokens: 5 } }));
  const counted = [];
  await withUsageSink(r => counted.push(r), () => chatCompletion(messages, { provider: "openai", model: "m" }));
  assert.deepEqual(counted[0].usage, { inputTokens: 0, outputTokens: 5 });
});
