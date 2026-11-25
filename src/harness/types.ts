import type { Harness, HookResult, NativeHookOutput, ReviewerSettings } from '../types.ts';

export type Raw = Record<string, unknown>;

export type Stage = 'plan' | 'build';

// One headless unattended run. The prompt goes on standard input; output names a
// last-message file for a host that writes one.
export interface AgentRequest {
  stage: Stage;
  output: string;
  workspace: string;
}

export interface AgentOutput {
  text: string;
  error: string | null;
}

// One headless review. The evidence is in input as well, for hosts that read it from a file.
// The reviewer runs read-only in root, the repository.
export interface ReviewRequest {
  settings: ReviewerSettings;
  root: string;
  output: string;
  input: string;
}

// The verdict text and the models the host reports it used, if any.
export interface ReviewOutput {
  text: string;
  models: string[];
}

// What one transcript line says, for the retro: where and when, the user's prompts, and
// each tool result with the hook denials in it. Each tool reports a hook denial in its own
// shape; reason text elsewhere is not a denial.
export interface TranscriptItem {
  cwd?: unknown;
  time?: unknown;
  prompts: string[];
  results: { texts: string[]; denials: string[] }[];
}

// Everything Halvard knows about one harness. Adding a harness means writing one of these.
export interface Driver {
  name: Harness;
  // The folder in a repository that holds the tool's own settings. Agents change it only
  // with approval, and an unattended change to it is high risk.
  settingsDir?: string;
  // The hook's answer in the shape this host reads.
  output: (event: string | undefined, result: HookResult) => NativeHookOutput;
  // A headless unattended run; the prompt goes on standard input.
  agent: {
    command: (request: AgentRequest) => string[];
    result: (stdout: string, output: string) => AgentOutput;
  };
  // A headless, read-only review in the repository; the evidence goes on standard input.
  review: {
    command: (request: ReviewRequest) => string[];
    result: (stdout: string, output: string) => ReviewOutput;
  };
  // How the user lets the harness write to the task workspace; Halvard never widens it itself.
  workspace: (path: string) => string;
  history: {
    // The folder the tool keeps its history in.
    root: () => string;
    // Folders under the root that hold session transcripts.
    transcripts: string[];
    item: (record: Raw) => TranscriptItem;
  };
}
