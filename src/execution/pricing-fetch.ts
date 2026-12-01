import { dirname } from "node:path";
import { guardedDispatcher } from "../security/url-guard.js";
import { mkdirPrivate, writeFileAtomic } from "../security/fs-safe.js";
import { fetchedPath, MODEL_ID, readFetchedCache } from "./pricing-cache.js";
import { clearPricingMemo, type ModelPrice } from "./pricing.js";

const DAY = 86400000;
const MAX_BODY = 8 * 1024 * 1024;
const warned = new Set<string>();
let flight: Promise<void> | undefined;
const disabled = (env: NodeJS.ProcessEnv) => /^(0|false|no|off)$/i.test(env.ROUNDTABLE_PRICE_FETCH?.trim() ?? "");
export function refreshPrices(opts: { now?: number; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  const env = opts.env ?? process.env;
  if (disabled(env)) return Promise.resolve();
  if (flight) return flight;
  flight = refresh(opts, env).catch(() => {}).finally(() => { flight = undefined; });
  return flight;
}
async function refresh(opts: { now?: number; fetchImpl?: typeof fetch }, env: NodeJS.ProcessEnv): Promise<void> {
  const now = opts.now ?? Date.now();
  let openrouter = false;
  try { openrouter = new URL(env.OPENAI_COMPATIBLE_BASE_URL ?? "").origin === "https://openrouter.ai"; } catch { /* no configured origin */ }
  for (const source of ["openrouter", "together"]) {
    if (source === "openrouter" ? !openrouter : !env.TOGETHER_API_KEY) continue;
    const cached = readFetchedCache(source, env);
    if (cached && now >= cached.fetched_at && now - cached.fetched_at < DAY) continue;
    let dispatcher: Awaited<ReturnType<typeof guardedDispatcher>> = undefined;
    try {
      const url = source === "openrouter" ? "https://openrouter.ai/api/v1/models" : "https://api.together.xyz/v1/models";
      // Injected transports do not resolve DNS or open sockets.
      dispatcher = opts.fetchImpl ? undefined : await guardedDispatcher(url, { allowPrivate: false });
      const signal = AbortSignal.timeout(10000);
      const response = await (opts.fetchImpl ?? globalThis.fetch)(url, {
        redirect: "manual", signal,
        headers: source === "together" ? { Authorization: `Bearer ${env.TOGETHER_API_KEY}` } : {},
        ...(dispatcher ? { dispatcher } : {}),
      });
      if (!response.ok || response.status >= 300) { await response.body?.cancel(); throw new Error("HTTP response refused"); }
      if (!response.body) throw new Error("Missing body");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_BODY) throw new Error("Body limit");
          chunks.push(value);
        }
      } catch (e) { await reader.cancel(); throw e; }
      finally { reader.releaseLock(); }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const rows = source === "openrouter" ? body.data : body;
      if (!Array.isArray(rows) || rows.length > 5000) throw new Error("Invalid model list");
      const models: Record<string, ModelPrice> = {};
      // A row that does not validate is skipped; the rest of the list still counts.
      for (const row of rows) {
        if (!row || typeof row !== "object" || typeof row.id !== "string" || !MODEL_ID.test(row.id)) continue;
        if (source === "together" && row.type !== "chat" && row.type !== "language") continue;
        const context = Number.isInteger(row.context_length) && row.context_length > 0 && row.context_length <= 100000000 ? row.context_length as number : undefined;
        const p = row.pricing;
        if (!p || typeof p !== "object" || Array.isArray(p)) continue;
        const rate = (v: unknown): number | null => {
          if (source === "openrouter" && (typeof v !== "string" || !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(v))) return null;
          if (source === "together" && typeof v !== "number") return null;
          const n = Number(v) * (source === "openrouter" ? 1000000 : 1);
          return Number.isFinite(n) && n > 0 && n <= 100000 ? n : null;
        };
        models[`${source === "openrouter" ? "openai_compatible" : "together"}:${row.id}`] = {
          input: rate(p[source === "openrouter" ? "prompt" : "input"]), output: rate(p[source === "openrouter" ? "completion" : "output"]),
          cache_read: source === "openrouter" ? rate(p.input_cache_read) : null,
          cache_write: source === "openrouter" ? rate(p.input_cache_write) : null,
          ...(context !== undefined && { context }),
        };
      }
      // A list with no valid model never replaces what was cached before.
      if (!Object.keys(models).length) throw new Error("No valid models");
      const file = fetchedPath(source, env);
      mkdirPrivate(dirname(file));
      writeFileAtomic(file, JSON.stringify({ v: 1, source, fetched_at: now, models }), 0o600);
      clearPricingMemo();
    } catch {
      if (!warned.has(source)) { warned.add(source); console.error(`[Pricing] ${source} price refresh failed; keeping existing prices.`); }
    } finally { await dispatcher?.close().catch(() => {}); }
  }
}
let started = false;
export function startPriceRefresh(): void {
  if (started || disabled(process.env) || process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test") return;
  started = true;
  setTimeout(() => { void refreshPrices(); }, 0).unref();
}
