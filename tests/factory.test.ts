import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { factoryConfig } from '../src/project/config.ts';
import { backlog } from '../src/factory/command.ts';
import { agentStatus } from '../src/factory/prompts.ts';
import { agentEnv, approve, build, plan, type Context } from '../src/factory/run.ts';
import { jobFile, loadJob, lockJob, saveJob, type Job } from '../src/factory/store.ts';
import { pluginRoot } from '../src/plugin.ts';

function repo(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'factory-repo-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Factory Test');
  git('config', 'user.email', 'factory@example.invalid');
  writeFileSync(
    join(root, '.halvard.json'),
    JSON.stringify({ version: 1, gate: [process.execPath, '-e', 'process.exit(0)'] }),
  );
  mkdirSync(join(root, 'backlog'));
  writeFileSync(join(root, 'backlog/hello.md'), '# Say hello\n\nAdd hello.txt.\n');
  writeFileSync(join(root, 'backlog/README.md'), 'Not a task.\n');
  writeFileSync(join(root, 'backlog/Bad_Name.md'), '# Ignored\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  return root;
}

// Stand-ins for the harness CLIs. Claude plans, builds and, with codex missing, reviews
// as the fallback; each answer comes from the flags the driver passes.
function agents(t: TestContext, { plan = 'good', build = 'ready' } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-agents-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = process.env.PATH;
  process.env.PATH = `${dir}:${previous}`;
  t.after(() => {
    process.env.PATH = previous;
  });
  const planText =
    plan === 'blocked'
      ? 'STATUS: BLOCKED: the brief contradicts itself'
      : '## Acceptance criteria\n\n1. hello.txt exists.\n\n## Plan\n\n1. Write hello.txt.\n';
  writeFileSync(
    join(dir, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
const args = process.argv.slice(2);
if (args.includes('--version')) process.exit(0);
let input = '';
process.stdin.on('data', (b) => (input += b));
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(join(dir, 'calls.log'))}, JSON.stringify({ args, env: { unattended: process.env.HALVARD_UNATTENDED, readonly: process.env.HALVARD_READONLY, token: process.env.GH_TOKEN } }) + '\\n');
  let result;
  if (args.includes('--tools')) {
    result = JSON.stringify({ verdict: 'pass', standards: 'Walked the rules.', spec: 'hello.txt exists.', findings: [] });
  } else if (args.includes('Read,Grep,Glob')) {
    result = ${JSON.stringify(planText)};
  } else {
    fs.writeFileSync('hello.txt', 'hello\\n');
    result = ${JSON.stringify(build === 'ready' ? 'Done.\nSTATUS: READY' : 'STATUS: BLOCKED: needs a product decision')};
  }
  process.stdout.write(JSON.stringify({ result, is_error: false }));
});
`,
  );
  writeFileSync(join(dir, 'codex'), '#!/bin/sh\nexit 127\n');
  chmodSync(join(dir, 'claude'), 0o755);
  chmodSync(join(dir, 'codex'), 0o755);
  return () =>
    readFileSync(join(dir, 'calls.log'), 'utf8')
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            args: string[];
            env: Record<string, string | undefined>;
          },
      );
}

function context(root: string): Context {
  return {
    root,
    base: 'main',
    setup: [],
    timeouts: { plan: 60, build: 60 },
    maxFixPasses: 1,
    draft: true,
    say: () => {},
  };
}

const newJob = (id = 'hello'): Job => ({
  id,
  title: 'Say hello',
  spec: `backlog/${id}.md`,
  author: 'claude',
  stage: 'new',
  plan: null,
  branch: null,
  pr: null,
  parked: null,
  updatedAt: new Date().toISOString(),
});

test('factory settings have defaults and refuse unknown or out-of-range values', () => {
  assert.deepEqual(factoryConfig({}), {
    backlog: 'backlog',
    author: 'claude',
    setup: [],
    parallel: 3,
    timeouts: { plan: 900, build: 2700 },
    maxFixPasses: 2,
    draft: true,
  });
  // An earlier factory block still loads; its old keys change nothing.
  assert.deepEqual(
    factoryConfig({
      author: 'codex',
      reviewers: ['claude'],
      budgetUsd: 5,
      monthlyUsd: 50,
      riskPaths: ['package.json'],
    }),
    { ...factoryConfig({}), author: 'codex' },
  );
  for (const [input, error] of [
    [{ parallel: 4 }, /parallel must be 1 to 3/],
    [{ parallel: 0 }, /parallel must be 1 to 3/],
    [{ author: 'pi' }, /author must be/],
    [{ backlog: '../tasks' }, /relative directory/],
    [{ backlog: '/tmp' }, /relative directory/],
    [{ maxFixPasses: 4 }, /maxFixPasses/],
    [{ timeouts: { review: 60 } }, /plan and build/],
    [{ draft: 'yes' }, /draft/],
    [{ budget: 5 }, /unknown factory option: budget/],
  ] as const) {
    assert.throws(() => factoryConfig(input), error);
  }
});

test('the backlog is one Markdown file per task, named by a slug', (t) => {
  const root = repo(t);
  assert.deepEqual(backlog(root, 'backlog'), [
    {
      id: 'hello',
      title: 'Say hello',
      file: 'backlog/hello.md',
      brief: '# Say hello\n\nAdd hello.txt.\n',
    },
  ]);
  assert.deepEqual(backlog(root, 'missing'), []);
});

test('an agent status is READY or BLOCKED on its last STATUS line', () => {
  assert.deepEqual(agentStatus('work\nSTATUS: READY\n'), { ready: true, reason: '' });
  assert.deepEqual(agentStatus('STATUS: READY\nSTATUS: BLOCKED: no access'), {
    ready: false,
    reason: 'no access',
  });
  assert.equal(agentStatus('done').ready, false);
  assert.match(agentStatus('STATUS: MAYBE').reason, /unexpected status/);
});

test('agents get no push or GitHub credentials, but keep model keys', () => {
  const env = agentEnv(
    {},
    {
      PATH: '/bin',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'x',
      NPM_CONFIG__AUTH: 'x',
      AWS_SECRET_ACCESS_KEY: 'x',
      SSH_AUTH_SOCK: '/tmp/agent',
      ANTHROPIC_API_KEY: 'kept',
      HALVARD_ROLE: 'lead',
    },
  );
  for (const key of [
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'NPM_CONFIG__AUTH',
    'AWS_SECRET_ACCESS_KEY',
    'SSH_AUTH_SOCK',
    'HALVARD_ROLE',
  ]) {
    assert.equal(env[key], undefined, key);
  }
  assert.equal(env.ANTHROPIC_API_KEY, 'kept');
  assert.equal(env.GIT_CONFIG_VALUE_1, 'no-push://factory-agent');
});

test('a job lock keeps out a second live runner and is taken over from a dead one', (t) => {
  const root = repo(t);
  const unlock = lockJob(root, 'hello');
  assert.throws(() => lockJob(root, 'hello'), /being worked by runner/);
  unlock();
  const dead = spawnSync(process.execPath, ['-e', '']).pid!;
  lockJob(root, 'hello')();
  mkdirSync(jobFile(root, 'hello', 'runner.lock'));
  writeFileSync(jobFile(root, 'hello', 'runner.lock/pid'), String(dead));
  lockJob(root, 'hello')();
  assert.throws(() => loadJob(root, '../escape'), /invalid job id/);
});

test('a backlog task is planned, approved by a person and built into a committed branch', async (t) => {
  const root = repo(t);
  const calls = agents(t);
  const ctx = context(root);
  const brief = readFileSync(join(root, 'backlog/hello.md'), 'utf8');
  const planned = await plan(ctx, saveJob(root, newJob()), brief);
  assert.equal(planned.stage, 'awaiting-approval', JSON.stringify(planned.parked));
  const planCall = calls()[0]!;
  assert.equal(planCall.env.readonly, '1');
  assert.equal(planCall.env.unattended, '1');
  // A build without approval, or after the plan changed, is refused.
  await assert.rejects(build(ctx, planned, brief), /needs an approved plan/);
  writeFileSync(jobFile(root, 'hello', 'plan.md'), 'edited\n');
  assert.throws(() => approve(ctx, planned, 'Ada'), /changed after the plan run/);
  const again = await plan(ctx, planned, brief);
  const approved = approve(ctx, again, 'Ada');
  assert.equal(approved.stage, 'approved');
  const shipped = await build(ctx, approved, brief);
  assert.equal(
    shipped.stage,
    'shipped',
    JSON.stringify(shipped.parked) +
      (existsSync(jobFile(root, 'hello', 'ship.log'))
        ? readFileSync(jobFile(root, 'hello', 'ship.log'), 'utf8')
        : ''),
  );
  assert.equal(shipped.branch, 'feature/hello');
  assert.equal(shipped.pr, null);
  const show = (ref: string) => execFileSync('git', ['show', ref], { cwd: root, encoding: 'utf8' });
  assert.equal(show('feature/hello:hello.txt'), 'hello\n');
  assert.match(show('feature/hello:docs/tasks/hello.md'), /\*\*Status:\*\* done/);
  assert.match(show('feature/hello:docs/tasks/hello.md'), /Approved by Ada/);
  // Nothing reached main, and the worktree is gone.
  assert.equal(existsSync(join(root, 'hello.txt')), false);
  assert.equal(
    execFileSync('git', ['worktree', 'list'], { cwd: root, encoding: 'utf8' }).trim().split('\n')
      .length,
    1,
  );
  // With codex missing, Claude reviewed its own work in a fresh, tool-less session.
  assert.ok(calls().some((call) => call.args.includes('--tools')));
});

test('a blocked plan or build parks the job with the reason', async (t) => {
  const root = repo(t);
  agents(t, { plan: 'blocked' });
  const ctx = context(root);
  const parked = await plan(ctx, saveJob(root, newJob()), 'brief');
  assert.equal(parked.stage, 'parked');
  assert.match(parked.parked!.reason, /contradicts itself/);

  const other = repo(t);
  agents(t, { build: 'blocked' });
  const job = await plan(context(other), saveJob(other, newJob()), 'brief');
  const built = await build(context(other), approve(context(other), job, 'Ada'), 'brief');
  assert.equal(built.stage, 'parked');
  assert.match(built.parked!.reason, /needs a product decision/);
});

test('the factory runs only from a terminal, never from an agent session', () => {
  const run = spawnSync(process.execPath, [join(pluginRoot, 'bin/halvard.ts'), 'factory', 'list'], {
    encoding: 'utf8',
    env: { ...process.env, CLAUDECODE: '1' },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /only from your own terminal/);
});
