# Halvard

<p align="center">
  <img src="assets/halvard-hero.svg" alt="Halvard mark: a gold hexagon holding the Algiz rune" width="240">
</p>

Halvard is a personal development assistant for Claude Code and Codex. The name is Old Norse for "rock guardian": it guards your repositories and runs the work with you. The agent works on a feature or fix branch and keeps notes in a task file. A task counts as done only after it passes your project's checks and a review by the other harness.

## How it works

There are two parts. The engine is a small set of hooks that run at session start, on each prompt and around every tool call. On `main` it refuses file edits and obvious shell writes. It asks you before any commit, merge, push or publish. It refuses to mark a task done until the gate (the check command in `.halvard.json`) and the review have both passed on the current tree. Everything else runs under the harness's own permissions. The skills are instructions that tell the agent how to plan, implement, test and review.

The harness you open writes; the other one reviews. When the other one is not installed, a fresh, read-only session of the same harness reviews, and the review says so.

## Install

You need Node 22.18 or newer and Git. Install the plugin from the marketplace in each harness you use:

```sh
claude plugin marketplace add ghulando/halvard
claude plugin install halvard@ghulando

codex plugin marketplace add ghulando/halvard
codex plugin add halvard@ghulando
```

Restart open sessions and approve hook trust. [Install](docs/install.md) covers updates and uninstalling. In a new repository, run `halvard-bootstrap` and then `halvard-setup`.

## Solo

Open one agent in the repository and describe the task, or call `/halvard`. The agent creates a branch and `docs/tasks/<id>.md`. For anything bigger than a small fix, it writes acceptance criteria and a plan, then stops so you can read them. Next it implements, runs the gate and sends the diff to the other harness for review. A blocked review gets one fix pass and one re-review. Finally the agent shows the diff, offers a retro and asks before committing.

## Team with Herdr

For multi-file changes, ask any pane in Herdr for `halvard-team` with your task, or press "Summon the hall" in the Halvard app. Halvard opens three panes: the lead, the dev and the reviewer, each running Claude Code or Codex. With two harnesses one fills two roles, and the dev is never its own reviewer. Ask the lead's pane for `halvard-team`; it drives the other panes through Herdr's `herdr-core`. The lead writes the brief, the dev implements, and the reviewer reviews in its own pane. Commits still wait for your yes.

## Factory

The factory works through a backlog folder of Markdown briefs, two or three at a time, from your own terminal:

```sh
halvard factory plan          # a read-only agent plans each new brief
halvard factory approve hello # you read backlog plan, then approve it
halvard factory build         # each approved task builds in its own worktree
```

Each build runs the gate and a review by the other harness, then opens a draft pull request. Merging stays with you. See [factory](docs/factory.md).

Halvard keeps what it writes for you in one hidden folder, `~/.halvard`: settings, task workspaces, retro logs and factory jobs. See [where Halvard keeps its data](docs/configuration.md#where-halvard-keeps-its-data).

See [usage](docs/usage.md), the [flow diagram](docs/flow.md), [configuration](docs/configuration.md) and the [architecture](docs/architecture.md).
