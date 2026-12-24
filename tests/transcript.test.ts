import { expect, test } from 'claude-code/testing'
import { USER_SHELL } from '../core/history.ts'
import { type InView, lastSummary, mismatch, parseRow, type Row, toMessages } from '../hooks/transcript.ts'

// Rows as Claude Code 2.1.354 writes them, reduced to the fields that are read.
const user = (uuid: string, parentUuid: string | null, content: unknown, more = {}) => ({ type: 'user', uuid, parentUuid, message: { role: 'user', content }, ...more })
const says = (uuid: string, parentUuid: string, id: string, block: Record<string, unknown>, stop = 'tool_use', more = {}) => ({ type: 'assistant', uuid, parentUuid, message: { id, role: 'assistant', content: [block], stop_reason: stop }, ...more })
const text = (t: string) => ({ type: 'text', text: t })
const use = (id: string, name: string, input = {}) => ({ type: 'tool_use', id, name, input })
const result = (uuid: string, parentUuid: string, id: string, content: unknown, more = {}) => user(uuid, parentUuid, [{ type: 'tool_result', tool_use_id: id, content }], more)
const load = (list: object[]) => new Map(list.map((r) => parseRow(JSON.stringify(r))).filter((r): r is Row => !!r).map((r) => [r.uuid, r]))
const seen = (id: string, role: 'user' | 'assistant' = 'user', t = ''): InView => ({ role, text: t, toolUses: [], id })
const read = (list: object[], ...view: InView[]) => toMessages(load(list), view, (n) => n).map((m) => `${m.id} ${m.tool ? `${m.tool}: ` : ''}${m.text}${m.calls.map((c) => ` <${c.name}>`).join('')}${m.final ? ' (final)' : ''}`)

const turn = [
  user('p1', null, 'Fix a.txt'), says('a1', 'p1', 'm1', text('I look.')), says('a2', 'a1', 'm1', use('t1', 'Read')), says('a3', 'a1', 'm1', use('t2', 'Bash')),
  result('r1', 'a2', 't1', 'hello'), result('r2', 'a3', 't2', [text('ok'), { type: 'image', source: {} }]), says('a4', 'r2', 'm2', text('Done.'), 'end_turn'),
]

test('one reply in several rows is one message, with its calls and results', async () => {
  expect(read(turn, seen('a4', 'assistant'))).toEqual(['u1 Fix a.txt', 'a1 I look. <Read> <Bash>', 'r1 Read: hello', 'r2 Bash: ok\n[image, no longer in view]', 'a2 Done. (final)'])
})

test('what the user typed while Claude worked is kept, a finished background task is not the user', async () => {
  const mid = { type: 'attachment', uuid: 'q1', parentUuid: 'r2', attachment: { type: 'queued_command', prompt: 'Also b.txt', commandMode: 'prompt' } }
  const task = { type: 'attachment', uuid: 'q2', parentUuid: 'q1', attachment: { type: 'queued_command', prompt: 'task 7 finished', commandMode: 'task-notification' } }
  expect(read([...turn.slice(0, 6), mid, task], seen('r2'))).toEqual(['u1 Fix a.txt', 'a1 I look. <Read> <Bash>', 'r1 Read: hello', 'r2 Bash: ok\n[image, no longer in view]', 'u2 Also b.txt', 'r3 background task: task 7 finished'])
})

test('a prompt that the user took back is left out', async () => {
  const back = [...turn, user('p2', 'a4', 'WRONG IDEA'), says('a5', 'p2', 'm3', text('Okay.'), 'end_turn'), user('p3', 'a4', 'Now c.txt')]
  expect(read(back, seen('p3')).filter((x) => x.startsWith('u'))).toEqual(['u1 Fix a.txt', 'u2 Now c.txt'])
})

