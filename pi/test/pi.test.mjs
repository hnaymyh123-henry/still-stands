// Runs the extension inside real Pi sessions with Pi's scripted offline provider: no network, no key, no cost.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const EXT = path.resolve(import.meta.dirname, "..");
const text = (m) => (typeof m.content === "string" ? m.content : m.content.map((c) => c.text ?? "").join(""));
const joined = (r) => r.map(text).join("\n");
const ASKS = ["Rule A: every change gets a CHANGELOG line, without exception, and it names the ticket it belongs to; the last line of the reply is DONE.", "Fact: the contract number is ACME-7741.", "From now on drop rule A for incident tickets."];
const ask = (i) => ASKS[i] ?? `ticket ${i}: do the work`;
const call = (name, args) => fauxAssistantMessage([fauxText("working"), fauxToolCall(name, args)], { stopReason: "toolUse" });
const SUMMARIZER = /structured (context checkpoint )?summary|Create a concise checkpoint/;

/** `act(messages, n)` plays the model. Every request is checked for unpaired tool calls and for fitting the window. */
async function open({ act, extensions = [EXT], window = 40000, sessionManager = SessionManager.inMemory(), systemPrompt }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwn-"));
  fs.writeFileSync(path.join(dir, "auth.json"), "{}"); fs.writeFileSync(path.join(dir, "models.json"), "{}");
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ compaction: { enabled: true, reserveTokens: 8000, keepRecentTokens: 6000 } }));
  process.env.PI_CODING_AGENT_DIR = dir;
  const runtime = await ModelRuntime.create({ authPath: path.join(dir, "auth.json"), modelsPath: path.join(dir, "models.json") });
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: window, maxTokens: 4000 }] });
  runtime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.create(dir, dir);
  const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt, additionalExtensionPaths: extensions });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime: runtime, model: runtime.getModel("faux", "m"), resourceLoader: loader, settingsManager, sessionManager });
  const errors = [];
  await session.bindExtensions({ onError: (e) => errors.push(e) });
  const s = { session, sessionManager, requests: [], systems: [], summaries: 0, errors, dir };
  const step = (context) => {
    const messages = context.messages.filter((m) => m.role !== "system");
    if (SUMMARIZER.test(text(messages.at(-1)))) { s.summaries += 1; return fauxAssistantMessage([fauxText("## Goal\nPi's own summary")]); }
    const calls = messages.flatMap((m) => (m.role === "assistant" ? m.content.filter((c) => c.type === "toolCall").map((c) => c.id) : []));
    const results = messages.filter((m) => m.role === "toolResult").map((m) => m.toolCallId);
    assert.deepEqual(results, calls, "tool calls and results must pair up");
    assert.ok(JSON.stringify(messages).length / 4 < window, "request larger than the window");
    s.systems.push(JSON.stringify([context.systemPrompt, context.messages.filter((m) => m.role === "system")]));
    s.requests.push(messages);
    return act(messages, s.requests.length - 1);
  };
  s.prompt = async (t, options) => { faux.setResponses(Array.from({ length: 200 }, () => step)); await session.prompt(t, options); };
  s.compactions = () => sessionManager.getBranch().filter((e) => e.type === "compaction");
  s.reasons = () => s.compactions().map((e) => e.details?.by === "still-stands" ? e.details.reason : "pi");
  return s;
}
const big = (n) => call("bash", { command: `head -c ${n} /dev/zero | tr '\\0' 'x' | fold -w 100` });
/** One large command per request, then a final reply. */
const worker = (m) => (m.at(-1).role === "toolResult" ? fauxAssistantMessage([fauxText("finished it")]) : big(16000));

test("a model that ignores every reminder: windows are replaced anyway, all user words arrive verbatim, no summary call", async () => {
  const s = await open({ act: worker });
  for (let i = 0; i < 24; i++) {
    await s.prompt(ask(i));
    for (let k = 0; k <= i; k++) assert.ok(joined(s.requests.at(-1)).includes(ask(k)), `request ${i} lacks "${ask(k)}"`);
  }
  assert.ok(s.reasons().length >= 2 && s.reasons().every((r) => r === "threshold"), String(s.reasons()));
  assert.equal(s.summaries, 0);
  assert.deepEqual(s.errors, []);
});

