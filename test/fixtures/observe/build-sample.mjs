// Builds test/fixtures/observe/snapshot.json: a realistic ObservabilitySnapshot for UI work and tests.
// Run after `npm run build`: node test/fixtures/observe/build-sample.mjs
import { writeFileSync } from "node:fs";
import { costText } from "../../../dist/observe/format.js";

const tok = (input, cacheRead, cacheWrite, output, reasoning, prov = "measured") => {
  const total = input + cacheRead + cacheWrite + output;
  return { input, cacheRead, cacheWrite, output, ...(reasoning !== undefined && { reasoning }), prov: { [prov]: total } };
};
const cost = (byCurrency, unpricedTokens = 0, extra = {}) => {
  const c = { byCurrency: Object.fromEntries(Object.entries(byCurrency).map(([cur, amount]) => [cur, { amount, prov: { measured: amount } }])), unpricedTokens, ...extra };
  return { ...c, text: costText(c) };
};
const now = Date.parse("2026-12-01T18:30:00.000Z");
const ago = (s) => new Date(now - s * 1000).toISOString();

const duelRows = [
  { key: "A:designer", label: "designer", role: "seat", provider: "anthropic", model: "claude-opus-5-5", state: "working", current: "R1b stage 2/4 Screens", currentSince: ago(18), tokens: tok(42_100, 168_400, 9_800, 21_000, undefined), cost: cost({ USD: 0.231 }, 0, { cacheSavings: { USD: 0.7578 } }), calls: 6, modelMs: 61_000, context: { used: 220_300, window: 1_000_000, pct: 22 }, lastAt: ago(18) },
  { key: "B:skeptic", label: "skeptic", role: "seat", provider: "openai_compatible", model: "deepseek-v4", state: "idle", current: "R1b stage 2/4 Screens", tokens: tok(61_000, 22_000, 0, 21_200, 12_100), cost: cost({ USD: 0.1162 }), calls: 5, modelMs: 48_200, context: { used: 83_000, window: 128_000, pct: 64.8 }, lastAt: ago(40) },
  { key: "B:builder", label: "builder", role: "seat", provider: "openai_compatible", model: "mistral-large-eu", state: "idle", tokens: tok(18_400, 0, 0, 9_100, undefined), cost: cost({ EUR: 0.0451 }), calls: 3, modelMs: 21_000, lastAt: ago(55) },
  { key: "judge:cfo", label: "cfo", role: "seat", provider: "together", model: "Qwen/Qwen3-235B", state: "idle", tokens: tok(12_000, 0, 0, 3_100, 1_900, "estimated"), cost: cost({}, 15_100), calls: 1, modelMs: 9_400, lastAt: ago(300) },
  { key: "A:local", label: "planner", role: "seat", provider: "ollama", model: "qwen3:14b", local: true, state: "idle", tokens: tok(5_200, 0, 0, 900, undefined), cost: cost({}, 0, { free: true }), calls: 2, modelMs: 30_000, lastAt: ago(120) },
];
const runRows = [
  { key: "runner", label: "runner", role: "runner", state: "working", tokens: tok(0, 0, 0, 0), cost: cost({}), calls: 0, lastAt: ago(2) },
  { key: "[lead]", label: "orchestrator", role: "orchestrator", provider: "anthropic", model: "claude-sonnet-5-5", state: "idle", tokens: tok(9_000, 40_000, 2_000, 3_000), cost: cost({ USD: 0.0571 }), calls: 4, lastAt: ago(600) },
  { key: "w-api", label: "worker api", role: "worker", provider: "claude-code", model: "claude-sonnet-5-5", subscription: true, state: "working", current: "task api", currentSince: ago(420), tokens: tok(31_000, 410_000, 22_000, 18_400), cost: cost({ USD: 0.6123 }), calls: 1, lastAt: ago(5) },
  { key: "w-nav", label: "worker nav", role: "worker", provider: "codex", model: "gpt-5.6-codex", subscription: true, state: "done", tokens: tok(22_000, 180_000, 0, 14_000, 6_200, "reported"), cost: cost({ USD: 0.2011 }), calls: 1, lastAt: ago(900) },
];
const tasks = [
  { id: "api", title: "Add the pocket planner API", state: "running", agent: "w-api", startedAt: ago(420), tokens: runRows[2].tokens, cost: runRows[2].cost, commands: { count: 7, failed: 1, ms: 41_000, running: 1 } },
  { id: "nav", title: "Build the weekly nav bar", state: "merged", agent: "w-nav", startedAt: ago(1500), finishedAt: ago(900), tokens: runRows[3].tokens, cost: runRows[3].cost, commands: { count: 4, failed: 0, ms: 12_000, running: 0 } },
];
const sum = (rows) => {
  const t = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, prov: {} };
  const by = {};
  let unpriced = 0;
  for (const r of rows) {
    for (const k of ["input", "cacheRead", "cacheWrite", "output"]) t[k] += r.tokens[k];
    t.reasoning += r.tokens.reasoning ?? 0;
    for (const [p, n] of Object.entries(r.tokens.prov)) t.prov[p] = (t.prov[p] ?? 0) + n;
    for (const [cur, m] of Object.entries(r.cost.byCurrency)) by[cur] = (by[cur] ?? 0) + m.amount;
    unpriced += r.cost.unpricedTokens;
  }
  return { tokens: t, cost: cost(Object.fromEntries(Object.entries(by).map(([c, a]) => [c, Math.round(a * 1e6) / 1e6])), unpriced) };
};
const duel = { id: "duel-pocket", kind: "duel", title: "A coin game against a pocket planner", origin: "self", server: "srv-sample", phase: "running", startedAt: ago(134), step: "R1b stage 2/4", cap: { maxUsd: 2, spentUsd: 0.4202, reached: false }, rows: duelRows, totals: sum(duelRows) };
const run = { id: "exe-0000000000000001", kind: "heads-down", origin: "other", phase: "running", startedAt: ago(1800), budget: { usd: 20, spentUsd: 0.8705 }, rows: runRows, tasks, totals: sum(runRows) };
const all = [...duelRows, ...runRows];
const rollup = (key, label, rows) => ({ key, label, ...sum(rows), calls: rows.reduce((n, r) => n + r.calls, 0) });
const byModel = [...new Set(all.filter((r) => r.model).map((r) => r.model))].map((m) => rollup(m, m, all.filter((r) => r.model === m)));
const byProvider = [...new Set(all.filter((r) => r.provider).map((r) => r.provider))].map((p) => rollup(p, p, all.filter((r) => r.provider === p)));
const snapshot = {
  v: 1, rev: "sample0000000001", at: new Date(now).toISOString(), scope: "machine", self: { server: "srv-sample" }, live: 2,
  sessions: [duel, run],
  rollups: {
    byAgent: all.filter((r) => r.role !== "runner").map((r) => rollup(r.key, r.label, [r])),
    byTask: [...tasks.map((t) => ({ key: t.id, label: t.title, tokens: t.tokens, cost: t.cost, calls: 1 })), rollup("R1b", "duel R1b stage 2/4", duelRows.slice(0, 3))],
    byModel, byProvider,
    local: rollup("local", "local models", all.filter((r) => r.local)),
  },
  totals: sum(all),
  host: { model: "Opus 5.5", costUsd: 3.81, context: { pct: 41, window: 1_000_000 }, at: ago(4), stale: false },
  quotas: [
    { source: "claude-code", window: "five_hour", pct: 23.5, resetsAt: new Date(now + 2.1 * 3600_000).toISOString(), at: ago(4), stale: false, sinceStart: 6.5 },
    { source: "claude-code", window: "seven_day", pct: 61, resetsAt: new Date(now + 3.2 * 86400_000).toISOString(), at: ago(4), stale: false, sinceStart: 1 },
  ],
  pricing: { missing: [{ provider: "together", model: "Qwen/Qwen3-235B" }], hint: "roundtable pricing set Qwen/Qwen3-235B --provider together --input <per-1M> --output <per-1M>" },
};
writeFileSync(new URL("./snapshot.json", import.meta.url), JSON.stringify(snapshot, null, 2) + "\n");
console.log("wrote snapshot.json:", JSON.stringify(snapshot).length, "bytes; totals:", snapshot.totals.cost.text);
