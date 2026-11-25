import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { handle } from '../src/hook/handle.ts';
import { journalSettings } from '../src/project/config.ts';
import { personalSettings } from '../src/project/config.ts';
import {
  dataRoot,
  personalRoot,
  retroLogRoot,
  stateRoot,
  workspaceRoot,
} from '../src/project/paths.ts';
import { loadProject } from '../src/project/project.ts';
import { repoLogDirectory, writeEvent } from '../src/events.ts';
import { startTask } from '../src/workflow/tasks.ts';
import { runGate } from '../src/workflow/gate.ts';
import { sessionKey } from '../src/state.ts';
import { pluginRoot, quote } from '../src/plugin.ts';
import {
  commitVault,
  ingestTask,
  initVault,
  journalMilestone,
  repositoryIdentity,
  retroEntries,
  retroHeading,
  scanJournal,
} from '../src/extras/journal.ts';
import { retroEvents } from '../src/extras/retro.ts';

const identity = ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid'];
const git = (cwd: string, args: string[]) =>
  execFileSync('git', [...identity, '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
  });

const temp = (t: TestContext, prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// personal.json lives in the suite's temporary HALVARD_HOME; each test writes its own.
function personal(t: TestContext, journal: object | null) {
  const file = join(personalRoot(), 'personal.json');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(journal ? { journal } : {}));
  t.after(() => rmSync(file, { force: true }));
}

function repo(t: TestContext, parent = temp(t, 'journal-repo-')) {
  const root = join(parent, 'shop');
  mkdirSync(root);
  git(root, ['init', '-q']);
  writeFileSync(
    join(root, '.halvard.json'),
    JSON.stringify({
      gate: [process.execPath, '-e', 'process.exit(0)'],
      workflow: { reviewers: { claude: {}, codex: {} } },
    }),
  );
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'fixture']);
  t.after(() => rmSync(resolve(workspaceRoot(), 'shop'), { recursive: true, force: true }));
  return root;
}

// A vault journal-init made, with a commit identity for journal-commit.
function vault(t: TestContext, settings: object = {}) {
  const path = join(temp(t, 'journal-vault-'), 'brain');
  personal(t, { vault: path, ...settings });
  initVault();
  git(path, ['config', 'user.name', 'F']);
  git(path, ['config', 'user.email', 'f@example.invalid']);
  return path;
}

test('the journal setting is validated and stays personal', (t) => {
  const config = journalSettings({ vault: '~/brain', spaces: { work: '~/work' }, push: true });
  assert.equal(config.vault, resolve(homedir(), 'brain'));
  assert.deepEqual(config.spaces, { work: [resolve(homedir(), 'work')] });
  assert.equal(config.defaultSpace, 'personal');
  assert.equal(config.source, null);
  for (const [input, message] of [
    [{ vault: 'brain' }, /absolute/],
    [{ vault: '/v', extra: 1 }, /unknown journal setting: extra/],
    [{ vault: '/v', spaces: { Work: ['/w'] } }, /lowercase name/],
    [{ vault: '/v', spaces: { work: ['w'] } }, /lowercase name/],
    [{ vault: '/v', push: 'yes' }, /push must be boolean/],
    [{ vault: '/v', source: '../notes' }, /relative directory/],
    [{ vault: '/v', remote: '--upload-pack=x' }, /git URL/],
    // Git resolves a relative remote from wherever it runs, so clone and push would differ.
    [{ vault: '/v', remote: '../remote.git' }, /absolute path/],
    [{ vault: '/v', remote: 'remote.git' }, /absolute path/],
  ] as const) {
    assert.throws(() => journalSettings(input), message);
  }
  for (const remote of ['git@github.com:me/brain.git', 'https://example.invalid/b.git', '/r.git']) {
    assert.equal(journalSettings({ vault: '/v', remote }).remote, remote);
  }
  assert.equal(
    journalSettings({ vault: '/v', remote: '~/r.git' }).remote,
    resolve(homedir(), 'r.git'),
  );
  assert.equal(personalSettings({}).journal, null);
  assert.equal(personalSettings({ journal: { vault: '/v' } }).journal!.vault, '/v');
  const root = repo(t);
  writeFileSync(join(root, '.halvard.json'), JSON.stringify({ journal: { vault: '/v' } }));
  assert.throws(() => loadProject(root), /unknown workflow option: journal/);
});

test('journal-init creates each space, adopts a plain folder and never overwrites a file', (t) => {
  const path = join(temp(t, 'journal-vault-'), 'brain');
  personal(t, { vault: path, spaces: { work: ['/nowhere'] } });
  const first = initVault();
  assert.equal(first.cloned, false);
  for (const file of [
    '.git',
    '.halvard-vault',
    'CLAUDE.md',
    'work/index.md',
    'work/log.md',
    'work/wiki/now.md',
    'personal/raw/journals/.gitkeep',
    'personal/raw/processed/.gitkeep',
    'personal/wiki/tickets/.gitkeep',
  ]) {
    assert.ok(existsSync(join(path, file)), file);
  }
  assert.match(
    readFileSync(join(path, 'CLAUDE.md'), 'utf8'),
    /karpathy\/442a6bf555914893e9891c11519de94f/,
  );
  writeFileSync(join(path, 'CLAUDE.md'), 'my own schema\n');
  assert.deepEqual(initVault().created, []);
  assert.equal(readFileSync(join(path, 'CLAUDE.md'), 'utf8'), 'my own schema\n');

  // An existing folder of notes is adopted as it is.
  const notes = join(temp(t, 'journal-notes-'), 'notes');
  mkdirSync(notes);
  writeFileSync(join(notes, 'idea.md'), 'idea\n');
  personal(t, { vault: notes });
  assert.ok(initVault().created.includes('.halvard-vault'));
  assert.equal(readFileSync(join(notes, 'idea.md'), 'utf8'), 'idea\n');
});

test("personal.json rejects a vault in or around Halvard's data folders, links included", (t) => {
  // A link to Halvard's data counts as Halvard's data, even when the vault does not exist yet.
  const link = join(temp(t, 'journal-link-'), 'data');
  symlinkSync(dataRoot(), link);
  for (const path of [
    join(dataRoot(), 'brain'),
    join(workspaceRoot(), 'brain'),
    dirname(dataRoot()),
    join(link, 'brain'),
    // A case-insensitive filesystem would put these inside the data folder, which need
    // not exist yet.
    join(dirname(dataRoot()), basename(dataRoot()).toUpperCase(), 'brain'),
    join(dataRoot().toUpperCase(), 'missing', 'brain'),
    // Workflow state lives outside the data folder.
    join(stateRoot(), 'brain'),
  ]) {
    assert.throws(() => personalSettings({ journal: { vault: path } }), /data folders/, path);
  }
  const root = repo(t);
  personal(t, { vault: join(dataRoot(), 'brain') });
  assert.throws(() => loadProject(root), /data folders/);
});

test('journal-init adopts an existing Git repository only when told to', (t) => {
  const path = join(temp(t, 'journal-adopt-'), 'brain');
  mkdirSync(path);
  git(path, ['init', '-q']);
  personal(t, { vault: path });
  assert.throws(() => initVault(), /journal-init --adopt/);
  assert.equal(existsSync(join(path, '.halvard-vault')), false);
  assert.ok(initVault(undefined, undefined, true).created.includes('.halvard-vault'));
  // Once adopted, it stays a vault.
  assert.deepEqual(initVault().created, []);
});

test('the vault stays private', (t) => {
  const root = repo(t);
  const path = vault(t);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  execFileSync('chmod', ['755', path]);
  assert.throws(() => ingestTask(root, 'cart'), /readable by other users/);
  assert.throws(() => commitVault('x'), /readable by other users/);
  initVault();
  ingestTask(root, 'cart');
  const mode = (file: string) => (statSync(file).mode & 0o777).toString(8);
  assert.equal(mode(path), '700');
  assert.equal(mode(join(path, 'personal/raw/journals/shop/cart/halvard/task.md')), '600');
});

test('journal-init refuses a vault inside another repository or overlapping its own', (t) => {
  const root = repo(t);
  personal(t, { vault: join(root, 'brain') });
  assert.throws(() => initVault(undefined, root), /overlaps the repository/);
  assert.throws(() => initVault(), /inside the Git repository/);
  // A project rooted by .halvard.json without Git counts too.
  const plain = join(temp(t, 'journal-plain-project-'), 'app');
  mkdirSync(plain);
  writeFileSync(join(plain, '.halvard.json'), '{}');
  personal(t, { vault: join(plain, 'brain') });
  assert.throws(() => initVault(undefined, plain), /overlaps the repository/);
  personal(t, { vault: root });
  assert.throws(() => initVault(undefined, join(root, '.halvard.json', '..')), /overlaps/);
});

