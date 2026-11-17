#!/usr/bin/env node
import { parseCommand } from '../core/cli.ts';
import { readFileSync } from 'node:fs';
import { approveFromTerminal } from '../core/runtime.ts';
import { runGate } from '../core/workflow/gate.ts';

const help = `halvard commands — protected development with independent verification
<harness>: pi, claude, codex, grok or cursor

Start and inspect
  doctor [--author <harness>] [--human]  Readiness, CLI discovery and exact runner path
  status [--json] [--gate-session <key>] Current task, responsible actor, blocker and next action
  task-start <id> <title> --author <harness> [--fix] [--small] [--team]
             [--brief <file>] [--base <ref>] [--plan <file> --approved-by <name>]
  task-resume <task-file>              Inspect an existing task; preserve dirty work
  task-handoff <task-file> --author <harness>

Verify and complete
  gate <session-key>                   Run the full configured checks
  review-prepare <task-file> --author <harness> --reviewer <harness>
             --round <n> --gate-session <key>  Bind a Team pane review before briefing it
  review <task-file> --author <harness> --reviewer <provider> --round <n>
             --gate-session <key> [--pane]  Record an independent review
  task-done <task-file> --gate-session <key> [--plan <digest>|none]
                                      Status-only completion; shipping still needs approval
  review-status <task-file>            Read recorded rounds and evidence

Recover and approve
  review-recover <task-file> [--stopped-reviewer]
  approve <session-key> <request> [--session-push]  One operation or scoped session pushes; user terminal only
  suggest-reads                       Propose readCommands from logged denials; never applies them
  retro-events <task-id>               Read task workflow evidence

Configure
  setup <repo>                        Read-only configuration proposal
  setup-apply <repo> <proposal>        Apply a reviewed, current proposal
  bootstrap <repo>                    Read stack records and repository state
  bootstrap-apply <repo> <plan>        Apply a confirmed stack plan
  team show
  team set --lead <harness> --dev <harness> --reviewer <harness>
           [--investigator <harness>|none] [--watch on|off] [--nudge on|off]
           [--approve reads-edits-gate|none]
  install-plan <repo> [--repair]       Preview project installation
  install <repo> [--repair]            Preserve settings and install project adapters
  install-user [--repair] [--apply]    Preview or apply personal installation
  migrate [--apply]                    Preview or move data; user terminal only

Measure and maintain
  metrics [--mode solo|team|factory] [--since <days>] [--snapshot]
  history-plan --harness claude,pi,codex|all
  history-digest --harness claude,pi,codex|all
  history-clean <plan-file> --confirm DELETE

Factory — user terminal only
  factory help                         Plan, approve, build, ship, inspect and recover

First task: doctor --human, then use the halvard skill in your agent.
Solo is the default; Team adds Herdr coordination; Factory needs separate setup.
`;

const print = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');

