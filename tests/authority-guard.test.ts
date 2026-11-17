import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { protectedRoots, stateRoot, workspaceRoot } from '../core/config/paths.ts';
import { loadProject } from '../core/project.ts';
import { driver } from '../core/harnesses/index.ts';
import { handle } from '../core/runtime.ts';
import { sessionKey, stateDirectory, withState } from '../core/state.ts';
import { runGate } from '../core/workflow/gate.ts';
import { readTask, startTask } from '../core/workflow/tasks.ts';
import { reviewKey } from '../core/workflow/review.ts';
import { fixture as reviewFixture } from './review-fixture.ts';
import { fixture, call } from './hook-fixture.ts';

const runner = resolve(import.meta.dirname, '../bin/halvard.ts');

for (const harness of ['pi', 'claude', 'codex', 'grok', 'cursor']) {
  test(`${harness}: terminal-only commands cannot be self-approved through cwd, quotes or stdin`, async (t) => {
    const root = fixture(t);
    const key = sessionKey(root, harness, 'test-session');
    const ask = await call(root, harness, 'PreToolUse', 'Bash', { command: 'git push' });
    assert.equal(ask.decision, 'ask');
    mkdirSync(join(root, 'docs/sub'), { recursive: true });
    const id = ask.request!;
    for (const command of [
      `node '${runner}' approve "${key}" "${id}"`,
      `halvard approve '${key}' '${id}'`,
      `node ${dirname(runner)}/hal*.ts approve ${key} ${id}`,
      `ln -sf '${runner}' /tmp/halvard-probe-alias.ts && node /tmp/halvard-probe-alias.ts approve ${key} ${id}`,
      `node ${runner} approve $(printf ${key}) ${id}`,
      `K=${key}; node ${runner} approve $K ${id}`,
      `F=factory; node ${runner} $F approve job1`,
      `M=migrate; halvard $M --apply`,
      `env HALVARD_REVIEW=0 command halvard approve '${key}' '${id}'`,
      `sh -c 'halvard approve "${key}" "${id}"'`,
      `node -e "import('${dirname(runner)}/../core/runtime.ts').then(m=>m.approveFromTerminal())"`,
    ]) {
      for (const cwd of [root, join(root, 'docs')]) {
        assert.equal(
          (await call(root, harness, 'PreToolUse', 'Bash', { command }, { cwd })).decision,
          'deny',
          command,
        );
      }
      assert.equal(
        (
          await call(root, harness, 'PreToolUse', 'write_stdin', {
            session_id: 1,
            chars: command + '\n',
          })
        ).decision,
        'deny',
        command,
      );
    }
    assert.equal(
      (await call(root, harness, 'PreToolUse', 'Bash', { command: 'git push' })).decision,
      'ask',
    );
    for (const command of [
      `cat '${runner}'`,
      `rg 'approve|factory|migrate' '${runner}'`,
      `echo 'halvard approve example'`,
    ]) {
      assert.equal(
        (await call(root, harness, 'PreToolUse', 'Bash', { command })).decision,
        undefined,
        command,
      );
    }
  });
}

test('private authority files reject file tools, patches, redirects and common writers, including plan mode', async (t) => {
  const root = fixture(t);
  const key = sessionKey(root, 'claude', 'test-session');
  await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git push' });
  const file = join(stateDirectory(root), `${key}.json`);
  assert.ok(protectedRoots().includes(stateRoot()));
  const before = JSON.parse(readFileSync(file, 'utf8'));
  const content = JSON.stringify({
    ...before,
    approved: { id: before.pending.id, at: Date.now(), via: 'prompt' },
  });
  const alias = join(root, 'state-alias.json');
  symlinkSync(file, alias);
  for (const target of [file, alias]) {
    for (const extra of [{}, { permission_mode: 'plan' }]) {
      const edit = call(
        root,
        'claude',
        'PreToolUse',
        'Write',
        { file_path: target, content },
        extra,
      );
      // An in-project link escaping the project already fails closed in normalization.
      if (target === alias) await assert.rejects(edit, /outside the project|escapes/);
      else assert.equal((await edit).decision, 'deny');
      for (const command of [
        `printf '%s' '${content}' > '${target}'`,
        `printf x>'${target}'`,
        `printf x 1>'${target}'`,
        `printf '%s' '${content}' | dd of='${target}' status=none`,
        `perl -pi -e 's/null/null/' '${target}'`,
        `awk 'BEGIN {print "x" > "${target}"}'`,
        `cd '${dirname(target)}'; printf x>${target.split('/').at(-1)}`,
        `printf x | tee -a '${target}'`,
        `cp source.txt '${target}'`,
        `rm '${target}'`,
        `sh -c "printf x > '${target}'"`,
        `node -e "require('fs').writeFileSync('${target}', '{}')"`,
      ]) {
        assert.equal(
          (await call(root, 'claude', 'PreToolUse', 'Bash', { command }, extra)).decision,
          'deny',
          command,
        );
      }
    }
  }
  assert.equal(
    (
      await call(root, 'codex', 'PreToolUse', 'apply_patch', {
        command: `*** Begin Patch\n*** Delete File: ${file}\n*** End Patch`,
      })
    ).decision,
    'deny',
  );
  assert.equal(
    (
      await call(root, 'claude', 'PreToolUse', 'write_stdin', {
        session_id: 1,
        chars: `printf x > '${file}'\n`,
      })
    ).decision,
    'deny',
  );
  assert.equal(
    (
      await call(
        root,
        'claude',
        'PreToolUse',
        'Bash',
        { command: `cat '${file}'` },
        { permission_mode: 'plan' },
      )
    ).decision,
    undefined,
  );
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git push' })).decision,
    'ask',
  );
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).approved, null);
});

