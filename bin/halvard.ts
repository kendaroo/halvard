#!/usr/bin/env node
import { parseCommand } from '../src/cli.ts';
import { readFileSync } from 'node:fs';
import { approveFromTerminal } from '../src/hook/handle.ts';
import { runGate } from '../src/workflow/gate.ts';

const help = `halvard commands (<harness> is claude or codex):
  setup <repo>                     Print a read-only setup proposal as JSON
  setup-apply <repo> <proposal>     Apply a reviewed, current proposal
  bootstrap <repo>                 Print stack records and repo state as JSON
  bootstrap-apply <repo> <plan>     Apply a confirmed, current bootstrap plan
  task-start <id> <title> --author <harness> [--fix] [--small] [--team]
             [--ticket <key>] [--brief <file>] [--base <ref>] [--plan <file> --approved-by <name>]
  task-done <task-file> --gate-session <session-key> [--plan <digest>|none]
                                    Mark done when the session's gate and the review cover this tree
  task-resume <task-file>           Read portable task and current worktree
  task-handoff <task-file> --author <harness>
  review <task-file> --author <harness> --round <number> --gate-session <session-key>
                                    Independent review by the other harness, or a fresh
                                    read-only session of the author's when it does not answer
  review <task-file> --author <harness> --reviewer <harness> --round <number> --gate-session <session-key> --pane
                                    Record the reviewer pane's reviewer-verdict-round<N>.json
  doctor [--author <harness>]      Diagnose configuration and install drift
  metrics [--mode solo|team] [--since <days>] [--snapshot]
                                    Print numbers from the run log; --snapshot also saves them
  review-recover <task-file>       Recover a stopped review without erasing reports
  review-recover <task-file> --stopped-reviewer  Attest a stopped reviewer with missing PID
  review-status <task-file>         Show recorded independent reviews
  gate <session-key> [--json]      Run configured checks for this session
  version                          Print the version and the runner contract as JSON
  approve <session-key> <request>  Approve one guarded operation; run it in your own terminal
  factory <list|plan|approve|build|status> ...
                                    Plan and build backlog tasks in parallel; see docs/factory.md
  history-plan --harness claude,codex|all  Preview history and save a private plan
  history-digest --harness claude,codex|all  Print compact session digests
  history-clean <plan-file> --confirm DELETE  Delete reviewed entries, skipping changed ones
  retro-events <task-id>           Print a task's workspace files and workflow events
  journal-init [--adopt]           Create or clone the journal vault set in personal.json;
                                    --adopt uses an existing Git repository as the vault
  journal-ingest <task-id|task-file> [--adopt-retros]  Copy a task's notes, team files, run log and retros into the vault
  journal-scan                     List tickets whose notes changed since the vault copy; record a baseline
  journal-commit <message> [--baseline <id>] [--allow-secrets]
                                    Commit the vault, and push it when journal.push is true; with a baseline,
                                    only what changed since that scan
  team show                        Print this repository's Herdr team
  team panes                       Print the Herdr app terminal of each summoned role
  team summon --task <file>        Open the hall in this Herdr app or herdr pane; the new lead
                                    gets the task file as its first message
  team set --lead <harness> --dev <harness> --reviewer <harness>
           [--watch on|off] [--nudge on|off] [--approve reads-edits-gate|none]
                                    Save the team in .halvard.json
`;

const print = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');

