// ============================================================================
// The observability collector: one bounded, redacted snapshot of live and recent work
//
// Sources, all on this machine: the table ledger (read incrementally), the live-session files of
// every MCP server, the duel and casting registry, heads-down run state, and the host figures the
// status line saved. Every string is cleaned and scrubbed; nothing here reads message text, prompts,
// command output or paths. The result is memoized for a second, so a panel polling every second
// costs one read of what changed.
// ============================================================================

import { createHash } from "node:crypto";
import { closeSync, readSync } from "node:fs";
import { join } from "node:path";
import { ROUNDTABLE_HOME } from "../config.js";
import { budgetOf } from "../dashboard/render.js";
import { contextWindow, estimateCost, lookupPrice } from "../execution/pricing.js";
import { MODEL_ID } from "../execution/pricing-cache.js";
import { PROVIDER_IDS } from "../provider-ids.js";
import { readRunnerInfo } from "../execution/runner-launch.js";
import { listExecutions, openExecutionStore } from "../execution/store.js";
import type { AgentUsage, BlackboardState, ExecutionHeader } from "../execution/types.js";
import { openRegularFile } from "../security/fs-safe.js";
import { scrub } from "../security/secrets.js";
import { persistedLiveDuels } from "../table/live-duels.js";
import { clean } from "../table/text.js";
import { readHostFigures } from "../usage/statusline.js";
import { day, parseLine, readLiveServers, usageDir, type LiveSession, type TableLine } from "../usage/table.js";
import { addProv, costText } from "./format.js";
import {
  OBSERVE_LIMITS, type ObsCost, type ObsHost, type ObsModelUse, type ObsQuota, type ObsRole, type ObsRollup, type ObsRow, type ObsSession,
  type ObsSessionKind, type ObsState, type ObsTask, type ObsTokens, type ObservabilitySnapshot, type Prov,
} from "./types.js";

export interface CollectOptions {
  /** machine: everything; server: this server's sessions and runs; session: one session. */
  scope?: "machine" | "server" | "session";
  sessionId?: string;
  /** This process's server id, so its sessions read as `self`. */
  self?: string;
  now?: number;
  home?: string;
  /** How long a finished session stays listed (default 24 h). */
  finishedWindowMs?: number;
}

const DAY_MS = 86_400_000;
const RUNNER_FRESH_MS = 60_000;
const LOCAL_PROVIDERS = new Set(["ollama"]);
const SUBSCRIPTION_PROVIDERS = new Set(["claude-code", "claude-cli", "codex"]);
const KINDS: ReadonlySet<string> = new Set(["meeting", "local-meeting", "collaboration", "debate", "waffle", "duel", "casting", "ultraplan", "workshop", "chat", "heads-down"]);

/** A display string: no control or bidi characters, no secrets, at most OBSERVE_LIMITS.text code points. */
const text = (value: unknown): string => [...clean(scrub(String(value ?? ""))).replace(/\s+/g, " ").trim()].slice(0, OBSERVE_LIMITS.text).join("");
const finite = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
/** A timestamp as ISO 8601, or undefined: a date read from a file is parsed and written again, never passed on as found. */
const iso = (value: unknown): string | undefined => {
  const ms = typeof value === "string" && value.length <= 64 ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : undefined;
};

// ---------------------------------------------------------------------------
// Incremental ledger reading
// ---------------------------------------------------------------------------

const MAX_LINES = 50_000;
interface Tail { size: number; ino: number; rest: string; lines: TableLine[] }
const tails = new Map<string, Tail>();

/** The ledger lines of a day file, reading only bytes appended since the last call. */
function tailDay(home: string, d: string): TableLine[] {
  const path = join(usageDir(home), `table-${d}.jsonl`);
  // One descriptor: the type, size and bytes read are those of the same open file (never a symlink).
  let opened: ReturnType<typeof openRegularFile>;
  try { opened = openRegularFile(path, { noFollow: true }); } catch { tails.delete(path); return []; }
  const { fd, stat } = opened;
  const size = stat.size;
  let t = tails.get(path);
  if (!t || t.ino !== stat.ino || size < t.size) t = { size: 0, ino: stat.ino, rest: "", lines: [] };
  try {
    if (size > t.size) {
      // At most 16 MB per read, like readTableLines; a bigger gap starts from its last 16 MB.
      const from = Math.max(t.size, size - 16 * 1024 * 1024);
      const buf = Buffer.alloc(size - from);
      let got = 0;
      while (got < buf.length) { const n = readSync(fd, buf, got, buf.length - got, from + got); if (!n) break; got += n; }
      const chunk = (from > t.size ? "" : t.rest) + buf.subarray(0, got).toString("utf8");
      const parts = chunk.split("\n");
      t.rest = parts.pop() ?? "";
      for (const raw of from > t.size ? parts.slice(1) : parts) {
        if (!raw.trim()) continue;
        try { const line = parseLine(JSON.parse(raw)); if (line) t.lines.push(line); } catch { /* A damaged line is skipped. */ }
      }
      if (t.lines.length > MAX_LINES) t.lines.splice(0, t.lines.length - MAX_LINES);
      t.size = from + got;
    }
  } catch { return t.lines; } finally { closeSync(fd); }
  tails.set(path, t);
  return t.lines;
}

