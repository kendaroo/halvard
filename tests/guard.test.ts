import './environment.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseShell, shipping, writes } from '../src/hook/shell.ts';
import { guard, paneRole, type Facts } from '../src/hook/guard.ts';
import { loadProject } from '../src/project/project.ts';
import { fixture } from './hook-fixture.ts';

test('the tokenizer splits chains and pipes, keeps quoted text and spots redirects', () => {
  assert.deepEqual(parseShell(`git commit -m "a; b" && echo 'x | y' | tee out`).segments, [
    ['git', 'commit', '-m', 'a; b'],
    ['echo', 'x | y'],
    ['tee', 'out'],
  ]);
  assert.equal(parseShell('cat a 2>&1').redirects, false);
  assert.equal(parseShell('cat a >/dev/null').redirects, false);
  assert.equal(parseShell('cat a > b').redirects, true);
  assert.equal(parseShell('echo $HOME').opaque, true);
  assert.equal(parseShell('echo "$(date)"').opaque, true);
});

test('shipping commands are found behind wrappers, env and git options', () => {
  for (const command of [
    'git commit -m x',
    'env A=1 git -C repo push origin main',
    'sudo git merge feature/x',
    'git tag v1',
    'git branch -D old',
    'gh pr create --draft',
    'gh pr merge 3',
    'npm publish',
    'docker push image',
    'cd x && git rebase main',
  ]) {
    assert.equal(shipping(parseShell(command)), true, command);
  }
  for (const command of [
    'git status',
    'git log --oneline',
    'git tag --list',
    'git branch',
    'gh pr view 3',
    'npm test',
    'echo git push',
  ]) {
    assert.equal(shipping(parseShell(command)), false, command);
  }
});

test('obvious writes are found; branch switches and reads are not writes', () => {
  for (const command of [
    'rm -rf dist',
    'touch a',
    "sed -i 's/a/b/' f",
    'git add .',
    'git checkout -- f',
    'git restore f',
    'git stash',
    'echo x >> f',
    'cat a | tee b',
  ]) {
    assert.equal(writes(parseShell(command)), true, command);
  }
  for (const command of [
    'cat f',
    "sed -n '1,20p' f",
    'git checkout -b feature/x',
    'git switch -c fix/y',
    'git diff',
    'npm test',
    'ls > /dev/null',
  ]) {
    assert.equal(writes(parseShell(command)), false, command);
  }
});

test('guard decisions: main is read-only, shipping asks, read-only sessions refuse writes', (t) => {
  const project = loadProject(fixture(t));
  const facts = (over: Partial<Facts>): Facts => ({
    action: { kind: 'shell', command: 'npm test', cwd: project.root, input: {} },
    branch: 'feature/x',
    readonly: false,
    unattended: false,
    runner: null,
    role: null,
    ...over,
  });
  const shell = (command: string) => ({
    action: { kind: 'shell' as const, command, cwd: project.root, input: {} },
  });
  const edit = {
    action: { kind: 'files' as const, files: [{ path: 'a.ts', before: '', after: 'x' }] },
  };
  const decide = (over: Partial<Facts>) => guard(project, facts(over)).decision;

  assert.equal(decide({}), 'allow');
  assert.equal(decide(edit), 'allow');
  assert.equal(decide({ ...edit, branch: 'main' }), 'deny');
  assert.equal(decide({ ...edit, branch: null }), 'deny');
  assert.equal(decide({ ...edit, readonly: true }), 'deny');
  assert.equal(decide({ ...shell('rm a'), branch: 'main' }), 'deny');
  assert.equal(decide({ ...shell('npm test'), branch: 'main' }), 'allow');
  assert.equal(decide(shell('git push')), 'ask');
  assert.equal(decide({ ...shell('git push'), branch: 'main' }), 'ask');
  assert.equal(decide({ ...shell('git push && rm a'), branch: 'main' }), 'deny');
  assert.equal(decide({ ...shell('git push'), readonly: true }), 'deny');
  assert.equal(decide({ action: { kind: 'unknown' } }), 'allow');
  assert.equal(decide({ action: { kind: 'unknown' }, readonly: true }), 'deny');
  assert.equal(decide({ runner: 'gate', readonly: true }), 'deny');
  assert.equal(decide({ runner: 'branch', readonly: true }), 'deny');
  assert.equal(decide({ runner: 'branch', branch: 'main' }), 'allow');
  // Protected files ask; in a team task only the dev edits repository files.
  const config = {
    action: { kind: 'files' as const, files: [{ path: '.halvard.json', before: '', after: '{}' }] },
  };
  assert.equal(decide(config), 'ask');
  assert.equal(decide({ ...edit, role: 'dev' }), 'allow');
  assert.equal(decide({ ...edit, role: 'reviewer' }), 'deny');
  assert.equal(decide({ ...edit, role: 'lead' }), 'deny');
});

test('the pane role comes only from a known HALVARD_ROLE', () => {
  assert.equal(paneRole({ HALVARD_ROLE: 'reviewer' }), 'reviewer');
  assert.equal(paneRole({ HALVARD_ROLE: 'investigator' }), null);
  assert.equal(paneRole({}), null);
});
