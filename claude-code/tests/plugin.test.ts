import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// The engine beneath the plugin: a session file, the messages in view and how full the window is.
const NOTES = 'mcp__still-stands__notes', RECALL = 'mcp__still-stands__recall'
const big = 'log line 4711\n'.repeat(4000)
const ROWS = [
  { type: 'user', uuid: 'p1', parentUuid: null, message: { content: 'Fix a.txt. End every reply with DONE.' } },
  { type: 'assistant', uuid: 'a1', parentUuid: 'p1', message: { id: 'm1', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'a.txt' } }] } },
  { type: 'user', uuid: 'r1', parentUuid: 'a1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: big }] } },
  { type: 'assistant', uuid: 'a2', parentUuid: 'r1', message: { id: 'm2', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Fixed. DONE' }] } },
  { type: 'user', uuid: 'p2', parentUuid: 'a2', message: { content: 'From now on end with KLAAR. Now b.txt.' } },
]
const VIEW = [
  { role: 'user', text: 'Fix a.txt. End every reply with DONE.', toolUses: [], handle: 'p1' },
  { role: 'assistant', text: '', toolUses: [{ tool_use_id: 't1', tool: 'Read', input: { file_path: 'a.txt' } }], handle: 'a1' },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 't1', text: big, isError: false, result: big }], handle: 'r1' },
  { role: 'assistant', text: 'Fixed. DONE', toolUses: [], handle: 'a2' },
  { role: 'user', text: 'From now on end with KLAAR. Now b.txt.', toolUses: [], handle: 'p2' },
] as const

function engine(on: On, { file = ROWS.map((r) => JSON.stringify(r)).join('\n') + '\n', path = '/s/one.jsonl', tokens = 30000, view = VIEW as readonly any[] } = {}) {
  let data = new TextEncoder().encode(file)
  const toasts: string[] = [], grow = (...rows: object[]) => { data = new TextEncoder().encode(new TextDecoder().decode(data) + rows.map((r) => JSON.stringify(r)).join('\n') + '\n') }
  on('tool.register', (_: unknown, e: any) => ({ value: { tool: `mcp__still-stands__${e.name}` } }) as any)
  on('command.register', () => ({ value: { command: 'still-stands' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('session.info', () => ({ value: { transcriptPath: path, platform: 'linux' } }) as any)
  on('session.cwd', () => ({ value: '/work' }) as any)
  on('session.messages', () => ({ value: view.map(({ handle, ...m }) => ({ ...m, uuid: handle })) }) as any)
  on('session.usage', () => ({ value: { context: { tokens, window: 100000, breakdown: { autoCompactThreshold: 67000, isAutoCompactEnabled: true, maxTokens: 100000, totalTokens: tokens } } } }) as any)
  on('fs.stat', () => ({ value: { size: data.length } }) as any)
  on('fs.read', (_: unknown, e: any) => ({ value: { base64: (data.slice(e.offset, e.offset + e.length) as any).toBase64() } }) as any)
  on('process.run', () => ({ value: { exitCode: 0, stdout: ' M b.txt\n', stderr: '' } }) as any)
  on('clock.sleep', () => ({ value: undefined }) as any)
  on('ui.log', () => ({ value: undefined }) as any)
  on('ui.toast', (_: unknown, e: any) => { toasts.push(e.text); return { value: undefined } as any })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'SUMMARY OF CLAUDE CODE', toolUses: [] }] }) as any)
  on('tool.call', () => ({ result: 'beneath' }) as any)
  return { toasts, grow }
}
const start = { cwd: '/work', surface: 'terminal', isInteractive: true } as const
const compact = ($: any, more = {}) => $.session.compact({ trigger: 'auto', messages: VIEW, ...more })

test('a full window is replaced by the pack and the last steps, without a summary', async ($, on) => {
  engine(on)
  await $.session.start(start)
  await $.tool.call({ tool: NOTES, op: 'rule', key: 'end', text: 'End with KLAAR', quote: 'end with KLAAR' } as any)
  await $.tool.call({ tool: NOTES, op: 'append', section: 'findings', text: 'the port is 4711' } as any)
  const { messages } = await compact($), pack = messages[0].text
  expect(pack.startsWith('Context window 2 of this session.')).toBe(true)
  for (const part of ['[u1]\nFix a.txt. End every reply with DONE.', '- end [u2]: End with KLAAR', 'the port is 4711', 'M b.txt', 'Working directory: /work', 'replied: "Fixed. DONE"', 'they come back after your next tool call']) expect(pack).toContain(part)
  expect(messages.at(-1).handle).toBe('p2')
  expect(JSON.stringify(messages).includes('SUMMARY OF CLAUDE CODE')).toBe(false)
  expect((await compact($, { instructions: 'keep the port' })).messages[0].text).toMatch(/^Context window 3 [\s\S]*keep the port/)
})

