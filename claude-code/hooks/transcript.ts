// Turns Claude Code's session file into numbered messages. The file is the only place that holds the whole conversation,
// also what a compaction removed from view and what the user typed while Claude was working. Its format is internal to
// Claude Code and may change, so nothing here throws on a row it does not understand, and `mismatch` compares the result
// with what Claude Code's plugin interface reports about the messages in view.
import { type Message, USER_SHELL } from '../core/history.ts'
import { isPack } from '../core/pack.ts'

type Json = Record<string, any>
type Kind = 'prompt' | 'assistant' | 'results' | 'shell' | 'notification' | 'summary' | 'other'

export interface Row {
  uuid: string
  parent: string | null
  kind: Kind
  text: string
  calls: Message['calls']
  /** Ids of the calls, in the order of `calls`. */
  callIds: string[]
  results: { id: string; text: string; failed: boolean }[]
  /** Rows of one reply share it: Claude Code writes one row per block. */
  replyId?: string
  /** The reply ended here and called no tool. */
  final: boolean
  /** A compaction writes the messages it keeps a second time. This names the first copy. */
  copyOf?: string
  /** Typed while Claude was working. It is no turn of its own. */
  midTurn: boolean
  /** The permission mode the prompt was sent in. */
  permission?: string
  /** Said by Claude Code itself: a reminder of a mode, or an instruction file of a subfolder. */
  aside?: { type: string; text: string; path?: string; isShort: boolean }
  /** This result says that a background task has started. */
  started?: { id: string; output?: string }
  /** Background tasks that have ended. */
  ended?: string[]
}

/** What Claude Code's plugin interface tells about a message in view. */
export interface InView {
  role: 'user' | 'assistant'
  text: string
  toolUses: readonly { tool_use_id: string; tool: string; input: Record<string, unknown> }[]
  toolResults?: readonly { tool_use_id: string; text: string }[]
  id: string | undefined
}

export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((c: Json) => (c?.type === 'text' ? c.text : c?.type === 'image' ? '[image, no longer in view]' : c?.type === 'document' ? '[document, no longer in view]' : '')).filter(Boolean).join('\n')
}

const tag = (text: string, name: string) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim() ?? ''

