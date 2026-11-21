---
name: halvard-retro
description: Grill the user about a finished task, logs first, and log workflow improvements that recur across retrospectives. Use after a task is marked done, when the user accepts the offered retro or asks for one.
---

Run the retro in the session that finished the task; in a team run, the lead runs it alone and briefs no worker. It is read-only apart from one append to this harness's retro log, followed by the journal ingest described at the end when `personal.json` sets a `journal`. It never edits skills, engine code or configuration, and it does not create tasks.

## Evidence first

Run `node <plugin-root>/bin/halvard.ts retro-events <task-id>` from the repository root. It prints the task workspace files, recorded review verdicts, the paths of earlier retro logs, the folder this retro's log goes in and, per harness, the sessions found, guard denials and asks grouped by reason, `approve halvard` prompts, and gate passes and failures. `source` says where the events came from. With `log`, they come from Halvard's run log for this task, which records every harness's denials, asks, approval outcomes and gate runs. An ask that the agent repeated while it waited is not counted again. `approvals` counts approvals Halvard verified: a prompt, the terminal or Codex's approval form. `outcomes` lists rejections, declines (by the user or Codex's approval policy), cancellations, expired answers and `host-allowed`: Claude ran the exact asked call after their own dialog, which Halvard cannot see. An ask with no outcome is unknown, and a Claude rejection never reaches the log; do not read a missing approval as a refusal, or a later command as an approval. With `transcripts`, the task predates the log: the events come from Claude and Codex transcripts whose cwd is the repository, between ten minutes before the earliest workspace file and an hour after the latest. Claude asks answered in the native dialog are not counted. Say so instead of claiming none happened. A task begun before the log existed has only the events since then. `unattributed` counts gate runs whose session the log cannot tie to a harness.

Read every file in `retroLogs`, then the task file and the workspace briefs, reports, findings and verdicts. A solo run also uses its own session: corrections the user made and steps that were repeated.

Turn the evidence into findings. A finding is a cause, not a count: "the reviewer was denied five times editing a file after a brief that asked it to fix nits" rather than "five denials". Repeated denials with one reason, a gate that failed before passing, a blocked review round, a round beyond two, an approval the user had to send, and a brief whose acceptance criteria the report or review contradicted are all candidates. Give each finding a short kebab-case id that names its cause, and reuse the id of a matching finding from an earlier log.

## Grill

Ask about one finding at a time, most frequent or most costly first, with the harness's question tool where it has one and in plain chat otherwise. State the evidence, say how many earlier retros logged the same id ("this is the third time"), and recommend one classification: guard bug, skill gap, project config gap, personal config gap or expected. Move on only when the user has classified the finding and named its target: Halvard skills, Halvard engine, project config or personal config. Push back when an answer contradicts the evidence. Treat an unclear match with an earlier finding as a question for the user, not as a repeat.

`findingOutcomes` says what each re-review found had become of the preceding round's findings: fixed, unresolved or deferred. A deferral is also how a disputed finding is recorded. List them on the review verdicts line.

Then run `node <plugin-root>/bin/halvard.ts metrics --since 30` and look at the guard's asks and denials across tasks, and at `review.findings`, the share of each reviewer's findings fixed by the next round, per severity. When fewer than about 80% of blocking findings get fixed, the reviewer is still too loose: raise it as a finding. Raise an ask reason whose `approvedRate` is near 100% as friction, and a rule the user expected to fire that never appears; grill each like a finding.

When the findings run out, ask one open question: what slowed or annoyed the user that the logs do not show. Grill the answer like a finding.

## Log

Append one entry to `<harness>-retro-log.md` in the `retroLogDir` folder that `retro-events` prints, never anywhere else. Write only this harness's file. The entry starts with the `retroHeading` that `retro-events` printed, with today's date in place of `<YYYY-MM-DD>` and nothing else changed, because `journal-ingest` finds entries by its repository id; subsections use `###`. It has a line of event counts per harness, a line of review verdicts, and one line per finding: id, classification, target, one-sentence cause, times seen including this retro, and `actionable` when seen in two or more retros, otherwise `note`. Record the user's closing answer the same way.

Never copy transcript text, commands, file contents, credentials or customer data into the log. Guard reasons from `retro-events` and short summaries of the user's answers are the only quoted material.

When Halvard's `personal.json` sets a `journal`, run the [halvard-journal](../halvard-journal/SKILL.md) ingest for this task after appending, so the vault keeps the retro with the task. That step writes the vault and commits it as the journal skill says; it is separate from the retro's own append.

Finish by showing the entry and listing the actionable findings as candidate Halvard tasks. For an actionable finding about a mistake agents repeat in this project, name [halvard-correct](../halvard-correct/SKILL.md) as the way to make it impossible. Starting one is the user's call.
