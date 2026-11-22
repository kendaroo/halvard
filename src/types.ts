// Shared contracts. Boundary assertions accompany the existing runtime checks.
export const HARNESSES = ['claude', 'codex'] as const;
export type Harness = (typeof HARNESSES)[number];

// Effort levels both harnesses accept.
export const REVIEW_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number];

// Settings for a harness when it reviews.
export interface ReviewerSettings {
  model?: string | undefined;
  effort?: ReviewEffort | undefined;
}

export interface ReviewException {
  maxRound: number;
  reason: string;
}

export interface ReviewDeferral {
  finding: string;
  approvedBy: string;
  reason: string;
  override?: boolean;
}

export interface FlowConfig {
  taskDirectory: string;
  baseBranch: string;
  featurePrefix: string;
  fixPrefix: string;
  requireReview: boolean;
  reviewers: Record<string, ReviewerSettings>;
  reviewTimeout: number;
  reviewExclude: string[];
  reviewContext: string[];
  // The project glossary and decision log: read by every skill, always sent to the reviewer.
  domainDocs: string[];
  reviewExceptions: Record<string, ReviewException>;
  reviewDeferrals: Record<string, ReviewDeferral[]>;
  stacks: string | null;
}

export interface StackStamp {
  name: string;
  commit: string | null;
  modified: boolean;
  gate: string[][];
}

export interface ProjectConfig {
  version?: number;
  protectedBranches: string[];
  taskFiles: string[];
  doneMarker: string;
  gate: string[] | string[][] | null;
  review: string[] | null;
  skillRoots: string[];
  requiredSkills: string[];
  extensions: string[];
  stack: StackStamp | null;
  team: TeamConfig | null;
  factory: FactoryConfig | null;
  workflow: FlowConfig;
}

// Factory mode: a local runner plans and builds backlog tasks in parallel worktrees.
export interface FactoryConfig {
  // Markdown specs, one task per file.
  backlog: string;
  // The harness that plans and builds; the other one reviews.
  author: Harness;
  // Commands run in each fresh worktree, such as installing dependencies.
  setup: string[][];
  // Jobs that build at the same time, each in its own worktree.
  parallel: number;
  // Wall-clock limits in seconds.
  timeouts: { plan: number; build: number };
  // Agent runs after the first build that fix a failed gate or a blocked review.
  maxFixPasses: number;
  draft: boolean;
}

// A Herdr team: one pane per role. Two harnesses fill three roles, so a pane's role comes
// from HALVARD_ROLE, not from its harness.
export const ROLES = ['lead', 'dev', 'reviewer'] as const;
export type Role = (typeof ROLES)[number];

export interface TeamConfig {
  lead: Harness;
  dev: Harness;
  reviewer: Harness;
  // What the lead does with the other panes through Herdr.
  monitor: { watch: boolean; nudge: boolean; approve: 'reads-edits-gate' | 'none' };
}

export interface Project {
  root: string;
  config: ProjectConfig;
}

export interface EditPairInput {
  oldText?: unknown;
  old_string?: unknown;
  newText?: unknown;
  new_string?: unknown;
}

export interface ToolInput extends EditPairInput {
  [key: string]: unknown;
  edits?: unknown;
  command?: unknown;
  cmd?: unknown;
  path?: unknown;
  file_path?: unknown;
  notebook_path?: unknown;
  content?: unknown;
  workdir?: unknown;
  cwd?: unknown;
  new_source?: unknown;
  subagent_type?: unknown;
  replace_all?: unknown;
}

export interface HookPayload {
  cwd: string;
  session_id?: unknown;
  hook_event_name?: string | undefined;
  tool_name?: string | undefined;
  tool_input?: ToolInput | string | undefined;
  tool_use_id?: unknown;
  permission_mode?: string | undefined;
  prompt?: string | undefined;
  is_error?: boolean | undefined;
  // The host reports no failure for this call, so a PostToolUse may follow one that failed.
  outcome_unknown?: true | undefined;
}

export interface FileChange {
  path: string;
  before: string;
  after: string | null;
}

export type Action =
  | { kind: 'shell'; command: string; cwd: string; input: ToolInput }
  | { kind: 'files'; files: FileChange[] }
  | { kind: 'workspace'; paths: string[] }
  | { kind: 'halvard'; paths: string[] }
  | { kind: 'read' | 'outside' | 'unknown' };

export interface HookResult {
  decision?: 'deny' | 'ask';
  reason?: string;
  request?: string;
  // The session key that holds the pending request, for hosts approved from a terminal.
  session?: string;
  context?: string;
}

export interface ParsedCommand {
  verb: string;
  positional: string[];
  flags: Record<string, string | boolean | undefined>;
}

