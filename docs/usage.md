# Usage

Halvard has two parts. The engine is code that runs on every tool call whether or not you mention it. The skills are instructions that tell the agent how to work. Solo, team and factory runs use the same engine and the same skills.

The harness you open writes; the other one reviews. Claude Code's work goes to Codex and Codex's to Claude Code. When the other one is not installed, a fresh, read-only session of the author's harness reviews, and the review records that it was a fallback.

## Solo

Use one agent for most work: docs, one-file fixes, small features.

1. Open Claude Code or Codex in the repository and describe the task, or call `/halvard` with it.
2. The agent runs `task-start`, which needs a clean tree and creates `feature/<id>` and `docs/tasks/<id>.md`. Keep one task per branch. With `--ticket <KEY>`, such as `--ticket VIS-4804`, the task records the tracker key it works on, and the [journal](configuration.md#journal) files it under that key. Set it at the start: no command adds it later.
3. For anything beyond a small fix, the agent writes acceptance criteria and a plan into the task file and stops. Read them. This is the cheapest place to correct a wrong assumption.
4. The agent implements, runs the gate and updates the task notes.
5. The agent runs one recorded review. Only a blocking finding blocks: a defect this diff introduced that breaks an acceptance criterion, loses data or opens a security hole in ordinary use. A blocking finding names its trigger, the input, the line and the wrong result; the runner records one without a trigger, or one the diff did not introduce, as should-fix. A problem the base already had is one "Pre-existing:" nit. Should-fix and nit findings are recorded as follow-ups. A pass completes the task. A blocked review gets one fix pass and one re-review. Each blocking finding is fixed only after a test fails on its trigger; one the author cannot make fail comes to you as disputed. The re-review checks the earlier findings and gets the lines changed since that round. Only an earlier finding still open, or a new blocking problem on a changed line, can block it; any other new finding becomes a follow-up nit. A later round may not undo a fix that followed an earlier round's suggestion. The reviewer treats the task's Out of scope, Assumptions and Decisions as binding in the form they had at round 1; a scope change after that goes through a [review deferral](configuration.md#review-deferrals). Anything still open comes to you.
6. The agent shows the diff and offers a retro. On your yes, `halvard-retro` reads the task's events from the [run log](configuration.md#run-log), grills you on each finding and appends the result to `~/.halvard/workspace/retro-logs/<harness>-retro-log.md`.
7. The agent asks before committing. Merge and push each need a separate yes.

Skills you call yourself: `halvard-bootstrap` to give a new repository its stack rules and skills from your [stack records](stacks.md), `halvard-setup` once per new repository, `halvard-debug` for a bug or slowdown, `halvard-handoff` to move a task to the other harness, `halvard-retro` to review a finished task, `halvard-correct` to make a repeated mistake impossible, `halvard-write` to rewrite text so an agent reads it one way, `halvard-journal` to sync your [knowledge vault](configuration.md#journal) with every ticket that changed, and `clean-history` to prune session history. The `halvard` skill loads `halvard-spec`, `halvard-grill`, `halvard-understand`, `halvard-design`, `halvard-implement`, `halvard-test`, `halvard-verify`, `halvard-review` and `halvard-write` when a step needs them. The [flow diagram](flow.md) shows the steps.

## Team

Use the Herdr team for multi-file changes where a separate lead and a reviewer pane are worth the coordination. For docs or one-file fixes, solo is faster.

1. In any pane of the repository, in the Herdr app or in herdr, ask for the team and give the task, for example: "use halvard-team. Task: ...". That pane runs `halvard team summon`, which opens the hall: three panes in the repository, the lead on the left, the dev to its right and the reviewer under the dev. In the Herdr app the watchtower opens it, as its "Summon the hall" button does; in herdr the command opens a `hall` tab itself. Each pane starts with its `HALVARD_ROLE`, and Codex as `codex --no-daemon` so its hooks run in its own pane.
2. The new lead pane gets the task as its first message and takes over. The pane you asked in only launched the hall.
3. The first time in a repository, the lead asks who leads, who develops and who reviews, each `claude` or `codex`, and how far it may go with the other panes. A common team: Claude leads and reviews, Codex develops. The reviewer is never the dev. The answers are saved in the `team` section of `.halvard.json`.
4. The lead runs preflight, creates the branch and task with `task-start --team`, and briefs the dev. From then on only the dev's pane changes repository files.
5. The dev runs the gate as its last action and reports its session key. The lead briefs the reviewer, which writes `reviewer-verdict-round1.json` in the task workspace, and records it with `review ... --pane`.
6. You answer only what reaches you: a design choice, an out-of-scope request, a second blocked review, and commit, merge or push.

Requirements: panes from the Herdr app's summon (they carry `HC_TERMINAL_ID`, and the lead talks to the others through `herdr-core`) or herdr panes with `HERDR_ENV=1`, and the task workspace (`~/.halvard/workspace`) writable by both harnesses. After updating Halvard, run `sh scripts/install-herdr.sh --force` again, or the summon keeps starting panes the old way; see [install](install.md#herdr-app-layout). [Configuration](configuration.md#team) has the details.

## Factory

Use the factory for a queue of well-understood tasks that need no conversation. Write each brief as `backlog/<id>.md`, run `halvard factory plan` from your terminal, read each plan, approve it with `halvard factory approve <id>`, and run `halvard factory build`. Up to three tasks build at once, each in its own worktree, and each ends as a draft pull request or a parked job with the reason. See [factory](factory.md).

## Engine

The engine is the hooks, the guard, the gate and the review runner. It enforces its rules in both harnesses and does not depend on the agent remembering them.

Hooks run at session start, on each prompt, and before and after each tool call. The session-start hook injects the session key, the gate and review commands, the pane's role in a team, the glossary and decision log files, the project skills, and the path to the `halvard` skill.

The guard keeps a few rules, listed in [configuration](configuration.md#the-guard): no edits or obvious shell writes on `main`, an ask before anything that commits, merges, pushes or publishes, an ask before edits to the workflow's own files, read-only plan mode, and team roles. Claude Code shows its own dialog for an ask. Codex cannot hold an operation for a hook's ask, so Halvard denies it and names a request: the agent calls Halvard's `halvard_request_approval` MCP tool, and Codex shows you a form with Approve once and Reject. Where Codex cannot show the form, send `approve halvard <request-id>` as a chat message instead. A request waits ten minutes; an approval then allows one retry within ten minutes.

Git hooks are the backstop for what the guard cannot see: run your checks in a `pre-commit` or `pre-push` hook in your repository, so a commit that slips past the agent's guard still meets them.

The gate is the command in `.halvard.json`. Run it exactly as the session context prints it. A pass records a receipt for that exact tree. The receipt is lost when the tree changes.

The review runner sends the task and diff to the reviewer with no write access. A passing review records a completion receipt for the tree. Each task allows two rounds unless `reviewExceptions` raises the limit.

The task is marked done by a separate edit that changes only its status line. The guard allows that edit only when a gate receipt and a review receipt match the current tree. Commit, merge, push and publish always wait for your explicit yes. The one exception is your own [journal vault](configuration.md#journal): with `journal.push` set, you have approved in advance that the agent commits and pushes it.
