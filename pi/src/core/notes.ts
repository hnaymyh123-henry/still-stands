// The model's notes and its table of the user's rules.
import type { Message } from "./history.ts";
import { estimateTokens } from "./words.ts";

export const SECTIONS = ["state", "findings", "todo"] as const;
export type Section = (typeof SECTIONS)[number];
export interface Rule { key: string; text: string; source: string; quote: string }
export interface Notes { sections: Partial<Record<Section, string>>; rules: Rule[]; retired: { key: string; text: string; by: string }[] }

export const emptyNotes = (): Notes => ({ sections: {}, rules: [], retired: [] });

// Older versions could save a rule again after it was withdrawn. An equal
// source is valid in a snapshot: replacing a rule also retires its prior text.
export function restoreNotes<T extends Notes>(n: T): T {
  if (!n.retired.length || !n.rules.length) return n;
  const ended = new Map<string, number>();
  for (const r of n.retired) ended.set(r.key, Math.max(ended.get(r.key) ?? -1, Number(r.by.slice(1))));
  const rules = n.rules.filter(r => Number(r.source.slice(1)) >= (ended.get(r.key) ?? -1));
  return rules.length === n.rules.length ? n : { ...n, rules };
}

export function renderSections(n: Notes): string {
  return SECTIONS.filter((s) => n.sections[s]).map((s) => `### ${s}\n${n.sections[s]}`).join("\n");
}

const RETIRED_SHOWN = 8;
export function renderRules(n: Notes): string {
  const newest = n.rules.toSorted((a, b) => Number(b.source.slice(1)) - Number(a.source.slice(1)));
  return [
    ...newest.map((r) => `- ${r.key} [${r.source}]: ${r.text} (user's words: "${r.quote}")`),
    ...n.retired.slice(-RETIRED_SHOWN).map((r) => `- NO LONGER VALID: ${r.key} "${r.text}" (ended by ${r.by})`),
  ].join("\n");
}

/** Limits in tokens. A change that makes things smaller is always accepted, also after switching to a smaller model. */
function check(before: string, after: string, cap: number, what: string): number {
  const size = estimateTokens(after);
  if (size > cap && size >= estimateTokens(before)) throw new Error(`Not saved: ${what} would be about ${size} tokens, the limit is ${cap}. Shorten or remove something first; put long content in a file and note its path.`);
  return size;
}

export function writeSection(n: Notes, section: Section, text: string, append: boolean, cap: number): { notes: Notes; message: string } {
  const old = n.sections[section];
  const notes = { ...n, sections: { ...n.sections, [section]: append && old ? `${old}\n${text}` : text } };
  const size = check(renderSections(n), renderSections(notes), cap, "notes");
  return { notes, message: `Saved. Notes use about ${size} of ${cap} tokens.` };
}

export interface RuleChange { key?: string; text?: string; source?: string; quote?: string; replaces?: string }

// A successful call in an older log may replace a stale registration that
// replay now rejects. Allow its same-key successor to be checked as a fresh
// registration. Live calls must still name a valid replacement target.
export function replayChange<T extends RuleChange & { op?: string }>(n: Notes, c: T): T {
  const key = c.key?.trim();
  if (c.op === "rule" && c.text && key && c.replaces?.trim() === key
    && !n.rules.some(r => r.key === key) && n.retired.some(r => r.key === key)) {
    return { ...c, replaces: undefined };
  }
  return c;
}

/**
 * Registers a standing rule, or ends one (no text). Both need the user's exact words, so the model cannot invent a rule
 * or drop one the user never withdrew.
 */
export function changeRule(n: Notes, c: RuleChange, messages: readonly Message[], cap: number): { notes: Notes; message: string } {
  const quote = c.quote?.trim();
  const source = messages.find((m) => m.role === "user" && m.id === c.source);
  if (!quote || !source?.text.includes(quote)) {
    const holder = quote ? messages.findLast((m) => m.role === "user" && m.text.includes(quote)) : undefined;
    throw new Error(`Rule not changed: source must be the id of a user message and quote must be copied exactly from it.${holder ? ` That quote is in ${holder.id}.` : ""}`);
  }
  const target = (c.replaces ?? c.key)?.trim();
  const old = n.rules.find((r) => r.key === target);
  if (c.replaces && !old) throw new Error(`Rule not changed: there is no rule "${c.replaces}". Rules: ${n.rules.map((r) => r.key).join(", ") || "none"}.`);
  const text = c.text?.trim();
  if (!text && !old) throw new Error("Rule not changed: give text for a new rule, or replaces for the rule that ended.");
  if (old && Number(source.id.slice(1)) < Number(old.source.slice(1))) throw new Error(`Rule not changed: ${source.id} is older than ${old.source}, which set "${old.key}". The later message wins.`);
  const key = c.key?.trim() || old?.key || `rule${n.rules.length + n.retired.length + 1}`;
  if (old?.key !== key && n.rules.some((r) => r.key === key)) throw new Error(`Rule not changed: "${key}" is already used by another rule. Choose another key.`);
  // A vacant key (including a rename destination) needs a source strictly after
  // its last withdrawal. The display limit on retired rules is not a history limit.
  if (text && old?.key !== key) {
    let ended = -1;
    for (const r of n.retired) if (r.key === key) ended = Math.max(ended, Number(r.by.slice(1)));
    if (Number(source.id.slice(1)) <= ended) throw new Error(`Rule not changed: "${key}" ended at u${ended}. Use a user message newer than u${ended}.`);
  }
  const rules = n.rules.filter((r) => r !== old);
  if (text) rules.push({ key, text, source: source.id, quote });
  // A same-message edit keeps the key active. Ending or renaming it closes the old key.
  const retired = old && (!text || old.key !== key || old.source !== source.id)
    ? [...n.retired, { key: old.key, text: old.text, by: source.id }] : n.retired;
  const notes = { ...n, rules, retired };
  if (text) check(renderRules(n), renderRules(notes), cap, "the rules table");
  return { notes, message: text ? `Rule "${key}" registered${old ? ` in place of "${old.text}"` : ""}.` : `Rule "${old?.key}" ended.` };
}
