# Runner contract

A runner outside this repository, such as halvard-forge, drives Halvard through the CLI below and imports a few functions from `src/engine.ts`. This page is that contract. Everything else in `src/` may change in any release. A change to anything on this page bumps the contract number that `version` prints, and the changelog says what changed.

Run every command as `node <halvard>/bin/halvard.ts <command>` from the task's worktree. Node does not strip types under `node_modules`, so a runner keeps its Halvard checkout somewhere else, such as a Git submodule pinned to a release tag.

## Exit codes and errors

| Exit | Meaning |
| --- | --- |
| 0 | The command did what it says. Its result is JSON on stdout. |
| 1 | The command could not run or was refused. stdout is empty and stderr holds one line, `halvard: <reason>`. |
| 2 | `gate --json` ran but recorded no receipt, or `review` ran and its verdict is not `pass`. The result is still JSON on stdout. |

## Commands

**`version`** prints `{ "version": "0.3.0", "contract": 2 }`. Check `contract` before anything else and refuse to run on a number you were not written for.

**`task-start <id> <title> --author <harness> [--brief <file>] [--plan <file> --approved-by <name>] [--base <ref>]`** creates the task branch and task file and prints `{ branch, task, base, workspace }`: the branch name, the task file relative to the repository, the base commit and the task's workspace folder. The tree must be clean.

**`gate <session-key> --json`** runs the configured checks and prints `{ passed, reason, steps, tail, log }`. `steps` lists each check as `{ label, status, seconds, why }`, where status is `pass`, `fail` or `skip` (after a failure). `why` says how a failed step ended, such as `exit 3`, and is null otherwise; `seconds` is null for a skipped step. `tail` holds the last 40 lines of the failing step and `log` is the full output. `reason` is null exactly when `passed` is true, and otherwise one of `checks failed or timed out` (fix the code), `source tree changed during checks` or `overlapped a guarded mutation or unclassified tool` (both retryable: run the gate again). A pass records the gate receipt for that session key on the current tree. Make the key with `sessionKey(root, author, <unique run id>)`. Without `--json` the gate prints text for an agent and exits 1 on any failure.

**`review <task-file> --author <harness> --round <n> --gate-session <session-key>`** runs the independent review, by the other harness or, when it does not answer, a fresh read-only session of the author's (`reviewer` says which), and prints the review record: `verdict` (`pass` or `blocked`), `reviewer`, `round`, `tree`, `findings` (each with `severity`, `location` and `problem`) and the other fields of `ReviewRecord` in `src/types.ts`. The reviewer's summary is in `<workspace>/<reviewer>-review-round<n>.md`.

**`task-done <task-file> --gate-session <session-key> [--plan <digest>|none]`** marks the task done when the session's gate receipt and, if the project requires it, a passing review cover the current tree. It prints `{ task, tree, gate, final }`: the reviewed tree, the gate receipt and the tree with the status line changed, which is the tree to commit. A runner always passes `--plan`: the digest of the approved plan as the task file holds it (`planDigest(nested(plan))`), or `none` for a task without a plan, because the task file itself is agent-editable.

## Library

`src/engine.ts` exports the functions a runner needs in its own process:

| Export | For |
| --- | --- |
| `CONTRACT`, `version()` | The numbers `version` prints |
| `driver(harness)` | The headless `agent` command and result parser for `claude` or `codex` |
| `otherHarness(harness)` | The reviewer harness for an author |
| `loadProject(cwd)` | The repository root and its `.halvard.json` |
| `sessionKey(root, harness, id)` | A gate session key |
| `startTask`, `planDigest`, `nested` | Task creation in-process, and the plan digests `task-done` checks |
| `runnerHome()`, `makeDataDir()` | The folder for a runner's jobs and worktrees, which the guard keeps agents from writing |
| `pluginRoot` | This checkout, to build the `bin/halvard.ts` path |

Types: `Harness`, `Project`, `ReviewRecord`, `Stage`, `GateResult` and `GateStep`.

## Unattended runs

Set `HALVARD_UNATTENDED=1` in an agent's environment when nobody is watching: every ask becomes a denial and writes outside the worktree and task workspace are refused. Add `HALVARD_READONLY=1` for a planning run that must not write. Set `HALVARD_RUNNER` to the runner's own command name, such as `forge` (lowercase letters, digits and hyphens), and the guard denies the agent any shell command that runs it, so an agent cannot approve or build jobs itself. A name of another shape is ignored. Added in contract 2. The halvard plugin must be installed for the harness, because its hook enforces both.
