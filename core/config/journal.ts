import { homedir } from 'node:os';
import { resolve } from 'node:path';
import {
  dataRoot,
  factoryHome,
  inside,
  legacyPaths,
  logRoot,
  personalRoot,
  legacyStateRoot,
  physicalPath,
  stateRoot,
  workspaceRoot,
} from './paths.ts';

export interface JournalConfig {
  vault: string;
  remote: string | null;
  // Space name to the folders whose repositories feed it.
  spaces: Record<string, string[]>;
  defaultSpace: string;
  // Repo-relative folder of ticket notes; the task directory when unset.
  source: string | null;
  push: boolean;
}

const SPACE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const homePath = (path: string) =>
  path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(path);

const absolute = (value: unknown) =>
  typeof value === 'string' &&
  (value.startsWith('/') || value.startsWith('~/')) &&
  !/[\r\n\0]/.test(value);

// uninstall.sh, with --purge, and clean-history delete Halvard's data and state folders; a
// vault inside one would go with it, and a vault around one would commit it. Links count
// where they lead. A folder that does not exist yet keeps its spelling, and the filesystem
// may ignore case, so names that differ only in case or Unicode form count as one.
export function overlapsData(vault: string) {
  const data = [
    dataRoot(),
    personalRoot(),
    workspaceRoot(),
    factoryHome(),
    logRoot(),
    stateRoot(),
    legacyStateRoot(),
    ...Object.values(legacyPaths()),
  ];
  const fold = (path: string) => physicalPath(resolve(path)).normalize('NFC').toLowerCase();
  const path = fold(vault);
  return data.map(fold).some((folder) => inside(folder, path) || inside(path, folder));
}

// A URL, an scp-style host:path, or an absolute path. Git resolves a relative path against
// the folder it runs in, which differs between clone and push.
const remoteUrl = (value: string) =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
  /^[^/:]+:/.test(value) ||
  value.startsWith('/') ||
  value.startsWith('~/');

export function journalSettings(input: unknown): JournalConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('journal must be an object');
  }
  const keys = ['vault', 'remote', 'spaces', 'defaultSpace', 'source', 'push'];
  for (const key of Object.keys(input)) {
    if (!keys.includes(key)) throw new Error(`unknown journal setting: ${key}`);
  }
  const {
    vault,
    remote = null,
    spaces = {},
    defaultSpace = 'personal',
    source = null,
    push = false,
  } = input as Record<string, unknown>;
  if (!absolute(vault)) throw new Error('journal vault must be an absolute or ~/ directory path');
  const path = homePath(vault as string);
  if (overlapsData(path)) {
    throw new Error("journal vault must not be inside or around Halvard's data folders");
  }
  if (
    remote !== null &&
    (typeof remote !== 'string' ||
      !remote ||
      remote.startsWith('-') ||
      /\s/.test(remote) ||
      !remoteUrl(remote))
  ) {
    throw new Error('journal remote must be a git URL or an absolute path');
  }
  if (!spaces || typeof spaces !== 'object' || Array.isArray(spaces)) {
    throw new Error('journal spaces must be an object');
  }
  const folders: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(spaces)) {
    const list = typeof value === 'string' ? [value] : value;
    if (!SPACE.test(name) || !Array.isArray(list) || !list.length || !list.every(absolute)) {
      throw new Error('journal spaces map a lowercase name to absolute or ~/ folders');
    }
    folders[name] = (list as string[]).map(homePath);
  }
  if (typeof defaultSpace !== 'string' || !SPACE.test(defaultSpace)) {
    throw new Error('journal defaultSpace must be a lowercase name');
  }
  if (
    source !== null &&
    (typeof source !== 'string' ||
      !source ||
      source.startsWith('/') ||
      /[\r\n\0]/.test(source) ||
      source.split('/').some((part) => !part || part === '..'))
  ) {
    throw new Error('journal source must be a relative directory');
  }
  if (typeof push !== 'boolean') throw new Error('journal push must be boolean');
  return {
    vault: path,
    remote:
      remote === null
        ? null
        : (remote as string).startsWith('~/')
          ? homePath(remote as string)
          : (remote as string),
    spaces: folders,
    defaultSpace,
    source: source as string | null,
    push,
  };
}
