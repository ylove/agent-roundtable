import { escapeHtml } from "../http/secure-server.js";

export function observeAside(dataUrl: string): string {
  return `<aside id="observe" class="observe" aria-label="Observability" hidden data-observe-url="${escapeHtml(dataUrl)}"><header class="observe-header"><strong>Observability</strong><button type="button" class="observe-close" aria-label="Close observability panel">×</button></header><div class="observe-body"></div></aside>`;
}
export function observeToggle(): string {
  return `<button type="button" class="observe-toggle" aria-controls="observe" aria-expanded="false" disabled title="Observability"><svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20V10h4v10zm7 0V4h4v16zm7 0V7h4v13z" fill="currentColor"/></svg></button>`;
}
export const OBSERVE_CSS = String.raw`
.observe{position:fixed;z-index:50;right:0;top:72px;bottom:0;width:360px;max-width:100vw;overflow:auto;background:var(--card,#111c2a);color:var(--fg,#e6edf6);border-left:1px solid var(--line,#2b3b4e);font:13px/1.5 system-ui,sans-serif;box-sizing:border-box}
.observe[hidden]{display:none!important}.observe .observe-header{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;background:var(--card,#111c2a);padding:12px 16px;margin:0;border-bottom:1px solid var(--line,#2b3b4e)}
.observe-body{padding:0 16px 20px}.observe section{margin:16px 0;border-bottom:1px solid var(--line,#2b3b4e);padding-bottom:12px}.observe h2,.observe h3{font-size:14px;white-space:nowrap;overflow-x:auto;margin:8px 0}.observe p{margin:5px 0;overflow-wrap:anywhere}.observe article{border-top:1px solid var(--line,#2b3b4e);padding:8px 0}.observe .observe-age{color:var(--muted,#9a9aa2)}.observe progress{width:100%;height:8px;accent-color:var(--accent,#7aa7ff)}
.observe-toggle,.observe-close{display:inline-flex;align-items:center;justify-content:center;padding:6px;border:1px solid var(--line,#35465c);border-radius:6px;background:var(--card,#162132);color:var(--fg,#e6edf6);cursor:pointer}.observe-toggle:disabled{opacity:.45;cursor:default}.observe button:focus-visible{outline:2px solid var(--accent,#7aa7ff)}
@media(min-width:760px){body.observe-open main{margin-right:380px}}@media(max-width:759px){.observe{top:64px;width:360px;box-shadow:-8px 0 30px #0005}}
`;

