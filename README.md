# Halvard

<p align="center">
  <img src="assets/halvard-mascot.png" alt="Halvard mascot: a bearded guardian in a rune-marked hood" width="240">
</p>

Halvard is a personal development assistant for Claude Code, Codex, Pi, Grok Build and the Cursor CLI. The name is Old Norse for "rock guardian": it guards your repositories and runs the work with you. The agent works on a feature or fix branch and keeps notes in a task file. A task counts as done only after it passes your project's checks and a review by a different agent.

## How it works

There are two parts. The engine is a set of hooks that run at session start, on each prompt and around every tool call. Its guard allows only reads on `main`. Local history edits and aliases run freely on feature branches. Commit approval stays the default; optional `autonomy: "free"` permits plain local commits. Push, GitHub PR merge, publish/release and explicit protected-ref updates require approval. It refuses to mark a task done until the gate (the check command in `.halvard.json`) and the review have both passed on the current tree. MCP tools stay under the host's permissions. These hooks are workflow guardrails, not an OS sandbox against arbitrary code running as your user. The skills tell the agent how to plan, implement, test and review.

## Install

You need Node 22.18 or newer, Git and a POSIX shell.

```sh
curl -fsSL https://raw.githubusercontent.com/ghulando/halvard/main/scripts/install.sh | sh
```

The script installs the plugin into every harness on your `PATH`. Restart open sessions and approve hook trust. For Grok it asks before granting hook trust; without an interactive terminal it prints the command for you to run. [Install](docs/install.md) covers manual steps, updates, uninstalling and local clones. In a new repository, run `halvard-bootstrap` and then `halvard-setup`.

## First task

After restarting and approving native hook trust, use the runner path printed in the session context:

```sh
node <plugin-root>/bin/halvard.ts doctor --author codex --human
node <plugin-root>/bin/halvard.ts status
```

Replace `codex` with your author harness. Doctor distinguishes configured checks, discovered reviewer executables and unverified authentication/native permissions. It never grants trust or runs a model. Status explains the task, responsible actor, blocker, next action and current evidence. `--json` keeps status machine-readable. Native plugin installation does not necessarily add the `halvard` executable to PATH: the explicit runner invocation works for every installation.

Choose **Solo** for ordinary work, **Team** for coordinated Herdr panes, or **Factory** for a separately configured unattended job. A new repository needs bootstrap and setup first. Review configuration on a setup branch and approve its commit/merge before starting the first clean task; task-start never hides existing changes.

## Solo

Open one agent in the repository and describe the task, or call `/halvard`. The agent creates a branch and `docs/tasks/<id>.md`. For anything bigger than a small fix, it writes acceptance criteria and a plan, then stops so you can read them. Next it implements, runs the gate and sends the diff to a reviewer from another harness. A blocked review gets one fix pass and one re-review. Finally the agent shows the diff and verification; commits follow the owner’s autonomy setting and repository instructions.

## Team with Herdr

For multi-file changes, open Herdr with a pane per harness and ask the lead's pane for `halvard-team`. The first time in a repository it asks you who leads, who develops, who reviews, whether an investigator takes part, and how far the lead may watch, nudge and answer the other panes. It saves the team in `.halvard.json` and shows the saved team on later runs, asking only when you request a change or the available panes conflict with it. The lead writes the brief, the dev implements, and the reviewer reviews in its own pane. Before briefing the reviewer, the lead prepares a request bound to the current task, tree and developer gate. The reviewer echoes that identity in its verdict, and the lead records it under the same gate and review rules. You answer design questions and handle a second blocked review. Commits still wait for your yes. The team needs the task workspace, `~/.halvard/workspace`, writable by every team harness. The Herdr Watchtower keeps the task and next action visible; “Open / repair Team Hall” creates only missing role panes. Compact and wide layouts are included.

## Factory

`halvard factory` runs a task from a GitHub issue or a brief without you at the keyboard. A larger task first gets a read-only plan run, and you approve its plan. A headless agent then builds in its own worktree, with every approval request turned into a denial and no push credentials. The runner runs the gate and a review by another harness, commits, pushes and opens a draft pull request with the evidence. Merging stays with you. `factory serve` works labeled issues on its own, within the reported monthly spend limit, and keeps a board. Non-Claude author and reviewer costs are unmetered; the board labels that limitation. See [factory](docs/factory.md).

Halvard keeps everything it writes for you in one hidden folder, `~/.halvard`: settings, task workspaces, retro logs and factory jobs. See [where Halvard keeps its data](docs/configuration.md#where-halvard-keeps-its-data).

See [usage](docs/usage.md), the [flow diagram](docs/flow.md), [configuration](docs/configuration.md) and the [architecture](docs/architecture.md).
