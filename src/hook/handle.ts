import type {
  Action,
  Harness,
  HookPayload,
  HookResult,
  ParsedCommand,
  PendingRequest,
  Project,
  ProjectConfig,
} from '../types.ts';
import { HARNESSES } from '../types.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentBranch, findRoot, loadProject, projectPath } from '../project/project.ts';
import { workspaceRoot } from '../project/paths.ts';
import { startupContext } from './context.ts';
import {
  GRANT_TTL,
  REQUEST_TTL,
  approve,
  clock,
  grantOf,
  isPending,
  logId,
  recordOutcome,
  short,
} from './approval.ts';
import { loadedSkills, normalize } from './tools.ts';
import { guard, paneRole } from './guard.ts';
import { parseShell, program } from './shell.ts';
import { HOOK_BUDGET, digest, fingerprint, sessionKey, withState } from '../state.ts';
import { hasReview } from '../workflow/review.ts';
import { parseCommand } from '../cli.ts';
import { planIntact, readTask } from '../workflow/tasks.ts';
import { clearTeamMarker, teamOnBranch } from '../events.ts';
import { logEvent } from '../workflow/log.ts';
import { claimsDone, completionStatus } from '../workflow/status.ts';
import { PLAN_CHANGED } from '../workflow/complete.ts';
import { journalMilestone, namedTaskFile } from '../extras/journal.ts';
import { pluginRoot, quote } from '../plugin.ts';

const runnerPath = () => resolve(pluginRoot, 'bin/halvard.ts');

export const gateCommand = (key: string) => `node ${quote(runnerPath())} gate ${key}`;

// The runner's location differs per harness install, so each session names its own.
export function reviewCall(key: string, harness: string, config: ProjectConfig) {
  if (config.review) {
    return `REVIEW_GATE_SESSION=${key} HALVARD_RUNNER=${quote(runnerPath())} ${quote(config.review[0]!)} <task-file> ${harness} [round]`;
  }
  return `node ${quote(runnerPath())} review <task-file> --author ${harness} --round <n> --gate-session ${key}`;
}

// Halvard's own runner, called as one plain command, optionally after a cd to the root.
function runnerCall(action: Action, root: string): ParsedCommand | null {
  if (action.kind !== 'shell') return null;
  let { segments } = parseShell(action.command);
  if (segments.length === 2 && segments[0]![0] === 'cd' && segments[0]!.length === 2) {
    try {
      if (realpathSync(resolve(action.cwd, segments[0]![1]!)) !== root) return null;
    } catch {
      return null;
    }
    segments = segments.slice(1);
  }
  if (segments.length !== 1) return null;
  const [node, runner, verb, ...args] = segments[0]!;
  if (node !== 'node' || !runner || !verb) return null;
  try {
    if (realpathSync(resolve(action.cwd, runner)) !== realpathSync(runnerPath())) return null;
    return parseCommand(verb, args);
  } catch {
    return null;
  }
}

// The wrapper in config.review. It counts as this session's review only with this
// session's key and harness; any call still names its task for the journal.
function wrapperCall(
  action: Action,
  key: string,
  harness: string,
  config: ProjectConfig,
  root: string,
) {
  if (action.kind !== 'shell' || config.review?.length !== 1) return null;
  const { segments } = parseShell(action.command);
  let words = segments[0];
  if (segments.length !== 1 || !words) return null;
  if (words[1]?.startsWith('HALVARD_RUNNER=')) words = [words[0]!, ...words.slice(2)];
  if (
    !words[0]?.startsWith('REVIEW_GATE_SESSION=') ||
    !words[1] ||
    resolve(root, words[1]) !== resolve(root, config.review[0]!)
  ) {
    return null;
  }
  return { task: words[2], own: words[0] === `REVIEW_GATE_SESSION=${key}` && words[3] === harness };
}

const READ_VERBS = [
  'version',
  'task-resume',
  'review-status',
  'doctor',
  'setup',
  'bootstrap',
  'history-plan',
  'history-digest',
  'retro-events',
];
const JOURNAL_VERBS = ['journal-init', 'journal-ingest', 'journal-scan', 'journal-commit'];

function runnerKind(call: ParsedCommand | null, key: string, harness: string) {
  if (!call) return null;
  if (call.verb === 'gate') return call.positional[0] === key ? 'gate' : 'write';
  if (call.verb === 'review') {
    return call.flags.author === harness && call.flags['gate-session'] === key ? 'review' : 'write';
  }
  if (READ_VERBS.includes(call.verb)) return 'read';
  if (call.verb === 'team' && ['show', 'panes'].includes(call.positional[0] ?? '')) return 'read';
  if (call.verb === 'metrics' && !call.flags.snapshot) return 'read';
  if (call.verb === 'task-start') return 'branch';
  // The journal writes only the personal vault, history-clean only harness histories, and
  // team summon only the run log's summon request before it opens panes.
  if (JOURNAL_VERBS.includes(call.verb) || call.verb === 'history-clean') return 'outside';
  if (call.verb === 'team' && call.positional[0] === 'summon') return 'outside';
  return 'write';
}

