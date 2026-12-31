import { expect, mock, test } from 'claude-code/testing'

import type { Chat, Pick } from '../types'
import { DEFAULTS, clampEvery, describe as say, everyFor, openLink, parseAppChat, phaseOf, wasServed, withPing } from './logic'

const MIN = 60_000
const T0 = 1_800_000_000_000
const A = 'local_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = 'local_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

const chat = (over: Partial<Chat> = {}): Chat => ({
  id: 'a', seenAt: T0, warmAt: T0, ttlMin: 60, usedAt: T0, contextTokens: 200_000, pings: 0, isRunning: false, folder: 'x', ...over,
})
const pick = (over: Partial<Pick> = {}): Pick => ({ isOn: true, everyMin: 50, pickedAt: T0, ...over })
const at = (m: number, c: Partial<Chat> = {}, p?: Partial<Pick>, s = DEFAULTS) =>
  phaseOf(chat({ seenAt: T0 + m * MIN, ...c }), pick(p), s, T0 + m * MIN)

test('timer: counts from its own start, on its own length', async () => {
  expect(at(49)).toBe('warm')
  expect(at(50)).toBe('due')
  expect(at(20, {}, { everyMin: 20 })).toBe('due')
  expect(at(20, {}, { everyMin: 30 })).toBe('warm')
})
test('a fresh tick asks for the opening ".", cached or not, until a turn has run', async () => {
  const ticked = { pickedAt: T0 + 30 * MIN }
  expect(at(30, {}, ticked)).toBe('start')
  expect(at(30, { warmAt: null }, ticked)).toBe('start')
  expect(at(31, { warmAt: T0 + 30 * MIN, usedAt: T0 + 31 * MIN }, ticked)).toBe('warm')
  expect(at(30 + 241, {}, ticked)).toBe('cold') // opened long after the tick: no surprise message
})
test('the timer can never pass the cache limit', async () => {
  expect(clampEvery(240)).toBe(55)
  expect(clampEvery(NaN)).toBe(50)
  expect(everyFor(50, 60)).toBe(50)
  expect(everyFor(50, 5)).toBe(4)
})
test('an expired, unticked, closed or timed-out chat is never due', async () => {
  expect(at(60)).toBe('cold')
  expect(at(55, {}, { isOn: false })).toBe('off')
  expect(at(55, { seenAt: T0 })).toBe('closed')
  expect(at(241, { warmAt: T0 + 190 * MIN })).toBe('done')
  expect(at(241, { warmAt: T0 + 190 * MIN }, {}, { ...DEFAULTS, stopAfterMin: null })).toBe('due')
})
test('row words, served check, app file and link', async () => {
  expect(say(chat(), pick(), DEFAULTS, T0 + MIN).status).toBe('ping in 49m')
  expect(say(chat(), undefined, DEFAULTS, T0 + MIN).status).toBe('expires 59m')
  expect(wasServed(190_000, 200_000)).toBe(true)
  expect(wasServed(20_000, 200_000)).toBe(false)
  expect(parseAppChat('{"half')).toBe(null)
  expect(openLink(A)).toBe(`claude://claude.ai/epitaxy/${A}`)
  expect(openLink('local_x & calc')).toBe(null)
})

