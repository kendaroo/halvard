import type { TestContext } from 'node:test';
import './environment.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { handle } from '../core/runtime.ts';
import { toHookPayload } from '../core/harnesses/index.ts';
import { journalSettings } from '../core/config/journal.ts';
import { personalSettings } from '../core/config/workflow.ts';
import { dataRoot, personalRoot, retroLogRoot, workspaceRoot } from '../core/config/paths.ts';
import { loadProject } from '../core/project.ts';
import { repoLogDirectory, writeEvent } from '../core/events.ts';
import { startTask } from '../core/workflow/tasks.ts';
import { runGate } from '../core/workflow/gate.ts';
import { sessionKey } from '../core/state.ts';
import { pluginRoot, quote } from '../core/shared/plugin.ts';
import {
  commitVault,
  ingestTask,
  initVault,
  journalMilestone,
  retroEntries,
} from '../core/workflow/journal.ts';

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
  ] as const) {
    assert.throws(() => journalSettings(input), message);
  }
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

test("the vault stays out of Halvard's data folders, links included", (t) => {
  // A link to Halvard's data counts as Halvard's data, even when the vault does not exist yet.
  const link = join(temp(t, 'journal-link-'), 'data');
  symlinkSync(dataRoot(), link);
  for (const path of [
    join(dataRoot(), 'brain'),
    join(workspaceRoot(), 'brain'),
    dirname(dataRoot()),
    join(link, 'brain'),
  ]) {
    personal(t, { vault: path });
    assert.throws(() => initVault(), /data folders/, path);
  }
  // personal.json still loads for everything else, and no reminder points at that vault.
  const root = repo(t);
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const task = join(root, 'docs/tasks/cart.md');
  writeFileSync(task, readFileSync(task, 'utf8').replace('**Status:** open.', '**Status:** done.'));
  assert.equal(journalMilestone(loadProject(root), 'claude', 'docs/tasks/cart.md'), null);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  assert.match(
    journalMilestone(loadProject(root), 'claude', 'docs/tasks/cart.md') ?? '',
    /reached done/,
  );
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
  mkdirSync(retroLogRoot(), { recursive: true });
  const retroLog = join(retroLogRoot(), 'claude-retro-log.md');
  writeFileSync(
    retroLog,
    '# Retro log\n\n## 2026-11-20 shop cart\n\n- gate-flake: note\n\n## 2026-11-20 shop cart-v2\n\n- near match\n\n## 2026-11-20 shop other\n\n- unrelated\n',
  );
  t.after(() => rmSync(retroLog, { force: true }));
  // A retro log that migrate has not moved yet still counts.
  const legacy = join(workspaceRoot(), 'pi-retro-log.md');
  writeFileSync(legacy, '## 2026-11-19 shop cart\n\n- from pi\n');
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
  assert.equal(existsSync(join(dest, 'cartography.md')), false);
  assert.equal(existsSync(join(dest, '02-link.md')), false);
  assert.equal(readFileSync(join(dest, 'halvard/team/codex-review-round1.md'), 'utf8'), 'review\n');
  assert.equal(existsSync(join(dest, 'halvard/team/gate-1.log')), false);
  assert.equal(existsSync(join(dest, 'halvard/team/.repo')), false);
  const events = readFileSync(join(dest, 'halvard/events.jsonl'), 'utf8');
  assert.match(events, /"kind":"gate"/);
  // Session keys and reasons stay in Halvard's log.
  assert.doesNotMatch(events, /"session"|"reason"|"step"/);
  const retro = readFileSync(join(dest, 'halvard/retro/claude.md'), 'utf8');
  assert.match(retro, /gate-flake/);
  assert.doesNotMatch(retro, /near match|unrelated/);
  assert.match(readFileSync(join(dest, 'halvard/retro/pi.md'), 'utf8'), /from pi/);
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

test('a destination an earlier ingest left as the other type stops ingest before writing', (t) => {
  const root = repo(t);
  const path = vault(t, { source: 'docs/tickets' });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const dest = join(path, 'personal/raw/journals/shop/cart');
  mkdirSync(dest, { recursive: true });
  writeFileSync(join(dest, 'halvard'), 'a file where a folder goes\n');
  assert.throws(() => ingestTask(root, 'cart'), /needs a folder where/);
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
  assert.deepEqual(readdirSync(join(dest, 'halvard')), []);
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
  assert.throws(() => commitVault('x'), /pushes only to journal.remote/);
  assert.equal(git(path, ['rev-parse', 'HEAD']), head);
  git(path, ['remote', 'set-url', '--push', 'origin', remote]);
  // A URL rewrite that redirects a newly added origin is refused too.
  git(path, ['remote', 'remove', 'origin']);
  git(path, ['config', `url.${join(dir, 'elsewhere.git')}.insteadOf`, remote]);
  assert.throws(() => commitVault('x'), /rewrites journal.remote/);
  assert.equal(git(path, ['remote']).trim(), '');
  git(path, ['config', '--unset', `url.${join(dir, 'elsewhere.git')}.insteadOf`]);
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

test('journal-commit handles adopted vaults with unusual Git setups', (t) => {
  const dir = temp(t, 'journal-adopted-');
  const remote = join(dir, 'remote.git');
  git(dir, ['init', '-q', '--bare', remote]);
  const path = vault(t);
  personal(t, { vault: path, push: true, remote });
  // Local ignore rules leave nothing to stage, so the branch stays unborn.
  writeFileSync(join(path, '.git/info/exclude'), '*\n');
  const unborn = commitVault('nothing yet');
  assert.equal(unborn.note, 'nothing to commit');
  assert.equal(unborn.pushed, false);
  writeFileSync(join(path, '.git/info/exclude'), '');

  // A staged gitlink outside the journal shows even when Git ignores submodules.
  git(path, ['config', 'diff.ignoreSubmodules', 'all']);
  const sha = git(dir, ['--git-dir', remote, 'hash-object', '-t', 'blob', '--stdin']).trim();
  git(path, ['update-index', '--add', '--cacheinfo', `160000,${sha},sub`]);
  assert.throws(() => commitVault('x'), /outside the journal \(sub\)/);
  git(path, ['rm', '-q', '--cached', 'sub']);

  // A fetch refspec that keeps the branch outside refs/remotes still publishes and retries.
  assert.equal(git(path, ['remote', 'get-url', 'origin']).trim(), remote);
  git(path, ['config', 'remote.origin.fetch', '+refs/heads/*:refs/custom/*']);
  assert.equal(commitVault('first').pushed, true);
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
  assert.ok(
    readdirSync(join(repoLogDirectory(root), 'older')).some((name) =>
      /^journal-review-[0-9a-f]{12}\.claim$/.test(name),
    ),
  );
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
      command: 'REVIEW_GATE_SESSION=dev-key scripts/review.sh docs/tasks/third.md codex claude 1',
    },
  });
  assert.match(wrapped.context ?? '', /task third reached a passing review/);
});

test('a Cursor shell result with no exit status counts only a pass it just recorded', async (t) => {
  const root = repo(t);
  personal(t, { vault: join(temp(t, 'journal-vault-'), 'brain') });
  startTask(root, { id: 'cart', title: 'Cart', author: 'claude' });
  const runner = `node ${quote(resolve(pluginRoot, 'bin/halvard.ts'))}`;
  const cursor = (command: string) =>
    handle(
      'cursor',
      toHookPayload('cursor', {
        cwd: root,
        workspace_roots: [root],
        conversation_id: 'c1',
        hook_event_name: 'afterShellExecution',
        command,
        output: '',
      }),
    );
  const log = join(repoLogDirectory(root), 'cart', 'events.jsonl');
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  mkdirSync(dirname(log), { recursive: true });
  // An hour-old pass, then a gate that failed just now and a review that left no record.
  writeFileSync(
    log,
    [
      { at: hourAgo, kind: 'gate', task: 'cart', passed: true },
      { at: hourAgo, kind: 'review', task: 'cart', verdict: 'pass' },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n') + '\n',
  );
  writeEvent(root, 'gate', { task: 'cart', passed: false, branch: 'feature/cart' });
  assert.equal((await cursor(`${runner} gate somekey`)).context, undefined);
  const review = `${runner} review docs/tasks/cart.md --author claude --reviewer codex --round 1 --gate-session k`;
  assert.equal((await cursor(review)).context, undefined);
  // A pass recorded by this very command counts.
  writeEvent(root, 'review', { task: 'cart', verdict: 'pass', branch: 'feature/cart' });
  assert.match((await cursor(review)).context ?? '', /task cart reached a passing review/);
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
    assert.match(plan.reason ?? '', /outside plan, review and factory runs/);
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

test('retro entries are the sections whose heading names the repository and task', () => {
  const text =
    '# Log\n\n## 2026-01-01 shop cart\n\nA\n\n### detail\n\nB\n\n## 2026-01-02 shop cart-v2\n\nC\n\n### shop cart\n\nnot an entry\n\n## 2026-01-03 shopfront cart\n\nD\n';
  assert.equal(
    retroEntries(text, 'shop', 'cart'),
    '## 2026-01-01 shop cart\n\nA\n\n### detail\n\nB',
  );
  assert.equal(retroEntries(text, 'shop', 'missing'), '');

  // The retro skill's heading matches on its fields, and a dated subsection stays inside.
  const structured =
    '## 2026-02-01 | repo: shop | task: cart\n\nE\n\n### 2026-02-02 follow-up\n\nF\n\n## 2026-02-03 | repo: cart | task: shop\n\nG\n\n## 2026-02-04 shop cart shop\n\nH\n';
  assert.equal(
    retroEntries(structured, 'shop', 'cart'),
    '## 2026-02-01 | repo: shop | task: cart\n\nE\n\n### 2026-02-02 follow-up\n\nF',
  );
  assert.equal(
    retroEntries(structured, 'cart', 'shop'),
    '## 2026-02-03 | repo: cart | task: shop\n\nG',
  );
});
