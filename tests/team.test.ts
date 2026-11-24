import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { teamConfig } from '../src/project/config.ts';
import { loadProject } from '../src/project/project.ts';
import { handle } from '../src/hook/handle.ts';
import { writeEvent } from '../src/events.ts';
import { summonTeam, teamPanes } from '../src/workflow/team.ts';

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

const session = (root: string, terminal: string | null, role: string | null) =>
  writeEvent(root, 'session', { harness: 'claude', repoLevel: true, terminal, role });

test('team panes maps each role to its newest terminal and ignores panes without a role', (t) => {
  const root = repo(t);
  session(root, 't1', 'lead');
  session(root, 't2', 'dev');
  session(root, 't3', 'reviewer');
  // A pane opened outside the summon, and a session outside Herdr, name no role.
  session(root, 't4', null);
  session(root, null, 'dev');
  // A re-summon writes newer events for the same roles.
  session(root, 't5', 'dev');
  assert.deepEqual(teamPanes(root, null), { lead: 't1', dev: 't5', reviewer: 't3' });
});

test('team panes reports a closed newest pane as missing, never an older live one', (t) => {
  const root = repo(t);
  session(root, 't1', 'lead');
  session(root, 't2', 'dev');
  session(root, 't3', 'reviewer');
  session(root, 't5', 'dev');
  assert.deepEqual(teamPanes(root, new Set(['t1', 't2', 't3', 't5'])), {
    lead: 't1',
    dev: 't5',
    reviewer: 't3',
  });
  // The second hall's dev closed; the first hall's dev still runs but is not this hall's.
  assert.throws(() => teamPanes(root, new Set(['t1', 't2', 't3'])), /no live dev pane/);
});

test("team panes takes only the calling lead's own hall", (t) => {
  const root = repo(t);
  // Hall A, then hall B in the same repository.
  session(root, 't1', 'lead');
  session(root, 't2', 'dev');
  session(root, 't3', 'reviewer');
  session(root, 't6', 'lead');
  session(root, 't7', 'dev');
  session(root, 't8', 'reviewer');
  const live = new Set(['t1', 't2', 't3', 't6', 't7', 't8']);
  assert.deepEqual(teamPanes(root, live, new Set(['t1', 't2', 't3'])), {
    lead: 't1',
    dev: 't2',
    reviewer: 't3',
  });
  // Hall A's dev closed: it is missing, and hall B's dev does not stand in.
  assert.throws(() => teamPanes(root, live, new Set(['t1', 't3'])), /no live dev pane/);
});

test('team panes names every missing role together and the fix', (t) => {
  const root = repo(t);
  assert.throws(
    () => teamPanes(root, null),
    /no live lead, dev, reviewer pane in this repository's run log; close the hall tab, then press Summon the hall/,
  );
  session(root, 't1', 'lead');
  session(root, 't2', 'dev');
  session(root, 't3', null);
  assert.throws(() => teamPanes(root, new Set(['t1', 't3'])), /no live dev, reviewer pane/);
});

test('the guard runs team panes as a read on a protected branch, but not a redirect', async (t) => {
  const root = repo(t);
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
  const call = (command: string) =>
    handle('claude', {
      cwd: root,
      session_id: 'team-panes',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
      permission_mode: 'plan',
    });
  assert.deepEqual(await call(`node ${runner} team panes`), {});
  assert.deepEqual(await call(`node ${runner} team panes 2>&1`), {});
  for (const command of [`node ${runner} team panes > panes.json`, `node ${runner} team show >x`]) {
    assert.equal((await call(command)).decision, 'deny', command);
  }
});

test('a redirect keeps team set asking on a working branch', async (t) => {
  const root = repo(t);
  const set = await handle('claude', {
    cwd: root,
    session_id: 'team-set-redirect',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: `node ${runner} team set --watch off > team.json` },
  });
  assert.equal(set.decision, 'ask');
  assert.match(set.reason!, /changes the team/);
});

const TEAM = { lead: 'claude', dev: 'codex', reviewer: 'claude' };

function summonRepo(t: TestContext) {
  const root = repo(t, { version: 1, gate: ['true'], team: TEAM });
  writeFileSync(join(root, 'brief.md'), 'Add a footer.\n');
  return root;
}

test('team summon needs a saved team, a task file and a Herdr pane', async (t) => {
  const bare = repo(t);
  writeFileSync(join(bare, 'brief.md'), 'x\n');
  const env = { HERDR_ENV: '1' };
  await assert.rejects(summonTeam(bare, 'brief.md', { env }), /no saved team; save one with/);
  const root = summonRepo(t);
  await assert.rejects(summonTeam(root, 'missing.md', { env }), /no task file at/);
  await assert.rejects(
    summonTeam(root, 'brief.md', { env: {} }),
    /not in a Herdr pane: run this in a Herdr app terminal \(HC_TERMINAL_ID set\) or a herdr pane \(HERDR_ENV=1\)/,
  );
});

