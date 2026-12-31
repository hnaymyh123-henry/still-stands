# still-stands

**What you said still stands.** A Claude Code plugin that keeps your own words when the context window fills up, instead of a summary of them.

In a long session you change your mind: "from now on, do it this way". When the context window fills up, Claude Code asks a model to summarize the conversation. That summary can quietly turn "from now on" into "just this once".

still-stands does not summarize. It starts a fresh window that contains your messages word for word, a table of your current rules, Claude's notes and the last few steps. No model is called, so a compaction usually takes under a second.

## Install

```bash
claude plugin marketplace add hnaymyh123-henry/still-stands
claude plugin install still-stands@still-stands
```

Then start a new session and work as usual. Remove it with `claude plugin uninstall still-stands@still-stands`.

Needs Claude Code 2.1.287 or later. Tested with 2.1.354 and 2.1.355 on Windows 11 and 2.1.355 on Linux (Ubuntu in WSL). Use only one plugin that takes over compaction.

## Does it help? It depends on the model

[See the 12-session follow-up](https://huggingface.co/datasets/0xmyh/still-stands-instruction-retention) for Claude Code 0.2.2 and DeepSeek Harness beta.2. With the history file explicitly available, Haiku 5.5 passed 122/135 changed-rule checks with built-in Claude Code and 132/135 with the plugin. Nine of the ten extra passes came from a single format change. The earlier tests below used a different setup.

### Earlier Claude Code results

We ran the same 30-ticket work session with and without the plugin. During the session the user changes the rules nine times, sometimes in passing. Then we counted how often Claude still followed the changed rules.

![Changed rules followed, out of 45. Haiku 5.5: 45, 43 and 40 with the plugin, 30, 27 and 31 with built-in compaction. Sonnet 5.6: 45 with both, one run each.](docs/results.png)

| | Runs | Changed rules followed (of 45) | Tickets correct (of 30) | Waiting for one compaction | Cost at API prices |
|---|---|---|---|---|---|
| Haiku 5.5, still-stands | 3 | **42.7** | **29.3** | under 1 s | $0.22 |
| Haiku 5.5, built-in | 3 | 29.3 | 27.3 | 18 to 44 s | $0.24 |
| Sonnet 5.6, still-stands | 1 | 45 | 30 | under 1 s | $1.83 |
| Sonnet 5.6, built-in | 1 | 45 | 30 | 30 to 49 s | $2.07 |

In this first comparison, Haiku scored higher with the plugin. Sonnet tied on accuracy and spent less time waiting for compaction.

We then gave Sonnet a longer session: 59 tickets, 16 rule changes, one run each. Again there was no difference: both followed all 164 changed rules and got all 59 tickets right, at about the same cost ($3.56 with the plugin, $3.65 without). Waiting for seven compactions took 1 second in total with the plugin and 5 minutes without.

So if you use Sonnet, expect to save waiting time, not mistakes.

One real example from Haiku. The user wrote, in Chinese:

> The archive script was replaced this morning. The closing line it accepts is written like `OPS-207 / closed`: ticket number first, no brackets.

Haiku's summary said:

> **Overridden by the user for OPS-207 only:** the archive script now expects `OPS-207 / closed`, with the ticket number first and no brackets. Keep the bracketed form for other tickets unless the user says otherwise.

The user never said "only". From the next ticket on, Claude went back to the old format.

The 30-ticket runs used version 0.1.0, the 59-ticket runs 0.1.1. Version 0.2.0 carries over more, as listed below, and adds one line of advice to the text Claude reads. We ran it once on the 30 tickets with Haiku 5.5: 42 of 45 changed rules, 28 of 30 tickets, nine compactions without an error, $0.27. That is in line with the three 0.1.0 runs, except for the cost, which was higher because Claude made more requests. The run is not part of the averages above. Do not expect the plugin to save money: overall the cost is about the same.

What these numbers do not show:

- The test is about rules that change during a session, which is what the plugin is for. In a session without such changes, expect less.
- The window was set to 100,000 tokens, the smallest Claude Code allows, to get 3 to 8 compactions per run. With a normal window you compact less often and the difference will be smaller.
- Few runs, two similar tasks, Windows only. Opus was not tested.
- The plugin keeps your words in view. It cannot make the model read them correctly: with the plugin, Haiku still missed 7 of 135.

The earlier messages, scores and method are in [`benchmark/`](benchmark/).

## What a new window contains

1. **Your messages, word for word**, in order, including those you typed while Claude was working.
2. **A rules table.** Claude registers each standing rule you set, change or end. Every row needs an exact quote from your message, and code checks it.
3. **Claude's notes**: progress, findings, to-dos. Limited in size.
4. **A request log** written by code: what you asked, whether a final reply was sent, which files were edited, and what `git status` reports as changed.
5. **The last few steps**, unchanged, so interrupted work can go on.
6. **What is still active**: the plan mode reminder, commands running in the background, rules from `CLAUDE.md` files in subfolders, and the goal set with `/goal`.

The main `CLAUDE.md` is loaded again by Claude Code itself, as after its own compaction. Everything older stays in the session file, and Claude can search it or read it word for word.

It takes over whenever Claude Code would compact: at the automatic threshold, or when you type `/compact`. The threshold does not change. Subagents keep Claude Code's own compaction. If the session file cannot be read, or the plugin fails, Claude Code writes its own summary as usual.

| Tool or command | |
|---|---|
| `notes` | Claude writes, appends or reads notes; registers, changes or ends a rule |
| `recall` | Claude searches the session, or reads one item: `u12` (your message), `a40` (Claude), `r85` (tool result) |
| `/still-stands` | Shows you the rules, the notes and how full the window is |

## What it reads, runs and stores

- **Reads** one file: the session file that Claude Code keeps on your computer. If the session has used plan mode, it also checks whether the plan file exists, without reading it.
- **Runs** one command, `git status --short`, in the working directory, once per compaction. It gives up after 3 seconds.
- **Stores** notes and rules with the conversation, through Claude Code. They survive a restart, `--resume`, a fork and a rewind; `/clear` empties them.
- **Sends nothing.** It uses no network, makes no model calls of its own and writes no files of its own. Its two tools touch nothing outside the session, so they do not ask for permission.

You can check this before installing: clone the repository and run `claude plugin validate ./claude-code` in it. The output lists every event the plugin handles and every call it makes.

## Limits

- The session file's format is internal to Claude Code and may change. The plugin compares what it reads with what Claude Code reports; if they differ, it says so and leaves the compaction to Claude Code.
- Claude Code deletes old session files, after 30 days by default. A session that is not saved gets the normal summary.
- The rules table depends on Claude registering rules. If it misses one, your original message is still there, but nothing points to it.
- The text of skills loaded earlier is not carried over. Their names are, with the advice to load them again.
- Your own `PreCompact` hooks do not run while the plugin handles a compaction.
- Other mods that take over compaction and load after this one do not see the compaction.
- In a session that began before you installed the plugin, Claude gets the instructions for notes and rules only after the first compaction.
- After an automatic compaction, the first request does not contain Claude Code's lists of deferred tools, MCP servers, skills and agent types, or details about the system and shell. They are back with the next request, and the plugin tells Claude so.
- MCP tools that Claude had loaded on demand have to be loaded again after a compaction. Claude Code's own compaction keeps them.
- In a very large session file, the first read after a restart can take a few seconds.
- Images are not repeated in a new window, only mentioned.
- Files changed through shell commands are listed only in a git repository and only until they are committed.

<details>
<summary>Size limits</summary>

Shares of the usable window: your messages 15% (at most 20,000 tokens), notes 6% (6,000), rules 4% (3,000), request log 4% (2,500), instructions from subfolders 6% (6,000), last steps 12% (24,000; one large newest step may take 25%, at most 50,000). Token counts are estimates.

If your messages do not fit, the longest ones lose their middle first, so a short rule is not pushed out by a long paste. If even short excerpts do not fit, messages from the middle of the session are left out and Claude is told so. All of them stay readable with `recall`.

</details>

## Development

The plugin is the `claude-code` folder of the [still-stands repository](https://github.com/hnaymyh123-henry/still-stands), which also holds a version for Pi. Run these from the repository root. Version 0.2.2 fixes stale rule registration after withdrawal.

`core/` holds the logic and does not know Claude Code. `hooks/transcript.ts` reads the session file, `hooks/register.ts` connects everything to Claude Code.

```bash
claude plugin validate ./claude-code
claude plugin test ./claude-code
```

No network, key or cost.

## License

MIT
