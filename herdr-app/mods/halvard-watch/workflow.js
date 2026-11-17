// Pure presentation rules. Historical events never claim current-tree verification.
export function workflowView(events, branch, task, status, error, loading) {
  if (loading) return { stage: 'Loading workflow…', actor: null, blocker: null, next: 'Resolving this repository and task.', verified: false };
  if (error) return { stage: 'Workflow unavailable', actor: 'You', blocker: error, next: 'Inspect the status command or log access; old evidence is historical.', verified: false };
  if (status && status.branch === branch) return { stage: status.stage.replaceAll('-', ' '), actor: status.actor, blocker: status.blocker, next: status.next, command: status.command, verified: true, at: status.checkedAt, gate: status.gate, review: status.review };
  const scoped = events.filter((e) => e.branch === branch && (!task || e.task === task.file.replace(/\.md$/, '')));
  const review = [...scoped].reverse().find((e) => e.kind === 'review');
  const gate = [...scoped].reverse().find((e) => e.kind === 'gate');
  const blocked = review?.verdict === 'blocked' ? `Review round ${review.round ?? '?'} blocked` : gate?.passed === false ? 'Gate failed' : null;
  return {
    stage: task ? `Task: ${task.status ?? 'open'}` : 'No active task', actor: null, blocker: blocked,
    next: blocked ? 'Read the gate or review evidence in the responsible agent pane.' : task?.next ?? 'Start a Solo task, or configure a team and open Team Hall.',
    verified: false, at: null,
  };
}

export function attentionPane(events, open, root, repos, actor, pending, branch) {
  const local = open.filter((p) => Object.hasOwn(repos, p.cwd ?? '') ? repos[p.cwd] === root : p.cwd === root);
  const request = pending?.find((request) => !branch || [...events].reverse().find((e) => e.kind === 'ask' && e.request === request.id)?.branch === branch);
  if (request?.session) {
    const session = [...events].reverse().find((e) => e.kind === 'session' && e.session === request.session);
    const current = session?.terminal && [...events].reverse().find((e) => e.kind === 'session' && e.terminal === session.terminal);
    const pane = current?.session === request.session && local.find((p) => p.terminal === session.terminal);
    if (pane) return pane.pane;
    return null;
  }
  return local.find((p) => p.program?.name === actor || (actor === 'cursor' && p.program?.name === 'cursor-agent'))?.pane ?? (!actor ? local.find((p) => p.status === 'blocked')?.pane : null) ?? null;
}
