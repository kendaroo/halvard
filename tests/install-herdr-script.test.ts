import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve(import.meta.dirname, '../scripts/install-herdr.sh');
const source = resolve(import.meta.dirname, '../herdr-app');
// The npm package ships the tests but not herdr-app/ or this installer.
const skip = existsSync(script) ? false : 'herdr-app/ and its installer are not packaged';

// A Herdr App home and a herdr-app stand-in that logs its arguments; home: false leaves
// the home folder out, and homeValue turns the home's path into HERDR_APP_HOME, run from dir.
function setup(
  t: TestContext,
  { home = true, herdr = true, homeValue = (app: string) => app } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'install-herdr-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const app = join(dir, 'herdr-app-home');
  if (home) mkdirSync(app);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  const log = join(dir, 'calls.log');
  writeFileSync(log, '');
  if (herdr) {
    writeFileSync(join(bin, 'herdr-app'), `#!/bin/sh\necho "herdr-app $*" >> '${log}'\n`);
    chmodSync(join(bin, 'herdr-app'), 0o755);
  }
  const run = (...args: string[]) => {
    const result = spawnSync('sh', [script, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 10000,
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, HERDR_APP_HOME: homeValue(app) },
    });
    return { ...result, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  return { dir, app, bin, run };
}

const installed = [
  'layouts/halvard.json',
  'layouts/halvard.svg',
  'layouts/halvard-compact.json',
  'layouts/halvard-wide.json',
  'themes/halvard.json',
  'mods/halvard-watch/main.js',
  'mods/halvard-watch/log.js',
  'mods/halvard-watch/task.js',
  'mods/halvard-watch/summon.js',
  'mods/halvard-watch/rules.js',
  'mods/halvard-watch/contracts.js',
  'mods/halvard-watch/requests.js',
  'mods/halvard-watch/workflow.js',
  'mods/halvard-watch/mod.json',
  'mods/halvard-session/main.js',
  'mods/halvard-session/mod.json',
];

test('install-herdr copies the layout, theme and mods and checks each mod', { skip }, (t) => {
  const { app, run } = setup(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  for (const file of installed) {
    assert.equal(readFileSync(join(app, file), 'utf8'), readFileSync(join(source, file), 'utf8'));
  }
  assert.equal(existsSync(join(app, 'RECIPE.md')), false);
  assert.equal(existsSync(join(app, 'preview.png')), false);
  assert.equal(result.calls.length, 2);
  assert.match(result.calls[0]!, /\.halvard\.next-[^/]+\/mods\/halvard-watch$/);
  assert.match(result.calls[1]!, /\.halvard\.next-[^/]+\/mods\/halvard-session$/);
  assert.match(
    result.stdout,
    new RegExp(`Copied ${installed.length} of ${installed.length} files`),
  );
  assert.match(result.stdout, /layout\.switch --name halvard/);
});

test('install-herdr run again copies nothing that is already the same', { skip }, (t) => {
  const { run } = setup(t);
  assert.equal(run().status, 0);
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`Copied 0 of ${installed.length} files`));
});

test(
  'install-herdr stops before copying when a file there differs, and --force replaces it',
  { skip },
  (t) => {
    const { app, run } = setup(t);
    mkdirSync(join(app, 'themes'));
    writeFileSync(join(app, 'themes/halvard.json'), '{"someone":"else"}\n');
    const refused = run();
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /themes\/halvard\.json/);
    assert.match(refused.stderr, /--force/);
    assert.equal(existsSync(join(app, 'layouts/halvard.json')), false);
    assert.deepEqual(refused.calls, []);
    const forced = run('--force');
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(
      readFileSync(join(app, 'themes/halvard.json'), 'utf8'),
      readFileSync(join(source, 'themes/halvard.json'), 'utf8'),
    );
  },
);

test(
  'install-herdr refuses a directory or link where a file goes, even with --force',
  { skip },
  (t) => {
    const { app, run } = setup(t);
    mkdirSync(join(app, 'layouts/halvard.json'), { recursive: true });
    const directory = run('--force');
    assert.equal(directory.status, 1);
    assert.match(directory.stderr, /Something other than a file is in the way/);
    assert.match(directory.stderr, /layouts\/halvard\.json/);
    assert.equal(existsSync(join(app, 'themes/halvard.json')), false);
    assert.equal(existsSync(join(app, 'layouts/halvard.json/halvard.json')), false);
    assert.deepEqual(directory.calls, []);

    const other = setup(t);
    mkdirSync(join(other.app, 'themes'));
    writeFileSync(join(other.app, 'elsewhere.json'), 'theirs\n');
    symlinkSync(join(other.app, 'elsewhere.json'), join(other.app, 'themes/halvard.json'));
    const link = other.run('--force');
    assert.equal(link.status, 1);
    assert.equal(readFileSync(join(other.app, 'elsewhere.json'), 'utf8'), 'theirs\n');

    const parent = setup(t);
    writeFileSync(join(parent.app, 'mods'), 'a file named mods\n');
    const folder = parent.run();
    assert.equal(folder.status, 1);
    assert.match(folder.stderr, /mods\/halvard-watch/);
    assert.equal(existsSync(join(parent.app, 'layouts')), false);
  },
);