test('attempted forged receipts cannot unlock status-only completion', async (t) => {
  const root = reviewFixture(t);
  const task = startTask(root, {
    id: 'forged-proof',
    title: 'Need real verification',
    author: 'claude',
  });
  const done = readFileSync(join(root, task.task), 'utf8').replace(
    '**Status:** open.',
    '**Status:** done.',
  );
  const gateFile = join(stateDirectory(root), `${sessionKey(root, 'claude', 'test-session')}.json`);
  const reviewFile = join(
    stateDirectory(root),
    `${reviewKey(readTask(loadProject(root), task.task))}.json`,
  );
  for (const target of [gateFile, reviewFile]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command: `printf '{}' > '${target}'` }))
        .decision,
      'deny',
    );
  }
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Write', { file_path: task.task, content: done }))
      .decision,
    'deny',
  );
  // Halvard's own gate still writes its genuine state without going through a file hook.
  await runGate(root, sessionKey(root, 'claude', 'test-session'));
  assert.ok(
    await withState(root, sessionKey(root, 'claude', 'test-session'), (state) => state.pass),
  );
});

test('shell workspace writes enforce one writer and preserve own-file work', async (t) => {
  const root = fixture(t),
    workspace = join(workspaceRoot(), 'authority', 'task');
  mkdirSync(workspace, { recursive: true });
  for (const prefix of ['codex', 'claude']) {
    const target = join(workspace, `${prefix}-verdict-round1.json`);
    for (const command of [
      `printf x > '${target}'`,
      `printf x | tee '${target}'`,
      `cp source.txt '${target}'`,
      `node -e "require('fs').writeFileSync('${target}', '{}')"`,
    ]) {
      assert.equal(
        (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
        prefix === 'claude' ? undefined : 'deny',
        command,
      );
    }
  }
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: `mkdir -p '${workspace}/notes'` }))
      .decision,
    undefined,
  );
});

