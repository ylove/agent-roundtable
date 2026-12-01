// Types for logic.js (plain JavaScript, so Node tests can import it without a build step).
export type ToolKind = 'start' | 'step' | 'end'
export interface RoundtableTool { server: string; tool: string; kind: ToolKind }
export interface Watch {
  inflight: number
  watched: Map<string, { finished: boolean; missing: number; seen: boolean }>
  openedBy: 'auto' | 'person' | undefined
  dismissed: Set<string>
  lastChange: number
}
export interface Tab { id: string; full: string; short: string; initial: string }
export interface TabRow { items: Array<{ id: string; label: string; active: boolean }>; sep: string; more: number; text: string }
export interface PaneLine { text: string; tone?: 'dim' | 'bold' | 'warn' }
export const START_TOOLS: readonly string[]
export const STEP_TOOLS: readonly string[]
export const END_TOOLS: readonly string[]
export const TABS: readonly Tab[]
export function roundtableTool(name: unknown): RoundtableTool | undefined
export function sessionIds(text: unknown): string[]
export function newWatch(): Watch
export function toolStarted(w: Watch, call: RoundtableTool, now: number, autoOpen?: boolean): boolean
export function toolFinished(w: Watch, call: RoundtableTool, resultText: string, now: number): void
export function snapshotSeen(w: Watch, snapshot: unknown, now: number): void
export function allDone(w: Watch): boolean
export function shouldAutoClose(w: Watch, paneOpen: boolean, now: number, lingerMs: number): boolean
export function personClosed(w: Watch): void
export function reopenAllowed(w: Watch, resultText: string): boolean
export function bandVisible(w: Watch, paneOpen: boolean, live: number): boolean
export function fitTabs(width: number, activeId: string, tabs?: readonly Tab[]): TabRow
export function tokens(n: number): string
export function elapsed(ms: number): string
export function cut(text: unknown, width: number): string
export function paneLines(snapshot: unknown, host: unknown, tab: string, width: number, now: number): PaneLine[]
