// --- OpenAI-compatible chat completions (OpenAI, Together AI, SubQ, any /v1/chat/completions server) ---
import { attachReportedUsd } from "./usage.js";
import type { LLMCompletionResult, ProviderCall } from "./shared.js";
import { assertNonEmpty, assertNotRedirect, parseBillableReply, readProviderJson, stripThinkTags } from "./shared.js";
import { providerHttpError, withRetry } from "./retry.js";
import type { LLMProvider } from "../config.js";
import { openAICompatibleTrustedOrigins, requireEnv } from "../config.js";
import { scrubAndCap } from "../security/secrets.js";
import { guardedDispatcher } from "../security/url-guard.js";

export interface ChatCompletionsResponse {
  error?: { message?: string } | string;
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: Array<{ id?: string; type?: string; function?: { name?: string; arguments?: string } }> };
    finish_reason?: string;
  }>;
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_cache_hit_tokens?: number; prompt_cache_miss_tokens?: number; prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }; completion_tokens_details?: { reasoning_tokens?: number }; cost?: number; is_byok?: boolean; cost_details?: { upstream_inference_cost?: number | null } };
}

export function parseChatCompletions(
  label: string,
  provider: LLMProvider,
  response: Response,
  result: ChatCompletionsResponse,
  requestedModel: string,
  allowToolCalls = false,
  /** Take the reply's `usage.cost` as the call's cost: only for OpenRouter, which bills by it. */
  trustReportedCost = false
): LLMCompletionResult {
  if (!response.ok || result.error) {
    const message = typeof result.error === "string" ? result.error : result.error?.message;
    // The body comes from the remote server: redact anything secret-shaped and keep it short.
    const text = `${label} API error (${response.status}): ${scrubAndCap(String(message || response.statusText), 300)}`;
    throw response.ok ? new Error(text) : providerHttpError(text, response);
  }
  const model = result.model || requestedModel;
  const valid = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
  const u = result.usage;
  const cached = valid(u?.prompt_tokens_details?.cached_tokens) ? u.prompt_tokens_details.cached_tokens : valid(u?.prompt_cache_hit_tokens) ? u.prompt_cache_hit_tokens : undefined;
  const write = u?.prompt_tokens_details?.cache_write_tokens;
  const reasoning = u?.completion_tokens_details?.reasoning_tokens;
  // A usage object with neither count says nothing: the call is then estimated from its lengths, never recorded as zero tokens.
  const usage = u && (valid(u.prompt_tokens) || valid(u.completion_tokens)) ? {
    inputTokens: Math.max(0, (valid(u.prompt_tokens) ? u.prompt_tokens : 0) - (cached ?? 0) - (valid(write) ? write : 0)),
    outputTokens: valid(u.completion_tokens) ? u.completion_tokens : 0,
    ...(cached !== undefined && { cacheReadTokens: cached }),
    ...(valid(write) && { cacheWriteTokens: write }),
    ...(valid(reasoning) && { reasoningTokens: reasoning }),
  } : undefined;
  // A reported cost replaces the priced estimate, also for spend caps, so it is taken only from OpenRouter.
  // With your own provider key there, `cost` is OpenRouter's fee and the provider bills the rest
  // (`cost_details.upstream_inference_cost`): the two are added, and never count for less than either.
  if (usage && trustReportedCost && valid(u?.cost)) {
    const upstream = u.cost_details?.upstream_inference_cost;
    attachReportedUsd(usage, !valid(upstream) ? u.cost : u.is_byok === true ? u.cost + upstream : Math.max(u.cost, upstream));
  }
  return parseBillableReply({ model, usage }, () => {
    const choice = result.choices?.[0];
    const text = stripThinkTags(choice?.message?.content ?? "");
    const rawCalls = allowToolCalls ? (choice?.message?.tool_calls ?? []).filter((c) => typeof c.id === "string" && typeof c.function?.name === "string") : [];
    const toolCalls = rawCalls.map((c) => {
      let input: unknown = null;
      try { input = JSON.parse(c.function?.arguments || "{}"); } catch { /* the loop reports the bad arguments to the model */ }
      return { id: c.id!, name: c.function!.name!, input };
    });
    return {
      content: toolCalls.length ? text : assertNonEmpty(label, text, choice?.finish_reason, { model, usage }),
      ...(toolCalls.length > 0 && { toolCalls, assistantTurn: { role: "assistant", content: choice?.message?.content ?? null, tool_calls: rawCalls } }),
      model,
      provider,
      usage,
    };
  });
}

