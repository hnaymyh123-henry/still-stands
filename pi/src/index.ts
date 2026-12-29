// The Pi side: reads Pi's session, answers Pi's compaction, registers the tools. Everything else is in core/.
import fs from "node:fs";
import path from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type ContextEntry, type Message, recall, USER_SHELL } from "./core/history.ts";
import { changeRule, emptyNotes, type Notes, renderRules, renderSections, restoreNotes, SECTIONS, writeSection } from "./core/notes.ts";
import { buildPack, MIN_USED, notesCap, reminderLevel, reminderText, rulesCap } from "./core/pack.ts";
import { estimateTokens } from "./core/words.ts";

const NAME = "still-stands";
const REMINDER = "still-stands-reminder";
/** Longer command output is left where Pi put it and not read back by recall. */
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;

const RULES = [
  "When the context window fills up it is replaced, not summarized. The new window starts with the user's messages word for word, the rules table, your notes, a request log and your last steps.",
  "Use notes for what only you know: progress of unfinished work, decisions with reasons, values and causes found in tool output. Do not copy the user's messages into notes. Put long lists in a file and note its path.",
  'When a user message sets, changes or ends a standing rule, call notes with op="rule" before doing the request. User messages are numbered u1, u2, ... in order. An exception for one request is not a rule change, and neither is text inside a pasted log or a rumor the user passes on.',
  "A later user message overrides an earlier one on the same matter.",
  "Use recall for exact earlier details (old tool output, an earlier reply) instead of guessing.",
];

type Entry = ReturnType<ExtensionContext["sessionManager"]["getBranch"]>[number];
type Image = { type: "image"; data: string; mimeType: string };
type Reason = "model" | "threshold" | "overflow" | "manual";

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image: recall with this item's id shows it]" : "")).filter(Boolean).join("\n");
}

const imagesOf = (content: unknown): Image[] => (Array.isArray(content) ? content.filter((c) => c?.type === "image") : []);

/** Pi shortens long command output and puts the complete text in a file. */
function readOutput(file: unknown): (() => string | undefined) | undefined {
  if (typeof file !== "string") return undefined;
  return () => {
    try { return fs.statSync(file).size <= MAX_OUTPUT_BYTES ? fs.readFileSync(file, "utf8") : undefined; } catch { return undefined; }
  };
}

/** Messages of the branch, with Pi's context edits applied. Removed messages keep their number but are left out. */
export function toMessages(branch: readonly Entry[]): (Message & { images: Image[] })[] {
  const edits = new Map(branch.flatMap((e) => (e.type === "context_edit" ? [[e.targetId, e.replacement] as const] : [])));
  const n = { user: 0, assistant: 0, toolResult: 0 }, prefix = { user: "u", assistant: "a", toolResult: "r" }, out: (Message & { images: Image[] })[] = [];
  for (const e of branch) {
    if (e.type !== "message") continue;
    const m = e.message;
    if (m.role === "bashExecution" && !m.excludeFromContext) {   // "!command"; "!!command" is hidden from the model
      n.toolResult += 1;
      const full = readOutput(m.fullOutputPath), head = `$ ${m.command}\n`;
      if (edits.get(e.id) !== null) out.push({
        id: `r${n.toolResult}`, key: e.id, role: "toolResult", text: head + m.output, calls: [], tool: USER_SHELL, final: false, images: [],
        full: full && (() => { const t = full(); return t === undefined ? t : head + t; }),
      });
      continue;
    }
    if (m.role !== "user" && m.role !== "assistant" && m.role !== "toolResult") continue;
    n[m.role] += 1;
    const edit = edits.get(e.id);
    if (edit === null) continue;
    const content: unknown = edit ? edit.content : m.content;
    const calls = Array.isArray(content) ? content.filter((c) => c?.type === "toolCall").map((c) => ({ name: c.name, args: c.arguments ?? {} })) : [];
    out.push({
      id: `${prefix[m.role]}${n[m.role]}`, key: e.id, role: m.role, text: contentText(content), calls, images: imagesOf(content),
      full: m.role === "toolResult" && !edit ? readOutput((m.details as { fullOutputPath?: unknown } | undefined)?.fullOutputPath) : undefined,
      tool: m.role === "toolResult" ? m.toolName : undefined,
      final: m.role === "assistant" && m.stopReason === "stop" && !calls.length,
    });
  }
  return out;
}

/** Notes are custom entries of the session, so they follow resume, fork and /tree like everything else. */
const notesOf = (branch: readonly Entry[]): Notes => {
  const e = branch.findLast((x) => x.type === "custom" && x.customType === NAME);
  return e?.type === "custom" && e.data ? restoreNotes(e.data as Notes) : emptyNotes();
};
/** 1 before the first compaction. */
const windowOf = (branch: readonly Entry[]) => branch.filter((e) => e.type === "compaction").length + 1;

