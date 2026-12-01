// The Claude Code pane's logic: which calls open and close it, and a tab row that never wraps.
import test from "node:test";
import assert from "node:assert/strict";
const L = await import("../../plugins/agent-roundtable/hooks/logic.js");

test("roundtable tools are recognised by server and name, and nothing else is", () => {
  assert.deepEqual(L.roundtableTool("mcp__roundtable__start_duel"), { server: "roundtable", tool: "start_duel", kind: "start" });
  assert.deepEqual(L.roundtableTool("mcp__plugin_agent-roundtable_roundtable__end_meeting"), { server: "plugin_agent-roundtable_roundtable", tool: "end_meeting", kind: "end" });
  assert.equal(L.roundtableTool("mcp__roundtable__say").kind, "step");
  for (const name of ["mcp__other__start_duel", "mcp__roundtable__usage", "Bash", "mcp__roundtable_start_duel", "", undefined]) assert.equal(L.roundtableTool(name), undefined, String(name));
});

test("session ids come only from known id shapes in the result", () => {
  const text = JSON.stringify({ meetingId: "meeting-4k9q2mzt", note: "duel-12345678-1234-1234-1234-123456789abc and exe-0123456789abcdef plus meeting-short and /etc/passwd" });
  assert.deepEqual(L.sessionIds(text), ["meeting-4k9q2mzt", "duel-12345678-1234-1234-1234-123456789abc", "exe-0123456789abcdef"]);
  assert.deepEqual(L.sessionIds(undefined), []);
});

test("a duel opens the pane, finishes with its call and closes after the linger", () => {
  const w = L.newWatch();
  const call = L.roundtableTool("mcp__roundtable__start_duel");
  assert.equal(L.toolStarted(w, call, 1000), true);
  w.openedBy = "auto";
  assert.equal(L.shouldAutoClose(w, true, 2000, 10_000), false, "in flight");
  L.toolFinished(w, call, '{"id":"duel-12345678-1234-1234-1234-123456789abc","winner":"A"}', 5000);
  assert.equal(L.allDone(w), true);
  assert.equal(L.shouldAutoClose(w, true, 9000, 10_000), false, "lingers");
  assert.equal(L.shouldAutoClose(w, true, 15_000, 10_000), true);
});

test("a meeting stays open between turns and closes after end_meeting", () => {
  const w = L.newWatch(); w.openedBy = "auto";
  const start = L.roundtableTool("mcp__roundtable__start_meeting"), say = L.roundtableTool("mcp__roundtable__say"), end = L.roundtableTool("mcp__roundtable__end_meeting");
  L.toolStarted(w, start, 0); L.toolFinished(w, start, '{"meetingId":"meeting-4k9q2mzt"}', 100);
  L.snapshotSeen(w, { sessions: [{ id: "meeting-4k9q2mzt", phase: "waiting" }] }, 200);
  assert.equal(L.shouldAutoClose(w, true, 60_000, 10_000), false, "waiting for the caller is not the end");
  L.toolStarted(w, say, 70_000); L.toolFinished(w, say, '{"meetingId":"meeting-4k9q2mzt","reply":"…"}', 80_000);
  L.toolStarted(w, end, 90_000); L.toolFinished(w, end, '{"meetingId":"meeting-4k9q2mzt","status":"ended"}', 91_000);
  assert.equal(L.shouldAutoClose(w, true, 101_000, 10_000), true);
});

test("collaborations, ultraplans and heads-down runs end when the snapshot says so; a vanished session ends after two polls", () => {
  const w = L.newWatch(); w.openedBy = "auto";
  const start = L.roundtableTool("mcp__roundtable__execute");
  L.toolStarted(w, start, 0); L.toolFinished(w, start, '{"execution_id":"exe-0123456789abcdef"} collab-4k9q2mzt', 10);
  L.snapshotSeen(w, { sessions: [{ id: "exe-0123456789abcdef", phase: "running" }, { id: "collab-4k9q2mzt", phase: "running" }] }, 20);
  assert.equal(L.allDone(w), false);
  L.snapshotSeen(w, { sessions: [{ id: "exe-0123456789abcdef", phase: "finished" }] }, 30);
  assert.equal(L.allDone(w), false, "the collaboration vanished once");
  L.snapshotSeen(w, { sessions: [] }, 40);
  assert.equal(L.allDone(w), true);
});

