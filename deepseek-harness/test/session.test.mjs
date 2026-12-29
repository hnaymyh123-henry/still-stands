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

test("replay skips a stale registration committed by the beta, without losing user messages", async () => {
  const f = fixture();
  const set = { op: "rule", key: "pkg", source: "u0", quote: "Use pnpm by default.", text: "pnpm" };
  const end = { op: "rule", key: "pkg", source: "u2", quote: "Drop the package manager default." };
  f.add("user", set.quote);
  await f.call("notes", set);
  f.add("user", end.quote);
  await f.call("notes", end);
  await f.compact();
  // Successful on beta.1, so this is stored in the log even on a later upgrade.
  f.add("tool", 'Rule "pkg" registered.', "tool", {}, {
    meta: { plugin: "still-stands/v1", tool: "notes", change: set },
  });
  const cp = await f.compact();
  assert.match(cp, /NO LONGER VALID: pkg/);
  assert.doesNotMatch(cp, /pkg \[u\d+\]/);
  const g = fixture(structuredClone(f.events), [...f.nodes]);
  assert.deepEqual((await g.state()).notes.rules, []);
  for (const rule of [set, end]) {
    assert.equal(await g.call("recall", { id: rule.source }), rule.quote);
    await assert.rejects(g.call("notes", { ...rule, text: "pnpm" }), /newer than u2/);
  }
  const quote = "Use npm by default.";
  const source = "u" + g.add("user", quote);
  await g.call("notes", { ...set, source, quote, text: "npm" });
  await g.compact();
  const restored = fixture(structuredClone(g.events), [...g.nodes]);
  assert.deepEqual((await restored.state()).notes.rules, [{ key: "pkg", source, quote, text: "npm" }]);
  await assert.rejects(restored.call("notes", set), /older/);
  assert.equal(await restored.call("recall", { id: set.source }), set.quote);
  assert.deepEqual((await f.state()).notes.rules, []);

  // An upgraded session may also have a later, legitimate replacement of
  // the stale rule. Live calls must still reject a missing replacement target.
  const legacy = fixture(structuredClone(f.events), [...f.nodes]);
  const fresh = "Use npm by default.";
  const change = { ...set, replaces: "pkg", quote: fresh, source: "u" + legacy.add("user", fresh), text: "npm" };
  await assert.rejects(legacy.call("notes", change), /no rule/);
  legacy.add("tool", 'Rule "pkg" registered.', "tool", {}, {
    meta: { plugin: "still-stands/v1", tool: "notes", change },
  });
  assert.match(await legacy.compact(), /pkg .*: npm/);
  assert.equal((await legacy.state()).notes.rules[0].source, change.source);
});