// ---------------------------------------------------------------------------
// Accumulators
// ---------------------------------------------------------------------------

const emptyTokens = (): ObsTokens => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, prov: {} });
interface Money { byCurrency: Record<string, { amount: number; prov: Partial<Record<Prov, number>> }>; unpricedTokens: number; free: boolean; anyPriced: boolean; savings: Record<string, number> }
const emptyMoney = (): Money => ({ byCurrency: {}, unpricedTokens: 0, free: true, anyPriced: false, savings: {} });

function addTokens(t: ObsTokens, add: { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning?: number }, prov: Prov): void {
  t.input += add.input; t.cacheRead += add.cacheRead; t.cacheWrite += add.cacheWrite; t.output += add.output;
  if (add.reasoning) t.reasoning = (t.reasoning ?? 0) + add.reasoning;
  const all = add.input + add.cacheRead + add.cacheWrite + add.output;
  if (all) t.prov[prov] = (t.prov[prov] ?? 0) + all;
}
function addMoney(m: Money, currency: string, amount: number, prov: Prov): void {
  const c = (m.byCurrency[currency] ??= { amount: 0, prov: {} });
  c.amount += amount;
  c.prov[prov] = (c.prov[prov] ?? 0) + amount;
  if (amount > 0) { m.free = false; m.anyPriced = true; }
}
function mergeTokens(into: ObsTokens, t: ObsTokens): void {
  into.input += t.input; into.cacheRead += t.cacheRead; into.cacheWrite += t.cacheWrite; into.output += t.output;
  if (t.reasoning) into.reasoning = (into.reasoning ?? 0) + t.reasoning;
  into.prov = addProv(into.prov, t.prov);
}
function mergeMoney(into: Money, m: Money): void {
  for (const [cur, c] of Object.entries(m.byCurrency)) {
    const t = (into.byCurrency[cur] ??= { amount: 0, prov: {} });
    t.amount += c.amount;
    t.prov = addProv(t.prov, c.prov);
  }
  into.unpricedTokens += m.unpricedTokens;
  into.free &&= m.free;
  into.anyPriced ||= m.anyPriced;
  for (const [cur, v] of Object.entries(m.savings)) into.savings[cur] = (into.savings[cur] ?? 0) + v;
}
const round = (n: number) => Math.round(n * 1e9) / 1e9;
function costOf(m: Money, tokens: ObsTokens): ObsCost {
  const byCurrency = Object.fromEntries(Object.entries(m.byCurrency).filter(([, c]) => c.amount > 0)
    .map(([cur, c]) => [cur, { amount: round(c.amount), prov: Object.fromEntries(Object.entries(c.prov).map(([k, v]) => [k, round(v)])) }]));
  const all = tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;
  const free = all > 0 && m.free && !m.unpricedTokens && !Object.keys(byCurrency).length;
  const savings = Object.fromEntries(Object.entries(m.savings).filter(([, v]) => v > 0).map(([k, v]) => [k, round(v)]));
  const cost: ObsCost = { byCurrency, unpricedTokens: m.unpricedTokens, ...(free && { free: true as const }), ...(Object.keys(savings).length && { cacheSavings: savings }), text: "" };
  cost.text = costText(cost);
  return cost;
}

/** What cache reads saved against new input, in the price's currency, when both rates are known. */
function savingsOf(provider: string | undefined, model: string | undefined, cacheRead: number): { currency: string; amount: number } | undefined {
  if (!model || cacheRead <= 0) return undefined;
  const found = lookupPrice(model, { provider });
  const p = found?.price;
  if (!p || p.input === null || p.cache_read === null) return undefined;
  return { currency: p.currency ?? "USD", amount: (cacheRead * (p.input - p.cache_read)) / 1_000_000 };
}

// ---------------------------------------------------------------------------
// Rows from ledger lines
// ---------------------------------------------------------------------------

interface UseAcc { provider?: string; model: string; tokens: ObsTokens; money: Money; calls: number }
interface RowAcc { key: string; label: string; role: ObsRole; provider?: string; model?: string; tokens: ObsTokens; money: Money; calls: number; modelMs: number; lastAt?: string; lastPrompt?: number; lastProvider?: string; lastModel?: string; models: Map<string, UseAcc> }

