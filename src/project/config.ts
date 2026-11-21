import type { FactoryConfig, FlowConfig, Harness, TeamConfig } from '../types.ts';
import { HARNESSES, REVIEW_EFFORTS, ROLES } from '../types.ts';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import {
  dataRoot,
  factoryHome,
  inside,
  logRoot,
  personalRoot,
  physicalPath,
  stateRoot,
  workspaceRoot,
} from './paths.ts';

export const isHarness = (value: unknown): value is Harness =>
  typeof value === 'string' && (HARNESSES as readonly string[]).includes(value);

export const AUTHOR_ERROR = `author must be ${HARNESSES.join(' or ')}`;

// Each harness is reviewed by the other one.
export const otherHarness = (harness: Harness): Harness =>
  harness === 'claude' ? 'codex' : 'claude';

export function flowConfig(input: unknown = {}): FlowConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('workflow must be an object');
  }
  const defaults: FlowConfig = {
    taskDirectory: 'docs/tasks',
    baseBranch: 'main',
    featurePrefix: 'feature/',
    fixPrefix: 'fix/',
    requireReview: true,
    reviewers: {},
    reviewTimeout: 900,
    reviewExclude: [],
    reviewContext: [],
    domainDocs: ['GLOSSARY.md', 'GLOSSARY-MAP.md', '**/GLOSSARY.md', 'docs/adr/**'],
    reviewExceptions: {},
    reviewDeferrals: {},
    stacks: null,
  };
  // shellApproval is accepted from older configurations; shell commands no longer ask.
  const { shellApproval, ...settings } = input as Record<string, unknown>;
  for (const key of Object.keys(settings)) {
    if (!Object.hasOwn(defaults, key)) throw new Error(`unknown workflow setting: ${key}`);
  }
  if (shellApproval !== undefined && !['workflow', 'native'].includes(shellApproval as string)) {
    throw new Error('invalid workflow shellApproval');
  }
  const value = { ...defaults, ...settings } as FlowConfig;
  for (const key of ['taskDirectory', 'baseBranch', 'featurePrefix', 'fixPrefix'] as const) {
    if (
      typeof value[key] !== 'string' ||
      !value[key] ||
      value[key].includes('\0') ||
      /[\r\n]/.test(value[key])
    ) {
      throw new Error(`invalid workflow ${key}`);
    }
  }
  if (
    value.taskDirectory.startsWith('/') ||
    value.taskDirectory.split('/').some((part) => part === '..' || !part)
  ) {
    throw new Error('taskDirectory must be a relative directory');
  }
  if (typeof value.requireReview !== 'boolean') throw new Error('requireReview must be boolean');
  // A home-relative path lets teammates share one project setting.
  if (
    value.stacks !== null &&
    (typeof value.stacks !== 'string' ||
      !(value.stacks.startsWith('/') || value.stacks.startsWith('~/')) ||
      /[\r\n\0]/.test(value.stacks))
  ) {
    throw new Error('stacks must be an absolute or ~/ directory path');
  }
  for (const key of ['reviewExclude', 'reviewContext', 'domainDocs'] as const) {
    if (
      !Array.isArray(value[key]) ||
      value[key].some(
        (path) =>
          typeof path !== 'string' ||
          !path ||
          path.startsWith('/') ||
          path.split('/').includes('..'),
      )
    ) {
      throw new Error(`${key} must contain repo-relative patterns`);
    }
  }
  if (
    !Number.isInteger(value.reviewTimeout) ||
    value.reviewTimeout < 1 ||
    value.reviewTimeout > 3600
  ) {
    throw new Error('reviewTimeout must be 1..3600 seconds');
  }
  if (
    !value.reviewExceptions ||
    typeof value.reviewExceptions !== 'object' ||
    Array.isArray(value.reviewExceptions)
  ) {
    throw new Error('reviewExceptions must be an object');
  }
  for (const [task, exception] of Object.entries(value.reviewExceptions)) {
    if (
      !task ||
      task.startsWith('/') ||
      task.split('/').some((part) => !part || part === '..') ||
      /[\r\n\0]/.test(task) ||
      !exception ||
      typeof exception !== 'object' ||
      Array.isArray(exception) ||
      Object.keys(exception).some((key) => !['maxRound', 'reason'].includes(key)) ||
      !Number.isInteger(exception.maxRound) ||
      exception.maxRound < 3 ||
      exception.maxRound > 10 ||
      typeof exception.reason !== 'string' ||
      !exception.reason.trim()
    ) {
      throw new Error('invalid task review exception');
    }
  }
  if (
    !value.reviewDeferrals ||
    typeof value.reviewDeferrals !== 'object' ||
    Array.isArray(value.reviewDeferrals)
  ) {
    throw new Error('reviewDeferrals must be an object');
  }
  // Each entry is a user decision, so it lives in configuration the guard asks before editing.
  for (const [task, deferrals] of Object.entries(value.reviewDeferrals)) {
    if (
      !task ||
      task.startsWith('/') ||
      task.split('/').some((part) => !part || part === '..') ||
      /[\r\n\0]/.test(task) ||
      !Array.isArray(deferrals) ||
      deferrals.some(
        (deferral) =>
          !deferral ||
          typeof deferral !== 'object' ||
          Array.isArray(deferral) ||
          Object.keys(deferral).some(
            (key) => !['finding', 'approvedBy', 'reason', 'override'].includes(key),
          ) ||
          typeof deferral.finding !== 'string' ||
          !/^round(?:[1-9]|10)#[1-9][0-9]*$/.test(deferral.finding) ||
          ['approvedBy', 'reason'].some(
            (key) =>
              typeof deferral[key as 'approvedBy' | 'reason'] !== 'string' ||
              !deferral[key as 'approvedBy' | 'reason'].trim() ||
              /[\r\n\0]/.test(deferral[key as 'approvedBy' | 'reason']),
          ) ||
          (deferral.override !== undefined && deferral.override !== true),
      ) ||
      new Set(deferrals.map((deferral) => deferral.finding)).size !== deferrals.length
    ) {
      throw new Error('invalid task review deferral');
    }
  }
  // Keyed by the harness that reviews; only a model and an effort can be set. Other harnesses and fields
  // come from older versions and are ignored, so existing repositories keep loading.
  if (!value.reviewers || typeof value.reviewers !== 'object' || Array.isArray(value.reviewers)) {
    throw new Error('reviewers must be an object');
  }
  const reviewers: FlowConfig['reviewers'] = {};
  for (const [name, settings] of Object.entries(value.reviewers)) {
    if (!isHarness(name)) continue;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error(`invalid reviewer ${name}; reviewer settings must be an object`);
    }
    const { model, effort } = settings;
    if (effort !== undefined && !REVIEW_EFFORTS.includes(effort)) {
      throw new Error(`invalid reviewer ${name} effort; use ${REVIEW_EFFORTS.join(', ')}`);
    }
    if (
      model !== undefined &&
      (typeof model !== 'string' || !model || model.startsWith('-') || /[\r\n\0]/.test(model))
    ) {
      throw new Error(`invalid reviewer ${name} model`);
    }
    reviewers[name] = {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
    };
  }
  value.reviewers = reviewers;
  return value;
}

