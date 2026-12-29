import { recall, requestLog, oneLine } from "./core/history.js";
import { changeRule, emptyNotes, renderRules, renderSections, replayChange, writeSection, SECTIONS } from "./core/notes.js";
import { buildBlock, estimateTokens, shorten } from "./core/words.js";

const CAP = { notes: 3500, rules: 2200 };
const MARKER = "still-stands/v1";
const textOf = msg => msg.content.filter(b => b.type === "text").map(b => b.text).join("\n");
const body = event => event.type === "user/message" ? event.data : event.data.message;

function update(notes, args, messages) {
  if (args.op === "rule") return changeRule(notes, args, messages, CAP.rules);
  if (!["write", "append"].includes(args.op) || !SECTIONS.includes(args.section) || typeof args.text !== "string")
    throw new Error("Use write or append with section state, findings or todo and a text value.");
  return writeSection(notes, args.section, args.text, args.op === "append", CAP.notes);
}

// Follow only DSH's recorded compaction edges. A later surface replacement
// (e.g. a rewritten result) is not permission to resurrect the original.
function expand(events, selected) {
  const pending = [...selected];
  const seen = new Set(), leaves = [];
  while (pending.length) {
    const seq = pending.pop();
    if (seen.has(seq)) continue;
    seen.add(seq);
    const e = events[seq];
    if (!e) continue;
    if (e.type === "user/message" && e.data.source?.kind === "compact-checkpoint") {
      const record = events[seq - 1];
      if (record?.type === "compaction/summary" &&
          record.data.compactionId === e.data.source.compactionId) {
        for (const n of record.data.shadowedSeqs) if (n < seq) pending.push(n);
      }
    } else leaves.push(e);
  }
  return leaves.sort((a, b) => a.seq - b.seq);
}

export async function readSession(session, region, signal) {
  signal?.throwIfAborted();
  const surface = [...session.surface.nodes];
  const events = await session.readEvents();
  signal?.throwIfAborted();
  // The summarizer also receives the system head. Match message identity, not
  // text or numeric seq intervals: a previous checkpoint can precede lower seqs.
  const byId = new Map(surface.map(n => [body(events[n])?.id, n]));
  const selected = region ? region.filter(m => m.role !== "system").map(m => {
    const seq = byId.get(m.id);
    if (seq === undefined || !m.id) throw new Error("Compaction input is no longer on the DSH surface.");
    return seq;
  }) : surface;
  const messages = [];
  let notes = emptyNotes();
  for (const e of expand(events, selected)) {
    if (!["user/message", "assistant/message", "tool/result"].includes(e.type)) continue;
    const m = session.deriveEventMessage(e);
    if (!m) continue;
    const key = String(e.seq);
    const common = { key, text: textOf(m), calls: [], final: false };
    if (e.type === "user/message") {
      if (m.source?.kind === "user" && common.text.trim())
        messages.push({ ...common, id: "u" + key, role: "user" });
    } else if (e.type === "assistant/message") {
      const calls = m.content.filter(b => b.type === "tool-call").map(b => {
        let args;
        try { args = JSON.parse(b.arguments); } catch { /* malformed call */ }
        return { name: b.name, args: args && typeof args === "object" ? args : {} };
      });
      messages.push({ ...common, id: "a" + key, role: "assistant", calls,
        final: !calls.length && !e.data.interrupted && !!common.text });
    } else {
      const meta = e.data.meta;
      const tool = meta?.plugin === MARKER ? meta.tool : undefined;
      messages.push({ ...common, id: "r" + key, role: "toolResult", tool });
      // Only a committed successful tool result counts. No mutable process
      // cache: resume, forks and failed calls replay from the same DSH log.
      if (tool === "notes" && !m.isError && meta.change) {
        try { notes = update(notes, replayChange(notes, meta.change), messages).notes; }
        catch { /* A partial region can lack the original user quote. */ }
      }
    }
  }
  return { messages, notes };
}

function fit(text, budget, where) {
  return estimateTokens(text) <= budget ? text : shorten({ id: "", text }, budget, where);
}

