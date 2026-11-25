import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { pluginRoot, quote } from '../src/plugin.ts';
import { call, fixture } from './hook-fixture.ts';
import { sessionKey } from '../src/state.ts';

// The runner contract in docs/contract.md, checked through the CLI as a runner calls it.

function repo(t: TestContext, gate: unknown) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-contract-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', '--initial-branch=main'], { cwd: root });
  writeFileSync(
    join(root, '.halvard.json'),
    JSON.stringify({ version: 1, workflow: { requireReview: false }, ...(gate ? { gate } : {}) }),
  );
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync(
    'git',
    ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'fixture'],
    { cwd: root },
  );
  return root;
}

const halvard = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [join(pluginRoot, 'bin/halvard.ts'), ...args], {
    cwd,
    encoding: 'utf8',
  });

const key = (root: string) => sessionKey(root, 'codex', randomUUID());

test('version prints the package version and the contract number', (t) => {
  const run = halvard(repo(t, null), 'version');
  assert.equal(run.status, 0);
  const pkg = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'));
  assert.deepEqual(JSON.parse(run.stdout), { version: pkg.version, contract: 2 });
});

test('gate --json exits 0 on a pass and 2 on failed checks, with every step', (t) => {
  const node = process.execPath;
  const pass = repo(t, [[node, '-e', 'process.exit(0)']]);
  const ok = halvard(pass, 'gate', key(pass), '--json');
  assert.equal(ok.status, 0, ok.stderr);
  const passed = JSON.parse(ok.stdout);
  assert.equal(passed.passed, true);
  assert.equal(passed.reason, null);
  assert.equal(passed.tail, null);
  assert.deepEqual(
    passed.steps.map((s: { status: string }) => s.status),
    ['pass'],
  );

  const fail = repo(t, [
    [node, '-e', "console.log('tail line'); process.exit(3)"],
    [node, '-e', 'process.exit(0)'],
  ]);
  const bad = halvard(fail, 'gate', key(fail), '--json');
  assert.equal(bad.status, 2, bad.stderr);
  const failed = JSON.parse(bad.stdout);
  assert.equal(failed.passed, false);
  assert.equal(failed.reason, 'checks failed or timed out');
  assert.deepEqual(
    failed.steps.map((s: { status: string; why: string | null }) => [s.status, s.why]),
    [
      ['fail', 'exit 3'],
      ['skip', null],
    ],
  );
  assert.match(failed.tail, /tail line/);
  assert.ok(readFileSync(failed.log, 'utf8').includes('tail line'));
});

test('a gate that cannot run exits 1 with the reason on stderr and nothing on stdout', (t) => {
  const root = repo(t, null);
  const run = halvard(root, 'gate', key(root), '--json');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, 'halvard: no project gate configured\n');
});

test('the factory command points to halvard-forge', (t) => {
  const run = halvard(repo(t, null), 'factory', 'list');
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, 'halvard: the factory moved to halvard-forge in 0.3.0\n');
});

test('task-start, gate and task-done chain through their JSON', (t) => {
  const root = repo(t, [process.execPath, '-e', 'process.exit(0)']);
  const start = halvard(root, 'task-start', 'cart', 'Add a cart', '--author', 'codex');
  assert.equal(start.status, 0, start.stderr);
  const started = JSON.parse(start.stdout);
  assert.deepEqual(Object.keys(started).sort(), ['base', 'branch', 'task', 'workspace']);
  assert.equal(started.task, 'docs/tasks/cart.md');

  const session = key(root);
  const early = halvard(root, 'task-done', started.task, '--gate-session', session);
  assert.equal(early.status, 1);
  assert.match(early.stderr, /^halvard: run the full configured gate on this tree first/);

  assert.equal(halvard(root, 'gate', session, '--json').status, 0);
  const done = halvard(
    root,
    'task-done',
    started.task,
    '--gate-session',
    session,
    '--plan',
    'none',
  );
  assert.equal(done.status, 0, done.stderr);
  const marked = JSON.parse(done.stdout);
  assert.deepEqual(Object.keys(marked).sort(), ['final', 'gate', 'task', 'tree']);
  assert.notEqual(marked.final, marked.tree);
});

test('the hook reads version as a read and gate --json as the session gate', async (t) => {
  const root = fixture(t);
  execFileSync('git', ['checkout', '-q', '-b', 'main'], { cwd: root });
  const runner = `node ${quote(resolve(pluginRoot, 'bin/halvard.ts'))}`;
  const bash = (command: string, extra = {}) =>
    call(root, 'claude', 'PreToolUse', 'Bash', { command }, extra);
  assert.equal((await bash(`${runner} version`, { permission_mode: 'plan' })).decision, undefined);
  const own = sessionKey(root, 'claude', 'test-session');
  assert.equal((await bash(`${runner} gate ${own} --json`)).decision, undefined);
  assert.notEqual((await bash(`${runner} gate ${key(root)} --json`)).decision, undefined);
});

test('an unattended run is told so when it writes outside its worktree', async (t) => {
  const root = fixture(t);
  process.env.HALVARD_UNATTENDED = '1';
  t.after(() => delete process.env.HALVARD_UNATTENDED);
  const outside = join(tmpdir(), `contract-${randomUUID()}.txt`);
  const result = await call(root, 'claude', 'PreToolUse', 'Write', {
    file_path: outside,
    content: 'x',
  });
  assert.equal(result.decision, 'deny');
  assert.equal(
    result.reason,
    'An unattended run writes only inside its worktree and task workspace.',
  );
});

test('an agent cannot run the runner that started it', async (t) => {
  const root = fixture(t);
  const bash = (command: string) => call(root, 'claude', 'PreToolUse', 'Bash', { command });
  const commands = [
    'forge approve hello --by me',
    'env -u HALVARD_UNATTENDED forge build',
    'node /opt/halvard-forge/bin/forge.ts approve hello',
    'cd /repo && npx forge plan',
  ];
  for (const command of commands) assert.equal((await bash(command)).decision, undefined, command);
  process.env.HALVARD_RUNNER = 'forge';
  t.after(() => delete process.env.HALVARD_RUNNER);
  for (const command of commands) {
    const result = await bash(command);
    assert.equal(result.decision, 'deny', command);
    assert.match(result.reason!, /^forge commands run only from your own terminal/);
  }
  assert.equal((await bash('ls forged-output')).decision, undefined);
  process.env.HALVARD_RUNNER = '.*';
  assert.equal((await bash('ls anything')).decision, undefined);
});