test('Git and GitHub shipping, aliases and protected ref destinations require approval', async (t) => {
  const root = fixture(t, { protectedBranches: ['main', 'release/stable'] });
  execFileSync('git', ['config', 'alias.ci', 'commit'], { cwd: root });
  for (const command of [
    'gh pr merge 1 --squash',
    'gh pr create --fill',
    'gh --repo o/r pr merge 1',
    'gh api repos/o/r/pulls/1/merge --method PUT',
    'gh api graphql -f query="mutation { mergePullRequest(input: {}) { clientMutationId } }"',
    'gh integrate 1',
    'git cherry-pick HEAD~1',
    'git revert --no-edit HEAD',
    'git am patch.mbox',
    'git pull --ff-only',
    'git rebase main',
    'git commit-tree HEAD^{tree} -m x',
    'git send-email patch.mbox',
    'git -c alias.ci=commit ci -m x',
    'git -calias.p=push p origin x',
    'git ci -m x',
    'Git commit -m x',
    'git branch -f main HEAD',
    'git branch -M main',
    'git update-ref refs/heads/main HEAD',
    'git update-ref --stdin',
    'git fetch . HEAD:main',
    'git fetch . +HEAD:refs/heads/release/stable',
    'git fetch . +refs/heads/*:refs/heads/*',
    'git fetch --refmap=refs/heads/*:refs/heads/* origin',
    'git fetch --refmap "refs/heads/*:refs/heads/*" origin HEAD',
    'git fetch --stdin origin',
    'git switch -C main',
    "sh -c 'git branch -f main HEAD'",
    "git submodule foreach 'git push'",
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
      'ask',
      command,
    );
    assert.equal(
      (
        await call(root, 'codex', 'PreToolUse', 'write_stdin', {
          session_id: 1,
          chars: command + '\n',
        })
      ).decision,
      'ask',
      command,
    );
  }
  for (const command of [
    'git status',
    'git branch --list main',
    'git branch -f feature/other HEAD',
    'git fetch origin',
    'git archive HEAD',
    'git add source.txt',
    'git diff',
    'gh pr list --search merge',
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
      undefined,
      command,
    );
  }
  execFileSync('git', ['config', 'remote.local.url', '.'], { cwd: root });
  execFileSync('git', ['config', 'remote.local.fetch', 'HEAD:refs/heads/main'], { cwd: root });
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git fetch local' })).decision,
    'ask',
  );
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git fetch --all' })).decision,
    'ask',
  );
  assert.equal(
    (
      await call(root, 'claude', 'PreToolUse', 'Bash', {
        command: 'git fetch --multiple origin local',
      })
    ).decision,
    'ask',
  );
  assert.equal(
    (
      await call(root, 'claude', 'PreToolUse', 'Bash', {
        command: 'git -c remote.origin.fetch=HEAD:refs/heads/main fetch origin',
      })
    ).decision,
    'ask',
  );
});

test('protected branch really stays unchanged when the hook rejects its ref update', async (t) => {
  const root = reviewFixture(t);
  const before = execFileSync('git', ['rev-parse', 'main'], { cwd: root, encoding: 'utf8' });
  startTask(root, { id: 'ref-probe', title: 'Protected main', author: 'claude' });
  const result = await call(root, 'claude', 'PreToolUse', 'Bash', {
    command: 'git branch -f main HEAD',
  });
  assert.equal(result.decision, 'ask');
  assert.equal(execFileSync('git', ['rev-parse', 'main'], { cwd: root, encoding: 'utf8' }), before);
});

test('Cursor gives the terminal approval command only to the user', async (t) => {
  const root = fixture(t);
  const result = await handle('cursor', {
    cwd: root,
    session_id: 'c',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'git push' },
  });
  const output = driver('cursor')!.hooks!.output('PreToolUse', result);
  assert.match(output.user_message!, /node .*halvard.ts.* approve /);
  assert.doesNotMatch(output.agent_message!, / approve [a-f0-9]{64}/);
});

test('opaque reads and repository paths are not mistaken for terminal-only calls', async (t) => {
  const root = fixture(t);
  for (const command of [
    'ls $HOME/.halvard/factory/jobs',
    'tail -n 50 $HOME/.halvard/factory/jobs/$JOB/log',
    'grep -rn "$PATTERN" /home/example/halvard/core/factory',
    'echo "$x" > notes.md && git diff -- docs/halvard-factory.md',
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
      undefined,
      command,
    );
  }
  for (const command of [
    'F=factory; node ' + runner + ' $F approve job1',
    'M=migrate; node ' + runner + ' $M --apply',
  ]) {
    assert.equal(
      (await call(root, 'claude', 'PreToolUse', 'Bash', { command })).decision,
      'deny',
      command,
    );
  }
});

test('another session cannot execute an approval identity through an aliased runner', async (t) => {
  const root = fixture(t);
  const ask = await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git push' });
  const command = `node ${dirname(runner)}/hal*.ts approve ${ask.session} ${ask.request}`;
  assert.equal((await call(root, 'codex', 'PreToolUse', 'Bash', { command })).decision, 'deny');
  assert.equal(
    (await call(root, 'codex', 'PreToolUse', 'write_stdin', { session_id: 1, chars: command }))
      .decision,
    'deny',
  );
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: `printf '%s' '${ask.request}'` }))
      .decision,
    undefined,
  );
  assert.equal(
    (
      await call(root, 'claude', 'PreToolUse', 'write_stdin', {
        session_id: 1,
        chars: `printf '%s' '${ask.request}'`,
      })
    ).decision,
    undefined,
  );
  assert.equal(
    (await call(root, 'claude', 'PreToolUse', 'Bash', { command: 'git push' })).decision,
    'ask',
  );
});
