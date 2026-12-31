# still-stands

**What you said still stands.** Keep your instructions and corrections searchable after context compaction. No extra model call to build a checkpoint. Available for Claude Code, with betas for Pi and DeepSeek Harness Web.

[**Try the replay**](https://huggingface.co/spaces/0xmyh/still-stands) · [Install](#install) · [12-run comparison](#does-it-help-it-depends-on-the-model) · [Report a missed correction](https://github.com/hnaymyh123-henry/still-stands/issues/new?template=missed-correction.yml)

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

**DeepSeek Harness** (unofficial beta for DSH Web)

Use **beta.2** or later. Beta.1 could bring back a withdrawn rule from an old quote. [Download the DSH beta.2 bundle](https://github.com/hnaymyh123-henry/still-stands/releases/tag/dsh-v0.1.0-beta.2), extract the .tgz and add its `package` directory via **Plugins → Add plugin**. Choose **Still Stands** in a new session. [Setup, source build and limits](deepseek-harness/).

To build the [DeepSeek Harness plugin](deepseek-harness/cordis.patch.yml) from a checkout, run `node src/prepare-dsh.mjs ../still-stands-dsh` at the repository root. Use a new destination folder. The [build script](src/prepare-dsh.mjs) prints the path to select in **Plugins → Add plugin**.

For Claude Code and Pi, start a fresh session and run `/still-stands` to see the rules, notes and current window usage. Each folder has its own README with everything the plugin reads, runs and stores, its limits, and how to remove it.

### Withdrawing a rule

Ask the agent to drop a rule, then check the rules table. Once the withdrawal is registered, the agent needs a **later user message** to set that key again. The original message remains available through `recall`. A quote can still be interpreted incorrectly, and temporary exceptions do not expire automatically.

### What happens when the right words lead to the wrong action?

[Run the decision checks](deepseek-harness/benchmark/) to see how a valid quote can lose its scope and how two identical final states can hide different actions. These are scripted examples. The model results below come from a separate experiment.

## Does it help? It depends on the model

**One missed correction can affect many later tasks.** In one Claude Code session, the user described a new sign-off format on ticket 207. The summary narrowed it to “For OPS-207 only”. The agent went back to the old format on eight later tickets. Five of those tickets still passed their task checks.

We ran Haiku 5.5 on the same 30 tickets three times per condition. Each session included 45 checks of changed rules, scored separately from task correctness. Each arrow starts with built-in compaction and ends with Still Stands.

| Host | Plugin version | Rules passed /135 | Tasks correct /90 |
| --- | --- | ---: | ---: |
| Claude Code 2.1.354 | 0.2.2 | 122 → 132 | 86 → 87 |
| DeepSeek Harness 0.4.0-alpha.1 | 0.1.0-beta.2 | 128 → 133 | 83 → 89 |

- **Claude Code** gained ten rule checks. Nine came from that one sign-off format. Removing those checks leaves 104/108 vs 105/108.
- **DSH** gained six correct tasks, all handler migrations. Its rule score was sensitive to the ambiguous wording of ticket 219. Accepting either case for the next three ticket IDs reduces the gain from five checks to one.

The same model, medium effort, 100k window, shell and read-only history were available to all four groups. DSH ran its own agent loop, tools and compaction engine, with Claude Code as the model transport. This measures the engine outside the Web UI. Pi was not tested here.

These are three sessions per condition on one task sequence. Even a perfect score could not clear our original improvement threshold given the high baselines. [Compare scoring choices](https://0xmyh-still-stands.static.hf.space/index.html?v=rerun12#results) · [Inspect the 12 runs, 360 ticket scores and scoring code](https://huggingface.co/datasets/0xmyh/still-stands-instruction-retention)

<details>
<summary>Earlier Claude Code results with Haiku and Sonnet</summary>

In the original eight sessions, Haiku 5.5 averaged 29.3/45 with built-in compaction and 42.7/45 with v0.1.0 (three runs each). Sonnet 5.6 scored 45/45 in both conditions (one run each). In a separate longer comparison, each Sonnet run completed all 59 tickets and passed all 164 checks. The plugin arm used v0.1.1.

We changed the history tools, effort setting and plugin version for the 12-session rerun. On Haiku, the built-in score went from 88/135 to 122/135. The plugin score went from 128/135 to 132/135. We cannot attribute the smaller gap to just one change.

[Original setup, scores and limitations](claude-code/benchmark/) · [Timing and cost](claude-code/README.md#does-it-help-it-depends-on-the-model)

</details>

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
