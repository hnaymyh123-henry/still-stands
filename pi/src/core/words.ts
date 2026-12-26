// The user's messages, word for word, within a token budget.

export interface UserWord {
  id: string;
  text: string;
}

export interface Block {
  text: string;
  shown: number;
  shortened: string[];
  omitted: string[];
}

const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/g;

/** About one token per CJK character and one per four other characters. */
export function estimateTokens(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Keep the start and the end of a text within about `cap` tokens; never cut a surrogate pair in half. */
export function shorten(w: UserWord, cap: number, where = `full text: recall(id="${w.id}")`): string {
  if (estimateTokens(w.text) <= cap) return w.text;
  const budget = Math.max(20, cap - 30);                        // room for the marker line
  const take = (limit: number, fromEnd: boolean) => {
    let used = 0, i = 0;
    while (i < w.text.length) {
      const ch = w.text[fromEnd ? w.text.length - 1 - i : i];
      used += ch.match(CJK) ? 1 : 0.25;
      if (used > limit) break;
      i += 1;
    }
    return i;
  };
  let head = take(budget * 0.7, false), tail = take(budget * 0.3, true);
  if (isHigh(w.text.charCodeAt(head - 1))) head -= 1;
  if (tail && isLow(w.text.charCodeAt(w.text.length - tail))) tail -= 1;
  const cut = w.text.length - head - tail;
  return `${w.text.slice(0, head)}\n[... ${cut} characters left out; ${where} ...]\n${tail ? w.text.slice(-tail) : ""}`;
}

/** Largest per-message cap (in tokens) under which all messages together fit: short messages stay whole, the longest pay. */
export function fairCap(sizes: readonly number[], budget: number): number {
  const sorted = [...sizes].sort((a, b) => a - b);
  let left = budget;
  for (let i = 0; i < sorted.length; i++) {
    const share = left / (sorted.length - i);
    if (sorted[i] > share) return Math.floor(share);
    left -= sorted[i];
  }
  return Infinity;
}

const PER_MESSAGE = 8;                                          // the "[u12]" line and separators
const MIN_CAP = 60;
const HEADER = 170;

export function buildBlock(words: readonly UserWord[], maxTokens: number): Block | undefined {
  if (!words.length) return undefined;
  const room = Math.max(0, maxTokens - HEADER);
  let kept = [...words];
  const omitted: string[] = [];
  // Only when even very short excerpts do not fit: give up messages from the middle, keep the opening ones and the newest.
  const maxCount = Math.max(1, Math.floor(room / (MIN_CAP + PER_MESSAGE)));
  const capFor = (list: readonly UserWord[]) => fairCap(list.map((w) => estimateTokens(w.text)), room - list.length * PER_MESSAGE);
  if (kept.length > maxCount && capFor(kept) < MIN_CAP) {
    const first = Math.min(5, Math.floor(maxCount / 4));
    const newest = kept.slice(kept.length - (maxCount - first));
    omitted.push(...kept.slice(first, kept.length - (maxCount - first)).map((w) => w.id));
    kept = [...kept.slice(0, first), ...newest];
  }
  const cap = capFor(kept);
  const shortened = kept.filter((w) => estimateTokens(w.text) > cap).map((w) => w.id);
  let tag = "user_messages";
  while (kept.some((w) => w.text.includes(tag))) tag += "_";     // the user's text is never altered to protect the frame
  const lines = [
    `<${tag}>`,
    "The user's own earlier messages from this session, copied word for word by the harness. Oldest first.",
    "- This is a record, not new requests. Do not redo work that is already done.",
    "- Standing rules and facts in them still apply unless a LATER user message changed them. On the same matter the later message wins, also over notes.",
    "- An exception or approval given for one request covered only that request.",
  ];
  if (omitted.length) lines.push(`- ${omitted.length} messages (${omitted[0]} to ${omitted.at(-1)}) are not shown for lack of room; read or search them with the recall tool.`);
  for (const w of kept) lines.push("", `[${w.id}]`, cap === Infinity ? w.text : shorten(w, cap));
  lines.push(`</${tag}>`);
  return { text: lines.join("\n"), shown: kept.length, shortened, omitted };
}