test('journal-init clones the remote when the vault folder is missing', async (t) => {
  const dir = temp(t, 'journal-remote-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const seed = join(dir, 'seed');
  git(dir, ['clone', '-q', remote, seed]);
  writeFileSync(join(seed, 'CLAUDE.md'), 'shared schema\n');
  git(seed, ['add', '.']);
  git(seed, ['commit', '-qm', 'seed']);
  git(seed, ['push', '-q', 'origin', 'HEAD']);
  const path = join(dir, 'second-machine');
  personal(t, { vault: path, remote });
  const result = initVault();
  assert.equal(result.cloned, true);
  assert.equal(readFileSync(join(path, 'CLAUDE.md'), 'utf8'), 'shared schema\n');
  assert.ok(existsSync(join(path, 'personal/wiki/now.md')));
  // The clone was private from its first file.
  assert.equal((statSync(join(path, 'CLAUDE.md')).mode & 0o777).toString(8), '600');

  // Two inits at once for a missing vault both succeed on one clone.
  const third = join(dir, 'third-machine');
  personal(t, { vault: third, remote });
  const init = () =>
    new Promise<number | null>((done) =>
      spawn(process.execPath, [resolve(pluginRoot, 'bin/halvard.ts'), 'journal-init'], {
        cwd: dir,
        stdio: 'ignore',
      }).on('exit', done),
    );
  assert.deepEqual(await Promise.all([init(), init()]), [0, 0]);
  assert.equal(readFileSync(join(third, 'CLAUDE.md'), 'utf8'), 'shared schema\n');
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.startsWith('third-machine')),
    ['third-machine'],
  );
});

test('ingest copies notes, team files, run log and retro entries, never deleting', async (t) => {
  const parent = temp(t, 'journal-work-');
  const root = repo(t, parent);
  const path = vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  await runGate(root, sessionKey(root, 'claude', 's1'));
  mkdirSync(join(root, 'docs/tickets/cart'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/cart/01-plan.md'), 'plan v1\n');
  // A hidden note is listed, not copied; Finder's folder data is neither.
  writeFileSync(join(root, 'docs/tickets/cart/.draft.md'), 'draft\n');
  writeFileSync(join(root, 'docs/tickets/cart/.DS_Store'), 'finder\n');
  writeFileSync(join(root, 'docs/tickets/cart-qa.md'), 'qa notes\n');
  // Another task whose id starts with this one is not this task's notes.
  writeFileSync(join(root, 'docs/tickets/cartography.md'), 'other task\n');
  // A link out of the notes folder brings nothing in.
  const secret = join(temp(t, 'journal-secret-'), 'secret.md');
  writeFileSync(secret, 'secret\n');
  symlinkSync(secret, join(root, 'docs/tickets/cart/02-link.md'));
  const team = join(workspaceRoot(), 'shop/cart');
  writeFileSync(join(team, 'codex-review-round1.md'), 'review\n');
  writeFileSync(join(team, 'gate-1.log'), 'TOKEN=abc\n');
  // The note matcher takes any extension, but not a longer key.
  writeFileSync(join(root, 'docs/tickets/cart.txt'), 'plain notes\n');
  // A line feed after the separator is still part of a note's name.
  writeFileSync(join(root, 'docs/tickets/cart-\nqa.md'), 'odd name\n');
  // A reviewer writes finding locations, so only their severities reach the vault.
  writeEvent(root, 'review', {
    task: 'cart',
    verdict: 'blocked',
    findings: [{ severity: 'blocking', location: 'TOKEN=abc' }],
  });
  writeFileSync(join(root, 'docs/tickets/cart2.md'), 'another ticket\n');
  mkdirSync(retroLogRoot(), { recursive: true });
  const retroLog = join(retroLogRoot(), 'claude-retro-log.md');
  const heading = retroHeading(root, 'cart');
  writeFileSync(
    retroLog,
    `# Retro log\n\n## 2026-11-20 ${heading}\n\n- gate-flake: note\n\n## 2026-11-20 ${retroHeading(root, 'cart-v2')}\n\n- near match\n\n## 2026-11-20 | repo: shop | task: cart | id: 0123456789abcdef\n\n- another checkout named shop\n\n## 2026-11-20 shop cart\n\n- no repository id\n`,
  );
  t.after(() => rmSync(retroLog, { force: true }));
  // A retro log left at the workspace root by an older version still counts.
  const legacy = join(workspaceRoot(), 'codex-retro-log.md');
  writeFileSync(legacy, `## 2026-11-19 ${heading}\n\n- from codex\n`);
  t.after(() => rmSync(legacy, { force: true }));

  const first = ingestTask(root, 'cart');
  const dest = join(path, 'work/raw/journals/shop/cart');
  assert.equal(first.space, 'work');
  assert.equal(first.journal, dest);
  assert.match(first.page, /\/work\/wiki\/tickets\/shop-[0-9a-f]{6}--cart\.md$/);
  assert.equal(
    readFileSync(join(dest, 'halvard/task.md'), 'utf8'),
    readFileSync(join(root, 'docs/tasks/cart.md'), 'utf8'),
  );
  assert.equal(readFileSync(join(dest, '01-plan.md'), 'utf8'), 'plan v1\n');
  assert.equal(readFileSync(join(dest, 'cart-qa.md'), 'utf8'), 'qa notes\n');
  assert.equal(readFileSync(join(dest, 'cart.txt'), 'utf8'), 'plain notes\n');
  assert.equal(readFileSync(join(dest, 'cart-\nqa.md'), 'utf8'), 'odd name\n');
  assert.equal(existsSync(join(dest, 'cart2.md')), false);
  assert.equal(existsSync(join(dest, 'cartography.md')), false);
  assert.equal(existsSync(join(dest, '02-link.md')), false);
  assert.equal(readFileSync(join(dest, 'halvard/team/codex-review-round1.md'), 'utf8'), 'review\n');
  assert.equal(existsSync(join(dest, 'halvard/team/gate-1.log')), false);
  assert.equal(existsSync(join(dest, 'halvard/team/.repo')), false);
  const events = readFileSync(join(dest, 'halvard/events.jsonl'), 'utf8');
  assert.match(events, /"kind":"gate"/);
  // Session keys and reasons stay in Halvard's log.
  assert.doesNotMatch(events, /"session"|"reason"|"step"|TOKEN/);
  assert.match(events, /"findings":\["blocking"\]/);
  const retro = readFileSync(join(dest, 'halvard/retro/claude.md'), 'utf8');
  assert.match(retro, /gate-flake/);
  assert.doesNotMatch(retro, /near match|another checkout|no repository id/);
  // An entry without a repository id may be another checkout's, so it is only reported.
  assert.deepEqual(
    first.skipped.filter((line) => line.startsWith('retro-logs/')),
    [
      `retro-logs/claude-retro-log.md: 1 entries naming shop and cart without a repository id; if they are this repository's, rerun with --adopt-retros or end each heading with "| id: ${repositoryIdentity(root)}"`,
    ],
  );
  assert.ok(first.skipped.includes('docs/tickets/cart/.draft.md (hidden)'));
  assert.equal(existsSync(join(dest, '.draft.md')), false);
  assert.equal(
    first.skipped.some((line) => line.includes('.DS_Store')),
    false,
  );
  assert.match(readFileSync(join(dest, 'halvard/retro/codex.md'), 'utf8'), /from codex/);
  // The repository is named by a digest, never by its folder or remote.
  assert.match(readFileSync(join(dest, 'halvard/repository'), 'utf8'), /^[0-9a-f]{16}\n$/);
  assert.match(readFileSync(join(path, 'work/log.md'), 'utf8'), /\] ingest \| cart \(shop\)\n$/);

  writeFileSync(join(root, 'docs/tickets/cart/01-plan.md'), 'plan v2\n');
  unlinkSync(join(root, 'docs/tickets/cart-qa.md'));
  const second = ingestTask(root, 'cart');
  assert.ok(second.copied.includes('docs/tickets/cart/01-plan.md'));
  assert.ok(second.unchanged.includes('docs/tasks/cart.md'));
  assert.equal(readFileSync(join(dest, '01-plan.md'), 'utf8'), 'plan v2\n');
  assert.equal(readFileSync(join(dest, 'cart-qa.md'), 'utf8'), 'qa notes\n');

  // The user can claim entries without an id. Another task's entry, or one with another
  // repository's id, stays out.
  const adopted = ingestTask(root, 'cart', true);
  const claimed = readFileSync(join(dest, 'halvard/retro/claude.md'), 'utf8');
  assert.match(claimed, /gate-flake/);
  assert.match(claimed, /no repository id/);
  assert.doesNotMatch(claimed, /near match|another checkout/);
  assert.equal(
    adopted.skipped.some((line) => line.startsWith('retro-logs/')),
    false,
  );
});

test('with the task directory as source, the task file is copied once', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tasks' });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  writeFileSync(join(root, 'docs/tasks/cart-notes.md'), 'notes\n');
  ingestTask(root, 'cart');
  const dest = join(path, 'personal/raw/journals/shop/cart');
  assert.ok(existsSync(join(dest, 'halvard/task.md')));
  assert.equal(existsSync(join(dest, 'cart.md')), false);
  assert.equal(readFileSync(join(dest, 'cart-notes.md'), 'utf8'), 'notes\n');
});