export const OBSERVE_JS = String.raw`(() => {
  const num = v => typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0;
  const str = v => typeof v === "string" ? v.slice(0, 200) : "";
  const list = (v, n) => Array.isArray(v) ? v.slice(0, n).filter(x => x && typeof x === "object") : [];
  const tokens = v => { const n = num(v); return n < 1000 ? String(Math.round(n)) : n < 999950 ? (n / 1000).toFixed(1) + "k" : (n / 1000000).toFixed(1) + "M"; };
  const pct = v => num(v).toFixed(1).replace(/\.0$/, "") + "%";
  const elapsed = (start, end) => { const s = Math.max(0, Math.floor((end - Date.parse(start)) / 1000)) || 0, m = Math.floor(s / 60), h = Math.floor(m / 60); return s < 60 ? s + "s" : m < 60 ? m + "m" + String(s % 60).padStart(2, "0") + "s" : h < 48 ? h + "h" + String(m % 60).padStart(2, "0") + "m" : Math.floor(h / 24) + "d" + String(h % 24).padStart(2, "0") + "h"; };
  const usd = v => "$" + num(v).toFixed(num(v) >= 100 ? 2 : 4).replace(/(\.\d\d\d*?)0+$/, "$1");
  const usage = t => { t = t || {}; const all = num(t.input) + num(t.cacheRead) + num(t.cacheWrite); return "New input " + tokens(t.input) + " · Cache reads " + tokens(t.cacheRead) + " (" + pct(all ? num(t.cacheRead) * 100 / all : 0) + ") · Cache writes " + tokens(t.cacheWrite) + " · Output " + tokens(t.output) + " · Reasoning " + (t.reasoning === undefined ? "—" : tokens(t.reasoning)); };
  const cost = c => { c = c || {}; const shares = Object.entries(c.byCurrency || {}).slice(0, 20).map(([cur, m]) => str(cur) + " estimated " + pct(num(m && m.amount) ? num(m.prov && m.prov.estimated) * 100 / num(m.amount) : 0)); return str(c.text) + (shares.length ? " · " + shares.join(" · ") : ""); };
  const aside = document.getElementById("observe");
  if (!aside) return;
  const toggle = document.querySelector(".observe-toggle"), close = aside.querySelector(".observe-close"), body = aside.querySelector(".observe-body");
  let snapshot, failed = false, busy = false, choice;
  try { choice = localStorage.getItem("roundtable.observe.open"); } catch {}
  let open = choice === "1";
  const sync = () => { aside.hidden = !open; document.body.classList.toggle("observe-open", open); if (toggle) { toggle.disabled = !open && !(snapshot && snapshot.live > 0); toggle.setAttribute("aria-expanded", String(open)); } };
  const choose = value => { open = value; choice = value ? "1" : "0"; try { localStorage.setItem("roundtable.observe.open", choice); } catch {} sync(); };
  if (toggle) toggle.addEventListener("click", () => choose(!open));
  close.addEventListener("click", () => { choose(false); if (toggle && !toggle.disabled) toggle.focus(); });
  const el = (tag, text, parent, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; if (parent) parent.appendChild(node); return node; };
  const section = title => { const s = el("section", undefined, body); el("h2", title, s); return s; };
  const bar = (parent, value, label) => { const p = el("progress", undefined, parent); p.max = 100; p.value = Math.min(100, num(value)); p.setAttribute("aria-label", label); };
  const summary = (parent, item) => { el("p", cost(item.cost), parent); el("p", usage(item.tokens), parent); };
  function render(now) {
    if (!snapshot) return;
    body.replaceChildren();
    const s = snapshot, total = section("Live cost");
    summary(total, s.totals || {});
    el("p", num(s.live) + " live · " + (failed ? "Update failed · " : "") + "Snapshot age " + elapsed(s.at, now), total, "observe-age");
    const sessions = section("Sessions");
    for (const session of list(s.sessions, 20)) {
      const a = el("article", undefined, sessions);
      el("h3", str(session.title || session.id), a);
      el("p", [str(session.kind), str(session.phase), str(session.step), elapsed(session.startedAt, session.endedAt ? Date.parse(session.endedAt) : now)].filter(Boolean).join(" · "), a);
      summary(a, session.totals || {});
      for (const [label, b, limit] of [["Cap", session.cap, "maxUsd"], ["Budget", session.budget, "usd"]]) if (b) {
        const value = num(b[limit]) ? num(b.spentUsd) * 100 / num(b[limit]) : 0;
        el("p", label + " " + usd(b.spentUsd) + " / " + usd(b[limit]) + " · " + pct(value) + (b.reached ? " · reached" : ""), a); bar(a, value, label + " use");
      }
      el("h3", "Agents", a);
      for (const row of list(session.rows, 32)) {
        const r = el("article", undefined, a);
        el("h3", str(row.label) + " · " + str(row.model), r);
        el("p", [str(row.role), str(row.provider), str(row.state), row.local ? "Local" : "", row.subscription ? "Subscription" : "", str(row.current)].filter(Boolean).join(" · "), r);
        summary(r, row);
        if (row.context) { el("p", "Context " + pct(row.context.pct) + " · " + tokens(row.context.used) + " / " + tokens(row.context.window), r); bar(r, row.context.pct, "Context use"); }
        el("p", num(row.calls) + " calls" + (row.modelMs ? " · Model time " + Math.round(num(row.modelMs) / 1000) + "s" : ""), r);
      }
      el("h3", "Tasks / steps", a);
      for (const task of list(session.tasks, 50)) {
        const r = el("article", undefined, a); el("h3", str(task.title || task.id), r); el("p", str(task.state) + " · " + str(task.agent), r); summary(r, task);
        if (task.startedAt) el("p", elapsed(task.startedAt, task.finishedAt ? Date.parse(task.finishedAt) : now), r);
        if (task.commands) el("p", "Commands " + num(task.commands.count) + " · Failed " + num(task.commands.failed) + " · Running " + num(task.commands.running) + " · " + Math.round(num(task.commands.ms) / 1000) + "s", r);
      }
    }
    const rollups = s.rollups || {}, locals = new Set();
    for (const session of list(s.sessions, 20)) for (const row of list(session.rows, 32)) if (row.local) locals.add(str(row.provider) + ":" + str(row.model));
    for (const [title, rows] of [["By model", list(rollups.byModel, 50).filter(r => !locals.has(r.key))], ["Local models", list(rollups.byModel, 50).filter(r => locals.has(r.key))], ["By agent", list(rollups.byAgent, 50)], ["By task", list(rollups.byTask, 50)], ["By provider", list(rollups.byProvider, 50)]]) {
      const group = section(title);
      if (title === "Local models" && rollups.local) summary(group, rollups.local);
      for (const row of rows) { const r = el("article", undefined, group); el("h3", str(row.label), r); summary(r, row); el("p", num(row.calls) + " calls", r); }
    }
    if (s.host || list(s.quotas, 20).length) {
      const host = section("Host quota and context");
      if (s.host) { el("p", str(s.host.model) + (s.host.costUsd === undefined ? "" : " · Host cost " + usd(s.host.costUsd)), host); if (s.host.context) { el("p", "Context " + pct(s.host.context.pct) + " · Window " + tokens(s.host.context.window), host); bar(host, s.host.context.pct, "Host context"); } el("p", (s.host.stale ? "Stale · " : "") + "Age " + elapsed(s.host.at, now), host); }
      for (const q of list(s.quotas, 20)) { el("p", (q.window === "five_hour" ? "5-hour" : q.window === "seven_day" ? "7-day" : "Spend limit") + " · " + pct(q.pct) + " · Reset " + str(q.resetsAt) + (q.stale ? " · Stale" : "") + " · Age " + elapsed(q.at, now) + (q.sinceStart === undefined ? "" : " · Since start " + pct(q.sinceStart)), host); bar(host, q.pct, "Host quota"); }
    }
    const pricing = section("No price");
    for (const m of list(s.pricing && s.pricing.missing, 20)) el("p", str(m.provider) + " · " + str(m.model), pricing);
    el("p", str(s.pricing && s.pricing.hint) || "roundtable pricing set <model> --input <per-1M> --output <per-1M>", pricing);
    if (s.truncated) el("p", "Some older entries were omitted.", body);
  }
  const dataUrl = aside.getAttribute("data-observe-url") || "";
  let validUrl = false;
  try { const resolved = new URL(dataUrl, location.href); validUrl = !!dataUrl && !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(dataUrl) && resolved.origin === location.origin; } catch {}
  async function poll() {
    if (document.hidden || busy || !validUrl) return;
    busy = true;
    try {
      const response = await fetch(dataUrl, { cache: "no-store" });
      if (!response.ok) throw Error("observe");
      const next = await response.json();
      if (!next || typeof next !== "object" || Array.isArray(next) || next.v !== 1) throw Error("observe");
      snapshot = next; failed = false;
      if (choice !== "1" && choice !== "0" && next.live > 0) open = true;
      sync(); render(Date.now());
    } catch { failed = true; render(Date.now()); } finally { busy = false; }
  }
  sync(); poll();
  setInterval(poll, 1500);
  setInterval(() => { if (!document.hidden) render(Date.now()); }, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });
})();`;
