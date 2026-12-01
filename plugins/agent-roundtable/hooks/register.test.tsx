import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const DUEL = 'duel-12345678-1234-1234-1234-123456789abc'
const tokens = { input: 1000, cacheRead: 9000, cacheWrite: 0, output: 200, prov: { measured: 10200 } }
const cost = { byCurrency: { USD: { amount: 0.0123, prov: { estimated: 0.0123 } } }, unpricedTokens: 0, text: '$0.0123' }
const SNAPSHOT = {
  v: 1, rev: '0123456789abcdef', at: '2026-12-01T18:30:00.000Z', scope: 'machine', live: 1,
  sessions: [{
    id: DUEL, kind: 'duel', origin: 'self', phase: 'running', startedAt: '2026-12-01T18:27:46.000Z', step: 'R1b stage 2/4',
    rows: [{ key: 'designer', label: 'designer', role: 'seat', state: 'working', current: 'R1b', tokens, cost, calls: 2 }],
    totals: { tokens, cost },
  }],
  rollups: { byAgent: [], byTask: [], byModel: [{ key: 'anthropic:claude-opus-5-5', label: 'claude-opus-5-5', tokens, cost, calls: 2 }], byProvider: [], local: { key: 'local', label: 'local models', tokens: { ...tokens, input: 0, cacheRead: 0, output: 0 }, cost, calls: 0 } },
  totals: { tokens, cost }, quotas: [], pricing: { missing: [] },
}
const PANE = {
  plugin: 'agent-roundtable',
  component: 'Pane',
  requestId: 'roundtable',
  props: { title: 'Roundtable', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

function engine(on: On, opened: string[]) {
  on('command.register', () => ({ value: { command: 'roundtable-panel' } }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'roundtable' } }))
  on('mcp.call', () => ({ value: { content: [{ type: 'text', text: JSON.stringify(SNAPSHOT) }], isError: false } }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000, percent: 41 }, rateLimits: [{ kind: 'five_hour', percentUsed: 23.5 }] } }))
  on('ui.open', (_, e) => { opened.push(e.id); return { value: { isPlaced: true } } })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  // The test's clock: fixed time, and intervals that never fire on their own.
  on('clock.now', () => ({ value: Date.parse('2026-12-01T18:30:00.000Z') }))
  on('clock.every', () => ({ value: undefined }))
  on('tool.call', () => ({ result: {}, text: JSON.stringify({ id: DUEL, winner: 'A' }) }))
}

test('a duel started through the roundtable tools opens the pane, which shows live cost', async ($, on) => {
  const opened: string[] = []
  engine(on, opened)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__roundtable__start_duel', topic: 'A game', team_a: ['a'], team_b: ['b'], judges: ['c'] } as never)
  expect(opened).toEqual(['roundtable'])
  await $.command.run({ command: 'roundtable-panel', args: '' } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /duel · R1b stage 2\/4/ }))?.text).toBe('● duel · R1b stage 2/4 · 2m14s')
  expect(await ui.find({ type: 'Text', text: /\$0\.0123/ })).toBeDefined()
  await ui.unmount()
})

test('other tools never open the pane', async ($, on) => {
  const opened: string[] = []
  engine(on, opened)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__roundtable__usage' } as never)
  await $.tool.call({ tool: 'mcp__elsewhere__start_duel' } as never)
  expect(opened).toEqual([])
})

test('the tab row fits a narrow pane on one line', async ($, on) => {
  engine(on, [])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 24 }, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'Live' })).toBeDefined()
  await ui.unmount()
})
