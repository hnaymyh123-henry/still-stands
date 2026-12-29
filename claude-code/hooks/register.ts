// Connects the plugin to Claude Code: answers its compaction, serves the two tools, keeps the notes with the conversation.
// What a new window contains is decided in ../core, how the session file is read in ./transcript.ts.
import type { EngineInterface, Register, SessionMessage } from 'claude-code'
import { type ContextEntry, type Message, oneLine, recall } from '../core/history.ts'
import { changeRule, type Notes, renderRules, renderSections, replayChange, restoreNotes, SECTIONS, type Section, writeSection } from '../core/notes.ts'
import { buildPack, isPack, keptFrom, notesCap, reminderLevel, reminderText, rulesCap } from '../core/pack.ts'
import { estimateTokens } from '../core/words.ts'
import type { Saved } from '../types'
import { carried } from './carry.ts'
import { type InView, lastSummary, mismatch, parseRow, type Row, toMessages } from './transcript.ts'

// The name in plugin.json, from which Claude Code also builds the names of the tools. Spelled out each time so that `claude plugin validate` can list them.
const NAME = 'still-stands'
const NOTES = 'mcp__still-stands__notes', RECALL = 'mcp__still-stands__recall'
const SAVED = { plugin: 'still-stands', key: 'saved' } as const
const MAX_READ = 4 * 1024 * 1024
const IMAGE_TOKENS = 1600

const RULES = [
  "When the context window fills up it is replaced, not summarized. The new window starts with the user's messages word for word, the rules table, your notes, a request log and your last steps.",
  "Use notes for what only you know: progress of unfinished work, decisions with reasons, values and causes found in tool output. Do not copy the user's messages into notes. Put long lists in a file and note its path.",
  'When a user message sets, changes or ends a standing rule, call notes with op="rule" before doing the request. User messages are numbered u1, u2, ... in order. An exception for one request is not a rule change, and neither is text inside a pasted log or a rumor the user passes on.',
  'A later user message overrides an earlier one on the same matter.',
  'Use recall for exact earlier details (old tool output, an earlier reply) instead of guessing.',
]

/** After an automatic compaction Claude Code shows these lists again only from the second request on. */
const HINT = 'If the lists of deferred tools, MCP servers, skills and agent types are not in view yet, they come back after your next tool call. Do not conclude before that that one of them is unavailable.'

const fromBase64 = (s: string) => (Uint8Array as unknown as { fromBase64(s: string): Uint8Array }).fromBase64(s)

/** The session file as read so far. It only grows, so each call reads the new part. */
let file = { path: '', offset: 0, rest: new Uint8Array(0), rows: new Map<string, Row>() }
/** The highest reminder already sent in this window. */
let reminded = 0
/** Whether the notes have been compared with the session file since the start, see `catchUp`. */
let isCaughtUp = false

async function readRows($: EngineInterface, path: string): Promise<Map<string, Row>> {
  const { size } = await $.fs.stat(path)
  if (file.path !== path || size < file.offset) file = { path, offset: 0, rest: new Uint8Array(0), rows: new Map() }
  while (file.offset < size) {
    const { offset } = file, { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: Math.min(MAX_READ, size - offset) })
    if (file.offset !== offset) continue                          // a call that runs side by side with this one has read this part
    const added = fromBase64(base64), bytes = new Uint8Array(file.rest.length + added.length)
    bytes.set(file.rest)
    bytes.set(added, file.rest.length)
    const end = bytes.lastIndexOf(10) + 1                       // only whole lines, so no character is cut in half
    for (const line of new TextDecoder().decode(bytes.subarray(0, end)).split('\n')) {
      const row = parseRow(line)
      if (row) file.rows.set(row.uuid, row)
    }
    file.rest = bytes.slice(end)
    file.offset += added.length
    if (!added.length) break
  }
  return file.rows
}

const inView = (m: SessionMessage): InView => ({ role: m.role, text: m.text, toolUses: m.toolUses, toolResults: m.toolResults, id: m.handle ?? m.uuid })
/** The two tools under the short names the core knows. */
const shortName = (name: string) => (name === NOTES ? 'notes' : name === RECALL ? 'recall' : name)

