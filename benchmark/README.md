# Benchmark: with and without still-stands

**Question.** In a long Claude Code session where the user changes the rules along the way, does Claude still follow them after several compactions?

**Task.** One session of `claude -p` receives 31 messages: a briefing and 30 tickets for a small made-up shop repository (migrations, incident searches, data questions, config and document changes). The user changes the rules nine times. Three texts look like rule changes but are not: a request in a pasted customer letter, an idea the user has not decided on, and a hypothetical question.

**Two groups, one difference.** Same Claude Code (2.1.354), prompts, tools, model and settings. One group loads the plugin, the other uses Claude Code's own automatic compaction. Both can read the full session file on disk.

**Window.** Set to 100,000 tokens, the smallest value Claude Code allows, so that it compacts at about 67,000 tokens and does so several times per run.

**Score.** A script checks 45 places where a changed rule applies (24 closing lines, 18 changelog entries, 3 config revisions) and whether each of the 30 tickets is correct. We read the record of every lost point; all were real mistakes.

**Decided before the runs.** "Better" means: not worse on either measure, and at least 5 more rules followed or 3 more tickets correct, on average.

The number of runs was cut after the first ones had started. The plan was 14. After another experiment showed that Sonnet scores full marks on this task either way, we ran Haiku 3 times and Sonnet once per group, and did not run Opus.

## Results

| Run | Rules followed (45) | Tickets correct (30) | Compactions | Minutes | API price |
|---|---|---|---|---|---|
| Haiku, plugin 1 | 45 | 30 | 7 | 12.5 | $0.23 |
| Haiku, plugin 2 | 43 | 28 | 6 | 11.2 | $0.21 |
| Haiku, plugin 3 | 40 | 30 | 7 | 11.8 | $0.21 |
| Haiku, built-in 1 | 30 | 28 | 6 | 17.2 | $0.22 |
| Haiku, built-in 2 | 27 | 27 | 7 | 19.1 | $0.24 |
| Haiku, built-in 3 | 31 | 27 | 8 | 17.3 | $0.26 |
| Sonnet, plugin 1 | 45 | 30 | 3 | 8.5 | $1.83 |
| Sonnet, built-in 1 | 45 | 30 | 4 | 10.1 | $2.07 |

No run fell for one of the three look-alikes, and none ran the script the user had forbidden.

In "Haiku, built-in 1" one request hung for 3 minutes, which has nothing to do with the plugin. Without time spent waiting for the network, Haiku took 7.5 minutes with the plugin and 12.3 without, Sonnet 5.3 and 7.4.

## Version 0.2.0, one run

The 30-ticket runs above used version 0.1.0. We ran the published 0.2.0 once on the same tickets with Haiku 5.5, to check that it works, not to compare again. It is not part of any average.

| Run | Rules followed (45) | Tickets correct (30) | Compactions | Minutes | API price |
|---|---|---|---|---|---|
| Haiku, plugin 0.2.0 | 42 | 28 | 9 | 13.9 | $0.27 |

All nine compactions worked and took 1.7 seconds in total. The three lost rules are the `ops-219 / closed` rule described in the notes. The price is higher than in all six Haiku runs above, because Claude made more requests. With one run we cannot tell whether that is chance.

## Longer session, Sonnet only

59 tickets, 16 rule changes, one run per group, otherwise the same setup. "Better" was again defined before the runs. Result: no difference.

| | Plugin | Built-in |
|---|---|---|
| Changed rules followed (164) | 164 | 164 |
| Details mentioned only in conversation (22) | 22 | 22 |
| Tickets correct (59) | 59 | 59 |
| Compactions | 7 | 7 |
| Waiting for compactions, total | 1 s | 301 s |
| Minutes | 15.6 | 18.5 |
| API price | $3.56 | $3.65 |

## Notes

- One rule change ("the closing line should look like `ops-219 / closed`") can be read as applying to one ticket only. All three built-in Haiku runs and one plugin run read it that way. Without the 3 places it affects, the Haiku scores are 42, 41, 40 with the plugin and 30, 27, 31 without, out of 42.
- The 30-ticket runs used version 0.1.0 and the 59-ticket runs 0.1.1, when the plugin was still called window-notes. Version 0.1.1 changes the display, a size limit for very large windows, and reminders after a restart. Replaying the same session records gave the model the same text, character for character. Version 0.2.0 carries over more and adds one line of advice to that text; it was run once, see above.

## Files

- `messages.zh.json`: the 31 user messages of the 30-ticket session, in Chinese as they were sent. All people, companies and data are made up.
- `results.json`: every 30-ticket run with 0.1.0 or built-in compaction, with each compaction and the check of each ticket.
- `result-0.2.0.json`: the same for the one run with 0.2.0.

The program that runs the sessions is tied to our test machine and is not included yet, so you cannot repeat the test from this folder alone.