function newRow(key: string, label: string, role: ObsRole): RowAcc {
  return { key, label, role, tokens: emptyTokens(), money: emptyMoney(), calls: 0, modelMs: 0, models: new Map() };
}

/** The row's bucket for one provider and model, so model and provider totals never borrow another model's use. */
function useOf(r: RowAcc, provider: string | undefined, model: string): UseAcc {
  const key = `${provider ?? ""}:${model}`;
  let u = r.models.get(key);
  if (!u) { u = { ...(provider && { provider }), model, tokens: emptyTokens(), money: emptyMoney(), calls: 0 }; r.models.set(key, u); }
  return u;
}

type Counts = { input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number };

/**
 * Tokens of the classes a known price leaves unpriced (a null rate): priced at nothing, so they count
 * as unpriced beside the partial cost. A cost the provider reported, or a local model, covers them all.
 */
function unpricedIn(provider: string | undefined, model: string | undefined, c: Counts, reported: boolean): number {
  if (reported || !model || LOCAL_PROVIDERS.has(provider ?? "")) return 0;
  const p = lookupPrice(model, { provider })?.price;
  if (!p) return 0;
  return (p.input === null ? c.input : 0) + (p.output === null ? c.output : 0) + (p.cache_read === null ? c.cacheRead : 0) + (p.cache_write === null ? c.cacheWrite : 0);
}

/** One call's tokens and money, added to the row and to its model's bucket. */
function addUse(targets: Array<{ tokens: ObsTokens; money: Money; calls: number }>, counts: Counts, prov: Prov, money: { cur: string; amt: number; prov: Prov } | undefined, unpriced: number, saved?: { currency: string; amount: number }): void {
  for (const t of targets) {
    t.calls++;
    addTokens(t.tokens, counts, prov);
    if (money) addMoney(t.money, money.cur, money.amt, money.prov);
    if (unpriced > 0) { t.money.unpricedTokens += unpriced; t.money.free = false; }
    if (saved && saved.amount > 0) t.money.savings[saved.currency] = (t.money.savings[saved.currency] ?? 0) + saved.amount;
  }
}

function addLine(r: RowAcc, line: TableLine): void {
  if (line.event) return;
  const t = line.tokens;
  r.lastAt = line.at;
  if (line.provider) r.lastProvider = r.provider = text(line.provider);
  if (line.model) r.lastModel = r.model = text(line.model);
  if (line.latency_ms) r.modelMs += finite(line.latency_ms);
  if (!t) return;
  const counts: Counts = { input: finite(t.input), cacheRead: finite(t.cache_read), cacheWrite: finite(t.cache_write), output: finite(t.output), reasoning: finite(t.reasoning) };
  const all = counts.input + counts.cacheRead + counts.cacheWrite + counts.output;
  if (!all) return;
  r.lastPrompt = counts.input + counts.cacheRead + counts.cacheWrite;
  const money = line.usd !== undefined ? { cur: "USD", amt: finite(line.usd), prov: line.usd_prov ?? "estimated" as Prov }
    : line.cost ? { cur: line.cost.cur, amt: finite(line.cost.amt), prov: line.cost.prov } : undefined;
  const unpriced = money ? unpricedIn(line.provider, line.model, counts, line.usd_prov === "reported") : all;
  const targets = [r, ...(line.model ? [useOf(r, line.provider ? text(line.provider) : undefined, text(line.model))] : [])];
  addUse(targets, counts, line.tokens_prov ?? "estimated", money, unpriced, savingsOf(line.provider, line.model, counts.cacheRead));
}

function finishUses(r: RowAcc): ObsModelUse[] | undefined {
  if (r.models.size < 2) return undefined;
  const spend = (u: UseAcc) => Object.values(u.money.byCurrency).reduce((n, c) => n + c.amount, 0);
  return [...r.models.values()].sort((a, b) => spend(b) - spend(a)).slice(0, 8)
    .map((u) => ({ ...(u.provider && { provider: u.provider }), model: u.model, tokens: u.tokens, cost: costOf(u.money, u.tokens), calls: u.calls }));
}

function finishRow(r: RowAcc, state: ObsState, extra: Partial<ObsRow> = {}): ObsRow {
  const { lastAt, currentSince, ...rest } = extra;
  const local = !!r.provider && LOCAL_PROVIDERS.has(r.provider);
  const window = r.lastModel ? contextWindow(r.lastModel, { provider: r.lastProvider }) : undefined;
  return {
    key: text(r.key), label: text(r.label), role: r.role,
    ...(r.provider && { provider: r.provider }), ...(r.model && { model: r.model }),
    ...(local && { local: true as const }),
    ...(r.provider && SUBSCRIPTION_PROVIDERS.has(r.provider) && { subscription: true as const }),
    state, tokens: r.tokens, cost: costOf(r.money, r.tokens), calls: r.calls,
    ...(r.modelMs && { modelMs: r.modelMs }),
    ...(window && r.lastPrompt && { context: { used: r.lastPrompt, window, pct: Math.round((1000 * r.lastPrompt) / window) / 10 } }),
    ...(finishUses(r) && { models: finishUses(r) }),
    ...rest,
    ...stamps({ lastAt: lastAt ?? r.lastAt, currentSince }),
  };
}

