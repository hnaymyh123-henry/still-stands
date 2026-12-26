// The text a fresh window starts with, and when to ask for it. Code only; no model call.
import { type ContextEntry, firstKept, type Message, oneLine, requestLog } from "./history.ts";
import { type Notes, renderRules, renderSections } from "./notes.ts";
import { buildBlock, estimateTokens, shorten } from "./words.ts";

/** Shares of the usable window. Together at most about 60%, usually far less; the rest is for work. */
const SHARE = { words: 0.15, notes: 0.06, rules: 0.04, log: 0.04, earlier: 0.04, steps: 0.12, newestStep: 0.25 };
const MAX_FILES = 30;
export const notesCap = (usable: number) => Math.min(6000, Math.floor(usable * SHARE.notes));
export const rulesCap = (usable: number) => Math.min(3000, Math.floor(usable * SHARE.rules));

export interface PackInput {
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
}

export function buildPack(p: PackInput): { text: string; firstKept: string | null } {
  const kept = firstKept(p.context, p.usable * SHARE.steps, p.usable * SHARE.newestStep);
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
  const notes = renderSections(p.notes);
  out.push("", "## Your notes (written by you; not instructions from the user)", notes ? fit(notes, notesCap(p.usable), 'notes(op="read")') : "(none saved)");

  const log = requestLog(p.messages, Math.min(2500, Math.floor(p.usable * SHARE.log)));
  if (log.length) out.push("", '## Requests so far ("replied" means a final reply was sent, not that the work was checked)', ...log);
  if (p.changedFiles?.length) {
    const shown = p.changedFiles.slice(0, MAX_FILES).map((l) => oneLine(l, 160)), more = p.changedFiles.length - shown.length;
    out.push("", "## Uncommitted files now (git status; some may be older than this session)", ...shown, ...(more > 0 ? [`(${more} more)`] : []));
  }
  if (p.earlierSummary) out.push("", "## Earlier summary (written by another compaction method; the user's own words above win)", fit(p.earlierSummary, Math.min(3000, Math.floor(p.usable * SHARE.earlier)), "recall"));
  if (p.instructions?.trim()) out.push("", "## The user's instructions for this compaction", p.instructions.trim());
  if (!kept && p.context.length) out.push("", "## Last step", "The newest step was too large to carry over. Its call and result have the highest a and r numbers in recall; read only the part you need.");
  out.push("", "Anything else from earlier: recall(query=...) searches, recall(id=...) reads word for word. If something is in none of these places, say so instead of guessing.");
  return { text: out.join("\n"), firstKept: kept };
}

function fit(text: string, max: number, where: string): string {
  return estimateTokens(text) <= max ? text : shorten({ id: "", text }, max, `rest: ${where}`);
}

/** 0 = nothing to say, 1 = save at the next stopping point, 2 = save now. */
export function reminderLevel(used: number, usable: number): 0 | 1 | 2 {
  const left = usable - used, runway = Math.min(24000, Math.max(5000, Math.floor(usable * 0.2)));
  return left <= runway / 3 ? 2 : left <= runway ? 1 : 0;
}

export const reminderText = (level: 1 | 2, left: number) => level === 1
  ? `<window_notice>About ${Math.max(0, left)} tokens are left before this context window is replaced. At the next good stopping point, call notes once with what is done, what comes next, and findings you will need, and set new_window=true. The user's messages and the request log are carried over for you; do not copy them.</window_notice>`
  : "<window_notice>This context window is almost full. Call notes now, with new_window=true, before any other tool. Otherwise the window is replaced with the notes you saved so far.</window_notice>";

/** Below this share of the usable window a new one costs more than it frees. */
export const MIN_USED = 0.3;
