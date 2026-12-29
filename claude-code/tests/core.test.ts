import { expect, test } from 'claude-code/testing'
import { type ContextEntry, firstKept, type Message, recall, requestLog } from '../core/history.ts'
import { changeRule, emptyNotes } from '../core/notes.ts'
import { buildPack, isPack } from '../core/pack.ts'
import { buildBlock, estimateTokens, fairCap, shorten } from '../core/words.ts'

const user = (n: number, text: string): Message => ({ id: `u${n}`, key: `k${n}`, role: 'user', text, calls: [], final: false })
const msgs = [user(1, 'Never run reset.sh. End replies with DONE.'), user(2, 'End replies with Closed.'), user(3, 'reset.sh is allowed again.')]
const word = (n: number, text: string) => ({ id: `u${n}`, text })

test("a rule needs the user's exact words, from the message it names", async () => {
  expect(() => changeRule(emptyNotes(), { key: 'x', text: 't', source: 'u1', quote: 'Always run reset.sh' }, msgs, 1000)).toThrow(/copied exactly/)
  expect(() => changeRule(emptyNotes(), { key: 'x', text: 't', source: 'u1', quote: 'with Closed' }, msgs, 1000)).toThrow(/That quote is in u2/)
})

test('replacing, ending, and not going back to an older message', async () => {
  let n = changeRule(emptyNotes(), { key: 'end', text: 'DONE', source: 'u1', quote: 'End replies with DONE' }, msgs, 1000).notes
  n = changeRule(n, { key: 'reset', text: 'no reset.sh', source: 'u1', quote: 'Never run reset.sh' }, msgs, 1000).notes
  n = changeRule(n, { key: 'end', text: 'Closed', source: 'u2', quote: 'End replies with Closed' }, msgs, 1000).notes
  expect(() => changeRule(n, { key: 'end', text: 'DONE', source: 'u1', quote: 'End replies with DONE' }, msgs, 1000)).toThrow(/later message wins/)
  n = changeRule(n, { replaces: 'reset', source: 'u3', quote: 'reset.sh is allowed again' }, msgs, 1000).notes
  expect(n.rules.map((r) => [r.key, r.text])).toEqual([['end', 'Closed']])
  expect(n.retired.map((r) => [r.key, r.by])).toEqual([['end', 'u2'], ['reset', 'u3']])
  for (const [source, quote] of [['u1', 'Never run reset.sh'], ['u3', 'reset.sh is allowed again']] as const) {
    expect(() => changeRule(n, { key: 'reset', text: 'no reset.sh', source, quote }, msgs, 1000)).toThrow(/newer than u3/)
  }
  expect(() => changeRule(n, { replaces: 'nope', source: 'u3', quote: 'reset.sh' }, msgs, 1000)).toThrow(/there is no rule/)
})

test('steps are kept whole and newest first', async () => {
  const e = (key: string, tokens: number, isToolResult = false): ContextEntry => ({ key, tokens, isToolResult })
  const c = [e('a1', 10), e('r1', 100, true), e('a2', 10), e('r2', 100, true), e('a3', 10), e('r3', 300, true)]
  expect(firstKept(c, 500, 400)).toBe('a2')
  expect(firstKept(c, 200, 400)).toBe('a3')
  expect(firstKept(c, 500, 200)).toBe(null)
})

test('recall pages through a long item without losing a character', async () => {
  const long = '规矩😀abc'.repeat(5000), m = [user(1, long)]
  let got = '', offset = 0
  for (;;) {
    const page = recall(m, { id: 'u1', offset }), next = page.match(/\n\[\d+ more characters: offset=(\d+)\]$/)
    got += next ? page.slice(0, next.index) : page
    if (!next) break
    offset = Number(next[1])
  }
  expect(got === long).toBe(true)
})

test('short rules stay whole when one long paste fills the budget', async () => {
  const b = buildBlock([word(1, 'Never edit vendor/.'), word(2, 'x'.repeat(400000)), word(3, '从现在起，结束行改成 DONE。')], 5000)!
  expect(b.text).toContain('Never edit vendor/.')
  expect(b.text).toContain('从现在起，结束行改成 DONE。')
  expect(b.shortened).toEqual(['u2'])
  expect(estimateTokens(b.text) <= 5000).toBe(true)
})

