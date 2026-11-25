# Architecture

Halvard has no server. It runs inside Claude Code and Codex as their hooks and skills, and as the `halvard` command that you, an agent or the factory runner call in a terminal. [Flow](flow.md) shows how to use it; this page shows what runs where.

## Context

```mermaid
flowchart LR
    dev["Developer"]
    harness["Claude Code or Codex<br/>your session"]
    halvard["Halvard<br/>hooks, CLI, factory runner"]
    headless["Headless claude or codex<br/>reviews and factory agents"]
    repo["Repository<br/>with .halvard.json"]
    home["~/.halvard<br/>settings, workspace, logs, factory jobs"]
    github["GitHub<br/>draft pull requests"]
    herdr["Herdr<br/>three team panes"]

    dev -- "tasks, approvals" --> harness
    dev -- "gate, factory, approve" --> halvard
    harness -- "hook on every session start, prompt and tool call" --> halvard
    halvard -- "fingerprints, commits in the factory" --> repo
    halvard -- "starts" --> headless
    headless -- "hooks too, in factory runs" --> halvard
    halvard -- "reads and writes" --> home
    halvard -- "pushes, gh pr create --draft" --> github
    harness -- "runs in a pane of" --> herdr
```

Halvard never calls a model API itself. The harnesses do, for authors and reviewers alike. A headless review cannot write: Claude gets only read tools and Codex its read-only sandbox, and the runner refuses a receipt when the tree changed during the review.

## Source layout

Node runs the TypeScript directly; there is no build step.

| Path | Holds |
| --- | --- |
| `bin/hook.ts` | The hook entry. Each harness's hook config runs it with `claude` or `codex`. |
| `bin/halvard.ts` | The CLI: task-start, gate, review, task-done, team, factory, journal and the other commands. |
| `bin/approval-mcp.ts` | The stdio MCP server that shows Codex's approval form. |
| `src/types.ts` | Shared contracts. |
| `src/engine.ts` | The library surface a runner outside this repository imports; see [Runner contract](contract.md). |
| `src/cli.ts`, `src/plugin.ts` | The CLI grammar the runner and the hook share, and the plugin root. |
| `src/harness/` | One driver per harness: hook input and output, the headless command for a review or factory run, and transcript reading. `index.ts` lists the two. |
| `src/hook/` | `handle.ts` gathers facts and owns state; `guard.ts` turns facts into allow, ask or deny; `shell.ts` reads shell commands; `tools.ts` maps each tool call to an action; `approval.ts` holds approval requests and `approval-mcp.ts` Codex's approval form; `context.ts` writes the session-start context. |
| `src/project/` | `.halvard.json` and `personal.json` parsing, repository paths and the `~/.halvard` layout. |
| `src/workflow/` | Task files, the gate and its receipts, the review runner and the related files it sends, the done check, team settings and the run log. |
| `src/factory/` | The backlog, job store and locks, prompts, and the runner that plans, builds, reviews and ships each job. |
| `src/setup/` | `halvard-setup`, `halvard-bootstrap` and `doctor`. |
| `src/extras/` | Journal, history cleanup, retro and metrics. |
| `src/state.ts`, `src/events.ts` | Session state and receipts, and the run log. |
| `skills/` | The skills the agent reads. |
| `hooks/`, `.claude-plugin/`, `.codex-plugin/` | Plugin manifests and hook registrations. |
| `herdr-app/` | The Herdr layout and the mods behind "Summon the hall". |

Imports point down: harness drivers know only themselves and `src/types.ts`; `src/project` knows only itself, `src/types.ts` and `src/plugin.ts`; only entry points import `src/hook/handle.ts`; the hook never imports the factory or setup; only the factory and entry points import `src/factory`; and there are no import cycles. `tests/layers.test.ts` enforces these rules.

## One tool call

1. The harness runs `bin/hook.ts <harness>` with the call as JSON.
2. The driver turns it into a common shape, and `tools.ts` into an action: file edits, a shell command, a Halvard runner call or something unknown.
3. `handle.ts` gathers the facts: branch, plan mode, `HALVARD_READONLY`, `HALVARD_UNATTENDED`, the pane role and the runner kind.
4. `guard.ts` decides. The rules are listed in [configuration](configuration.md#the-guard).
5. The driver writes the answer. Claude Code shows its own dialog for an ask. Codex gets a denial that names an approval request, which the MCP form or `approve halvard <id>` answers.

## Receipts

The gate and the review each record a receipt for the exact tree they saw: a fingerprint of tracked and non-ignored files, modes, symlink targets, the index, HEAD and the branch. The done edit is allowed only when both match the current tree. Receipts live in session state under `~/.halvard`, where agents can read but not write.

## One factory job

The runner is plain code, started from your terminal; it refuses to run inside an agent session.

1. `plan`: a read-only headless agent writes `plan.md` in the job folder.
2. `approve`: you approve; the runner stores the plan's digest.
3. `build`: a fresh worktree on the task branch, setup commands, then an unattended headless agent with no push or cloud credentials.
4. The runner runs the gate itself, then the review by the other harness. A failure gets a fix pass while any are left; otherwise the job parks with the reason.
5. `ship`: the runner marks the task done, commits, pushes and opens a draft pull request.

Up to three jobs run at once, each holding its own lock. [Factory](factory.md) has the details.
