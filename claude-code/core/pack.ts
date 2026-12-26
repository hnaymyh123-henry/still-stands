// The text a fresh window starts with, and when to ask for it. Code only; no model call.
import { type ContextEntry, firstKept, type Message, oneLine, requestLog } from "./history.ts";
import { type Notes, renderRules, renderSections } from "./notes.ts";
import { buildBlock, estimateTokens, shorten } from "./words.ts";

/** Shares of the usable window. Together at most about 65%, usually far less; the rest is for work. */
const SHARE = { words: 0.15, notes: 0.06, rules: 0.04, folders: 0.06, log: 0.04, earlier: 0.04, steps: 0.12, newestStep: 0.25 };
/** Limits in tokens for very large windows: whatever is carried over is read again with every request. */
const MAX = { folders: 6000, steps: 24000, newestStep: 50000 };
const MAX_FILES = 30;
export const notesCap = (usable: number) => Math.min(6000, Math.floor(usable * SHARE.notes));
export const rulesCap = (usable: number) => Math.min(3000, Math.floor(usable * SHARE.rules));

/** What the harness told the model on its own and does not repeat in a new window. */
export interface Carried {
  /** Reminders of a mode that is on, such as plan mode, word for word. */
  reminders?: readonly string[];
  /** Instruction files that hold for a part of the project and were loaded on the way. Oldest first. */
  folderRules?: readonly { path: string; text: string }[];
  /** Background tasks that have not ended as far as known, one line each. */
  tasks?: readonly string[];
  planFile?: string;
  /** The model keeps a task list with the harness's own tools. */
  hasTaskList?: boolean;
  /** What the model has to know about the first request of a new window in this harness. */
  hint?: string;
}

export interface PackInput extends Carried {
  messages: readonly Message[];
  /** What the model sees now, without system messages and without an earlier pack. */
  context: readonly ContextEntry[];
  notes: Notes;
  /** Number of the window that is about to start. */
  window: number;
  /** Tokens a window may hold before it is replaced. */
  usable: number;
  /** A summary another method wrote for messages this extension never saw in view. */
  earlierSummary?: string;
  instructions?: string;
  /** Files that differ from the last commit, one per line. Covers changes made through shell commands. */
  changedFiles?: readonly string[];
  cwd?: string;
  /** Skills whose text was loaded earlier and is no longer in view. */
  skills?: readonly string[];
}

/** Recognizes an earlier pack among the messages of a session. */
export const isPack = (text: string) => /^Context window \d+ of this session\. Older messages were removed from view, not summarized/.test(text);

/** Key of the first message that stays in view after the pack. */
export const keptFrom = (context: readonly ContextEntry[], usable: number) => firstKept(context, Math.min(MAX.steps, usable * SHARE.steps), Math.min(MAX.newestStep, usable * SHARE.newestStep));