test("one long request: the current request and the last steps survive windows replaced in the middle of the work", async () => {
  const s = await open({ act: (_m, n) => (n < 40 ? big(8000) : fauxAssistantMessage([fauxText("finished it")])) });
  await s.prompt(ASKS[0]);
  assert.equal(s.requests.length, 41);
  assert.ok(s.compactions().length >= 2);
  for (const r of s.requests) assert.ok(joined(r).includes(ASKS[0]));
  const first = s.requests.find((r) => text(r[0]).includes("Context window 2 "));
  assert.equal(first.at(-1).role, "toolResult");
  assert.match(text(first[0]), /u1 .* CURRENT, no final reply yet/);
});

test("reminder, notes, new window: the notes are there, the old reminder is not, and it is not repeated in one window", async () => {
  let asked = 0;
  const s = await open({ act: (m, n) => {
    if (/<window_notice>/.test(text(m.at(-1)))) { asked += 1; return call("notes", { op: "write", text: `step ${n} done, next: the parser`, new_window: true }); }
    return n < 40 ? big(8000) : fauxAssistantMessage([fauxText("finished it")]);
  } });
  await s.prompt(ASKS[0]);
  assert.ok(asked >= 2);
  assert.deepEqual(s.reasons(), Array(asked).fill("model"));
  const after = s.requests.filter((r) => text(r[0]).includes("Context window 3 "));
  assert.ok(after.length && after.every((r) => /step \d+ done, next: the parser/.test(text(r[0]))));
  assert.ok(!joined(after[0]).includes("<window_notice>"));
  for (const r of s.requests) assert.ok(joined(r).split("<window_notice>").length <= 2);
});

test("between two windows every request only appends, so the prompt cache stays valid", async () => {
  const s = await open({ act: worker });
  for (let i = 0; i < 24; i++) await s.prompt(ask(i));
  let changed = 0;
  for (let i = 1; i < s.requests.length; i++) {
    const strip = (r) => r.map((m) => [m.role, m.content]);
    const a = strip(s.requests[i - 1]), b = strip(s.requests[i]).slice(0, a.length);
    if (JSON.stringify(a) !== JSON.stringify(b)) changed += 1;
  }
  assert.equal(changed, s.compactions().length);
});

test("a last step too large to carry over is described, and recall reads it", async () => {
  const s = await open({ act: (m, n) => {
    if (n < 6) return big(8000);
    if (n === 6) return call("bash", { command: "echo NEEDLE-42; head -c 45000 /dev/zero | tr '\\0' 'x' | fold -w 100" });
    if (n === 7) return call("bash", { command: "head -c 45000 /dev/zero | tr '\\0' 'y' | fold -w 100" });
    if (n === 8) return call("recall", { query: "needle-42" });
    if (n === 9) return call("recall", { id: text(m.at(-1)).match(/\[(r\d+)\]/)[1], grep: "NEEDLE" });
    return fauxAssistantMessage([fauxText("ok")]);
  } });
  await s.prompt(ASKS[0]);
  const fresh = s.requests[8];
  assert.equal(fresh.length, 1);
  assert.match(text(fresh[0]), /newest step was too large/);
  assert.match(text(s.requests[9].at(-1)), /\[r7\] NEEDLE-42/);
  assert.equal(text(s.requests[10].at(-1)), "1: NEEDLE-42");
});

test("context overflow reported by the provider: one new window, then the request is retried", async () => {
  const s = await open({ act: (_m, n) => {
    if (n < 3) return big(12000);
    if (n === 3) return fauxAssistantMessage([], { stopReason: "error", errorMessage: "prompt is too long: 250000 tokens > 200000 maximum" });
    return fauxAssistantMessage([fauxText("ok")]);
  } });
  await s.prompt(ASKS[0]);
  assert.deepEqual(s.reasons(), ["overflow"]);
  assert.ok(joined(s.requests.at(-1)).includes(ASKS[0]));
  assert.equal(text(s.sessionManager.getBranch().filter((e) => e.message?.role === "assistant").at(-1).message), "ok");
});