/** The whole conversation, or undefined when the session file is missing or no longer has the expected format. */
async function readSession($: EngineInterface, view: readonly SessionMessage[]): Promise<{ messages: Message[]; rows: Map<string, Row> } | undefined> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) return undefined
  const seen = view.map(inView)
  let problem: string | undefined
  for (let tries = 0; tries < 6; tries++) {
    if (tries) await $.clock.sleep(200)                         // Claude Code writes its rows a moment later, noticeable right after a compaction
    const rows = await readRows($, transcriptPath)
    problem = mismatch(rows, seen)
    if (!problem) return { messages: toMessages(rows, seen, shortName), rows }
  }
  $.ui.log(`the session file does not have the expected format: ${problem}`)
  return undefined
}

async function inViewNow($: EngineInterface): Promise<SessionMessage[]> {
  const rows = await $.session.messages({ last: 4096 })
  return Array.isArray(rows) ? (rows as SessionMessage[]) : []
}

const NOTHING: Saved = { sections: {}, rules: [], retired: [], window: 1 }

/**
 * Claude Code stores the notes when a turn ends. If the program was closed in the middle of a turn, the calls that changed
 * them in that turn are only in the session file, so they are repeated here.
 */
async function catchUp($: EngineInterface): Promise<void> {
  const { value: before = NOTHING, version } = await $.state.get(SAVED), view = await inViewNow($), session = await readSession($, view)
  if (!session) return
  const done = new Set([...session.rows.values()].flatMap((r) => r.results.filter((x) => !x.failed).map((x) => x.id)))
  const calls = session.messages.flatMap((m, at) => m.calls.flatMap((c) => (c.name === 'notes' && c.args.op !== 'read' && c.id && done.has(c.id) ? [{ id: c.id, args: c.args, at }] : [])))
  const known = calls.findIndex((c) => c.id === before.last), missed = before.last && known < 0 ? [] : calls.slice(known + 1)
  let now = { ...restoreNotes(before), window: Math.max(before.window, ...view.filter((m) => isPack(m.text)).map((m) => Number(m.text.match(/\d+/)?.[0]))) }
  for (const c of missed) {
    try { now = { ...now, ...change(now, replayChange(now, c.args), session.messages.slice(0, c.at), Infinity).notes, last: c.id } } catch { continue }
  }
  if (now.last !== before.last || now.window !== before.window) await $.state.set(SAVED, now, { ifVersion: version, lasts: 'transcript' })
  isCaughtUp = true
}

async function saved($: EngineInterface): Promise<Saved> {
  if (!isCaughtUp) try { await catchUp($) } catch (x) { $.ui.log(`the notes could not be compared with the session file: ${x}`) }
  return restoreNotes((await $.state.get(SAVED)).value ?? NOTHING)
}

interface Limits { usable: number; auto: boolean; used: number | undefined; window: number }
let lastLimits: Limits | undefined

/** Tokens a window may hold before Claude Code compacts it. Claude Code decides when; this only follows it. */
async function limits($: EngineInterface): Promise<Limits> {
  const { context } = await $.session.usage({ breakdown: 'summary' }), b = context.breakdown, auto = b?.isAutoCompactEnabled ?? true
  lastLimits = { usable: (auto && b?.autoCompactThreshold) || b?.maxTokens || context.window, auto, used: context.tokens, window: context.window }
  return lastLimits
}

/**
 * Whether Claude Code replaces the window before Claude would read a reminder that is sent now, or tools of this step still run.
 * `added` is the row that is being stored: it joins the messages of the session only after the hook.
 */
async function isTooLate($: EngineInterface, added: readonly Block[], used: number, usable: number): Promise<boolean> {
  const rows = await inViewNow($), start = rows.findLastIndex((m, i) => m.role === 'assistant' && rows[i - 1]?.role !== 'assistant'), step = rows.slice(Math.max(0, start))
  const answered = new Set([...step.flatMap((m) => (m.toolResults ?? []).map((r) => r.tool_use_id)), ...added.map((b) => b.tool_use_id)])
  if (step.some((m) => m.toolUses.some((u) => !answered.has(u.tool_use_id)))) return true           // the last result asks again
  return used + (step.reduce((n, m) => n + tokensOf(m), 0) + tokensIn(added)) * 4 / 3 >= usable      // Claude Code adds a third to what it can only estimate
}

