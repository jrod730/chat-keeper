import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Board, Chat, Group, Pick, Row, Settings } from '../types'
import {
  CLOSED_MS, DEFAULTS, EVERY_CHOICES, STOP_CHOICES,
  clampEvery, describe, openLink, parseAppChat, phaseOf, sections, stopLabel, wasServed, withPing,
} from './logic'
import type { AppChat } from './logic'

const PANE = 'chat-keeper'
const TITLE = 'Chats'
const TICK_MS = 5_000
const REPORT_MS = 30_000
const SCAN_MS = 15_000
/** After a ping the API refused, wait this long before trying again. */
const RETRY_MS = 60_000
const UNGROUPED = 'none'
const FOREVER = 'forever'

const board = atom(
  { plugin: 'chat-keeper', key: 'board' } as const,
  { rows: [], groups: [], settings: DEFAULTS } as Board,
  { shape: 'board-1' },
)
const expanded = atom({ plugin: 'chat-keeper', key: 'expanded' } as const, null as string | null)
const isOpen = atom({ plugin: 'chat-keeper', key: 'isOpen' } as const, false)
const showArchived = atom({ plugin: 'chat-keeper', key: 'showArchived' } as const, false)

// Shared between sessions, one key per chat so two sessions never overwrite each other:
//   chat:<session id>  written only by that session
//   pick:<key>, place:<key>  a tick and a group, written by any sidebar
// <key> is the app's id for the chat where it has one, which outlives a new session id.

// This session's own facts. A reload starts them over; the engine still knows the cache.
let isRunning = false
let usedAt: number | null = null
let pings = 0
let pingedAt = 0
let triedAt = 0
/** Set when a ping found no cache; only a real turn clears it. */
let isBlocked = false
let isTicking = false
/** The tick whose opening "." has been sent, so one tick never sends two. */
let startedFor = 0
let isPaneOpen = false
let reportedAt = 0
let reported = ''

let appChats: AppChat[] = []
let scannedAt = 0
const parsed = new Map<string, { mtimeMs: number; chat: AppChat | null }>()

const get = async <T,>($: EngineInterface, key: string) => (await $.store.get(key)) as T | undefined
const keyOf = (id: string) => appChats.find(c => c.id === id)?.localId ?? id
const settingsOf = async ($: EngineInterface): Promise<Settings> => ({ ...DEFAULTS, ...(await get<Settings>($, 'settings')) })

/** Reads the desktop app's chat list: titles, ids and archive marks, nothing else. */
async function scan($: EngineInterface, now: number) {
  if (now - scannedAt < SCAN_MS) return
  scannedAt = now
  const dirs = async (path: string) =>
    (await $.fs.list(path).catch(() => [])).filter(e => e.kind === 'dir').map(e => `${path}/${e.name}`)
  const local = await $.env.get('LOCALAPPDATA')
  const roaming = await $.env.get('APPDATA')
  const homes = [...(local ? await dirs(`${local}/Claude-Data`) : []), ...(roaming ? [`${roaming}/Claude`] : [])]
  const found = new Map<string, AppChat>()
  for (const home of homes)
    for (const account of await dirs(`${home}/claude-code-sessions`))
      for (const org of await dirs(account))
        for (const f of await $.fs.list(org).catch(() => [])) {
          if (f.kind !== 'file' || !/^local_.+\.json$/.test(f.name)) continue
          const path = `${org}/${f.name}`
          let hit = parsed.get(path)
          if (hit?.mtimeMs !== f.mtimeMs) {
            const text = await $.fs.read(path).catch(() => null)
            // A file caught half-written keeps what we had until the next scan.
            const chat = text === null ? null : parseAppChat(text)
            hit = { mtimeMs: chat ? f.mtimeMs : 0, chat: chat ?? hit?.chat ?? null }
            parsed.set(path, hit)
          }
          if (hit.chat) found.set(hit.chat.localId, hit.chat)
        }
  appChats = [...found.values()].sort((a, b) => b.at - a.at)
}

