// ============================================================================
// The Roundtable pane's pure logic: which tool calls open and close it, and a tab row that fits
//
// No engine calls here, so the pane module and Node tests share it. Nothing in this file reads
// message text: it looks only at tool names and the ids in a tool's result.
// ============================================================================

/** Tools that start a session the pane follows. */
export const START_TOOLS = ["start_meeting", "start_local_meeting", "start_collaboration", "start_duel", "casting_call", "start_ultraplan", "execute"];
/** Tools that continue a followed session (they count as work in flight). */
export const STEP_TOOLS = ["say", "say_local", "continue_collaboration", "nudge_collaboration", "submit_plan"];
/** Tools that end a session: the session is finished once one returns. */
export const END_TOOLS = ["end_meeting", "end_local_meeting", "end_collaboration", "end_ultraplan"];

const KNOWN = new Set([...START_TOOLS, ...STEP_TOOLS, ...END_TOOLS]);

/**
 * The Roundtable tool a call names, or undefined: `mcp__roundtable__start_duel`,
 * `mcp__plugin_agent-roundtable_roundtable__start_duel`. The server part must name roundtable.
 */
export function roundtableTool(name) {
  const n = String(name ?? "");
  const cut = n.lastIndexOf("__");
  if (!n.startsWith("mcp__") || cut <= 5) return undefined;
  const server = n.slice(5, cut), tool = n.slice(cut + 2);
  if (!/roundtable/i.test(server) || !KNOWN.has(tool)) return undefined;
  return { server, tool, kind: START_TOOLS.includes(tool) ? "start" : END_TOOLS.includes(tool) ? "end" : "step" };
}

const B32 = "[0-9a-hjkmnp-tv-z]";
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ID_RE = new RegExp(`\\b(?:(?:meeting|local|collab|ultraplan)-${B32}{8}|exe-${B32}{16}|duel-${UUID}|cast-${UUID})\\b`, "g");

/** Session ids in a tool result's text, at most 8. */
export function sessionIds(text) {
  return [...new Set(String(text ?? "").slice(0, 200_000).match(ID_RE) ?? [])].slice(0, 8);
}

/**
 * The pane's watch: work in flight, the sessions it follows, and how the pane was opened.
 * @returns {{ inflight: number, watched: Map<string, { finished: boolean, missing: number, seen: boolean }>, openedBy: "auto" | "person" | undefined, dismissed: Set<string>, lastChange: number }}
 */
export function newWatch() {
  return { inflight: 0, watched: new Map(), openedBy: undefined, dismissed: new Set(), lastChange: 0 };
}

/** A Roundtable tool call is starting. Returns whether the pane should open on its own for it. */
export function toolStarted(w, call, now, autoOpen = true) {
  w.inflight += 1;
  w.lastChange = now;
  return call.kind === "start" && autoOpen && w.openedBy !== "person";
}

/** A Roundtable tool call returned: learn its session ids, and mark them finished on an end tool or a one-call session. */
export function toolFinished(w, call, resultText, now) {
  w.inflight = Math.max(0, w.inflight - 1);
  w.lastChange = now;
  for (const id of sessionIds(resultText)) {
    const entry = w.watched.get(id) ?? { finished: false, missing: 0, seen: false };
    // A duel or casting call runs whole inside its tool call; an end tool ends the session it names.
    if (call.kind === "end" || ((call.tool === "start_duel" || call.tool === "casting_call") && /^(?:duel|cast)-/.test(id))) entry.finished = true;
    w.watched.set(id, entry);
  }
  if (w.watched.size > 32) for (const id of [...w.watched.keys()].slice(0, w.watched.size - 32)) w.watched.delete(id);
}

/** A snapshot arrived: sessions it shows finished or stopped are done; one missing for two polls after being seen is done too. */
export function snapshotSeen(w, snapshot, now) {
  const sessions = new Map((snapshot?.sessions ?? []).map((s) => [s.id, s]));
  for (const [id, entry] of w.watched) {
    if (entry.finished) continue;
    const s = sessions.get(id);
    if (s) {
      entry.seen = true;
      entry.missing = 0;
      if (s.phase === "finished" || s.phase === "stopped") { entry.finished = true; w.lastChange = now; }
    } else if (++entry.missing >= 2 && (entry.seen || entry.missing >= 5)) {
      entry.finished = true;
      w.lastChange = now;
    }
  }
}

/** Nothing is in flight and every followed session has ended (a start that failed leaves none to follow). */
export function allDone(w) {
  return w.inflight === 0 && [...w.watched.values()].every((e) => e.finished);
}

/** Close the pane now? Only one the pane opened by itself, once all is done and the linger has passed. */
export function shouldAutoClose(w, paneOpen, now, lingerMs) {
  return paneOpen && w.openedBy === "auto" && allDone(w) && now - w.lastChange >= lingerMs;
}