test("/compact works, passes on its instructions, and a resumed session keeps words and notes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwn-s-"));
  const act = (m, n) => (n === 0 ? call("notes", { op: "write", section: "findings", text: "root cause: stale lock" }) : worker(m));
  const a = await open({ act, sessionManager: SessionManager.create(dir, dir) });
  for (let i = 0; i < 4; i++) await a.prompt(ask(i));
  await a.session.compact("focus on the parser");
  assert.equal(a.reasons().at(-1), "manual");
  const b = await open({ act: worker, sessionManager: SessionManager.open(a.sessionManager.getSessionFile()) });
  await b.prompt(ask(4));
  const seen = joined(b.requests[0]);
  for (const s of [...ASKS, "root cause: stale lock", "focus on the parser"]) assert.ok(seen.includes(s), s);
  assert.equal(a.summaries + b.summaries, 0);
});

test("installed in the middle of a session: words from before come back, Pi's earlier summary is kept", async () => {
  const sessionManager = SessionManager.inMemory();
  const a = await open({ act: worker, extensions: [], sessionManager });
  for (let i = 0; i < 12; i++) await a.prompt(ask(i));
  assert.ok(a.summaries >= 1 && !joined(a.requests.at(-1)).includes(ASKS[1]));
  const b = await open({ act: worker, sessionManager });
  for (let i = 12; i < 24; i++) await b.prompt(ask(i));
  assert.ok(b.reasons().includes("threshold"));
  const seen = joined(b.requests.at(-1));
  for (const s of [...ASKS, "Pi's own summary"]) assert.ok(seen.includes(s), s);
});

test("notes: append, size limit with nothing lost, and no new window while there is room", async () => {
  const s = await open({ act: (_m, n) => [
    call("notes", { op: "write", text: "one", new_window: true }),
    call("notes", { op: "append", text: "two" }),
    call("notes", { op: "append", text: "z".repeat(40000) }),
    call("notes", { op: "read" }),
    fauxAssistantMessage([fauxText("ok")]),
  ][n] });
  await s.prompt("go");
  assert.match(text(s.requests[1].at(-1)), /No new window: this one is only \d+% full/);
  assert.match(text(s.requests[3].at(-1)), /Not saved/);
  assert.equal(text(s.requests[4].at(-1)), "### state\none\ntwo");
  assert.equal(s.compactions().length, 0);
});

test("many long messages in a small window: the pack leaves room to work and windows do not thrash", async () => {
  const s = await open({ act: worker, window: 32000 });
  for (let i = 0; i < 30; i++) await s.prompt(`${ask(i)} ${"规矩".repeat(400)} end${i}`);
  assert.ok(s.compactions().length < 20, `${s.compactions().length} windows for 60 requests`);
  assert.deepEqual(s.errors, []);
});

test("rules table: a change replaces the rule in later windows; the replaced one is marked as no longer valid", async () => {
  const s = await open({ act: (m) => {
    const last = text(m.at(-1));
    if (last === ASKS[0]) return call("notes", { op: "rule", key: "changelog", text: "CHANGELOG line for every change", quote: "every change gets a CHANGELOG line" });
    if (last === ASKS[2]) return call("notes", { op: "rule", key: "changelog-2", text: "CHANGELOG line except for incidents", quote: "drop rule A for incident tickets", replaces: "changelog" });
    return worker(m);
  } });
  for (let i = 0; i < 20; i++) await s.prompt(ask(i));
  const seen = joined(s.requests.at(-1));
  assert.match(seen, /- changelog-2 \[u3\]: CHANGELOG line except for incidents/);
  assert.match(seen, /NO LONGER VALID: changelog .*ended by u3/);
});

