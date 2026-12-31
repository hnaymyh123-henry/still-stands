# Still Stands for DeepSeek Harness

An **unofficial, opt-in coding preset** for DSH Web. When a long session is compacted, it copies human messages into a bounded checkpoint. It records the assistant's working notes and any rules it registered with exact supporting quotes. There is no separate model request to write the checkpoint.

Imagine maintaining a billing integration. You tell the agent, “From now on, deduplicate webhooks by event ID, even across worker restarts.” After a long debugging session you ask for a second handler. You want that sentence to survive, including the word *even*. A tool's output or a skill reminder should never count as your instruction.

[Try the browser replay](https://huggingface.co/spaces/0xmyh/still-stands) · [Download the Web beta](https://github.com/hnaymyh123-henry/still-stands/releases/tag/dsh-v0.1.0-beta.2)

In the replay, edit the webhook correction and select five compactions. Try adding “only for this request” to the proposed quote. The plugin can still recover the original message, but it rejects the altered quote. This runs locally in your browser with scripted events.

## Install the beta

Target: DSH Web with the 0.4.0 alpha preset and compaction APIs. Use the Node version required by your DSH distribution. This package relies on the host's own `@deepseek-ai/dsh-compaction-basic` service.

1. Download the **.tgz** from the [DSH beta release](https://github.com/hnaymyh123-henry/still-stands/releases/tag/dsh-v0.1.0-beta.2). Extract it with `tar -xzf dsh-plugin-still-stands-0.1.0-beta.2.tgz` in an empty directory.
2. In DSH Web, open **Plugins → Add plugin** and select the absolute path of the extracted **package** folder. Confirm the bundle is enabled. Restart DSH if the profile requires it.
3. Start a **new** session and select **Still Stands**. Standard remains available. This is a focused coding preset with the shell, file tools, project instructions, tasks and questions. It does not duplicate every Standard feature or change your existing presets.

To remove it, switch new work to Standard and disable or remove `dsh-plugin-still-stands` in Plugins. Keep the bundle available while you still need to reopen sessions tied to this preset. Removing a plugin does not delete prior DSH logs.

## Try it

Tell the agent to register the webhook rule above, save a pending test in its notes and show you the source ID. After a few substantial steps, run `/compact`. Ask it to quote the original requirement with `recall` and list its pending work. Compare the exact sentence. A very short session may have too little history to shrink safely.

| Tool | Example arguments |
| --- | --- |
| Search human, assistant and tool text | `recall({"query":"deduplicate"})` |
| Read one original item | `recall({"id":"u12"})` |
| Register a rule | `notes({"op":"rule","key":"dedup","source":"u12","quote":"deduplicate webhooks by event ID, even across worker restarts","text":"Deduplicate webhooks by event ID, including after worker restarts."})` |
| End an existing rule | Use its key and a later source and quote, omitting text. |
| Save a test | `notes({"op":"write","section":"todo","text":"Replay the same event after a worker restart."})` |
| Inspect the current index | `notes({"op":"read"})` |

After a rule ends, reusing its key requires a user message later than the withdrawal. In upgraded sessions an old checkpoint can still show stale text until the next compaction. Use `notes({"op":"read"})` to inspect the rebuilt table.

Replace example IDs with actual search results. IDs follow the DSH event sequence, so gaps are expected. Notes support `write` and `append` in `state`, `findings` and `todo`. Use one change per tool call. The model still has to notice the rule, register it correctly and follow it. A matching quote verifies provenance, not the interpretation.

## What happens at compaction

- The preset subclasses DSH's basic engine. DSH still selects balanced ranges, applies automatic pressure and overflow policy, handles cancellation, locks and persists each replacement, and owns the manual command. Automatic pressure compaction requests tail retention. Manual compaction may replace all answered turns.
- The plugin follows the selected checkpoint's recorded source events. Only direct human text (`source.kind === "user"`) enters the user block. Notes replay from successful tool results. The request log is a guide to past replies, not proof that a change was applied.
- The checkpoint gets up to 26,000 estimated tokens, scaled down for smaller ranges. Original messages get up to 18,000. Long pastes lose their middles first, and very long sessions may drop older messages from the visible block. The rules and notes limits are approximately 2,200 and 3,500 tokens. When replacement would be unsafe the operation can fail and leave the original history intact.
- Recall is scoped to this session's reachable history. It reads text, skips hidden reasoning, and cannot recover deleted history or full attachments. A result already shortened by another component may only be available in shortened form. History is scanned at compaction and on each notes or recall operation, which can be expensive in very long sessions.
- No extra transcript, background service, Git command, network client or API key is used by the checkpoint code. Original messages, notes and tool results can contain secrets. DSH stores them according to your profile, and text in a checkpoint or tool response can go to the model on its next turn.

## Build and verify

From a complete checkout of the repository, with Node.js 24.22.3+ on the 24.x line or 26.13.1+:

```sh
cd deepseek-harness
npm test
npm run demo
npm pack
```

The build strips types from the shared Pi algorithms and copies the existing icon and license. No Pi installation is needed. Install the resulting tarball as above. The unbuilt source directory alone is incomplete.

The offline demo shows a rule change surviving two checkpoints with simulated DSH events. The separate `npm run test:host` suite needs the DSH test services listed in [the CI workflow](https://github.com/hnaymyh123-henry/still-stands/blob/main/.github/workflows/deepseek-harness.yml). It runs real DSH sessions with a scripted local adapter for model responses. No external model is called. Neither suite measures real-model compliance.

In a separate [Haiku 5.5 evaluation](https://huggingface.co/datasets/0xmyh/still-stands-instruction-retention), DSH with the built-in engine scored 83/90 tasks and 128/135 changed-rule checks. With beta.2 it scored 89/90 and 133/135. All six extra task passes were migrations. Accepting either case on three ambiguous closing lines reduces the rule difference to one check. Each condition used three sessions on one sequence. DSH ran the agent loop and compaction engine with Claude CLI as the model transport. The evaluation did not exercise the Web UI.

[Report a problem](https://github.com/hnaymyh123-henry/still-stands/issues) with the DSH version, preset, trigger and a minimal redacted example. Please omit private session logs.

MIT. Independent community project. No affiliation with or endorsement by DeepSeek.
