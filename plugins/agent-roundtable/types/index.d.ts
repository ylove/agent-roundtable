// The Roundtable pane's state: the last observability snapshot, the host's quota and context, the tab shown.
// The snapshot is the `observe` tool's result (see the agent-roundtable docs); only the fields the pane
// reads are named here.

export type PaneTab = 'live' | 'agents' | 'tasks' | 'models' | 'quota'

export interface PaneQuota {
  window: string
  pct: number
  resetsAt?: string
  sinceStart?: number
}

export interface PaneHost {
  quotas: PaneQuota[]
  context?: { pct: number; window?: number }
}

export interface PaneSnapshot {
  v: 1
  rev: string
  at: string
  live: number
  sessions: unknown[]
  rollups: { byAgent: unknown[]; byTask: unknown[]; byModel: unknown[]; byProvider: unknown[]; local?: unknown }
  totals: { tokens: unknown; cost: { text: string } }
  quotas?: PaneQuota[]
  host?: unknown
  pricing?: { missing: Array<{ provider: string; model: string }>; hint?: string }
}

declare module 'claude-code' {
  interface PluginState {
    'agent-roundtable': {
      snapshot: Shaped<PaneSnapshot | null>
      host: Shaped<PaneHost | null>
      tab: Shaped<PaneTab>
      notice: Shaped<string>
    }
  }
}
