// Pure rules: when a chat is pinged, and what its row says.
import type { Chat, Group, Pick, Row, Settings } from '../types'

const MIN = 60_000
/** The longest prompt cache Claude offers. It restarts on every use. */
export const CACHE_MIN = 60
/** Longest timer allowed: leaves 5 minutes for a late or retried ping. */
export const MAX_EVERY_MIN = 55
export const EVERY_CHOICES = [10, 20, 30, 40, 50, 55]
export const STOP_CHOICES: Array<number | null> = [60, 120, 240, 480, 720, 1440, null]
export const DEFAULTS: Settings = { everyMin: 50, stopAfterMin: 240 }
/** A session reports every 30 s; this long without a report means it is not running. */
export const CLOSED_MS = 100_000

export const clampEvery = (n: number) =>
  Number.isFinite(n) ? Math.min(MAX_EVERY_MIN, Math.max(5, Math.round(n))) : DEFAULTS.everyMin

/** The timer a chat really runs on: the person's choice, held inside its cache's life. */
export const everyFor = (everyMin: number, ttlMin: number) => Math.min(clampEvery(everyMin), ttlMin >= CACHE_MIN ? MAX_EVERY_MIN : ttlMin - 1)

export type Phase =
  | 'closed' // its session is not running
  | 'cold' // no live cache; the next message starts one
  | 'start' // just ticked: send the opening "." now
  | 'off' // cached, not ticked
  | 'done' // ticked, but past the stop-after limit
  | 'warm' // ticked, timer counting down
  | 'due' // ticked, ping now

/** Ticked, and the chat has had no turn since: its opening "." is still to come. */
export const needsStart = (chat: Chat | undefined, pick: Pick | undefined) =>
  pick?.isOn === true && (chat?.usedAt ?? 0) < pick.pickedAt

export function phaseOf(chat: Chat | undefined, pick: Pick | undefined, s: Settings, now: number): Phase {
  if (!chat || now - chat.seenAt > CLOSED_MS) return 'closed'
  if (needsStart(chat, pick) && (s.stopAfterMin === null || now < pick!.pickedAt + s.stopAfterMin * MIN)) return 'start'
  if (chat.warmAt === null || now - chat.warmAt >= chat.ttlMin * MIN) return 'cold'
  if (!pick?.isOn) return 'off'
  if (s.stopAfterMin !== null && now >= Math.max(chat.usedAt ?? 0, pick.pickedAt) + s.stopAfterMin * MIN) return 'done'
  return now - chat.warmAt >= everyFor(pick.everyMin, chat.ttlMin) * MIN ? 'due' : 'warm'
}

/** A ping counts only if the cache served at least half of the conversation. */
export const wasServed = (readTokens: number, contextTokens: number) =>
  readTokens > 0 && readTokens >= contextTokens * 0.5

export const mins = (ms: number) => {
  const m = Math.max(1, Math.ceil(ms / MIN))
  return m >= 120 ? `${Math.round(m / 60)}h` : `${m}m`
}

export const stopLabel = (m: number | null) => (m === null ? 'Until unticked' : `${m / 60} hour${m === 60 ? '' : 's'}`)

export function describe(
  chat: Chat | undefined, pick: Pick | undefined, s: Settings, now: number,
): { status: string; color: Row['color']; detail: string } {
  const isOn = pick?.isOn ?? false
  const every = everyFor(pick?.everyMin ?? s.everyMin, chat?.ttlMin ?? CACHE_MIN)
  const p = phaseOf(chat, pick, s, now)
  const size = chat?.contextTokens ? `${Math.round(chat.contextTokens / 1000)}k tokens` : ''
  const pings = chat?.pings ? `${chat.pings} ping${chat.pings === 1 ? '' : 's'}` : ''
  const facts = (...more: string[]) => [...more, size, pings].filter(Boolean).join(' · ')
  const left = chat?.warmAt ? chat.warmAt + chat.ttlMin * MIN - now : 0
  switch (p) {
    case 'closed':
      return { status: isOn ? 'waiting' : 'not running', color: 'inactive', detail: isOn ? (needsStart(chat, pick) ? 'Open this chat: it then sends "." and starts its timer.' : 'Open this chat and send a message to start its timer.') : facts() }
    case 'cold':
      return { status: isOn ? 'waiting' : 'cold', color: 'inactive', detail: isOn ? 'Not cached now. Its timer starts after your next message there.' : facts() }
    case 'start':
      return { status: 'starting', color: 'success', detail: chat?.isRunning ? 'In use now. Its timer starts when this turn ends.' : 'Sending "." to start the timer.' }
    case 'off':
      return { status: `expires ${mins(left)}`, color: 'inactive', detail: facts() }
    case 'done':
      return { status: 'time up', color: 'warning', detail: 'Reached the stop-after limit. Your next message there restarts it.' }
    case 'due':
      return { status: chat?.isRunning ? 'in use' : 'pinging', color: 'success', detail: facts(`every ${every}m`) }
    case 'warm':
      return { status: `ping in ${mins(chat!.warmAt! + every * MIN - now)}`, color: 'success', detail: facts(`every ${every}m`) }
  }
}

/** The fields the sidebar takes from one of the desktop app's chat files. */
export type AppChat = { localId: string; id: string; title: string; isArchived: boolean; at: number }

export function parseAppChat(text: string): AppChat | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>
    if (typeof j.sessionId !== 'string' || typeof j.cliSessionId !== 'string') return null
    return {
      localId: j.sessionId,
      id: j.cliSessionId,
      title: typeof j.title === 'string' && j.title.trim() ? j.title.trim() : 'Untitled chat',
      isArchived: j.isArchived === true,
      at: typeof j.lastActivityAt === 'number' ? j.lastActivityAt : 0,
    }
  } catch {
    return null
  }
}

/** The app link for a chat; null for an id that is not the app's own shape. */
export const openLink = (localId: string | null) =>
  localId && /^local_[0-9a-f-]{36}$/i.test(localId) ? `claude://claude.ai/epitaxy/${localId}` : null

/** cache-meter's cache record with our ping counted as its last refresh, when ours is later. */
export function withPing<T>(read: T, pingedAt: number): T {
  const r = read as { value?: { value?: { warmAt?: number | null } } }
  const cache = r.value?.value
  if (!cache || typeof cache.warmAt !== "number" || pingedAt <= cache.warmAt) return read
  return { ...r, value: { ...r.value, value: { ...cache, warmAt: pingedAt, isWarned: false } } } as T
}

/** Rows by group in the person's order, ungrouped last; a deleted group's chats fall back to ungrouped. */
export function sections(rows: Row[], groups: Group[]): Array<{ group: Group | null; rows: Row[] }> {
  const known = new Set(groups.map(g => g.id))
  return [
    ...groups.map(group => ({ group, rows: rows.filter(r => r.groupId === group.id) })),
    { group: null, rows: rows.filter(r => r.groupId === null || !known.has(r.groupId)) },
  ]
}
