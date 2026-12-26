// Integration test with the real DSH engine, native registry and SessionStore.
// No adapter or API key is configured. An accidental summary call must fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { createMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { createLiveSession, mountAgentLoopTestDependencies } from "@deepseek-ai/dsh-agent-loop-testkit";
import TokenMeter from "@deepseek-ai/dsh-token-meter";
import StillStands from "../index.js";

test("DSH commits two manual checkpoints and can still recall the original correction", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(StillStands, { retainTail: true, quoteTokens: 0 });
  const session = await createLiveSession(ctx, { id: "still-stands-test" });
  const signal = new AbortController().signal;
  const agent = { session, options: {}, runMaintenance: task => task(signal) };
  const text = str => [{ type: "text", text: str }];
  const original = "From now on retries must reuse the original job ID.";
  for (const turn of [1, 2]) {
    session.append("turn/start", { turn });
    session.append("user/message", createUserMessage({
      source: { kind: "user" }, content: text(turn === 1 ? original : "Now update the worker.")
    }), { surfaceOp: "append" });
    session.append("step/start", { turn, step: 1 });
    if (turn === 1) session.append("request/header", {
      header: { config: { provider: "offline", model: "none" } }, reason: "initial"
    });
    session.append("assistant/message", {
      turn, step: 1, stream: [],
      message: createMessage({ role: "assistant", source: { kind: "model", provider: "offline", model: "none" },
        content: text("Test log. ".repeat(2500)) })
    }, { surfaceOp: "append" });
    session.append("step/end", { turn, step: 1 });
    session.append("turn/end", { turn, reason: { kind: "completed" } });
    const result = await ctx.compaction.compactNow(agent, signal);
    assert.ok(result.summary[0].text.includes(original));
    const landed = session.deriveMessages().filter(m => m.source.kind === "compact-checkpoint");
    assert.equal(landed.length, 1);
    assert.ok(landed[0].content.some(b => b.text?.includes(original)));
  }
  const recall = ctx.tools.getAll().find(tool => tool.name === "recall");
  assert.ok((await recall.execute({ query: "original job" }, { agent, signal })).includes(original));
});