test("a pane the person opened never closes by itself, and closing it by hand keeps it closed for those sessions", () => {
  const w = L.newWatch(); w.openedBy = "person";
  const call = L.roundtableTool("mcp__roundtable__start_duel");
  assert.equal(L.toolStarted(w, call, 0), false, "already open by the person");
  L.toolFinished(w, call, "duel-12345678-1234-1234-1234-123456789abc", 1);
  assert.equal(L.shouldAutoClose(w, true, 1e9, 0), false);
  L.personClosed(w);
  assert.equal(L.reopenAllowed(w, "duel-12345678-1234-1234-1234-123456789abc"), false);
  assert.equal(L.reopenAllowed(w, "meeting-4k9q2mzt"), true);
  assert.equal(L.bandVisible(w, false, 0), true, "the band offers it again");
  assert.equal(L.bandVisible(L.newWatch(), false, 0), false);
});

test("the tab row never exceeds its width and always shows the active tab", () => {
  for (let width = 1; width <= 80; width++) {
    for (const tab of L.TABS) {
      const row = L.fitTabs(width, tab.id);
      assert.ok(row.text.length <= width, `width ${width} ${tab.id}: ${row.text}`);
      assert.ok(row.items.some((t) => t.active), `active ${tab.id} at ${width}`);
    }
  }
  assert.equal(L.fitTabs(40, "live").text, "Live · Agents · Tasks · Models · Quota");
  assert.equal(L.fitTabs(30, "live").text, "Live · Agt · Tsk · Mdl · Quo");
  assert.equal(L.fitTabs(9, "live").text, "L A T M Q");
  assert.equal(L.fitTabs(5, "quota").text, "M Q ›", "the active tab stays when tabs are dropped");
});

test("pane lines fit the pane width for every tab and show live cost first", async () => {
  const { readFileSync } = await import("node:fs");
  const snap = JSON.parse(readFileSync(new URL("../fixtures/observe/snapshot.json", import.meta.url), "utf8"));
  const now = Date.parse(snap.at);
  const host = { quotas: [{ window: "five_hour", pct: 23.5, resetsAt: new Date(now + 7_560_000).toISOString() }], context: { pct: 41, window: 1_000_000 } };
  for (const width of [24, 30, 40, 60]) {
    for (const tab of L.TABS.map((t) => t.id)) {
      const lines = L.paneLines(snap, host, tab, width, now);
      assert.ok(lines.length > 0);
      assert.ok(lines.every((l) => [...l.text].length <= width), `${tab}@${width}: ${lines.map((l) => l.text).join(" | ")}`);
    }
  }
  const live = L.paneLines(snap, host, "live", 40, now).map((l) => l.text);
  assert.equal(live[0], "● duel · R1b stage 2/4 · 2m14s");
  assert.equal(live[1], "  US$0.3472 + €0.0451 + $ -- (15.1k tok)");
  assert.equal(live[2], "  cap 21% of $2");
  assert.ok(live.some((l) => l.startsWith("Total US$1.2177")));
  const quota = L.paneLines(snap, host, "quota", 60, now).map((l) => l.text);
  assert.equal(quota[0], "5-hour 23.5% · resets in 2h06m");
  assert.equal(quota[1], "Context 41% of 1.0M");
  assert.deepEqual(L.paneLines(undefined, undefined, "live", 30, now), [{ text: "Waiting for Roundtable…", tone: "dim" }]);
  assert.equal(L.cut("a\x1b[31mb‮c", 10), "a [31mb c", "control and bidi characters are blanked");
});

test("a start that fails with no session to follow lets the pane close after the linger", () => {
  const w = L.newWatch(); w.openedBy = "auto";
  const call = L.roundtableTool("mcp__roundtable__start_meeting");
  L.toolStarted(w, call, 0);
  assert.equal(L.shouldAutoClose(w, true, 60_000, 10_000), false, "in flight");
  L.toolFinished(w, call, "Error: provider unavailable", 1000);
  assert.equal(L.allDone(w), true);
  assert.equal(L.shouldAutoClose(w, true, 12_000, 10_000), true);
});