test('install-herdr refuses a linked folder, live or dangling, before copying', { skip }, (t) => {
  for (const dangling of [false, true]) {
    const { dir, app, run } = setup(t);
    const outside = join(dir, 'outside');
    if (!dangling) mkdirSync(outside);
    symlinkSync(outside, join(app, 'layouts'));
    const result = run('--force');
    assert.equal(result.status, 1, `dangling ${dangling}`);
    assert.match(result.stderr, /layouts\/halvard\.json/);
    assert.equal(existsSync(join(outside, 'halvard.json')), false);
    assert.equal(existsSync(join(app, 'themes')), false);
  }
});

test('install-herdr takes a home with a trailing slash or a relative path', { skip }, (t) => {
  for (const homeValue of [
    (app: string) => `${app}/`,
    () => 'herdr-app-home/',
    () => './herdr-app-home',
  ]) {
    const { app, run } = setup(t, { homeValue });
    const result = run();
    assert.equal(result.status, 0, `${homeValue(app)}: ${result.stderr}`);
    assert.equal(existsSync(join(app, 'layouts/halvard.json')), true);
    assert.match(
      result.stdout,
      new RegExp(`Copied ${installed.length} of ${installed.length} files`),
    );
  }
});

test(
  'install-herdr needs the Herdr App home and accepts only --force or --remove',
  { skip },
  (t) => {
    const missing = setup(t, { home: false }).run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No Herdr App home/);
    const usage = setup(t).run('--switch');
    assert.equal(usage.status, 2);
    assert.match(usage.stderr, /usage: install-herdr\.sh \[--force \| --remove\]/);
  },
);

test(
  'install-herdr installs without herdr-app on PATH and says the mods were not checked',
  { skip },
  (t) => {
    const result = setup(t, { herdr: false }).run();
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /herdr-app is not on PATH; the mods were not checked/);
  },
);

test('install-herdr --remove deletes only the files that match this copy', { skip }, (t) => {
  const { app, run } = setup(t);
  assert.equal(run().status, 0);
  writeFileSync(join(app, 'themes/halvard.json'), '{"changed":"by hand"}\n');
  writeFileSync(join(app, 'mods/halvard-session/notes.txt'), 'theirs\n');
  const removed = run('--remove');
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(
    removed.stdout,
    new RegExp(`Removed ${installed.length - 1} of ${installed.length} files`),
  );
  assert.match(removed.stderr, /themes\/halvard\.json/);
  assert.equal(readFileSync(join(app, 'themes/halvard.json'), 'utf8'), '{"changed":"by hand"}\n');
  assert.equal(existsSync(join(app, 'layouts/halvard.json')), false);
  // A mod folder with someone else's file stays; an emptied one goes.
  assert.equal(existsSync(join(app, 'mods/halvard-session/notes.txt')), true);
  assert.equal(existsSync(join(app, 'mods/halvard-session/main.js')), false);
  assert.equal(existsSync(join(app, 'mods/halvard-watch')), false);
  // Only the install's two checks: removal checks nothing.
  assert.equal(removed.calls.length, 2);
});

test('install-herdr --remove never follows a link', { skip }, (t) => {
  const { dir, app, run } = setup(t);
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'halvard.json'), readFileSync(join(source, 'layouts/halvard.json')));
  symlinkSync(outside, join(app, 'layouts'));
  const result = run('--remove');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(existsSync(join(outside, 'halvard.json')), true);
});

test('Herdr validation failure preserves the complete previous installation', { skip }, (t) => {
  const { app, bin, run } = setup(t);
  assert.equal(run().status, 0);
  const old = '{"user":"previous theme"}\n';
  writeFileSync(join(app, 'themes/halvard.json'), old);
  writeFileSync(join(bin, 'herdr-app'), '#!/bin/sh\necho invalid >&2\nexit 1\n');
  const result = run('--force');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /validation failed before installation/);
  assert.equal(readFileSync(join(app, 'themes/halvard.json'), 'utf8'), old);
  assert.equal(
    readFileSync(join(app, 'layouts/halvard.json'), 'utf8'),
    readFileSync(join(source, 'layouts/halvard.json'), 'utf8'),
  );
});

test(
  'Herdr installer supports a checkout and profile with spaces through repeat, conflict and removal',
  { skip },
  (t) => {
    const { dir, bin } = setup(t);
    const checkout = join(dir, 'clone with spaces');
    const home = join(dir, 'Herdr profile with spaces');
    mkdirSync(join(checkout, 'scripts'), { recursive: true });
    mkdirSync(home);
    cpSync(resolve(source, '../core'), join(checkout, 'core'), { recursive: true });
    cpSync(source, join(checkout, 'herdr-app'), { recursive: true });
    cpSync(script, join(checkout, 'scripts/install-herdr.sh'));
    cpSync(resolve(script, '../install-herdr.ts'), join(checkout, 'scripts/install-herdr.ts'));
    writeFileSync(join(checkout, 'package.json'), '{"type":"module"}');
    const run = (...args: string[]) =>
      spawnSync('sh', [join(checkout, 'scripts/install-herdr.sh'), ...args], {
        cwd: checkout,
        encoding: 'utf8',
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, HERDR_APP_HOME: home },
      });
    assert.equal(run().status, 0);
    assert.match(run().stdout, /Copied 0 of/);
    writeFileSync(join(home, 'themes/halvard.json'), 'personal theme');
    assert.equal(run().status, 1);
    const remove = run('--remove');
    assert.equal(remove.status, 0, remove.stderr);
    assert.equal(readFileSync(join(home, 'themes/halvard.json'), 'utf8'), 'personal theme');
    assert.equal(existsSync(join(home, 'layouts/halvard.json')), false);
  },
);
