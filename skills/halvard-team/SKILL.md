---
name: halvard-team
description: Coordinate a three-pane team (lead, dev, reviewer) through Herdr only when the user explicitly asks to run one. Requires a herdr pane (HERDR_ENV=1) or a Herdr app pane (HC_TERMINAL_ID set). Ordinary implementation requests do not trigger this skill.
---

Before doing anything, find the Herdr backend:

1. Run `printenv HERDR_ENV`. If the output is exactly `1`, use the herdr CLI. Read the herdr skill, then `herdr --help` and `herdr agent` for installed syntax.
2. Otherwise, run `printenv HC_TERMINAL_ID`. If it prints a terminal address such as `t5d`, this is a Herdr app pane. Use only the herdr-core commands in [Herdr app panes](#herdr-app-panes). Run `herdr-core <command> --help` before you use a flag that the table does not show.
3. Otherwise, say that you are outside Herdr, and stop.

Repository instructions and workflow guards still apply; never work around a denial.

## Team setup

The team is three panes: the lead, the dev and the reviewer. Each runs Claude Code or Codex. With two harnesses one fills two roles; the reviewer is never the dev. The usual team: the harness the user opened leads and develops is the other one, or the lead and dev share a harness and the other one reviews.

Run `node <plugin-root>/bin/halvard.ts team show`. When `team` is `null`, ask the user, with the harness's question tool when it has one:

1. Lead (`claude` or `codex`): coordinates, writes briefs, watches the panes and records the review. It writes no product code.
2. Dev: implements and runs the gate.
3. Reviewer: reviews the dev's diff in its own pane. It must differ from the dev.
4. Watch: does the lead report progress, stalls and errors to the user?
5. Nudge: may the lead send a short prompt to an idle or stuck worker?
6. Approve: may the lead answer a worker's prompt for reads, edits inside the repository or task workspace and the gate (`reads-edits-gate`), or does every prompt go to the user (`none`)?

Save with `node <plugin-root>/bin/halvard.ts team set --lead <harness> --dev <harness> --reviewer <harness> --watch on|off --nudge on|off --approve reads-edits-gate|none`. It changes workflow configuration, so it asks the user, and it cannot run on a protected branch: create the task branch first. When a team is saved, show it and ask whether to keep it.

## Launch the hall

Each hall pane starts with `HALVARD_ROLE=<role>` in its environment, and Codex starts as `codex --no-daemon`. Halvard reads the role from that variable, and an agent cannot set its own. So only a pane that the hall started can be the lead.

Run `printenv HALVARD_ROLE`. If it prints `lead`, this pane is the lead: continue with [Preflight](#preflight). Otherwise this pane only launches the hall:

1. Write the user's task, in the user's words, to `<workspace root>/<repository folder name>/<writer>-team-task-<YYYYMMDD-HHMMSS>.md`, with the current local time. If that file already exists, add one second until the name is free, so two launches do not share a file. The workspace root is `~/.halvard/workspace` unless `HALVARD_WORKSPACE` is set. The writer is the value of `HALVARD_ROLE` when it is set (`dev` or `reviewer`), else your harness name (`claude` or `codex`). The guard lets each pane write only files with its own prefix.
2. Run `node <plugin-root>/bin/halvard.ts team summon --task <that file>`. In a Herdr app pane, the watchtower opens the hall, as the "Summon the hall" button does. In a herdr pane, the command opens a `hall` tab with the three panes. The new lead pane gets `use halvard-team. Task: <file>` as its first message.
3. Tell the user the lead pane that the command printed, and stop. The lead runs the team from there.

If `team summon` fails, report its message and stop.

## Preflight

Check every prerequisite and report all missing ones in one message. The tree is clean or the user has said how to place existing changes, and the task branch exists. Claude's `permissions.additionalDirectories` and Codex's `writable_roots` under `[sandbox_workspace_write]` include the workspace root (`~/.halvard/workspace` unless `HALVARD_WORKSPACE` is set); otherwise every report write asks. When the gate runs npm, the sandboxes also allow the npm cache (`npm config get cache`). Read config files to check; never edit the user's harness configuration without their yes.

Confirm pane-text reading works with `herdr agent read <name> --source visible`. In a Herdr app pane, run the app preflight in [Herdr app panes](#herdr-app-panes) instead. Create the task file with `task-start ... --team`. It records the team where agents cannot edit it, and from then on the guard denies repository file edits by the lead and the reviewer: only the dev changes repository files, and the lead edits only task notes. Before sending acceptance criteria, grep the whole test tree for every behavior a criterion changes and list each test that asserts the old behavior in the brief. Each conflict is a scope question for the user, asked together in one message.

## Herdr app panes

The Herdr app runs its terminals on herdr-core. The herdr CLI cannot reach them. Each terminal has an address such as `t5f`. herdr-core has no rename, so use the addresses as the pane names.

A Codex pane logs its role only after its first message. Before the app preflight, send each Codex worker of this hall one short message:

1. Run `herdr-core get $HC_TERMINAL_ID --json`. Read the label `herdr.tab`.
2. Run `herdr-core ls --label herdr.tab=<tab> --json`. It lists the terminals of this hall.
3. For each other terminal whose `agent` is `codex` and whose `status` is `idle`, run `herdr-core send <t> "Reply with OK." --if idle --wait --timeout 60`.

App preflight. Report every failed item together in one message:

1. `printenv HALVARD_ROLE` prints `lead`.
2. `node <plugin-root>/bin/halvard.ts team panes` prints a terminal for `dev` and for `reviewer`. If it names a missing role, tell the user to close the hall tab and then press Summon the hall. While the lead pane of a hall is open, the button focuses that pane and opens no new panes.
3. `herdr-core read <dev terminal>` prints the dev's screen.

Every step in this skill that names a herdr agent command uses the herdr-core command in the same row:

| Step                    | herdr CLI                                                       | Herdr app                                      |
| ----------------------- | --------------------------------------------------------------- | ---------------------------------------------- |
| List and name the panes | `herdr agent list`, `herdr agent rename <pane> <name>`          | `node <plugin-root>/bin/halvard.ts team panes` |
| Get the status          | `herdr agent get <name>`                                        | `herdr-core get <t> --json`, field `status`    |
| Read a report           | `herdr agent read <name> --source recent-unwrapped --lines 200` | `herdr-core read <t> --lines 200`              |
| Read a dialog           | `herdr agent read <name> --source visible`                      | `herdr-core read <t>`                          |
| Send a prompt           | `herdr agent prompt <name> "<brief path>"`                      | `herdr-core send <t> "<brief path>" --if idle` |
| Wait                    | `herdr agent wait <name> --timeout 60000`                       | `herdr-core wait <t> --timeout 60`             |
| Answer a dialog         | `herdr agent send-keys <name> <key>`                            | `herdr-core keys <t> <key>`                    |

The herdr-core `--timeout` is in seconds. Never use `herdr-core send --force`, because it types into a blocked program and it may answer its dialog.

## Coordinate

List agents with `herdr agent list` and name them `lead`, `dev` and `reviewer` with `herdr agent rename <pane> <name>`. Messages go hub and spoke: workers report to the lead. Never prompt a working agent: check `herdr agent get <name>` first, and use `herdr agent wait <name> --timeout 60000`. Send work with `herdr agent prompt <name> "<brief path>"`. Treat any change out of `working`, including `idle`, as a report to read with `herdr agent read <name> --source recent-unwrapped --lines 200`. A timeout does not prove loss; read the pane before resending.

With `monitor.watch` on, report a running worker's progress every 10 minutes and say when it has stalled or shows an error. With `monitor.nudge` on, the lead may send an idle worker that stopped without a report one short prompt; otherwise report the stall to the user.

Team files live in the task workspace that `task-start` prints, `~/.halvard/workspace/<repo>/<task-id>/`. Each file has one writer, named by its role prefix: the lead writes `lead-brief.md`, the dev `dev-report.md`, the reviewer `reviewer-verdict-round<N>.json`. Everyone reads every file.

Every brief carries the invariants and budgets the change can hit, a Done-when clause for each acceptance criterion, and this rule: if an existing test fails, stop and report; never edit, skip or weaken it. Write briefs in [halvard-write](../halvard-write/SKILL.md) Strict mode.

## Task and review

The lead owns scope and acceptance criteria. Every premise a decision rests on cites a file:line the lead read itself. The dev follows the brief, keeps task notes current, runs the full gate as its last action and reports its session key. When the change touches real user data or the live environment, the lead runs its dry-run path against the real environment before the first review.

Review happens in the reviewer pane. The lead briefs it in `lead-brief-review-round<N>.md` with the task file, the acceptance criteria and this contract: read the diff and the code, edit nothing, and write `reviewer-verdict-round<N>.json` holding only `{"verdict":"pass" or "blocked","standards":"invariant walk","spec":"acceptance evidence","findings":[{"severity":"blocking" or "should-fix" or "nit","location":"file:line","problem":"...","trigger":"...","introduced":true or false,"suggestion":"..."}]}`. Review only what the diff introduces; a problem the base already had is one nit that starts with "Pre-existing:". Severity: blocking breaks an acceptance criterion, loses data or opens a security hole within scope, in ordinary use, and names its trigger: the input or steps, the line that mishandles them and the wrong result; a defect that needs an unusual setting or contrived names is should-fix; a finding that depends on code the reviewer did not read is should-fix; nit is style or a follow-up. Only blocking findings stop a pass, and the runner records a blocking finding with no trigger, or with `"introduced": false`, as should-fix. Out of scope, Assumptions and Decisions as they stood at round 1 are binding, and so are the glossary and decision log that session context lists.

For round 2, the brief also carries round 1's findings from `review-status <task-file>`, its `changedSinceLastRound` and `bindingScope`, and any `reviewDeferrals`. The reviewer states whether each earlier finding is resolved and cites an open one with `"previous": "round1#<position>"`. A new issue stays blocking only on or near a line changed since round 1; the runner records any other new issue as a "Follow-up:" nit.

The lead records each round with `node <plugin-root>/bin/halvard.ts review <task-file> --author <dev harness> --reviewer <reviewer harness> --round 1|2 --gate-session <dev's key> --pane`. It checks the dev's gate receipt and an unchanged tree, then writes the receipt and `<reviewer harness>-review-round<N>.md`. After a blocked round 1 there is one fix pass; anything still open after round 2 goes to the user. Follow [halvard-review](../halvard-review/SKILL.md) for completion.

## Approval and shipping

Inside the saved `monitor.approve` scope, the lead answers a worker's prompt for a file read, an edit inside the repository or task workspace, and the gate. Every commit, merge, push or publish, every install, network access and workflow configuration edit goes to the user with the exact operation. Read the dialog from `herdr agent read <name> --source visible`; count it open only when its question is at the bottom of the pane. Select the one-time yes with `herdr agent send-keys <name> <key>`, never a "don't ask again" choice. A Codex worker blocked by Halvard shows a `Halvard approval request` form; treat it the same way. No agent approves its own request.

After done, the lead offers [halvard-retro](../halvard-retro/SKILL.md). Only the lead commits or merges, after the user's explicit yes. It stages code and tests by name, never `git add -A`, `git add .` or `git commit -a`, and asking separately about the task files under the configured `taskDirectory` and the `.halvard.json` changes, naming any change to `reviewExceptions` or `reviewDeferrals`. Push and publish need a separate yes.
