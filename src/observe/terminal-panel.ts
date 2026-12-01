// ============================================================================
// The terminal observability panel: a live block pinned below the streaming transcript
//
// Every write to the wrapped streams erases the panel, writes the transcript text, and draws the
// panel again below it, inside one synchronized-output frame. Lines are truncated to the terminal
// width, so the panel never wraps; it uses no alternate screen, so nothing is lost if the process
// dies, and its last frame stays on screen above the shell prompt. While the transcript holds a
// partial line (a prompt waiting for input) the panel stays hidden, so the cursor stays where the
// prompt expects it. Every string drawn is cleaned of control and bidi characters.
// ============================================================================

import { clean } from "../table/text.js";
import { visibleWidth, type TerminalOutput } from "../table/terminal.js";
import { costText, formatElapsed, formatMoney, formatPct, formatTokens, NO_PRICE } from "./format.js";
import type { ObsQuota, ObsRow, ObsSession, ObsTokens } from "./types.js";

/** What the CLI panel draws: the session it runs, plus account quota and missing prices when known. */
export interface PanelView {
  session: ObsSession;
  quotas?: ObsQuota[];
  missing?: Array<{ provider: string; model: string }>;
  hint?: string;
}

export interface PanelRenderOptions {
  width: number;
  maxRows: number;
  color?: boolean;
  now?: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** One line of plain text: no control characters, no line breaks. */
const plain = (text: string): string => clean(String(text ?? "")).replace(/[\r\n\t]+/g, " ");

/** `text` cut to at most `width` cells, with "…" when cut. */
export function fit(text: string, width: number): string {
  const t = plain(text);
  if (width <= 0) return "";
  if (visibleWidth(t) <= width) return t;
  let out = "";
  for (const { segment } of segmenter.segment(t)) {
    if (visibleWidth(out + segment) > width - 1) break;
    out += segment;
  }
  return out + "…";
}
const padEnd = (text: string, width: number): string => {
  const t = fit(text, width);
  return t + " ".repeat(Math.max(0, width - visibleWidth(t)));
};
const padStart = (text: string, width: number): string => {
  const t = fit(text, width);
  return " ".repeat(Math.max(0, width - visibleWidth(t))) + t;
};

const allTokens = (t: ObsTokens): number => t.input + t.cacheRead + t.cacheWrite + t.output;

/** `in 312.4k · cache 1.2M (79%) · write 9.8k · out 41.0k · reason 12.1k`. */
export function tokenLine(t: ObsTokens): string {
  const prompt = t.input + t.cacheRead + t.cacheWrite;
  const parts = [`in ${formatTokens(t.input)}`];
  if (t.cacheRead > 0) parts.push(`cache ${formatTokens(t.cacheRead)} (${formatPct(prompt > 0 ? (100 * t.cacheRead) / prompt : 0)})`);
  if (t.cacheWrite > 0) parts.push(`write ${formatTokens(t.cacheWrite)}`);
  parts.push(`out ${formatTokens(t.output)}`);
  if (t.reasoning) parts.push(`reason ${formatTokens(t.reasoning)}`);
  return parts.join(" · ");
}

/** The estimated share of each currency, as "(est. $0.0120)". */
function estimatedText(session: ObsSession): string {
  const by = session.totals.cost.byCurrency;
  const codes = Object.keys(by).filter((c) => (by[c].prov.estimated ?? 0) > 0);
  if (!codes.length) return "";
  const mixed = Object.keys(by).length > 1;
  return ` (est. ${codes.map((c) => formatMoney(by[c].prov.estimated ?? 0, c, mixed)).join(" + ")})`;
}

/** A row's money: its own currencies, `free` for a local model, `$ --` when nothing it used has a price. */
function rowCost(row: ObsRow): string {
  if (allTokens(row.tokens) === 0) return "-";
  const priced = Object.values(row.cost.byCurrency).some((m) => m.amount > 0);
  if (!priced) return row.cost.free ? "free" : row.cost.unpricedTokens > 0 || !Object.keys(row.cost.byCurrency).length ? NO_PRICE : formatMoney(0);
  return costText({ ...row.cost, unpricedTokens: 0 });
}

const ROW_ORDER: Record<ObsRow["state"], number> = { working: 0, idle: 1, done: 2, stopped: 3, failed: 4 };

/** The panel's lines for one session, at most `maxRows`, each at most `width` cells. */
export function renderPanelLines(view: PanelView, o: PanelRenderOptions): string[] {
  const width = Math.max(20, Math.floor(o.width));
  const now = o.now ?? Date.now();
  const paint = (code: string, text: string) => (o.color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const s = view.session;
  const started = Date.parse(s.startedAt);
  const ended = s.endedAt ? Date.parse(s.endedAt) : NaN;
  const elapsed = Number.isFinite(started) ? (Number.isFinite(ended) ? ended : now) - started : 0;
  const phase = s.phase === "running" ? "" : ` · ${s.phase}`;
  const head = `─ Roundtable · ${plain(s.kind)}${s.step ? ` · ${plain(s.step)}` : ""} · ${formatElapsed(elapsed)}${phase} `;
  const lines: string[] = [paint("36", fit(head, width) + "─".repeat(Math.max(0, width - visibleWidth(fit(head, width)))))];

  let money = ` Cost  ${s.totals.cost.text}${estimatedText(s)}`;
  if (s.cap) money += `   cap ${formatMoney(s.cap.maxUsd)} · ${formatPct(s.cap.maxUsd > 0 ? (100 * s.cap.spentUsd) / s.cap.maxUsd : 0)}${s.cap.reached ? " reached" : ""}`;
  if (s.budget) money += `   budget ${formatMoney(s.budget.usd)} · ${formatPct(s.budget.usd > 0 ? (100 * s.budget.spentUsd) / s.budget.usd : 0)}`;
  lines.push(paint("1", fit(money, width)));
  lines.push(fit(` Tokens ${tokenLine(s.totals.tokens)}`, width));

  // Columns: agent, model, tokens, cost, context, then what it is doing where the width allows.
  const tokW = 7, costW = 11, ctxW = 4;
  const wide = width >= 100;
  const agentW = wide ? 16 : width >= 70 ? 12 : 8;
  const modelW = wide ? 22 : width >= 70 ? 16 : 10;
  const nowW = Math.max(0, width - (1 + agentW + 1 + modelW + 1 + tokW + 1 + costW + 1 + ctxW + 2));
  const row = (a: string, m: string, t: string, c: string, x: string, n: string) =>
    ` ${padEnd(a, agentW)} ${padEnd(m, modelW)} ${padStart(t, tokW)} ${padEnd(c, costW)} ${padStart(x, ctxW)}${nowW >= 6 ? `  ${fit(n, nowW)}` : ""}`;
  const rows = [...s.rows].sort((a, b) => (a.local ? 1 : 0) - (b.local ? 1 : 0) || ROW_ORDER[a.state] - ROW_ORDER[b.state]);

  const footer: string[] = [];
  const quotas = (view.quotas ?? []).filter((q) => q.window !== "spend_limit" || q.pct > 0);
  if (quotas.length) {
    const pct = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
    const label = (q: ObsQuota) => `${q.window === "five_hour" ? "5h" : q.window === "seven_day" ? "7d" : "spend"} ${pct(q.pct)}${q.sinceStart ? ` (+${pct(q.sinceStart)})` : ""}${q.stale ? " stale" : ""}`;
    footer.push(paint("2", fit(` Quota  ${quotas.map(label).join(" · ")}  (Claude account)`, width)));
  }
  const missing = view.missing ?? [];
  if (missing.length) footer.push(paint("33", fit(` ${NO_PRICE} no price for ${missing.slice(0, 2).map((m) => plain(m.model)).join(", ")}${missing.length > 2 ? ` +${missing.length - 2}` : ""}${view.hint ? ` · ${plain(view.hint)}` : ""}`, width)));

  const room = Math.max(1, o.maxRows - lines.length - 1 - footer.length);
  const shown = rows.length > room ? rows.slice(0, Math.max(0, room - 1)) : rows;
  lines.push(paint("2", row("Agent", "Model", "Tokens", "Cost", "Ctx", "Now")));
  for (const r of shown) {
    const ctx = r.context ? formatPct(r.context.pct) : "-";
    const doing = r.state === "working" ? (r.current ?? "working") : r.state;
    lines.push(row(r.label, r.model ?? r.provider ?? "", formatTokens(allTokens(r.tokens)), rowCost(r), ctx, doing));
  }
  if (shown.length < rows.length) lines.push(paint("2", fit(` +${rows.length - shown.length} more agents`, width)));
  return [...lines, ...footer].slice(0, Math.max(1, o.maxRows)).map((line) => fitPainted(line, width));
}

/** A one-shot summary for a non-terminal output: the same lines, without colour or live redraw. */
export function panelSummary(view: PanelView, width = 100): string {
  return renderPanelLines(view, { width, maxRows: 40, color: false }).join("\n") + "\n";
}

// ---------------------------------------------------------------------------
// Pinned drawing
// ---------------------------------------------------------------------------

export interface PanelStream extends TerminalOutput {
  rows?: number;
  on?(event: "resize", fn: () => void): unknown;
  off?(event: "resize", fn: () => void): unknown;
}

export interface StickyPanelOptions {
  stdout: PanelStream;
  /** Shares the terminal with stdout when both are TTYs; then its text is drawn through stdout's frame. */
  stderr?: PanelStream;
  /** The panel's lines for a width and a row budget. */
  render: (width: number, maxRows: number) => string[];
  intervalMs?: number;
}

export interface StickyPanel {
  stdout: TerminalOutput;
  stderr: TerminalOutput;
  /** Draw the latest data now. */
  redraw(): void;
  /** Draw a last frame, leave it on screen, and pass later writes straight through. */
  finalize(): void;
}

const BSU = "\x1b[?2026h";
const ESU = "\x1b[?2026l";

/** Should a table command draw the live panel? `auto`: a TTY that is not dumb, outside CI, without --json. */
export function panelWanted(flag: string | undefined, stdout: { isTTY?: boolean }, env: NodeJS.ProcessEnv, json: boolean): boolean {
  if (json || flag === "off") return false;
  if (flag === "on") return !!stdout.isTTY;
  return !!stdout.isTTY && env.TERM !== "dumb" && !env.CI;
}

export function createStickyPanel(o: StickyPanelOptions): StickyPanel {
  const out = o.stdout;
  const err = o.stderr;
  const shared = !!err?.isTTY && !!out.isTTY;
  // A terminal that reports no width (0, as some pseudo-terminals do) is taken as 80 columns.
  const cols = () => Math.max(20, out.columns || 80);
  const maxRows = () => Math.max(6, Math.min(14, Math.floor((out.rows || 24) * 0.4)));
  let drawn: string[] = [];
  let atLineStart = true;
  let finished = false;

  /** Rows the drawn panel occupies at the current width (lines were cut to the width they were drawn at). */
  const drawnRows = () => drawn.reduce((n, line) => n + Math.max(1, Math.ceil(visibleWidth(line) / cols())), 0);
  const erase = (): string => {
    if (!drawn.length) return "";
    const up = drawnRows() - 1;
    drawn = [];
    return `\r${up > 0 ? `\x1b[${up}F` : ""}\x1b[J`;
  };
  const draw = (): string => {
    if (finished && drawn.length) return "";
    let lines: string[];
    try {
      lines = o.render(cols() - 1, maxRows()).map((line) => fitPainted(line, cols() - 1));
    } catch {
      lines = [];
    }
    drawn = lines;
    return lines.join("\n");
  };
  const frame = (text: string): void => { out.write(BSU + text + ESU); };

  const emit = (chunk: string, to: TerminalOutput): void => {
    if (finished) { to.write(chunk); return; }
    const text = String(chunk);
    if (!text) return;
    // Text for a stream that is not this terminal (stderr redirected to a file) leaves the screen as it is.
    if (to !== out && !shared) { to.write(text); return; }
    const before = erase();
    atLineStart = text.endsWith("\n") || (atLineStart && text === "");
    frame(before + text + (atLineStart ? draw() : ""));
  };

  const tick = setInterval(() => { if (!finished && atLineStart) frame(erase() + draw()); }, o.intervalMs ?? 1000);
  tick.unref?.();
  const onResize = () => { if (!finished && atLineStart) frame(erase() + draw()); };
  out.on?.("resize", onResize);
  const onExit = () => panel.finalize();
  process.once("exit", onExit);

  const panel: StickyPanel = {
    stdout: { isTTY: out.isTTY, columns: out.columns, write: (text: string) => emit(text, out) },
    stderr: err ? { isTTY: err.isTTY, columns: err.columns, write: (text: string) => emit(text, err) } : { write: (text: string) => emit(text, out) },
    redraw: () => { if (!finished && atLineStart) frame(erase() + draw()); },
    finalize: () => {
      if (finished) return;
      clearInterval(tick);
      out.off?.("resize", onResize);
      process.removeListener("exit", onExit);
      frame((atLineStart ? erase() : "\n") + draw() + "\n");
      finished = true;
    },
  };
  return panel;
}

/** Cut a line that may carry SGR colour codes to `width` cells, keeping the codes and closing them. */
function fitPainted(line: string, width: number): string {
  const sgr = /\x1b\[[0-9;]*m/g;
  if (visibleWidth(line.replace(sgr, "")) <= width) return line;
  const bare = line.replace(sgr, "");
  const head = line.match(/^(\x1b\[[0-9;]*m)/)?.[1] ?? "";
  return head ? `${head}${fit(bare, width)}\x1b[0m` : fit(bare, width);
}

export { costText };
