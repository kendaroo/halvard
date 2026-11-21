import type { Driver, TranscriptItem } from './types.ts';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { APPROVAL_TOOL } from '../types.ts';
import { object, standardOutput, texts } from './shared.ts';

const CODEX_DENIAL = 'Command blocked by PreToolUse hook: ';
const CODEX_SCRIPT_ERROR = `Script error:\n${CODEX_DENIAL}`;

// Codex code-mode output nests command results inside JSON strings. A rejected entry
// holds the blocked command, which never ran, so its text is not command output.
function unwrap(text: string, depth = 0): string[] {
  if (depth > 3 || !/^\s*[[{]/.test(text)) return [text];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [text];
  }
  const leaves: string[] = [];
  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      leaves.push(...unwrap(value, depth + 1));
    } else if (value && typeof value === 'object' && object(value).status !== 'rejected') {
      Object.values(value).forEach(walk);
    }
  };
  walk(parsed);
  return leaves;
}

// Codex rejects a call as a script error block or as a rejected entry at the top of its
// result envelope, alone or in a parallel-call array. Nothing below that is searched,
// since command output can hold any value. Codex appends the blocked command, which
// can carry anything the agent typed.
function codexDenials(text: string): string[] {
  const reason = (value: string) => value.slice(CODEX_DENIAL.length).split(/\.? Command: /)[0]!;
  if (text.startsWith(CODEX_SCRIPT_ERROR)) return [reason(text.slice('Script error:\n'.length))];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  return (Array.isArray(parsed) ? parsed : [parsed])
    .map(object)
    .flatMap((entry) =>
      entry.status === 'rejected' &&
      typeof entry.reason === 'string' &&
      entry.reason.startsWith(CODEX_DENIAL)
        ? [reason(entry.reason)]
        : [],
    );
}

// Codex writes its final message to the file named by -o.
export const codex: Driver = {
  name: 'codex',
  settingsDir: '.codex',
  // Codex does not enforce ask, so a request for approval denies until it is approved.
  // Halvard's MCP tool shows the user a dialog for it; see src/hook/approval-mcp.ts.
  output: (event, result) =>
    standardOutput(event, result, { askAsDeny: true, dialog: APPROVAL_TOOL }),
  agent: {
    command: ({ stage, output }) => [
      'codex',
      'exec',
      '--sandbox',
      stage === 'plan' ? 'read-only' : 'workspace-write',
      '--skip-git-repo-check',
      '--color',
      'never',
      '-o',
      output,
      '-',
    ],
    result: (_stdout, output) => ({ text: readFileSync(output, 'utf8'), error: null }),
  },
  review: {
    // Read-only sandbox in the repository: commands can read it but not write or reach the
    // network. Web search is off, and no MCP server from a project config loads.
    command: ({ settings, output, root }) => [
      'codex',
      'exec',
      '--ignore-user-config',
      '--ignore-rules',
      '--sandbox',
      'read-only',
      '-c',
      'web_search="disabled"',
      '-c',
      'mcp_servers={}',
      '--cd',
      root,
      '--ephemeral',
      '--skip-git-repo-check',
      '--color',
      'never',
      '-o',
      output,
      ...(settings.model ? ['--model', settings.model] : []),
      ...(settings.effort ? ['-c', `model_reasoning_effort="${settings.effort}"`] : []),
      '-',
    ],
    result: (_stdout, output) => ({ text: readFileSync(output, 'utf8'), models: [] }),
  },
  workspace: (path) =>
    `Add ${JSON.stringify(path)} to writable_roots under [sandbox_workspace_write] in ~/.codex/config.toml`,
  history: {
    root: () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
    transcripts: ['sessions', 'archived_sessions'],
    item: (record) => {
      const payload = object(record.payload);
      const item: TranscriptItem = { time: record.timestamp, prompts: [], results: [] };
      if (['session_meta', 'turn_context'].includes(record.type as string)) item.cwd = payload.cwd;
      if (
        record.type === 'event_msg' &&
        payload.type === 'user_message' &&
        typeof payload.message === 'string'
      ) {
        item.prompts.push(payload.message);
      }
      if (
        record.type === 'response_item' &&
        ['function_call_output', 'custom_tool_call_output'].includes(payload.type as string)
      ) {
        const output = texts(payload.output);
        item.results.push({
          texts: output
            .filter((text) => !text.startsWith(CODEX_SCRIPT_ERROR))
            .flatMap((text) => unwrap(text)),
          denials: output.flatMap(codexDenials),
        });
      }
      return item;
    },
  },
};
