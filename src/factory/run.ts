import type { ReviewRecord } from '../types.ts';
import type { Stage } from '../harness/types.ts';
import type { Job } from './store.ts';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { driver } from '../harness/index.ts';
import { otherHarness } from '../project/config.ts';
import { loadProject } from '../project/project.ts';
import { pluginRoot } from '../plugin.ts';
import { sessionKey } from '../state.ts';
import { nested, planDigest, startTask } from '../workflow/tasks.ts';
import { agentStatus, buildPrompt, planPrompt } from './prompts.ts';
import { jobFile, recordEvent, saveJob, worktreePath } from './store.ts';

export interface Context {
  root: string;
  base: string;
  setup: string[][];
  timeouts: { plan: number; build: number };
  maxFixPasses: number;
  draft: boolean;
  say: (line: string) => void;
}

// A job that cannot go on: it waits for a person with this reason.
export class Parked extends Error {}

// The runner's own commands keep its credentials, unlike anything that runs agent code.
export function exec(command: string, args: string[], cwd: string, timeout = 120000) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed: ${(result.error?.message ?? result.stderr ?? result.stdout ?? '').trim().slice(-2000)}`,
    );
  }
  return result.stdout;
}

// Repository hooks are code an agent could have changed; the runner never runs them.
const git = (cwd: string, args: string[], timeout?: number) =>
  exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], cwd, timeout);

const hasOrigin = (root: string) =>
  spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, stdio: 'ignore' }).status === 0;

// The base a job starts from: the remote's branch after a fetch, or the local branch.
export function baseRef(root: string, branch: string) {
  if (!hasOrigin(root)) return branch;
  git(root, ['fetch', '--quiet', 'origin', branch], 300000);
  return `origin/${branch}`;
}

// Agents and repository code get no push or GitHub credentials; only the runner pushes.
const CREDENTIAL =
  /TOKEN|SECRET|PASSWORD|CREDENTIAL|_ACCESS_KEY|^AWS_|^NPM_CONFIG__?AUTH|^NODE_AUTH/i;
const MODEL_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_API_KEY',
]);

export function agentEnv(
  extra: Record<string, string> = {},
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (CREDENTIAL.test(key) && !MODEL_KEYS.has(key)) continue;
    if (
      ['SSH_AUTH_SOCK', 'GIT_ASKPASS', 'SSH_ASKPASS', 'HALVARD_REVIEW', 'HALVARD_ROLE'].includes(
        key,
      )
    )
      continue;
    env[key] = value;
  }
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'false',
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'remote.origin.pushurl',
    GIT_CONFIG_VALUE_1: 'no-push://factory-agent',
    ...extra,
  };
}

// Runs a child in its own process group, logs its output, and kills the group at the
// deadline. Resolves with the exit status and stdout.
export function runChild(
  argv: string[],
  {
    cwd,
    env,
    input = '',
    log,
    timeoutSeconds,
  }: { cwd: string; env: NodeJS.ProcessEnv; input?: string; log: string; timeoutSeconds: number },
) {
  writeFileSync(log, `$ ${argv.join(' ')}\n`, { flag: 'a', mode: 0o600 });
  return new Promise<{ status: number | null; stdout: string; timedOut: boolean }>((done) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let timedOut = false;
    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutSeconds * 1000);
    process.once('exit', kill);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk;
      writeFileSync(log, chunk, { flag: 'a' });
    });
    child.stderr.on('data', (chunk: Buffer) => writeFileSync(log, chunk, { flag: 'a' }));
    child.on('error', (err) => writeFileSync(log, `${err.message}\n`, { flag: 'a' }));
    child.on('close', (status) => {
      clearTimeout(timer);
      process.off('exit', kill);
      // Nothing an agent started may outlive its turn.
      kill();
      done({ status, stdout, timedOut });
    });
    child.stdin.end(input);
  });
}

// One headless agent run in a worktree. A plan run is read-only.
async function agent(ctx: Context, job: Job, stage: Stage, cwd: string, prompt: string) {
  const scratch = mkdtempSync(join(tmpdir(), 'halvard-factory-'));
  try {
    const output = join(scratch, 'last-message.txt');
    writeFileSync(output, '', { mode: 0o600 });
    const harness = driver(job.author);
    const result = await runChild(harness.agent.command({ stage, output, workspace: cwd }), {
      cwd,
      env: agentEnv({
        HALVARD_UNATTENDED: '1',
        ...(stage === 'plan' ? { HALVARD_READONLY: '1' } : {}),
      }),
      input: prompt,
      log: jobFile(ctx.root, job.id, `${stage}.log`),
      timeoutSeconds: ctx.timeouts[stage],
    });
    if (result.timedOut)
      throw new Parked(`the ${stage} run timed out after ${ctx.timeouts[stage]} s`);
    let parsed;
    try {
      parsed = harness.agent.result(result.stdout, output);
    } catch (err) {
      throw new Parked(`the ${stage} run's output did not read: ${(err as Error).message}`);
    }
    if (parsed.error || result.status !== 0) {
      throw new Parked(parsed.error ?? `the ${stage} run exited with ${result.status}`);
    }
    return parsed.text;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Halvard's own runner in a worktree, for the gate, the review and task-done.