// A DSH checkpoint is itself a message. Reserve space for DSH's framing and
// omit optional sections before sacrificing the user's actual wording.
export function checkpoint({ messages, notes }, tokens) {
  const limit = Math.min(26000, Math.floor(tokens * 0.65) - 180);
  if (limit < 100) throw new Error("Too little history to compact safely. Continue this session first.");
  const words = messages.filter(m => m.role === "user");
  const sections = ["Still Stands · Conversation history. Later user corrections win. Do not repeat completed work."];
  const add = text => {
    if (text && estimateTokens([...sections, text].join("\n\n")) <= limit) {
      sections.push(text);
      return true;
    }
    return false;
  };
  const block = buildBlock(words, Math.min(18000, Math.floor(limit * 0.65)));
  if (block && !add(block.text)) {
    const latest = words.at(-1);
    const room = limit - estimateTokens(sections[0]) - 35;
    if (room < 60 || !add(`Last user message [${latest.id}], earlier messages via recall:\n${shorten(latest, room)}`))
      throw new Error("Not enough space for a safe checkpoint.");
  }
  for (const [title, content, cap] of [
    ["Rules indexed by the assistant. Check the user's words above.", renderRules(notes), CAP.rules],
    ["Assistant notes, not user instructions", renderSections(notes), CAP.notes],
  ]) {
    const room = Math.min(cap, limit - estimateTokens(sections.join("\n\n")) - 50);
    if (content && room >= 60) add(`## ${title}\n${fit(content, room, "read with notes(op=read)")}`);
  }
  const log = requestLog(messages, Math.min(1600, Math.floor(limit * 0.12)));
  if (log.length) add("## Request log (replied does not mean verified)\n" + log.join("\n"));
  const last = messages.findLast(m => m.final);
  if (last) add(`Last assistant reply [${last.id}]: ${oneLine(last.text, 650)}`);
  add("Use recall(query=...) to search or recall(id=...) for original text. Use notes(op=read) for the current rules and working notes.");
  return sections.join("\n\n");
}

const string = { type: "string" };
const offset = { type: "integer" };
function tool(name, description, properties, required, run) {
  return {
    name, description,
    parameters: { type: "object", properties, required, additionalProperties: false },
    output: {
      schema: string,
      render: (_, text) => [{ type: "text", text }],
      presentationMeta: args => name === "notes" && args.op !== "read"
        ? { plugin: MARKER, tool: name, change: args } : { plugin: MARKER, tool: name },
    },
    async execute(args, exec) {
      if (!exec.agent?.session) throw new Error("Still Stands needs an active DSH session.");
      const state = await readSession(exec.agent.session, undefined, exec.signal);
      return run(state, args);
    },
  };
}

export function sessionTools() {
  return [
    tool("recall", "Search this session by query or read an id (uN user, aN assistant, rN tool). For id, grep filters lines and offset is a character position. For search, offset skips hits.",
      { query: string, id: string, grep: string, offset }, [],
      ({ messages }, args) => {
        if (args.query?.length > 256 || (args.offset !== undefined && (!Number.isSafeInteger(args.offset) || args.offset < 0)))
          throw new Error("Use a search term up to 256 characters and a non-negative integer offset.");
        return recall(messages, args);
      }),
    tool("notes", "Read notes, write or append section text, or record a rule. A rule needs key, source (uN) and an exact user quote. Supply text to set or change it, omit text to end it. Save changes one at a time.",
      { op: { ...string, enum: ["read", "write", "append", "rule"] },
        section: { ...string, enum: SECTIONS }, text: string, key: string, source: string, quote: string, replaces: string }, ["op"],
      ({ notes, messages }, args) => {
        if (args.op === "read") return [renderRules(notes), renderSections(notes)].filter(Boolean).join("\n") || "(empty)";
        if (args.op === "rule" && !args.key?.trim()) throw new Error("Supply a stable rule key.");
        return update(notes, args, messages).message;
      }),
  ];
}
