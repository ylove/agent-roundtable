// ============================================================================
// The terminal panel's model for one table command: the session it runs, refreshed every second
//
// It learns the session id and seats from the start event, reads the session's figures from the
// collector (the ledger this process writes to), and marks the agents whose calls are in flight
// in this process as working. It never holds message text.
// ============================================================================

import { clean } from "../table/text.js";
import type { Seat, TableEvent, TableObserver } from "../table/events.js";
import { inflightCalls } from "../usage/session-scope.js";
import { clearObservabilityMemo, collectObservability } from "./collect.js";
import { costText } from "./format.js";
import type { PanelView } from "./terminal-panel.js";
import type { ObsCost, ObsMoney, ObsRow, ObsSession, ObsSessionKind, ObsTokens } from "./types.js";

const label = (s: string): string => clean(String(s ?? "")).slice(0, 64);
const zeroTokens = (): ObsTokens => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, prov: {} });
const KIND: Record<string, ObsSessionKind> = { duel: "duel", casting: "casting", meeting: "meeting", debate: "debate", waffle: "waffle" };

export interface CliPanelModel {
  /** Feed every table event to it (fan it out beside the terminal observer). */
  observer: TableObserver;
  /** Read the latest figures; call every second, and with `fresh` before the last frame. */
  refresh(fresh?: boolean): Promise<void>;
  /** What the panel draws now. */
  view(): PanelView;
}

export function createCliPanelModel(o: { home?: string; now?: () => number } = {}): CliPanelModel {
  const now = o.now ?? Date.now;
  let id: string | undefined;
  let kind: ObsSessionKind = "chat";
  let startedAt = new Date(now()).toISOString();
  let seats: Seat[] = [];
  let step: string | undefined;
  let ended = false;
  let aborted = false;
  let latest: { session?: ObsSession; view: Omit<PanelView, "session"> } = { view: {} };
  // The session's own usage events: the figures when the ledger has none (a replay or dry run).
  let usage: Extract<TableEvent, { type: "usage" }> | undefined;

  /** Money in USD from a usage event, with unpriced tokens beside it. */
  const usdCost = (usd: number, unpriced: number): ObsCost => {
    const byCurrency: Record<string, ObsMoney> = usd > 0 ? { USD: { amount: usd, prov: { estimated: usd } } } : {};
    const c = { byCurrency, unpricedTokens: unpriced };
    return { ...c, text: costText(c) };
  };
  const placeholder = (): ObsSession => {
    const seen = new Map((usage?.perSeat ?? []).map((p) => [p.seatId, p]));
    const rows = seats.map((s): ObsRow => {
      const p = seen.get(s.id) ?? seen.get(s.name);
      const tokens = { ...zeroTokens(), input: p?.inputTokens ?? 0, output: p?.outputTokens ?? 0 };
      if (p) tokens.prov = { [p.estimated ? "estimated" : "measured"]: tokens.input + tokens.output };
      return { key: label(s.name), label: label(s.name), role: "seat", ...(s.provider && { provider: label(s.provider) }), ...(s.model && { model: label(s.model) }), ...(s.provider === "ollama" && { local: true as const }), state: "idle", tokens, cost: usdCost(p?.costUsd ?? 0, p?.unpricedTokens ?? 0), calls: p ? 1 : 0 };
    });
    const totals = zeroTokens();
    for (const r of rows) { totals.input += r.tokens.input; totals.output += r.tokens.output; }
    return {
      id: id ?? "starting", kind, origin: "self", phase: ended ? (aborted ? "stopped" : "finished") : "running", startedAt,
      ...(usage?.capUsd !== undefined && { cap: { maxUsd: usage.capUsd, spentUsd: usage.spentUsd ?? 0, reached: !!usage.capReached } }),
      rows, totals: { tokens: totals, cost: usdCost(usage?.totalCostUsd ?? 0, usage?.totalUnpricedTokens ?? 0) },
    };
  };

  return {
    observer: { onEvent(event: TableEvent) {
      if (event.type === "start") {
        id = event.id;
        kind = KIND[event.mode as string] ?? "chat";
        // Time runs from when this command saw the session start: a replay or resumed duel carries an older start.
        startedAt = new Date(now()).toISOString();
        seats = event.seats ?? [];
      } else if (event.type === "stage") step = `stage ${event.stage}/${event.of} ${label(event.name)}`;
      else if (event.type === "turn" && "round" in event && typeof event.round === "string") step = label(event.round);
      else if (event.type === "usage") usage = event;
      else if (event.type === "end") { ended = true; aborted = !!event.aborted; }
    } },
    async refresh(fresh = false) {
      if (!id) return;
      // The last frame must include the last call, never a snapshot memoized just before it.
      if (fresh) clearObservabilityMemo();
      try {
        const snap = await collectObservability({ scope: "session", sessionId: id, ...(o.home && { home: o.home }), now: now() });
        latest = { session: snap.sessions[0], view: { quotas: snap.quotas, missing: snap.pricing.missing, ...(snap.pricing.hint && { hint: snap.pricing.hint }) } };
      } catch { /* Keep the last figures. */ }
    },
    view(): PanelView {
      const base = latest.session ?? placeholder();
      const rows = [...base.rows];
      // Seats that have not called yet still get a row.
      for (const s of seats) if (!rows.some((r) => r.key === label(s.name))) rows.push(...placeholder().rows.filter((r) => r.key === label(s.name)));
      const working = new Map(inflightCalls().filter((c) => c.session === id).map((c) => [label(c.agent), c]));
      const session: ObsSession = {
        ...base,
        startedAt,
        kind: base.kind === "chat" ? kind : base.kind,
        phase: ended ? (aborted ? "stopped" : "finished") : "running",
        ...(ended && { endedAt: base.endedAt ?? new Date(now()).toISOString() }),
        ...((step ?? base.step) && { step: step ?? base.step }),
        rows: rows.map((r) => {
          const w = working.get(r.key);
          if (w) return { ...r, state: "working", ...(w.step && { current: label(w.step) }), currentSince: w.since };
          return { ...r, state: ended ? (aborted ? "stopped" : "done") : r.state === "working" ? "idle" : r.state };
        }),
      };
      return { session, ...latest.view };
    },
  };
}