try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') {
    process.stdout.write(help);
  } else if (command === 'factory') {
    // The factory has its own subcommand grammar.
    const { factoryCommand } = await import('../src/factory/command.ts');
    await factoryCommand(process.cwd(), args);
  } else {
    const { positional, flags } = parseCommand(command, args);
    switch (command) {
      case 'history-plan':
      case 'history-digest':
      case 'history-clean': {
        const { planClean, saveCleanPlan, digestHistory, applyClean, historyHarnesses } =
          await import('../src/extras/history.ts');
        if (command === 'history-clean') {
          print(applyClean(positional[0]!, flags.confirm as string));
        } else if (command === 'history-digest') {
          print(await digestHistory({ harnesses: historyHarnesses(flags.harness as string) }));
        } else {
          const plan = planClean({ harnesses: historyHarnesses(flags.harness as string) });
          print({ ...plan, planFile: saveCleanPlan(plan) });
        }
        break;
      }
      case 'gate':
        if (flags.json) {
          const result = await runGate(process.cwd(), positional[0]!, 'json');
          print(result);
          if (!result.passed) process.exitCode = 2;
        } else await runGate(process.cwd(), positional[0]!);
        break;
      case 'version': {
        const { CONTRACT, version } = await import('../src/engine.ts');
        print({ version: version(), contract: CONTRACT });
        break;
      }
      case 'approve':
        process.stdout.write(
          (await approveFromTerminal(process.cwd(), positional[0]!, positional[1]!)) + '\n',
        );
        break;
      case 'team': {
        const { setTeam, showTeam, summonTeam, teamPanes } =
          await import('../src/workflow/team.ts');
        if (positional[0] === 'show') print(showTeam(process.cwd()));
        else if (positional[0] === 'set') print(setTeam(process.cwd(), flags));
        else if (positional[0] === 'panes') print(teamPanes(process.cwd()));
        else if (positional[0] === 'summon') {
          if (typeof flags.task !== 'string') throw new Error('team summon needs --task <file>');
          print(await summonTeam(process.cwd(), flags.task));
        } else throw new Error('team takes show, set, panes or summon');
        break;
      }
      case 'retro-events': {
        const { retroEvents } = await import('../src/extras/retro.ts');
        print(await retroEvents(process.cwd(), positional[0]!));
        break;
      }
      case 'journal-init':
      case 'journal-ingest':
      case 'journal-scan':
      case 'journal-commit': {
        const { commitVault, ingestTask, initVault, scanJournal } =
          await import('../src/extras/journal.ts');
        if (command === 'journal-init') {
          print(initVault(undefined, process.cwd(), Boolean(flags.adopt)));
        } else if (command === 'journal-ingest')
          print(ingestTask(process.cwd(), positional[0]!, Boolean(flags['adopt-retros'])));
        else if (command === 'journal-scan') print(scanJournal());
        else
          print(
            commitVault(positional[0]!, process.cwd(), {
              ...(flags.baseline ? { baseline: flags.baseline as string } : {}),
              allowSecrets: Boolean(flags['allow-secrets']),
            }),
          );
        break;
      }
      case 'setup': {
        const { proposeSetup } = await import('../src/setup/setup.ts');
        print(proposeSetup(positional[0]!));
        break;
      }
      case 'setup-apply': {
        const { applySetup } = await import('../src/setup/setup.ts');
        print(applySetup(positional[0]!, positional[1]!));
        break;
      }
      case 'bootstrap': {
        const { bootstrapReport } = await import('../src/setup/bootstrap.ts');
        print(bootstrapReport(positional[0]!));
        break;
      }
      case 'bootstrap-apply': {
        const { applyBootstrap } = await import('../src/setup/bootstrap.ts');
        print(applyBootstrap(positional[0]!, positional[1]!));
        break;
      }
      case 'metrics': {
        const { saveMetrics, runMetrics } = await import('../src/extras/metrics.ts');
        const { loadProject } = await import('../src/project/project.ts');
        const mode = flags.mode as string | undefined;
        if (mode !== undefined && !['solo', 'team'].includes(mode)) {
          throw new Error('--mode takes solo or team');
        }
        const since = flags.since === undefined ? undefined : Number(flags.since);
        if (since !== undefined && !(Number.isFinite(since) && since > 0)) {
          throw new Error('--since takes a positive number of days');
        }
        const result = runMetrics(loadProject(process.cwd()).root, {
          ...(mode ? { mode: mode as 'solo' | 'team' } : {}),
          ...(since !== undefined ? { since } : {}),
        });
        print(flags.snapshot ? { ...result, snapshot: saveMetrics(result) } : result);
        break;
      }
      case 'doctor': {
        const { doctor } = await import('../src/setup/doctor.ts');
        const result = doctor(process.cwd(), flags.author as string);
        print(result);
        if (result.issues.length) process.exitCode = 1;
        break;
      }
      case 'task-start': {
        const { startTask } = await import('../src/workflow/tasks.ts');
        const text = (name: string) =>
          typeof flags[name] === 'string' ? readFileSync(flags[name], 'utf8') : undefined;
        print(
          startTask(process.cwd(), {
            id: positional[0]!,
            title: positional[1]!,
            author: flags.author as string,
            fix: flags.fix === true,
            small: flags.small === true,
            team: flags.team === true,
            ticket: flags.ticket as string | undefined,
            brief: text('brief'),
            base: flags.base as string | undefined,
            plan: text('plan'),
            approvedBy: flags['approved-by'] as string | undefined,
          }),
        );
        break;
      }
      case 'task-done': {
        const { completeTask } = await import('../src/workflow/complete.ts');
        // A runner passes the approved plan's digest it holds, or none for a task without one.
        const plan = flags.plan as string | undefined;
        if (plan !== undefined && plan !== 'none' && !/^[a-f0-9]{64}$/.test(plan)) {
          throw new Error('--plan takes a plan digest or none');
        }
        print(
          await completeTask(
            process.cwd(),
            positional[0]!,
            flags['gate-session'] as string,
            plan === undefined ? undefined : { plan: plan === 'none' ? null : plan },
          ),
        );
        break;
      }
      case 'task-resume': {
        const { resumeTask } = await import('../src/workflow/tasks.ts');
        print(resumeTask(process.cwd(), positional[0]!));
        break;
      }
      case 'task-handoff': {
        const { handoffTask } = await import('../src/workflow/tasks.ts');
        print(handoffTask(process.cwd(), positional[0]!, flags.author as string));
        break;
      }
      case 'review': {
        const { runReview } = await import('../src/workflow/review.ts');
        const result = await runReview(process.cwd(), positional[0]!, {
          ...flags,
          author: flags.author as string,
          reviewer: flags.reviewer as string | undefined,
          round: Number(flags.round),
          gateSession: flags['gate-session'] as string,
        });
        print(result);
        if (result.verdict !== 'pass') process.exitCode = 2;
        break;
      }
      case 'review-recover': {
        const { recoverReview } = await import('../src/workflow/review.ts');
        print(
          await recoverReview(process.cwd(), positional[0]!, {
            stoppedReviewer: flags['stopped-reviewer'] as boolean | undefined,
          }),
        );
        break;
      }
      case 'review-status': {
        const { loadProject } = await import('../src/project/project.ts');
        const { readTask } = await import('../src/workflow/tasks.ts');
        const { changedSince, recordedDigests, reviewDigests, reviewKey } =
          await import('../src/workflow/review.ts');
        const { withState } = await import('../src/state.ts');
        const project = loadProject(process.cwd());
        const task = readTask(project, positional[0]!);
        const status = await withState(project.root, reviewKey(task), (state) => ({
          first: state.first ?? null,
          second: state.second ?? null,
          history: state.history ?? [],
          extraReviews: state.extraReviews ?? [],
          additionalReviewAuthorization: state.additionalReviewAuthorization ?? null,
          running: state.running ?? null,
        }));
        // What a pane re-reviewer needs in its brief: the files changed since the last round.
        const latest = [status.first, status.second, ...status.extraReviews]
          .filter((record) => record !== null)
          .sort((a, b) => b.round - a.round)[0];
        const recorded = latest ? recordedDigests(latest) : null;
        print({
          ...status,
          changedSinceLastRound: recorded
            ? changedSince(recorded, reviewDigests(project, task))
            : null,
          // The scope a pane re-reviewer must hold the task to, as it stood at round 1.
          bindingScope: latest?.scope ?? null,
        });
        break;
      }
    }
  }
} catch (err) {
  process.stderr.write(`halvard: ${(err as Error).message}\n`);
  process.exitCode = 1;
}
