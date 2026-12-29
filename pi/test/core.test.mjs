import assert from "node:assert/strict";
import { test } from "node:test";
import { firstKept, recall } from "../src/core/history.ts";
import { changeRule, emptyNotes, restoreNotes } from "../src/core/notes.ts";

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

test("a vacant key requires a strictly newer source, even on rename and beyond the displayed history", () => {
  const messages = [user(2, "Use pnpm."), user(10, "Drop that default."), user(11, "Use npm.")];
  const write = (n, i, text, key = "pkg", replaces) => changeRule(n, {
    key, text, replaces, source: messages[i].id, quote: messages[i].text,
  }, messages, 2200).notes;
  let n = write(emptyNotes(), 0, "pnpm");
  n = write(n, 1, undefined);
  assert.throws(() => write(n, 0, "pnpm"), /newer than u10/);
  assert.throws(() => write(n, 1, "pnpm"), /newer than u10/);
  n = write(n, 0, "other", "other");
  assert.throws(() => write(n, 0, "pnpm", " pkg ", "other"), /newer than u10/);
  for (let j = 0; j < 9; ++j) {
    const key = "unrelated" + j;
    n = write(write(n, 0, "other", key), 1, undefined, key);
  }
  assert.throws(() => write(n, 0, "pnpm"), /newer than u10/);
  n = write(n, 2, "npm");
  assert.throws(() => write(n, 0, "pnpm", " pkg "), /older/);
  assert.equal(n.rules.find(r => r.key === "pkg").source, "u11");
});

test("same-source edits are allowed on an active rule but ending it closes the key", () => {
  const change = (n, source, text) => changeRule(n, {
    key: "end", text, source, quote: source === "u1" ? "DONE" : "Closed",
  }, msgs, 1000).notes;
  let n = change(emptyNotes(), "u1", "DONE");
  n = change(n, "u2", "Closed");
  n = change(n, "u2", "End with Closed");
  assert.equal(n.retired.length, 1);
  assert.equal(n.rules[0].text, "End with Closed");
  n = change(n, "u2", undefined);
  assert.throws(() => change(n, "u2", "Closed"), /newer than u2/);
});

test("a generated key cannot shadow an explicit rule or duplicate a newer source", () => {
  const { notes } = changeRule(emptyNotes(), { key: "rule2", text: "Closed", source: "u2", quote: "Closed" }, msgs, 1000);
  assert.throws(() => changeRule(notes, { text: "DONE", source: "u1", quote: "DONE" }, msgs, 1000), /already used/);
});

test("snapshot repair keeps the new version of a same-key replacement and all retirement history", () => {
  const old = { key: "end", text: "DONE", source: "u1", quote: "DONE" };
  const current = { key: "end", text: "Closed", source: "u2", quote: "Closed" };
  const retired = [{ key: "end", text: "DONE", by: "u2" }];
  const snapshot = { sections: { todo: "next" }, retired, rules: [old, current] };
  const restored = restoreNotes(snapshot);
  assert.deepEqual(restored, { ...snapshot, rules: [current] });
  assert.equal(restoreNotes(restored), restored);
  assert.equal(snapshot.rules.length, 2);
});