/** This chat's facts as they stand, from the engine's own cache reading and our last ping. */
async function self($: EngineInterface, now: number): Promise<Chat> {
  const usage = await $.session.usage()
  const cache = usage.promptCache
  const ttlMin = cache?.ttl === '5m' ? 5 : 60
  const engineAt = cache?.isWarm && cache.expiresAt ? cache.expiresAt - ttlMin * 60_000 : 0
  const warmAt = isBlocked ? 0 : Math.max(engineAt, pingedAt)
  const cwd = await $.session.cwd()
  return {
    id: await $.session.id(),
    seenAt: now,
    warmAt: warmAt || null,
    ttlMin,
    usedAt,
    contextTokens: usage.context.tokens ?? 0,
    pings,
    isRunning,
    folder: cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd,
  }
}

/** One question over the conversation as it stands. Nothing is added to the chat. */
async function ping($: EngineInterface, chat: Chat, now: number) {
  triedAt = now
  const r = await $.model.fork({ prompt: 'Cache keep-warm ping. Do not think it over. Reply with the single word OK.' })
  if (!r.isAnswered && r.reason === 'nothing-to-fork') {
    isBlocked = true
    return
  }
  const readTokens = r.usage?.cache_read_input_tokens ?? 0
  if (!r.isAnswered && readTokens === 0) return // an API error: try again after RETRY_MS
  pings += 1
  if (wasServed(readTokens, chat.contextTokens)) {
    pingedAt = now
    return
  }
  isBlocked = true
  $.ui.toast('Chat Keeper: this chat was no longer cached, so its timer stopped. Your next message restarts it.')
}

/**
 * The opening message: a real turn, so the timer counts from a refresh the engine
 * itself reports. The note beside it keeps Claude from taking "." as "carry on".
 */
async function start($: EngineInterface, pick: Pick) {
  startedFor = pick.pickedAt
  const note = 'The next message is a single "." sent by the Chat Keeper mod only to refresh the prompt cache. Reply with just ".". Do not use tools and do not continue or start any work.'
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: note }] } }).catch(() => undefined)
  const sent = await $.prompt.submit({ text: '.' })
  if (sent.drop !== undefined) $.ui.toast(`Chat Keeper: could not send "." here (${sent.drop}). Send any message to start the timer.`)
}

async function report($: EngineInterface, chat: Chat, now: number) {
  const facts = JSON.stringify({ ...chat, seenAt: 0 })
  if (facts === reported && now - reportedAt < REPORT_MS) return
  reported = facts
  reportedAt = now
  await $.store.set(`chat:${chat.id}`, chat)
}

async function refresh($: EngineInterface) {
  const now = await $.clock.now()
  const settings = await settingsOf($)
  const groups = (await get<Group[]>($, 'groups')) ?? []
  const isArchivedShown = await read($, showArchived)
  const listed: AppChat[] = appChats.filter(c => isArchivedShown || !c.isArchived)
  const known = new Set(appChats.map(c => c.id))
  const chats = new Map<string, Chat>()
  for (const key of await $.store.keys()) {
    if (!key.startsWith('chat:')) continue
    const chat = await get<Chat>($, key)
    if (!chat) continue
    chats.set(chat.id, chat)
    // A terminal chat is listed only while it runs.
    if (!known.has(chat.id) && now - chat.seenAt <= CLOSED_MS)
      listed.push({ localId: '', id: chat.id, title: `Terminal: ${chat.folder}`, isArchived: false, at: chat.usedAt ?? 0 })
  }
  const rows: Row[] = []
  for (const c of listed) {
    const key = c.localId || c.id
    const pick = await get<Pick>($, `pick:${key}`)
    rows.push({
      id: key,
      localId: c.localId || null,
      title: c.title,
      groupId: (await get<string>($, `place:${key}`)) ?? null,
      isOn: pick?.isOn ?? false,
      everyMin: clampEvery(pick?.everyMin ?? settings.everyMin),
      ...describe(chats.get(c.id), pick, settings, now),
    })
  }
  const next: Board = { rows, groups, settings }
  // Write only what changes on screen, so an idle sidebar is never redrawn.
  if (JSON.stringify(await read($, board)) !== JSON.stringify(next)) await update($, board, () => next)
}

