import './environment.ts';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fixture, call } from './hook-fixture.ts';
import { git, loadProject } from '../core/project.ts';
import { sessionKey, readState } from '../core/state.ts';
import { approveFromTerminal } from '../core/runtime.ts';
import { suggestReads } from '../core/workflow/suggest-reads.ts';

const local = [
  'git pull',
  'git pull --ff-only',
  'git rebase main',
  'git cherry-pick HEAD~1',
  'git revert --no-edit HEAD',
  'git am patch.mbox',
  'git commit-tree HEAD^{tree} -m x',
  'git merge main',
  'git ci -m x',
  'git -c alias.ci=commit ci -m x',
  'git -c alias.p=push p origin feature/test',
  'git unknown-command',
  'gh custom-command',
  'gh alias list',
  'gh pr create --fill',
  'git branch -d feature/old',
  'git fetch origin',
];
for (const autonomy of [undefined, 'standard', 'free']) {
  test(`${autonomy ?? 'unset'} autonomy permits local history and aliases without new prompts`, async (t) => {
    const root = fixture(t, autonomy ? { autonomy } : {});
    git(root, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/heads/*']);
    for (const command of local) {
      assert.equal(
        (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
        undefined,
        command,
      );
    }
    for (const command of [
      'git push origin feature/test',
      'gh pr merge 1 --squash',
      'npm publish',
      'gh release create v1',
      'git branch -f main HEAD',
      'git update-ref refs/heads/main HEAD',
      'git fetch . HEAD:main',
      'git rebase feature/topic main',
      'git rebase --onto feature/base feature/old main',
    ]) {
      assert.equal(
        (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
        'ask',
        command,
      );
    }
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git commit -m work' }))
        .decision,
      autonomy === 'free' ? undefined : 'ask',
    );
  });
}

test('autonomy is optional and invalid values report the accepted choices', (t) => {
  assert.equal(loadProject(fixture(t)).config.autonomy, undefined);
  assert.throws(() => loadProject(fixture(t, { autonomy: 'anything' })), /standard or free/);
});

test('manifest scripts are ordinary edits unless explicitly named as gate inputs', async (t) => {
  for (const explicit of [false, true]) {
    const root = fixture(t, {
      gate: ['npm', 'test'],
      ...(explicit ? { gateInputs: ['package.json'] } : {}),
    });
    writeFileSync(join(root, 'package.json'), '{"scripts":{"test":"false"}}');
    assert.equal(
      (
        await call(root, 'claude', 'PreToolUse', 'Write', {
          file_path: 'package.json',
          content: '{"scripts":{"test":"true"}}',
        })
      ).decision,
      explicit ? 'ask' : undefined,
    );
  }
});

test('safe reader parameters and pwd substitution work on main and in plan mode', async (t) => {
  const root = fixture(t);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  for (const command of [
    'ls $HOME/x',
    'cat "$FILE"',
    'tail -n 50 "$LOG"',
    'ls "$(pwd)/docs"',
    'cat "${FILE}" | head -n 10',
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command }, { permission_mode: 'plan' }))
        .decision,
      undefined,
      command,
    );
  }
  for (const command of [
    'ls $(touch marker)',
    '$READER source.txt',
    'cat "$FILE" > source.txt',
    'sed "$SCRIPT" source.txt',
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command }, { permission_mode: 'plan' }))
        .decision,
      'deny',
      command,
    );
  }
});

test('session push consent is bound to session, remote URL and feature branch and ends at lifecycle boundaries', async (t) => {
  const root = fixture(t);
  git(root, ['remote', 'add', 'origin', 'https://example.invalid/repo.git']);
  git(root, ['remote', 'add', 'other', 'https://example.invalid/other.git']);
  await call(root, 'claude', 'SessionStart');
  const push = (command = 'git push origin feature/test', session_id = 'test-session') =>
    call(root, 'claude', 'PreToolUse', 'Bash', { command }, { session_id });
  const ask = await push();
  const key = sessionKey(root, 'claude', 'test-session');
  await approveFromTerminal(root, key, ask.request!, true);
  assert.equal((await push()).decision, undefined);
  assert.equal(
    (
      await call(root, 'claude', 'PreToolUse', 'write_stdin', {
        session_id: 1,
        chars: 'git push origin feature/test\n',
      })
    ).decision,
    undefined,
  );
  assert.equal(
    (await call(root, 'codex', 'PreToolUse', 'Bash', { command: 'git push origin feature/test' }))
      .decision,
    'ask',
  );
  writeFileSync(join(root, 'source.txt'), 'later work\n');
  assert.equal((await push()).decision, undefined);
  assert.equal((await push('git push other feature/test')).decision, 'ask');
  assert.equal((await push(undefined, 'another-session')).decision, 'ask');
  git(root, ['remote', 'set-url', 'origin', 'https://example.invalid/replaced.git']);
  assert.equal((await push()).decision, 'ask');
  git(root, ['remote', 'set-url', 'origin', 'https://example.invalid/repo.git']);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/feature/other']);
  assert.equal((await push('git push origin feature/other')).decision, 'ask');
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/feature/test']);
  await call(root, 'claude', 'SessionEnd');
  assert.equal(readState(root, key)?.sessionPush, null);
  assert.equal((await push()).decision, 'ask');
  await call(root, 'claude', 'SessionStart');
  const next = await push();
  await call(root, 'claude', 'UserPromptSubmit', undefined, undefined, {
    prompt: `approve halvard ${next.request} session-push`,
  });
  assert.equal((await push()).decision, undefined);
  await call(root, 'claude', 'SessionStart');
  assert.equal((await push()).decision, 'ask');
});

test('session push consent cannot fall back to a one-use grant after the remote changes or session ends', async (t) => {
  const root = fixture(t);
  git(root, ['remote', 'add', 'origin', 'https://example.invalid/original.git']);
  const push = () =>
    call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git push origin feature/test' });
  const key = sessionKey(root, 'claude', 'test-session');
  await approveFromTerminal(root, key, (await push()).request!, true);
  git(root, ['remote', 'set-url', 'origin', 'https://example.invalid/changed.git']);
  assert.equal((await push()).decision, 'ask');
  await approveFromTerminal(root, key, (await push()).request!, true);
  await call(root, 'claude', 'SessionEnd');
  assert.equal((await push()).decision, 'ask');
});

test('suggest-reads proposes conservative entries from denials without editing configuration', async (t) => {
  const root = fixture(t);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await call(root, 'claude', 'PreToolUse', 'Bash', {
    command: 'graphify query --budget 4000 SecretSymbol',
  });
  const suggestion = suggestReads(root);
  assert.equal(suggestion.applied, false);
  assert.deepEqual(suggestion.readCommands, [
    { prefix: ['graphify', 'query'], options: {}, positionals: { min: 0, max: 0 } },
  ]);
  assert.equal(loadProject(root).config.readCommands.length, 0);
  assert.ok(!JSON.stringify(suggestion).includes('SecretSymbol'));
});