export interface OpenAICompatibleSpec {
  provider: LLMProvider;
  /** Human label used in error messages ("OpenAI", "Together", ...). */
  label: string;
  /** OpenAI's newer models only accept max_completion_tokens; everyone else speaks max_tokens. */
  tokenParam: "max_tokens" | "max_completion_tokens";
  /** Fixed base URL, or a thunk read at call time (so env changes are picked up). */
  baseUrl: string | (() => string | undefined);
  /** Returns the bearer token, or undefined to send no Authorization header at all. */
  apiKey: () => string | undefined;
  /**
   * When true, options.baseUrl (the tool's base_url argument) wins over spec.baseUrl. A per-call URL on
   * another origin than the configured one is checked by the URL guard and never receives the key.
   */
  allowBaseUrlOverride?: boolean;
  /** Never send temperature: for servers that reject any value but their fixed one (SubQ samples only at 1). */
  omitTemperature?: boolean;
  /**
   * Lowest token limit sent. For servers that count reasoning inside the limit and cannot turn reasoning off:
   * a small limit (a 64-token preflight) is spent on reasoning and returns no answer. Billing is per token used.
   */
  minTokens?: number;
  /** Extra top-level request fields, read at call time (SubQ's reasoning_effort). Never overrides a field set here. */
  extraBody?: () => Record<string, unknown>;
}

