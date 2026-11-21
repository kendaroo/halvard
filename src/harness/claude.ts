import type { Driver, TranscriptItem } from './types.ts';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { object, standardOutput, texts } from './shared.ts';

// Claude reports a hook denial as an error tool result in this shape.
const CLAUDE_DENIAL = /^PreToolUse:[\w.-]+ hook error: ([\s\S]*)$/;

interface Envelope {
  result?: unknown;
  is_error?: unknown;
  modelUsage?: Record<string, unknown>;
}

export const claude: Driver = {
  name: 'claude',
  settingsDir: '.claude',
  output: (event, result) => standardOutput(event, result),
  agent: {
    command: ({ stage, workspace }) => [
      'claude',
      '-p',
      '--output-format',
      'json',
      '--permission-prompts',
      'none',
      // A plan run only reads; a build run edits files and runs commands in its worktree.
      ...(stage === 'plan'
        ? ['--permission-mode', 'dontAsk', '--allowedTools', 'Read,Grep,Glob']
        : ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep']),
      // --add-dir takes a list and would swallow a trailing prompt, so Claude reads it on stdin.
      '--add-dir',
      workspace,
    ],
    result: (stdout) => {
      const envelope = JSON.parse(stdout) as Envelope;
      if (envelope.is_error || typeof envelope.result !== 'string') {
        return { text: '', error: `Claude reported an error: ${String(envelope.result)}` };
      }
      return { text: envelope.result, error: null };
    },
  },
  review: {
    // The review runs in the repository. Restricted mode confines the file tools to it and
    // ignores settings files, so no allow rule widens it; the only tools read, and none
    // reaches the network.
    command: ({ settings }) => [
      'claude',
      '-p',
      '--output-format',
      'json',
      '--restricted',
      '--tools',
      'Read,Grep,Glob',
      '--permission-mode',
      'dontAsk',
      '--permission-prompts',
      'none',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--settings',
      '{"disableAllHooks":true}',
      '--no-session-persistence',
      ...(settings.model ? ['--model', settings.model] : []),
      ...(settings.effort ? ['--effort', settings.effort] : []),
      'Review the supplied evidence and return only the requested JSON verdict.',
    ],
    result: (stdout) => {
      const envelope = JSON.parse(stdout) as Envelope;
      if (envelope.is_error || typeof envelope.result !== 'string') {
        throw new Error('Claude did not produce a successful review');
      }
      return { text: envelope.result, models: Object.keys(envelope.modelUsage ?? {}) };
    },
  },
  workspace: (path) =>
    `Add ${JSON.stringify(path)} to permissions.additionalDirectories in ~/.claude/settings.json`,
  history: {
    root: () => resolve(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')),
    transcripts: ['projects'],
    item: (record) => {
      const item: TranscriptItem = {
        cwd: record.cwd,
        time: record.timestamp,
        prompts: [],
        results: [],
      };
      if (record.type !== 'user' || record.isMeta) return item;
      const content = object(record.message).content;
      if (typeof content === 'string') item.prompts.push(content);
      if (!Array.isArray(content)) return item;
      for (const block of content.map(object)) {
        if (block.type === 'tool_result') {
          const output = texts(block.content);
          item.results.push({
            texts: output,
            denials:
              block.is_error === true
                ? output.flatMap((text) => text.match(CLAUDE_DENIAL)?.slice(1) ?? [])
                : [],
          });
        } else if (block.type === 'text' && typeof block.text === 'string') {
          item.prompts.push(block.text);
        }
      }
      return item;
    },
  },
};