// Plan mode, a headless review, or an unattended plan run.
const readonlyMode = (payload: HookPayload) =>
  payload.permission_mode === 'plan' ||
  process.env.HALVARD_REVIEW === '1' ||
  process.env.HALVARD_READONLY === '1';

// An unattended run has nobody to answer an approval, so every ask becomes a denial.
export const unattended = () => process.env.HALVARD_UNATTENDED === '1';
// The command of the runner that started this agent, when it is a plain name.
const runnerCommand = () => {
  const name = process.env.HALVARD_RUNNER;
  return name && /^[a-z][a-z0-9-]{0,31}$/.test(name) ? name : null;
};
const unattendedRun = () => unattended() || process.env.HALVARD_READONLY === '1';
const UNATTENDED =
  'This is an unattended run: nobody can approve it, and the runner commits, pushes and opens the pull request itself. Do not retry; finish the task and report.';

async function extensions(project: Project) {
  const loaded = [];
  for (const path of project.config.extensions) {
    const file = projectPath(project.root, project.root, path);
    // Extension modules are trusted project code. Pin the import to its content.
    const url = pathToFileURL(resolve(project.root, file));
    url.searchParams.set('version', digest(readFileSync(url, 'utf8')));
    const module = (await import(url.href)) as {
      pre?: (input: Project & { action: Action }) => unknown;
      post?: (
        input: Project & { action: Action },
      ) => string | undefined | Promise<string | undefined>;
    };
    if (typeof module.pre !== 'function' && typeof module.post !== 'function') {
      throw new Error(`workflow extension has no pre/post export: ${path}`);
    }
    loaded.push(module);
  }
  return loaded;
}

export async function approveFromTerminal(cwd: string, key: string, id: string) {
  if (process.env.HALVARD_REVIEW === '1') throw new Error('approve runs only in your own terminal');
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(id)) {
    throw new Error('approve needs a session key and a request id');
  }
  const { outcome, message } = await approve(loadProject(cwd), null, key, id, 'terminal');
  if (outcome !== 'approved') throw new Error(message);
  return message;
}

// Decides, then records denials, asks and session starts in the run log. Logging never
// changes the decision.
export async function handle(harness: string | undefined, raw: unknown): Promise<HookResult> {
  const payload = raw as HookPayload;
  let result: HookResult;
  try {
    result = await decide(harness, raw);
  } catch (err) {
    // The harness blocks the tool on a hook error; the log keeps the denial, not the message.
    if (payload?.hook_event_name === 'PreToolUse') {
      try {
        const project = loadProject(payload.cwd);
        logEvent(project, 'deny', {
          harness: harness!,
          session: sessionKey(project.root, harness!, payload.session_id),
          tool: payload.tool_name ?? null,
          reason: 'hook error',
        });
      } catch {}
    }
    throw err;
  }
  const event = payload.hook_event_name;
  const kind =
    event === 'SessionStart'
      ? 'session'
      : event === 'PreToolUse' && result.decision
        ? result.decision
        : null;
  if (kind || (event === 'PostToolUse' && !payload.is_error)) {
    try {
      const project = loadProject(payload.cwd);
      const session = sessionKey(project.root, harness!, payload.session_id);
      if (kind) {
        logEvent(project, kind, {
          harness: harness!,
          session,
          ...(kind === 'session'
            ? { repoLevel: true, terminal: process.env.HC_TERMINAL_ID || null, role: paneRole() }
            : { tool: payload.tool_name ?? null, reason: (result.reason ?? '').split('\n')[0] }),
          ...(result.request ? { request: logId(result.request) } : {}),
        });
      } else {
        for (const skill of loadedSkills(payload)) {
          logEvent(project, 'skill', { harness: harness!, session, skill });
        }
      }
    } catch {}
  }
  return result;
}