/** The world beneath the mod: the app's two chats, this session being chat A. */
function world(on: any, store: Record<string, unknown> = {}) {
  const clock = mock.clock(on, { now: T0 })
  mock.store(on, { ...store })
  mock.env(on, { LOCALAPPDATA: 'L', SystemRoot: 'D:\\Win' })
  const w = { clock, platform: 'windows', pings: 0, dots: 0, closed: 0, notes: 0, submit: null as null | (() => Promise<unknown>), opened: [] as string[][], read: 200_000, expiresAt: T0 + 60 * MIN }
  const file = (id: string, cli: string, title: string) => JSON.stringify({ sessionId: id, cliSessionId: cli, title, lastActivityAt: 1 })
  const dir = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false })
  const tree: Record<string, unknown[]> = {
    'L/Claude-Data': [dir('p')], 'L/Claude-Data/p/claude-code-sessions': [dir('acct')], 'L/Claude-Data/p/claude-code-sessions/acct': [dir('org')],
    'L/Claude-Data/p/claude-code-sessions/acct/org': [A, B].map(n => ({ name: `${n}.json`, kind: 'file', size: 9, mtimeMs: 5, isLink: false })),
  }
  on('fs.list', (_: unknown, e: any) => ({ value: tree[e.path.replaceAll("\\", "/").replace(/^.*\/L\//, "L/")] ?? [] }))
  on('fs.read', (_: unknown, e: any) => ({ value: e.path.includes(A) ? file(A, 'cli-a', 'Alpha chat') : file(B, 'cli-b', 'Beta chat') }))
  on('command.register', () => ({ value: { command: 'chats' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => { w.closed += 1; return { value: undefined } as any })
  on('ui.toast', () => ({ value: undefined }))
  on('turn.start', (_: unknown, e: any) => ({ turnId: e.turnId }))
  on('turn.complete', (_: unknown, e: any) => ({ text: e.answer }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'cli-a' }))
  on('session.cwd', () => ({ value: 'C:\\work\\repo' }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: w.platform } }))
  on('session.usage', () => ({
    value: {
      startedAt: T0, rateLimits: [], context: { tokens: 200_000, window: 1_000_000 },
      promptCache: { isWarm: clock.now() < w.expiresAt, expiresAt: w.expiresAt, ttl: '1h' },
    },
  }))
  on('model.fork', () => {
    w.pings += 1
    return { value: { isAnswered: true, text: 'OK', usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: w.read, cache_creation_input_tokens: 0 } } }
  })
  on('session.append', (_: unknown, e: any, next: any) => {
    if (JSON.stringify(e.message).includes('Do not use tools')) w.notes += 1
    return next(e)
  })
  on('prompt.submit', async (_: unknown, e: any) => {
    expect(e.text).toBe('.')
    w.dots += 1
    await w.submit?.()
    return { text: e.text }
  })
  on('process.run', (_: unknown, e: any) => {
    w.opened.push([...e.argv])
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  return w
}
const PANE = {
  plugin: 'chat-keeper', component: 'Pane', requestId: 'chat-keeper',
  props: { title: 'Chats', isFocused: false, bodyColumns: 48, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const
const MSGS = [{ role: "user", text: "hi", toolUses: [] }] as any
/** A chat that has already had a turn since it was ticked. */
const USED = { 'chat:cli-a': chat({ id: 'cli-a' }) }
/** One whole turn: it refreshes the cache, as the engine reports it. */
async function turn($: any, w: any, during?: () => Promise<unknown>) {
  await $.turn.start({ text: '.', turnId: 't' })
  await during?.()
  w.expiresAt = w.clock.now() + 60 * MIN
  await $.turn.complete({ answer: '.', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't' })
}
const START = { cwd: '/', surface: 'desktop', isInteractive: true } as const

// These run on a 10-minute timer: the 50, 55 and 60 minute edges are checked above.
const TEN = { settings: { everyMin: 10, stopAfterMin: 240 } }

test("nothing ticked: no pings", async ($, on) => {
  const w = world(on, TEN)
  await $.session.start(START)
  await w.clock.advance(15 * MIN)
  expect([w.dots, w.pings]).toEqual([0, 0])
})

test("ticking sends one \".\", and the timer runs from that turn", async ($, on) => {
  const w = world(on, TEN)
  await $.session.start(START)
  await w.clock.advance(4 * MIN)
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await ui.press({ key: `tick:${A}` })
  await w.clock.advance(10_000)
  expect([w.dots, w.notes, w.pings]).toEqual([1, 1, 0])
  await turn($, w)
  await w.clock.advance(9 * MIN)
  expect(w.pings).toBe(0) // the timer counts from the "." turn
  await w.clock.advance(2 * MIN)
  expect(w.pings).toBe(1)
  expect(w.dots).toBe(1) // one tick, one "."
  await ui.unmount()
})

test("a chat whose cache expired is sent its \".\" too", async ($, on) => {
  const w = world(on, TEN)
  w.expiresAt = T0 - MIN
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await ui.press({ key: `tick:${A}` })
  await w.clock.advance(10_000)
  expect([w.dots, w.pings]).toEqual([1, 0])
  await ui.unmount()
})

test("ticked mid-turn: no \".\", the turn itself starts the timer", async ($, on) => {
  const w = world(on, TEN)
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await turn($, w, async () => {
    await ui.press({ key: `tick:${A}` })
    await w.clock.advance(MIN)
  })
  await w.clock.advance(9 * MIN)
  expect([w.dots, w.pings]).toEqual([0, 0])
  await w.clock.advance(2 * MIN)
  expect([w.dots, w.pings]).toEqual([0, 1])
  await ui.unmount()
})

test("a changed timer takes hold; unticking stops it", async ($, on) => {
  const w = world(on, { ...USED, [`pick:${A}`]: pick({ everyMin: 50 }) })
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await ui.press({ key: `more:${A}` })
  await ui.select({ key: `every:${A}`, value: "10" })
  await w.clock.advance(11 * MIN)
  expect(w.pings).toBe(1)
  await ui.press({ key: `tick:${A}` })
  await w.clock.advance(12 * MIN)
  expect(w.pings).toBe(1)
  await ui.unmount()
})

test("ticking another chat never pings this one", async ($, on) => {
  const w = world(on, TEN)
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" })
  await ui.press({ key: `tick:${B}` })
  await w.clock.advance(15 * MIN)
  expect([w.dots, w.pings]).toEqual([0, 0])
  await ui.unmount()
})

test("a ping the cache did not serve stops the timer", async ($, on) => {
  const w = world(on, { ...USED, [`pick:${A}`]: pick({ everyMin: 10 }) })
  w.read = 1_000
  await $.session.start(START)
  await w.clock.advance(23 * MIN)
  expect(w.pings).toBe(1) // a served one would have pinged twice by now
})

test('groups: create, move a chat in, tick all, delete keeps the chat', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.advance(5_000)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.input({ key: 'new-group', text: 'Work' })
    const fold = await ui.find({ type: 'Button', text: /Work \(0\)/ })
    expect(fold).toBeDefined()
    const id = `g${w.clock.now()}`
    await ui.press({ key: `more:${B}` })
    await ui.select({ key: `group:${B}`, value: id })
    expect(await ui.find({ type: 'Button', text: /Work \(1\)/ })).toBeDefined()
    await ui.press({ key: `all:${id}` })
    expect((await ui.find({ key: `tick:${B}` }))?.text).toBe('☑')
    expect((await ui.find({ key: `tick:${A}` }))?.text).toBe('☐')
    await ui.press({ key: `all:${id}` })
    await ui.press({ key: `edit:${id}` })
    await ui.press({ key: `drop:${id}` })
    expect(await ui.find({ type: 'Button', text: /Work/ })).toBeUndefined()
    expect(await ui.find({ key: `tick:${B}` })).toBeDefined()
    await ui.unmount()
    await w.clock.advance(1_000)
  }
})

test('a title opens that chat in the app', async ($, on) => {
  const w = world(on)
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `open:${B}` })
  expect(w.opened).toEqual([['D:\\Win\\System32\\rundll32.exe', 'url.dll,FileProtocolHandler', `claude://claude.ai/epitaxy/${B}`]])
  await ui.unmount()
})
test('on a Mac, a title opens through the system opener', async ($, on) => {
  const w = world(on)
  w.platform = 'macos'
  await $.session.start(START)
  await w.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `open:${B}` })
  expect(w.opened).toEqual([['/usr/bin/open', `claude://claude.ai/epitaxy/${B}`]])
  await ui.unmount()
})

test('idle compaction is held off for a ticked chat only', async ($, on) => {
  const w = world(on, { ...USED, [`pick:${A}`]: pick() })
  on('session.compact', () => ({ messages: MSGS, tokensAfter: 5 }))
  await $.session.start(START)
  await w.clock.advance(5_000)
  expect((await $.session.compact({ trigger: 'plugin', messages: MSGS })).skip).toBe('Chat Keeper is keeping this chat cached')
  expect((await $.session.compact({ trigger: 'manual', messages: MSGS })).skip).toBeUndefined()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  await ui.press({ key: `tick:${A}` })
  expect((await $.session.compact({ trigger: 'plugin', messages: MSGS })).skip).toBeUndefined()
  await ui.unmount()
})

test("cache-meter counts our later ping, and nothing else changes", async () => {
  const held = { value: { shape: "cache-1", value: { warmAt: 100, isWarned: true, model: "m" } }, version: 3 }
  expect(withPing(held, 50)).toBe(held)
  expect(withPing(held, 200)).toEqual({ value: { shape: "cache-1", value: { warmAt: 200, isWarned: false, model: "m" } }, version: 3 })
  expect(withPing({ value: undefined, version: 0 }, 200)).toEqual({ value: undefined, version: 0 })
})

test("the button hides and shows the sidebar, and keeps other mods' rows", async ($, on) => {
  const w = world(on)
  on("ui.render", { component: "AbovePrompt" }, ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>other mod</Text>
  })
  await $.session.start(START)
  await w.clock.advance(5_000)
  for (const surface of ["desktop", "terminal"] as const) {
    const ui = await $.ui.mount({ plugin: "chat-keeper", component: "AbovePrompt", surface, props: { hasSurvey: false } } as any)
    const label = async () => (await ui.find({ key: "toggle" }))?.text
    expect(await ui.find({ type: "Text", text: /other mod/ })).toBeDefined()
    expect(await label()).toBe("Hide chats")
    await ui.press({ key: "toggle" })
    expect(await label()).toBe("Chats")
    await ui.press({ key: "toggle" })
    expect(await label()).toBe("Hide chats")
    await ui.unmount()
  }
  expect(w.closed).toBe(2)
})
