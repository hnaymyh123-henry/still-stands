// Integration test with the real DSH engine, native registry and SessionStore.
// No API key or external model. Exercise manual and automatic compaction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { createMessage, createUserMessage, LlmAdapter } from "@deepseek-ai/dsh-llm";
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
  MemorySessionDataService, replaySessionFixture } from "@deepseek-ai/dsh-agent-loop-testkit";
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

test("a native notes call survives automatic pressure and reaches the next request", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx);
  const harness = await mountAgentLoopTestHarness(ctx);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(StillStands, { thresholdRatio: 0.5, retainTail: true, retainTokens: 1000 });
  const quote = "Deduplicate by event ID across restarts.";
  const requests = [];
  let agent;
  class LocalAdapter extends LlmAdapter {
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, context: { contextWindow: 100000 } };
    }
    async *stream(options) {
      requests.push(options.messages);
      const first = requests.length === 1;
      const source = (await agent.session.readEvents()).find(e => e.type === "user/message" && e.data.source.kind === "user");
      const block = first
        ? { type: "tool-call", name: "notes", id: "set-rule", arguments: JSON.stringify({
            op: "rule", key: "webhooks", source: "u" + source.seq, quote, text: "Deduplicate by event ID." }) }
        : { type: "text", text: requests.length <= 3 ? "log ".repeat(28000) : "done" };
      yield { type: "block-start", index: 0, blockType: block.type };
      yield { type: "block-end", index: 0, block };
      yield { type: "finish", reason: { kind: first ? "tool-calls" : "stop" } };
    }
  }
  ctx.llm.registerAdapter(["offline"], new LocalAdapter());
  agent = await harness.create("pressure", { provider: "offline", model: "fixture" });
  for (const text of [quote, "Inspect the first handler.", "Update the second handler."]) {
    agent.followup(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text }] }));
    await agent.whenIdle();
  }
  const log = await agent.session.readEvents();
  assert.equal(requests.length, 4, "three replies and one notes call, no summarizer");
  assert.ok(log.some(e => e.type === "tool/result" && e.data.meta?.tool === "notes"), "DSH saved the rule metadata");
  const cp = requests.at(-1).find(m => m.source?.kind === "compact-checkpoint");
  assert.ok(cp, "pressure caused a checkpoint");
  const text = cp.content.map(b => b.text).join("\n");
  assert.ok(text.includes(quote));
  assert.match(text, /webhooks \[u\d+\]/);
});

test("an ended rule stays ended through DSH compaction and replay until a new source sets it", async t => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await mountAgentLoopTestDependencies(ctx);
  const harness = await mountAgentLoopTestHarness(ctx);
  await ctx.plugin(TokenMeter);
  await ctx.plugin(StillStands, { retainTail: true, quoteTokens: 0 });
  const options = { provider: "offline", model: "fixture" };
  const signal = new AbortController().signal;
  const tools = new Map(ctx.tools.getAll().map(tool => [tool.name, tool]));
  const call = (session, name, args) => tools.get(name).execute(args, { agent: { session }, signal });
  const original = "Use pnpm by default.", drop = "Drop the package manager default.", next = "Use npm by default.";
  let agent, pending;
  class LocalAdapter extends LlmAdapter {
    async resolveModel(provider, model) {
      return { provider, id: model, name: model, context: { contextWindow: 100000 } };
    }
    async *stream() {
      const rule = pending;
      pending = undefined;
      let block;
      if (rule) {
        const events = await agent.session.readEvents();
        const user = events.findLast(e => e.type === "user/message" && e.data.source.kind === "user");
        rule.source = "u" + user.seq;
        block = { type: "tool-call", name: "notes", id: "rule-" + user.seq, arguments: JSON.stringify(rule) };
      } else block = { type: "text", text: "log ".repeat(4000) };
      yield { type: "block-start", index: 0, blockType: block.type };
      yield { type: "block-end", index: 0, block };
      yield { type: "finish", reason: { kind: rule ? "tool-calls" : "stop" } };
    }
  }
  ctx.llm.registerAdapter(["offline"], new LocalAdapter());
  async function turn(quote, text) {
    const rule = { op: "rule", key: "pkg", quote, text };
    pending = rule;
    agent.followup(createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: quote }] }));
    await agent.whenIdle();
    assert.ok(rule.source);
    return rule;
  }
  agent = await harness.create("withdraw", options);
  const first = await turn(original, original);
  assert.match(await call(agent.session, "notes", { op: "read" }), /pkg \[u\d+\]/);
  const end = await turn(drop);
  const cp = await ctx.compaction.compactNow(agent, signal);
  assert.match(cp.summary[0].text, /NO LONGER VALID: pkg/);
  assert.doesNotMatch(cp.summary[0].text, /pkg \[u\d+\]/);

  // Replay the committed event log with DSH's restore path, then import it into a writable agent.
  const memory = new Context();
  t.after(() => memory.fiber.dispose());
  await memory.plugin(MemorySessionDataService);
  const seed = await agent.session.readEvents();
  const replay = replaySessionFixture(memory, {
    id: agent.session.id, header: structuredClone(agent.session.header), events: structuredClone(seed),
    inheritedEventCount: 0, eventState: "detached",
  });
  for (const session of [agent.session, replay]) {
    assert.equal(await call(session, "recall", { id: first.source }), original);
    assert.equal(await call(session, "recall", { id: end.source }), drop);
    const before = await call(session, "notes", { op: "read" });
    assert.match(before, /NO LONGER VALID: pkg/);
    assert.doesNotMatch(before, /pkg \[u\d+\]/);
    await assert.rejects(call(session, "notes", first), /newer than/, "pre-withdrawal source");
    await assert.rejects(call(session, "notes", { ...end, text: original }), /newer than/, "withdrawal itself");
    assert.equal(await call(session, "notes", { op: "read" }), before);
  }

  const data = await ctx.sessionData.create("after-withdrawal", {}, { seed });
  agent = (await ctx.agents.createFromData(data, { agentOptions: options })).agent;
  await assert.rejects(call(agent.session, "notes", first), /newer than/);
  const fresh = await turn(next, next);
  const after = await call(agent.session, "notes", { op: "read" });
  assert.ok(after.includes("pkg [" + fresh.source + "]: " + next));
  await assert.rejects(call(agent.session, "notes", first), /older/);
  assert.equal(await call(agent.session, "recall", { id: first.source }), original);
});
