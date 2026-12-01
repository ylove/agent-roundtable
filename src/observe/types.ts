// ============================================================================
// The observability snapshot: one bounded, redacted model of live work, read by every panel
//
// The terminal panel, the web sidebars and the Claude Code pane all draw an ObservabilitySnapshot,
// so they never disagree. It holds counts, money, names and states only: never message text,
// prompts, diffs, command output, file paths or capability URLs. Every string is cleaned (no
// control or bidi characters), scrubbed and capped. No key is named `token` or `*_token`
// (singular): scrubDeep masks those values.
// ============================================================================

/** Where a figure came from: counted by whoever did the work, told to us, or worked out by us. */
export type Prov = "measured" | "reported" | "estimated";

/** Tokens by class. `input` is new (uncached) input; `reasoning` is the part of `output` spent thinking. */
export interface ObsTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** A subset of `output`, never added to totals. Absent when the provider does not report it. */
  reasoning?: number;
  /** All tokens (input + cacheRead + cacheWrite + output) by provenance. */
  prov: Partial<Record<Prov, number>>;
}

/** An amount in one currency, split by provenance. */
export interface ObsMoney {
  amount: number;
  prov: Partial<Record<Prov, number>>;
}

/**
 * Money in each currency it was priced in (ISO 4217 codes; most providers price in USD), never
 * converted. Tokens of models with no known price are counted in `unpricedTokens` instead.
 */
export interface ObsCost {
  byCurrency: Record<string, ObsMoney>;
  unpricedTokens: number;
  /** Every token was on a local model with a known price of zero. */
  free?: true;
  /** What cache reads saved against new input, per currency, where both rates are known. */
  cacheSavings?: Record<string, number>;
  /** Preformatted for display: "$0.4182", "US$1.2346 + €0.4512", "$ --" (format.ts). */
  text: string;
}

export interface ObsTotals {
  tokens: ObsTokens;
  cost: ObsCost;
}

export type ObsRole = "seat" | "worker" | "orchestrator" | "runner" | "host" | "command";
export type ObsState = "working" | "idle" | "done" | "stopped" | "failed";

/** What one agent used of one model. */
export interface ObsModelUse {
  provider?: string;
  model: string;
  tokens: ObsTokens;
  cost: ObsCost;
  calls: number;
}

/** One agent (or the runner, the host, or a task's shell commands) and what it has used. */
export interface ObsRow {
  /** Stable within the session: the seat, worker or bucket id. */
  key: string;
  label: string;
  role: ObsRole;
  provider?: string;
  model?: string;
  /** A local model (Ollama, a free OpenAI-compatible endpoint): shown separately from paid usage. */
  local?: true;
  /** Billed to a subscription (Claude Code, Codex) rather than per token. */
  subscription?: true;
  state: ObsState;
  /** What it is working on now: a round, stage, task or turn label, never message text. */
  current?: string;
  currentSince?: string;
  tokens: ObsTokens;
  cost: ObsCost;
  calls: number;
  /** Time spent waiting for the model, summed over calls. */
  modelMs?: number;
  /** The last call's prompt size against the model's context window, where both are known. */
  context?: { used: number; window: number; pct: number };
  lastAt?: string;
  /** Its use by model, when it used more than one (at most 8, costliest first); model rollups count these. */
  models?: ObsModelUse[];
}

/** Shell commands a heads-down task ran in its sandbox, kept apart from its agents. */
export interface ObsCommands {
  count: number;
  failed: number;
  ms: number;
  running: number;
}

/** A unit of work: a heads-down task, or a step (round, stage) of a session at the table. */
export interface ObsTask {
  id: string;
  title: string;
  state: string;
  agent?: string;
  startedAt?: string;
  finishedAt?: string;
  tokens: ObsTokens;
  cost: ObsCost;
  commands?: ObsCommands;
}

export type ObsSessionKind =
  | "meeting" | "local-meeting" | "collaboration" | "debate" | "waffle" | "duel" | "casting"
  | "ultraplan" | "workshop" | "chat" | "heads-down";

export type ObsPhase = "running" | "waiting" | "finished" | "stopped";

export interface ObsSession {
  id: string;
  kind: ObsSessionKind;
  /** Set only when the reader is the process running the session; never persisted. */
  title?: string;
  /** `self`: run by the process answering; `other`: another server, runner or terminal. */
  origin: "self" | "other";
  server?: string;
  phase: ObsPhase;
  startedAt: string;
  endedAt?: string;
  /** The current round, stage or turn label. */
  step?: string;
  /** Session spend cap (USD; other currencies count at a conservative USD estimate). */
  cap?: { maxUsd: number; spentUsd: number; reached: boolean };
  /** Heads-down budget (USD). */
  budget?: { usd: number; spentUsd: number };
  rows: ObsRow[];
  tasks?: ObsTask[];
  totals: ObsTotals;
}

export interface ObsRollup {
  key: string;
  label: string;
  tokens: ObsTokens;
  cost: ObsCost;
  calls: number;
}

/** A subscription usage window of the host (Claude Code). Percentages are account-wide. */
export interface ObsQuota {
  source: "claude-code";
  window: "five_hour" | "seven_day" | "spend_limit";
  /** 0-100 (past 100 on an exceeded spend limit). */
  pct: number;
  resetsAt?: string;
  /** When the reading was taken. */
  at: string;
  /** Older than the staleness limit: shown dimmed with its age, never blanked. */
  stale: boolean;
  /** Points used since the first reading of this session, account-wide (not per process). */
  sinceStart?: number;
}

export interface ObsHost {
  model?: string;
  /** The host's own session cost estimate (USD), kept out of the totals. */
  costUsd?: number;
  context?: { pct: number; window?: number };
  at: string;
  stale: boolean;
}

export interface ObservabilitySnapshot {
  v: 1;
  /** Changes whenever any figure changes; a reader passing it back as `since` gets `unchanged`. */
  rev: string;
  at: string;
  scope: "session" | "server" | "machine";
  self?: { server: string };
  /** Sessions with phase running or waiting. */
  live: number;
  sessions: ObsSession[];
  rollups: {
    byAgent: ObsRollup[];
    byTask: ObsRollup[];
    byModel: ObsRollup[];
    byProvider: ObsRollup[];
    /** Local models, listed separately from paid usage. */
    local: ObsRollup;
  };
  totals: ObsTotals;
  host?: ObsHost;
  quotas: ObsQuota[];
  /** Models used without a known price, and the command that sets one. */
  pricing: { missing: Array<{ provider: string; model: string }>; hint?: string };
  /** Some sessions, rows or tasks were left out to stay within OBSERVE_LIMITS. */
  truncated?: true;
}

/** Bounds on a snapshot, so a reader never pays for an unbounded history. */
export const OBSERVE_LIMITS = {
  sessions: 20,
  rows: 32,
  tasks: 50,
  rollups: 50,
  missingPrices: 20,
  /** Code points per string. */
  text: 200,
  /** Serialized size; beyond it the oldest finished sessions are dropped and `truncated` is set. */
  bytes: 128 * 1024,
} as const;
