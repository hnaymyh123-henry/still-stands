import { expect, test } from 'claude-code/testing'
import { carried } from '../hooks/carry.ts'
import { parseRow, type Row } from '../hooks/transcript.ts'

// Rows as Claude Code 2.1.354 writes them, reduced to the fields that are read. The n-th row has the id n0, n1, ...
const read = (list: object[], kept: string | null = null) => carried(new Map(list.map((r, i) => parseRow(JSON.stringify({ uuid: `n${i}`, ...r }))).filter((r): r is Row => !!r).map((r) => [r.uuid, r])), kept)
const prompt = (permissionMode: string) => ({ type: 'user', message: { content: 'go on' }, permissionMode })
const says = (attachment: object, text = '') => ({ type: 'attachment', attachment, ...(text ? { rendered: [{ content: `<system-reminder>\n${text}\n</system-reminder>` }] } : {}) })
const mode = (type: string, text: string, reminderType?: string) => says({ type, reminderType, planFilePath: '/plans/p.md' }, text)
const file = (path: string, text: string) => says({ type: 'nested_memory', path }, `Contents of ${path}:\n\n${text}`)
const call = (id: string, name: string, input: object) => ({ type: 'assistant', message: { id: `m${id}`, stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, toolUseResult: unknown) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult })
const ended = (id: string, status = '<status>completed</status>') => says({ type: 'queued_command', commandMode: 'task-notification', prompt: `<task-notification>\n<task-id>${id}</task-id>\n${status}\n</task-notification>` })

test('the reminder of a mode is repeated while the mode is on, and only then', async () => {
  const on = [prompt('plan'), mode('plan_mode', 'PLAN: do not edit', 'full')]
  expect(read(on)).toMatchObject({ reminders: ['PLAN: do not edit'], planFile: '/plans/p.md' })
  expect(read([...on, prompt('plan'), mode('plan_mode', 'short form', 'sparse')]).reminders).toEqual(['PLAN: do not edit'])
  expect(read([...on, mode('plan_mode_exit', 'left')]).reminders).toEqual([])
  expect(read([...on, prompt('acceptEdits')]).reminders).toEqual([])
  expect(read([...on, mode('plan_mode_exit', 'left'), prompt('plan'), mode('plan_mode', 'PLAN again', 'full')]).reminders).toEqual(['PLAN again'])
  expect(read([prompt('auto'), mode('auto_mode', 'AUTO: go on')]).reminders).toEqual(['AUTO: go on'])
})

test('what is still in view is not repeated', async () => {
  const list = [prompt('plan'), mode('plan_mode', 'PLAN', 'full'), file('/w/a/CLAUDE.md', 'old'), call('t1', 'Read', {}), result('t1', {}), file('/w/a/CLAUDE.md', 'new'), file('/w/b/CLAUDE.md', 'b')]
  expect(read(list, 'n0')).toMatchObject({ reminders: [], folderRules: [] })
  expect(read(list, 'n3')).toMatchObject({ reminders: ['PLAN'], folderRules: [] })
  expect(read(list).folderRules?.map((f) => f.text)).toEqual(['Contents of /w/a/CLAUDE.md:\n\nnew', 'Contents of /w/b/CLAUDE.md:\n\nb'])
})

test('background tasks are listed until their end is reported', async () => {
  const list = [
    call('t1', 'Bash', { command: 'npm run dev', description: 'dev server' }), result('t1', { backgroundTaskId: 'b1', backgroundOutputPath: '/tmp/b1.output' }),
    call('t2', 'Agent', { description: 'look around' }), result('t2', { isAsync: true, status: 'async_launched', agentId: 'a7', outputFile: '/tmp/a7.output' }),
    call('t3', 'Monitor', { command: 'tail -f log', description: 'errors' }), result('t3', { taskId: 'm1', timeoutMs: 1000 }), call('t4', 'Bash', { command: 'ls' }), result('t4', { stdout: 'x' }), call('t5', 'Read', {}), result('t5', 'Error: no such file'),
  ]
  expect(read(list).tasks).toEqual(['b1: Bash "dev server", `npm run dev`, output in /tmp/b1.output', 'a7: Agent "look around", output in /tmp/a7.output', 'm1: Monitor "errors", `tail -f log`'])
  expect(read([...list, ended('m1', '<event>one line</event>'), ended('a7')]).tasks?.map((t) => t.slice(0, 2))).toEqual(['b1', 'm1'])
  expect(read([...list, call('t6', 'TaskStop', { task_id: 'b1' }), result('t6', { message: 'stopped', task_id: 'b1', task_type: 'local_bash' })]).tasks?.map((t) => t.slice(0, 2))).toEqual(['a7', 'm1'])
  expect(read([call('t7', 'TaskCreate', { subject: 'x' })]).hasTaskList).toBe(true)
})
