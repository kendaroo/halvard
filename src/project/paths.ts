import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

// Halvard keeps everything it writes for you under one hidden folder:
//
//   ~/.halvard/
//     config/      personal settings; agents never write here
//     factory/     factory jobs and worktrees; agents never write here
//     logs/        the run log of solo and team work; agents never write here
//     workspace/   task folders and retro logs; the one folder harness sandboxes may write
//
// HALVARD_DATA moves the whole folder; HALVARD_HOME, HALVARD_WORKSPACE and
// HALVARD_FACTORY_HOME move one part each.

const env = (name: string) => process.env[name] || null;

export const dataRoot = (home = homedir()) =>
  resolve(env('HALVARD_DATA') ?? resolve(home, '.halvard'));

export function makeDataDir(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

export const personalRoot = (home = homedir()) =>
  resolve(env('HALVARD_HOME') ?? resolve(dataRoot(home), 'config'));

// Task folders and retro logs: the only folder agents write outside a repository.
export const workspaceRoot = (home = homedir()) =>
  resolve(env('HALVARD_WORKSPACE') ?? resolve(dataRoot(home), 'workspace'));

export const factoryHome = (home = homedir()) =>
  resolve(env('HALVARD_FACTORY_HOME') ?? resolve(dataRoot(home), 'factory'));

export const logRoot = (home = homedir()) => resolve(dataRoot(home), 'logs');

// Retro logs, one per harness, shared by every repository.
export const retroLogRoot = (home = homedir()) => resolve(workspaceRoot(home), 'retro-logs');

// The real path of a folder that exists, else the path as given.
export const realPath = (path: string) => (existsSync(path) ? realpathSync(path) : path);

// Folders under Halvard's data that agents may read but never write. The workspace is
// excluded even when it sits inside one of them.
export function protectedRoots(home = homedir()) {
  const workspace = workspaceRoot(home);
  return [dataRoot(home), personalRoot(home), factoryHome(home)].filter(
    (path, i, all) => all.indexOf(path) === i && path !== workspace,
  );
}

// A project that holds Halvard's data, such as a repository at the home folder, does not
// make that data project files.
export function projectHoldsData(project: string, home = homedir()) {
  const root = realPath(project);
  return protectedRoots(home).some((path) => {
    const real = realPath(path);
    return real === root || real.startsWith(`${root}/`);
  });
}