// personal.json holds workflow settings and the journal vault. readCommands is accepted
// from older files and ignored.
export function personalSettings(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('personal configuration must be an object');
  }
  const {
    readCommands: _readCommands,
    journal,
    ...workflow
  } = input as Partial<FlowConfig> & { readCommands?: unknown; journal?: unknown };
  // The guard asks before project configuration edits but not before personal ones.
  const { reviewDeferrals } = workflow;
  if (
    reviewDeferrals &&
    typeof reviewDeferrals === 'object' &&
    Object.keys(reviewDeferrals).length
  ) {
    throw new Error('reviewDeferrals belong in project configuration');
  }
  flowConfig(workflow);
  return { workflow, journal: journal === undefined ? null : journalSettings(journal) };
}

export function personalConfig() {
  const file = resolve(personalRoot(), 'personal.json');
  if (!existsSync(file)) return { workflow: {}, journal: null };
  if (statSync(file).size > 64 * 1024) throw new Error('personal configuration is oversized');
  return personalSettings(JSON.parse(readFileSync(file, 'utf8')));
}

const APPROVALS = ['reads-edits-gate', 'none'];

// Three panes, two harnesses: one harness fills two roles, but never dev and reviewer.
export function teamConfig(input: unknown): TeamConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('team must be an object');
  }
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    // investigator came from older versions; it is accepted and ignored.
    if (![...ROLES, 'monitor', 'investigator'].includes(key)) {
      throw new Error(`unknown team option: ${key}`);
    }
  }
  for (const role of ROLES) {
    if (!isHarness(value[role])) throw new Error(`team ${role} must be ${HARNESSES.join(' or ')}`);
  }
  if (value.reviewer === value.dev) {
    throw new Error('the team reviewer must not be the dev, whose work it reviews');
  }
  if (
    value.monitor !== undefined &&
    (!value.monitor || typeof value.monitor !== 'object' || Array.isArray(value.monitor))
  ) {
    throw new Error('team monitor must be an object');
  }
  const monitor: Record<string, unknown> = {
    watch: true,
    nudge: true,
    approve: 'reads-edits-gate',
    ...(value.monitor as Record<string, unknown> | undefined),
  };
  if (
    Object.keys(monitor).some((key) => !['watch', 'nudge', 'approve'].includes(key)) ||
    typeof monitor.watch !== 'boolean' ||
    typeof monitor.nudge !== 'boolean' ||
    !APPROVALS.includes(monitor.approve as string)
  ) {
    throw new Error(
      'team monitor takes watch and nudge (true or false) and approve (reads-edits-gate or none)',
    );
  }
  return {
    lead: value.lead as Harness,
    dev: value.dev as Harness,
    reviewer: value.reviewer as Harness,
    monitor: monitor as TeamConfig['monitor'],
  };
}

