import type { Action, Project, Role } from '../types.ts';
import { ROLES } from '../types.ts';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG, gateSteps, inside, matches, projectPath } from '../project/project.ts';
import { drivers } from '../harness/index.ts';
import { parseShell, shipping, writes } from './shell.ts';

// The guard's rules, as pure decisions. The hook gathers the facts and owns state.
//
//   main is read-only        file edits and obvious shell writes there are denied
//   shipping asks            commit, merge, push and publish wait for the user's yes
//   protected files ask      .halvard.json, .git, harness settings and the gate's scripts
//   done needs proof         a task is marked done only with a gate receipt and a review
//   team roles               in a team task only the dev changes repository files

export interface Facts {
  action: Action;
  branch: string | null;
  // Plan mode, a headless review or an unattended plan run: nothing may change.
  readonly: boolean;
  // An unattended run has nobody to answer an ask.
  unattended: boolean;
  // The call is Halvard's own gate or review command for this session.
  runner: 'gate' | 'review' | 'read' | 'write' | 'branch' | 'outside' | null;
  // This pane's role when a team task is checked out, else null.
  role: Role | null;
}

export type Verdict =
  | { decision: 'allow' }
  | { decision: 'deny'; reason: string }
  | { decision: 'ask'; reason: string };

const allow: Verdict = { decision: 'allow' };
const deny = (reason: string): Verdict => ({ decision: 'deny', reason });
const ask = (reason: string): Verdict => ({ decision: 'ask', reason });

export const SHIPPING_REASON =
  'This command commits, merges, pushes or publishes. Review the exact command before approving.';

export function guard(project: Project, facts: Facts): Verdict {
  const { action, branch, readonly, runner, role } = facts;
  const { protectedBranches } = project.config;
  const onProtected = branch !== null && protectedBranches.includes(branch);

  if (runner === 'read') return allow;
  // Runner commands that write only outside the repository, such as the journal.
  if (runner === 'outside') return readonly ? deny('This session is read-only.') : allow;
  if (runner === 'gate' || runner === 'review') {
    if (readonly && runner === 'gate')
      return deny('This session is read-only; the gate runs in a build session.');
    if (runner === 'gate' && !project.config.gate) return deny('No project gate is configured.');
    return allow;
  }
  if (runner === 'branch') {
    return readonly ? deny('This session is read-only; start the task in a build session.') : allow;
  }

  if (action.kind === 'files') {
    if (readonly)
      return deny('This session is read-only. Exit plan or review mode before changing files.');
    if (!branch) return deny('Check out a branch before changing the project.');
    if (onProtected)
      return deny(`No work on protected branch ${branch}. Create a feature or fix branch first.`);
    if (role && role !== 'dev') {
      const notes = role === 'lead';
      const blocked = action.files.find(
        (change) => !(notes && matches(change.path, project.config.taskFiles)),
      );
      if (blocked) {
        return deny(
          `Team role: only the dev changes repository files.\nYou are the ${role}${notes ? ' and may edit only task notes' : ''}. Send ${blocked.path} to the dev in a brief.`,
        );
      }
    }
    if (action.files.some((file) => matches(file.path, protectedPatterns(project)))) {
      return ask(
        'This edit changes Git metadata, harness settings, or the workflow configuration and checks.',
      );
    }
    return allow;
  }

  if (action.kind === 'shell') {
    const parsed = parseShell(action.command);
    if (shipping(parsed)) {
      if (readonly)
        return deny('This session is read-only; it cannot commit, merge, push or publish.');
      // On a protected branch the user approves exactly one shipping step, so nothing else
      // may ride along in the same call.
      if (onProtected && (parsed.segments.length > 1 || parsed.redirects || parsed.opaque)) {
        return deny(
          `No work on protected branch ${branch}. Run each shipping command alone and plain, for example git push origin main, without a pipe, chain, cd or redirect; it then asks for approval.${parsed.opaque ? ' Write names literally, without variables or substitution.' : ''}`,
        );
      }
      return ask(SHIPPING_REASON);
    }
    if (runner === 'write') {
      if (readonly) return deny('This session is read-only.');
      if (onProtected)
        return deny(`No work on protected branch ${branch}. Create a feature or fix branch first.`);
      return allow;
    }
    if (readonly && writes(parsed)) {
      return deny('This session is read-only. Exit plan or review mode before changing files.');
    }
    if (onProtected && writes(parsed)) {
      return deny(`No work on protected branch ${branch}. Create a feature or fix branch first.`);
    }
    return allow;
  }
  // A tool Halvard cannot classify may change files, so read-only sessions refuse it.
  if (action.kind === 'unknown' && readonly) {
    return deny('This session is read-only, and this tool is not a known read.');
  }
  return allow;
}

// Edits that could rewrite the agent's own permissions, Git internals or the checks
// behind the done proof.
export function protectedPatterns(project: Project) {
  const { root, config } = project;
  const patterns = [
    CONFIG,
    `**/${CONFIG}`,
    '.git',
    '.git/**',
    '**/.git',
    '**/.git/**',
    ...drivers.flatMap(({ settingsDir }) => (settingsDir ? [`${settingsDir}/**`] : [])),
    '.agents/plugins/**',
    ...config.extensions,
  ];
  for (const command of [...(config.gate ? gateSteps(config.gate) : []), config.review]) {
    if (command && command[0]!.includes('/') && inside(root, resolve(root, command[0]!))) {
      patterns.push(projectPath(root, root, command[0]!));
    }
    // Scripts handed to an interpreter, as in ["node", "scripts/check.ts"].
    for (const arg of command?.slice(1) ?? []) {
      const file = resolve(root, arg);
      if (inside(root, file) && existsSync(file) && statSync(file).isFile()) {
        patterns.push(projectPath(root, root, arg));
      }
    }
  }
  return patterns;
}

// The pane's team role, set where Herdr starts the pane. Agents cannot change their
// harness's environment, so a role in it holds for the session.
export function paneRole(env: NodeJS.ProcessEnv = process.env): Role | null {
  const role = env.HALVARD_ROLE;
  return (ROLES as readonly string[]).includes(role ?? '') ? (role as Role) : null;
}