/** The person closed the pane: it stays closed for the sessions it was following. */
export function personClosed(w) {
  for (const id of w.watched.keys()) w.dismissed.add(id);
  w.openedBy = undefined;
}

/** Should a start call reopen a pane the person closed? Only for a session that is new to the pane. */
export function reopenAllowed(w, resultText) {
  const ids = sessionIds(resultText);
  return ids.length === 0 || ids.some((id) => !w.dismissed.has(id));
}

/** The band above the prompt shows while the pane is closed and a session is live or ran in this conversation. */
export function bandVisible(w, paneOpen, live) {
  return !paneOpen && (live > 0 || w.watched.size > 0 || w.inflight > 0);
}

// ---------------------------------------------------------------------------
// Tabs that never wrap
// ---------------------------------------------------------------------------

export const TABS = [
  { id: "live", full: "Live", short: "Live", initial: "L" },
  { id: "agents", full: "Agents", short: "Agt", initial: "A" },
  { id: "tasks", full: "Tasks", short: "Tsk", initial: "T" },
  { id: "models", full: "Models", short: "Mdl", initial: "M" },
  { id: "quota", full: "Quota", short: "Quo", initial: "Q" },
];

const widthOf = (items, sep, more) => items.reduce((n, t, i) => n + t.label.length + (i ? sep.length : 0), 0) + (more ? 2 : 0);

/**
 * The tab row for a width: full labels, then short, then initials, then trailing tabs behind `›`,
 * always keeping the active tab. The row's text is never wider than `width`.
 * @returns {{ items: Array<{ id: string, label: string, active: boolean }>, sep: string, more: number, text: string }}
 */
export function fitTabs(width, activeId, tabs = TABS) {
  const w = Math.max(1, Math.floor(width));
  for (const [form, sep] of [["full", " · "], ["short", " · "], ["short", " "], ["initial", " "]]) {
    const items = tabs.map((t) => ({ id: t.id, label: t[form], active: t.id === activeId }));
    if (widthOf(items, sep, false) <= w) return finish(items, sep, 0);
  }
  // Initials still do not fit: keep the active tab and as many before it as fit, then `›`.
  const all = tabs.map((t) => ({ id: t.id, label: t.initial, active: t.id === activeId }));
  const active = Math.max(0, all.findIndex((t) => t.active));
  let start = 0, end = all.length;
  while (end - start > 1 && widthOf(all.slice(start, end), " ", end - start < all.length) > w) {
    if (end - 1 > active) end--;
    else start++;
  }
  const items = all.slice(start, end);
  const more = all.length - items.length;
  return widthOf(items, " ", more > 0) <= w ? finish(items, " ", more) : finish(items.slice(0, 1), "", 0);
}

function finish(items, sep, more) {
  return { items, sep, more, text: items.map((t) => t.label).join(sep) + (more ? " ›" : "") };
}

// ---------------------------------------------------------------------------
// What the pane shows: plain lines, each cut to the pane's width
// ---------------------------------------------------------------------------

/** `842`, `456.2k`, `1.2M`, as the server and Claude Code show token counts. */
export function tokens(n) {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  return v < 1000 ? String(Math.round(v)) : v < 999_950 ? `${(v / 1000).toFixed(1)}k` : `${(v / 1e6).toFixed(1)}M`;
}

