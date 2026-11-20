# Factory

The factory works through a backlog of briefs without you at the keyboard, two or three tasks at a time. A runner, which is plain code and not a model, starts a harness headless in its own worktree, runs the gate and the review by the other harness itself, commits, pushes the branch and opens a draft pull request. You approve each plan and merge each pull request.

## Flow

```mermaid
flowchart TD
    brief["backlog/&lt;id&gt;.md"] --> plan["factory plan: read-only agent writes criteria, plan, out of scope, assumptions"]
    plan --> ok{"You read plan.md and run factory approve &lt;id&gt;"}
    ok --> build["factory build: headless agent in a fresh worktree, unattended"]
    build --> gate{"Runner's gate passes?"}
    gate -- "no, fix pass left" --> build
    gate -- yes --> review{"Review by the other harness passes?"}
    review -- "blocked round 1, fix pass left" --> build
    review -- pass --> ship["Runner marks done, commits, pushes, opens a draft PR"]
    ship --> merge["You review and merge"]
    gate -- "no fix pass left" --> park["Parked with the reason"]
    review -- "blocked round 2" --> park
    build -- "STATUS: BLOCKED or timeout" --> park
```

## The backlog

A task is a Markdown file in the backlog folder, `backlog/` unless `factory.backlog` names another. The file name is the task id, a lowercase slug such as `export-csv.md`, and the first `# ` heading is the title. The rest is the brief: what you want and why, in your own words. `README.md` in the folder is not a task.

## Commands

Run these from the repository's main checkout, in your own terminal. The guard denies them in agent sessions, and the runner refuses to start inside one.

| Command | What it does |
| --- | --- |
| `halvard factory list` | Lists backlog tasks and their stage. |
| `halvard factory plan [<id>...]` | Plans every task without a plan, or the named ones again. The plan lands in `~/.halvard/factory/<repo>/jobs/<id>/plan.md`. |
| `halvard factory approve <id> [--by <name>]` | Approves the plan you read. A plan file changed after the plan run is refused. |
| `halvard factory build [<id>...]` | Builds every approved task, or the named ones, up to `parallel` at a time. A parked task builds again from a fresh worktree. |
| `halvard factory status [<id>]` | Prints one job or all of them. |

`build` exits with status 3 when any job parks, so a script can tell it from a run where everything shipped.

## Configure

Add a `factory` block to `.halvard.json`. Every key is optional:

```json
{
  "factory": {
    "backlog": "backlog",
    "author": "claude",
    "setup": [["npm", "ci"]],
    "parallel": 3,
    "timeouts": { "plan": 900, "build": 2700 },
    "maxFixPasses": 2,
    "draft": true
  }
}
```

| Key | Default | Effect |
| --- | --- | --- |
| `backlog` | `backlog` | The folder of briefs, relative to the repository root. |
| `author` | `claude` | The harness that plans and builds. The other one reviews, or a fresh session of the author when the other one does not answer `--version`. |
| `setup` | none | Commands run in the fresh worktree after the task branch exists, such as installing dependencies. |
| `parallel` | 3 | Tasks worked at the same time, 1 to 3. |
| `timeouts` | 900 s plan, 2700 s build | Wall-clock limit per agent run, 60 to 14400 seconds. The runner kills the agent's whole process group at the limit. |
| `maxFixPasses` | 2 | Agent runs after the first build that fix a failed gate or a blocked review round 1, 0 to 3. |
| `draft` | true | Open the pull request as a draft. |

`gh` must be logged in for pull requests. Without an `origin` remote, the runner builds from the local base branch and only commits.

## What keeps an unattended run safe

Agents run with `HALVARD_UNATTENDED=1`, so every ask the guard would show you becomes a denial, and the plan run also has `HALVARD_READONLY=1`. Their environment has no GitHub, push or cloud credentials, and Git's push URL points nowhere; only the runner pushes. The runner never runs repository Git hooks. The gate and review are the runner's, not the agent's: an agent's word that the gate passed counts for nothing. A plan changed after your approval stops the build.

These checks catch mistakes and an agent that follows a misleading instruction. They are not a boundary against an agent that sets out to do harm: it runs as you, on your machine, and could read credentials from disk. Run the factory only on repositories whose briefs you wrote or trust.

## Files

| Path | Holds |
| --- | --- |
| `~/.halvard/factory/<repo>/jobs/<id>/job.json` | The job's stage, plan digest, approver, branch and pull request, written only by the runner |
| `…/plan.md` | The plan as proposed and approved |
| `…/events.jsonl` | One line per step |
| `…/plan.log`, `…/build.log`, `…/gate.log`, `…/review.log`, `…/ship.log`, `…/setup.log` | Output of each step |
| `…/runner.lock` | The runner working the job; a dead runner's lock is taken over |
| `~/.halvard/factory/<repo>/worktrees/<id>/<repo>-factory` | The job's worktree on its task branch, removed after it ships |

Agents may read this folder but never write it. Review summaries stay in the task workspace, `~/.halvard/workspace/<repo>-factory/<id>/`.
