import type { Job } from './store.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { options } from '../cli.ts';
import { loadProject } from '../project/project.ts';
import { factoryConfig } from '../project/config.ts';
import { ID, jobFile, listJobs, loadJob, lockJob, saveJob } from './store.ts';
import { approve, baseRef, build, plan, type Context } from './run.ts';

const usage = `halvard factory, run from the repository's main checkout in your own terminal:
  factory list                List backlog tasks and their stage
  factory plan [<id>...]      Plan backlog tasks that have no plan yet, or the named ones
  factory approve <id> [--by <name>]
                              Approve a task's plan after reading it
  factory build [<id>...]     Build every approved task, or the named ones, and open draft PRs
  factory status [<id>]       Print a job, or all jobs

A backlog task is a Markdown file in the backlog folder (factory.backlog, default backlog/):
its name is the task id and its first "# " heading the title. Builds run in parallel, up to
factory.parallel at once, each in its own worktree.
`;

interface Spec {
  id: string;
  title: string;
  file: string;
  brief: string;
}

// The backlog: one Markdown file per task.
export function backlog(root: string, folder: string): Spec[] {
  const dir = join(root, folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md') && name.toLowerCase() !== 'readme.md')
    .flatMap((name) => {
      const id = basename(name, '.md');
      const path = join(dir, name);
      if (!ID.test(id) || id.length > 64 || !statSync(path).isFile()) return [];
      const brief = readFileSync(path, 'utf8');
      const title = brief.match(/^# (.+)$/m)?.[1]?.trim() ?? id;
      return [{ id, title, file: `${folder}/${name}`, brief }];
    });
}

// Runs work on several jobs at once, at most `limit` at a time.
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<unknown>) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  });
  await Promise.all(workers);
}

// A job's lock is held for the whole run, so a second runner cannot take the same job.
async function locked(ctx: Context, job: Job, work: () => Promise<Job>) {
  const unlock = lockJob(ctx.root, job.id);
  try {
    return await work();
  } finally {
    unlock();
  }
}

export async function factoryCommand(cwd: string, args: string[]) {
  const [verb, ...rest] = args;
  if (!verb || verb === 'help' || verb === '--help') {
    process.stdout.write(usage);
    return;
  }
  if (
    process.env.HALVARD_UNATTENDED === '1' ||
    process.env.CLAUDECODE ||
    process.env.CODEX_SANDBOX
  ) {
    throw new Error('the factory runs only from your own terminal');
  }
  const { positional, flags } = options(rest, verb === 'approve' ? ['by'] : []);
  const project = loadProject(cwd);
  const config = factoryConfig(project.config.factory ?? {});
  const { root } = project;
  const ctx: Context = {
    root,
    base: '',
    setup: config.setup,
    timeouts: config.timeouts,
    maxFixPasses: config.maxFixPasses,
    draft: config.draft,
    say: (line) => process.stderr.write(`factory: ${line}\n`),
  };
  const specs = backlog(root, config.backlog);
  const spec = (id: string) => {
    const found = specs.find((entry) => entry.id === id);
    if (!found) throw new Error(`no backlog task ${id} in ${config.backlog}/`);
    return found;
  };
  // A job record for a backlog task, created on first use.
  const job = (entry: Spec): Job =>
    loadJob(root, entry.id) ?? {
      id: entry.id,
      title: entry.title,
      spec: entry.file,
      author: config.author,
      stage: 'new',
      plan: null,
      branch: null,
      pr: null,
      parked: null,
      updatedAt: new Date().toISOString(),
    };
  const print = (value: unknown) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');

  if (verb === 'list') {
    print(specs.map((entry) => ({ id: entry.id, title: entry.title, stage: job(entry).stage })));
    return;
  }
  if (verb === 'status') {
    print(positional[0] ? loadJob(root, positional[0]) : listJobs(root));
    return;
  }
  if (verb === 'approve') {
    if (positional.length !== 1) throw new Error('factory approve takes one task id');
    const found = loadJob(root, positional[0]!);
    if (!found) throw new Error(`no job ${positional[0]}; plan it first`);
    const by =
      typeof flags.by === 'string'
        ? flags.by
        : spawnSync('git', ['config', 'user.name'], {
            cwd: root,
            encoding: 'utf8',
          }).stdout.trim() || 'unknown';
    print(approve(ctx, found, by));
    return;
  }
  if (verb !== 'plan' && verb !== 'build')
    throw new Error(`unknown factory command: ${verb}\n${usage}`);

  ctx.base = baseRef(root, project.config.workflow.baseBranch);
  const named = positional.map(spec);
  if (verb === 'plan') {
    // A named task plans again; otherwise only tasks without a plan.
    const chosen = named.length
      ? named
      : specs.filter(
          (entry) => ['new', 'parked'].includes(job(entry).stage) && !job(entry).plan?.approvedBy,
        );
    if (!chosen.length) ctx.say('nothing to plan');
    const results: Job[] = [];
    await pool(chosen, config.parallel, async (entry) => {
      const current = job(entry);
      saveJob(root, current);
      results.push(await locked(ctx, current, () => plan(ctx, current, entry.brief)));
    });
    print(
      results.map(({ id, stage, parked }) => ({
        id,
        stage,
        plan: jobFile(root, id, 'plan.md'),
        parked,
      })),
    );
  } else {
    const chosen = (named.length ? named : specs).filter((entry) => {
      const current = job(entry);
      return current.plan?.approvedBy && ['approved', 'parked'].includes(current.stage);
    });
    if (!chosen.length) ctx.say('nothing approved to build; run factory approve <id> first');
    const results: Job[] = [];
    await pool(chosen, config.parallel, async (entry) => {
      const current = job(entry);
      results.push(await locked(ctx, current, () => build(ctx, current, entry.brief)));
    });
    print(results.map(({ id, stage, pr, branch, parked }) => ({ id, stage, pr, branch, parked })));
    if (results.some((result) => result.stage === 'parked')) process.exitCode = 3;
  }
}
