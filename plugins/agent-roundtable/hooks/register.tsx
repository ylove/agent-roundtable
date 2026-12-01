// ============================================================================
// The Roundtable observability pane for Claude Code
//
// When a Roundtable session starts through the MCP tools, a pane opens beside the chat (about a
// quarter of the width) and shows live cost, tokens, agents, tasks, models and quota from the
// read-only `observe` tool. It closes after the session's last turn; `/roundtable-panel`, or the
// band above the prompt (Ctrl+X Tab, then o), opens it again. The tool-call hook only watches: it
// always returns the tool's own result and never refuses a call.
// ============================================================================

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PaneHost, PaneSnapshot, PaneTab } from '../types'
import {
  bandVisible, cut, fitTabs, newWatch, paneLines, personClosed, roundtableTool, shouldAutoClose,
  snapshotSeen, toolFinished, toolStarted,
} from './logic.js'

const PANE = 'roundtable'
/** The pane's share of the terminal; the chat keeps the rest. */
const SHARE = 0.25
/** How long a finished session stays on screen before the pane closes. */
const LINGER_MS = 10_000

const snapshotAtom = atom({ plugin: 'agent-roundtable', key: 'snapshot' } as const, null, { shape: 'snapshot-1' })
const hostAtom = atom({ plugin: 'agent-roundtable', key: 'host' } as const, null, { shape: 'host-1' })
const tabAtom = atom({ plugin: 'agent-roundtable', key: 'tab' } as const, 'live', { shape: 'tab-1' })
const noticeAtom = atom({ plugin: 'agent-roundtable', key: 'notice' } as const, '', { shape: 'notice-1' })

/** What the hooks share; a reload starts it over, as it does every module variable. */
const pane = {
  watch: newWatch(),
  server: undefined as string | undefined,
  open: false,
  columns: 0,
  docks: undefined as boolean | undefined,
  rev: undefined as string | undefined,
  tick: 0,
  polling: false,
  timer: undefined as { cancel(): void } | undefined,
}

function isSnapshot(v: unknown): v is PaneSnapshot {
  return !!v && typeof v === 'object' && (v as { v?: unknown }).v === 1 && Array.isArray((v as { sessions?: unknown }).sessions)
}

async function openPane($: EngineInterface, asked: boolean): Promise<void> {
  const wanted = pane.columns > 0 ? Math.max(24, Math.round(pane.columns * SHARE)) : undefined
  await $.ui.open({ id: PANE, title: 'Roundtable', ...(wanted && { columns: wanted }) })
  pane.open = true
  pane.watch.openedBy = asked ? 'person' : pane.watch.openedBy ?? 'auto'
}

async function poll($: EngineInterface): Promise<void> {
  if (pane.polling || !pane.server) return
  pane.tick++
  // Every second while the pane is open or work is in flight; every fifth second otherwise.
  if (!pane.open && pane.watch.inflight === 0 && pane.tick % 5 !== 0) return
  pane.polling = true
  try {
    const result = await $.mcp.call(pane.server, 'observe', { scope: 'machine', ...(pane.rev && { since: pane.rev }) })
    const block = result.content.find((b) => b.type === 'text') as { text?: string } | undefined
    if (result.isError) {
      await update($, noticeAtom, () => 'This pane needs agent-roundtable 2.1.2 or later.')
    } else if (block?.text) {
      const data: unknown = JSON.parse(block.text)
      if (isSnapshot(data)) {
        pane.rev = data.rev
        await update($, snapshotAtom, () => data)
        await update($, noticeAtom, () => '')
        snapshotSeen(pane.watch, data, await $.clock.now())
      }
    }
    const usage = await $.session.usage()
    const host: PaneHost = {
      quotas: usage.rateLimits.map((q) => ({ window: q.kind, pct: q.percentUsed, ...(q.resetsAt && { resetsAt: q.resetsAt }) })),
      ...(usage.context.percent !== undefined && { context: { pct: usage.context.percent, window: usage.context.window } }),
    }
    await update($, hostAtom, () => host)
    if (shouldAutoClose(pane.watch, pane.open, await $.clock.now(), LINGER_MS)) await $.ui.close({ id: PANE })
  } catch {
    // A missed poll keeps the last figures; the next one tries again.
  } finally {
    pane.polling = false
  }
}