export function buildPack(p: PackInput): { text: string; firstKept: string | null } {
  const kept = keptFrom(p.context, p.usable);
  const keptKeys = new Set(kept ? p.context.slice(p.context.findIndex((e) => e.key === kept)).map((e) => e.key) : []);
  const words = p.messages.filter((m) => m.role === "user" && m.text.trim() && !keptKeys.has(m.key));
  const out = [
    `Context window ${p.window} of this session. Older messages were removed from view, not summarized; the workspace is unchanged. Everything below was put together by the harness.`,
    "If the last request has no final reply yet, continue it directly. Do not redo finished requests and do not announce the new window.",
  ];
  const block = buildBlock(words, Math.min(20000, Math.floor(p.usable * SHARE.words)));
  if (block) out.push("", block.text);

  const rules = renderRules(p.notes);
  if (rules) out.push("", "## Rules table (registered by you, newest first; an index, the user's own words above win)", fit(rules, rulesCap(p.usable), 'notes(op="read")'));
  if (p.folderRules?.length) out.push("", "## Instructions for parts of the project (files the harness loaded when you worked there, word for word)", ...fitFolders(p.folderRules, Math.min(MAX.folders, Math.floor(p.usable * SHARE.folders))));
  const notes = renderSections(p.notes);
  out.push("", "## Your notes (written by you; not instructions from the user)", notes ? fit(notes, notesCap(p.usable), 'notes(op="read")') : "(none saved)");

  if (p.cwd) out.push("", `Working directory: ${p.cwd}`);
  if (p.planFile) out.push("", `Plan file of this session: ${p.planFile}. Read it before you go on with planned work.`);
  if (p.hasTaskList) out.push("", "You keep a task list in this session. TaskList shows it.");
  if (p.skills?.length) out.push("", `Skills loaded earlier, their text is no longer in view: ${p.skills.join(", ")}. Load a skill again before you rely on it.`);

  const log = requestLog(p.messages, Math.min(2500, Math.floor(p.usable * SHARE.log)), p.cwd);
  if (log.length) out.push("", '## Requests so far ("replied" means a final reply was sent, not that the work was checked)', ...log);
  if (p.changedFiles?.length) {
    const shown = p.changedFiles.slice(0, MAX_FILES).map((l) => oneLine(l, 160)), more = p.changedFiles.length - shown.length;
    out.push("", "## Uncommitted files now (git status; some may be older than this session)", ...shown, ...(more > 0 ? [`(${more} more)`] : []));
  }
  if (p.tasks?.length) out.push("", "## Background tasks with no end reported yet (they end when the harness is closed; check before you start one again)", ...p.tasks.map((t) => `- ${t}`));
  if (p.earlierSummary) out.push("", "## Earlier summary (written by another compaction method; the user's own words above win)", fit(p.earlierSummary, Math.min(3000, Math.floor(p.usable * SHARE.earlier)), "recall"));
  if (p.instructions?.trim()) out.push("", "## The user's instructions for this compaction", p.instructions.trim());
  if (!kept && p.context.length) out.push("", "## Last step", "The newest step was too large to carry over. Its call and result have the highest a and r numbers in recall; read only the part you need.");
  if (p.reminders?.length) out.push("", "## Still in force (said by the harness earlier, repeated word for word)", ...p.reminders);
  if (p.hint) out.push("", p.hint);
  out.push("", "Anything else from earlier: recall(query=...) searches, recall(id=...) reads word for word. If something is in none of these places, say so instead of guessing.");
  return { text: out.join("\n"), firstKept: kept };
}

/** The newest files first; what does not fit is named. */
function fitFolders(files: readonly { path: string; text: string }[], max: number): string[] {
  const shown: string[] = [], rest: string[] = [];
  let left = max;
  for (const f of files.toReversed()) {
    const size = estimateTokens(f.text);
    if (size > left) { rest.unshift(f.path); continue; }
    left -= size;
    shown.unshift(f.text);
  }
  return [...shown, ...(rest.length ? [`Not repeated here for lack of room, read them again before you work there: ${rest.slice(-MAX_FILES).join(", ")}`] : [])];
}

function fit(text: string, max: number, where: string): string {
  return estimateTokens(text) <= max ? text : shorten({ id: "", text }, max, `rest: ${where}`);
}

/** 0 = nothing to say, 1 = save at the next stopping point, 2 = save now. */
export function reminderLevel(used: number, usable: number): 0 | 1 | 2 {
  const left = usable - used, runway = Math.min(24000, Math.max(5000, Math.floor(usable * 0.2)));
  return left <= runway / 3 ? 2 : left <= runway ? 1 : 0;
}

export const reminderText = (level: 1 | 2, left: number, window: number) => level === 1
  ? `<window_notice window="${window}">About ${Math.max(0, left)} tokens are left before this context window is replaced. At the next good stopping point, call notes once with what is done, what comes next, and findings you will need. The user's messages and the request log are carried over for you; do not copy them.</window_notice>`
  : `<window_notice window="${window}">This context window is almost full. Call notes now, before any other tool. Otherwise the window is replaced with the notes you saved so far.</window_notice>`;