test('team summon builds the hall in herdr with each role in the pane environment', async (t) => {
  const root = summonRepo(t);
  const calls: string[][] = [];
  const panes = ['w1:p1', 'w1:p2', 'w1:p3'];
  const run = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    if (args[0] === 'tab') return JSON.stringify({ result: { root_pane: { pane_id: panes[0] } } });
    if (args[1] === 'split') {
      return JSON.stringify({ result: { pane: { pane_id: panes[calls.length - 1] } } });
    }
    return '{}';
  };
  const result = await summonTeam(root, 'brief.md', { run, env: { HERDR_ENV: '1' } });
  const task = join(root, 'brief.md');
  assert.deepEqual(result, {
    product: 'herdr',
    panes: { lead: 'w1:p1', dev: 'w1:p2', reviewer: 'w1:p3' },
    task,
  });
  const env = (role: string) => ['--cwd', root, '--env', `HALVARD_ROLE=${role}`];
  assert.deepEqual(calls, [
    ['herdr', 'tab', 'create', '--label', 'hall', ...env('lead'), '--focus'],
    ['herdr', 'pane', 'split', 'w1:p1', '--direction', 'right', ...env('dev'), '--no-focus'],
    ['herdr', 'pane', 'split', 'w1:p2', '--direction', 'down', ...env('reviewer'), '--no-focus'],
    ['herdr', 'pane', 'run', 'w1:p2', 'codex', '--no-daemon'],
    ['herdr', 'pane', 'run', 'w1:p3', 'claude'],
    ['herdr', 'pane', 'run', 'w1:p1', 'claude', `'use halvard-team. Task: ${task}'`],
  ]);
});

test('team summon asks the Herdr app watchtower and waits for the new lead', async (t) => {
  const root = summonRepo(t);
  // An earlier hall's lead does not count.
  writeEvent(root, 'session', { harness: 'claude', repoLevel: true, terminal: 't1', role: 'lead' });
  const calls: string[][] = [];
  let request: { task: string; at: number } | null = null;
  const run = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    const dir = readdirSync(join(process.env.HALVARD_DATA!, 'logs')).find(
      (name) =>
        readFileSync(join(process.env.HALVARD_DATA!, 'logs', name, '.repo'), 'utf8').trim() ===
        root,
    )!;
    request = JSON.parse(
      readFileSync(join(process.env.HALVARD_DATA!, 'logs', dir, 'summon.json'), 'utf8'),
    ) as { task: string; at: number };
    setTimeout(
      () =>
        writeEvent(root, 'session', {
          harness: 'claude',
          repoLevel: true,
          terminal: 't9',
          role: 'lead',
        }),
      50,
    );
    return '{"ok": true}';
  };
  const result = await summonTeam(root, 'brief.md', { run, env: { HC_TERMINAL_ID: 't5' } });
  assert.deepEqual(calls, [['herdr-app', 'do', 'halvard-watch.summon']]);
  assert.equal(request!.task, `use halvard-team. Task: ${join(root, 'brief.md')}`);
  assert.deepEqual(result, { product: 'herdr-app', lead: 't9', task: join(root, 'brief.md') });
  // Nobody answers: the command says what to check.
  await assert.rejects(
    summonTeam(root, 'brief.md', { run: () => '', env: { HC_TERMINAL_ID: 't5' }, wait: 600 }),
    /no new lead pane started within 1 s\. Show the halvard layout's watchtower/,
  );
});

test('the guard lets team summon run on main but not in a read-only session', async (t) => {
  const root = summonRepo(t);
  execFileSync('git', ['checkout', '-q', 'main'], { cwd: root });
  const call = (permission_mode: string) =>
    handle('claude', {
      cwd: root,
      session_id: 'team-summon',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: `node ${runner} team summon --task brief.md` },
      permission_mode,
    });
  assert.deepEqual(await call('default'), {});
  assert.equal((await call('plan')).decision, 'deny');
  // A chain does not carry it past the refusal.
  const chained = await handle('claude', {
    cwd: root,
    session_id: 'team-summon',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: `test -f brief.md && node ${runner} team summon --task brief.md` },
    permission_mode: 'plan',
  });
  assert.equal(chained.decision, 'deny');
  assert.match(chained.reason!, /team summon starts new agent panes/);
});