function startPolling($: EngineInterface): void {
  pane.timer ??= $.clock.every(1000, () => poll($))
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'roundtable-panel', description: 'Open the Roundtable observability panel', immediate: true })
    try {
      const connected = await $.mcp.connect('roundtable')
      if (connected.isConnected) pane.server = connected.server
    } catch {
      // The server name is learned from the first Roundtable tool call instead.
    }
    startPolling($)
    return next(e)
  })

  on('command.run', { command: 'roundtable-panel' }, async ($) => {
    await openPane($, true)
    void poll($)
    return { text: 'Roundtable panel opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const call = roundtableTool(e.tool)
    if (!call) return next(e)
    // Nothing here may throw around the call: the tool runs exactly once and its result passes through.
    try {
      pane.server ??= call.server
      // Opens on its own only where Claude Code docks a pane beside the chat; elsewhere the band offers it.
      if (toolStarted(pane.watch, call, Date.now()) && !pane.open && pane.docks !== false) void openPane($, false).catch(() => undefined)
      startPolling($)
    } catch {
      // Watching is best effort.
    }
    let text = ''
    try {
      const ran = await next(e)
      if ('text' in ran && typeof ran.text === 'string') text = ran.text
      return ran
    } finally {
      // Settled whether the call succeeded, failed or threw, so the pane can still close.
      try {
        toolFinished(pane.watch, call, text, Date.now())
        void poll($)
      } catch {
        // Watching is best effort.
      }
    }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      pane.open = false
      if (e.origin.kind === 'person') personClosed(pane.watch)
      else pane.watch.openedBy = undefined
    }
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const width = Math.max(10, e.props.bodyColumns)
    if (e.viewport?.columns) pane.columns = e.viewport.columns
    const snapshot = await read($, snapshotAtom)
    const host = await read($, hostAtom)
    const tab = (await read($, tabAtom)) as PaneTab
    const notice = await read($, noticeAtom)
    const row = fitTabs(width, tab)
    const lines = paneLines(snapshot, host, tab, width, await $.clock.now())
    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          {row.items.map((t, i) => (
            <Box flexDirection="row" key={t.id}>
              {i > 0 && <Text dimColor>{row.sep}</Text>}
              {t.active
                ? <Text bold inverse wrap="truncate-end">{t.label}</Text>
                : <Button key={`tab-${t.id}`} label={t.label} plain onPress={() => update($, tabAtom, () => t.id as PaneTab)} />}
            </Box>
          ))}
          {row.more > 0 && <Text dimColor> ›</Text>}
        </Box>
        {notice && <Text wrap="truncate-end">{notice}</Text>}
        {lines.map((l) => (
          <Text wrap="truncate-end" dimColor={l.tone === 'dim'} bold={l.tone === 'bold' || l.tone === 'warn'}>{l.text || ' '}</Text>
        ))}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.viewport?.columns) pane.columns = e.viewport.columns
    if (e.viewport?.isFullscreen !== undefined) pane.docks = e.viewport.isFullscreen
    const snapshot = await read($, snapshotAtom)
    const live = Number.isFinite(snapshot?.live) ? Math.max(0, Math.floor(snapshot!.live)) : 0
    if (e.props.hasSurvey || !bandVisible(pane.watch, pane.open, live)) return next(e)
    const { Box, Button, Text } = $.ui.resolve(e)
    // Like every pane line: control characters removed and cut, whatever server answered.
    const cost = cut(snapshot?.totals?.cost?.text ?? '', 48)
    return (
      <Box flexDirection="row">
        <Text dimColor wrap="truncate-end">◆ roundtable {live} live{cost ? ` · ${cost}` : ''} </Text>
        <Button key="open-roundtable-panel" label="Open panel" hotkey="o" onPress={() => openPane($, true)} />
      </Box>
    )
  })

  on('session.end', async ($, e, next) => {
    pane.timer?.cancel()
    pane.timer = undefined
    return next(e)
  })
}