test("resume drops a stale saved rule but keeps a replacement made at the same source as its retirement", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwn-s-"));
  const a = await open({ sessionManager: SessionManager.create(dir, dir), act: () => fauxAssistantMessage([fauxText("ok")]) });
  await a.prompt("Use pnpm and end with DONE.");
  await a.prompt("Drop the package manager default and end with KLAAR.");
  a.sessionManager.appendCustomEntry("still-stands", {
    sections: { state: "ready" },
    rules: [{ key: "pkg", source: "u1", quote: "pnpm", text: "pnpm" }, { key: "end", source: "u2", quote: "KLAAR", text: "KLAAR" }],
    retired: [{ key: "pkg", by: "u2", text: "pnpm" }, { key: "end", by: "u2", text: "DONE" }],
  });
  const b = await open({ sessionManager: SessionManager.open(a.sessionManager.getSessionFile()), act: (_m, n) => [
    call("notes", { op: "read" }),
    call("notes", { op: "rule", key: "pkg", source: "u1", quote: "pnpm", text: "pnpm" }),
    fauxAssistantMessage([fauxText("ok")]),
  ][n] });
  await b.prompt("Check the rules.");
  const notes = text(b.requests[1].at(-1));
  assert.doesNotMatch(notes, /- pkg \[/);
  assert.match(notes, /NO LONGER VALID: pkg/);
  assert.match(notes, /- end \[u2\]: KLAAR/);
  assert.match(notes, /ready/);
  assert.match(text(b.requests[2].at(-1)), /newer than u2/);
});

test("messages removed through a context edit do not come back, and the numbers of the others do not move", async () => {
  const s = await open({ act: worker });
  await s.prompt("secret pasted by mistake");
  const target = s.sessionManager.getBranch().find((e) => e.message?.role === "user").id;
  s.sessionManager.appendContextEdit(target, null);
  for (let i = 0; i < 16; i++) await s.prompt(ask(i));
  assert.ok(s.compactions().length >= 1);
  const seen = joined(s.requests.at(-1));
  assert.ok(!seen.includes("secret pasted") && seen.includes(`[u2]\n${ASKS[0]}`));
});

/** About 1.3 MB: Pi shows only the end of it. NEEDLE is in the middle. */
const LONG = "seq 1 100000 | sed 's/^/line /; 50000s/$/ NEEDLE-77/'";

test("output that Pi shortened: recall finds and reads the missing part, also after the temp file is gone and in a resumed session", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pwn-s-"));
  const a = await open({ act: (_m, n) => (n === 0 ? call("bash", { command: LONG }) : fauxAssistantMessage([fauxText("ok")])), sessionManager: SessionManager.create(dir, dir) });
  await a.prompt("run it");
  const result = a.requests[1].at(-1), saved = text(result).match(/Full output: ([^\]\s]+)/)[1];
  assert.ok(!text(result).includes("NEEDLE-77"));
  assert.ok(saved.startsWith(dir), saved);
  // Windows exposes the read-only attribute, not POSIX group/other bits.
  if (process.platform === "win32") fs.accessSync(saved, fs.constants.R_OK | fs.constants.W_OK);
  else assert.equal(fs.statSync(saved).mode & 0o777, 0o600);
  fs.rmSync(path.join(os.tmpdir(), path.basename(saved)));
  const b = await open({ act: (_m, n) => [
    call("recall", { query: "needle-77" }), call("recall", { id: "r1", grep: "NEEDLE" }), call("recall", { id: "r1" }), fauxAssistantMessage([fauxText("ok")]),
  ][n], sessionManager: SessionManager.open(a.sessionManager.getSessionFile()) });
  await b.prompt("find it");
  assert.match(text(b.requests[1].at(-1)), /^\[r1\] [^]*line 50000 NEEDLE-77/);
  assert.equal(text(b.requests[2].at(-1)), "50000: line 50000 NEEDLE-77");
  assert.match(text(b.requests[3].at(-1)), /^line 1\nline 2\n/);
  assert.deepEqual([...a.errors, ...b.errors], []);
  fs.rmSync(saved);
  const c = await open({ act: (_m, n) => (n === 0 ? call("recall", { id: "r1", grep: "line 100000" }) : fauxAssistantMessage([fauxText("ok")])), sessionManager: SessionManager.open(a.sessionManager.getSessionFile()) });
  await c.prompt("again");
  assert.match(text(c.requests[1].at(-1)), /line 100000/, "falls back to what Pi stored");
});

