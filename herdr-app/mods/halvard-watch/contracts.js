// Data-only boundary validation, shared verbatim with the Herdr mod.
/** @type {readonly ['pi', 'claude', 'codex', 'grok', 'cursor']} */
export const HARNESSES = ['pi', 'claude', 'codex', 'grok', 'cursor'];
/** @param {unknown} v @returns {v is Record<string, unknown>} */
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const harness = (v) => typeof v === 'string' && HARNESSES.some((name) => name === v);

/** @param {unknown} input @returns {string | null} */
export function teamError(input) {
  if (!object(input)) return 'team must be an object';
  for (const key of Object.keys(input)) {
    if (!['lead', 'dev', 'reviewer', 'investigator', 'monitor'].includes(key))
      return `unknown team option: ${key}`;
  }
  for (const role of ['lead', 'dev', 'reviewer']) {
    if (!harness(input[role])) return `team ${role} must be ${HARNESSES.join(', ')}`;
  }
  if (input.investigator != null && !harness(input.investigator))
    return `team investigator must be ${HARNESSES.join(', ')} or null`;
  if (input.lead === input.dev) return 'the team lead and dev must be different harnesses';
  if (input.reviewer === input.dev)
    return 'the team reviewer must not be the dev, whose work it reviews';
  if (input.monitor !== undefined && !object(input.monitor))
    return 'team monitor must be an object';
  const m = { watch: true, nudge: true, approve: 'reads-edits-gate', ...input.monitor };
  if (
    Object.keys(m).some((k) => !['watch', 'nudge', 'approve'].includes(k)) ||
    typeof m.watch !== 'boolean' ||
    typeof m.nudge !== 'boolean' ||
    !['reads-edits-gate', 'none'].includes(m.approve)
  ) {
    return 'team monitor takes watch and nudge (true or false) and approve (reads-edits-gate or none)';
  }
  return null;
}

/** @param {unknown} m @returns {string | null} */
export function taskMetadataError(m) {
  if (
    !object(m) ||
    m.version !== 1 ||
    !harness(m.author) ||
    typeof m.branch !== 'string' ||
    typeof m.base !== 'string' ||
    !/^[a-f0-9]{40,64}$/.test(m.base) ||
    typeof m.title !== 'string' ||
    (m.plan !== undefined &&
      (!object(m.plan) ||
        !/^[a-f0-9]{64}$/.test(String(m.plan.digest)) ||
        typeof m.plan.approvedBy !== 'string' ||
        typeof m.plan.at !== 'string'))
  )
    return 'invalid task metadata';
  return null;
}
