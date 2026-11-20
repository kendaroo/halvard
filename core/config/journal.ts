import { homedir } from 'node:os';
import { resolve } from 'node:path';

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
  if (
    remote !== null &&
    (typeof remote !== 'string' || !remote || remote.startsWith('-') || /\s/.test(remote))
  ) {
    throw new Error('journal remote must be a git URL');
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
    remote: remote as string | null,
    spaces: folders,
    defaultSpace,
    source: source as string | null,
    push,
  };
}