test('a subagent keeps the compaction of Claude Code, a summary in advance is not needed', async ($, on) => {
  engine(on)
  await $.session.start(start)
  expect((await compact($, { agentId: 'x' })).messages[0].text).toBe('SUMMARY OF CLAUDE CODE')
  expect((await compact($, { trigger: 'precompute' })).skip).toMatch(/no summary/)
})

test('without a session file that can be read, Claude Code writes its summary', async ($, on) => {
  const { toasts } = engine(on, { file: '{"a new format": true}\n' })
  await $.session.start(start)
  expect((await compact($)).messages[0].text).toBe('SUMMARY OF CLAUDE CODE')
  expect(toasts.length).toBe(1)
})

test('a session that is not saved gets the summary too', async ($, on) => {
  engine(on, { path: '' })
  await $.session.start(start)
  expect((await compact($)).messages[0].text).toBe('SUMMARY OF CLAUDE CODE')
})

test('the tools answer, refuse with a reason, and stay closed to subagents', async ($, on) => {
  engine(on)
  await $.session.start(start)
  const call = (tool: string, input: object): Promise<any> => $.tool.call({ tool, ...input } as any)
  expect((await call(NOTES, { op: 'read' })).result).toBe('(no notes)')
  expect((await call(NOTES, { op: 'write' })).deny).toMatch(/text is missing/)
  expect((await call(NOTES, { op: 'rule', key: 'end', text: 'x', quote: 'nobody said this' })).deny).toMatch(/Rule not changed/)
  expect((await call(RECALL, { id: 'u1' })).result).toContain('Fix a.txt')
  expect((await call(RECALL, { query: '4711' })).result).toContain('r1')
  expect((await call(RECALL, { id: 'u1', agentId: 'x' })).deny).toMatch(/not available here/)
  expect((await call(NOTES, { op: 'read', agentId: 'x' })).deny).toMatch(/main conversation/)
})

