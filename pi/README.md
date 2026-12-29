# still-stands for Pi (beta)

> **Beta.** Tested offline, with real Pi sessions and a scripted model. It has not been run with a real model yet, and the results measured with the [Claude Code plugin](https://github.com/hnaymyh123-henry/still-stands/tree/main/claude-code) do not carry over.

When a Pi session fills its context window, this extension starts a fresh window instead of summarizing the old one. No model writes a summary, so nothing you said can be paraphrased away.

A new window starts with:

1. **Your messages, word for word**, in order.
2. **A rules table.** The model registers each standing rule you set, change or end. Every row needs an exact quote from your message, and code checks it.
3. **The model's notes**: progress, findings, to-dos. Limited in size.
4. **A request log** written by code: what you asked, whether a final reply was sent, which files were edited. Next to it, the files `git status` reports as changed, which covers changes made through shell commands.
5. **The last few steps**, unchanged, so work interrupted in the middle can go on.

Everything older stays in the session file, and the model can search it or read it word for word. That includes command output Pi shortened, commands you ran with `!`, and images.

## Install

```bash
pi -e git:github.com/hnaymyh123-henry/still-stands@pi-v0.2.0-beta.2       # try once
pi install git:github.com/hnaymyh123-henry/still-stands@pi-v0.2.0-beta.2  # install
```

Choose one command. In a fresh session, run `/still-stands` to see the current rules, notes and window usage. Omit `@pi-v0.2.0-beta.2` to follow the default branch.

Remove it with `pi remove git:github.com/hnaymyh123-henry/still-stands`.

Needs Node.js 22.19 or later. Tested with Pi 1.11.0 and 1.12.0. Use only one extension that takes over compaction.

## When a window is replaced

- **The model asks for it** at a good stopping point, by saving notes with `new_window=true`. Requests are refused while the window is less than 30% full.
- **Pi's own threshold is reached** (context window minus `compaction.reserveTokens`). This does not depend on the model. Before that, the model gets at most two reminders to save its notes.
- **The provider reports an overflow**, or you type `/compact`. Instructions after `/compact` are passed on.

If automatic compaction is off in Pi's settings, windows are replaced only on request. If this extension fails, Pi writes its own summary.

## Tools and command

| | |
|---|---|
| `notes` | Write, append or read notes; register, change or end a rule; ask for a new window |
| `recall` | Search the session, or read one item: `u12` (your message), `a40` (model), `r85` (tool result) |
| `/still-stands` | Show the rules, the notes and how full the window is |

## Size limits

Shares of the usable window: your messages 15% (at most 20,000 tokens), notes 6%, rules 4%, request log 4%, last steps 12% (one large newest step may take 25%). Token counts are estimates.

If your messages do not fit, the longest ones lose their middle first, so a short rule is not pushed out by a long paste. If even short excerpts do not fit, messages from the middle of the session are left out and the model is told so. All of them stay readable with `recall`.

## What it reads, runs and stores

It reads the Pi session and Pi's compaction settings, and runs one command, `git status --short`, once per new window. It uses no network and makes no model calls of its own.

Notes and rules are entries in Pi's session file. When Pi shortens a command's output, the complete text is copied to `<session>-outputs/` next to the session file. On POSIX the copy is set to mode `0600`. On Windows check access to the session directory. It can contain anything the command printed, and Pi does not remove the folder when you delete the session. Sessions that are not saved use Pi's temp file instead.

## Limits

- Not yet measured with a real model. The tests show that the content arrives, not that a model follows it.
- The rules table depends on the model registering rules. If it misses one, your original message is still there, but nothing points to it.
- Command output over 50 MB is not kept in full. For a command you ran with `!`, the complete text stays in Pi's temp folder and is lost when that is cleaned; after that `recall` returns the shortened text.
- Files changed through shell commands are listed only in a git repository and only until they are committed. The list does not say which request changed them.
- Images are not repeated in a new window, only mentioned; `recall` shows them.
- If you replace the whole system prompt from another extension, the usage rules may be missing.

## Code

`src/core/` holds the logic and does not know Pi: messages (`words.ts`), search, log and last steps (`history.ts`), notes and rules (`notes.ts`), the start of a new window and the reminders (`pack.ts`). `src/index.ts` connects it to Pi.

## Test

```bash
cd pi
npm install --no-save @earendil-works/pi-coding-agent typebox
npm test
```

The tests run real Pi sessions with Pi's scripted offline provider: no network, key or cost.

## License

MIT
