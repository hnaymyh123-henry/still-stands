import BasicCompactionEngine from "@deepseek-ai/dsh-compaction-basic";
import { checkpoint, readSession, sessionTools } from "./session.js";

// DSH owns locking, automatic pressure/overflow handling, tail selection,
// pairing, manual /compact, cancellation, metering and durable replacement.
export default class StillStands extends BasicCompactionEngine {
  static inject = [...BasicCompactionEngine.inject, "tools"];

  constructor(ctx, config) {
    super(ctx, config);
    for (const tool of sessionTools()) ctx.tools.register(tool);
  }

  async summarize(input, agent, signal) {
    const state = await readSession(agent.session, input.messages, signal);
    const tokens = input.messages.reduce((sum, m) =>
      m.role === "system" ? sum : sum + this.ctx.tokenMeter.estimateMessage(m), 0);
    const text = checkpoint(state, tokens);
    return { provider: "local", model: "still-stands", summary: [{ type: "text", text }] };
  }
}
