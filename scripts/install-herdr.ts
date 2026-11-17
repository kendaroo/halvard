#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { applyInstallation } from '../core/install/transaction.ts';

try {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--force', '--remove'].includes(args[0]!))) {
    throw new Error('usage: install-herdr.sh [--force | --remove]');
  }
  const force = args[0] === '--force';
  const remove = args[0] === '--remove';
  const source = resolve(import.meta.dirname, '../herdr-app');
  const configured = resolve(process.env.HERDR_APP_HOME || join(homedir(), '.config/herdr-app'));
  if (!existsSync(configured))
    throw new Error(
      `No Herdr App home at ${configured}; start Herdr App once, or set HERDR_APP_HOME.`,
    );
  const home = realpathSync(configured);
  const mods = ['halvard-watch', 'halvard-session'];
  const files = [
    ...readdirSync(join(source, 'layouts'))
      .filter((name) => /^halvard(?:-[a-z]+)?\.(json|svg)$/.test(name))
      .map((name) => `layouts/${name}`),
    'themes/halvard.json',
    ...mods.flatMap((mod) =>
      readdirSync(join(source, 'mods', mod)).map((name) => `mods/${mod}/${name}`),
    ),
  ];
  const clear = (file: string) => {
    for (let path = join(home, file); path !== home; path = dirname(path)) {
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (
        stat &&
        (stat.isSymbolicLink() ||
          (path === join(home, file) ? !stat.isFile() : !stat.isDirectory()))
      )
        return false;
    }
    return true;
  };
  const entries = files.map((file) => {
    const path = join(home, file);
    const safe = clear(file);
    const before = safe && existsSync(path) ? readFileSync(path) : null;
    const content = readFileSync(join(source, file));
    return {
      file,
      path,
      safe,
      before,
      content,
      differs: before !== null && !before.equals(content),
    };
  });
  if (remove) {
    let count = 0;
    for (const entry of entries) {
      if (entry.safe && entry.before && !entry.differs) {
        rmSync(entry.path);
        count++;
      }
    }
    for (const mod of mods) {
      const dir = join(home, 'mods', mod);
      if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
        try {
          rmdirSync(dir);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
        }
      }
    }
    console.log(`Removed ${count} of ${files.length} files from ${home}.`);
    const left = entries.filter((entry) => !entry.safe || entry.differs);
    if (left.length)
      console.error(
        `These differ from this copy and were left in place:\n${left.map((e) => e.path).join('\n')}`,
      );
    console.log('If the halvard layout is active, switch away first: ctrl-shift-l.');
  } else {
    const blocked = entries.filter((entry) => !entry.safe);
    if (blocked.length)
      throw new Error(
        `Something other than a file is in the way; move it and run this again:\n${blocked.map((e) => e.path).join('\n')}`,
      );
    const different = entries.filter((entry) => entry.differs);
    if (different.length && !force)
      throw new Error(
        `These files already exist and differ:\n${different.map((e) => e.path).join('\n')}\nRerun with --force to replace them.`,
      );
    const stage = mkdtempSync(join(home, '.halvard.next-'));
    try {
      for (const entry of entries) {
        const file = join(stage, entry.file);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, entry.content);
      }
      let checked = false;
      for (const mod of mods) {
        const result = spawnSync('herdr-app', ['check', join(stage, 'mods', mod)], {
          encoding: 'utf8',
        });
        if ((result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') break;
        if (result.status !== 0)
          throw new Error(
            `Herdr validation failed before installation: ${result.stderr || result.stdout || result.error?.message}`,
          );
        checked = true;
      }
      if (!checked) console.log('herdr-app is not on PATH; the mods were not checked.');
      for (const entry of entries)
        if (!clear(entry.file)) throw new Error(`Installation target changed: ${entry.path}`);
      const changed = entries.filter((entry) => !entry.before?.equals(entry.content));
      applyInstallation({
        source,
        writes: changed.map((entry) => ({
          path: entry.path,
          content: entry.content.toString('utf8'),
          before: entry.before,
        })),
      });
      console.log(`Copied ${changed.length} of ${files.length} files into ${home}.`);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
    console.log('Switch to the layout with: herdr-app do layout.switch --name halvard');
    console.log('Compact: herdr-app do layout.switch --name halvard-compact');
    console.log('Wide: herdr-app do layout.switch --name halvard-wide');
    console.log('ctrl-shift-l switches back to your previous layout.');
  }
} catch (error) {
  const message = (error as Error).message;
  console.error(message);
  process.exitCode = message.startsWith('usage:') ? 2 : 1;
}