test("a session that is not saved: recall reads Pi's temp file", async () => {
  const s = await open({ act: (_m, n) => [call("bash", { command: LONG }), call("recall", { id: "r1", grep: "NEEDLE" }), fauxAssistantMessage([fauxText("ok")])][n] });
  await s.prompt("run it");
  assert.equal(text(s.requests[2].at(-1)), "50000: line 50000 NEEDLE-77");
});

test("a custom system prompt still gets the usage rules, once, and the default one is not changed", async () => {
  const done = () => fauxAssistantMessage([fauxText("ok")]);
  const custom = await open({ act: done, systemPrompt: "You are a release bot." }), normal = await open({ act: done });
  for (const s of [custom, normal]) { await s.prompt("one"); await s.prompt("two"); }
  for (const x of [...custom.systems, ...normal.systems]) assert.equal(x.split("it is replaced, not summarized").length, 2);
  assert.ok(custom.systems[0].includes("You are a release bot.") && custom.systems[0].includes("<still-stands>"));
  assert.ok(!normal.systems[0].includes("<still-stands>"));
});

test("files changed through shell commands are listed in a new window", async () => {
  const s = await open({ act: (_m, n) => (n === 0 ? call("bash", { command: "echo hi > made-by-shell.txt" }) : worker(_m)) });
  execFileSync("git", ["init", "-q"], { cwd: s.dir });
  await s.prompt("make it");
  for (let i = 0; i < 16; i++) await s.prompt(ask(i));
  assert.ok(s.compactions().length);
  assert.match(joined(s.requests.at(-1)), /## Uncommitted files now[^]*\?\? made-by-shell\.txt/);
});

test("an image: described in the new window, shown again by recall, and not counted by its base64 size", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const s = await open({ act: (m, n) => (n === 1 ? call("recall", { id: "u1" }) : n === 0 ? fauxAssistantMessage([fauxText("ok")]) : worker(m)) });
  await s.prompt("this screenshot", { images: [{ type: "image", data: png, mimeType: "image/png" }] });
  await s.prompt("look again");
  const shown = s.requests[2].at(-1).content.find((c) => c.type === "image");
  assert.ok(shown?.data, JSON.stringify(s.requests[2].at(-1)).slice(0, 300));
  for (let i = 0; i < 16; i++) await s.prompt(ask(i));
  assert.ok(s.compactions().length);
  assert.match(joined(s.requests.at(-1)), /this screenshot\n\[image: recall with this item's id shows it\]/);
});

test("commands the user ran with ! can be recalled; !! stays hidden; finished requests stay finished", async () => {
  const s = await open({ act: (m, n) => (n === 1 ? call("recall", { query: "from-user-shell" }) : n === 2 ? call("recall", { query: "hidden-one" }) : n === 0 ? fauxAssistantMessage([fauxText("all done")]) : worker(m)) });
  await s.prompt("first");
  await s.session.executeBash("echo from-user-shell");
  await s.session.executeBash("echo hidden-one", undefined, { excludeFromContext: true });
  await s.prompt("second");
  assert.match(text(s.requests[2].at(-1)), /\[r1\] \$ echo from-user-shell\nfrom-user-shell/);
  assert.match(text(s.requests[3].at(-1)), /^Nothing in this session/);
  for (let i = 0; i < 16; i++) await s.prompt(ask(i));
  assert.match(s.compactions().at(-1).summary, /u1 "first" → replied: "all done"/);
});
