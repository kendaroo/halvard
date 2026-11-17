import type { WorkflowState } from './types.ts';
import { createHash, hash as hashBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { git } from './project.ts';
import { personalRoot, stateRoot } from './config/paths.ts';
import { tryFileLock } from './shared/lock.ts';

export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function sessionKey(root: string, harness: string, session: unknown) {
  if (typeof session !== 'string' || !session || session.length > 512) {
    throw new Error('a session id is required');
  }
  return digest([realpathSync(root), harness, session]);
}

export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    (process.getuid && stat.uid !== process.getuid()) ||
    stat.mode & 0o077
  ) {
    throw new Error('unsafe workflow state directory');
  }
  return path;
}

const stateBase = () => privateDirectory(stateRoot());

export function stateDirectory(root: string) {
  return privateDirectory(join(stateBase(), digest(root)));
}

// Inspection never creates state, acquires a lock or rewrites a receipt.
export function readState(root: string, key: string): WorkflowState | null {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid state key');
  const base = stateRoot();
  const directory = join(base, digest(root));
  for (const path of [base, directory]) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (
      !stat.isDirectory() ||
      (process.getuid && stat.uid !== process.getuid()) ||
      stat.mode & 0o077
    ) {
      throw new Error('unsafe workflow state directory');
    }
  }
  const file = join(directory, `${key}.json`);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('invalid workflow state file');
  const state = JSON.parse(readFileSync(file, 'utf8')) as WorkflowState | null;
  if (!state || !Number.isSafeInteger(state.revision) || state.revision < 0)
    throw new Error('corrupt workflow state');
  return state;
}

// The repository and session whose state holds this pending request. The id is a digest
// of the session key and the operation, so it selects one session; it authorizes nothing.
export function findPendingRequest(
  id: string,
  recent = 15 * 60 * 1000,
  root?: string,
): { root: string; key: string } | null {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const base = stateBase();
  for (const folder of root ? [digest(root)] : readdirSync(base)) {
    if (!/^[a-f0-9]{64}$/.test(folder)) continue;
    let files: string[];
    try {
      files = readdirSync(join(base, folder));
    } catch {
      continue;
    }
    for (const file of files) {
      const match = file.match(/^([a-f0-9]{64})\.json$/);
      if (!match) continue;
      try {
        // Only a state written recently can hold a request that has not expired.
        const stat = lstatSync(join(base, folder, file));
        if (!stat.isFile() || Date.now() - stat.mtimeMs > recent) continue;
        const state = JSON.parse(readFileSync(join(base, folder, file), 'utf8')) as WorkflowState;
        const pending = state.pending;
        if (
          pending?.id === id &&
          typeof pending.root === 'string' &&
          digest(pending.root) === folder
        ) {
          return { root: pending.root, key: match[1]! };
        }
      } catch {}
    }
  }
  return null;
}

export async function withState<T>(
  root: string,
  key: string,
  action: (state: WorkflowState) => T | Promise<T>,
): Promise<T> {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid state key');
  const dir = stateDirectory(root);
  const lock = join(dir, `${key}.lock`);
  const file = join(dir, `${key}.json`);
  let unlock: (() => void) | null = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    unlock = tryFileLock(lock);
    if (unlock) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!unlock) {
    throw new Error(
      'workflow state is busy; retry (remove a stale lock only after its owner stops)',
    );
  }
  try {
    let state: WorkflowState = {
      revision: 0,
      pass: null,
      pending: null,
      approved: null,
      gate: null,
    };
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('invalid workflow state file');
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
      state = parsed as WorkflowState;
      if (!Number.isSafeInteger(state.revision) || state.revision < 0) {
        throw new Error('corrupt workflow state');
      }
    }
    const result = await action(state);
    const temp = join(dir, `${key}.${randomUUID()}.tmp`);
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
    return result;
  } finally {
    unlock();
  }
}

// Hooks run under a harness timeout, and a timed-out hook lets the tool run.
// Hook callers pass a deadline below that timeout so an oversized tree fails closed.
export const HOOK_BUDGET = 40000;

const OVER_BUDGET =
  'worktree too large to verify within the hook time budget; ignore generated or large files';

// Include index metadata and HEAD: a checkout, chmod, add, delete or untracked
// source edit must invalidate a pass even if the guard never observed it.
export function fingerprint(
  root: string,
  ancestors: Set<string> = new Set(),
  deadline = Infinity,
  overrides?: ReadonlyMap<string, string>,
): string {
  root = realpathSync(root);
  if (ancestors.has(root)) throw new Error('recursive submodule path');
  const visited = new Set([...ancestors, root]);
  const hash = createHash('sha256');
  const add = (value: string | Buffer) => {
    const bytes = Buffer.from(value);
    hash.update(String(bytes.length) + ':');
    hash.update(bytes);
  };
  const personal = join(personalRoot(), 'personal.json');
  add(existsSync(personal) ? readFileSync(personal) : 'no personal config');
  try {
    add(git(root, ['rev-parse', 'HEAD']));
  } catch {
    add('unborn');
  }
  try {
    add(git(root, ['symbolic-ref', '--quiet', 'HEAD']));
  } catch {
    add('detached');
  }
  const index = git(root, ['ls-files', '--stage', '-z']);
  add(index);
  const submodules = new Set(
    index
      .split('\0')
      .filter((entry) => entry.startsWith('160000 '))
      .map((entry) => entry.slice(entry.indexOf('\t') + 1)),
  );
  const files = [
    ...new Set(
      git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])
        .split('\0')
        .filter(Boolean),
    ),
  ].sort();
  const buffer = Buffer.alloc(64 * 1024);
  for (const path of files) {
    if (Date.now() > deadline) throw new Error(OVER_BUDGET);
    add(path);
    const file = resolve(root, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) {
      add('missing');
      continue;
    }
    add(String(stat.mode));
    if (stat.isSymbolicLink()) {
      add(readlinkSync(file));
      continue;
    }
    if (submodules.has(path) && stat.isDirectory()) {
      if (!existsSync(join(file, '.git'))) {
        add('uninitialized gitlink');
        continue;
      }
      add(fingerprint(file, visited, deadline, overrides));
      continue;
    }
    if (stat.isDirectory() && existsSync(join(file, '.git'))) {
      let valid;
      try {
        // An empty .git directory can make Git silently use the parent repo.
        valid =
          realpathSync(git(file, ['rev-parse', '--show-toplevel']).trim()) === realpathSync(file);
      } catch {
        valid = false;
      }
      if (valid) {
        add(fingerprint(file, visited, deadline, overrides));
      } else {
        add('unreadable nested repository');
      }
      continue;
    }
    if (!stat.isFile()) {
      add('non-file');
      continue;
    }
    const override = overrides?.get(file);
    if (override !== undefined) {
      add(hashBytes('sha256', override, 'hex'));
      continue;
    }
    if (stat.size <= buffer.length) {
      add(hashBytes('sha256', readFileSync(file), 'hex'));
      continue;
    }
    const fileHash = createHash('sha256');
    const fd = openSync(file, 'r');
    try {
      let n;
      while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        if (Date.now() > deadline) throw new Error(OVER_BUDGET);
        fileHash.update(buffer.subarray(0, n));
      }
    } finally {
      closeSync(fd);
    }
    add(fileHash.digest('hex'));
  }
  if (Date.now() > deadline) throw new Error(OVER_BUDGET);
  return hash.digest('hex');
}

export function invalidate(state: WorkflowState) {
  state.revision++;
  state.pass = null;
  state.approved = null;
}
