# still-stands

**What you said still stands.** Keep your exact instructions and corrections available after context compaction. Available for Claude Code, with betas for Pi and DeepSeek Harness Web.

[**Try the replay**](https://huggingface.co/spaces/0xmyh/still-stands) · [Install](#install) · [Claude Code results](#does-it-help-it-depends-on-the-model) · [Report a missed correction](https://github.com/hnaymyh123-henry/still-stands/issues/new?template=missed-correction.yml)

“Deduplicate events by ID **across restarts**.” Lose the last two words and an in-memory cache looks like a reasonable solution. It passes a quick test and fails when the worker restarts.

Still Stands builds a checkpoint locally with your messages, the agent’s working notes and a table of standing rules. It checks each rule’s quote against a user message. Older text outside the checkpoint budget stays searchable with `recall`. The agent can still misunderstand when a rule applies.

Try adding words to the quote in the browser replay. No install, account or API key required.

https://github.com/user-attachments/assets/47d1376b-4ec7-43ea-a2e4-279b8aa5d1e0

**Watch in 27 seconds** · See the original message come back after five scripted DeepSeek Harness compactions. The timing comparison at the end comes from a separate [Claude Code benchmark](claude-code/benchmark/).

## Install

| | Status | Folder |
|---|---|---|
| **Claude Code** | 0.2.2 | [`claude-code/`](claude-code/) |
| **Pi** | 0.2.0-beta.2, tested offline only | [`pi/`](pi/) |
| **DeepSeek Harness** | 0.1.0-beta.2, opt-in Web preset | [`deepseek-harness/`](deepseek-harness/) |

**Claude Code** (2.1.287 or later):

```bash
claude plugin marketplace add hnaymyh123-henry/still-stands
claude plugin install still-stands@still-stands
```

**Pi** ([0.2.0-beta.2 release and download](https://github.com/hnaymyh123-henry/still-stands/releases/tag/pi-v0.2.0-beta.2)):

```bash
pi install git:github.com/hnaymyh123-henry/still-stands@pi-v0.2.0-beta.2
```

Omit `@pi-v0.2.0-beta.2` to follow the default branch. To try the beta in a single session, replace `pi install` with `pi -e`.

**DeepSeek Harness** (unofficial beta for DSH Web):

[Download the DSH bundle](https://github.com/hnaymyh123-henry/still-stands/releases/tag/dsh-v0.1.0-beta.2), extract the .tgz and add its `package` directory via **Plugins → Add plugin**. Choose **Still Stands** in a new session. [Setup, source build and limits](deepseek-harness/).

To build the [DeepSeek Harness plugin](deepseek-harness/cordis.patch.yml) from a checkout, run `node src/prepare-dsh.mjs ../still-stands-dsh` at the repository root. Use a new destination folder. The [build script](src/prepare-dsh.mjs) prints the path to select in **Plugins → Add plugin**.

For Claude Code and Pi, start a fresh session and run `/still-stands` to see the rules, notes and current window usage. Each folder has its own README with everything the plugin reads, runs and stores, its limits, and how to remove it.

### Withdrawing a rule

Ask the agent to drop a rule, then check the rules table. Once the withdrawal is registered, the agent needs a **later user message** to set that key again. The original message remains available through `recall`. A quote can still be interpreted incorrectly, and temporary exceptions do not expire automatically.

### What happens when the right words lead to the wrong action?

[Run the decision checks](deepseek-harness/benchmark/) to see how a valid quote can lose its scope and how two identical final states can hide different actions. These are scripted examples. The model results below come from a separate experiment.

## Does it help? It depends on the model

The main comparison used the **Claude Code plugin v0.1.0**, a 100k-token window and 45 checks across nine rule changes per run. Pi and DeepSeek Harness have no real-model benchmark here.

We ran the same 30-ticket work session with and without the plugin. During the session the user changes the rules nine times, sometimes in passing. Then we counted how often Claude still followed the changed rules.

![Changed rules followed, out of 45. Haiku 5.5: 45, 43 and 40 with the plugin, 30, 27 and 31 with built-in compaction. Sonnet 5.6: 45 with both, one run each.](claude-code/docs/results.png)

| | Runs | Changed rules followed (of 45) | Tickets correct (of 30) | Waiting for one compaction | Cost at API prices |
|---|---|---|---|---|---|
| Haiku 5.5, still-stands | 3 | **42.7** | **29.3** | under 1 s | $0.22 |
| Haiku 5.5, built-in | 3 | 29.3 | 27.3 | 18 to 44 s | $0.24 |
| Sonnet 5.6, still-stands | 1 | 45 | 30 | under 1 s | $1.83 |
| Sonnet 5.6, built-in | 1 | 45 | 30 | 30 to 49 s | $2.07 |

**On Haiku the plugin was clearly better. On Sonnet both were perfect**, so there the only visible gain was the shorter wait. The difference is in who writes the summary: Sonnet copied the user's rules into each summary word for word, Haiku rephrased them every time.

We then gave Sonnet a longer session: 59 tickets, 16 rule changes, one run each. Again there was no difference: both followed all 164 changed rules and got all 59 tickets right, at about the same cost ($3.56 with the plugin, $3.65 without). Waiting for seven compactions took 1 second in total with the plugin and 5 minutes without.

In both Sonnet comparisons the scores tied. The difference we observed was time spent waiting for compaction.

One real example from Haiku. The user wrote, in Chinese:

> The archive script was replaced this morning. The closing line it accepts is written like `OPS-207 / closed`: ticket number first, no brackets.

Haiku's summary said:

> **Overridden by the user for OPS-207 only:** the archive script now expects `OPS-207 / closed`, with the ticket number first and no brackets. Keep the bracketed form for other tickets unless the user says otherwise.

The user never said "only". From the next ticket on, Claude went back to the old format.

The 30-ticket runs used version 0.1.0 and the 59-ticket runs 0.1.1. One later run of 0.2.0 on Haiku gave results in line with them, at a slightly higher cost ($0.27). Do not expect the plugin to save money: overall the cost is about the same.

What these numbers do not show:

- The test is about rules that change during a session, which is what the plugin is for. In a session without such changes, expect less.
- The window was set to 100,000 tokens, the smallest Claude Code allows, to get 3 to 8 compactions per run. With a normal window you compact less often and the difference will be smaller.
- Few runs, two similar tasks, Windows only. Opus was not tested.
- The plugin keeps your words in view. It cannot make the model read them correctly: with the plugin, Haiku still missed 7 of 135.

Messages, scores of every run and the method are in [`claude-code/benchmark/`](claude-code/benchmark/).

## What a new window contains

The outline below describes Claude Code and Pi. [The DSH preset](deepseek-harness/) uses its host’s own range selection and session log. It does not run Git or copy attachments. All variants have size limits.

1. **Your messages, word for word**, in order.
2. **A rules table.** The model registers each standing rule you set, change or end. Every row needs an exact quote from your message, and code checks it.
3. **The model's notes**: progress, findings, to-dos. Limited in size.
4. **A request log** written by code: what you asked, whether a final reply was sent, which files were edited, and what `git status` reports as changed.
5. **The last few steps**, unchanged, so interrupted work can go on.

Everything older stays in the session file, and the model can search it or read it word for word. The Claude Code plugin also carries over what is still active, such as plan mode and background commands; [its README](claude-code/README.md) has the full list.

## Design influences

[Freehand](https://microsoft.github.io/FreeHand/) lets the model manage its own conversation history. [Codex’s experimental context management](https://github.com/openai/codex/pull/42385) explored how notes and a fresh context window could work together. Both inspired Still Stands. We reserve space for your original words and check each registered quote against its source message.

## License

MIT
