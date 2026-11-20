import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { teamConfig } from '../src/project/config.ts';
import { loadProject } from '../src/project/project.ts';
import { handle } from '../src/hook/handle.ts';

const runner = fileURLToPath(new URL('../bin/halvard.ts', import.meta.url));

function repo(t: TestContext, config: unknown = { version: 1, gate: ['true'] }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-team-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(root, '.halvard.json'), JSON.stringify(config, null, 2) + '\n');
  git('add', '.');
  git('commit', '-q', '-m', 'initial');
  git('checkout', '-q', '-b', 'feature/team');
  return root;
}

const halvard = (root: string, ...args: string[]) =>
  spawnSync(process.execPath, [runner, ...args], { cwd: root, encoding: 'utf8' });

test('a team has three roles over two harnesses, and the dev never reviews', () => {
  assert.deepEqual(teamConfig({ lead: 'claude', dev: 'codex', reviewer: 'claude' }), {
    lead: 'claude',
    dev: 'codex',
    reviewer: 'claude',
    monitor: { watch: true, nudge: true, approve: 'reads-edits-gate' },
  });
  // A saved team from an older version still loads; its investigator is ignored.
  assert.equal(
    'investigator' in
      teamConfig({ lead: 'claude', dev: 'codex', reviewer: 'claude', investigator: null }),
    false,
  );
  // The lead may develop too, while the other harness reviews.
  assert.equal(teamConfig({ lead: 'codex', dev: 'codex', reviewer: 'claude' }).dev, 'codex');
  for (const [team, message] of [
    [{ lead: 'claude', dev: 'codex', reviewer: 'codex' }, /reviewer must not be the dev/],
    [{ lead: 'claude', dev: 'codex', reviewer: 'pi' }, /team reviewer must be/],
    [{ lead: 'claude', dev: 'codex' }, /team reviewer must be/],
    [{ lead: 'claude', dev: 'codex', reviewer: 'claude', size: 3 }, /unknown team option: size/],
    [
      { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: 'on' },
      /monitor must be an object/,
    ],
    [
      { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: { approve: 'all' } },
      /reads-edits-gate or none/,
    ],
  ] as const) {
    assert.throws(() => teamConfig(team), message);
  }
});

test('team set saves the team, keeps other settings and is shown back', (t) => {
  const root = repo(t);
  assert.deepEqual(JSON.parse(halvard(root, 'team', 'show').stdout), { root, team: null });
  const set = halvard(
    root,
    'team',
    'set',
    '--lead',
    'claude',
    '--dev',
    'codex',
    '--reviewer',
    'claude',
    '--nudge',
    'off',
  );
  assert.equal(set.status, 0, set.stderr);
  const saved = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8')) as {
    gate: string[];
    team: unknown;
  };
  assert.deepEqual(saved.gate, ['true']);
  assert.deepEqual(saved.team, {
    lead: 'claude',
    dev: 'codex',
    reviewer: 'claude',
    monitor: { watch: true, nudge: false, approve: 'reads-edits-gate' },
  });
  // A later change names only what changes.
  const swap = halvard(root, 'team', 'set', '--dev', 'claude', '--reviewer', 'codex');
  assert.equal(swap.status, 0, swap.stderr);
  assert.deepEqual(loadProject(root).config.team, {
    lead: 'claude',
    dev: 'claude',
    reviewer: 'codex',
    monitor: { watch: true, nudge: false, approve: 'reads-edits-gate' },
  });
  const invalid = halvard(root, 'team', 'set', '--reviewer', 'claude');
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /reviewer must not be the dev/);
  assert.equal(loadProject(root).config.team!.reviewer, 'codex');
});

test('an invalid saved team stops the configuration from loading', (t) => {
  const root = repo(t, { version: 1, team: { lead: 'claude', dev: 'claude', reviewer: 'claude' } });
  assert.throws(() => loadProject(root), /reviewer must not be the dev/);
});

test('the guard reads team show freely and asks before team set', async (t) => {
  const root = repo(t);
  const call = (command: string) =>
    handle('claude', {
      cwd: root,
      session_id: 'team-guard',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    });
  assert.deepEqual(await call(`node ${runner} team show`), {});
  const set = await call(`node ${runner} team set --lead claude --dev codex --reviewer claude`);
  assert.equal(set.decision, 'ask');
  assert.match(set.reason!, /changes the team/);
});
