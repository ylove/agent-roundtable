// ============================================================================
// Formatting for the observability panels: tokens as Claude Code shows them, money per currency
// ============================================================================

import type { ObsCost, ObsMoney, Prov } from "./types.js";

/** `842`, `1.0k`, `456.2k`, `1.2M`: one decimal with k or M, as Claude Code shows token counts. */
export function formatTokens(n: number): string {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  if (v < 1000) return String(Math.round(v));
  if (v < 999_950) return `${(v / 1000).toFixed(1)}k`;
  return `${(v / 1_000_000).toFixed(1)}M`;
}

/** The smallest amount shown as a number; anything smaller but positive reads "<" that amount. */
export const MONEY_FLOOR = 1e-8;

const CURRENCY_RE = /^[A-Z]{3}$/;

/** A valid ISO 4217 code, or undefined. */
export function currencyCode(value: unknown): string | undefined {
  return typeof value === "string" && CURRENCY_RE.test(value) ? value : undefined;
}

const symbols = new Map<string, string>();
/** The currency's symbol in en-US ("$", "€", "CN¥", "£"); "US$" for USD beside other currencies. */
function symbolOf(currency: string, mixed: boolean): string {
  if (currency === "USD") return mixed ? "US$" : "$";
  let s = symbols.get(currency);
  if (s === undefined) {
    try {
      s = new Intl.NumberFormat("en-US", { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? `${currency} `;
    } catch {
      s = `${currency} `;
    }
    symbols.set(currency, s);
  }
  return s;
}

/** Digits after the point: 2 from 100 up, 4 from 0.01, otherwise two significant digits (up to 8). */
function fractionDigits(v: number): number {
  if (v >= 100) return 2;
  if (v >= 0.01) return 4;
  return Math.min(8, Math.max(4, 1 - Math.floor(Math.log10(v))));
}

/**
 * An amount in its currency, with enough decimals for sub-cent prices:
 * `$1234.57`, `$2.00`, `$0.4182`, `$0.000012`, `€0.045`, `<$0.00000001`. Never converted.
 */
export function formatMoney(amount: number, currency = "USD", mixed = false): string {
  const code = currencyCode(currency) ?? "USD";
  const sym = symbolOf(code, mixed);
  const v = Number.isFinite(amount) && amount > 0 ? amount : 0;
  if (v === 0) return `${sym}0.00`;
  if (v < MONEY_FLOOR) return `<${sym}${MONEY_FLOOR.toFixed(8)}`;
  // Trailing zeros beyond the cents are dropped: $2.00, $0.45, $0.4182, $0.000012.
  return `${sym}${v.toFixed(fractionDigits(v)).replace(/(\.\d\d\d*?)0+$/, "$1")}`;
}

/** The placeholder for money with no known price. */
export const NO_PRICE = "$ --";

/** Currencies in display order: USD first, then by code. */
export function currencyOrder(codes: Iterable<string>): string[] {
  return [...new Set(codes)].sort((a, b) => (a === "USD" ? -1 : b === "USD" ? 1 : a.localeCompare(b)));
}

/**
 * One total per currency, never converted: `$0.4182`, `US$1.2346 + €0.4512`,
 * `$0.4182 + $ -- (41.2k tok)` when some tokens have no price, `free`, or `$ --`.
 */
export function costText(cost: Pick<ObsCost, "byCurrency" | "unpricedTokens" | "free">): string {
  const codes = currencyOrder(Object.keys(cost.byCurrency).filter((c) => (cost.byCurrency[c]?.amount ?? 0) > 0));
  const mixed = codes.length > 1;
  const parts = codes.map((c) => formatMoney(cost.byCurrency[c].amount, c, mixed));
  if (cost.unpricedTokens > 0) parts.push(`${NO_PRICE} (${formatTokens(cost.unpricedTokens)} tok)`);
  if (parts.length) return parts.join(" + ");
  return cost.free ? "free" : Object.keys(cost.byCurrency).length ? formatMoney(0) : NO_PRICE;
}

/** The share of money that is estimated, per currency (0-1), for "(est. …)" notes. */
export function estimatedShare(m: ObsMoney): number {
  const est = m.prov.estimated ?? 0;
  return m.amount > 0 ? Math.min(1, Math.max(0, est / m.amount)) : 0;
}

/** `3s`, `2m14s`, `1h05m`, `2d03h`: elapsed time, compact. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d${String(h % 24).padStart(2, "0")}h`;
}

/** A percentage with no more than one decimal: `34%`, `7.5%`. */
export function formatPct(pct: number): string {
  const v = Number.isFinite(pct) ? Math.max(0, pct) : 0;
  return `${v >= 10 || Number.isInteger(v) ? Math.round(v) : v.toFixed(1)}%`;
}

/** Sum provenance maps. */
export function addProv(a: Partial<Record<Prov, number>>, b: Partial<Record<Prov, number>>): Partial<Record<Prov, number>> {
  const out: Partial<Record<Prov, number>> = { ...a };
  for (const [k, v] of Object.entries(b) as Array<[Prov, number]>) out[k] = (out[k] ?? 0) + v;
  return out;
}