async function decide(name: string | undefined, raw: unknown): Promise<HookResult> {
  if (!name || !(HARNESSES as readonly string[]).includes(name)) {
    throw new Error('unknown harness');
  }
  const harness = name as Harness;
  if (!raw || typeof raw !== 'object' || typeof (raw as HookPayload).cwd !== 'string') {
    throw new Error('hook requires a cwd');
  }
  const payload = raw as HookPayload;
  const event = payload.hook_event_name;
  const deadline = Date.now() + HOOK_BUDGET;
  const approval =
    event === 'UserPromptSubmit' &&
    typeof payload.prompt === 'string' &&
    payload.prompt.trim().match(/^approve halvard ([a-f0-9]{64})$/);
  // Ordinary prompts must remain usable even when project configuration is broken.
  if (event === 'UserPromptSubmit' && !approval) return {};
  // A personal install loads these hooks in every session; there is no project to guard here.
  if (!findRoot(payload.cwd)) return {};
  const project = loadProject(payload.cwd);
  const { root, config } = project;
  const key = sessionKey(root, harness, payload.session_id);
  if (event === 'SessionStart') {
    return {
      context: startupContext(
        project,
        key,
        gateCommand(key),
        reviewCall(key, harness, config),
        harness,
        paneRole(),
      ),
    };
  }
  if (event === 'UserPromptSubmit') {
    if (unattended()) return { context: `Approval refused. ${UNATTENDED}` };
    const id = (approval as RegExpMatchArray)[1]!;
    const { message } = await approve(project, harness, key, id, 'prompt', deadline);
    return { context: message };
  }
  if (event !== 'PreToolUse' && event !== 'PostToolUse') {
    throw new Error(`unsupported workflow event: ${event}`);
  }
  const action = normalize(project, payload);
  const pre = event === 'PreToolUse';
  if (action.kind === 'outside') {
    return unattendedRun() && pre
      ? {
          decision: 'deny',
          reason: 'An unattended run writes only inside its worktree and task workspace.',
        }
      : {};
  }
  if (action.kind === 'halvard') {
    return pre
      ? {
          decision: 'deny',
          reason: `${action.paths[0]} is Halvard's own data: personal settings or runner jobs. Agents may read it but never write it; ask the user. Agents write only in the task workspace, ${workspaceRoot()}.`,
        }
      : {};
  }
  // Each workspace file has one writer, named by its prefix: the pane's role in a team,
  // else the harness.
  if (action.kind === 'workspace') {
    const writer = paneRole() ?? harness;
    const foreign = pre && action.paths.find((path) => !basename(path).startsWith(`${writer}-`));
    if (!foreign) return {};
    const name = basename(foreign);
    const topic = name.replace(/^(?:claude|codex|lead|dev|reviewer)-/, '');
    return {
      decision: 'deny',
      reason: `${name} in the task workspace is not yours. Each file there has one writer, named by its prefix; write ${writer}-${topic} instead.`,
    };
  }
  const call = runnerCall(action, root);
  const wrapped = wrapperCall(action, key, harness, config, root);
  // A redirect writes a file whatever the runner does, so the guard judges the call as a
  // shell write; the call keeps its own approvals, such as team set's.
  const redirected = action.kind === 'shell' && parseShell(action.command).redirects;
  const runner = redirected
    ? null
    : wrapped?.own
      ? 'review'
      : wrapped
        ? 'write'
        : runnerKind(call, key, harness);
  const modules = await extensions(project);

  if (!pre) return postToolUse(project, harness, payload, action, call, wrapped?.task, modules);

  if (action.kind === 'shell') {
    if (
      call?.verb === 'approve' ||
      /halvard(?:\.ts)?['"]?\s+approve\s+[a-f0-9]{64}\b/.test(action.command)
    ) {
      return {
        decision: 'deny',
        reason:
          'Only the user approves workflow requests. Ask the user to run the approve command.',
      };
    }
    // Codex starts the approval dialog server for the user; an agent that ran it could
    // answer its own request.
    if (
      /approval-mcp(?:\.ts)?\b|hook\/approval\.ts\b/.test(action.command) &&
      !/\b(?:cat|less|head|tail|grep|rg|sed -n)\b/.test(action.command)
    ) {
      return {
        decision: 'deny',
        reason:
          "Only Codex starts Halvard's approval dialog server. Call the halvard_request_approval tool instead.",
      };
    }
    if (
      parseShell(action.command).segments.some((words) => {
        const w = program(words);
        return w.some(
          (word, i) => /(?:^|\/)halvard(?:\.ts)?$/.test(word) && w[i + 1] === 'factory',
        );
      })
    ) {
      return {
        decision: 'deny',
        reason: 'Factory commands run only from your own terminal, never from an agent session.',
      };
    }
    // A runner outside Halvard names its own command for the agents it starts, so they
    // cannot approve or build jobs through it.
    const runner = runnerCommand();
    if (
      runner &&
      parseShell(action.command).segments.some((words) =>
        words.some((word) => new RegExp(`(?:^|/)${runner}(?:\\.ts)?$`).test(word)),
      )
    ) {
      return {
        decision: 'deny',
        reason: `${runner} commands run only from your own terminal, never from an agent it started.`,
      };
    }
    // The gate's receipt binds to the tree it saw; inside a pipe, chain or redirect the
    // hook cannot tell what else ran around it.
    const shell = parseShell(action.command);
    const gateWords = shell.segments.some((words) => {
      const w = program(words);
      return w.some((word, i) => /(?:^|\/)halvard\.ts$/.test(word) && w[i + 1] === 'gate');
    });
    if (gateWords && (call?.verb !== 'gate' || shell.redirects)) {
      return {
        decision: 'deny',
        reason:
          'Run the gate as a plain command on its own; a pipe, chain or redirect loses its receipt.',
      };
    }
    if (JOURNAL_VERBS.includes(call?.verb ?? '') && (readonlyMode(payload) || unattendedRun())) {
      return {
        decision: 'deny',
        reason:
          'The journal writes, commits and pushes your vault. Run it outside plan, review and unattended runs.',
      };
    }
    // Any segment that runs team summon counts, so a chain cannot carry it past the refusal.
    const summons = parseShell(action.command).segments.some((words) => {
      const w = program(words);
      return w.some(
        (word, i) =>
          /(?:^|\/)halvard(?:\.ts)?$/.test(word) && w[i + 1] === 'team' && w[i + 2] === 'summon',
      );
    });
    if (summons && (readonlyMode(payload) || unattendedRun())) {
      return {
        decision: 'deny',
        reason:
          'team summon starts new agent panes. Run it outside plan, review and unattended runs.',
      };
    }
  }

  return withState(root, key, async (state) => {
    const branch = currentBranch(root);
    const team = teamOnBranch(root, branch);
    const verdict = guard(project, {
      action,
      branch,
      readonly: readonlyMode(payload),
      unattended: unattended(),
      runner,
      // Without a pane role, a harness that is not the dev's can only be the lead or reviewer.
      role: team ? (paneRole() ?? (harness === team.dev ? 'dev' : 'lead')) : null,
    });
    if (verdict.decision === 'deny') return { decision: 'deny', reason: verdict.reason };

    const done = claimsDone(action, config);
    let tree: string | undefined;
    const getTree = () => (tree ??= fingerprint(root, undefined, deadline));
    if (done) {
      const proof = await doneProof(project, action, getTree(), state.pass?.tree, key);
      if (proof) return { decision: 'deny', reason: proof };
    }
    for (const module of modules) {
      const reason = module.pre && (await module.pre({ root, config, action }));
      if (reason) return { decision: 'deny', reason: reason as string };
    }
    const reason =
      verdict.decision === 'ask'
        ? verdict.reason
        : call?.verb === 'history-clean'
          ? 'This deletes harness session history. Review the plan before approving.'
          : call?.verb === 'team' && call.positional[0] === 'set'
            ? 'This changes the team in the workflow configuration.'
            : undefined;
    if (!reason) {
      if (done) {
        const file = action.kind === 'files' ? action.files[0]?.path : undefined;
        logEvent(project, 'task-done', {
          harness,
          session: key,
          ...(file ? { task: basename(file, '.md') } : {}),
        });
        // A branch made later by hand under the same name must not inherit the team.
        if (file) {
          try {
            clearTeamMarker(root, basename(file, '.md'));
          } catch {}
        }
      }
      return {};
    }
    // Approval: one-use, bound to this exact operation, session and tree.
    const requestTree = getTree();
    const op = digest([
      harness,
      key,
      payload.tool_name,
      payload.tool_input,
      action,
      requestTree,
      state.revision,
    ]);
    const now = Date.now();
    const pending = isPending(state.pending) ? state.pending : null;
    const grant = grantOf(state);
    if (
      pending?.op === op &&
      grant?.id === pending.id &&
      grant.at >= pending.at &&
      now - grant.at <= GRANT_TTL
    ) {
      state.pending = null;
      state.approved = null;
      return {};
    }
    if (unattended()) return { decision: 'deny', reason: `${reason} ${UNATTENDED}` };
    if (grant) state.approved = null;
    const toolCall =
      typeof payload.tool_use_id === 'string' && payload.tool_use_id ? payload.tool_use_id : null;
    let current: PendingRequest;
    if (pending?.op === op && now - pending.at <= REQUEST_TTL) {
      current = {
        ...pending,
        call: toolCall ?? pending.call ?? null,
        mode: payload.permission_mode ?? null,
      };
    } else {
      const again = pending?.op === op;
      current = {
        id: digest([op, now, randomUUID()]),
        op,
        tree: requestTree,
        at: now,
        issue: again ? pending.issue + 1 : 1,
        root,
        summary: operationSummary(payload, action),
        call: toolCall,
        mode: payload.permission_mode ?? null,
        previous: again ? { id: pending.id, at: pending.at } : null,
      };
    }
    state.pending = current;
    const status =
      (current.previous
        ? `The earlier request for this operation (${short(current.previous.id)}) expired at ${clock(current.previous.at + REQUEST_TTL)}; this is a new request. `
        : '') +
      `Request ${short(current.id)} was issued at ${clock(current.at)} and expires at ${clock(current.at + REQUEST_TTL)}.`;
    return { decision: 'ask', reason: `${reason}\n${status}`, request: current.id, session: key };
  });
}

// A done claim holds only on the tree the session's gate passed, with a passing review,
// as a status-only edit, with any approved plan intact.
async function doneProof(
  project: Project,
  action: Action,
  tree: string,
  passed: string | undefined,
  key: string,
) {
  const { config } = project;
  if (tree !== passed)
    return `Run the full configured gate on this tree first: ${gateCommand(key)}`;
  if (action.kind !== 'files') return null;
  for (const file of action.files) {
    try {
      if (!planIntact(readTask(project, file.path))) return PLAN_CHANGED;
    } catch {}
  }
  if (!config.workflow.requireReview) return null;
  if (action.files.length !== 1) {
    return 'Mark one task done in a separate status-only edit; do not combine completion with code changes.';
  }
  const [file] = action.files;
  if (
    file!.after !==
    file!.before.replace(/^\*\*Status:\*\*[^\n]*$/m, () => completionStatus(config.doneMarker))
  ) {
    return 'Update task notes before final verification. The completion edit may change only task status.';
  }
  if (!(await hasReview(project, file!.path, tree))) {
    return 'Get a passing independent review on this tree before marking done.';
  }
  return null;
}

async function postToolUse(
  project: Project,
  harness: string,
  payload: HookPayload,
  action: Action,
  call: ParsedCommand | null,
  wrapped: string | undefined,
  modules: Awaited<ReturnType<typeof extensions>>,
): Promise<HookResult> {
  const { root, config } = project;
  const key = sessionKey(root, harness, payload.session_id);
  await hostAllowed(project, harness, key, payload);
  if (payload.is_error) return {};
  const notes = [];
  for (const module of modules) {
    const context = module.post && (await module.post({ root, config, action }));
    if (context) notes.push(context);
  }
  // A gate, review or task-done run, or an edit of one task file, can reach a journal
  // milestone. Read-only and unattended runs cannot journal.
  const verb = call?.verb;
  if (
    !readonlyMode(payload) &&
    !unattendedRun() &&
    (['gate', 'review', 'task-done'].includes(verb ?? '') || wrapped || action.kind === 'files')
  ) {
    const named =
      verb === 'review' || verb === 'task-done'
        ? call!.positional[0]
        : (wrapped ??
          (action.kind === 'files' && action.files.length === 1
            ? namedTaskFile(project, action.files[0]!.path)
            : undefined));
    try {
      const milestone =
        action.kind === 'files' && !named ? null : journalMilestone(project, harness, named);
      if (milestone) notes.push(milestone);
    } catch {}
  }
  return notes.length ? { context: notes.join('\n') } : {};
}

// Claude answers an ask in its own dialog, and no hook reports a rejection. When the exact
// call that was asked reaches PostToolUse, the user let it run.
async function hostAllowed(project: Project, harness: string, key: string, payload: HookPayload) {
  const call = payload.tool_use_id;
  if (harness !== 'claude' || typeof call !== 'string' || !call) return;
  try {
    const request = await withState(project.root, key, (state) => {
      const pending = isPending(state.pending) ? state.pending : null;
      if (!pending || pending.call !== call) return null;
      state.pending = null;
      return pending.id;
    });
    if (request) recordOutcome(project, harness, key, request, 'host-allowed', 'claude-native');
  } catch {}
}

// The operation an approval dialog shows. It stays in the private state file.
function operationSummary(payload: HookPayload, action: Action) {
  const text =
    action.kind === 'shell'
      ? action.command
      : action.kind === 'files'
        ? `${payload.tool_name ?? 'edit'}: ${action.files.map((file) => file.path).join(', ')}`
        : `${payload.tool_name ?? 'tool'} ${JSON.stringify(payload.tool_input ?? {})}`;
  return text.length > 4000 ? `${text.slice(0, 4000)}\n[truncated]` : text;
}
