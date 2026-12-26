import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
import { readSession, sessionTools } from "../session.js";
import { estimateTokens } from "../core/words.js";

test("only the human source can supply a quote, not reminders, model reasoning or tool output", async () => {
  const f = fixture();
  f.add("system", "private");
  f.add("user", "Do not retry", "skill");
  f.add("user", "重试时必须沿用同一个任务 ID。");
  f.add("assistant", "", "model", { content: [{ type: "reasoning", text: "private" }] });
  f.add("tool", "Do not retry");
  const rule = { op: "rule", key: "retry", source: "u2", quote: "同一个任务 ID", text: "reuse id" };
  await assert.rejects(f.call("notes", { ...rule, source: "u1", quote: "Do not retry" }), /copied exactly/);
  await assert.rejects(f.call("notes", { ...rule, quote: "new id" }), /copied exactly/);
  await f.call("notes", rule);
  assert.match(await f.call("notes", { op: "read" }), /retry \[u2\]/);
  assert.match(await f.call("recall", { query: "private" }), /Nothing/);
  const cp = await f.compact();
  assert.doesNotMatch(cp, /Do not retry|private/);
  assert.match(cp, /重试时必须沿用同一个任务 ID。/);
});

test("a partial replacement retains a lower-seq tail, repeated compaction uses real sources, resume is deterministic", async () => {
  const f = fixture();
  f.add("user", "Use npm from now on.");
  await f.call("notes", { op: "rule", key: "pm", source: "u0", quote: "Use npm", text: "npm" });
  f.add("assistant", "done");
  f.add("user", "Switch to pnpm.");
  const first = await f.compact(3);
  assert.doesNotMatch(first, /Switch to/);
  assert.ok(f.nodes[0] > f.nodes[1]);
  await f.call("notes", { op: "rule", key: "pm", source: "u3", quote: "Switch to pnpm", text: "pnpm" });
  const second = await f.compact();
  assert.match(second, /NO LONGER VALID: pm/);
  assert.match(second, /pm \[u3\]: pnpm/);
  assert.equal(second.split("Conversation history.").length, 2);
  const g = fixture(structuredClone(f.events), [...f.nodes]);
  assert.deepEqual(await g.state(), await f.state());
  assert.equal(await g.call("recall", { id: "u0" }), "Use npm from now on.");
  await assert.rejects(g.call("notes", { op: "rule", key: "pm", source: "u0", quote: "npm", text: "npm" }), /older/);
  const n = g.add("user", "Use any package manager.");
  await g.call("notes", { op: "rule", key: "pm", source: "u" + n, quote: "any package manager" });
  assert.equal((await g.state()).notes.rules.length, 0);
  assert.equal((await f.state()).notes.rules.length, 1);
});

test("working notes are replayed only after successful tool results", async () => {
  const f = fixture();
  f.add("user", "Test");
  await f.call("notes", { op: "write", section: "todo", text: "first" });
  await f.call("notes", { op: "append", section: "todo", text: "failed" }, true);
  await f.call("notes", { op: "append", section: "todo", text: "second" });
  await f.compact();
  assert.equal((await f.state()).notes.sections.todo, "first\nsecond");
  assert.equal((await fixture().state()).messages.length, 0);
  await assert.rejects(f.call("notes", { op: "append", section: "todo", text: "a".repeat(20000) }), /limit/);
});

test("giant pastes stay searchable, small corrections survive, output is bounded", async () => {
  const f = fixture();
  const paste = "😀".repeat(30000) + "target" + "中".repeat(30000);
  f.add("user", paste);
  f.add("user", "From now on use pnpm.");
  const cp = await f.compact(2, 2500);
  assert.ok(estimateTokens(cp) <= 2500 * 0.65 - 180);
  assert.match(cp, /From now on use pnpm\./);
  assert.ok(cp.isWellFormed());
  assert.match(await f.call("recall", { query: "target" }), /\[u0\]/);
  await assert.rejects(f.call("recall", { id: "u0", offset: -1 }), /offset/);
});

test("abort, unknown ids, and too-small ranges fail without a replacement", async () => {
  const f = fixture();
  f.add("user", "a");
  await assert.rejects(readSession(f.session, undefined, AbortSignal.abort()), /aborted/);
  await assert.rejects(readSession(f.session, [{ role: "user", id: "missing" }]), /surface/);
  await assert.rejects(f.compact(1, 96), /little history/);
  assert.deepEqual(f.nodes, [0]);
});

test("a rewritten tool result does not grant recall of its unreferenced original", async () => {
  const f = fixture();
  f.add("tool", "old data");
  f.nodes.pop();
  f.add("tool", "replacement");
  assert.match(await f.call("recall", { id: "r0" }), /No item/);
  assert.equal(await f.call("recall", { id: "r1" }), "replacement");
});

test("tools expose only supported JSON schema keywords and need a session", async () => {
  for (const t of sessionTools()) {
    assert.doesNotMatch(JSON.stringify(t.parameters), /minimum|maxLength/);
    await assert.rejects(t.execute({}, {}), /active DSH/);
  }
});