/** The given timestamps as ISO 8601; one that does not parse is left out. */
function stamps<K extends string>(values: Record<K, unknown>): Partial<Record<K, string>> {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, iso(v)]).filter(([, v]) => v !== undefined)) as Partial<Record<K, string>>;
}

// ---------------------------------------------------------------------------
// Sessions at the table
// ---------------------------------------------------------------------------

interface LiveEntry { session: LiveSession; server?: string; self: boolean; duel?: boolean }

function tableSessions(lines: TableLine[], live: Map<string, LiveEntry>, o: Required<Pick<CollectOptions, "now" | "finishedWindowMs">>): ObsSession[] {
  const bySession = new Map<string, TableLine[]>();
  for (const line of lines) {
    if (!bySession.has(line.session)) bySession.set(line.session, []);
    bySession.get(line.session)!.push(line);
  }
  const ids = new Set([...live.keys(), ...[...bySession.entries()].filter(([, ls]) => o.now - Date.parse(ls.at(-1)!.at) <= o.finishedWindowMs).map(([id]) => id)]);
  const out: ObsSession[] = [];
  for (const id of ids) {
    if (id === "provider-calls") continue;
    const ls = bySession.get(id) ?? [];
    const entry = live.get(id);
    const rows = new Map<string, RowAcc>();
    const steps = new Map<string, { tokens: ObsTokens; money: Money; calls: number; first: string; last: string }>();
    for (const line of ls) {
      const key = line.agent || "agent";
      if (!rows.has(key)) rows.set(key, newRow(key, key, "seat"));
      addLine(rows.get(key)!, line);
      if (line.step && line.tokens) {
        const s = steps.get(line.step) ?? { tokens: emptyTokens(), money: emptyMoney(), calls: 0, first: line.at, last: line.at };
        const tmp = newRow("", "", "seat");
        addLine(tmp, line);
        mergeTokens(s.tokens, tmp.tokens); mergeMoney(s.money, tmp.money); s.calls += tmp.calls; s.last = line.at;
        steps.set(line.step, s);
      }
    }
    for (const a of entry?.session.agents ?? []) if (!rows.has(a)) rows.set(a, newRow(a, a, "seat"));
    const working = new Map((entry?.session.working ?? []).map((w) => [w.agent, w]));
    const stopped = ls.some((l) => l.event === "stopped") || (entry?.session.reached ?? false);
    // A terminal duel or casting call (registry only) runs until it leaves the registry.
    const livePhase = entry && (entry.session.phase ?? (entry.session.busy || entry.duel ? "running" : "waiting"));
    const phase: ObsSession["phase"] = entry ? (stopped && !entry.session.busy ? "stopped" : livePhase!) : stopped ? "stopped" : "finished";
    const done = phase === "finished" || phase === "stopped";
    const rowList = [...rows.values()].map((r) => {
      const w = working.get(r.key);
      return finishRow(r, w ? "working" : done ? (phase === "stopped" ? "stopped" : "done") : "idle",
        w ? { ...(w.step && { current: text(w.step) }), currentSince: w.since } : {});
    });
    const kind = (entry?.session.kind ?? ls[0]?.kind ?? "chat");
    const startedAt = iso(entry?.session.started) ?? iso(ls[0]?.at) ?? new Date(o.now).toISOString();
    const lastStep = [...(entry?.session.working ?? [])].map((w) => w.step).find(Boolean) ?? [...ls].reverse().find((l) => l.step)?.step;
    const totals = sumRows(rowList);
    const tasks: ObsTask[] = [...steps.entries()].map(([step, s]) => ({ id: `${id}:${text(step)}`, title: text(step), state: done ? "done" : "running", ...stamps({ startedAt: s.first, finishedAt: done ? s.last : undefined }), tokens: s.tokens, cost: costOf(s.money, s.tokens) }));
    out.push({
      id: text(id), kind: (KINDS.has(kind) ? kind : "chat") as ObsSessionKind,
      origin: entry?.self ? "self" : "other", ...(entry?.server && { server: text(entry.server) }),
      phase, startedAt, ...(done && ls.length && stamps({ endedAt: ls.at(-1)!.at })),
      ...(lastStep && { step: text(lastStep) }),
      ...(entry?.session.maxUsd !== undefined && { cap: { maxUsd: entry.session.maxUsd, spentUsd: finite(entry.session.spentUsd), reached: !!entry.session.reached } }),
      rows: rowList.slice(0, OBSERVE_LIMITS.rows), ...(tasks.length && { tasks: tasks.slice(-OBSERVE_LIMITS.tasks) }), totals,
    });
  }
  return out;
}

