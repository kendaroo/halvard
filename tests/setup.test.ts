import type { ProjectConfig } from '../src/types.ts';
import './environment.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProject, git } from '../src/project/project.ts';
import { flowConfig } from '../src/project/config.ts';
import { startTask, resumeTask } from '../src/workflow/tasks.ts';
import { proposeSetup, applySetup } from '../src/setup/setup.ts';
import { fingerprint } from '../src/state.ts';
import { handle } from '../src/hook/handle.ts';
import { fixture, start } from './review-fixture.ts';

test('task creation starts from the configured base and dirty trees remain untouched', (t) => {
  const root = fixture(t);
  const base = git(root, ['rev-parse', 'HEAD']).trim();
  const created = start(root);
  assert.equal(created.branch, 'feature/example');
  assert.equal(created.base, base);
  const resumed = resumeTask(root, created.task);
  assert.equal(resumed.metadata.author, 'codex');
  assert.equal(resumed.expectedBranch, 'feature/example');
  assert.match(resumed.content, /Acceptance criteria/);
  const before = fingerprint(root);
  assert.throws(
    () => startTask(root, { id: 'second', title: 'Second', author: 'claude' }),
    /existing changes/,
  );
  assert.equal(fingerprint(root), before);
  assert.throws(
    () => startTask(root, { id: '../escape', title: 'Escape', author: 'claude' }),
    /slug/,
  );
});

test('setup detects mixed applications, preserves conventions, and stale proposals cannot apply', (t) => {
  const root = fixture(t);
  const before = fingerprint(root);
  for (const directory of ['web', 'api', 'worker', 'gateway']) mkdirSync(join(root, directory));
  writeFileSync(
    join(root, 'web/package.json'),
    JSON.stringify({
      dependencies: { vue: '3' },
      devDependencies: { typescript: '5' },
      scripts: { build: 'vite build', test: 'vitest run' },
    }),
  );
  writeFileSync(join(root, 'api/Api.csproj'), '<Project/>');
  writeFileSync(join(root, 'worker/pyproject.toml'), '[project]\nname="worker"');
  writeFileSync(join(root, 'gateway/go.mod'), 'module example.invalid/gateway\n');
  const tree = fingerprint(root);
  const proposal = proposeSetup(root);
  assert.deepEqual(
    proposal.projects.map((p) => [p.path, p.stacks]),
    [
      ['api', ['dotnet']],
      ['gateway', ['go']],
      ['web', ['vue', 'typescript']],
      ['worker', ['python']],
    ],
  );
  assert.equal(fingerprint(root), tree);
  assert.notEqual(tree, before);
  assert.equal(proposal.config.workflow.baseBranch, 'main');
  assert.equal(proposal.config.gate![0], process.execPath);
  const file = join(tmpdir(), `proposal-${process.pid}-${Date.now()}.json`);
  t.after(() => rmSync(file, { force: true }));
  proposal.config.workflow.featurePrefix = 'work/';
  writeFileSync(file, JSON.stringify(proposal));
  applySetup(root, file);
  assert.equal(loadProject(root).config.workflow.featurePrefix, 'work/');
  assert.throws(() => applySetup(root, file), /stale/);
});

test('personal defaults are overridden per project and invalid reviewer settings fail closed', (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-personal-')));
  const previous = process.env.HALVARD_HOME;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.HALVARD_HOME;
    } else {
      process.env.HALVARD_HOME = previous;
    }
    rmSync(home, { recursive: true, force: true });
  });
  process.env.HALVARD_HOME = home;
  writeFileSync(
    join(home, 'personal.json'),
    JSON.stringify({
      shellApproval: 'native',
      featurePrefix: 'personal/',
      taskDirectory: 'tasks',
      reviewers: { claude: { model: 'personal-model' } },
    }),
  );
  const root = fixture(t, { featurePrefix: 'repo/', reviewers: {} });
  const config = loadProject(root).config.workflow;
  assert.equal(config.featurePrefix, 'repo/');
  assert.equal(config.taskDirectory, 'tasks');
  assert.equal(config.reviewers.claude!.model, 'personal-model');
  assert.equal(Object.hasOwn(config, 'shellApproval'), false);
  assert.throws(() => flowConfig({ reviewers: { ollama: {} } }), /reviewer/);
  assert.throws(() => flowConfig({ reviewers: { claude: { command: 'evil' } } }), /reviewer/);
  assert.throws(() => flowConfig({ taskDirectory: '../outside' }), /relative/);
  assert.throws(() => flowConfig(JSON.parse('{"constructor":false}') as unknown), /unknown/);
  assert.throws(
    () => flowConfig(JSON.parse('{"__proto__":{"requireReview":false}}') as unknown),
    /unknown/,
  );
});

test('setup proposals keep personal defaults out of the repo; old readCommands are ignored', (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-personal-')));
  const previous = process.env.HALVARD_HOME;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.HALVARD_HOME;
    } else {
      process.env.HALVARD_HOME = previous;
    }
    rmSync(home, { recursive: true, force: true });
  });
  process.env.HALVARD_HOME = home;
  writeFileSync(
    join(home, 'personal.json'),
    JSON.stringify({ featurePrefix: 'personal/', readCommands: [['graphify', 'query']] }),
  );
  const root = fixture(t);
  const proposal = proposeSetup(root);
  assert.equal(proposal.config.workflow.featurePrefix, undefined);
  assert.equal(proposal.config.workflow.baseBranch, 'main');
  assert.equal(loadProject(root).config.workflow.featurePrefix, 'personal/');
  // A repository written for the older guard still loads.
  const project = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8')) as ProjectConfig;
  writeFileSync(
    join(root, '.halvard.json'),
    JSON.stringify({
      ...project,
      readCommands: [['inspect']],
      readOnlyTools: ['x'],
      protectedPaths: [],
    }),
  );
  assert.doesNotThrow(() => loadProject(root));
});