async function tick($: EngineInterface) {
  if (isTicking) return
  isTicking = true
  try {
    const now = await $.clock.now()
    await scan($, now)
    let chat = await self($, now)
    const pick = await get<Pick>($, `pick:${keyOf(chat.id)}`)
    const phase = phaseOf(chat, pick, await settingsOf($), now)
    if (phase === 'start' && !isRunning && pick && startedFor !== pick.pickedAt) {
      // Not awaited: the turn may outlast many ticks.
      void start($, pick).catch(() => $.ui.toast('Chat Keeper: could not send "." here. Send any message to start the timer.'))
    }
    if (phase === 'due' && !isRunning && now - triedAt >= RETRY_MS) {
      await ping($, chat, now)
      chat = await self($, now)
    }
    await report($, chat, now)
    if (isPaneOpen) await refresh($)
  } finally {
    isTicking = false
  }
}

async function setOn($: EngineInterface, rows: Row[], isOn: boolean) {
  const pickedAt = await $.clock.now()
  const { everyMin } = await settingsOf($)
  for (const row of rows) {
    if (row.isOn === isOn) continue
    const old = await get<Pick>($, `pick:${row.id}`)
    await $.store.set(`pick:${row.id}`, { isOn, everyMin: old?.everyMin ?? everyMin, pickedAt: isOn ? pickedAt : (old?.pickedAt ?? 0) } satisfies Pick)
  }
  await refresh($)
}

async function setEvery($: EngineInterface, row: Row, everyMin: number) {
  const old = await get<Pick>($, `pick:${row.id}`)
  await $.store.set(`pick:${row.id}`, { isOn: old?.isOn ?? false, pickedAt: old?.pickedAt ?? 0, everyMin: clampEvery(everyMin) } satisfies Pick)
  await refresh($)
}

/** Changes the group list whole, trying again when another sidebar wrote first. */
async function editGroups($: EngineInterface, fn: (list: Group[]) => Group[]) {
  for (let i = 0; i < 5; i++) {
    const held = await $.store.get('groups', { isVersioned: true })
    const { isSet } = await $.store.set('groups', fn((held.value as Group[] | undefined) ?? []), { ifVersion: held.version })
    if (isSet) break
  }
  await refresh($)
}

/** Full paths, so a program of the same name in the project folder or on PATH is never run instead. */
async function openChat($: EngineInterface, link: string) {
  const { platform } = await $.session.info()
  const windows = (await $.env.get('SystemRoot')) || 'C:\\Windows'
  const argv = platform === 'macos'
    ? ['/usr/bin/open', link]
    : [`${windows}\\System32\\rundll32.exe`, 'url.dll,FileProtocolHandler', link]
  await $.process.run(argv).catch(() => $.ui.toast('Chat Keeper: could not open that chat.'))
}

async function openPane($: EngineInterface) {
  isPaneOpen = true
  await update($, isOpen, () => true)
  // A session with no window to draw in refuses; its timer runs all the same.
  await $.ui.open({ id: PANE, title: TITLE, columns: 48 }).catch(() => undefined)
  await refresh($)
}

/** Shows the sidebar on the person's ask, and keeps it opening by itself from now on. */
async function showPane($: EngineInterface) {
  await $.store.set('isPaneClosed', false)
  scannedAt = 0
  await scan($, await $.clock.now())
  await openPane($)
}

async function hidePane($: EngineInterface) {
  isPaneOpen = false
  await update($, isOpen, () => false)
  await $.store.set('isPaneClosed', true)
  await $.ui.close({ id: PANE })
}

