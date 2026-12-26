// What Claude Code said to Claude on its own during the session: the reminder of a mode that is on, instruction files of
// subfolders, which background tasks run. After its own compaction Claude Code says it again. When a plugin answers the
// compaction it does not, or only with the user's next message, so the new window has to say it.
import { oneLine } from '../core/history.ts'
import type { Carried } from '../core/pack.ts'
import type { Row } from './transcript.ts'

const MAX_TASKS = 12

/** `kept` is the first message that stays in view. What Claude Code said after it stays in view too. */
export function carried(rows: ReadonlyMap<string, Row>, kept: string | null): Carried {
  const list = [...rows.values()], from = kept ? list.findIndex((r) => r.uuid === kept) : -1, isGone = (i: number) => from < 0 || i < from

  const reminders: string[] = []
  for (const mode of ['plan', 'auto']) {
    const last = list.findLastIndex((r) => r.aside?.type.startsWith(`${mode}_mode`))
    if (last < 0 || list[last]?.aside?.type.endsWith('_exit') || list.slice(last).some((r) => r.permission && r.permission !== mode)) continue
    const said = list.findLastIndex((r) => r.aside?.type.startsWith(`${mode}_mode`) && !!r.aside.text && !r.aside.isShort)
    if (said >= 0 && isGone(said)) reminders.push(list[said]?.aside?.text as string)
  }

  const folderRules = new Map<string, { path: string; text: string }>(), tasks = new Map<string, string>(), calls = new Map<string, Row['calls'][number]>()
  let planFile: string | undefined, hasTaskList = false
  for (const [i, row] of list.entries()) {
    const { aside, started } = row
    if (aside?.type === 'nested_memory' && aside.path && aside.text) {
      folderRules.delete(aside.path)                            // a file that was loaded again moves to the end
      if (isGone(i)) folderRules.set(aside.path, { path: aside.path, text: aside.text })
    } else if (aside?.path) planFile = aside.path
    for (const [k, id] of row.callIds.entries()) {
      const call = row.calls[k] as Row['calls'][number]
      calls.set(id, call)
      hasTaskList ||= call.name === 'TaskCreate'
    }
    if (started) {
      const call = calls.get(row.results[0]?.id ?? ''), what = call?.args.description ?? call?.args.name, command = call?.args.command
      tasks.set(started.id, `${started.id}: ${call?.name ?? 'task'}${what ? ` "${oneLine(String(what), 100)}"` : ''}${command ? `, \`${oneLine(String(command), 160)}\`` : ''}${started.output ? `, output in ${started.output}` : ''}`)
    }
    for (const id of row.ended ?? []) tasks.delete(id)
  }
  return { reminders, folderRules: [...folderRules.values()], tasks: [...tasks.values()].slice(-MAX_TASKS), planFile, hasTaskList }
}