/** What a table command needs to show the panel: wrapped streams, an observer wrapper, and a finish step. */
export interface CliPanel {
  output: import("../table/terminal.js").TerminalOutput;
  error: import("../table/terminal.js").TerminalOutput;
  /** The command's observer, fanned out to the panel model; the panel stops at the session's end. */
  wrap(observer: TableObserver): TableObserver;
  /** After the run: the last frame stays (or, for `--panel on` off a terminal, a summary prints). */
  finish(): Promise<void>;
}

/**
 * Set up the observability panel for a table command. `flag` is `--panel` (auto, on or off): auto draws
 * it on a terminal outside CI and without --json; on also prints a summary when the output is not one.
 */
export async function attachCliPanel(o: { output: import("../table/terminal.js").TerminalOutput; error: import("../table/terminal.js").TerminalOutput; flag?: string; json: boolean; env?: NodeJS.ProcessEnv }): Promise<CliPanel> {
  const { createStickyPanel, panelSummary, panelWanted, renderPanelLines } = await import("./terminal-panel.js");
  const env = o.env ?? process.env;
  const live = panelWanted(o.flag, o.output, env, o.json);
  const summary = !live && o.flag === "on" && !o.json;
  if (!live && !summary) return { output: o.output, error: o.error, wrap: (observer) => observer, finish: async () => {} };
  const model = createCliPanelModel();
  const pinned = live ? createStickyPanel({ stdout: o.output as import("./terminal-panel.js").PanelStream, stderr: o.error as import("./terminal-panel.js").PanelStream, render: (width, rows) => renderPanelLines(model.view(), { width, maxRows: rows, color: env.NO_COLOR === undefined }) }) : undefined;
  const refresher = pinned ? setInterval(() => { void model.refresh().then(() => pinned.redraw()); }, 1000) : undefined;
  refresher?.unref?.();
  let finished = false;
  const stop = async () => {
    if (finished) return;
    finished = true;
    if (refresher) clearInterval(refresher);
    await model.refresh(true);
    pinned?.finalize();
  };
  const { fanout } = await import("../table/events.js");
  return {
    output: pinned?.stdout ?? o.output,
    error: pinned?.stderr ?? o.error,
    wrap: (observer) => {
      const fanned = fanout(observer, model.observer);
      return { async onEvent(event) { await fanned.onEvent(event); if (event.type === "end") await stop(); } };
    },
    finish: async () => {
      await stop();
      if (summary) o.output.write(panelSummary(model.view(), Math.max(60, Math.min(120, o.output.columns ?? 100))));
    },
  };
}
