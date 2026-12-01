// ============================================================================
// Pricing in each model's currency per million tokens, with layered file overrides.
// Null rates remain unknown. USD caps and budgets never convert other currencies.
// ============================================================================

import { PROVIDER_IDS } from "../provider-ids.js";
import { join } from "node:path";
import { userConfigHome } from "../user-config.js";
import { BUILTIN_PRICING } from "./pricing-data.js";
import { readFetchedCache } from "./pricing-cache.js";
import { closeSync } from "node:fs";
import { openRegularFile, readDescriptor } from "../security/fs-safe.js";
import type { TokenUsage } from "./types.js";
import { endpointFingerprint } from "../providers/health.js";

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

export interface PriceRates {
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
}

export interface ModelPrice extends PriceRates {
  currency?: string;
  context?: number;
  /** Rates for a request whose prompt (input + cache reads + cache writes) exceeds above_tokens. */
  long?: PriceRates & { above_tokens: number };
}

export type PricingTable = Readonly<Record<string, ModelPrice>>;

const UNKNOWN: ModelPrice = { input: null, output: null, cache_read: null, cache_write: null };
export { BUILTIN_PRICING } from "./pricing-data.js";

/** Providers that bill nothing per token (local inference). */
const FREE_PROVIDERS: ReadonlySet<string> = new Set(["ollama"]);

export interface PricingContext {
  env?: NodeJS.ProcessEnv;
  /** Any per-call URL opts out, even when it names the configured endpoint. */
  baseUrl?: string;
  /** Ledger callers supply their recorded endpoint identity, or null when it is unknown. */
  endpoint?: string | null;
}
export function isFreeProvider(provider: string | undefined, context: PricingContext = {}): boolean {
  if (provider !== undefined && FREE_PROVIDERS.has(provider)) return true;
  const env = context.env ?? process.env;
  return provider === "openai_compatible" && env.ROUNDTABLE_OPENAI_COMPATIBLE_FREE === "1" &&
    !!env.OPENAI_COMPATIBLE_BASE_URL?.trim() && context.baseUrl === undefined &&
    endpointFingerprint(provider, env) !== "invalid" &&
    (context.endpoint === undefined || context.endpoint === endpointFingerprint(provider, env));
}

// ---------------------------------------------------------------------------
// Override file
// ---------------------------------------------------------------------------

export const PRICING_FILE_ENV = "ROUNDTABLE_PRICING_FILE";
const MAX_PRICING_FILE_BYTES = 1024 * 1024;
const RATE_KEYS = ["input", "output", "cache_read", "cache_write"] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseRates(where: string, v: Record<string, unknown>, extra: readonly string[]): PriceRates {
  for (const k of Object.keys(v)) {
    if (!(RATE_KEYS as readonly string[]).includes(k) && !extra.includes(k)) throw new Error(`${where}: unknown field "${k}"`);
  }
  const out = { ...UNKNOWN };
  for (const k of RATE_KEYS) {
    const r = v[k];
    if (r === undefined || r === null) {
      if ((k === "input" || k === "output") && r === undefined) throw new Error(`${where}: "${k}" is required (a number or null)`);
      continue;
    }
    if (typeof r !== "number" || !Number.isFinite(r) || r < 0) throw new Error(`${where}.${k}: must be a non-negative number or null`);
    out[k] = r;
  }
  return out;
}

/**
 * Validate a pricing file: `{"<model id>": {"input": n|null, "output": n|null, "cache_read"?: n|null,
 * "cache_write"?: n|null, "long"?: {"above_tokens": n, ...rates}}}`, per million tokens.
 */
