import type { Harness } from '../types.ts';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { factoryHome, makeDataDir } from '../project/paths.ts';

// One backlog task's way through the factory:
//   new -> planning -> awaiting-approval -> approved -> building -> shipped
// Any step can end in parked, with the reason; plan or build again to retry.
export type Stage =
  'new' | 'planning' | 'awaiting-approval' | 'approved' | 'building' | 'shipped' | 'parked';

export interface Job {
  id: string;
  title: string;
  // The backlog file, relative to the repository root.
  spec: string;
  author: Harness;
  stage: Stage;
  plan: { digest: string; approvedBy: string | null; at: string | null } | null;
  branch: string | null;
  pr: string | null;
  parked: { reason: string; at: string } | null;
  updatedAt: string;
}

export const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Jobs live outside the repository, where agents never write: ~/.halvard/factory/<repo>/.
export const repoHome = (root: string) => resolve(factoryHome(), basename(root));
export const jobDir = (root: string, id: string) => join(repoHome(root), 'jobs', id);
export const jobFile = (root: string, id: string, name: string) => join(jobDir(root, id), name);
// The worktree's folder name keys its task workspace, so it names the repository too: two
// repositories with a task of the same id must not share one.
export const worktreePath = (root: string, id: string) =>
  join(repoHome(root), 'worktrees', id, `${basename(root)}-factory`);

export function loadJob(root: string, id: string): Job | null {
  if (!ID.test(id)) throw new Error(`invalid job id: ${id}`);
  const file = jobFile(root, id, 'job.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Job) : null;
}

export function saveJob(root: string, job: Job) {
  makeDataDir(jobDir(root, job.id));
  job.updatedAt = new Date().toISOString();
  const next = jobFile(root, job.id, `.job.${process.pid}.json`);
  writeFileSync(next, JSON.stringify(job, null, 2) + '\n', { mode: 0o600 });
  renameSync(next, jobFile(root, job.id, 'job.json'));
  return job;
}

export function listJobs(root: string) {
  const dir = join(repoHome(root), 'jobs');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((id) => ID.test(id))
    .flatMap((id) => loadJob(root, id) ?? []);
}

// One runner per job: a lock folder holding the runner's pid. A dead runner's lock is
// taken over.
export function lockJob(root: string, id: string) {
  makeDataDir(jobDir(root, id));
  const lock = jobFile(root, id, 'runner.lock');
  const owner = join(lock, 'pid');
  try {
    mkdirSync(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    const pid = Number(existsSync(owner) ? readFileSync(owner, 'utf8') : 0);
    let alive = false;
    try {
      if (pid > 0) {
        process.kill(pid, 0);
        alive = true;
      }
    } catch {}
    if (alive) throw new Error(`job ${id} is being worked by runner ${pid}`);
  }
  writeFileSync(owner, String(process.pid));
  return () => rmSync(lock, { recursive: true, force: true });
}

// Appends to the job's own log of what happened.
export function recordEvent(
  root: string,
  id: string,
  event: string,
  fields: Record<string, unknown> = {},
) {
  makeDataDir(jobDir(root, id));
  writeFileSync(
    jobFile(root, id, 'events.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), event, ...fields }) + '\n',
    { flag: 'a', mode: 0o600 },
  );
}
