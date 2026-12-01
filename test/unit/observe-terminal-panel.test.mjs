// The pinned terminal panel: transcript above, one live panel below, final frame kept on screen.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createStickyPanel, renderPanelLines, panelSummary, panelWanted, fit } from "../../dist/observe/terminal-panel.js";

const snapshot = JSON.parse(readFileSync(new URL("../fixtures/observe/snapshot.json", import.meta.url), "utf8"));
const duel = snapshot.sessions[0];
const view = { session: duel, quotas: snapshot.quotas, missing: snapshot.pricing.missing, hint: "roundtable pricing set …" };
const now = Date.parse(snapshot.at);

/** A small VT model: printable text, \n, \r, CSI n F (previous line), CSI J (clear below), SGR and DEC 2026 ignored. */
function terminal(columns = 80, rows = 30) {
  const screen = [""];
  let row = 0, col = 0;
  const put = (ch) => {
    if (col >= columns) { row++; col = 0; }
    while (screen.length <= row) screen.push("");
    const line = screen[row].padEnd(col, " ");
    screen[row] = line.slice(0, col) + ch + line.slice(col + 1);
    col++;
  };
  const write = (text) => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\x1b") {
        const m = /^\x1b\[(\??)([0-9;]*)([A-Za-z])/.exec(text.slice(i));
        assert.ok(m, `unknown escape at ${JSON.stringify(text.slice(i, i + 8))}`);
        i += m[0].length - 1;
        const n = Number(m[2] || 1);
        if (m[1] === "?" || m[3] === "m") continue;
        if (m[3] === "F") { row = Math.max(0, row - n); col = 0; }
        else if (m[3] === "J") { screen.length = row + 1; screen[row] = screen[row].slice(0, col); }
        else assert.fail(`unexpected CSI ${m[0]}`);
      } else if (ch === "\n") { row++; col = 0; while (screen.length <= row) screen.push(""); }
      else if (ch === "\r") col = 0;
      else put(ch);
    }
  };
  const stream = { isTTY: true, columns, rows, write };
  return { stream, screen: () => screen.map((l) => l.trimEnd()), cursor: () => ({ row, col }) };
}
const panelFor = (t, extra = {}) => createStickyPanel({ stdout: t.stream, stderr: t.stream, render: (w, h) => renderPanelLines(view, { width: w, maxRows: h, now }), intervalMs: 60_000, ...extra });
const titles = (lines) => lines.filter((l) => l.startsWith("─ Roundtable")).length;

test("the panel stays pinned below the transcript, once, and never wider than the terminal", () => {
  const t = terminal(80, 30);
  const p = panelFor(t);
  p.stdout.write("● designer · A · [anthropic/claude-opus-5-5]\n");
  p.stdout.write("The pocket planner needs a clear weekly view first.\n");
  p.stderr.write("Room: http://127.0.0.1:1/x/\n");
  p.stdout.write("● skeptic · B\nI'd question the scope.\n");
  const lines = t.screen();
  assert.equal(titles(lines), 1);
  const title = lines.findIndex((l) => l.startsWith("─ Roundtable"));
  assert.deepEqual(lines.slice(0, 5), ["● designer · A · [anthropic/claude-opus-5-5]", "The pocket planner needs a clear weekly view first.", "Room: http://127.0.0.1:1/x/", "● skeptic · B", "I'd question the scope."]);
  assert.equal(title, 5, "the panel starts right under the transcript");
  assert.ok(lines.every((l) => [...l].length < 80), "no line reaches the last column");
  assert.match(lines[title + 1], /Cost {2}US\$0\.3472 \+ €0\.0451 \+ \$ -- \(15\.1k tok\)/);
  assert.match(lines[title + 1], /cap \$2\.00 · 21%/);
  assert.match(lines[title + 2], /Tokens in 138\.7k · cache 190\.4k \(56%\) · write 9\.8k · out 55\.3k · reason 14\.0k/);
  assert.ok(lines.some((l) => /designer +claude-opus-5-5 +241\.3k +\$0\.231 +22% +R1b stage 2\/4 Screens/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /planner +qwen3:14b +6\.1k +free/.test(l)));
  assert.ok(lines.some((l) => /^ Quota  5h 23\.5% \(\+6\.5%\) · 7d 61% \(\+1%\)/.test(l)));
  p.finalize();
});

