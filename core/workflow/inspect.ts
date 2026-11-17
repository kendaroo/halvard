import { basename, resolve } from 'node:path';
import { currentBranch, git, loadProject } from '../project.ts';
import { eventFile, existingLogDirectory, readEvents, taskLogs } from '../events.ts';
import { fingerprint, readState } from '../state.ts';
import { processAlive } from '../shared/lock.ts';
import { pendingRequests } from '../shared/requests.js';
import { pluginRoot, quote } from '../shared/plugin.ts';
import { branchTaskFile, readTask } from './tasks.ts';
import { reviewKey } from './review.ts';
import { completionStatus } from './status.ts';

export function workflowStatus(cwd: string, options: { gateSession?: string; now?: number } = {}) {
  const project = loadProject(cwd);
  const { root, config } = project;
  const branch = currentBranch(root);
  const file = branchTaskFile(project, branch);
  const task = file ? readTask(project, file) : null;
  const directory = existingLogDirectory(root);
  const events = directory
    ? [eventFile(directory, null), ...taskLogs(directory).map((log) => log.file)]
        .flatMap(readEvents)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    : [];
  const relevant = events.filter(
    (event) => event.branch === branch && (!task || event.task === basename(task.file, '.md')),
  );
  const now = options.now ?? Date.now();
  const candidate = [...relevant]
    .reverse()
    .find((event) => event.kind === 'gate' || event.kind === 'gate-start');
  const key =
    options.gateSession ?? (typeof candidate?.session === 'string' ? candidate.session : undefined);
  const problems: string[] = [];
  const read = (key: string | undefined, label: string) => {
    if (!key) return null;
    try {
      return readState(root, key);
    } catch (error) {
      problems.push(`${label}: ${(error as Error).message}`);
      return null;
    }
  };
  const gateState = read(key, 'Gate state unavailable');
  const reviewState = read(task ? reviewKey(task) : undefined, 'Review state unavailable');
  const tree = fingerprint(root, undefined, Date.now() + 5000);
  const pending = pendingRequests(relevant, now).filter((request) => {
    if (!request.session) return true;
    const state = read(request.session, 'Approval state unavailable');
    return (
      state?.pending?.id.startsWith(request.id) &&
      state.pending.tree === tree &&
      now < state.pending.at + 600000
    );
  });
  const reported = task?.content.match(/^\*\*Status:\*\*[^\n]*$/m)?.[0].trim() ?? null;
  const done = reported === completionStatus(config.doneMarker);
  const completion = reviewState?.completion;
  const verifiedDone = done && completion?.tree === tree;
  const evidenceTree = verifiedDone ? completion.verifiedTree : tree;
  const records = [reviewState?.first, reviewState?.second, ...(reviewState?.extraReviews ?? [])]
    .filter((record) => record !== undefined)
    .sort((a, b) => a.round - b.round);
  const lastReview = records.at(-1);
  const lastGate = [...relevant]
    .reverse()
    .find((event) => event.kind === 'gate' && (!key || event.session === key));
  const owner = gateState?.gateOwner;
  const gateStatus = problems.some((p) => p.startsWith('Gate'))
    ? 'unavailable'
    : gateState?.gate
      ? owner && processAlive(owner.pid)
        ? 'running'
        : 'interrupted'
      : gateState?.pass
        ? gateState.pass.tree === evidenceTree || gateState.pass.tree === tree
          ? 'passed'
          : 'stale'
        : lastGate?.passed === false
          ? 'failed'
          : 'missing';
  const reviewStatus = !config.workflow.requireReview
    ? 'not-required'
    : problems.some((p) => p.startsWith('Review'))
      ? 'unavailable'
      : reviewState?.running
        ? processAlive(reviewState.running.ownerPid)
          ? 'running'
          : 'interrupted'
        : reviewState?.pass
          ? reviewState.pass.tree === evidenceTree || reviewState.pass.tree === tree
            ? 'passed'
            : 'stale'
          : lastReview?.verdict === 'blocked'
            ? 'blocked'
            : 'missing';
  const pane = reviewState?.paneRequest;
  const paneReady = Boolean(
    pane && pane.tree === tree && pane.gateSession === key && pane.gateAt === gateState?.pass?.at,
  );
  const runner = `node ${quote(resolve(pluginRoot, 'bin/halvard.ts'))}`;
  const gateCommand = `${runner} gate ${key ?? '<session-key>'}`;
  let stage = task ? 'working' : 'no-task';
  let actor = task?.metadata.author ?? 'human';
  let blocker: string | null = null;
  let next = task
    ? 'Implement the acceptance criteria and finalize task notes before verification.'
    : 'Choose Solo for ordinary work, Team for Herdr coordination, or Factory for an unattended job. Run doctor --human first.';
  let command: string | null = task ? gateCommand : `${runner} doctor --human`;
  if (problems.length) {
    stage = 'unavailable';
    actor = 'human';
    blocker = problems.join('; ');
    next = 'Inspect state and ownership before recovery; do not delete active receipts or locks.';
  } else if (pending.length) {
    stage = 'awaiting-approval';
    actor = 'human';
    blocker = `${pending.length} distinct approval request(s) waiting`;
    next =
      'Read the exact operation in its owning agent pane and answer through the harness approval mechanism.';
    command = null;
  } else if (done) {
    stage = verifiedDone ? 'done' : 'done-unverified';
    actor = 'human';
    blocker = verifiedDone
      ? null
      : 'Completion text has no matching completion receipt for this tree.';
    next = verifiedDone
      ? 'Review the final diff and explicitly authorize any commit, merge or push.'
      : 'Verify current gate and review evidence before treating this task as complete.';
    command = null;
  } else if (reviewStatus === 'running') {
    stage = 'reviewing';
    actor = pane?.reviewer ?? lastReview?.reviewer ?? 'reviewer';
    next = 'Wait for the independent reviewer; keep the tree unchanged.';
    command = null;
  } else if (reviewStatus === 'interrupted') {
    stage = 'blocked';
    actor = 'human';
    blocker = 'The review coordinator stopped.';
    next = 'Confirm the reviewer and its process group stopped, then recover the review.';
    command = `${runner} review-recover ${quote(task!.file)}`;
  } else if (gateStatus === 'running') {
    stage = 'gating';
    next = 'Wait for the full gate; keep the tree unchanged.';
    command = null;
  } else if (gateStatus === 'interrupted' || gateStatus === 'failed') {
    stage = 'blocked';
    blocker =
      gateStatus === 'failed'
        ? String(lastGate?.reason ?? 'The gate failed.')
        : 'The gate coordinator stopped.';
    next = 'Inspect the gate log, fix the cause, then rerun the full gate.';
  } else if (reviewStatus === 'blocked') {
    stage = 'blocked';
    actor = (lastReview?.round ?? 0) >= 2 ? 'human' : actor;
    blocker = `Review round ${lastReview!.round} blocked.`;
    next =
      actor === 'human'
        ? 'Resolve remaining findings with the user; additional review needs explicit authorization.'
        : 'Fix confirmed findings together, update notes, rerun the gate, and request re-review.';
  } else if (paneReady) {
    stage = 'awaiting-review';
    actor = pane!.reviewer;
    next =
      'Review the prepared request and tree, then write a verdict carrying its request ID and tree.';
    command = null;
  } else if (gateStatus === 'stale' || reviewStatus === 'stale') {
    stage = 'verification-stale';
    blocker = 'The tree changed after verification.';
    next =
      'Rerun the full gate and obtain review for the final tree. Keep follow-ups outside task notes after verification.';
  } else if (task && gateStatus === 'passed' && ['passed', 'not-required'].includes(reviewStatus)) {
    stage = 'ready-to-complete';
    next = 'Mark only the task status done. Shipping still requires explicit approval.';
    command = `${runner} task-done ${quote(task.file)} --gate-session ${key}`;
  } else if (task && gateStatus === 'passed') {
    stage = 'awaiting-review';
    next =
      'Run independent review on this tree; for a Team pane, prepare the review request before briefing the reviewer.';
    command = `${runner} review${task.metadata.mode === 'team' ? '-prepare' : ''} ${quote(task.file)} --author ${task.metadata.author} --reviewer <reviewer> --round ${(lastReview?.round ?? 0) + 1} --gate-session ${key}`;
  }
  return {
    version: 1,
    root,
    branch,
    checkedAt: new Date(now).toISOString(),
    tree,
    clean: !git(root, ['status', '--porcelain']).trim(),
    task: task
      ? {
          file: task.file,
          title: task.metadata.title,
          author: task.metadata.author,
          mode: task.metadata.mode ?? 'solo',
          reportedStatus: reported,
        }
      : null,
    stage,
    actor,
    blocker,
    next,
    command,
    pending,
    gate: {
      status: gateStatus,
      session: key ?? null,
      at: gateState?.pass?.at ?? null,
      log: typeof lastGate?.log === 'string' ? lastGate.log : null,
    },
    review: {
      status: reviewStatus,
      reviewer: lastReview?.reviewer ?? pane?.reviewer ?? null,
      round: lastReview?.round ?? null,
      request: paneReady ? pane!.id : null,
      report: lastReview?.report ?? null,
    },
    problems,
  };
}

export function formatStatus(status: ReturnType<typeof workflowStatus>) {
  return (
    [
      `Halvard · ${status.task?.title ?? 'No active task'}`,
      `${status.root} · ${status.branch ?? 'detached'} · ${status.clean ? 'clean' : 'changes present'}`,
      `Stage: ${status.stage} · Responsible: ${status.actor}`,
      `Gate: ${status.gate.status} · Review: ${status.review.status}`,
      ...(status.blocker ? [`Blocked: ${status.blocker}`] : []),
      `Next: ${status.next}`,
      ...(status.command ? [`Command: ${status.command}`] : []),
      ...(status.gate.log ? [`Gate log: ${status.gate.log}`] : []),
      ...(status.review.report ? [`Review report: ${status.review.report}`] : []),
    ].join('\n') + '\n'
  );
}