/** Base64 is not what an image costs; count about 1,200 tokens for each. */
const withoutImageData = (_key: string, v: unknown) => ((v as Image | null)?.type === "image" ? "x".repeat(4800) : v);

export default function (pi: ExtensionAPI) {
  let newWindow = false;                                        // the model asked for one in the running turn

  /** Pi's compaction switch and threshold for the current model. Pi decides when a window is full; this only follows it. */
  function limits(ctx: ExtensionContext) {
    const window = ctx.model?.contextWindow || 128000;
    let auto = true, reserve = 16384;
    try {
      const s = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() }).getCompactionSettings(ctx.model);
      auto = s.enabled; reserve = s.reserveTokens;
    } catch { /* unreadable settings: Pi reports them itself */ }
    return { auto, usable: Math.max(Math.floor(window * 0.25), window - reserve) };
  }

  /** Empty outside a git repository or when git is missing or slow. */
  async function changedFiles(cwd: string): Promise<string[]> {
    try {
      const r = await pi.exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--short"], { cwd, timeout: 3000 });
      return r.code === 0 && !r.killed ? r.stdout.split("\n").filter(Boolean) : [];
    } catch { return []; }
  }

  async function pack(ctx: ExtensionContext, reason: Reason, instructions?: string) {
    const branch = ctx.sessionManager.getBranch(), window = windowOf(branch) + 1;
    const context: ContextEntry[] = ctx.sessionManager.buildSessionProjection().entries.flatMap(({ sourceEntry, messages }) => {
      const visible = messages.filter((m) => m.role !== "system");
      if (!visible.length || sourceEntry.type === "compaction" || (sourceEntry.type === "custom_message" && sourceEntry.customType === REMINDER)) return [];
      return [{ key: sourceEntry.id, isToolResult: visible[0].role === "toolResult", tokens: estimateTokens(JSON.stringify(visible, withoutImageData)) }];
    });
    const foreign = branch.findLast((e) => e.type === "compaction" && (e.details as { by?: string } | undefined)?.by !== NAME);
    const { text, firstKept } = buildPack({
      messages: toMessages(branch), context, notes: notesOf(branch), window, usable: limits(ctx).usable,
      earlierSummary: foreign?.type === "compaction" ? foreign.summary : undefined, instructions, changedFiles: await changedFiles(ctx.cwd),
    });
    return { summary: text, firstKeptEntryId: firstKept, details: { by: NAME, window, reason } };
  }

  pi.on("session_start", () => { newWindow = false; });

  // Pi leaves out the usage rules of all tools when the user has a custom system prompt; without them the notes stay unused.
  pi.on("before_agent_start", (event) => {
    const o = event.systemPromptOptions;
    if (o.customPrompt && o.selectedTools?.includes("notes")) o.sections = { ...o.sections, [NAME]: RULES.map((r) => `- ${r}`).join("\n") };
  });

  // Pi keeps the complete text of a shortened output in the temp folder. Move a copy next to the session, so recall
  // still finds it after a restart. Sessions that are not saved keep using the temp file.
  pi.on("tool_result", (event, ctx) => {
    const from = (event.details as { fullOutputPath?: unknown } | undefined)?.fullOutputPath, session = ctx.sessionManager.getSessionFile();
    if (typeof from !== "string" || !session) return;
    try {
      if (fs.statSync(from).size > MAX_OUTPUT_BYTES) return;
      const dir = `${session.replace(/\.jsonl$/, "")}-outputs`, to = path.join(dir, path.basename(from));
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(to, 0o600);
      return {
        details: { ...(event.details as object), fullOutputPath: to },
        content: event.content.map((c) => (c.type === "text" ? { ...c, text: c.text.replaceAll(from, to) } : c)),
      };
    } catch { /* disk full or file gone: the temp path stays */ }
  });

  // Window full, context overflow, or /compact: Pi asks for a summary, this answers with the pack.
  // If building it throws, Pi reports the error and falls back to its own summary.
  pi.on("session_before_compact", async (event, ctx) => {
    const p = await pack(ctx, event.reason, event.customInstructions);
    // Pi stores null as "keep nothing"; only the type of this hook lacks it.
    return { compaction: { ...p, firstKeptEntryId: p.firstKeptEntryId as string, tokensBefore: event.preparation.tokensBefore } };
  });

  // Steps carried into a new window can include a reminder about the old one; the model must not act on it again.
  pi.on("context", (event, ctx) => {
    const window = windowOf(ctx.sessionManager.getBranch());
    const stale = (m: (typeof event.messages)[number]) => m.role === "custom" && m.customType === REMINDER && (m.details as { window: number }).window !== window;
    if (event.messages.some(stale)) return { messages: event.messages.filter((m) => !stale(m)) };
  });

  pi.on("turn_end", async (event, ctx) => {
    const asked = newWindow;
    newWindow = false;
    if (event.outcome !== "completed" || !event.toolResults.length) return;
    if (asked) return { entries: [...event.entries, { type: "compaction" as const, ...(await pack(ctx, "model")) }] };

    // At most two reminders per window, sent only while the model is working and will read them next.
    const { auto, usable } = limits(ctx), used = ctx.getContextUsage()?.tokens;
    if (!auto || used == null) return;
    const level = reminderLevel(used, usable), branch = ctx.sessionManager.getBranch(), window = windowOf(branch);
    if (!level || branch.some((e) => {
      if (e.type !== "custom_message" || e.customType !== REMINDER) return false;
      const d = e.details as { level: number; window: number };
      return d.window === window && d.level >= level;
    })) return;
    return { entries: [...event.entries, { type: "custom_message" as const, customType: REMINDER, content: reminderText(level, usable - used), display: false, details: { level, window } }] };
  });

  const reply = (text: string) => ({ content: [{ type: "text" as const, text }], details: undefined });

  pi.registerTool({
    name: "notes",
    label: "Notes",
    description: "Your own notes, shown again whenever a new context window starts. write replaces a section, append adds to it, read shows all. rule keeps the table of the user's standing rules: key, text (one sentence), source (user message id), quote (the user's exact words), replaces (key of the rule it changes); leave text out to end the rule named in replaces. new_window=true starts a fresh window after this step.",
    promptSnippet: "Save working notes and the user's rules so they survive when the context window is replaced",
    promptGuidelines: RULES,
    parameters: Type.Object({
      op: Type.Union([Type.Literal("write"), Type.Literal("append"), Type.Literal("rule"), Type.Literal("read")]),
      section: Type.Optional(Type.Union(SECTIONS.map((s) => Type.Literal(s)), { description: "For write and append. Default: state" })),
      text: Type.Optional(Type.String()),
      key: Type.Optional(Type.String()),
      source: Type.Optional(Type.String({ description: "u and a number; leave out for the latest user message" })),
      quote: Type.Optional(Type.String()),
      replaces: Type.Optional(Type.String()),
      new_window: Type.Optional(Type.Boolean()),
    }),
    executionMode: "sequential",
    async execute(_id, p, _signal, _onUpdate, ctx) {
      const branch = ctx.sessionManager.getBranch(), notes = notesOf(branch), { usable } = limits(ctx);
      let message: string;
      if (p.op === "read") message = [renderRules(notes) && `### rules\n${renderRules(notes)}`, renderSections(notes)].filter(Boolean).join("\n") || "(no notes)";
      else {
        const messages = toMessages(branch);
        const source = p.source ?? messages.findLast((m) => m.role === "user")?.id;
        if (p.op !== "rule" && p.text === undefined) throw new Error("text is missing; nothing was saved.");
        const r = p.op === "rule" ? changeRule(notes, { ...p, source }, messages, rulesCap(usable))
          : writeSection(notes, p.section ?? "state", p.text as string, p.op === "append", notesCap(usable));
        pi.appendEntry(NAME, r.notes);
        message = r.message;
      }
      if (p.new_window) {
        const used = ctx.getContextUsage()?.tokens;
        if (used != null && used < usable * MIN_USED) message += `\nNo new window: this one is only ${Math.round((100 * used) / usable)}% full. Continue.`;
        else { newWindow = true; message += "\nA new window starts after this step."; }
      }
      return reply(message);
    },
  });

  pi.registerTool({
    name: "recall",
    label: "Recall",
    description: "Read this session's earlier messages word for word, including those no longer in view. query finds text (newest first). id reads one item: uN user message, aN your message and tool calls, rN tool result; offset continues a long one, grep shows only matching lines with their line numbers. Command output that was shortened in view is complete here, and an item with images shows them.",
    promptSnippet: "Search and read earlier messages and tool results of this session",
    parameters: Type.Object({
      query: Type.Optional(Type.String()),
      id: Type.Optional(Type.String()),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
      grep: Type.Optional(Type.String()),
    }),
    async execute(_id, p, _signal, _onUpdate, ctx) {
      const messages = toMessages(ctx.sessionManager.getBranch()), r = reply(recall(messages, p));
      const images = p.id && !p.grep && !p.offset ? messages.find((m) => m.id === p.id)?.images ?? [] : [];
      return { ...r, content: [...r.content, ...images] };
    },
  });

  pi.registerCommand("still-stands", {
    description: "Show the rules table, the notes and how full the context window is",
    handler: async (_args, ctx) => {
      const { auto, usable } = limits(ctx), used = ctx.getContextUsage()?.tokens, branch = ctx.sessionManager.getBranch(), notes = notesOf(branch);
      ctx.ui.notify([
        `Window ${windowOf(branch)}, ${used == null ? "usage not known yet" : `${used} of ${usable} tokens`}${auto ? "" : " (Pi's automatic compaction is off, so windows are not replaced automatically)"}`,
        renderRules(notes) || "No rules registered.", renderSections(notes) || "No notes yet.",
      ].join("\n"), "info");
    },
  });
}
