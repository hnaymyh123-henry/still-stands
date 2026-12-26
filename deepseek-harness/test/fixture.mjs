import { readSession, checkpoint, sessionTools } from "../session.js";

export function fixture(events = [], nodes = []) {
  const tools = new Map(sessionTools().map(t => [t.name, t]));
  const session = {
    surface: { nodes }, readEvents: async () => [...events],
    deriveEventMessage: e => e.type === "user/message" ? e.data : e.data.message,
  };
  function push(type, data) {
    const seq = events.length;
    events.push({ type, seq, data });
    return seq;
  }
  function add(role, text, source = role, extra = {}, data = {}) {
    const message = { role, id: "m" + events.length, content: [{ type: "text", text }],
      source: { kind: source }, ...extra };
    const seq = push(role === "tool" ? "tool/result" : role + "/message",
      role === "user" ? message : { message, ...data });
    nodes.push(seq);
    return seq;
  }
  const region = () => nodes.map(i => session.deriveEventMessage(events[i]));
  async function call(name, args, fail = false) {
    const t = tools.get(name);
    const result = await t.execute(args, { agent: { session } });
    add("tool", result, "tool", { isError: fail }, { meta: t.output.presentationMeta(args, result) });
    return result;
  }
  async function compact(count = nodes.length, budget = 4500) {
    const state = await readSession(session, region().slice(0, count));
    const text = checkpoint(state, budget);
    const compactionId = "c" + events.length;
    push("compaction/summary", { compactionId, shadowedSeqs: nodes.splice(0, count) });
    add("user", text, "compact-checkpoint", { source: { kind: "compact-checkpoint", compactionId } });
    nodes.unshift(nodes.pop());
    return text;
  }
  return { events, nodes, session, add, compact, call, region, state: () => readSession(session) };
}