test('something in the way of a copy stops ingest without logging it', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const dest = join(path, 'personal/raw/journals/shop/cart');
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, 'halvard'), 'a file where a folder goes\n');
  assert.throws(() => ingestTask(root, 'cart'), /not a plain folder/);
  assert.equal(
    readFileSync(join(path, 'personal/log.md'), 'utf8').includes('ingest | cart'),
    false,
  );
  // A link where a copy goes stops ingest too.
  rmSync(join(dest, 'halvard'));
  mkdirSync(join(dest, 'halvard'));
  symlinkSync(join(root, '.halvard.json'), join(dest, 'halvard/task.md'));
  assert.throws(() => ingestTask(root, 'cart'), /not a regular file/);
  rmSync(join(dest, 'halvard/task.md'));
  // Names that differ only in case are one destination on a case-insensitive vault.
  mkdirSync(join(root, 'docs/tickets/cart'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/cart-Notes.md'), 'one\n');
  writeFileSync(join(root, 'docs/tickets/cart/cart-notes.md'), 'two\n');
  assert.throws(() => ingestTask(root, 'cart'), /would share/);
  assert.equal(existsSync(join(dest, 'cart-notes.md')), false);
});

test('a tracker key gets one page for every repository, and spaces match by folder', (t) => {
  const root = repo(t);
  const path = vault(t, { spaces: { all: ['/'] }, source: 'docs/tickets' });
  mkdirSync(join(root, 'docs/tickets'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-4804.md'), 'note\n');
  const result = ingestTask(root, 'VIS-4804');
  assert.equal(result.space, 'all');
  assert.equal(result.page, join(path, 'all/wiki/tickets/VIS-4804.md'));
  assert.ok(existsSync(join(path, 'all/raw/journals/shop/VIS-4804/VIS-4804.md')));
});

test('tasks with a tracker key share its journal, each in a folder of its own', (t) => {
  const parent = temp(t, 'journal-work-');
  const root = repo(t, parent);
  const path = vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  const notes = () => {
    mkdirSync(join(root, 'docs/tickets/VIS-4804'), { recursive: true });
    writeFileSync(join(root, 'docs/tickets/VIS-4804/01-plan.md'), 'plan\n');
    writeFileSync(join(root, 'docs/tickets/VIS-4804-qa.md'), 'qa\n');
    // Notes named after the task id are not the ticket's.
    writeFileSync(join(root, 'docs/tickets/vis-4804-local.md'), 'local\n');
  };
  startTask(root, { id: 'vis-4804', title: 'Feature', author: 'claude', ticket: 'VIS-4804' });
  notes();
  writeFileSync(join(workspaceRoot(), 'shop/vis-4804/claude-notes.md'), 'team\n');
  writeEvent(root, 'gate', { task: 'vis-4804', passed: true });
  const first = ingestTask(root, 'vis-4804');
  const dest = join(path, 'work/raw/journals/shop/VIS-4804');
  assert.equal(first.journal, dest);
  assert.equal(first.page, join(path, 'work/wiki/tickets/VIS-4804.md'));
  assert.equal(readFileSync(join(dest, '01-plan.md'), 'utf8'), 'plan\n');
  assert.equal(readFileSync(join(dest, 'VIS-4804-qa.md'), 'utf8'), 'qa\n');
  assert.equal(existsSync(join(dest, 'vis-4804-local.md')), false);
  assert.equal(
    readFileSync(join(dest, 'halvard/vis-4804/task.md'), 'utf8'),
    readFileSync(join(root, 'docs/tasks/vis-4804.md'), 'utf8'),
  );
  assert.equal(readFileSync(join(dest, 'halvard/vis-4804/team/claude-notes.md'), 'utf8'), 'team\n');
  assert.match(readFileSync(join(dest, 'halvard/vis-4804/events.jsonl'), 'utf8'), /"kind":"gate"/);
  assert.equal(
    readFileSync(join(dest, 'halvard/vis-4804/task-file'), 'utf8'),
    'docs/tasks/vis-4804.md\n',
  );
  assert.equal(existsSync(join(dest, 'halvard/task.md')), false);
  assert.equal(existsSync(join(dest, 'halvard/task-file')), false);
  const before = readFileSync(join(dest, 'halvard/vis-4804/task.md'), 'utf8');

  // A second task of the same ticket, started from a clean tree.
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'first task']);
  startTask(root, { id: 'vis-4804-fix', title: 'Fix', author: 'claude', ticket: 'VIS-4804' });
  notes();
  const second = ingestTask(root, 'docs/tasks/vis-4804-fix.md');
  assert.equal(second.journal, dest);
  assert.equal(second.page, first.page);
  assert.ok(existsSync(join(dest, 'halvard/vis-4804-fix/task.md')));
  assert.equal(readFileSync(join(dest, 'halvard/vis-4804/task.md'), 'utf8'), before);
  assert.equal(
    readdirSync(join(dest, 'halvard')).sort().join(','),
    'repository,vis-4804,vis-4804-fix',
  );
});

test('the reminder for a keyed task leads to the ingest under its key', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  startTask(root, { id: 'vis-4804', title: 'Feature', author: 'claude', ticket: 'VIS-4804' });
  writeEvent(root, 'gate', { task: 'vis-4804', passed: true });
  const note = journalMilestone(loadProject(root), 'claude');
  assert.match(note ?? '', /run its ingest for docs\/tasks\/vis-4804\.md now/);
  const result = ingestTask(root, 'docs/tasks/vis-4804.md');
  assert.equal(result.page, join(path, 'personal/wiki/tickets/VIS-4804.md'));
  assert.ok(existsSync(join(result.journal, 'halvard/vis-4804/task.md')));
});

test('a keyed task refuses a journal that holds a task without a key', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  startTask(root, { id: 'vis-4804', title: 'Feature', author: 'claude', ticket: 'VIS-4804' });
  const dest = join(path, 'personal/raw/journals/shop/VIS-4804');
  mkdirSync(join(dest, 'halvard'), { recursive: true });
  writeFileSync(join(dest, 'halvard/task-file'), 'docs/tasks/other.md\n');
  rmSync(join(path, 'personal/raw/processed/.gitkeep'));
  assert.throws(() => ingestTask(root, 'vis-4804'), /without a tracker key/);
  assert.equal(existsSync(join(path, 'personal/raw/processed/.gitkeep')), false);
  assert.equal(existsSync(join(dest, 'halvard/vis-4804')), false);
  assert.equal(existsSync(join(dest, 'halvard/repository')), false);
  assert.equal(
    readFileSync(join(path, 'personal/log.md'), 'utf8').includes('ingest | vis-4804'),
    false,
  );
});

test('ingest refuses a keyed task id that the journal folder keeps for itself', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  const dest = join(path, 'personal/raw/journals/shop/VIS-4804');
  for (const id of ['repository', 'task-file', 'team', 'retro']) {
    // task-start refuses these ids with a key, so the key is added to the metadata by hand.
    startTask(root, { id, title: 'Reserved', author: 'claude' });
    const file = join(root, `docs/tasks/${id}.md`);
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('"small"', '"ticket":"VIS-4804","small"'),
    );
    assert.throws(() => ingestTask(root, `docs/tasks/${id}.md`), /keeps that name/);
    assert.equal(existsSync(dest), false);
    git(root, ['add', '-A']);
    git(root, ['commit', '-qm', id]);
  }
});

test('with the task directory as source, a keyed task copies the notes named after its key', (t) => {
  const root = repo(t);
  const path = vault(t);
  startTask(root, { id: 'checkout-fix', title: 'Fix', author: 'claude', ticket: 'STR-1234' });
  writeFileSync(join(root, 'docs/tasks/STR-1234-qa.md'), 'qa\n');
  writeFileSync(join(root, 'docs/tasks/STR-12345.md'), 'other\n');
  const result = ingestTask(root, 'docs/tasks/checkout-fix.md');
  assert.equal(readFileSync(join(result.journal, 'STR-1234-qa.md'), 'utf8'), 'qa\n');
  assert.equal(existsSync(join(result.journal, 'STR-12345.md')), false);
  assert.equal(
    existsSync(join(path, 'personal/raw/journals/shop/STR-1234/checkout-fix.md')),
    false,
  );
});

test('ingest reads a task file without needing its base commit', (t) => {
  const root = repo(t);
  const path = vault(t);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const file = join(root, 'docs/tasks/cart.md');
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(/"base":"[0-9a-f]+"/, `"base":"${'0'.repeat(40)}"`),
  );
  ingestTask(root, 'docs/tasks/cart.md');
  assert.ok(existsSync(join(path, 'personal/raw/journals/shop/cart/halvard/task.md')));
});

