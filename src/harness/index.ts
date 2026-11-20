import type { Harness } from '../types.ts';
import type { Driver } from './types.ts';
import { claude } from './claude.ts';
import { codex } from './codex.ts';

export const drivers: readonly Driver[] = [claude, codex];

export function driver(name: Harness): Driver;
export function driver(name: string | undefined): Driver | undefined;
export function driver(name: string | undefined) {
  return drivers.find((entry) => entry.name === name);
}