const runner = (
  ctx: Context,
  job: Job,
  cwd: string,
  args: string[],
  log: string,
  timeoutSeconds = 3600,
) =>
  runChild([process.execPath, resolve(pluginRoot, 'bin/halvard.ts'), ...args], {
    cwd,
    env: agentEnv(),
    log: jobFile(ctx.root, job.id, log),
    timeoutSeconds,
  });

function fresh(ctx: Context, path: string) {
  if (existsSync(path)) {
    spawnSync('git', ['worktree', 'remove', '--force', path], { cwd: ctx.root, stdio: 'ignore' });
    rmSync(path, { recursive: true, force: true });
  }
  git(ctx.root, ['worktree', 'add', '--quiet', '--detach', path, ctx.base]);
}

export async function plan(ctx: Context, job: Job, brief: string) {
  const path = worktreePath(ctx.root, `${job.id}-plan`);
  job.stage = 'planning';
  job.parked = null;
  saveJob(ctx.root, job);
  try {
    fresh(ctx, path);
    const text = (await agent(ctx, job, 'plan', path, planPrompt(brief))).trim() + '\n';
    if (/^\s*STATUS:\s*BLOCKED\b/.test(text)) throw new Parked(agentStatus(text).reason);
    if (!/^## Acceptance criteria/m.test(text))
      throw new Parked('the plan has no Acceptance criteria section');
    writeFileSync(jobFile(ctx.root, job.id, 'plan.md'), text, { mode: 0o600 });
    job.plan = { digest: planDigest(text), approvedBy: null, at: null };
    job.stage = 'awaiting-approval';
    recordEvent(ctx.root, job.id, 'planned', { digest: job.plan.digest });
    ctx.say(
      `${job.id}: plan ready in ${jobFile(ctx.root, job.id, 'plan.md')}; approve it to build`,
    );
    return saveJob(ctx.root, job);
  } catch (err) {
    return park(ctx, job, err);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', path], { cwd: ctx.root, stdio: 'ignore' });
  }
}

export function approve(ctx: Context, job: Job, by: string) {
  if (job.stage !== 'awaiting-approval' || !job.plan) {
    throw new Error(`job ${job.id} has no plan waiting for approval (stage ${job.stage})`);
  }
  const text = readFileSync(jobFile(ctx.root, job.id, 'plan.md'), 'utf8');
  if (planDigest(text) !== job.plan.digest) {
    throw new Error('plan.md changed after the plan run; plan the job again');
  }
  job.plan = { digest: job.plan.digest, approvedBy: by, at: new Date().toISOString() };
  job.stage = 'approved';
  recordEvent(ctx.root, job.id, 'approved', { by });
  return saveJob(ctx.root, job);
}

// Build, gate, review and fix passes, then ship. Only an approved plan builds.
export async function build(ctx: Context, job: Job, brief: string) {
  if (!job.plan?.approvedBy) throw new Error(`job ${job.id} needs an approved plan first`);
  const planText = readFileSync(jobFile(ctx.root, job.id, 'plan.md'), 'utf8');
  if (planDigest(planText) !== job.plan.digest) throw new Error('plan.md changed after approval');
  const path = worktreePath(ctx.root, job.id);
  job.stage = 'building';
  job.parked = null;
  saveJob(ctx.root, job);
  try {
    fresh(ctx, path);
    // A retry starts again from the approved plan on a fresh branch.
    if (job.branch)
      spawnSync('git', ['branch', '-D', job.branch], { cwd: ctx.root, stdio: 'ignore' });
    const project = loadProject(path);
    const started = startTask(path, {
      id: job.id,
      title: job.title,
      author: job.author,
      brief,
      plan: planText,
      approvedBy: job.plan.approvedBy,
      base: 'HEAD',
    });
    job.branch = started.branch;
    saveJob(ctx.root, job);
    for (const step of ctx.setup) {
      const result = await runChild(step, {
        cwd: path,
        env: agentEnv(),
        log: jobFile(ctx.root, job.id, 'setup.log'),
        timeoutSeconds: 1800,
      });
      if (result.status !== 0)
        throw new Parked(`setup step ${step.join(' ')} failed; see setup.log`);
    }
    let note = '';
    let round = 0;
    for (let pass = 0; ; pass++) {
      const text = await agent(ctx, job, 'build', path, buildPrompt(started.task, note));
      const status = agentStatus(text);
      if (!status.ready) throw new Parked(`the agent is blocked: ${status.reason}`);
      const key = sessionKey(path, job.author, `factory-${job.id}-${randomUUID()}`);
      const gate = await runner(ctx, job, path, ['gate', key], 'gate.log');
      if (gate.status !== 0) {
        if (pass >= ctx.maxFixPasses)
          throw new Parked('the gate failed with no fix pass left; see gate.log');
        note = `This is fix pass ${pass + 1}. The runner's gate failed on your tree:\n\n${gate.stdout.slice(-4000)}`;
        continue;
      }
      round++;
      const review = await runner(
        ctx,
        job,
        path,
        [
          'review',
          started.task,
          '--author',
          job.author,
          '--round',
          String(round),
          '--gate-session',
          key,
        ],
        'review.log',
      );
      if (review.status !== 0 && review.status !== 2)
        throw new Parked('the review did not run; see review.log');
      const record = JSON.parse(review.stdout) as ReviewRecord;
      if (record.verdict !== 'pass') {
        if (round >= 2 || pass >= ctx.maxFixPasses)
          throw new Parked(`review round ${round} by ${record.reviewer} is blocked`);
        const summary = join(started.workspace, `${record.reviewer}-review-round${round}.md`);
        note = `This is fix pass ${pass + 1}. The independent review blocked the change. Fix every blocking finding with the narrowest change, record the fixes in the task notes, and rerun the gate:\n\n${readFileSync(summary, 'utf8')}`;
        continue;
      }
      // task-done checks the plan as the task file holds it, nested under its section.
      const taskPlan = planDigest(nested(planText));
      return await ship(
        ctx,
        job,
        path,
        started.task,
        key,
        record,
        project.config.workflow.baseBranch,
        taskPlan,
      );
    }
  } catch (err) {
    return park(ctx, job, err);
  }
}

async function ship(
  ctx: Context,
  job: Job,
  path: string,
  task: string,
  key: string,
  review: ReviewRecord,
  baseBranch: string,
  taskPlan: string,
) {
  const done = await runner(
    ctx,
    job,
    path,
    ['task-done', task, '--gate-session', key, '--plan', taskPlan],
    'ship.log',
    120,
  );
  if (done.status !== 0) throw new Parked('task-done refused; see ship.log');
  git(path, ['add', '--all']);
  git(path, ['commit', '--quiet', '-m', job.title, '-m', `Halvard factory job ${job.id}.`]);
  recordEvent(ctx.root, job.id, 'committed', { head: git(path, ['rev-parse', 'HEAD']).trim() });
  if (hasOrigin(ctx.root)) {
    git(path, ['push', '--quiet', '-u', 'origin', `HEAD:refs/heads/${job.branch}`], 300000);
    const body = jobFile(ctx.root, job.id, 'pr.md');
    writeFileSync(body, prBody(job, review), { mode: 0o600 });
    job.pr = exec(
      'gh',
      [
        'pr',
        'create',
        ...(ctx.draft ? ['--draft'] : []),
        '--base',
        baseBranch,
        '--head',
        job.branch!,
        '--title',
        job.title,
        '--body-file',
        body,
      ],
      path,
    ).trim();
    ctx.say(`${job.id}: pull request ${job.pr}`);
  } else {
    ctx.say(`${job.id}: committed on ${job.branch}; there is no origin to push to`);
  }
  job.stage = 'shipped';
  recordEvent(ctx.root, job.id, 'shipped', { pr: job.pr });
  saveJob(ctx.root, job);
  spawnSync('git', ['worktree', 'remove', '--force', path], { cwd: ctx.root, stdio: 'ignore' });
  return job;
}

function prBody(job: Job, review: ReviewRecord) {
  const findings = review.findings.length
    ? review.findings.map((f) => `- ${f.severity} at \`${f.location}\`: ${f.problem}`).join('\n')
    : '- None.';
  return [
    `Built by the Halvard factory from \`${job.spec}\`: author ${job.author}, reviewed by ${review.reviewer}${review.reviewer === job.author ? ` (fallback; ${otherHarness(job.author)} did not answer)` : ''}. Merging stays with you.`,
    '',
    `Plan approved by ${job.plan!.approvedBy} at ${job.plan!.at}. The task file in this branch holds it.`,
    '',
    `## Review round ${review.round}: ${review.verdict}`,
    '',
    findings,
    '',
  ].join('\n');
}

function park(ctx: Context, job: Job, err: unknown) {
  const reason = (err as Error).message;
  job.stage = 'parked';
  job.parked = { reason, at: new Date().toISOString() };
  recordEvent(ctx.root, job.id, 'parked', { reason });
  ctx.say(`${job.id}: parked: ${reason}`);
  return saveJob(ctx.root, job);
}