try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === 'help') {
    process.stdout.write(help);
  } else if (command === 'factory') {
    // The factory has its own subcommand grammar.
    const { factoryCommand } = await import('../core/factory/command.ts');
    await factoryCommand(process.cwd(), args);
  } else {
    const { positional, flags } = parseCommand(command, args);
    switch (command) {
      case 'history-plan':
      case 'history-digest':
      case 'history-clean': {
        const { planClean, saveCleanPlan, digestHistory, applyClean, historyHarnesses } =
          await import('../core/workflow/clean-history.ts');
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
        await runGate(process.cwd(), positional[0]!);
        break;
      case 'approve':
        process.stdout.write(
          (await approveFromTerminal(
            process.cwd(),
            positional[0]!,
            positional[1]!,
            Boolean(flags['session-push']),
          )) + '\n',
        );
        break;
      case 'suggest-reads': {
        const { suggestReads } = await import('../core/workflow/suggest-reads.ts');
        print(suggestReads(process.cwd()));
        break;
      }
      case 'team': {
        const { setTeam, showTeam } = await import('../core/workflow/team.ts');
        if (positional[0] === 'show') print(showTeam(process.cwd()));
        else if (positional[0] === 'set') print(setTeam(process.cwd(), flags));
        else throw new Error('team takes show or set');
        break;
      }
      case 'retro-events': {
        const { retroEvents } = await import('../core/workflow/retro.ts');
        print(await retroEvents(process.cwd(), positional[0]!));
        break;
      }
      case 'install':
      case 'install-plan': {
        const { install, installPlan } = await import('../core/install/install.ts');
        if (command === 'install-plan') {
          print(installPlan(positional[0]!, flags));
        } else {
          install(positional[0]!, flags);
        }
        break;
      }
      case 'install-user': {
        const { personalInstallPlan, installPersonal } =
          await import('../core/install/personal.ts');
        const options = { repair: flags.repair as boolean | undefined };
        print(
          flags.apply
            ? installPersonal(undefined, undefined, options)
            : personalInstallPlan(undefined, undefined, options),
        );
        break;
      }
      case 'setup': {
        const { proposeSetup } = await import('../core/setup/setup.ts');
        print(proposeSetup(positional[0]!));
        break;
      }
      case 'setup-apply': {
        const { applySetup } = await import('../core/setup/setup.ts');
        print(applySetup(positional[0]!, positional[1]!));
        break;
      }
      case 'bootstrap': {
        const { bootstrapReport } = await import('../core/setup/bootstrap.ts');
        print(bootstrapReport(positional[0]!));
        break;
      }
      case 'bootstrap-apply': {
        const { applyBootstrap } = await import('../core/setup/bootstrap.ts');
        print(applyBootstrap(positional[0]!, positional[1]!));
        break;
      }
      case 'metrics': {
        const { saveMetrics, runMetrics } = await import('../core/metrics.ts');
        const { loadProject } = await import('../core/project.ts');
        const mode = flags.mode as string | undefined;
        if (mode !== undefined && !['solo', 'team', 'factory'].includes(mode)) {
          throw new Error('--mode takes solo, team or factory');
        }
        const since = flags.since === undefined ? undefined : Number(flags.since);
        if (since !== undefined && !(Number.isFinite(since) && since > 0)) {
          throw new Error('--since takes a positive number of days');
        }
        const root = loadProject(process.cwd()).root;
        const result = runMetrics(root, {
          ...(mode ? { mode: mode as 'solo' | 'team' | 'factory' } : {}),
          ...(since !== undefined ? { since } : {}),
        });
        // The factory's own numbers, when it has worked this repository; reading them must
        // not create its folder, and a same-named repository's folder is not this one's.
        if (mode === undefined || mode === 'factory') {
          const { factoryHome } = await import('../core/config/paths.ts');
          const { basename, join } = await import('node:path');
          const { existsSync } = await import('node:fs');
          if (existsSync(join(factoryHome(), basename(root), 'jobs'))) {
            const { metrics } = await import('../core/factory/board.ts');
            try {
              result.factory = metrics(root);
            } catch {}
          }
        }
        print(flags.snapshot ? { ...result, snapshot: saveMetrics(result) } : result);
        break;
      }
      case 'migrate': {
        const { migrate } = await import('../core/setup/migrate.ts');
        print(migrate(undefined, Boolean(flags.apply)));
        break;
      }
      case 'doctor': {
        const { doctor, formatDoctor } = await import('../core/setup/doctor.ts');
        const result = doctor(process.cwd(), flags.author as string);
        if (flags.human) process.stdout.write(formatDoctor(result));
        else print(result);
        if (result.issues.length) process.exitCode = 1;
        break;
      }
      case 'status': {
        const { workflowStatus, formatStatus } = await import('../core/workflow/inspect.ts');
        const result = workflowStatus(
          process.cwd(),
          typeof flags['gate-session'] === 'string' ? { gateSession: flags['gate-session'] } : {},
        );
        if (flags.json) print(result);
        else process.stdout.write(formatStatus(result));
        break;
      }
      case 'task-start': {
        const { startTask } = await import('../core/workflow/tasks.ts');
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
            brief: text('brief'),
            base: flags.base as string | undefined,
            plan: text('plan'),
            approvedBy: flags['approved-by'] as string | undefined,
          }),
        );
        break;
      }
      case 'task-done': {
        const { completeTask } = await import('../core/workflow/complete.ts');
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
        const { resumeTask } = await import('../core/workflow/tasks.ts');
        print(resumeTask(process.cwd(), positional[0]!));
        break;
      }
      case 'task-handoff': {
        const { handoffTask } = await import('../core/workflow/tasks.ts');
        print(handoffTask(process.cwd(), positional[0]!, flags.author as string));
        break;
      }
      case 'review': {
        const { runReview } = await import('../core/workflow/review.ts');
        const result = await runReview(process.cwd(), positional[0]!, {
          ...flags,
          author: flags.author as string,
          reviewer: flags.reviewer as string,
          round: Number(flags.round),
          gateSession: flags['gate-session'] as string,
        });
        print(result);
        if (result.verdict !== 'pass') process.exitCode = 2;
        break;
      }
      case 'review-prepare': {
        const { preparePaneReview } = await import('../core/workflow/review.ts');
        print(
          await preparePaneReview(process.cwd(), positional[0]!, {
            author: flags.author as string,
            reviewer: flags.reviewer as string,
            round: Number(flags.round),
            gateSession: flags['gate-session'] as string,
          }),
        );
        break;
      }
      case 'review-recover': {
        const { recoverReview } = await import('../core/workflow/review.ts');
        print(
          await recoverReview(process.cwd(), positional[0]!, {
            stoppedReviewer: flags['stopped-reviewer'] as boolean | undefined,
          }),
        );
        break;
      }
      case 'review-status': {
        const { loadProject } = await import('../core/project.ts');
        const { readTask } = await import('../core/workflow/tasks.ts');
        const { reviewKey } = await import('../core/workflow/review.ts');
        const { withState } = await import('../core/state.ts');
        const project = loadProject(process.cwd());
        const task = readTask(project, positional[0]!);
        print(
          await withState(project.root, reviewKey(task), (state) => ({
            first: state.first ?? null,
            second: state.second ?? null,
            history: state.history ?? [],
            extraReviews: state.extraReviews ?? [],
            additionalReviewAuthorization: state.additionalReviewAuthorization ?? null,
            running: state.running ?? null,
          })),
        );
        break;
      }
    }
  }
} catch (err) {
  process.stderr.write(`halvard: ${(err as Error).message}\n`);
  process.exitCode = 1;
}