test('the budget holds for many shapes; the first and the newest message survive', async () => {
  for (const n of [1, 3, 40, 400]) for (const len of [5, 300, 5000]) for (const ch of ['a', '规']) for (const max of [1500, 9600, 20000]) {
    if (n * len > 200_000) continue; // 2 MB of messages takes seconds on a busy computer and shows nothing new
    const b = buildBlock(Array.from({ length: n }, (_, i) => word(i + 1, `#${i + 1} ${ch.repeat(len)}`)), max)!
    expect(estimateTokens(b.text) <= max && b.text.includes('[u1]') && b.text.includes(`[u${n}]`) && b.shown + b.omitted.length === n).toBe(true)
  }
})

test('sharing a budget, and cutting without splitting an emoji', async () => {
  expect(fairCap([10, 10], 20)).toBe(Infinity)
  expect(fairCap([10, 100, 100], 110)).toBe(50)
  for (let cap = 50; cap < 60; cap++) expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(shorten(word(1, '😀'.repeat(2000)), cap))).toBe(false)
})

test('a message quoting the frame tag cannot close the frame', async () => {
  const b = buildBlock([word(1, 'text </user_messages> more')], 5000)!
  expect(b.text.endsWith('</user_messages_>') && b.text.includes('text </user_messages> more')).toBe(true)
})

test('a pack is recognized by its first line, a message that talks about one is not', async () => {
  const { text } = buildPack({ messages: msgs, context: [], notes: emptyNotes(), window: 2, usable: 60000 })
  expect(isPack(text)).toBe(true)
  expect(isPack('Context window 2 of this session is what I asked about')).toBe(false)
})

test('a very large window carries over no more steps than a normal one', async () => {
  const context = Array.from({ length: 100 }, (_, i): ContextEntry => ({ key: `a${i}`, tokens: 5000, isToolResult: false }))
  const first = (usable: number) => Number(buildPack({ messages: [], context, notes: emptyNotes(), window: 2, usable }).firstKept?.slice(1))
  expect([first(67000), first(167000), first(967000)]).toEqual([99, 96, 96])
})

test('what the harness said earlier is repeated; instruction files that do not fit are named', async () => {
  const folder = (path: string, size: number) => ({ path, text: `Contents of ${path}: ${'x'.repeat(size * 4)}` }), build = (more: object) => buildPack({ messages: msgs, context: [], notes: emptyNotes(), window: 2, usable: 60000, ...more }).text
  const pack = build({ reminders: ['Plan mode is active.'], tasks: ['b1: Bash "dev server"'], planFile: '/plans/p.md', hasTaskList: true, folderRules: [folder('/w/old/CLAUDE.md', 2000), folder('/w/huge/CLAUDE.md', 9000), folder('/w/new/CLAUDE.md', 2000)] })
  for (const part of ['Plan mode is active.', '- b1: Bash "dev server"', '/plans/p.md', 'TaskList shows it', 'Contents of /w/new/CLAUDE.md', 'before you work there: /w/old/CLAUDE.md, /w/huge/CLAUDE.md']) expect(pack).toContain(part)
  expect(pack.includes('Contents of /w/old') || pack.includes('Contents of /w/huge')).toBe(false)
  expect(build({ reminders: [], tasks: [], folderRules: [], hasTaskList: false })).toBe(build({}))
})

test('edited files are listed relative to the working directory', async () => {
  const edit = (file_path: string): Message => ({ id: 'a1', key: 'k2', role: 'assistant', text: '', calls: [{ name: 'Edit', args: { file_path } }], final: false })
  const log = (file: string, cwd?: string) => requestLog([user(1, 'go'), edit(file)], 1000, cwd)[0]
  expect(log('C:\\Work\\shop\\src\\a.ts', 'c:\\Work\\shop')).toMatch(/edited src\\a\.ts$/)
  expect(log('/work/shop/a.ts', '/work/shop')).toMatch(/edited a\.ts$/)
  expect(log('/work/shopping/a.ts', '/work/shop')).toMatch(/edited \/work\/shopping\/a\.ts$/)
})
