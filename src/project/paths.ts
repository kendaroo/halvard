import { existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

// Halvard keeps everything it writes for you under one hidden folder:
//
//   ~/.halvard/
//     config/      personal settings; agents never write here
//     factory/     a runner's jobs and worktrees, such as halvard-forge's; agents never write here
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

// The location a write reaches: the real path of the nearest existing
// ancestor, following a dangling symlink to the file it would create.
export function physicalPath(absolute: string) {
  for (let hops = 0; hops < 40; hops++) {
    let parent = absolute;
    while (!existsSync(parent) && !lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) {
      parent = dirname(parent);
    }
    if (existsSync(parent)) return resolve(realpathSync(parent), relative(parent, absolute));
    absolute = resolve(dirname(parent), readlinkSync(parent), relative(parent, absolute));
  }
  throw new Error('too many levels of symbolic links');
}

export function inside(root: string, file: string) {
  const rel = relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// Workflow state lives in the temporary folder.
export const stateRoot = () => resolve(tmpdir(), `halvard-${process.getuid?.() ?? 'user'}`);