function sumRows(rows: ObsRow[]): ObsSession["totals"] {
  const tokens = emptyTokens();
  const money = emptyMoney();
  for (const r of rows) {
    if (r.role === "runner" || r.role === "host") continue;
    mergeTokens(tokens, r.tokens);
    for (const [cur, c] of Object.entries(r.cost.byCurrency)) for (const [p, v] of Object.entries(c.prov) as Array<[Prov, number]>) addMoney(money, cur, v, p);
    money.unpricedTokens += r.cost.unpricedTokens;
    if (!r.cost.free) money.free = false;
    for (const [cur, v] of Object.entries(r.cost.cacheSavings ?? {})) money.savings[cur] = (money.savings[cur] ?? 0) + v;
  }
  return { tokens, cost: costOf(money, tokens) };
}

// ---------------------------------------------------------------------------
// Heads-down runs
// ---------------------------------------------------------------------------

const stores = new Map<string, Awaited<ReturnType<typeof openExecutionStore>>>();
async function stateOf(id: string): Promise<BlackboardState | undefined> {
  try {
    let store = stores.get(id);
    if (!store) {
      store = await openExecutionStore(id);
      stores.set(id, store);
      while (stores.size > 8) stores.delete(stores.keys().next().value!);
    }
    return await store.state();
  } catch { return undefined; }
}

/** Heads-down runs this process started, so they read as `self`. */
const selfRuns = new Set<string>();
export function noteSelfExecution(id: string): void { selfRuns.add(id); if (selfRuns.size > 64) selfRuns.delete(selfRuns.values().next().value!); }

function usageRow(key: string, label: string, role: ObsRole, u: AgentUsage | undefined): RowAcc {
  const r = newRow(key, label, role);
  if (!u) return r;
  if (u.provider) r.provider = text(u.provider);
  r.lastAt = u.last_at;
  for (const [model, m] of Object.entries(u.models ?? {})) {
    r.model = text(model);
    const t = m.tokens;
    const counts: Counts = { input: finite(t.input), cacheRead: finite(t.cache_read), cacheWrite: finite(t.cache_write), output: finite(t.output), reasoning: finite(t.reasoning) };
    const all = counts.input + counts.cacheRead + counts.cacheWrite + counts.output;
    if (!all) continue;
    const bucket = useOf(r, u.provider ? text(u.provider) : undefined, text(model));
    // Token provenance: the run's own split, or estimated when it kept none.
    const provs = (["measured", "reported", "estimated"] as const).filter((p) => finite(m.tokens_prov?.[p]) > 0);
    const prov: Prov = provs.length === 1 ? provs[0] : provs.includes("estimated") ? "estimated" : provs[0] ?? "estimated";
    const usdBy = (["measured", "reported", "estimated"] as const).filter((p) => finite(m.usd?.[p]) > 0);
    if (usdBy.length) {
      // The tokens once, with the first money part; any other provenance parts beside it.
      const unpriced = unpricedIn(u.provider, model, counts, usdBy.includes("reported") || usdBy.includes("measured"));
      addUse([r, bucket], counts, prov, { cur: "USD", amt: finite(m.usd[usdBy[0]]), prov: usdBy[0] }, unpriced);
      for (const p of usdBy.slice(1)) for (const x of [r, bucket]) addMoney(x.money, "USD", finite(m.usd[p]), p);
    } else if (LOCAL_PROVIDERS.has(u.provider ?? "")) {
      addUse([r, bucket], counts, prov, undefined, 0);
    } else {
      // Heads-down budgets are in USD: a price in another currency is shown in that currency here.
      const native = estimateCost(model, { inputTokens: counts.input, outputTokens: counts.output, cacheReadTokens: counts.cacheRead, cacheWriteTokens: counts.cacheWrite }, { provider: u.provider });
      const priced = native.known && native.amount > 0 ? { cur: native.currency, amt: native.amount, prov: "estimated" as Prov } : undefined;
      addUse([r, bucket], counts, prov, priced, priced ? unpricedIn(u.provider, model, counts, false) : all);
    }
    const saved = savingsOf(u.provider, model, counts.cacheRead);
    if (saved && saved.amount > 0) for (const x of [r, bucket]) x.money.savings[saved.currency] = (x.money.savings[saved.currency] ?? 0) + saved.amount;
  }
  return r;
}