const command = (value: unknown, name: string) => {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.some((part) => typeof part !== 'string' || !part || part.includes('\0'))
  ) {
    throw new Error(`${name} must be a nonempty array of strings`);
  }
  return value as string[];
};

const seconds = (value: unknown, name: string) => {
  if (!Number.isInteger(value) || (value as number) < 60 || (value as number) > 14400) {
    throw new Error(`${name} must be 60 to 14400 seconds`);
  }
  return value as number;
};

// Keys of the earlier factory, accepted and ignored so existing repositories keep loading.
const OLD_FACTORY_KEYS = [
  'reviewers',
  'auth',
  'harnessArgs',
  'budgetUsd',
  'riskPaths',
  'monthlyUsd',
  'pollSeconds',
  'tests',
  'concurrency',
  'container',
  'holdout',
  'autoMerge',
  'retro',
  'retryPolicy',
];

export function factoryConfig(input: unknown): FactoryConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('factory must be an object');
  }
  const keys = ['backlog', 'author', 'setup', 'parallel', 'timeouts', 'maxFixPasses', 'draft'];
  for (const key of Object.keys(input)) {
    if (!keys.includes(key) && !OLD_FACTORY_KEYS.includes(key)) {
      throw new Error(`unknown factory option: ${key}`);
    }
  }
  const {
    backlog = 'backlog',
    author = 'claude',
    setup = [],
    parallel = 3,
    timeouts = {},
    maxFixPasses = 2,
    draft = true,
  } = input as Record<string, unknown>;
  if (
    typeof backlog !== 'string' ||
    !backlog ||
    backlog.startsWith('/') ||
    backlog.split('/').some((part) => !part || part === '..')
  ) {
    throw new Error('factory backlog must be a relative directory');
  }
  if (!isHarness(author)) throw new Error(`factory author must be ${HARNESSES.join(' or ')}`);
  if (!Array.isArray(setup)) throw new Error('factory setup must be a list of commands');
  if (!Number.isInteger(parallel) || (parallel as number) < 1 || (parallel as number) > 3) {
    throw new Error('factory parallel must be 1 to 3');
  }
  if (!timeouts || typeof timeouts !== 'object' || Array.isArray(timeouts)) {
    throw new Error('factory timeouts must be an object');
  }
  const { plan = 900, build = 2700, ...other } = timeouts as Record<string, unknown>;
  if (Object.keys(other).length) throw new Error('factory timeouts take plan and build');
  if (
    !Number.isInteger(maxFixPasses) ||
    (maxFixPasses as number) < 0 ||
    (maxFixPasses as number) > 3
  ) {
    throw new Error('factory maxFixPasses must be 0 to 3');
  }
  if (typeof draft !== 'boolean') throw new Error('factory draft must be true or false');
  return {
    backlog,
    author,
    setup: setup.map((step, i) => command(step, `factory setup step ${i + 1}`)),
    parallel: parallel as number,
    timeouts: {
      plan: seconds(plan, 'factory plan timeout'),
      build: seconds(build, 'factory build timeout'),
    },
    maxFixPasses: maxFixPasses as number,
    draft,
  };
}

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

// clean-history deletes Halvard's data and state folders; a
// vault inside one would go with it, and a vault around one would commit it. Links count
// where they lead. A folder that does not exist yet keeps its spelling, and the filesystem
// may ignore case, so names that differ only in case or Unicode form count as one.
export function overlapsData(vault: string) {
  const data = [dataRoot(), personalRoot(), workspaceRoot(), factoryHome(), logRoot(), stateRoot()];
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
