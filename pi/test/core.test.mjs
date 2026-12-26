import assert from "node:assert/strict";
import { test } from "node:test";
import { firstKept, recall } from "../src/core/history.ts";
import { changeRule, emptyNotes } from "../src/core/notes.ts";

const user = (n, text) => ({ id: `u${n}`, key: `k${n}`, role: "user", text, calls: [], final: false });
const msgs = [user(1, "Never run reset.sh. End replies with DONE."), user(2, "End replies with Closed."), user(3, "reset.sh is allowed again.")];

test("a rule needs the user's exact words, from the message it names", () => {
  assert.throws(() => changeRule(emptyNotes(), { key: "x", text: "t", source: "u1", quote: "Always run reset.sh" }, msgs, 1000), /copied exactly/);
  assert.throws(() => changeRule(emptyNotes(), { key: "x", text: "t", source: "u1", quote: "with Closed" }, msgs, 1000), /That quote is in u2/);
});

test("replacing, ending, and not going back to an older message", () => {
  let n = changeRule(emptyNotes(), { key: "end", text: "DONE", source: "u1", quote: "End replies with DONE" }, msgs, 1000).notes;
  n = changeRule(n, { key: "reset", text: "no reset.sh", source: "u1", quote: "Never run reset.sh" }, msgs, 1000).notes;
  n = changeRule(n, { key: "end", text: "Closed", source: "u2", quote: "End replies with Closed" }, msgs, 1000).notes;
  assert.throws(() => changeRule(n, { key: "end", text: "DONE", source: "u1", quote: "End replies with DONE" }, msgs, 1000), /later message wins/);
  n = changeRule(n, { replaces: "reset", source: "u3", quote: "reset.sh is allowed again" }, msgs, 1000).notes;
  assert.deepEqual(n.rules.map((r) => [r.key, r.text]), [["end", "Closed"]]);
  assert.deepEqual(n.retired.map((r) => [r.key, r.by]), [["end", "u2"], ["reset", "u3"]]);
  assert.throws(() => changeRule(n, { replaces: "nope", source: "u3", quote: "reset.sh" }, msgs, 1000), /there is no rule/);
});

test("steps are kept whole and newest first", () => {
  const e = (key, tokens, isToolResult = false) => ({ key, tokens, isToolResult });
  const c = [e("a1", 10), e("r1", 100, true), e("a2", 10), e("r2", 100, true), e("a3", 10), e("r3", 300, true)];
  assert.equal(firstKept(c, 500, 400), "a2");
  assert.equal(firstKept(c, 200, 400), "a3");
  assert.equal(firstKept(c, 500, 200), null);
});

test("recall pages through a long item without losing a character", () => {
  const long = "规矩😀abc".repeat(5000), m = [user(1, long)];
  let got = "", offset = 0;
  for (;;) {
    const page = recall(m, { id: "u1", offset }), next = page.match(/\n\[\d+ more characters: offset=(\d+)\]$/);
    got += next ? page.slice(0, next.index) : page;
    assert.ok(page.isWellFormed());
    if (!next) break;
    offset = Number(next[1]);
  }
  assert.equal(got, long);
});