async function headsDownSessions(headers: ExecutionHeader[], o: Required<Pick<CollectOptions, "now" | "finishedWindowMs">>): Promise<ObsSession[]> {
  const out: ObsSession[] = [];
  // Runs whose runner is alive come first, so newer finished runs never push an active one out of view.
  const recent = [...headers].sort((a, b) => b.id.localeCompare(a.id)).slice(0, 64);
  const alive = (h: ExecutionHeader) => { const r = readRunnerInfo(h.id); return !!r && !r.stoppedAt && o.now - Date.parse(r.heartbeatAt) < 10 * 60_000; };
  const active = recent.filter(alive);
  for (const h of [...active, ...recent.filter((h) => !active.includes(h))].slice(0, Math.max(8, active.length))) {
    const s = await stateOf(h.id);
    if (!s) continue;
    const runner = readRunnerInfo(h.id);
    const done = s.status === "completed" || s.status === "failed" || s.status === "aborted";
    const endedAt = runner?.stoppedAt ?? (done ? runner?.heartbeatAt : undefined);
    if (done && endedAt && o.now - Date.parse(endedAt) > o.finishedWindowMs) continue;
    if (done && !endedAt && o.now - Date.parse(h.created) > o.finishedWindowMs) continue;
    const phase: ObsSession["phase"] = s.status === "completed" ? "finished" : s.status === "failed" || s.status === "aborted" ? "stopped" : s.status === "paused" ? "waiting" : "running";
    const rows: ObsRow[] = [];
    const fresh = !!runner && !runner.stoppedAt && o.now - Date.parse(runner.heartbeatAt) < RUNNER_FRESH_MS;
    rows.push(finishRow(newRow("runner", "runner", "runner"), fresh ? "working" : done ? "done" : "idle", runner ? { lastAt: runner.heartbeatAt } : {}));
    for (const [agent, u] of Object.entries(s.budget.by_agent_usage ?? {})) {
      const bucket = /^\[.*\]$/.test(agent);
      const rec = s.agents[agent];
      const task = rec?.task ? s.tasks[rec.task] : undefined;
      const working = rec?.status === "running";
      const label = bucket ? (agent === "[lead]" || agent === "[structuring]" ? "orchestrator" : agent.slice(1, -1)) : `worker ${task ? text(task.spec.id) : text(agent).slice(0, 24)}`;
      rows.push(finishRow(usageRow(agent, label, bucket ? "orchestrator" : "worker", u), working ? "working" : done ? "done" : "idle",
        working && task ? { current: `task ${text(task.spec.id)}`, ...(rec?.started && { currentSince: rec.started }) } : {}));
    }
    const tasks: ObsTask[] = Object.entries(s.tasks).slice(0, OBSERVE_LIMITS.tasks).map(([id, t]) => {
      const acc = usageRow(id, id, "worker", s.budget.by_task_usage?.[id]);
      return {
        id: text(id), title: text(t.spec.title), state: t.state, ...(t.agent && { agent: text(t.agent) }),
        ...stamps({ startedAt: t.started_at, finishedAt: t.finished_at }),
        tokens: acc.tokens, cost: costOf(acc.money, acc.tokens), ...(t.commands && { commands: { ...t.commands } }),
      };
    });
    const budget = budgetOf(s);
    out.push({
      id: h.id, kind: "heads-down", origin: selfRuns.has(h.id) ? "self" : "other", phase, startedAt: iso(h.created) ?? new Date(o.now).toISOString(),
      ...(done && endedAt && stamps({ endedAt })),
      ...(budget.limit !== undefined && { budget: { usd: budget.limit, spentUsd: budget.spent } }),
      rows: rows.slice(0, OBSERVE_LIMITS.rows), tasks, totals: sumRows(rows),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Host figures and quota
// ---------------------------------------------------------------------------

const quotaBaseline = new Map<string, { pct: number; resets?: string }>();
function hostAndQuotas(home: string, now: number): { host?: ObsHost; quotas: ObsQuota[] } {
  const h = readHostFigures(home, now);
  const at = iso(h?.at);
  if (!h || !at) return { quotas: [] };
  const stale = !!h.stale;
  const host: ObsHost = {
    ...(h.model && { model: text(h.model) }), ...(h.cost_usd !== undefined && { costUsd: h.cost_usd }),
    ...(h.context && { context: { pct: h.context.pct, ...(h.context.window && { window: h.context.window }) } }),
    at, stale,
  };
  const quotas: ObsQuota[] = (h.quotas ?? []).map((q) => {
    const base = quotaBaseline.get(q.window);
    // A new window (it reset) or a lower reading starts a new baseline.
    if (!base || base.resets !== q.resets_at || q.pct < base.pct) quotaBaseline.set(q.window, { pct: q.pct, ...(q.resets_at && { resets: q.resets_at }) });
    const since = q.pct - (quotaBaseline.get(q.window)?.pct ?? q.pct);
    return { source: "claude-code", window: q.window, pct: q.pct, ...stamps({ resetsAt: q.resets_at }), at, stale, ...(since > 0 && { sinceStart: Math.round(since * 10) / 10 }) };
  });
  return { host, quotas };
}

// ---------------------------------------------------------------------------
// Rollups and the snapshot
// ---------------------------------------------------------------------------

function rollup(groups: Map<string, { label: string; rows: ObsRow[] }>): ObsRollup[] {
  return [...groups.entries()].map(([key, g]) => {
    const totals = sumRows(g.rows);
    return { key: text(key), label: text(g.label), tokens: totals.tokens, cost: totals.cost, calls: g.rows.reduce((n, r) => n + r.calls, 0) };
  }).sort((a, b) => sortCost(b) - sortCost(a)).slice(0, OBSERVE_LIMITS.rollups);
}
/** Rollups of per-model use, keyed and labelled by the given functions. */
function useRollup(uses: ObsModelUse[], keyOf: (u: ObsModelUse) => string, labelOf: (u: ObsModelUse) => string): ObsRollup[] {
  const groups = new Map<string, { label: string; rows: ObsRow[] }>();
  for (const u of uses) {
    const key = keyOf(u);
    if (!groups.has(key)) groups.set(key, { label: labelOf(u), rows: [] });
    groups.get(key)!.rows.push({ key, label: u.model, role: "seat", state: "idle", tokens: u.tokens, cost: u.cost, calls: u.calls });
  }
  return rollup(groups);
}
const sortCost = (r: ObsRollup) => Object.values(r.cost.byCurrency).reduce((n, c) => n + c.amount, 0) + (r.tokens.input + r.tokens.output) / 1e9;

let memo: { key: string; at: number; snapshot: ObservabilitySnapshot } | undefined;
export const OBSERVE_MEMO_MS = 1000;

/** The snapshot for a scope. Never throws: a source that cannot be read is left out. */
export async function collectObservability(opts: CollectOptions = {}): Promise<ObservabilitySnapshot> {
  const now = opts.now ?? Date.now();
  const home = opts.home ?? ROUNDTABLE_HOME;
  const scope = opts.scope ?? "machine";
  const finishedWindowMs = opts.finishedWindowMs ?? DAY_MS;
  const key = `${home}\0${scope}\0${opts.sessionId ?? ""}\0${opts.self ?? ""}`;
  if (memo && memo.key === key && Math.abs(now - memo.at) < OBSERVE_MEMO_MS) return memo.snapshot;

  // Live sessions: every MCP server's live file, then duels and casting calls run from a terminal.
  const live = new Map<string, LiveEntry>();
  try {
    for (const server of readLiveServers(now, home)) for (const session of server.sessions) live.set(session.id, { session, server: server.server, self: server.server === opts.self });
  } catch { /* No live files. */ }
  try {
    for (const d of persistedLiveDuels(home)) if (!live.has(d.id)) live.set(d.id, { session: { id: d.id, kind: d.kind ?? "duel", agents: d.agents, started: d.started, ...(d.maxUsd !== undefined && { maxUsd: d.maxUsd, spentUsd: d.spentUsd, reached: d.reached }) }, self: false, duel: true });
  } catch { /* No registry. */ }

  const earliest = Math.min(now - finishedWindowMs, ...[...live.values()].map((e) => Date.parse(e.session.started)).filter(Number.isFinite));
  const days: string[] = [];
  for (let t = Math.max(earliest, now - 7 * DAY_MS); day(t) <= day(now) && days.length < 8; t += DAY_MS) if (!days.includes(day(t))) days.push(day(t));
  if (!days.includes(day(now))) days.push(day(now));
  const lines = days.flatMap((d) => tailDay(home, d));

  let sessions = tableSessions(lines, live, { now, finishedWindowMs });
  try { sessions.push(...await headsDownSessions(await listExecutions(), { now, finishedWindowMs })); } catch { /* No runs. */ }
  if (scope === "session") sessions = sessions.filter((s) => s.id === opts.sessionId);
  else if (scope === "server") sessions = sessions.filter((s) => s.origin === "self");

  const order: Record<ObsSession["phase"], number> = { running: 0, waiting: 1, stopped: 2, finished: 3 };
  sessions.sort((a, b) => (a.origin === "self" ? 0 : 1) - (b.origin === "self" ? 0 : 1) || order[a.phase] - order[b.phase] || Date.parse(b.startedAt) - Date.parse(a.startedAt));
  let truncated = sessions.length > OBSERVE_LIMITS.sessions;
  sessions = sessions.slice(0, OBSERVE_LIMITS.sessions);

  const { host, quotas } = hostAndQuotas(home, now);
  const build = (list: ObsSession[]): ObservabilitySnapshot => {
    const rows = list.flatMap((s) => s.rows.map((r) => ({ s, r }))).filter(({ r }) => r.role !== "runner");
    const by = (keyOf: (x: { s: ObsSession; r: ObsRow }) => string | undefined, labelOf: (x: { s: ObsSession; r: ObsRow }) => string) => {
      const m = new Map<string, { label: string; rows: ObsRow[] }>();
      for (const x of rows) { const k = keyOf(x); if (!k) continue; if (!m.has(k)) m.set(k, { label: labelOf(x), rows: [] }); m.get(k)!.rows.push(x.r); }
      return m;
    };
    // Model and provider totals come from each row's per-model use, never from its last model alone.
    const uses: ObsModelUse[] = rows.flatMap(({ r }) => r.models?.length ? r.models : r.model ? [{ ...(r.provider && { provider: r.provider }), model: r.model, tokens: r.tokens, cost: r.cost, calls: r.calls }] : []);
    const tasks = list.flatMap((s) => (s.tasks ?? []).map((t) => ({ key: t.id, label: s.kind === "heads-down" ? t.title : `${s.kind} ${t.title}`, tokens: t.tokens, cost: t.cost, calls: 0 })));
    const localRows = rows.filter(({ r }) => r.local).map(({ r }) => r);
    const localTotals = sumRows(localRows);
    const missing = new Map<string, { provider: string; model: string }>();
    for (const { r } of rows) if (r.cost.unpricedTokens > 0 && r.model && missing.size < OBSERVE_LIMITS.missingPrices) missing.set(`${r.provider ?? ""}:${r.model}`, { provider: r.provider ?? "", model: r.model });
    // The hint is a command to copy: it names a model only when the name is plain (a provider's
    // reply chooses the model name), and a provider only when `pricing set` accepts it.
    const plainName = [...missing.values()].find((m) => MODEL_ID.test(m.model) && /^[A-Za-z0-9]/.test(m.model));
    const hint = !missing.size ? undefined
      : plainName ? `roundtable pricing set ${plainName.model} --input <per-1M> --output <per-1M>${(PROVIDER_IDS as readonly string[]).includes(plainName.provider) ? ` --provider ${plainName.provider}` : ""}`
      : "roundtable pricing set <model> --input <per-1M> --output <per-1M>";
    const snap: ObservabilitySnapshot = {
      v: 1, rev: "", at: new Date(now).toISOString(), scope, ...(opts.self && { self: { server: opts.self } }),
      live: list.filter((s) => s.phase === "running" || s.phase === "waiting").length,
      sessions: list,
      rollups: {
        byAgent: rollup(by(({ s, r }) => `${s.id}/${r.key}`, ({ s, r }) => `${r.label} · ${s.kind}`)),
        byTask: tasks.sort((a, b) => sortCost(b) - sortCost(a)).slice(0, OBSERVE_LIMITS.rollups),
        byModel: useRollup(uses, (u) => `${u.provider ?? ""}:${u.model}`, (u) => u.model),
        byProvider: useRollup(uses.filter((u) => u.provider), (u) => u.provider!, (u) => u.provider!),
        local: { key: "local", label: "local models", tokens: localTotals.tokens, cost: localTotals.cost, calls: localRows.reduce((n, r) => n + r.calls, 0) },
      },
      totals: sumRows(rows.map(({ r }) => r)),
      ...(host && { host }), quotas,
      pricing: { missing: [...missing.values()], ...(hint && { hint }) },
      ...(truncated && { truncated: true as const }),
    };
    return snap;
  };
  let snapshot = build(sessions);
  // Keep the serialized snapshot within its byte budget: drop the oldest finished sessions first.
  while (JSON.stringify(snapshot).length > OBSERVE_LIMITS.bytes && sessions.length > 1) {
    const i = sessions.map((s) => s.phase === "finished" || s.phase === "stopped").lastIndexOf(true);
    sessions = sessions.filter((_, j) => j !== (i >= 0 ? i : sessions.length - 1));
    truncated = true;
    snapshot = { ...build(sessions), truncated: true };
  }
  snapshot.rev = createHash("sha256").update(JSON.stringify({ ...snapshot, at: undefined, rev: undefined })).digest("hex").slice(0, 16);
  memo = { key, at: now, snapshot };
  return snapshot;
}

/** Forget the memoized snapshot (tests, and after a session ends in this process). */
export function clearObservabilityMemo(): void { memo = undefined; }
