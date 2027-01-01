---
name: halvard-grill
description: Interview the user in rounds until a substantial or unclear task has no silent assumptions, recording each answer in the task, the project glossary or the decision log. Use when halvard-spec offers it and the user agrees, or when the user asks to be grilled.
---

Run it on the task branch, after `task-start` and before the plan: `task-start` needs a clean tree, and the guard denies writes on a protected branch. Never run it in a plan, review or unattended run, because nobody is there to answer.

Read the task, AGENTS.md and the project's glossary and decision log first. Session context names them under `workflow.domainDocs`. Map the open decisions as a tree: each decision branches into the decisions that depend on it.

Ask in rounds, in plain chat. A round holds every decision whose prerequisites are settled, and none that depends on an answer still open in that round. Number each question, give it a short title and the choices, and end it with your recommended answer, worded so "yes" accepts it:

```
Q1. <title>: <question and choices>
Recommended: <answer>

Q2. ...
```

Wait for the answers, then recompute the open decisions and ask the next round.

Facts are yours to find; decisions are the user's. Look up anything the code, docs or history can answer, yourself or with a subagent where the harness allows, and ask only what remains. When the user states how something works, check the code and name any contradiction. When a term is vague or conflicts with the glossary, say so and propose one canonical term. When a generic noun such as status, type or event could mean two things in the project, qualify it with the concept that owns it: "Order status", not "Status". Probe the boundaries with concrete scenarios, edge cases first. Prefer an answer that refuses an unusual case to one that handles it: every handled case is more code to review.

Write each answer down as soon as it is settled, not at the end:

- A decision that matters only for this task goes under the task's Decisions, an exclusion under Out of scope, and a guess you had to make under Assumptions. The reviewer treats these as binding.
- A term specific to this project goes in the glossary.
- A decision that is hard to reverse, surprising without context and the result of a real trade-off gets a record in the decision log. Anything less stays in the task.

The formats and where new files go are in [references/domain-docs.md](references/domain-docs.md).

Stop when no open decision remains and every fact the decisions rest on has been looked up. List what was settled and where each answer went, and ask the user to confirm that you share one understanding. Then continue with [halvard-spec](../halvard-spec/SKILL.md). The interview authorizes no code, commit or push.

Adapted from Matt Pocock grilling and domain-modeling, combined as grill-with-docs; see ../../UPSTREAM.md.
