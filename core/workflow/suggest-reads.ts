import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { existingLogDirectory, readEvents } from '../events.ts';
import { loadProject } from '../project.ts';
import { commands, shellKind } from '../guard/shell.ts';
import type { TypedReadCommand } from '../types.ts';

// Keep operand values, paths and credentials out of the log. Suggestions are
// exact command prefixes with no extra options, pending the owner's inspection.
export function readSuggestion(text: string): TypedReadCommand | null {
  if (shellKind(text, []) === 'read') return null;
  const parts = commands(text);
  if (parts?.length !== 1) return null;
  const prefix = parts[0]!.slice(0, 2);
  if (prefix.length !== 2 || !prefix.every((word) => /^[a-z][a-z0-9-]*$/i.test(word))) return null;
  if (!['query', 'inspect', 'status', 'list', 'check', 'lint', 'test'].includes(prefix[1]!))
    return null;
  return { prefix, options: {}, positionals: { min: 0, max: 0 } };
}

export function suggestReads(cwd: string) {
  const project = loadProject(cwd);
  const dir = existingLogDirectory(project.root);
  const files = dir
    ? [
        join(dir, 'events.jsonl'),
        ...readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => join(dir, entry.name, 'events.jsonl')),
      ]
    : [];
  const events = files
    .flatMap(readEvents)
    .filter((event) => event.kind === 'deny' || event.kind === 'ask');
  const candidates = new Map<string, TypedReadCommand>();
  for (const event of events) {
    const suggestion = event.readSuggestion as TypedReadCommand | undefined;
    if (
      suggestion?.prefix?.length === 2 &&
      suggestion.prefix.every((word) => /^[a-z][a-z0-9-]*$/i.test(word))
    ) {
      candidates.set(JSON.stringify(suggestion.prefix), {
        prefix: suggestion.prefix,
        options: {},
        positionals: { min: 0, max: 0 },
      });
    }
  }
  return {
    applied: false,
    observed: events.length,
    readCommands: [...candidates.values()],
    next: 'Inspect each executable and subcommand for side effects before adding an entry to .halvard.json readCommands. These proposals permit no additional arguments; add only options and operands you have checked. Older logs omit command prefixes and cannot be reconstructed.',
  };
}
