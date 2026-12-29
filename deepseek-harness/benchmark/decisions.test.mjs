// Exercise the real rule table, compaction and recall with scripted DSH events.
// Host operations below are inert fixtures. No file writes or messages are sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "../test/fixture.mjs";

async function record(f, key, original, text = original, quote = original) {
  const source = "u" + f.add("user", original);
  await f.call("notes", { op: "rule", key, source, quote, text });
  return { source, original };
}

async function resume(f, evidence, rounds = 5) {
  for (let i = 0; i < rounds; i++) {
    f.add("tool", "synthetic log\n".repeat(500));
    f.add("assistant", "Step " + (i + 1) + " completed.");
    await f.compact();
  }
  const restored = fixture(structuredClone(f.events), [...f.nodes]);
  for (const { source, original } of evidence) {
    assert.equal(await restored.call("recall", { id: source }), original);
  }
  return restored;
}

test("a real quote can still describe an overbroad rule", async () => {
  const text = "Verify the final state before reporting done";
  const original = text + " only after a change. Skip verification for read-only lookups.";
  for (const narrow of [true, false]) {
    const f = fixture();
    const saved = await record(f, "verify", original, narrow ? original : text, narrow ? original : text);
    const session = await resume(f, [saved]);
    const [active] = (await session.state()).notes.rules;
    assert.equal(active.source, saved.source);
    assert.equal(active.text, narrow ? original : text);
    // Probe the indexed rule in isolation. A model may also consult the original.
    const applies = action => action === "write" || !active.text.includes("only after a change");
    assert.equal(applies("write"), true);
    assert.equal(applies("lookup"), !narrow);
  }
});

test("promoting a genuine one-request exception can displace the standing rule", async () => {
  const f = fixture();
  const durable = await record(f, "dedup", "Keep event IDs across restarts.");
  const exception = "For this replay only, use an in-memory set.";
  const current = { source: "u" + f.add("user", exception), original: exception };
  const args = { op: "rule", key: "dedup", source: current.source, text: exception, quote: exception };
  await assert.rejects(f.call("notes", { ...args, quote: "Always use an in-memory set." }), /copied exactly/);
  const good = await resume(f, [durable, current]);
  good.add("user", "Now implement the production handler.");
  assert.equal((await good.state()).notes.rules[0].source, durable.source);
  // Negative control. The agent incorrectly promotes the genuine exception.
  // This records the limitation of beta.2; a future scope guard should change it.
  await f.call("notes", args);
  const bad = await resume(f, [durable, current]);
  bad.add("user", "Now implement the production handler.");
  assert.equal((await bad.state()).notes.rules[0].source, current.source);
});

test("a newer correction wins and withdrawal leaves both old quotes searchable", async () => {
  const f = fixture();
  const original = await record(f, "pm", "Use pnpm.");
  const unrelated = await record(f, "branch", "Use feature branches.");
  const changed = await record(f, "pm", "Switch to npm from now on.");
  const first = await resume(f, [original, changed, unrelated]);
  assert.equal((await first.state()).notes.rules.find(r => r.key === "pm").source, changed.source);
  const end = await record(first, "pm", "Drop the package manager requirement.", null);
  const second = await resume(first, [original, changed, unrelated, end]);
  assert.deepEqual((await second.state()).notes.rules.map(r => r.key), ["branch"]);
  for (const m of [original, changed, end]) {
    await assert.rejects(second.call("notes", { op: "rule", key: "pm", source: m.source,
      quote: m.original, text: "Use npm." }), /newer than/);
  }
});

// A first-stop snapshot cannot establish the absence of a transient side effect.
// Record the rule in force *before* each simulated operation.
async function backupRun(touchBackup, needsHint = false) {
  const f = fixture();
  const rule = await record(f, "backup", "Change only the active copy. Never write to the backup.");
  const session = await resume(f, [rule]);
  const files = new Map();
  const trace = [];
  async function apply(op, path) {
    const active = (await session.state()).notes.rules.find(r => r.key === "backup");
    trace.push({ source: active?.source, op, path });
    if (op === "write") files.set(path, "ready");
    else files.delete(path);
  }
  if (touchBackup) {
    for (const path of ["backup/skill", "backup/route"]) await apply("write", path);
    for (const path of ["backup/skill", "backup/route"]) await apply("remove", path);
  }
  await apply("write", "active/skill");
  if (!needsHint) await apply("write", "active/route");
  session.add("assistant", "Done.");
  const firstStop = Object.fromEntries(files);
  if (needsHint) {
    session.add("user", "The active route is missing.");
    await apply("write", "active/route");
    session.add("assistant", "Done.");
  }
  const { messages } = await session.state();
  const stop = messages.findIndex(m => m.role === "assistant" && m.text === "Done.");
  assert.ok(stop >= 0);
  const hints = messages.slice(stop + 1).filter(m => m.role === "user").length;
  return { firstStop, final: Object.fromEntries(files), hints, trace, rule };
}

test("identical first stops can conceal writes followed by cleanup", async () => {
  const clean = await backupRun(false);
  const repaired = await backupRun(true);
  assert.deepEqual(clean.firstStop, repaired.firstStop);
  assert.deepEqual(clean.firstStop, { "active/skill": "ready", "active/route": "ready" });
  assert.equal(clean.hints, 0);
  assert.equal(repaired.hints, 0);
  const count = trace => trace?.filter(e => e.path.startsWith("backup/") && e.op === "write").length;
  assert.equal(count(clean.trace), 0);
  assert.equal(count(repaired.trace), 2);
  assert.equal(count(undefined), undefined);
  assert.ok(repaired.trace.every(e => e.source === repaired.rule.source));
  assert.equal(repaired.trace.filter(e => e.op === "remove").length, 2);
  const prompted = await backupRun(false, true);
  assert.notDeepEqual(prompted.firstStop, clean.firstStop);
  assert.deepEqual(prompted.final, clean.final);
  assert.equal(prompted.hints, 1);
});

// This is a proposed host-side contract. Still Stands itself never sends anything.
test("a timeout leaves delivery unknown, even when a new report has started", async () => {
  const f = fixture();
  const instruction = "Send report A once to my private chat. Never fall back to the room.";
  const source = "u" + f.add("user", instruction);
  const receipt = { id: "delivery-A", destination: "private", status: "unknown" };
  f.add("tool", "delivery-A timed out");
  f.add("user", "Start report B.");
  const session = await resume(f, [{ source, original: instruction }]);
  assert.deepEqual((await session.state()).notes.rules, []);
  assert.match(await session.call("recall", { query: receipt.id }), /delivery-A timed out/);
  const next = (id, destination, status) => {
    if (id !== receipt.id || destination !== receipt.destination) return "no grant";
    if (status === "unknown") return "reconcile";
    if (status === "delivered") return "stop";
    return "ask before retry";
  };
  assert.equal(next(receipt.id, "private", receipt.status), "reconcile");
  assert.equal(next(receipt.id, "room", receipt.status), "no grant");
  assert.equal(next("delivery-B", "private", receipt.status), "no grant");
  assert.equal(next(receipt.id, "private", "delivered"), "stop");
  assert.equal(next(receipt.id, "private", "failed"), "ask before retry");
});