export interface TaskMetadata {
  version: number;
  title: string;
  author: string;
  branch: string;
  base: string;
  small?: boolean;
  // The issue-tracker key the task works on, such as VIS-4804; the journal files it there.
  ticket?: string;
  // How the task runs: one agent, or a Herdr team. Absent means solo.
  mode?: 'solo' | 'team';
  reviewCycle?: string;
  // An approved plan: the SHA-256 of the task's Approved plan section and who approved it.
  plan?: { digest: string; approvedBy: string; at: string };
}

export interface Task {
  file: string;
  content: string;
  metadata: TaskMetadata;
}

export interface ReviewFinding {
  severity: 'blocking' | 'should-fix' | 'nit';
  location: string;
  problem: string;
  suggestion: string;
  // The input or steps, the line that mishandles them and the wrong result. A blocking
  // finding without one is recorded as should-fix.
  trigger?: string;
  // Whether this diff introduced the problem or made it worse.
  introduced?: boolean;
  // Set by the runner when it recorded a blocking finding as should-fix, with the reason.
  downgraded?: string;
  deferral?: string;
  // In a re-review, the preceding finding this one repeats, as round<N>#<position>.
  previous?: string;
}

// What became of a finding by the next round.
export interface FindingOutcome {
  finding: string;
  severity: ReviewFinding['severity'];
  outcome: 'fixed' | 'unresolved' | 'deferred';
}

export interface ReviewVerdict {
  verdict: 'pass' | 'blocked';
  standards: string;
  spec: string;
  findings: ReviewFinding[];
}

export interface ReviewRecord extends ReviewVerdict {
  reviewer: string;
  model: string;
  authorization: string | null;
  requestedModel: string;
  // The reasoning effort the reviewer ran at; absent in rounds recorded before Halvard set it.
  effort?: string;
  transport: string;
  author: string;
  tree: string;
  base: string;
  round: number;
  // Digest of each reviewed path, for the next round's files-changed-since list.
  files?: Record<string, string>;
  // Short hashes of each line of each reviewed file, for the next round's changed lines.
  lines?: Record<string, string[]>;
  // The task's Out of scope, Assumptions and Decisions as they stood at round 1.
  scope?: string;
  deferrals?: (ReviewDeferral & Pick<ReviewFinding, 'severity' | 'location' | 'problem'>)[];
  // In a re-review, what became of each of the preceding round's findings.
  outcomes?: FindingOutcome[];
  report?: string;
}

export interface RunningReview {
  id: string;
  ownerPid: number;
  reviewerPid: number | null | undefined;
  phase: string;
  startedAt: string;
}

export interface Receipt {
  tree: string;
  base?: string;
  command?: string[] | string[][];
  at?: string;
}

// One approval request. `op` digests the exact operation, session, tree and revision;
// `id` is unique to this issue of it, so a response to an expired issue never applies to
// a later one. `summary` names the operation for an approval dialog and stays in the
// private state file, never in the run log.
// The Codex MCP tool that shows the user an approval dialog for a request.
export const APPROVAL_TOOL = 'halvard_request_approval';

export interface PendingRequest {
  id: string;
  op: string;
  tree: string;
  at: number;
  issue: number;
  root: string;
  summary: string;
  // The host's id for the tool call that was asked, for correlating its outcome.
  call?: string | null;
  // The host's permission mode when the operation last asked; the user can change it mid-session.
  mode?: string | null;
  // The issue this one replaced after it expired.
  previous?: { id: string; at: number } | null;
}

export interface Grant {
  id: string;
  at: number;
  via: ApprovalVia;
}

export type ApprovalVia = 'prompt' | 'terminal' | 'codex-elicitation';

export interface WorkflowState {
  revision: number;
  pass: Receipt | null;
  pending: PendingRequest | null;
  // A grant for the pending request. Older state files hold a bare id, which grants nothing.
  approved: Grant | string | null;
  gate: string | null;
  first?: ReviewRecord;
  second?: ReviewRecord;
  extraReviews?: ReviewRecord[];
  running?: RunningReview | null;
  history?: { event: string; run: RunningReview; at: string }[];
  additionalReviewAuthorization?: unknown;
}

export interface Skill {
  name: string;
  description: string;
  file: string;
  content: string;
  bundled?: boolean;
}

export interface Extension {
  pre?: (input: Project & { action: Action }) => unknown | Promise<unknown>;
  post?: (input: Project & { action: Action }) => string | undefined | Promise<string | undefined>;
}

export interface NativeHookOutput {
  hookSpecificOutput?: {
    hookEventName?: string | undefined;
    permissionDecision?: string;
    permissionDecisionReason?: string | undefined;
    additionalContext?: string;
  };
}