test('notes of a turn in which the program was closed come back from the session file, once', async ($, on) => {
  const say = (uuid: string, parentUuid: string, id: string, input: object) => ({ type: 'assistant', uuid, parentUuid, message: { id: `m-${uuid}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: NOTES, input }] } })
  const answer = (uuid: string, parentUuid: string, id: string, is_error = false) => ({ type: 'user', uuid, parentUuid, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', is_error }] } })
  const { grow } = engine(on)
  grow(say('a3', 'p2', 'n1', { op: 'rule', key: 'end', text: 'End with KLAAR', quote: 'end with KLAAR' }), answer('r3', 'a3', 'n1'), say('a4', 'r3', 'n2', { op: 'append', text: 'port 4711' }), answer('r4', 'a4', 'n2'),
    say('a5', 'r4', 'n3', { op: 'append', text: 'REFUSED' }), answer('r5', 'a5', 'n3', true), say('a6', 'r5', 'n4', { op: 'append', text: 'NEVER ANSWERED' }))
  const read = async () => ((await $.tool.call({ tool: NOTES, op: 'read' } as any)) as any).result
  await $.session.start(start)
  const text = await read()
  for (const part of ['- end [u2]: End with KLAAR', 'port 4711']) expect(text).toContain(part)
  expect(text).not.toMatch(/REFUSED|NEVER/)
  await $.session.start(start)
  expect(await read()).toBe(text)
})

test('resume filters a stale saved rule before replaying an interrupted turn', async ($, on) => {
  const { grow } = engine(on)
  // Seed a snapshot from an older version which had let the withdrawn u1 rule back in.
  const stale = {
    window: 4, sections: { state: 'b.txt next' },
    rules: [{ key: 'end', source: 'u1', quote: 'DONE', text: 'Use DONE' }],
    retired: [{ key: 'end', by: 'u2', text: 'Use DONE' }],
  }
  on('state.set', { plugin: 'still-stands', key: 'saved' }, (_, e, next) => next(e.previous ? e : { ...e, value: stale }))
  await $.session.start(start)
  await $.tool.call({ tool: NOTES, op: 'write', text: 'b.txt next' } as any)
  const read = await $.tool.call({ tool: NOTES, op: 'read' } as any)
  expect((read as any).result).toContain('NO LONGER VALID: end')
  expect((read as any).result).not.toContain('- end [')
  // The last, interrupted turn tried to reuse the withdrawal itself as a source.
  const input = { op: 'rule', key: 'end', source: 'u2', quote: 'end with KLAAR', text: 'Use DONE' }
  grow(
    { type: 'assistant', uuid: 'a3', parentUuid: 'p2', message: { id: 'm3', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'n1', name: NOTES, input }] } },
    { type: 'user', uuid: 'r3', parentUuid: 'a3', message: { content: [{ type: 'tool_result', tool_use_id: 'n1', content: 'saved' }] } },
  )
  await $.session.start(start)
  const pack = (await compact($)).messages[0].text
  expect(pack).toContain('Context window 5')
  expect(pack).toContain('b.txt next')
  expect(pack).toContain('NO LONGER VALID: end')
  expect(pack).not.toContain('- end [')
  expect(((await $.tool.call({ tool: RECALL, id: 'u1' } as any)) as any).result).toContain('DONE')
})

test('searches side by side read the file once, and what is added later is still found', async ($, on) => {
  const { grow } = engine(on)
  await $.session.start(start)
  const find = async (query: string) => ((await $.tool.call({ tool: RECALL, query } as any)) as any).result
  for (const r of await Promise.all(['a.txt', 'KLAAR', 'Fixed'].map(find))) expect(r).toMatch(/^\[[uar]\d/m)
  for (const word of ['first', 'second']) {
    grow({ type: 'assistant', uuid: `x-${word}`, parentUuid: 'p2', message: { id: `x-${word}`, content: [{ type: 'text', text: `the ${word} addition ${'z'.repeat(200000)}` }] } })
    expect(await find(`the ${word} addition`)).toMatch(/^\[a\d/m)
  }
})

test('one reminder when the window fills up, after a tool result only', async ($, on) => {
  engine(on, { tokens: 57000 })
  const session = mock.session(on), row = (door: string) => ({ door, message: { type: 'user', content: [{ type: 'text', text: 'x' }] } }) as any
  await $.session.start(start)
  const notices = () => session.appended().filter((r: any) => JSON.stringify(r).includes('window_notice')).length
  await $.session.append(row('prompt'))
  expect(notices()).toBe(0)
  await $.session.append(row('tool-result'))
  await $.session.append(row('tool-result'))
  expect(notices()).toBe(1)
})

test('no reminder that Claude would read only in the next window, and none while tools of the step still run', async ($, on) => {
  const view: any[] = [...VIEW, { role: 'assistant', text: '', toolUses: ['t2', 't3'].map((id) => ({ tool_use_id: id, tool: 'Read', input: {} })), handle: 'a3' }]
  engine(on, { tokens: 57000, view })
  const session = mock.session(on)
  /** Stores one result, which as in Claude Code is not among the messages yet, and counts the reminders so far. */
  const store = async (id: string, content: any) => {
    await $.session.append({ door: 'tool-result', message: { type: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } } as any)
    return session.appended().filter((r: any) => JSON.stringify(r).includes('window_notice')).length
  }
  await $.session.start(start)
  expect(await store('t2', 'small')).toBe(0)
  view.push({ role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 't2', text: 'small', isError: false, result: 'small' }], handle: 'r2' })
  expect(await store('t3', 'x'.repeat(32000))).toBe(0)                                        // 8000 tokens on top of 57000, and a third for safety
  expect(await store('t3', Array.from({ length: 5 }, () => ({ type: 'image', source: {} })))).toBe(0)
  expect(await store('t3', [{ type: 'text', text: 'x'.repeat(20000) }])).toBe(1)
})

test('/still-stands shows the rules, the notes and how full the window is', async ($, on) => {
  engine(on)
  await $.session.start(start)
  await $.tool.call({ tool: NOTES, op: 'write', text: 'half way' } as any)
  expect(((await $.command.run({ command: 'still-stands', args: '' } as any)) as any).text).toMatch(/Window 1, 30000 of 67000 tokens[\s\S]*half way/)
})

test('on screen a new window is one line, and all of it in the expanded view', async ($, on) => {
  engine(on)
  on('ui.render', ($: any, e: any) => $.ui.resolve(e).Text({ children: `engine: ${e.props.text}` }))
  await $.session.start(start)
  const pack = (await compact($)).messages[0].text
  for (const surface of ['terminal', 'desktop'] as const) for (const [text, isExpanded, shown] of [[pack, false, /^Context window 2 started/], [pack, true, /^engine: Context window 2 of this session/], ['Fix a.txt', false, /^engine: Fix a.txt/]] as const) {
    const ui = await $.ui.mount({ plugin: 'still-stands', surface, component: 'UserMessage', props: { text, isExpanded, origin: { kind: 'composer' } } } as any)
    expect((await ui.find({ type: 'Text' } as any))?.text).toMatch(shown)
    await ui.unmount()
  }
})