export function parsePricing(text: string, source = PRICING_FILE_ENV): Record<string, ModelPrice> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${source}: invalid JSON (${(err as Error).message})`);
  }
  if (!isRecord(data)) throw new Error(`${source}: expected an object of model id → prices`);
  const out: Record<string, ModelPrice> = {};
  for (const [model, v] of Object.entries(data)) {
    const where = `${source}: ${JSON.stringify(model)}`;
    if (!model.trim() || (PROVIDER_IDS.some(p => model.startsWith(`${p}:`)) ? model.slice(model.indexOf(":") + 1).length > 200 : model.length > 200)) throw new Error(`${where}: model ids must be 1-200 characters`);
    if (!isRecord(v)) throw new Error(`${where}: expected an object of prices`);
    const price: ModelPrice = parseRates(where, v, ["long", "currency", "context"]);
    if (v.currency !== undefined) {
      if (typeof v.currency !== "string" || !/^[A-Z]{3}$/.test(v.currency)) throw new Error(`${where}.currency: must be an ISO currency code`);
      price.currency = v.currency;
    }
    if (v.context !== undefined) {
      if (typeof v.context !== "number" || !Number.isInteger(v.context) || v.context <= 0 || v.context > 100000000) throw new Error(`${where}.context: must be a positive integer at most 100000000`);
      price.context = v.context;
    }
    if (v.long !== undefined) {
      if (!isRecord(v.long)) throw new Error(`${where}.long: expected an object`);
      const above = v.long.above_tokens;
      if (typeof above !== "number" || !Number.isInteger(above) || above <= 0) {
        throw new Error(`${where}.long.above_tokens: must be a positive integer`);
      }
      price.long = { above_tokens: above, ...parseRates(`${where}.long`, v.long, ["above_tokens"]) };
    }
    Object.defineProperty(out, model, { value: price, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

export type PriceSource = "builtin" | "fetched" | "user" | "env";
let warnedUser = false;
const fileCache = new Map<string, { key: string; models: Record<string, ModelPrice> }>();
export function readUserPricing(env: NodeJS.ProcessEnv = process.env, strict = false): Record<string, ModelPrice> {
  try { return readPriceFile(join(userConfigHome(env), "pricing.json"), true); }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (strict) throw new Error("User pricing file is unsafe or invalid; refusing to replace it.");
    if (!warnedUser) { warnedUser = true; console.error("[Pricing] Ignoring unsafe or invalid user pricing file."); }
    return {};
  }
}
function readPriceFile(file: string, owned = false): Record<string, ModelPrice> {
  const { fd, stat } = openRegularFile(file, { maxBytes: MAX_PRICING_FILE_BYTES, noFollow: owned });
  try {
    if (owned && ((typeof process.getuid === "function" && stat.uid !== process.getuid()) || (stat.mode & 0o022))) throw new Error("Unsafe permissions");
    const key = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
    const cached = fileCache.get(file);
    if (cached?.key === key) return cached.models;
    const models = parsePricing(readDescriptor(fd, MAX_PRICING_FILE_BYTES).toString("utf8"), owned ? "user pricing" : `${PRICING_FILE_ENV} ${file}`);
    fileCache.set(file, { key, models });
    return models;
  } finally { closeSync(fd); }
}
let effective: { layers: PricingTable[]; table: PricingTable } | undefined;
const tableSources = new WeakMap<PricingTable, Record<string, PriceSource>>();
/** How long a combined table is reused before its files are checked again; prices change rarely, lookups often. */
export const PRICING_RECHECK_MS = 1000;
let memo: { key: string; at: number; table: PricingTable } | undefined;
/** Forget the combined table, so the next lookup reads the price files again (after `roundtable pricing set`, in tests). */
export function clearPricingMemo(): void { memo = undefined; }
export function loadPricing(env: NodeJS.ProcessEnv = process.env): PricingTable {
  const memoKey = `${userConfigHome(env)}\0${env[PRICING_FILE_ENV]?.trim() ?? ""}`;
  const now = Date.now();
  if (memo && memo.key === memoKey && now - memo.at < PRICING_RECHECK_MS) return memo.table;
  const table = combinePricing(env);
  memo = { key: memoKey, at: now, table };
  return table;
}
function combinePricing(env: NodeJS.ProcessEnv): PricingTable {
  const fetched = Object.assign({}, ...["openrouter", "together"].map(source => readFetchedCache(source, env)?.models ?? {}));
  const user = readUserPricing(env);
  const file = env[PRICING_FILE_ENV]?.trim();
  let override = {};
  if (file) {
    try { override = readPriceFile(file); }
    catch (e) { throw new Error(`${PRICING_FILE_ENV} ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`); }
  }
  const layers = [BUILTIN_PRICING, fetched, user, override];
  if (effective && layers.every((layer, i) => JSON.stringify(layer) === JSON.stringify(effective!.layers[i]))) return effective.table;
  if (layers.slice(1).every(layer => !Object.keys(layer).length)) return BUILTIN_PRICING;
  const table: PricingTable = Object.freeze({ ...BUILTIN_PRICING, ...fetched, ...user, ...override });
  const sources: Record<string, PriceSource> = Object.create(null);
  layers.forEach((layer, i) => { for (const key of Object.keys(layer)) sources[key] = (["builtin", "fetched", "user", "env"] as const)[i]; });
  tableSources.set(table, sources);
  effective = { layers, table };
  return table;
}

// ---------------------------------------------------------------------------
// Lookup and estimate
// ---------------------------------------------------------------------------

/** Candidate table keys for a model id: as given, then without platform prefixes, version and date suffixes. */
function candidates(model: string): string[] {
  const out = [model];
  let m = model.trim().toLowerCase();
  out.push(m);
  m = m.replace(/\[1m\]$/, "");
  m = m.replace(/^(?:[a-z]{2,6}\.)?anthropic[./]/, ""); // anthropic/…, anthropic.…, us.anthropic.…, global.anthropic.…
  m = m.replace(/-v\d+(?::\d+)?$/, ""); // Bedrock -v1:0
  m = m.replace(/[@-]\d{8}$/, ""); // dated snapshots: -20250929, Vertex @20250929
  out.push(m);
  return [...new Set(out)];
}

export function priceFor(model: string, table: PricingTable = loadPricing()): ModelPrice | undefined {
  for (const c of candidates(model)) if (Object.hasOwn(table, c)) return table[c];
  return undefined;
}

export interface UsdEstimate {
  usd: number;
  /** True when the model, or the price of a token class that was used, is unknown (usd then covers only the known part). */
  estimated: boolean;
}

/**
 * Cost of one call from its token counts. inputTokens is the uncached input (Anthropic usage
 * semantics); cache reads and writes are counted separately. Rounded to 1e-9 USD.
 */
export function estimateUsd(
  model: string,
  tokens: TokenUsage,
  opts: PricingContext & { provider?: string; table?: PricingTable } = {}
): UsdEstimate {
  if (isFreeProvider(opts.provider, opts)) return { usd: 0, estimated: false };
  const price = opts.table ? findPrice(model, opts.table, opts.provider, opts)?.price : lookupPrice(model, opts)?.price;
  // Non-USD spend remains unpriced for USD caps, budgets and routing.
  const usdPrice = !price?.currency || price.currency === "USD" ? price : undefined;
  const counts: Record<(typeof RATE_KEYS)[number], number> = {
    input: tokens.inputTokens || 0,
    output: tokens.outputTokens || 0,
    cache_read: tokens.cacheReadTokens || 0,
    cache_write: tokens.cacheWriteTokens || 0,
  };
  if (!usdPrice) return { usd: 0, estimated: Object.values(counts).some((n) => n > 0) };
  const prompt = counts.input + counts.cache_read + counts.cache_write;
  const r: PriceRates = usdPrice.long && prompt > usdPrice.long.above_tokens ? usdPrice.long : usdPrice;
  let usd = 0;
  let estimated = false;
  for (const k of RATE_KEYS) {
    if (counts[k] <= 0) continue;
    const rate = r[k];
    if (rate === null) estimated = true;
    else usd += (counts[k] * rate) / 1_000_000;
  }
  return { usd: Math.round(usd * 1e9) / 1e9, estimated };
}

const OPENROUTER_ORIGIN = "https://openrouter.ai";
const originOf = (raw: string | undefined): string => { try { return new URL(raw ?? "").origin; } catch { return ""; } };
/**
 * Fetched OpenRouter prices are that endpoint's own. They price a call only when it went to
 * openrouter.ai: the per-call URL when there is one, else the configured endpoint (and, for a ledger
 * line, only when the line was recorded at it). Another OpenAI-compatible endpoint serving a model of
 * the same name stays unpriced, so caps and budgets keep their conservative estimate for it.
 */
function fetchedApplies(key: string, ctx: PricingContext): boolean {
  if (!key.startsWith("openai_compatible:")) return true;
  if (ctx.baseUrl !== undefined) return originOf(ctx.baseUrl) === OPENROUTER_ORIGIN;
  const env = ctx.env ?? process.env;
  if (originOf(env.OPENAI_COMPATIBLE_BASE_URL) !== OPENROUTER_ORIGIN) return false;
  return ctx.endpoint === undefined || ctx.endpoint === endpointFingerprint("openai_compatible", env);
}
function findPrice(model: string, table: PricingTable, provider?: string, ctx: PricingContext = {}): { price: ModelPrice; key: string; source: PriceSource } | undefined {
  const bare = candidates(model);
  const sources = tableSources.get(table);
  for (const key of [...(provider ? bare.map(c => `${provider}:${c}`) : []), ...bare]) {
    if (!Object.hasOwn(table, key)) continue;
    const source = sources?.[key] ?? "builtin";
    if (source === "fetched" && !fetchedApplies(key, ctx)) continue;
    return { price: table[key], key, source };
  }
  return undefined;
}
export function lookupPrice(model: string, ctx: PricingContext & { provider?: string } = {}) { return findPrice(model, loadPricing(), ctx.provider, ctx); }
export function contextWindow(model: string, ctx: PricingContext & { provider?: string } = {}): number | undefined { return lookupPrice(model, ctx)?.price.context; }
export interface CostEstimate {
  currency: string;
  amount: number;
  estimated: boolean;
  free: boolean;
  known: boolean;
  source?: PriceSource;
}
export function estimateCost(model: string, tokens: TokenUsage & { reasoningTokens?: number }, ctx: PricingContext & { provider?: string } = {}): CostEstimate {
  if (isFreeProvider(ctx.provider, ctx)) return { currency: "USD", amount: 0, estimated: false, free: true, known: true };
  const found = lookupPrice(model, ctx);
  const price = found?.price;
  const counts = [tokens.inputTokens || 0, tokens.outputTokens || 0, tokens.cacheReadTokens || 0, tokens.cacheWriteTokens || 0];
  const r = price?.long && counts[0] + counts[2] + counts[3] > price.long.above_tokens ? price.long : price;
  let amount = 0, estimated = false;
  RATE_KEYS.forEach((key, i) => {
    if (counts[i] <= 0) return;
    if (r?.[key] == null) estimated = true;
    else amount += counts[i] * r[key]! / 1000000;
  });
  return { currency: price?.currency ?? "USD", amount: Math.round(amount * 1e9) / 1e9, estimated, free: !!r && RATE_KEYS.every(key => r[key] === 0), known: !!r && RATE_KEYS.some(key => r[key] !== null), ...(found ? { source: found.source } : {}) };
}