test("a prompt waiting for input hides the panel until its line ends", () => {
  const t = terminal(80, 30);
  const p = panelFor(t);
  p.stdout.write("Judges are split.\n");
  assert.equal(titles(t.screen()), 1);
  p.stderr.write("Choose a team with a valid artifact [A/B]: ");
  assert.equal(titles(t.screen()), 0, "no panel under a pending prompt");
  assert.deepEqual(t.cursor(), { row: 1, col: "Choose a team with a valid artifact [A/B]: ".length });
  p.redraw();
  assert.equal(titles(t.screen()), 0, "a timer redraw waits too");
  p.stderr.write("A\n");
  assert.equal(titles(t.screen()), 1);
  assert.equal(t.screen()[1], "Choose a team with a valid artifact [A/B]: A");
  p.finalize();
});

test("finalize leaves the last frame on screen and later text prints below it", () => {
  const t = terminal(80, 30);
  const p = panelFor(t);
  p.stdout.write("Winner: A · A 2 / B 1\n");
  p.finalize();
  p.stdout.write("Room stays open; press Ctrl-C to exit.\n");
  const lines = t.screen();
  assert.equal(titles(lines), 1);
  assert.equal(lines.at(-2), "Room stays open; press Ctrl-C to exit.");
  p.redraw();
  p.stdout.write("more\n");
  assert.equal(titles(t.screen()), 1, "no redraw after finalize");
});

test("a narrow terminal, many agents and a long label stay within bounds", () => {
  const many = { session: { ...duel, rows: Array.from({ length: 20 }, (_, i) => ({ ...duel.rows[0], key: `k${i}`, label: `agent-${i}-\x1b[31mred‮`, state: "idle" })) } };
  const lines = renderPanelLines(many, { width: 40, maxRows: 8, now });
  assert.ok(lines.length <= 8);
  assert.ok(lines.every((l) => [...l].length <= 40));
  assert.ok(lines.every((l) => !/[\x1b‮]/.test(l)), "control and bidi characters never reach the screen");
  assert.ok(lines.some((l) => /\+\d+ more agents/.test(l)));
  assert.equal(fit("abcdefghij", 5), "abcd…");
});

test("panelWanted draws only on a real terminal, and panelSummary renders without colour", () => {
  assert.equal(panelWanted(undefined, { isTTY: true }, {}, false), true);
  assert.equal(panelWanted(undefined, { isTTY: false }, {}, false), false);
  assert.equal(panelWanted(undefined, { isTTY: true }, { CI: "1" }, false), false);
  assert.equal(panelWanted(undefined, { isTTY: true }, { TERM: "dumb" }, false), false);
  assert.equal(panelWanted("on", { isTTY: true }, { CI: "1" }, false), true);
  assert.equal(panelWanted("on", { isTTY: true }, {}, true), false, "--json always wins");
  assert.equal(panelWanted("off", { isTTY: true }, {}, false), false);
  const summary = panelSummary(view);
  assert.match(summary, /^─ Roundtable · duel/);
  assert.doesNotMatch(summary, /\x1b/);
});

test("a stderr redirected away from the terminal never moves the panel or a pending prompt", () => {
  const t = terminal(80, 30);
  let errText = "";
  const err = { isTTY: false, write: (s) => { errText += s; } };
  const p = createStickyPanel({ stdout: t.stream, stderr: err, render: (w, h) => renderPanelLines(view, { width: w, maxRows: h, now }), intervalMs: 60_000 });
  p.stdout.write("Judges are split.\n");
  p.stdout.write("prompt: ");
  p.stderr.write("warning\n");
  assert.equal(errText, "warning\n");
  assert.equal(titles(t.screen()), 0, "no panel drawn after the unfinished prompt");
  assert.equal(t.screen()[1], "prompt:");
  p.stdout.write("A\n");
  assert.equal(titles(t.screen()), 1);
  p.finalize();
});
