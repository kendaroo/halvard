// The library surface a runner outside this repository imports, such as halvard-forge.
// Everything else in src/ may change without notice; a change here, or to the CLI output
// in docs/contract.md, bumps CONTRACT.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pluginRoot } from './plugin.ts';

export const CONTRACT = 1;

export const version = (): string =>
  (JSON.parse(readFileSync(resolve(pluginRoot, 'package.json'), 'utf8')) as { version: string })
    .version;

export { driver } from './harness/index.ts';
export { otherHarness } from './project/config.ts';
export { loadProject } from './project/project.ts';
// The guard protects this folder from agents, so a runner keeps its jobs and worktrees here.
export { factoryHome as runnerHome, makeDataDir } from './project/paths.ts';
export { pluginRoot } from './plugin.ts';
export { sessionKey } from './state.ts';
export { nested, planDigest, startTask } from './workflow/tasks.ts';
export type { Harness, Project, ReviewRecord } from './types.ts';
export type { Stage } from './harness/types.ts';
export type { GateResult, GateStep } from './workflow/gate.ts';