test('rows that a compaction copied are not counted twice', async () => {
  const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null, logicalParentUuid: 'a4' }
  const pack = user('k', 'b', 'Context window 2 of this session. Older messages were removed from view, not summarized; the rest')
  const copies = [{ ...turn[4], uuid: 'r1c', copyOf: 'r1' }, { ...turn[6], uuid: 'a4c', parentUuid: 'r1c', copyOf: 'a4' }]
  const rows = load([...turn, boundary, pack, ...copies, user('p2', 'a4c', 'Next')]), all = toMessages(rows, [seen('p2')], (n) => n)
  expect(all.map((m) => m.id)).toEqual(['u1', 'a1', 'r1', 'r2', 'a2', 'u2'])
  expect(all.find((m) => m.id === 'a2')?.key).toBe('a4c')
})

test('texts that Claude Code writes itself are not the words of the user', async () => {
  const rows = [
    user('x1', null, 'Hello'), user('x2', 'x1', '<local-command-caveat>…</local-command-caveat>', { isMeta: true }), user('x3', 'x2', '<command-name>/model</command-name>'), user('x4', 'x3', '<local-command-stdout>set</local-command-stdout>'),
    user('x5', 'x4', '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>b.txt</command-args>'), user('x6', 'x5', [text('Base directory for this skill')], { isMeta: true }),
    user('x7', 'x6', '<bash-input>ls</bash-input>'), user('x8', 'x7', '<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>'), user('x9', 'x8', [text('[Request interrupted by user]')]),
    user('y1', 'x9', 'please check b.txt', { isMeta: true, origin: { kind: 'peer' } }), user('y2', 'y1', 'Go on'),
    user('y3', 'y2', '<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>all tests pass</command-args>'), user('y4', 'y3', 'A session-scoped Stop hook is now active', { isMeta: true }),
  ]
  expect(read(rows, seen('y4'))).toEqual(['u1 Hello', 'u2 /review b.txt', `r1 ${USER_SHELL}: $ ls`, `r2 ${USER_SHELL}: a.txt`, 'u3 (sent by another Claude session, not by the user)\nplease check b.txt', 'u4 Go on', 'u5 /goal all tests pass'])
})

test('the newest messages count before they are in the file; a changed format is noticed', async () => {
  const fresh: InView = { role: 'assistant', text: 'Second', toolUses: [{ tool_use_id: 't9', tool: 'Bash', input: { command: 'ls' } }], id: 'new' }
  expect(read(turn, seen('a4', 'assistant'), fresh).at(-1)).toBe('a3 Second <Bash>')
  expect(mismatch(load(turn), [seen('p1', 'user', 'Fix a.txt'), seen('a4', 'assistant', 'Done.'), fresh])).toBe(undefined)
  expect(mismatch(load(turn), [{ ...seen('a4', 'assistant'), toolUses: fresh.toolUses }])).toMatch(/reads differently/)
  expect(mismatch(load(turn), Array.from({ length: 20 }, (_, i) => seen(`z${i}`)))).toMatch(/0 of 20/)
  // A reply with many calls is written when it has ended.
  const running = Array.from({ length: 30 }, (_, i) => seen(`n${i}`, 'assistant'))
  expect(mismatch(load(turn), [seen('p1', 'user', 'Fix a.txt'), ...running])).toBe(undefined)
  expect(mismatch(load(turn), [seen('p1', 'user', 'Fix a.txt'), ...running, seen('z', 'user', 'Next')])).toMatch(/1 of 32/)
  expect(mismatch(new Map(), [])).toBe(undefined)
})

test('a summary of Claude Code is passed on until a pack replaces it', async () => {
  const summary = user('s', 'a4', 'This session is being continued …', { isCompactSummary: true }), pack = user('k', 's', 'Context window 2 of this session. Older messages were removed from view, not summarized; the rest')
  expect(lastSummary(load([...turn, summary]))).toBe('This session is being continued …')
  expect(lastSummary(load([...turn, summary, pack]))).toBe(undefined)
})

test('lines that are cut, foreign or from a subagent are ignored', async () => {
  for (const line of ['', '{"uuid": "x", "type": "us', '{"type":"queue-operation"}', JSON.stringify(user('s', null, 'x', { isSidechain: true }))]) expect(parseRow(line)).toBe(undefined)
})