test('ingest refuses unsafe vaults, foreign workspaces and clashing journals', (t) => {
  const root = repo(t);
  personal(t, null);
  assert.throws(() => ingestTask(root, 'ghost'), /no journal in personal.json/);
  const path = vault(t, { source: 'docs/tickets' });
  assert.throws(() => ingestTask(root, 'ghost'), /nothing to ingest for ghost/);
  assert.throws(() => ingestTask(root, '../escape'), /task id or ticket key/);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });

  // A link inside the vault would lead the write elsewhere.
  const elsewhere = temp(t, 'journal-elsewhere-');
  symlinkSync(elsewhere, join(path, 'personal/raw/journals/shop'));
  assert.throws(() => ingestTask(root, 'cart'), /is not a plain folder/);
  unlinkSync(join(path, 'personal/raw/journals/shop'));

  // A note folder named halvard would mix with Halvard's own files.
  mkdirSync(join(root, 'docs/tickets/cart/halvard'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/cart/halvard/x.md'), 'x\n');
  assert.throws(() => ingestTask(root, 'cart'), /keeps for Halvard's own files/);
  rmSync(join(root, 'docs/tickets/cart/halvard'), { recursive: true });

  // A workspace another checkout owns is not this task's.
  const marker = join(workspaceRoot(), 'shop/cart/.repo');
  writeFileSync(marker, '/somewhere/else/shop\n');
  assert.throws(() => ingestTask(root, 'cart'), /belongs to another repository/);
  writeFileSync(marker, `${root}\n`);

  ingestTask(root, 'cart');
  writeFileSync(
    join(path, 'personal/raw/journals/shop/cart/halvard/repository'),
    '0123456789abcdef\n',
  );
  assert.throws(() => ingestTask(root, 'cart'), /from another repository/);

  // A folder that journal-init never adopted is not a vault.
  const plain = join(temp(t, 'journal-plain-'), 'plain');
  mkdirSync(plain);
  personal(t, { vault: plain });
  assert.throws(() => ingestTask(root, 'cart'), /not a journal vault/);
});

test('journal-commit commits only the journal and pushes only with push set', (t) => {
  const dir = temp(t, 'journal-push-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const path = vault(t);
  writeFileSync(join(path, 'private.txt'), 'mine\n');
  const local = commitVault('init vault');
  assert.ok(local.commit);
  assert.equal(local.pushed, false);
  assert.match(git(path, ['status', '--porcelain']), /\?\? private\.txt/);
  git(path, ['add', 'private.txt']);
  assert.throws(() => commitVault('again'), /staged changes outside the journal \(private\.txt\)/);
  // A staged rename of a committed outside file into a space still shows its old path.
  git(path, ['commit', '-qm', 'outside file']);
  git(path, ['mv', 'private.txt', 'personal/wiki/moved.md']);
  assert.throws(() => commitVault('again'), /outside the journal \(private\.txt\)/);
  git(path, ['mv', 'personal/wiki/moved.md', 'private.txt']);
  // A commit made while push was off is published by the next commit run, even with
  // nothing new to commit.
  writeFileSync(join(path, 'personal/wiki/now.md'), 'local only\n');
  assert.equal(commitVault('local').pushed, false);

  personal(t, { vault: path, push: true });
  assert.throws(() => commitVault('x'), /journal.push needs journal.remote/);
  personal(t, { vault: path, push: true, remote });
  git(path, ['remote', 'add', 'origin', remote]);
  // A push URL that differs from the fetch URL would publish elsewhere.
  git(path, ['remote', 'set-url', '--push', 'origin', join(dir, 'elsewhere.git')]);
  const head = git(path, ['rev-parse', 'HEAD']);
  writeFileSync(join(path, 'personal/wiki/now.md'), 'before push\n');
  assert.throws(() => commitVault('x'), /must fetch from and push only to journal.remote/);
  assert.equal(git(path, ['rev-parse', 'HEAD']), head);
  git(path, ['remote', 'set-url', '--push', 'origin', remote]);
  // A URL rewrite that redirects a newly added origin is refused too.
  git(path, ['remote', 'remove', 'origin']);
  git(path, ['config', `url.${join(dir, 'elsewhere.git')}.insteadOf`, remote]);
  assert.throws(() => commitVault('x'), /a Git URL rewrite/);
  assert.equal(git(path, ['rev-parse', 'HEAD']), head);
  git(path, ['config', '--unset', `url.${join(dir, 'elsewhere.git')}.insteadOf`]);
  // The first push would also publish the earlier commit of private.txt, so it stops.
  assert.throws(
    () => commitVault('first push'),
    /committed locally, but the push would publish commits that change files outside the journal \(private\.txt\)/,
  );
  assert.equal(git(remote, ['for-each-ref']).trim(), '');
  // Once the user publishes that history, journal-commit publishes the commits after it.
  const branch = git(path, ['symbolic-ref', '--short', 'HEAD']).trim();
  git(path, ['push', '-q', 'origin', `HEAD~2:refs/heads/${branch}`]);
  const retry = commitVault('first push');
  assert.equal(retry.pushed, true);
  assert.match(git(remote, ['log', '--oneline', '--all']), /local/);
  // Another machine pushes first; this one rebases onto it before pushing.
  const other = join(dir, 'other');
  // The vault branch follows the machine's init.defaultBranch, not the remote's HEAD.
  git(dir, ['clone', '-q', '-b', retry.branch!, remote, other]);
  writeFileSync(join(other, 'personal/wiki/elsewhere.md'), 'from the other machine\n');
  git(other, ['add', '.']);
  git(other, ['commit', '-qm', 'other machine']);
  git(other, ['push', '-q', 'origin', 'HEAD']);
  writeFileSync(join(path, 'personal/wiki/now.md'), 'changed\n');
  const pushed = commitVault('update now');
  assert.equal(pushed.pushed, true);
  assert.equal(pushed.commit, git(path, ['rev-parse', '--short', 'HEAD']).trim());
  assert.ok(existsSync(join(path, 'personal/wiki/elsewhere.md')));
  assert.match(
    git(remote, ['log', '--oneline', '-2', pushed.branch!]),
    /update now[\s\S]*other machine/,
  );
  const again = commitVault('again');
  assert.equal(again.note, 'nothing to commit');
  assert.equal(again.pushed, false);
  assert.throws(() => commitVault('two\nlines'), /one line/);
});

test('journal-commit leaves ignored derived files out but not ignored pages or raw copies', (t) => {
  const path = vault(t);
  // A tool's cache that the vault ignores on purpose stays out of the commit.
  writeFileSync(
    join(path, '.gitignore'),
    '*/wiki/graphify-out/\n*/wiki/ignored.md\n*/wiki/ignored.markdown\n*/raw/ignored/\n',
  );
  mkdirSync(join(path, 'personal/wiki/graphify-out/cache'), { recursive: true });
  writeFileSync(join(path, 'personal/wiki/graphify-out/cache/entry.json'), '{}\n');
  const result = commitVault('first');
  assert.ok(result.commit);
  assert.equal(git(path, ['ls-files', 'personal/wiki/graphify-out']).trim(), '');
  // An ignored page or raw copy would silently miss the commit, so nothing is committed.
  writeFileSync(join(path, 'personal/wiki/ignored.md'), 'page\n');
  writeFileSync(join(path, 'personal/wiki/now.md'), 'changed\n');
  assert.throws(
    () => commitVault('page'),
    /Git ignores journal files .*personal\/wiki\/ignored\.md/,
  );
  rmSync(join(path, 'personal/wiki/ignored.md'));
  writeFileSync(join(path, 'personal/wiki/ignored.markdown'), 'page\n');
  assert.throws(() => commitVault('page'), /personal\/wiki\/ignored\.markdown/);
  rmSync(join(path, 'personal/wiki/ignored.markdown'));
  mkdirSync(join(path, 'personal/raw/ignored'), { recursive: true });
  writeFileSync(join(path, 'personal/raw/ignored/events.json'), '{}\n');
  assert.throws(() => commitVault('raw'), /personal\/raw\/ignored\/events\.json/);
  assert.equal(git(path, ['rev-list', '--count', 'HEAD']).trim(), '1');
});

test('journal-commit handles adopted vaults with unusual Git setups', (t) => {
  const dir = temp(t, 'journal-adopted-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const path = vault(t);
  personal(t, { vault: path, push: true, remote });
  // An ignore rule would leave journal files out of the commit, so nothing is committed.
  writeFileSync(join(path, '.git/info/exclude'), '*\n');
  assert.throws(
    () => commitVault('nothing yet'),
    /Git ignores journal files the commit would leave out \(AGENTS\.md, CLAUDE\.md/,
  );
  assert.throws(() => git(path, ['rev-parse', '--verify', '-q', 'HEAD']));
  // Ignored dotfiles, such as .DS_Store, may stay out.
  writeFileSync(join(path, '.git/info/exclude'), '.DS_Store\n');
  writeFileSync(join(path, 'personal/.DS_Store'), 'finder\n');

  // A staged gitlink outside the journal shows even when Git ignores submodules.
  git(path, ['config', 'diff.ignoreSubmodules', 'all']);
  const sha = git(dir, ['--git-dir', remote, 'hash-object', '-t', 'blob', '--stdin']).trim();
  git(path, ['update-index', '--add', '--cacheinfo', `160000,${sha},sub`]);
  assert.throws(() => commitVault('x'), /outside the journal \(sub\)/);
  git(path, ['rm', '-q', '--cached', 'sub']);

  // A fetch refspec that keeps the branch outside refs/remotes still publishes and retries.
  assert.equal(git(path, ['remote', 'get-url', 'origin']).trim(), remote);
  git(path, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/custom/*']);
  // push.followTags would publish an annotated tag and its message with the branch.
  git(path, ['config', 'push.followTags', 'true']);
  git(path, ['commit', '-q', '--allow-empty', '-m', 'tagged']);
  git(path, ['tag', '-a', 'private', '-m', 'private message']);
  assert.equal(commitVault('first').pushed, true);
  assert.equal(git(path, ['ls-remote', '--tags', 'origin']).trim(), '');
  writeFileSync(join(path, 'personal/wiki/now.md'), 'second\n');
  const second = commitVault('second');
  assert.equal(second.pushed, true);
  assert.match(git(remote, ['log', '--oneline', '-1', second.branch!]), /second/);
  assert.equal(commitVault('again').pushed, false);
});

const postWrite = (root: string, file = 'a.txt', is_error = false) =>
  handle('claude', {
    cwd: root,
    session_id: 's1',
    hook_event_name: 'PostToolUse',
    tool_name: 'Write',
    tool_input: { file_path: file, content: 'x' },
    is_error,
  });

test('the hook tells the agent once per milestone to journal the task', async (t) => {
  const root = repo(t);
  personal(t, null);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const key = sessionKey(root, 'claude', 's1');
  const runner = resolve(pluginRoot, 'bin/halvard.ts');
  const command = `node ${quote(runner)} gate ${key}`;
  // The real gate command, and the hook that follows it.
  const run = (exit: number) => {
    const config = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8'));
    config.gate = [process.execPath, '-e', `process.exit(${exit})`];
    writeFileSync(join(root, '.halvard.json'), JSON.stringify(config));
    const result = spawnSync(process.execPath, [runner, 'gate', key], { cwd: root });
    assert.equal(result.status, exit ? 1 : 0);
  };
  const hook = () =>
    handle('claude', {
      cwd: root,
      session_id: 's1',
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command },
    });
  run(0);
  assert.equal((await hook()).context, undefined);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  // Failed gates reach nothing.
  rmSync(join(repoLogDirectory(root), 'cart', 'events.jsonl'), { force: true });
  run(1);
  assert.equal((await hook()).context, undefined);
  run(1);
  assert.equal((await hook()).context, undefined);
  // An edit that names no task file claims nothing, even after a pass.
  run(0);
  assert.equal((await postWrite(root)).context, undefined);
  // Two hooks at once remind only once.
  const both = await Promise.all([hook(), hook()]);
  const notes = both.map((result) => result.context).filter(Boolean);
  assert.equal(notes.length, 1);
  assert.match(notes[0]!, /Halvard journal: task cart reached a passing gate\./);
  assert.match(notes[0]!, /halvard-journal/);
  // A repeated passing gate does not remind again.
  run(0);
  assert.equal((await hook()).context, undefined);

  // Done counts only once the task file reads done, and only after a call that succeeded.
  const task = join(root, 'docs/tasks/cart.md');
  assert.equal((await postWrite(root, 'docs/tasks/cart.md')).context, undefined);
  writeFileSync(task, readFileSync(task, 'utf8').replace('**Status:** open.', '**Status:** done.'));
  assert.equal((await postWrite(root, 'docs/tasks/cart.md', true)).context, undefined);
  assert.match((await postWrite(root, 'docs/tasks/cart.md')).context ?? '', /reached done/);
});

test('done is the status line of a task the edit names, even without a run log', async (t) => {
  const root = repo(t);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const task = join(root, 'docs/tasks/cart.md');
  rmSync(repoLogDirectory(root), { recursive: true, force: true });
  // A done line in an example does not finish an open task.
  writeFileSync(task, `${readFileSync(task, 'utf8')}\n\`\`\`\n**Status:** done.\n\`\`\`\n`);
  assert.equal((await postWrite(root, 'docs/tasks/cart.md')).context, undefined);
  writeFileSync(task, readFileSync(task, 'utf8').replace('**Status:** open.', '**Status:** done.'));
  // A read-only session leaves the reminder for a session that can journal.
  const plan = await handle('claude', {
    cwd: root,
    session_id: 's1',
    hook_event_name: 'PostToolUse',
    tool_name: 'Write',
    tool_input: { file_path: 'docs/tasks/cart.md', content: 'x' },
    permission_mode: 'plan',
  });
  assert.equal(plan.context, undefined);
  assert.match(
    (await postWrite(root, 'docs/tasks/cart.md')).context ?? '',
    /task cart reached done/,
  );
});

test('a review command reminds about the task it names, whatever its session', async (t) => {
  const root = repo(t);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  // A second task on the branch, its review recorded by the lead with the dev's gate key.
  writeFileSync(
    join(root, 'docs/tasks/older.md'),
    readFileSync(join(root, 'docs/tasks/cart.md'), 'utf8').replace('# Cart', '# Older'),
  );
  writeEvent(root, 'review', { task: 'older', verdict: 'pass', branch: 'feature/cart' });
  const runner = `node ${quote(resolve(pluginRoot, 'bin/halvard.ts'))}`;
  const result = await handle('claude', {
    cwd: root,
    session_id: 'lead',
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: {
      command: `${runner} review docs/tasks/older.md --author codex --reviewer claude --round 1 --gate-session dev-key`,
    },
  });
  assert.match(result.context ?? '', /task older reached a passing review/);
  assert.match(
    readFileSync(join(repoLogDirectory(root), 'older/events.jsonl'), 'utf8'),
    /"kind":"journal-offer".*"milestone":"review"/,
  );
  const again = await handle('claude', {
    cwd: root,
    session_id: 'lead',
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: {
      command: `${runner} review docs/tasks/older.md --author codex --reviewer claude --round 1 --gate-session dev-key`,
    },
  });
  assert.equal(again.context, undefined);
  // A review wrapper names its task too.
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'scripts/review.sh'), '#!/bin/sh\n');
  const config = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8'));
  writeFileSync(
    join(root, '.halvard.json'),
    JSON.stringify({ ...config, review: ['scripts/review.sh'] }),
  );
  writeFileSync(
    join(root, 'docs/tasks/third.md'),
    readFileSync(join(root, 'docs/tasks/cart.md'), 'utf8').replace('# Cart', '# Third'),
  );
  writeEvent(root, 'review', { task: 'third', verdict: 'pass', branch: 'feature/cart' });
  const wrapped = await handle('claude', {
    cwd: root,
    session_id: 'lead',
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: {
      command: 'REVIEW_GATE_SESSION=dev-key scripts/review.sh docs/tasks/third.md codex 1',
    },
  });
  assert.match(wrapped.context ?? '', /task third reached a passing review/);
});

test('the guard runs the journal commands on a protected branch but not in read-only runs', async (t) => {
  const root = repo(t);
  const runner = `node ${quote(resolve(pluginRoot, 'bin/halvard.ts'))}`;
  const call = (command: string, permission_mode?: string) =>
    handle('claude', {
      cwd: root,
      session_id: 'g1',
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command },
      ...(permission_mode ? { permission_mode } : {}),
    });
  for (const command of [
    `${runner} journal-init`,
    `${runner} journal-ingest cart`,
    `${runner} journal-commit 'cart: update'`,
  ]) {
    assert.equal((await call(command)).decision, undefined, command);
    const plan = await call(command, 'plan');
    assert.equal(plan.decision, 'deny', command);
    assert.match(plan.reason ?? '', /outside plan, review and unattended runs/);
  }
  for (const flag of ['HALVARD_REVIEW', 'HALVARD_UNATTENDED']) {
    process.env[flag] = '1';
    try {
      for (const verb of ['journal-init', 'journal-ingest cart', "journal-commit 'x'"]) {
        assert.equal((await call(`${runner} ${verb}`)).decision, 'deny', `${flag} ${verb}`);
      }
    } finally {
      delete process.env[flag];
    }
  }
});

test('retro entries are the sections whose heading names the repository id and task', () => {
  const id = '0123456789abcdef';
  const other = 'fedcba9876543210';
  // The retro skill's heading matches on its id and task, a repository name may hold
  // spaces, and a dated subsection stays inside.
  const text = `# Log\n\n## 2026-02-01 | repo: my shop | task: cart | id: ${id}\n\nE\n\n### 2026-02-02 follow-up\n\nF\n\n## 2026-02-03 | repo: my shop | task: cart | id: ${other}\n\nG\n\n## 2026-02-04 | repo: my shop | task: cart-v2 | id: ${id}\n\nH\n`;
  assert.deepEqual(retroEntries(text, 'my shop', 'cart', id), {
    text: `## 2026-02-01 | repo: my shop | task: cart | id: ${id}\n\nE\n\n### 2026-02-02 follow-up\n\nF`,
    unattributed: 0,
  });
  assert.deepEqual(retroEntries(text, 'my shop', 'missing', id), { text: '', unattributed: 0 });

  // Headings without an id are counted when they name the repository and task, never kept.
  const legacy =
    '# Log\n\n## 2026-01-01 shop cart\n\nA\n\n## 2026-01-02 shop cart-v2\n\nC\n\n### shop cart\n\nnot an entry\n\n## 2026-01-03 shopfront cart\n\nD\n\n## 2026-01-04 | repo: shop | task: cart\n\nE\n\n## 2026-01-05 shop cart shop\n\nF\n';
  assert.deepEqual(retroEntries(legacy, 'shop', 'cart', id), { text: '', unattributed: 2 });
});

test('retro-events prints the heading that ingest finds the entry by', async (t) => {
  const root = repo(t);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const heading = (await retroEvents(root, 'cart')).retroHeading;
  assert.equal(
    heading,
    `## <YYYY-MM-DD> | repo: shop | task: cart | id: ${repositoryIdentity(root)}`,
  );
  const entry = `${heading.replace('<YYYY-MM-DD>', '2026-02-01')}\n\nE`;
  assert.equal(retroEntries(entry, 'shop', 'cart', repositoryIdentity(root)).text, entry);
});

test('ingest finds the task file under any task-file pattern and refuses an ambiguous id', (t) => {
  const root = repo(t);
  const path = vault(t);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const content = readFileSync(join(root, 'docs/tasks/cart.md'), 'utf8');
  mkdirSync(join(root, 'tasks/2026'), { recursive: true });
  writeFileSync(join(root, 'tasks/2026/cart.md'), content.replace('# Cart', '# Nested'));
  assert.throws(
    () => ingestTask(root, 'cart'),
    /cart names several task files \((?=.*docs\/tasks\/cart\.md)(?=.*tasks\/2026\/cart\.md).*\); pass the task file/,
  );
  const dest = join(path, 'personal/raw/journals/shop/cart/halvard/task.md');
  ingestTask(root, 'tasks/2026/cart.md');
  assert.match(readFileSync(dest, 'utf8'), /# Nested/);
  // The other task file of that name would overwrite this journal, so it stops.
  assert.throws(
    () => ingestTask(root, 'docs/tasks/cart.md'),
    /holds the task file tasks\/2026\/cart\.md, not docs\/tasks\/cart\.md/,
  );
  assert.match(readFileSync(dest, 'utf8'), /# Nested/);
  // A dot-folder under a pattern holds task files too.
  mkdirSync(join(root, 'tasks/.archive'));
  writeFileSync(join(root, 'tasks/.archive/old.md'), content.replace('# Cart', '# Old'));
  writeFileSync(join(root, 'docs/tasks/old.md'), content.replace('# Cart', '# Old too'));
  assert.throws(() => ingestTask(root, 'old'), /tasks\/\.archive\/old\.md/);
  rmSync(join(root, 'docs/tasks/old.md'));
  ingestTask(root, 'old');
  assert.match(
    readFileSync(join(path, 'personal/raw/journals/shop/old/halvard/task.md'), 'utf8'),
    /# Old/,
  );
  // With one task file of that name left, the id finds it wherever it is.
  rmSync(join(root, 'docs/tasks/cart.md'));
  writeFileSync(join(root, 'tasks/2026/cart.md'), content.replace('# Cart', '# Nested again'));
  ingestTask(root, 'cart');
  assert.match(readFileSync(dest, 'utf8'), /# Nested again/);
  // The hook names the task file, so the agent ingests that one.
  writeFileSync(
    join(root, 'tasks/2026/cart.md'),
    content.replace('**Status:** open.', '**Status:** done.'),
  );
  assert.match(
    journalMilestone(loadProject(root), 'claude', 'tasks/2026/cart.md') ?? '',
    /run its ingest for tasks\/2026\/cart\.md now/,
  );
});

test('two checkouts with the same relative origin have different repository ids', (t) => {
  const first = repo(t);
  const second = repo(t);
  for (const root of [first, second]) {
    git(dirname(root), ['init', '-q', '--bare', 'origin.git']);
    git(root, ['remote', 'add', 'origin', '../origin.git']);
  }
  assert.notEqual(repositoryIdentity(first), repositoryIdentity(second));
  // A remote host ignores case; its path need not.
  git(first, ['remote', 'set-url', 'origin', 'https://Example.invalid/me/brain.git']);
  git(second, ['remote', 'set-url', 'origin', 'https://example.invalid/me/brain']);
  assert.equal(repositoryIdentity(first), repositoryIdentity(second));
  git(second, ['remote', 'set-url', 'origin', 'https://example.invalid/Me/brain']);
  assert.notEqual(repositoryIdentity(first), repositoryIdentity(second));
});

test('ingest changes nothing when the space log cannot take its line', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  mkdirSync(join(root, 'docs/tickets'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/cart.md'), 'v1\n');
  ingestTask(root, 'cart');
  writeFileSync(join(root, 'docs/tickets/cart.md'), 'v2\n');
  const link = join(temp(t, 'journal-link-'), 'log.md');
  linkSync(join(path, 'personal/log.md'), link);
  assert.throws(() => ingestTask(root, 'cart'), /not a single regular file/);
  const dest = join(path, 'personal/raw/journals/shop/cart');
  assert.equal(readFileSync(join(dest, 'cart.md'), 'utf8'), 'v1\n');
  // A log that cannot be opened for appending stops it too.
  rmSync(link);
  chmodSync(join(path, 'personal/log.md'), 0o400);
  assert.throws(() => ingestTask(root, 'cart'), /EACCES/);
  chmodSync(join(path, 'personal/log.md'), 0o600);
  assert.equal(readFileSync(join(dest, 'cart.md'), 'utf8'), 'v1\n');
});

test('ingest copies a note whose name is near the filesystem limit', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  mkdirSync(join(root, 'docs/tickets'), { recursive: true });
  const name = `cart-${'x'.repeat(245)}.md`;
  writeFileSync(join(root, 'docs/tickets', name), 'long\n');
  ingestTask(root, 'cart');
  const dest = join(path, 'personal/raw/journals/shop/cart');
  assert.equal(readFileSync(join(dest, name), 'utf8'), 'long\n');
  assert.deepEqual(
    readdirSync(dest).filter((entry) => entry.endsWith('.tmp')),
    [],
  );
});

test('a reminder the run log records is not repeated when its claim file is gone', (t) => {
  const root = repo(t);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const task = join(root, 'docs/tasks/cart.md');
  writeFileSync(task, readFileSync(task, 'utf8').replace('**Status:** open.', '**Status:** done.'));
  const project = loadProject(root);
  assert.match(journalMilestone(project, 'claude', 'docs/tasks/cart.md') ?? '', /reached done/);
  const claims = join(repoLogDirectory(root), 'cart');
  for (const name of readdirSync(claims).filter((name) => name.endsWith('.claim'))) {
    rmSync(join(claims, name));
  }
  assert.equal(journalMilestone(project, 'claude', 'docs/tasks/cart.md'), null);
});

test('a reminder whose offer the run log could not record is tried again', (t) => {
  const root = repo(t);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const task = join(root, 'docs/tasks/cart.md');
  writeFileSync(task, readFileSync(task, 'utf8').replace('**Status:** open.', '**Status:** done.'));
  const project = loadProject(root);
  const log = join(repoLogDirectory(root), 'cart/events.jsonl');
  writeFileSync(log, '', { flag: 'a' });
  chmodSync(log, 0o400);
  assert.equal(journalMilestone(project, 'claude', 'docs/tasks/cart.md'), null);
  chmodSync(log, 0o600);
  assert.match(journalMilestone(project, 'claude', 'docs/tasks/cart.md') ?? '', /reached done/);
  // A task file the run log cannot name gets no reminder.
  const ticket = join(root, 'docs/tasks/VIS-4804.md');
  writeFileSync(ticket, readFileSync(task, 'utf8'));
  assert.equal(journalMilestone(project, 'claude', 'docs/tasks/VIS-4804.md'), null);
});

test('journal-commit stages deleted journal paths', (t) => {
  const path = vault(t);
  assert.ok(commitVault('init').commit);
  // A deletion already staged is the journal's own change.
  git(path, ['rm', '-q', 'AGENTS.md']);
  assert.ok(commitVault('drop agents').commit);
  // So is a whole space deleted from the worktree.
  rmSync(join(path, 'personal'), { recursive: true });
  assert.ok(commitVault('drop personal').commit);
  assert.equal(git(path, ['ls-files', 'personal', 'AGENTS.md']).trim(), '');
});

test('an ingest with nothing new writes no log line and says so', (t) => {
  const parent = temp(t, 'journal-noop-');
  const root = repo(t, parent);
  const path = vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  mkdirSync(join(root, 'docs/tickets/VIS-1'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-1/plan.md'), 'plan\n');
  assert.deepEqual(ingestTask(root, 'VIS-1').copied, ['docs/tickets/VIS-1/plan.md']);
  const log = () => readFileSync(join(path, 'work/log.md'), 'utf8');
  const before = log();
  const again = ingestTask(root, 'VIS-1');
  assert.deepEqual(again.copied, []);
  assert.match((again as { note?: string }).note ?? '', /nothing new/);
  assert.equal(log(), before);
  // The claim is still checked when nothing is new.
  writeFileSync(join(path, 'work/raw/journals/shop/VIS-1/halvard/repository'), 'other\n');
  assert.throws(() => ingestTask(root, 'VIS-1'), /from another repository/);
});

test('journal-scan lists what changed, skips the vault, and records a baseline', (t) => {
  const parent = temp(t, 'journal-scan-');
  const root = repo(t, parent);
  const path = vault(t, { source: 'docs/tickets' });
  // The vault's own folder is a space folder too, and must not be scanned as a source.
  personal(t, { vault: path, spaces: { work: [parent, dirname(path)] }, source: 'docs/tickets' });
  commitVault('init');
  mkdirSync(join(path, 'docs/tickets/VIS-9'), { recursive: true });
  writeFileSync(join(path, 'docs/tickets/VIS-9/x.md'), 'in the vault\n');
  mkdirSync(join(root, 'docs/tickets/VIS-1'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-1/plan.md'), 'plan\n');
  writeFileSync(join(root, 'docs/tickets/VIS-2-qa.md'), 'qa\n');
  writeFileSync(join(root, 'docs/tickets/README.md'), 'not a ticket\n');
  // A ticket whose notes cannot be planned is reported, not fatal.
  mkdirSync(join(root, 'docs/tickets/VIS-3/halvard'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-3/halvard/x.md'), 'x\n');
  const first = scanJournal();
  assert.deepEqual(
    first.tickets.map((ticket) => [ticket.task, ticket.fresh, ticket.changed]),
    [
      ['VIS-1', true, ['docs/tickets/VIS-1/plan.md']],
      ['VIS-2', true, ['docs/tickets/VIS-2-qa.md']],
    ],
  );
  assert.deepEqual(
    first.skipped.map((entry) => entry.task),
    ['VIS-3'],
  );
  assert.match(first.skipped[0]!.reason, /keeps for Halvard's own files/);
  assert.ok(existsSync(join(workspaceRoot(), 'journal', `baseline-${first.baseline}.json`)));
  // Scanning writes nothing to the vault.
  assert.equal(existsSync(join(path, 'work/raw/journals/shop')), false);
  rmSync(join(root, 'docs/tickets/VIS-3'), { recursive: true });
  ingestTask(root, 'VIS-1');
  ingestTask(root, 'VIS-2');
  assert.deepEqual(scanJournal().tickets, []);
  writeFileSync(join(root, 'docs/tickets/VIS-1/plan.md'), 'plan v2\n');
  const later = scanJournal();
  assert.deepEqual(
    later.tickets.map((ticket) => [ticket.task, ticket.fresh, ticket.changed]),
    [['VIS-1', false, ['docs/tickets/VIS-1/plan.md']]],
  );
  // A vault copy newer than the repository's note is flagged, so an older note never
  // silently replaces it.
  const copy = join(path, 'work/raw/journals/shop/VIS-1/plan.md');
  utimesSync(join(root, 'docs/tickets/VIS-1/plan.md'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  assert.deepEqual(scanJournal().tickets[0]!.vaultNewer, ['docs/tickets/VIS-1/plan.md']);
  utimesSync(copy, new Date(2019, 0, 1), new Date(2019, 0, 1));
  assert.deepEqual(scanJournal().tickets[0]!.vaultNewer, []);
  // A journaled task whose notes left the repository is quietly left alone.
  rmSync(join(root, 'docs/tickets/VIS-2-qa.md'));
  assert.deepEqual(
    scanJournal().skipped.map((entry) => entry.task),
    [],
  );
});

test('journal-commit with a baseline commits only what changed since the scan', (t) => {
  const path = vault(t);
  commitVault('init');
  writeFileSync(join(path, 'personal/wiki/theirs.md'), 'left by another session\n');
  const { baseline } = scanJournal();
  writeFileSync(join(path, 'personal/wiki/mine.md'), 'written by the sync\n');
  const result = commitVault('sync', undefined, { baseline });
  assert.ok(result.commit);
  assert.deepEqual(result.leftOut, ['personal/wiki/theirs.md']);
  assert.match(
    git(path, ['show', '--name-only', '--format=', 'HEAD']),
    /^personal\/wiki\/mine\.md\n$/,
  );
  assert.match(git(path, ['status', '--porcelain']), /\?\? personal\/wiki\/theirs\.md/);
  assert.equal(existsSync(join(workspaceRoot(), 'journal', `baseline-${baseline}.json`)), false);
  // A file dirty before the scan that the sync changed again is left to the user.
  const second = scanJournal().baseline;
  writeFileSync(join(path, 'personal/wiki/theirs.md'), 'changed during the sync\n');
  const head = git(path, ['rev-parse', 'HEAD']);
  assert.throws(
    () => commitVault('sync', undefined, { baseline: second }),
    /uncommitted before the sync changed again \(personal\/wiki\/theirs\.md\)/,
  );
  assert.equal(git(path, ['rev-parse', 'HEAD']), head);
  assert.throws(
    () => commitVault('x', undefined, { baseline: '../../etc' }),
    /id journal-scan printed/,
  );
  assert.throws(() => commitVault('x', undefined, { baseline: '0123456789ab' }), /no baseline/);
});

test('journal-commit refuses lines that look like secrets unless allowed', (t) => {
  const path = vault(t);
  commitVault('init');
  const token = `ghp_${'a'.repeat(36)}`;
  writeFileSync(join(path, 'personal/wiki/new.md'), `# Note\ntoken ${token}\n`);
  const head = git(path, ['rev-parse', 'HEAD']);
  assert.throws(
    () => commitVault('leak'),
    (err: Error) =>
      /personal\/wiki\/new\.md:2 \(GitHub token\)/.test(err.message) &&
      !err.message.includes(token),
  );
  assert.equal(git(path, ['rev-parse', 'HEAD']), head);
  assert.equal(git(path, ['diff', '--cached', '--name-only']), '');
  rmSync(join(path, 'personal/wiki/new.md'));
  // In a tracked file only the added lines count, with their line numbers.
  writeFileSync(join(path, 'personal/wiki/page.md'), 'one\ntwo\n');
  commitVault('page');
  writeFileSync(join(path, 'personal/wiki/page.md'), `one\ntwo\nkey AKIA${'B'.repeat(16)}\n`);
  assert.throws(() => commitVault('leak'), /personal\/wiki\/page\.md:3 \(AWS access key\)/);
  writeFileSync(join(path, 'personal/wiki/page.md'), `one\ntwo\nsts ASIA${'C'.repeat(16)}\n`);
  assert.throws(() => commitVault('leak'), /personal\/wiki\/page\.md:3 \(AWS access key\)/);
  assert.ok(commitVault('allowed', undefined, { allowSecrets: true }).commit);
});

test('a baseline commit leaves earlier staged work staged and pushes past unstaged edits', (t) => {
  const dir = temp(t, 'journal-baseline-push-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const path = vault(t);
  personal(t, { vault: path, push: true, remote });
  writeFileSync(join(path, 'personal/wiki/staged.md'), 'v1\n');
  assert.equal(commitVault('init').pushed, true);
  // Work another session left: one edit staged, one tracked edit unstaged.
  writeFileSync(join(path, 'personal/wiki/staged.md'), 'v2 staged\n');
  git(path, ['add', 'personal/wiki/staged.md']);
  writeFileSync(join(path, 'personal/wiki/now.md'), 'unstaged edit\n');
  const { baseline } = scanJournal();
  writeFileSync(join(path, 'personal/wiki/mine.md'), 'the sync wrote this\n');
  const result = commitVault('sync', undefined, { baseline });
  assert.equal(result.pushed, true);
  assert.deepEqual(git(path, ['show', '--name-only', '--format=', 'HEAD']).trim().split('\n'), [
    'personal/wiki/mine.md',
  ]);
  assert.deepEqual([...result.leftOut!].sort(), [
    'personal/wiki/now.md',
    'personal/wiki/staged.md',
  ]);
  assert.equal(git(path, ['diff', '--cached', '--name-only']).trim(), 'personal/wiki/staged.md');
  assert.equal(readFileSync(join(path, 'personal/wiki/now.md'), 'utf8'), 'unstaged edit\n');
  assert.match(git(remote, ['log', '--oneline', '-1', result.branch!]), /sync/);
});

test('the secret check reads an added line that looks like a diff header', (t) => {
  const path = vault(t);
  writeFileSync(join(path, 'personal/wiki/qa.md'), 'trace\n');
  commitVault('qa');
  writeFileSync(
    join(path, 'personal/wiki/qa.md'),
    `trace\n++ curl -H "token ghp_${'c'.repeat(36)}"\n`,
  );
  assert.throws(() => commitVault('leak'), /personal\/wiki\/qa\.md:2 \(GitHub token\)/);
});

test('journal-scan finds a keyed task whose own files changed', (t) => {
  const parent = temp(t, 'journal-scan-key-');
  const root = repo(t, parent);
  vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  commitVault('init');
  startTask(root, { id: 'checkout-fix', title: 'Fix', author: 'claude', ticket: 'VIS-42' });
  mkdirSync(join(root, 'docs/tickets'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-42.md'), 'notes\n');
  ingestTask(root, 'checkout-fix');
  assert.deepEqual(scanJournal().tickets, []);
  writeEvent(root, 'gate', { task: 'checkout-fix', passed: true });
  const found = scanJournal().tickets;
  assert.deepEqual(
    found.map((ticket) => [ticket.task, ticket.changed]),
    [['checkout-fix', ['logs/checkout-fix/events.jsonl']]],
  );
});

test('a push whose remote moved stops rather than rebase around uncommitted work', (t) => {
  const dir = temp(t, 'journal-moved-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const path = vault(t);
  personal(t, { vault: path, push: true, remote });
  const init = commitVault('init');
  // Another machine pushes an unrelated page.
  const other = join(dir, 'other');
  git(dir, ['clone', '-q', '-b', init.branch!, remote, other]);
  writeFileSync(join(other, 'personal/wiki/elsewhere.md'), 'from the other machine\n');
  git(other, ['add', '.']);
  git(other, ['commit', '-qm', 'other machine']);
  git(other, ['push', '-q', 'origin', 'HEAD']);
  // This machine has a staged and a further unstaged version of one page.
  writeFileSync(join(path, 'personal/wiki/now.md'), 'staged\n');
  git(path, ['add', 'personal/wiki/now.md']);
  writeFileSync(join(path, 'personal/wiki/now.md'), 'unstaged\n');
  const { baseline } = scanJournal();
  writeFileSync(join(path, 'personal/wiki/mine.md'), 'the sync wrote this\n');
  assert.throws(
    () => commitVault('sync', undefined, { baseline }),
    /committed locally, but .*the remote moved and the vault has uncommitted changes/,
  );
  assert.equal(git(path, ['show', ':personal/wiki/now.md']), 'staged\n');
  assert.equal(readFileSync(join(path, 'personal/wiki/now.md'), 'utf8'), 'unstaged\n');
});

test('journal-scan skips a keyed task whose task file is not on this branch', (t) => {
  const parent = temp(t, 'journal-scan-branch-');
  const root = repo(t, parent);
  vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  commitVault('init');
  const main = git(root, ['symbolic-ref', '--short', 'HEAD']).trim();
  startTask(root, { id: 'checkout-fix', title: 'Fix', author: 'claude', ticket: 'VIS-42' });
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'task']);
  ingestTask(root, 'checkout-fix');
  git(root, ['checkout', '-q', main]);
  writeEvent(root, 'gate', { task: 'checkout-fix', passed: true });
  const scan = scanJournal();
  assert.deepEqual(scan.tickets, []);
  assert.deepEqual(
    scan.skipped.map((entry) => entry.task),
    ['checkout-fix'],
  );
  assert.match(scan.skipped[0]!.reason, /task file for VIS-42 is not in this checkout/);
});

test('a baseline commit stages the deletion of a tracked root file', (t) => {
  const path = vault(t);
  writeFileSync(join(path, 'AGENTS.md'), 'agents\n');
  commitVault('init');
  const { baseline } = scanJournal();
  rmSync(join(path, 'AGENTS.md'));
  const result = commitVault('drop agents', undefined, { baseline });
  assert.ok(result.commit);
  assert.match(git(path, ['show', '--name-status', '--format=', 'HEAD']), /^D\tAGENTS\.md/m);
});

test('journal-scan syncs a local task that reuses the id of an older keyed task', (t) => {
  const parent = temp(t, 'journal-scan-reuse-');
  const root = repo(t, parent);
  vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  commitVault('init');
  const main = git(root, ['symbolic-ref', '--short', 'HEAD']).trim();
  startTask(root, { id: 'release-check', title: 'Old', author: 'claude', ticket: 'VIS-42' });
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'keyed task']);
  ingestTask(root, 'release-check');
  git(root, ['checkout', '-q', main]);
  git(root, ['branch', '-qD', 'feature/release-check']);
  startTask(root, { id: 'release-check', title: 'New', author: 'claude' });
  ingestTask(root, 'release-check');
  const file = join(root, 'docs/tasks/release-check.md');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\nMore progress.\n`);
  const scan = scanJournal();
  assert.deepEqual(
    scan.tickets.map((ticket) => [ticket.task, ticket.changed]),
    [['release-check', ['docs/tasks/release-check.md']]],
  );
  assert.deepEqual(
    scan.skipped.map((entry) => entry.task),
    ['release-check'],
  );
  assert.match(scan.skipped[0]!.reason, /task file for VIS-42 is not in this checkout/);
});

test('a baseline commit refuses when an earlier dirty file was set back to its commit', (t) => {
  const path = vault(t);
  writeFileSync(join(path, 'personal/wiki/page.md'), 'committed\n');
  commitVault('init');
  writeFileSync(join(path, 'personal/wiki/page.md'), 'edited before the scan\n');
  const { baseline } = scanJournal();
  writeFileSync(join(path, 'personal/wiki/page.md'), 'committed\n');
  writeFileSync(join(path, 'personal/wiki/mine.md'), 'new\n');
  assert.throws(
    () => commitVault('sync', undefined, { baseline }),
    /uncommitted before the sync changed again \(personal\/wiki\/page\.md\)/,
  );
});

test('journal-scan lists a task once when two candidates plan into the same journal', (t) => {
  const parent = temp(t, 'journal-scan-once-');
  const root = repo(t, parent);
  vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  commitVault('init');
  const main = git(root, ['symbolic-ref', '--short', 'HEAD']).trim();
  startTask(root, { id: 'release-check', title: 'Old', author: 'claude' });
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'local task']);
  ingestTask(root, 'release-check');
  git(root, ['checkout', '-q', main]);
  git(root, ['branch', '-qD', 'feature/release-check']);
  startTask(root, { id: 'release-check', title: 'New', author: 'claude', ticket: 'VIS-42' });
  ingestTask(root, 'release-check');
  const file = join(root, 'docs/tasks/release-check.md');
  writeFileSync(file, `${readFileSync(file, 'utf8')}\nMore progress.\n`);
  assert.deepEqual(
    scanJournal().tickets.map((ticket) => [ticket.task, ticket.changed]),
    [['release-check', ['docs/tasks/release-check.md']]],
  );
});

test('journal-scan reports folders below its depth instead of missing them silently', (t) => {
  const parent = temp(t, 'journal-scan-deep-');
  const deep = join(parent, 'a/b/c/d');
  mkdirSync(join(deep, 'e'), { recursive: true });
  vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  commitVault('init');
  assert.deepEqual(scanJournal().unscanned, [deep]);
});

test('journal-scan refuses a vault whose starter files were never committed', (t) => {
  const parent = temp(t, 'journal-scan-uncommitted-');
  const root = repo(t, parent);
  const path = vault(t, { spaces: { work: [parent] }, source: 'docs/tickets' });
  mkdirSync(join(root, 'docs/tickets/VIS-42'), { recursive: true });
  writeFileSync(join(root, 'docs/tickets/VIS-42/plan.md'), 'plan\n');
  // A baseline taken now would hold the starter log.md, which the ingest appends to, so the
  // sync's own commit would refuse it.
  assert.throws(() => scanJournal(), /has no commit yet; commit what journal-init created/);
  commitVault('Create the journal vault');
  const { baseline } = scanJournal();
  ingestTask(root, 'VIS-42');
  assert.ok(commitVault('sync', undefined, { baseline }).commit);
  assert.equal(git(path, ['status', '--porcelain']), '');
});