function originOf(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const origin = new URL(raw).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

const badTrustedOrigins = new Set<string>();

/** Origins trusted with the key: the configured base URL's, plus ROUNDTABLE_OPENAI_COMPATIBLE_TRUSTED_ORIGINS. */
function trustedOrigins(configured: string | undefined): Set<string> {
  const origins = new Set<string>();
  const own = originOf(configured);
  if (own) origins.add(own);
  for (const [i, entry] of openAICompatibleTrustedOrigins().entries()) {
    const origin = originOf(entry);
    if (origin) origins.add(origin);
    else if (!badTrustedOrigins.has(entry)) {
      badTrustedOrigins.add(entry);
      // By position, not value: a mistyped entry may hold something that should not reach a log.
      console.error(`[Providers] ROUNDTABLE_OPENAI_COMPATIBLE_TRUSTED_ORIGINS: ignoring entry ${i + 1} (not an origin such as https://host:port)`);
    }
  }
  return origins;
}

/**
 * One factory, three instances: the request shape is identical for every /v1/chat/completions
 * server; only the base URL, the auth header and the token-limit parameter name differ.
 */
export function createOpenAICompatibleCall(spec: OpenAICompatibleSpec): ProviderCall {
  return async (messages, o) => {
    const configured = typeof spec.baseUrl === "function" ? spec.baseUrl() : spec.baseUrl;
    const override = o.baseUrl && spec.allowBaseUrlOverride ? o.baseUrl : undefined;
    const base = override ?? configured;
    if (!base) {
      throw new Error(
        "OPENAI_COMPATIBLE_BASE_URL not configured and no base_url argument given " +
          "(required for the openai_compatible provider). Set it in the MCP server .env file or pass base_url."
      );
    }
    let apiKey = spec.apiKey();
    let guardOverride = false;
    if (override !== undefined) {
      // A per-call base_url on an operator-configured origin is trusted like the configured URL. Any
      // other origin comes from a tool call (so possibly from injected text): guard it, and bind the
      // key to the configured origins so it never travels there.
      const origin = originOf(override);
      if (!origin || !trustedOrigins(configured).has(origin)) {
        guardOverride = true;
        apiKey = undefined;
      }
    }
    const url = `${base.replace(/\/+$/, "")}/chat/completions`;
    // Local servers (LM Studio, vLLM, llama.cpp) need no auth: omit the header rather than send a fake token.
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const body = JSON.stringify({
      ...spec.extraBody?.(),
      model: o.model,
      messages: o.toolRound ? [...messages, ...o.toolRound.turns] : messages, // system messages are accepted inline by every OpenAI-compatible server
      ...(o.toolRound && {
        tools: o.toolRound.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
        ...(o.toolRound.forbid && { tool_choice: "none" }),
      }),
      [spec.tokenParam]: Math.max(o.maxTokens, spec.minTokens ?? 0),
      ...(o.temperature !== undefined && !spec.omitTemperature && { temperature: o.temperature }),
    });
    return withRetry(async () => {
      const dispatcher = guardOverride ? await guardedDispatcher(url, { label: "base_url" }) : undefined;
      let response: Response | undefined;
      try {
        response = await globalThis.fetch(url, { ...(dispatcher && { dispatcher }), method: "POST", headers, body, signal: o.signal, redirect: "manual" });
        assertNotRedirect(spec.label, response, url);
        const result = (await readProviderJson(response)) as ChatCompletionsResponse;
        return parseChatCompletions(spec.label, spec.provider, response, result, o.model, !!o.toolRound, originOf(base) === "https://openrouter.ai");
      } finally {
        await response?.body?.cancel().catch(() => {});
        await dispatcher?.close();
      }
    }, { signal: o.signal, label: spec.label });
  };
}

export const callOpenAI: ProviderCall = createOpenAICompatibleCall({
  provider: "openai",
  label: "OpenAI",
  tokenParam: "max_completion_tokens",
  baseUrl: "https://api.openai.com/v1",
  apiKey: () => requireEnv("OPENAI_API_KEY", "the openai provider"),
});

export const callTogether: ProviderCall = createOpenAICompatibleCall({
  provider: "together",
  label: "Together",
  tokenParam: "max_tokens",
  baseUrl: "https://api.together.xyz/v1",
  apiKey: () => requireEnv("TOGETHER_API_KEY", "the together provider (Together AI)"),
});

export const callOpenAICompatible: ProviderCall = createOpenAICompatibleCall({
  provider: "openai_compatible",
  label: "OpenAI-compatible",
  tokenParam: "max_tokens",
  baseUrl: () => process.env.OPENAI_COMPATIBLE_BASE_URL,
  apiKey: () => process.env.OPENAI_COMPATIBLE_API_KEY || undefined,
  allowBaseUrlOverride: true,
});

/** SubQ's documented reasoning levels; reasoning cannot be turned off ("none" is rejected). */
const SUBQ_REASONING_EFFORTS = new Set(["low", "high", "max"]);

/**
 * SubQ (Savant) speaks OpenAI chat completions at api.subq.ai. Temperature is fixed at 1 (other values
 * are rejected), so it is never sent; max_tokens covers reasoning and answer together. Reasoning comes
 * back in message.reasoning, apart from content, so the reply text is the answer alone.
 */
export const callSubQ: ProviderCall = createOpenAICompatibleCall({
  provider: "subq",
  label: "SubQ",
  tokenParam: "max_tokens",
  baseUrl: "https://api.subq.ai/v1",
  apiKey: () => requireEnv("SUBQ_API_KEY", "the subq provider (SubQ Savant)"),
  omitTemperature: true,
  // SubQ recommends a budget above 16k: reasoning (always on) and the answer share it.
  minTokens: 16_384,
  extraBody: () => {
    const effort = process.env.ROUNDTABLE_SUBQ_REASONING_EFFORT?.trim().toLowerCase();
    if (!effort) return {};
    if (!SUBQ_REASONING_EFFORTS.has(effort)) throw new Error("ROUNDTABLE_SUBQ_REASONING_EFFORT must be low, high or max");
    return { reasoning_effort: effort };
  },
});
