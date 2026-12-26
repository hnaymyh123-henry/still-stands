// The session as this extension sees it, independent of the harness: numbered messages, search, request log, last steps.
import { estimateTokens } from "./words.ts";

declare global { interface String { toWellFormed(): string } }

/** Tools of this extension. Their calls and results only echo older content, so search skips them. */
export const OWN_TOOLS = new Set(["notes", "recall"]);
/** Marks output of a command the user ran, which is numbered with the tool results. */
export const USER_SHELL = "user shell";
/** Tools that change a file, in lower case. */
const EDIT_TOOLS = new Set(["edit", "write", "multiedit", "notebookedit"]);
const PAGE_TOKENS = 3000;

export interface Message {
  /** uN user, aN assistant, rN tool result. Counted over the whole session, so an id never moves. */
  id: string;
  /** The harness's own id for the entry. */
  key: string;
  role: "user" | "assistant" | "toolResult";
  text: string;
  /** Reads the complete text when `text` was shortened before it was stored; undefined if that copy is gone. */
  full?: () => string | undefined;
  calls: { name: string; args: Record<string, unknown>; id?: string }[];
  /** For tool results: the tool, or USER_SHELL for a command the user ran in the harness. */
  tool?: string;
  /** Assistant message that ended normally without calling a tool. */
  final: boolean;
}

const fullText = (m: Message) =>
  [m.full?.() ?? m.text, ...m.calls.filter((c) => !OWN_TOOLS.has(c.name)).map((c) => `[call ${c.name}] ${JSON.stringify(c.args)}`)].filter(Boolean).join("\n");

export const oneLine = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max).toWellFormed()}…`;
};

/** One line per user request: what was asked, whether a final reply was sent, edited files, where the tool results are. */
export function requestLog(messages: readonly Message[], maxTokens: number, cwd = ""): string[] {
  const inside = (file: string) => cwd && /^[\\/]/.test(file.slice(cwd.length)) && file.toLowerCase().startsWith(cwd.toLowerCase());
  const units: { id: string; ask: string; reply: string; files: Set<string>; from: string; to: string }[] = [];
  for (const m of messages) {
    if (m.role === "user") { units.push({ id: m.id, ask: oneLine(m.text, 80), reply: "", files: new Set(), from: "", to: "" }); continue; }
    const cur = units.at(-1);
    if (!cur) continue;
    if (m.role === "toolResult") { cur.from ||= m.id; cur.to = m.id; if (m.tool !== USER_SHELL) cur.reply = ""; }
    for (const c of m.calls) {
      const file = c.args.path ?? c.args.file_path ?? c.args.notebook_path;
      if (EDIT_TOOLS.has(c.name.toLowerCase()) && typeof file === "string") cur.files.add(inside(file) ? file.slice(cwd.length + 1) : file);
    }
    if (m.final) cur.reply = oneLine(m.text, 160);
  }
  const lines = units.map((u, i) => {
    const state = u.reply ? `replied: "${u.reply}"` : i === units.length - 1 ? "CURRENT, no final reply yet" : "no final reply was sent";
    const files = u.files.size ? `; edited ${[...u.files].slice(0, 6).join(", ")}${u.files.size > 6 ? ` and ${u.files.size - 6} more` : ""}` : "";
    return `- ${u.id} "${u.ask}" → ${state}${files}${u.to ? `; tool results ${u.from}-${u.to}` : ""}`;
  });
  let used = 0, first = lines.length;
  while (first > 0 && used + estimateTokens(lines[first - 1] as string) <= maxTokens) used += estimateTokens(lines[--first] as string);
  return first ? [`- (${first} older requests not listed; use recall)`, ...lines.slice(first)] : lines;
}

/** One entry of the current context, oldest first. */
export interface ContextEntry { key: string; isToolResult: boolean; tokens: number }

/**
 * The first entry to carry over unchanged: as many of the newest steps as fit. A step is an assistant message with its
 * tool results, so calls and results are never separated. The newest step may be larger than the budget for all.
 * Returns null when even that one is too large.
 */
export function firstKept(context: readonly ContextEntry[], budget: number, newestMax: number): string | null {
  let used = 0, step = 0, kept: string | null = null;
  for (const e of context.toReversed()) {
    step += e.tokens;
    if (e.isToolResult) continue;
    if (used + step > (kept ? budget : newestMax)) break;
    used += step; step = 0; kept = e.key;
  }
  return kept;
}

export interface RecallQuery { query?: string; id?: string; offset?: number; grep?: string }

export function recall(messages: readonly Message[], p: RecallQuery): string {
  if (p.id) {
    const m = messages.find((x) => x.id === p.id);
    if (!m) return `No item ${p.id}.`;
    let text = fullText(m);
    if (p.grep) {
      const g = p.grep.toLowerCase();
      text = text.split("\n").flatMap((l, i) => (l.toLowerCase().includes(g) ? [`${i + 1}: ${l}`] : [])).join("\n");
      if (!text) return `No line of ${p.id} contains that text.`;
    }
    const from = p.offset ?? 0, end = pageEnd(text, from);
    return (text.slice(from, end) || "(empty)") + (end < text.length ? `\n[${text.length - end} more characters: offset=${end}]` : "");
  }
  const q = p.query?.toLowerCase();
  if (!q) throw new Error("Give a query or an id.");
  const hits = messages.filter((m) => !(m.tool && OWN_TOOLS.has(m.tool))).map((m) => ({ id: m.id, text: fullText(m) })).filter((x) => x.text.toLowerCase().includes(q)).reverse();
  if (!hits.length) return "Nothing in this session contains that text. Try a shorter or different one.";
  const skip = p.offset ?? 0, shown = hits.slice(skip, skip + 12);
  const lines = shown.map((x) => {
    const i = x.text.toLowerCase().indexOf(q);
    return `[${x.id}] ${x.text.slice(Math.max(0, i - 120), i + q.length + 160).toWellFormed()}`;
  });
  const rest = hits.length - skip - shown.length;
  return lines.join("\n---\n") + (rest > 0 ? `\n[${rest} older matches: offset=${skip + shown.length}]` : "");
}

/** End of a page of about PAGE_TOKENS, never inside a surrogate pair. */
function pageEnd(text: string, from: number): number {
  let end = Math.min(text.length, from + PAGE_TOKENS * 4);
  while (end > from + 1 && estimateTokens(text.slice(from, end)) > PAGE_TOKENS) end = from + Math.floor((end - from) * 0.8);
  const c = text.charCodeAt(end - 1);
  return end < text.length && c >= 0xd800 && c <= 0xdbff ? end + 1 : end;
}