/** Sorts the texts that arrive on the user's side: typed by the user, or written by Claude Code itself. */
export function sortText(text: string): { kind: Kind; text: string } {
  if (isPack(text)) return { kind: 'other', text }
  if (/^\s*<command-name>\/goal</.test(text) && tag(text, 'command-args')) return { kind: 'prompt', text: `/goal ${tag(text, 'command-args')}` }          // other built-in commands say nothing to Claude
  if (/^\s*<command-message>/.test(text)) return { kind: 'prompt', text: `${tag(text, 'command-name')} ${tag(text, 'command-args')}`.trim() }      // a skill or prompt command
  if (/^\s*<bash-input>/.test(text)) return { kind: 'shell', text: `$ ${tag(text, 'bash-input')}` }                                               // "!command"
  if (/^\s*<bash-std(out|err)>/.test(text)) return { kind: 'shell', text: [tag(text, 'bash-stdout'), tag(text, 'bash-stderr')].filter(Boolean).join('\n') }
  if (/^\s*(<command-name>|<local-command-|<system-reminder>|\[Request interrupted by user)/.test(text)) return { kind: 'other', text }
  return { kind: 'prompt', text }
}

/** Another Claude session wrote this message, as an instruction or a question. */
const fromSession = (origin: Json | undefined) => !origin?.senderTaskId && (origin?.kind === 'peer' || !!origin?.subkind)

function incoming(origin: Json | undefined, text: string): { kind: Kind; text: string } {
  if (fromSession(origin)) return { kind: 'prompt', text: `(sent by another Claude session, not by the user)\n${text}` }
  if (origin?.senderTaskId || origin?.kind === 'task-notification') return { kind: 'notification', text }                                        // a background task or subagent finished
  return sortText(text)
}

/** The words of an attachment as the model saw them, without the tags around them. */
const rendered = (j: Json) => (Array.isArray(j.rendered) ? j.rendered : []).map((r: Json) => contentText(r?.content)).join('\n').replace(/<\/?system-reminder>/g, '').trim()

/** Ids of the tasks a notification reports as ended. Notes on the way there carry no status. */
const endedIn = (text: string) => (text.includes('<status>') ? [...text.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map((m) => m[1] as string) : [])

export function parseRow(line: string): Row | undefined {
  if (!line.includes('"uuid"')) return undefined
  let j: Json
  try { j = JSON.parse(line) } catch { return undefined }
  if (typeof j?.uuid !== 'string' || j.isSidechain) return undefined
  const row: Row = { uuid: j.uuid, parent: j.logicalParentUuid ?? j.parentUuid ?? null, kind: 'other', text: '', calls: [], callIds: [], results: [], final: false, copyOf: j.copyOf, midTurn: false }
  const content = j.message?.content, blocks: Json[] = Array.isArray(content) ? content : []
  if (j.type === 'assistant' && !j.isApiErrorMessage) {
    const uses = blocks.filter((b) => b?.type === 'tool_use')
    row.kind = 'assistant'
    row.text = contentText(content)
    row.calls = uses.map((b) => ({ name: b.name, args: b.input ?? {} }))
    row.callIds = uses.map((b) => b.id)
    row.replyId = j.message?.id
    row.final = !uses.length && !!row.text && j.message?.stop_reason !== 'tool_use'
  } else if (j.type === 'user') {
    const results = blocks.filter((b) => b?.type === 'tool_result')
    if (results.length) {
      row.kind = 'results'
      row.results = results.map((b) => ({ id: b.tool_use_id, text: contentText(b.content), failed: b.is_error === true }))
      const r: Json = j.toolUseResult && typeof j.toolUseResult === 'object' ? j.toolUseResult : {}
      const id = r.backgroundTaskId ?? (r.status === 'async_launched' ? r.agentId ?? r.taskId : 'timeoutMs' in r ? r.taskId : undefined)      // a command, an agent or workflow, a monitor
      if (typeof id === 'string') row.started = { id, output: r.backgroundOutputPath ?? r.outputFile }
      if (typeof r.task_id === 'string' && r.task_type) row.ended = [r.task_id]                                                               // stopped by Claude
    }
    else if (j.isCompactSummary) { row.kind = 'summary'; row.text = contentText(content) }
    else if (!j.isMeta || fromSession(j.origin)) Object.assign(row, incoming(j.origin, contentText(content)))
    if (row.kind === 'prompt') row.permission = j.permissionMode
  } else if (j.type === 'attachment' && j.attachment?.type === 'queued_command') {
    row.midTurn = true
    Object.assign(row, incoming(j.attachment.commandMode === 'task-notification' ? { kind: 'task-notification' } : j.attachment.origin, contentText(j.attachment.prompt)))
  } else if (j.type === 'attachment' && /^(plan_mode|auto_mode|nested_memory)/.test(j.attachment?.type)) {
    row.aside = { type: j.attachment.type, text: rendered(j), path: j.attachment.path ?? j.attachment.planFilePath, isShort: j.attachment.reminderType === 'sparse' }
  }
  if (row.kind === 'notification') row.ended = endedIn(row.text)
  return row
}

/** Where the file differs from what Claude Code says about the messages in view. A difference means that the format has changed. */
export function mismatch(rows: ReadonlyMap<string, Row>, view: readonly InView[]): string | undefined {
  const known = view.filter((m) => m.id && rows.has(m.id)), newest = known.at(-1), tail = newest ? view.slice(view.indexOf(newest) + 1) : view
  // The newest may not be written yet. A reply that is still running is written when it has ended, with all results of its tools.
  const late = tail.every((m) => m.role === 'assistant' || m.toolResults?.length) ? tail.length : 0
  if (view.length && (!newest || view.length - known.length - late > 10)) return `${known.length} of ${view.length} messages in view found`
  const odd = known.find((m) => {
    const row = rows.get(m.id as string) as Row
    if (m.role === 'assistant') return row.calls.length !== m.toolUses.length
    if (m.toolResults?.length) return row.results.length !== m.toolResults.length
    return sortText(m.text).kind === 'prompt' && !!m.text.trim() && row.kind === 'other'
  })
  return odd && `${odd.role} message ${odd.id} reads differently`
}

/**
 * The conversation in order. Prompts the user took back (rewind) stay in the file; a turn counts only if its prompt
 * leads to `newest`. `view` adds the newest messages in case the file does not hold them yet.
 */
export function toMessages(rows: ReadonlyMap<string, Row>, view: readonly InView[], toolName: (name: string) => string): Message[] {
  const list = [...rows.values()], place = new Map(list.map((r, i) => [r.uuid, i]))
  const newest = view.findLast((m) => m.id && rows.has(m.id))?.id
  const chain = new Set<string>()
  let first = list.length
  for (let at: string | null | undefined = newest; at && !chain.has(at); at = rows.get(at)?.parent) {
    if (!rows.has(at)) break
    chain.add(at)
    first = Math.min(first, place.get(at) as number)
  }
  // Only a prompt without a parent is a true beginning. If the links end anywhere else, keep what stands before.
  const begin = list[first], complete = begin?.kind === 'prompt' && begin.parent === null

  const n = { user: 0, assistant: 0, toolResult: 0 }, prefix = { user: 'u', assistant: 'a', toolResult: 'r' }
  const out: Message[] = [], byRow = new Map<string, Message>(), byReply = new Map<string, Message>(), tools = new Map<string, string>()
  const add = (role: Message['role'], key: string, text: string, more: Partial<Message> = {}) => {
    const m: Message = { id: `${prefix[role]}${++n[role]}`, key, role, text, calls: [], final: false, ...more }
    out.push(m)
    byRow.set(key, m)
    return m
  }
  let active = true
  for (const [i, row] of list.entries()) {
    const twin = row.copyOf ? byRow.get(row.copyOf) : undefined
    if (twin) { twin.key = row.uuid; byRow.set(row.uuid, twin); continue }
    if (row.kind === 'prompt' && !row.midTurn) active = chain.has(row.uuid) || (!complete && i < first)
    if (!active) continue
    if (row.kind === 'prompt' && row.text.trim()) add('user', row.uuid, row.text)
    else if (row.kind === 'shell') add('toolResult', row.uuid, row.text, { tool: USER_SHELL })
    else if (row.kind === 'notification') add('toolResult', row.uuid, row.text, { tool: 'background task' })
    else if (row.kind === 'results') for (const r of row.results) add('toolResult', row.uuid, r.text, { tool: tools.get(r.id) })
    else if (row.kind === 'assistant') {
      const calls = row.calls.map((c, k) => ({ ...c, name: toolName(c.name), id: row.callIds[k] }))
      row.callIds.forEach((id, k) => tools.set(id, calls[k]?.name ?? ''))
      const same = row.replyId ? byReply.get(row.replyId) : undefined
      if (same) {
        same.text = [same.text, row.text].filter(Boolean).join('\n')
        same.calls.push(...calls)
        same.final = row.final && !same.calls.length
        byRow.set(row.uuid, same)
      } else {
        const m = add('assistant', row.uuid, row.text, { calls, final: row.final })
        if (row.replyId) byReply.set(row.replyId, m)
      }
    }
  }
  const last = view.findLastIndex((m) => m.id && rows.has(m.id))
  for (const m of view.slice(last + 1)) {
    if (!m.id) continue
    if (m.role === 'assistant') {
      for (const u of m.toolUses) tools.set(u.tool_use_id, toolName(u.tool))
      add('assistant', m.id, m.text, { calls: m.toolUses.map((u) => ({ name: toolName(u.tool), args: u.input, id: u.tool_use_id })), final: !m.toolUses.length && !!m.text })
    } else if (m.toolResults?.length) for (const r of m.toolResults) add('toolResult', m.id, r.text, { tool: tools.get(r.tool_use_id) })
    else if (m.role === 'user' && sortText(m.text).kind === 'prompt' && m.text.trim()) add('user', m.id, sortText(m.text).text)
  }
  return out
}

/** The newest summary Claude Code wrote itself, if no pack of this plugin came after it. */
export function lastSummary(rows: ReadonlyMap<string, Row>): string | undefined {
  const row = [...rows.values()].findLast((r) => r.kind === 'summary' || (r.kind === 'other' && isPack(r.text)))
  return row?.kind === 'summary' ? row.text : undefined
}