/** `3s`, `2m14s`, `1h05m`, `2d03h`. */
export function elapsed(ms) {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h${String(m % 60).padStart(2, "0")}m` : `${Math.floor(h / 24)}d${String(h % 24).padStart(2, "0")}h`;
}

const pct = (n) => `${Number.isInteger(n) ? n : Number(n).toFixed(1)}%`;
/** One line of text: control characters removed, cut to `width` code points with "…". */
export function cut(text, width) {
  const t = String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁦-⁩]/g, " ");
  const cps = [...t];
  return cps.length <= width ? t : cps.slice(0, Math.max(0, width - 1)).join("") + "…";
}
const all = (t) => (t ? t.input + t.cacheRead + t.cacheWrite + t.output : 0);
const tokenSummary = (t) => {
  const prompt = t.input + t.cacheRead + t.cacheWrite;
  return [`in ${tokens(t.input)}`, t.cacheRead ? `cache ${pct(Math.round((100 * t.cacheRead) / Math.max(1, prompt)))}` : "", `out ${tokens(t.output)}`, t.reasoning ? `reason ${tokens(t.reasoning)}` : ""].filter(Boolean).join(" · ");
};
const PHASE_ORDER = { running: 0, waiting: 1, finished: 2, stopped: 3 };

/** Columns: a label that takes the rest, then right-aligned fixed cells. */
function columns(label, cells, width) {
  const tail = cells.map((c) => ` ${c}`).join("");
  const room = Math.max(4, width - [...tail].length);
  const head = cut(label, room);
  return cut(head + " ".repeat(Math.max(0, room - [...head].length)) + tail, width);
}

/**
 * The pane's lines for one tab. `host` is `$.session.usage()` reduced to `{ quotas, context, costUsd }`.
 * @returns {Array<{ text: string, tone?: "dim" | "bold" | "warn" }>}
 */
export function paneLines(snapshot, host, tab, width, now) {
  const w = Math.max(10, Math.floor(width));
  const out = [];
  const add = (text, tone) => out.push(tone ? { text: cut(text, w), tone } : { text: cut(text, w) });
  if (!snapshot || !Array.isArray(snapshot.sessions)) {
    add("Waiting for Roundtable…", "dim");
    return out;
  }
  const sessions = [...snapshot.sessions].sort((a, b) => (a.origin === "self" ? 0 : 1) - (b.origin === "self" ? 0 : 1) || (PHASE_ORDER[a.phase] ?? 9) - (PHASE_ORDER[b.phase] ?? 9));
  if (tab === "live") {
    if (!sessions.length) add("No Roundtable sessions right now.", "dim");
    for (const [i, s] of sessions.entries()) {
      const age = elapsed((s.endedAt ? Date.parse(s.endedAt) : now) - Date.parse(s.startedAt));
      if (s.phase === "finished" || s.phase === "stopped" || i >= 4) {
        add(`${s.phase === "stopped" ? "■" : "✓"} ${s.kind} · ${age} · ${s.totals.cost.text}`, "dim");
        continue;
      }
      add(`● ${s.kind}${s.step ? ` · ${s.step}` : ""} · ${age}${s.origin === "other" ? " · elsewhere" : ""}`, "bold");
      add(`  ${s.totals.cost.text}`);
      if (s.cap) add(`  cap ${pct(Math.round((100 * s.cap.spentUsd) / Math.max(1e-9, s.cap.maxUsd)))} of $${s.cap.maxUsd}${s.cap.reached ? " · reached" : ""}`, s.cap.reached ? "warn" : "dim");
      else if (s.budget) add(`  budget ${pct(Math.round((100 * s.budget.spentUsd) / Math.max(1e-9, s.budget.usd)))} of $${s.budget.usd}`, "dim");
      add(`  ${tokenSummary(s.totals.tokens)}`, "dim");
      for (const r of s.rows.filter((r) => r.state === "working").slice(0, 4)) add(`  ▸ ${r.label}${r.current ? ` · ${r.current}` : ""}`, "dim");
    }
    add("");
    add(`Total ${snapshot.totals.cost.text}`, "bold");
  } else if (tab === "agents" || tab === "tasks" || tab === "models") {
    const list = tab === "agents" ? snapshot.rollups.byAgent : tab === "tasks" ? snapshot.rollups.byTask : snapshot.rollups.byModel;
    if (!list.length) add(`No ${tab} yet.`, "dim");
    add(columns(tab === "agents" ? "Agent" : tab === "tasks" ? "Task" : "Model", ["Tokens".padStart(7), "Cost"], w), "dim");
    for (const r of list.slice(0, 40)) add(columns(r.label, [tokens(all(r.tokens)).padStart(7), r.cost.text], w));
    if (tab === "models" && snapshot.rollups.local && all(snapshot.rollups.local.tokens) > 0) add(columns("local models", [tokens(all(snapshot.rollups.local.tokens)).padStart(7), "free"], w), "dim");
  } else {
    const quotas = host?.quotas?.length ? host.quotas : snapshot.quotas ?? [];
    if (!quotas.length) add("No subscription quota reported (API keys, or no reply yet).", "dim");
    for (const q of quotas) {
      const name = q.window === "five_hour" ? "5-hour" : q.window === "seven_day" ? "7-day" : "Spend limit";
      const reset = q.resetsAt ? ` · resets in ${elapsed(Date.parse(q.resetsAt) - now)}` : "";
      add(`${name} ${pct(q.pct)}${q.sinceStart ? ` (+${pct(q.sinceStart)} this session)` : ""}${reset}`, q.pct >= 85 ? "warn" : undefined);
    }
    const ctx = host?.context ?? snapshot.host?.context;
    if (ctx) add(`Context ${pct(ctx.pct)}${ctx.window ? ` of ${tokens(ctx.window)}` : ""}`);
    add("Quota is account-wide; one process's share is not measurable.", "dim");
    for (const m of (snapshot.pricing?.missing ?? []).slice(0, 3)) add(`$ -- no price for ${m.model}`, "warn");
    if (snapshot.pricing?.hint) add(snapshot.pricing.hint, "dim");
  }
  return out;
}