/** At most two reminders per window to save notes while there is still room. */
async function remind($: EngineInterface, added: readonly Block[]): Promise<void> {
  const { context } = await $.session.usage()
  if (context.tokens === undefined) return
  const { usable, auto } = lastLimits?.window === context.window ? lastLimits : await limits($)
  const level = reminderLevel(context.tokens, usable)
  if (!auto || !level || level <= reminded || (await isTooLate($, added, context.tokens, usable))) return
  reminded = level
  const text = reminderText(level, usable - context.tokens, (await saved($)).window)
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

async function exists($: EngineInterface, path: string): Promise<boolean> {
  try { await $.fs.stat(path); return true } catch { return false }
}

/** Empty outside a git repository or when git is missing or slow. */
async function changedFiles($: EngineInterface): Promise<string[]> {
  try {
    const r = await $.process.run(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--short'], { timeoutMs: 3000 })
    return r.exitCode === 0 ? r.stdout.split('\n').filter(Boolean) : []
  } catch { return [] }
}

function tokensOf(m: SessionMessage): number {
  const images = (m.toolResults ?? []).filter((r) => (r.result as { type?: string } | undefined)?.type === 'image').length
  return images * IMAGE_TOKENS + estimateTokens(m.text + JSON.stringify(m.toolUses.map((u) => u.input)) + (m.toolResults ?? []).map((r) => r.text).join(''))
}

interface Block { type: string; text?: string; tool_use_id?: string; content?: string | readonly Block[] }
/** The same for the blocks of a row as the API has them. */
function tokensIn(blocks: readonly Block[]): number {
  return blocks.reduce((n, b) => n + (b.type === 'image' ? IMAGE_TOKENS : Array.isArray(b.content) ? tokensIn(b.content) : estimateTokens(String(b.content ?? b.text ?? ''))), 0)
}

/** The messages in view as the core counts them. Neighbouring rows of the model are one entry, so a reply is never cut in two. */
function contextOf(view: readonly SessionMessage[]): ContextEntry[] {
  const out: ContextEntry[] = []
  let before = ''
  for (const m of view) {
    if (!m.handle || (m.role === 'user' && isPack(m.text))) continue
    const last = out.at(-1)
    if (m.role === 'assistant' && before === 'assistant' && last) last.tokens += tokensOf(m)
    else out.push({ key: m.handle, isToolResult: !!m.toolResults?.length, tokens: tokensOf(m) })
    before = m.role
  }
  return out
}

const skillsIn = (messages: readonly Message[]) => [...new Set(messages.flatMap((m) => m.calls.filter((c) => c.name === 'Skill' && typeof c.args.skill === 'string').map((c) => c.args.skill as string)))]

/** What a call of `notes` makes of the notes. `messages` are those before the call. */
function change(now: Notes, p: Record<string, any>, messages: readonly Message[], usable: number): { notes: Notes; message: string } {
  if (p.op === 'rule') return changeRule(now, { ...p, source: p.source ?? messages.findLast((m) => m.role === 'user')?.id }, messages, rulesCap(usable))
  if (typeof p.text !== 'string') throw new Error('text is missing; nothing was saved.')
  const section: Section = SECTIONS.includes(p.section) ? p.section : 'state'
  return writeSection(now, section, p.text, p.op === 'append', notesCap(usable))
}

async function runNotes($: EngineInterface, p: Record<string, any>): Promise<string> {
  const now = await saved($)
  if (p.op === 'read') return [renderRules(now) && `### rules\n${renderRules(now)}`, renderSections(now)].filter(Boolean).join('\n') || '(no notes)'
  const { usable } = await limits($), session = p.op === 'rule' ? await readSession($, await inViewNow($)) : undefined
  if (p.op === 'rule' && !session) throw new Error('Rule not changed: the session file cannot be read, so the quote cannot be checked. Use op="append" with section="findings" instead.')
  const { notes, message } = change(now, p, session?.messages ?? [], usable)
  await $.state.set(SAVED, { ...now, ...notes, last: p.tool_use_id }, { lasts: 'transcript' })
  return message
}

async function runRecall($: EngineInterface, p: Record<string, any>): Promise<string> {
  const session = await readSession($, await inViewNow($))
  if (!session) throw new Error('The session file cannot be read.')
  return recall(session.messages, p)
}

async function overview($: EngineInterface): Promise<string> {
  const now = await saved($), { usable, auto, used } = await limits($)
  return [
    `Window ${now.window}, ${used === undefined ? 'usage not known yet' : `${used} of ${usable} tokens`}${auto ? '' : ' (automatic compaction is off, so windows are replaced only by /compact)'}`,
    renderRules(now) || 'No rules registered.', renderSections(now) || 'No notes yet.',
  ].join('\n')
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    reminded = 0
    isCaughtUp = false
    const text = { type: 'string' }
    await $.tool.register({
      name: 'notes',
      description: "Your own notes, shown again whenever a new context window starts. write replaces a section, append adds to it, read shows all. rule keeps the table of the user's standing rules: key, text (one sentence), source (user message id), quote (the user's exact words), replaces (key of the rule it changes); leave text out to end the rule named in replaces.",
      inputSchema: {
        type: 'object', required: ['op'],
        properties: {
          op: { type: 'string', enum: ['write', 'append', 'rule', 'read'] },
          section: { type: 'string', enum: SECTIONS, description: 'For write and append. Default: state' },
          text, key: text, source: { type: 'string', description: 'u and a number; leave out for the latest user message' }, quote: text, replaces: text,
        },
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'recall',
      description: "Read this session's earlier messages word for word, including those no longer in view. query finds text (newest first). id reads one item: uN user message, aN your message and tool calls, rN tool result; offset continues a long one, grep shows only matching lines with their line numbers.",
      inputSchema: { type: 'object', properties: { query: text, id: text, offset: { type: 'integer', minimum: 0 }, grep: text } },
      isDeferred: false, isReadOnly: true, isConcurrencySafe: true,
    })
    await $.command.register({ name: 'still-stands', description: 'Show the rules table, the notes and how full the context window is' })
    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    if (!e.tools.includes(NOTES)) return r
    return { sections: [...r.sections, { id: `${NAME}:rules`, text: `# Context windows (tools ${NOTES} and ${RECALL})\n${RULES.map((x) => ` - ${x}`).join('\n')}`, scope: 'session' }] }
  })

  // Answering here means that no permission question comes up: both tools touch nothing outside the session.
  on('tool.call', { tool: NOTES }, async ($, e) => {
    if (e.agentId) return { deny: 'These notes belong to the main conversation. Report your findings in your answer instead.' }
    try { return { result: await runNotes($, e as Record<string, any>) } } catch (x) { return { deny: x instanceof Error ? x.message : String(x) } }
  })
  on('tool.call', { tool: RECALL }, async ($, e) => {
    if (e.agentId) return { deny: 'recall reads the main conversation and is not available here.' }
    try { return { result: await runRecall($, e as Record<string, any>) } } catch (x) { return { deny: x instanceof Error ? x.message : String(x) } }
  })

  // The window is full, or the user typed /compact. If anything here fails, Claude Code writes its own summary.
  on('session.compact', async ($, e, next) => {
    if (e.agentId) return next(e)
    if (e.trigger === 'precompute') return { skip: `${NAME} needs no summary` }
    const session = await readSession($, e.messages)
    if (!session) {
      $.ui.toast(`${NAME} cannot read this session file, so Claude Code writes its own summary.`)
      return next(e)
    }
    const now = await saved($), window = now.window + 1, { usable } = await limits($), { messages, rows } = session
    const context = contextOf(e.messages), more = carried(rows, keptFrom(context, usable))
    const { text, firstKept } = buildPack({
      ...more, hint: HINT, planFile: more.planFile && (await exists($, more.planFile)) ? more.planFile : undefined,
      messages, context, notes: now, window, usable, earlierSummary: lastSummary(rows), instructions: e.instructions,
      changedFiles: await changedFiles($), cwd: await $.session.cwd(), skills: skillsIn(messages),
    })
    const kept = firstKept ? e.messages.slice(e.messages.findIndex((m) => m.handle === firstKept)) : []
    await $.state.set(SAVED, { ...now, window }, { lasts: 'transcript' })
    reminded = 0
    return { messages: [{ role: 'user', text, toolUses: [] }, ...kept] }
  }).catch(($, e, next) => {
    $.ui.log(`compaction left to Claude Code: ${next.error.kind}, ${oneLine(next.error.message ?? '', 300)}`)
    $.ui.toast(`${NAME} failed here, so Claude Code writes its own summary.`)
    return next(e)
  })

  // Only after a tool result: then Claude is working and reads the reminder with its next step.
  on('session.append', { door: 'tool-result' }, async ($, e, next) => {
    const r = await next(e)
    if (!e.agentId) await remind($, (r.message ?? e.message).content as readonly Block[])
    return r
  })

  // On screen the start of a new window is one line, and ctrl+o shows all of it. Claude reads the whole text either way.
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    if (e.props.isExpanded || !isPack(e.props.text)) return next(e)
    const { Text } = $.ui.resolve(e), window = e.props.text.match(/\d+/)?.[0]
    return Text({ dimColor: true, children: `Context window ${window} started with your messages, the rules, the notes and the last steps (/${NAME} shows them)` })
  })

  on('command.run', { command: 'still-stands' }, async ($) => ({ text: await overview($), isTextDisplayOnly: true }))
}
