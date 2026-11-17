import './environment.ts';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { git } from '../core/project.ts';
import { handle } from '../core/runtime.ts';
import { sessionKey } from '../core/state.ts';
import { runGate } from '../core/workflow/gate.ts';
import { checkout, checkTampering } from '../core/factory/checkout.ts';
import { context } from '../core/factory/context.ts';
import { newJob } from '../core/factory/jobs.ts';
import { commit, repo, stubs } from './factory-stubs.ts';
import { fixture } from './hook-fixture.ts';
import { manifestChecksChanged, protectedChange } from '../core/guard/protected.ts';
import { loadProject } from '../core/project.ts';

test('implicit workspace manifest protection no longer prompts for ordinary development', async (t) => {
  const root = fixture(t, { gate: ['npm', 'test'] });
  const manifest = JSON.stringify({ scripts: { test: 'false' } });
  writeFileSync(join(root, 'definitions.json'), manifest);
  mkdirSync(join(root, 'packages/app'), { recursive: true });
  symlinkSync('../../definitions.json', join(root, 'packages/app/package.json'));
  for (const [tool, input] of [
    ['OpaqueEdit', { file_path: 'packages/app/package.json' }],
    [
      'Write',
      { file_path: 'definitions.json', content: JSON.stringify({ scripts: { test: 'true' } }) },
    ],
  ] as const) {
    const result = await handle('cursor', {
      cwd: root,
      session_id: 'opaque',
      hook_event_name: 'PreToolUse',
      tool_name: tool,
      tool_input: input,
    });
    assert.equal(result.decision, undefined);
  }
});

test('implicit npm gate definitions remain editable in hooks and factory', async (t) => {
  stubs(t);
  const root = repo(t, { gate: ['npm', 'test'] });
  const manifest = (code: number) =>
    JSON.stringify({ scripts: { test: `node -e "process.exit(${code})"` } });
  writeFileSync(join(root, 'package.json'), manifest(1));
  git(root, ['add', '.']);
  commit(root);
  const ctx = context(root);
  const job = newJob(
    ctx,
    { id: 'gate-definition', title: 'Preserve checks', brief: 'Audit regression', issue: null },
    true,
    false,
  );
  const run = checkout(ctx, job);
  const key = sessionKey(run.worktree, 'claude', 'gate-inputs');
  await assert.rejects(runGate(run.worktree, key), /gate failed/);
  const result = await handle('claude', {
    cwd: run.worktree,
    session_id: 'gate-inputs',
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: 'package.json', content: manifest(0) },
  });
  assert.equal(result.decision, undefined);
  writeFileSync(join(run.worktree, 'package.json'), manifest(0));
  assert.doesNotThrow(() => checkTampering(ctx, job, run));
});

test('shell-dispatched manifests and explicit indirect gate inputs remain protected', async (t) => {
  for (const config of [
    { gate: ['sh', '-c', 'npm run check'] },
    { gate: ['true'], gateInputs: ['checks/**'] },
  ]) {
    const root = fixture(t, config);
    const path = 'gateInputs' in config ? 'checks/scenarios.txt' : 'packages/app/package.json';
    const result = await handle('codex', {
      cwd: root,
      session_id: 'indirect',
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: path, content: 'changed' },
    });
    assert.equal(result.decision, 'gateInputs' in config ? 'ask' : undefined);
  }
});

test('dependency-only edits stay available while explicit inputs protect the whole manifest', async (t) => {
  stubs(t);
  const root = repo(t, { gate: ['npm', 'test'] });
  const before = JSON.stringify({
    scripts: { test: 'node test.js' },
    dependencies: { example: '1' },
  });
  const after = JSON.stringify({
    dependencies: { example: '2' },
    scripts: { test: 'node test.js' },
  });
  writeFileSync(join(root, 'package.json'), before);
  git(root, ['add', '.']);
  commit(root);
  const ctx = context(root);
  const job = newJob(
    ctx,
    { id: 'dependency-update', title: 'Update dependency', brief: 'Keep checks', issue: null },
    true,
    false,
  );
  const run = checkout(ctx, job);
  const response = await handle('claude', {
    cwd: run.worktree,
    session_id: 'deps',
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path: 'package.json', content: after },
  });
  assert.equal(response.decision, undefined);
  writeFileSync(join(run.worktree, 'package.json'), after);
  assert.doesNotThrow(() => checkTampering(ctx, job, run));
  const explicit = fixture(t, { gate: ['npm', 'test'], gateInputs: ['package.json'] });
  assert.equal(
    protectedChange(loadProject(explicit), { path: 'package.json', before, after }),
    true,
  );
  assert.equal(manifestChecksChanged(before, '{'), true);
  assert.equal(manifestChecksChanged(before, null), true);
  assert.equal(
    manifestChecksChanged(
      before,
      JSON.stringify({ scripts: { test: 'node test.js', pretest: 'true' } }),
    ),
    true,
  );
});
