# Troubleshooting

Start with `doctor --author <author>` from the project root, using the runner path printed at session start. Doctor checks configuration and names who reviews on this machine. It cannot tell whether a harness is logged in or whether hooks are running.

## No Halvard context or guards

Install the plugin with the commands in [install](install.md), restart the harness and approve hook trust. A working install shows "Halvard is active" in the startup context.

Codex loads the hooks named in `.codex-plugin/plugin.json`. Do not add a root `plugin.json`: it shadows those hooks. References: [OpenAI plugin packaging](https://developers.openai.com/plugins/build/plugins), [Claude plugin reference](https://code.claude.com/docs/en/plugins-reference).

"halvard hook is missing" means the plugin was updated or removed while the session was open. Restart the harness.

"halvard hook could not run" on every tool call, with `ERR_UNKNOWN_FILE_EXTENSION` from `node`, means the harness found a Node older than 22.18, which cannot run TypeScript. Check `node --version` in the environment the harness starts from.

"Worktree too large to verify within the hook time budget" means fingerprinting tracked and non-ignored files took over 40 seconds. Ignore large or generated files, or move them out of the repository.

## A command is denied on main or in plan mode

A protected branch refuses file edits and obvious shell writes, and plan mode refuses every change. Start a feature or fix branch with `task-start`, or exit plan mode. See [the guard](configuration.md#the-guard).

A shipping command on `main` is denied when it is chained, piped or uses a variable. Run it alone and plain, with literal names; it then asks for your approval.

## Approval does not take

Only commit, merge, push, publish and edits to protected workflow files ask. Claude Code uses its own dialog. Codex shows Halvard's approval form when the agent calls `halvard_request_approval`, or accepts `approve halvard <request-id>` as a chat message. Approve a request within ten minutes of its issue, and retry within ten minutes of the approval. The retry must be the same operation in the same session on the same tree; anything else needs a new request.

If Codex does not show the approval form, check that the Halvard plugin's MCP server is enabled (`/mcp` lists `halvard`), that `approval_policy` is `on-request` or `untrusted`, and that no automatic approval reviewer is configured. In Full Access, Codex shows the form only when its app supports standard form input; otherwise the tool falls back to the text approval.

## The gate passed but completion is blocked

Run the exact gate command from the session context, with no file changes running alongside it. Finish task notes before the final gate, because editing the task file afterwards invalidates the receipt. With review required, a passing recorded round on the final tree is enough for the status-only edit that marks the task done.

The fingerprint covers tracked and non-ignored files, file modes, symlink targets, the index, HEAD, the branch, personal settings and initialized nested Git checkouts. Ignored files and anything reached only through a symlink are not covered, so keep check inputs out of them.

## The review fell back to the author's harness

The other harness did not answer `--version`, so a fresh, tool-less session of the author reviewed. Install and log in to the other harness for a cross-harness review. A re-review keeps the first round's reviewer, so start a new task cycle with `task-handoff` only if you need to change it.

## A review stopped but still says it is running

Check `review-status`, and stop the coordinator and reviewer in the harness that started them. Then run:

```sh
node <installed-runner> review-recover docs/tasks/task.md
```

Recovery checks that the recorded processes are gone, keeps reports and verdicts, and clears the interrupted run. It kills nothing and grants no pass. Rerun the gate and retry the round.

If the launch record has a coordinator PID but no reviewer PID, first confirm by hand that the reviewer and its process group are gone, then run `review-recover <task-file> --stopped-reviewer`. Do not delete private review state or hand off the task to escape failed rounds.

## A factory job parked

`factory status <id>` prints the reason. The step's log is in `~/.halvard/factory/<repo>/jobs/<id>/`. Fix the brief or the environment, then run `factory build <id>` again; it starts from a fresh worktree. A plan that parked is planned again with `factory plan <id>`.
