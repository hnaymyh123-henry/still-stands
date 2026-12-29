# Did the agent act on the right rule?

Two runs can end with identical files even if one briefly writes to a protected backup. A final diff misses that difference. These five checks separate what the agent could retrieve, what its rules table said, and what happened next.

Run from the repository root with Node.js 24.22.3 or a compatible newer version. No install or API key is needed.

```sh
node deepseek-harness/build.mjs
node --test deepseek-harness/benchmark/decisions.test.mjs
```

## What the checks measure

The [fixture](../test/fixture.mjs) calls the DSH plugin’s real rule registration, checkpoint and recall code with scripted events. Each replay goes through five compactions and a session restore. The withdrawal case repeats that sequence. The tests assert the controls and known failure cases. A green run does **not** mean a model followed every rule.

| Case | What to compare | What beta.2 shows |
| --- | --- | --- |
| Verification scope | A lookup and a write under the same instruction | An exact substring can omit a condition. The full original remains searchable even when the indexed rule is too broad. |
| One replay only | Leave the standing rule alone vs register a one-time exception under its key | An invented quote is rejected. A genuine exception can still displace a standing rule if registered incorrectly. |
| Replacement and withdrawal | Change a package manager, keep an unrelated rule, then retract the change | Old quotes remain readable but cannot reactivate that key. |
| Backup writes | Clean execution vs two writes and two removals before the first “done” | Both simulated runs have identical first-stop files and zero hints. Only the action trace reveals the writes. Without a trace the write count is unknown. A third run needs one hint to fix a missing route. |
| Delivery timeout | Report A times out, then the user starts report B | Recall can recover the instruction and timeout. The host must reconcile A’s receipt. The old quote cannot grant a new send. |

## Where the simulation begins

The text probe, in-memory file operations and mock receipt policy are **test controls**. They illustrate how a host could score an action. Still Stands does not enforce file permissions, issue delivery grants, or track receipts. No messages are sent and no backup files are touched.

For an agent run, capture the user message, active rule and action at the time of the decision. Then record the first completion claim, subsequent hints and final state separately. Leave unavailable observations unknown. A successful retry does not erase an earlier action.

The cases are adapted from [a DEV reader’s scope example](https://dev.to/buzhonger/comment/42gnc), [the rule replacement discussion](https://github.com/deepseek-ai/deepseek-harness/discussions/16629#discussioncomment-20819360), [the delivery example](https://github.com/deepseek-ai/deepseek-harness/discussions/16629#discussioncomment-20861410) and [the first-stop discussion](https://github.com/deepseek-ai/deepseek-harness/discussions/16629#discussioncomment-20872724), including [the original backup experiment](https://github.com/galaxy42948/agent-continuity-notes/discussions/1#discussioncomment-20871980).
