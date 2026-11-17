import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { currentBranch, loadProject } from '../project.ts';
import { fingerprint, withState } from '../state.ts';
import { hasReview, reviewKey } from './review.ts';
import { clearTeamMarker } from '../events.ts';
import { basename } from 'node:path';
import { logEvent } from './log.ts';
import type { Project } from '../types.ts';
import { completionStatus } from './status.ts';
import { planIntact, readTask } from './tasks.ts';

export const PLAN_CHANGED =
  'The Approved plan section changed after approval, so the approval no longer holds. Restore it, or ask the user for a new approval.';

export async function recordCompletion(
  project: Project,
  file: string,
  gateSession: string,
  tree: string,
  final: string,
  harness?: string,
) {
  // Hand-written task files have no portable metadata, but their successful completion
  // still appears in the event log. Managed tasks also retain an inspectable receipt.
  let task;
  try {
    task = readTask(project, file);
  } catch {
    task = null;
  }
  if (task) {
    await withState(project.root, reviewKey(task), (state) => {
      state.completion = {
        tree: final,
        verifiedTree: tree,
        gateSession,
        at: new Date().toISOString(),
      };
    });
  }
  clearTeamMarker(project.root, basename(file, '.md'));
  logEvent(project, 'task-done', {
    harness: harness ?? task?.metadata.author ?? null,
    session: gateSession,
    task: basename(file, '.md'),
    tree,
    finalTree: final,
  });
}

// The completion checks the hook applies to a done edit, for a runner that marks the task
// done itself: the session's gate receipt and the independent review cover this tree. The
// task file is agent-editable, so a runner passes the plan digest it holds itself, or null
// for a task without an approved plan; the hook can only compare the file with itself.
export async function completeTask(
  cwd: string,
  path: string,
  gateSession: string,
  expected?: { plan: string | null },
) {
  const project = loadProject(cwd);
  const { root, config } = project;
  const task = readTask(project, path);
  if (currentBranch(root) !== task.metadata.branch) {
    throw new Error('task belongs to another branch');
  }
  if (!planIntact(task)) throw new Error(PLAN_CHANGED);
  if (expected && (task.metadata.plan?.digest ?? null) !== expected.plan) {
    throw new Error(PLAN_CHANGED);
  }
  const status = completionStatus(config.doneMarker);
  const line = task.content.match(/^\*\*Status:\*\*[^\n]*$/m);
  if (!line) throw new Error('task has no **Status:** line');
  if (line[0].trimEnd() === status) throw new Error('task is already done');
  const after = task.content.replace(/^\*\*Status:\*\*[^\n]*$/m, () => status);
  const tree = fingerprint(root);
  const gate = await withState(root, gateSession, (state) => state.pass);
  if (gate?.tree !== tree) throw new Error('run the full configured gate on this tree first');
  if (config.workflow.requireReview && !(await hasReview(project, task.file, tree))) {
    throw new Error('get a passing independent review on this tree before marking done');
  }
  const expectedFinal = fingerprint(
    root,
    undefined,
    undefined,
    new Map([[resolve(root, task.file), after]]),
  );
  if (fingerprint(root) !== tree)
    throw new Error('tree changed during completion; rerun verification');
  writeFileSync(resolve(root, task.file), after);
  const final = fingerprint(root);
  if (final !== expectedFinal)
    throw new Error('tree changed during completion; no completion receipt recorded');
  await recordCompletion(project, task.file, gateSession, tree, final);
  // The tree the runner commits: the reviewed tree plus the status line.
  return { task: task.file, tree, gate, final };
}