export const register: Register = on => {
  let timer: Timer | null = null

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'chats', description: 'Open the Chats sidebar: group chats and choose which stay cached' })
    const old = await get<Chat>($, `chat:${await $.session.id()}`)
    usedAt = usedAt ?? old?.usedAt ?? null
    timer?.cancel()
    timer = $.clock.every(TICK_MS, () => void tick($))
    if (!(await get<boolean>($, 'isPaneClosed'))) void openPane($)
    return next(e)
  })

  on('command.run', { command: 'chats' }, async $ => {
    await showPane($)
    return { text: 'Chats sidebar opened.' }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      isPaneOpen = false
      await update($, isOpen, () => false)
      if (e.origin.kind === 'person') await $.store.set('isPaneClosed', true)
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) isRunning = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (!e.agentId) {
      isRunning = false
      isBlocked = false
      triedAt = 0
      usedAt = await $.clock.now()
    }
    return done
  })

  // A mod's idle compaction would replace the very context being kept warm.
  on('session.compact', { trigger: 'plugin' }, async ($, e, next) => {
    if (e.agentId) return next(e)
    const now = await $.clock.now()
    const chat = await self($, now)
    const phase = phaseOf(chat, await get<Pick>($, `pick:${keyOf(chat.id)}`), await settingsOf($), now)
    return phase === 'warm' || phase === 'due' || phase === 'start' ? { skip: 'Chat Keeper is keeping this chat cached' } : next(e)
  })

  // cache-meter counts down from real turns alone. Tell it about our pings, so
  // its countdown and its "goes cold" notice stay true.
  on('state.get', { plugin: 'cache-meter', key: 'cache' } as never, async (_$, e, next) => withPing(await next(e), pingedAt))

  // One button beside whatever other mods draw above the message box.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Button } = $.ui.resolve(e)
    const isShown = await read($, isOpen)
    return (
      <Box alignItems="center" gap={2}>
        <Box flexGrow={1} flexShrink={1} flexDirection="column">{await next(e)}</Box>
        <Button key="toggle" label={isShown ? 'Hide chats' : 'Chats'} onPress={() => (isShown ? hidePane($) : showPane($))} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Input, Select, Text } = $.ui.resolve(e)
    const { rows, groups, settings } = await read($, board)
    const open = await read($, expanded)
    const isArchivedShown = await read($, showArchived)
    const show = (id: string) => () => update($, expanded, now => (now === id ? null : id))
    const every = (list: number[]) => [...new Set([...EVERY_CHOICES, ...list])].sort((a, b) => a - b).map(m => ({ value: String(m), label: `${m} min` }))

    const drawRow = (row: Row) => {
      const link = openLink(row.localId)
      return (
        <Box flexDirection="column">
          <Box justifyContent="space-between" alignItems="center" gap={1}>
            <Box alignItems="center" gap={1} flexShrink={1}>
              <Button key={`tick:${row.id}`} plain label={row.isOn ? '☑' : '☐'} onPress={() => setOn($, [row], !row.isOn)} />
              {link ? (
                <Button key={`open:${row.id}`} plain label={row.title} onPress={() => openChat($, link)} />
              ) : (
                <Text wrap="truncate-end">{row.title}</Text>
              )}
            </Box>
            <Box alignItems="center" gap={1} flexShrink={0}>
              <Text size="caption" color={row.color} tabular>{row.status}</Text>
              <Button key={`more:${row.id}`} plain dimColor label={open === row.id ? '▴' : '⋯'} onPress={show(row.id)} />
            </Box>
          </Box>
          {open === row.id && (
            <Box flexDirection="column" paddingLeft={3} gap={1}>
              {row.detail !== '' && <Text size="caption" dimColor>{row.detail}</Text>}
              <Select key={`every:${row.id}`} label="Ping every" value={String(row.everyMin)} options={every([row.everyMin])} onSelect={v => void setEvery($, row, Number(v))} />
              <Select
                key={`group:${row.id}`}
                label="Group"
                value={groups.some(g => g.id === row.groupId) ? row.groupId! : UNGROUPED}
                options={[{ value: UNGROUPED, label: 'Ungrouped' }, ...groups.map(g => ({ value: g.id, label: g.name }))]}
                onSelect={v => void (async () => {
                  await (v === UNGROUPED ? $.store.delete(`place:${row.id}`) : $.store.set(`place:${row.id}`, v))
                  await refresh($)
                })()}
              />
            </Box>
          )}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Box justifyContent="space-between" alignItems="center">
          <Text weight="semibold">{rows.filter(r => r.isOn).length} of {rows.length} kept cached</Text>
          <Button key="options" plain dimColor label={open === 'options' ? 'Hide settings' : 'Settings'} onPress={show('options')} />
        </Box>
        {open === 'options' && (
          <Box flexDirection="column" gap={1}>
            <Select
              key="default-every" label="Timer for newly ticked chats" value={String(settings.everyMin)} options={every([settings.everyMin])}
              onSelect={v => void $.store.set('settings', { ...settings, everyMin: clampEvery(Number(v)) }).then(() => refresh($))}
            />
            <Select
              key="stop-after" label="Stop after no use for" value={settings.stopAfterMin === null ? FOREVER : String(settings.stopAfterMin)}
              options={STOP_CHOICES.map(m => ({ value: m === null ? FOREVER : String(m), label: stopLabel(m) }))}
              onSelect={v => void $.store.set('settings', { ...settings, stopAfterMin: v === FOREVER ? null : Number(v) }).then(() => refresh($))}
            />
            <Button key="archived" label={isArchivedShown ? 'Hide archived chats' : 'Show archived chats'} onPress={async () => {
              await update($, showArchived, v => !v)
              await refresh($)
            }} />
          </Box>
        )}
        {rows.length === 0 && <Text dimColor>Looking for your chats…</Text>}
        {sections(rows, groups).map(({ group, rows: mine }) => {
          if (!group && mine.length === 0) return null
          const isAllOn = mine.length > 0 && mine.every(r => r.isOn)
          const id = group?.id ?? UNGROUPED
          return (
            <Box flexDirection="column">
              <Box justifyContent="space-between" alignItems="center">
                {group ? (
                  <Button key={`fold:${id}`} plain label={`${group.isCollapsed ? '▸' : '▾'} ${group.name} (${mine.length})`}
                    onPress={() => editGroups($, l => l.map(g => (g.id === id ? { ...g, isCollapsed: !g.isCollapsed } : g)))} />
                ) : (
                  <Text weight="semibold">Ungrouped ({mine.length})</Text>
                )}
                <Box gap={1}>
                  {mine.length > 0 && <Button key={`all:${id}`} plain dimColor label={isAllOn ? 'Untick all' : 'Tick all'} onPress={() => setOn($, mine, !isAllOn)} />}
                  {group && <Button key={`edit:${id}`} plain dimColor label={open === id ? '▴' : '⋯'} onPress={show(id)} />}
                </Box>
              </Box>
              {group && open === id && (
                <Box flexDirection="column" paddingLeft={3} gap={1}>
                  <Input key={`name:${id}`} label="Name" value={group.name} submitLabel="rename" onSubmit={v => {
                    if (v.trim()) void editGroups($, l => l.map(g => (g.id === id ? { ...g, name: v.trim().slice(0, 60) } : g)))
                  }} />
                  <Button key={`drop:${id}`} label="Delete group (keeps its chats)" onPress={() => editGroups($, l => l.filter(g => g.id !== id))} />
                </Box>
              )}
              {group?.isCollapsed ? null : mine.map(drawRow)}
            </Box>
          )
        })}
        <Input key="new-group" placeholder="New group name" submitLabel="add" value="" onSubmit={v => {
          const name = v.trim().slice(0, 60)
          if (name) void (async () => {
            const id = `g${await $.clock.now()}`
            await editGroups($, l => [...l, { id, name, isCollapsed: false }])
          })()
        }} />
      </Box>
    )
  })
}
