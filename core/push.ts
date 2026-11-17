import { currentBranch, git } from './project.ts';
import { commands } from './guard/shell.ts';
import type { Project } from './types.ts';

// Session consent applies only to a single explicit remote and the current branch.
// Other push spellings keep their ordinary one-operation approval path.
export function pushScope(project: Project, text: string) {
  const parts = commands(text);
  if (parts?.length !== 1 || parts[0]?.[0] !== 'git' || parts[0][1] !== 'push') return null;
  const args = parts[0].slice(2);
  const flags = new Set(['-u', '--set-upstream', '--force-with-lease', '--force', '-f']);
  if (args.some((arg) => arg.startsWith('-') && !flags.has(arg))) return null;
  const targets = args.filter((arg) => !arg.startsWith('-'));
  if (targets.length !== 2) return null;
  const [remote, ref] = targets as [string, string];
  const branch = currentBranch(project.root);
  if (!branch || project.config.protectedBranches.includes(branch)) return null;
  const destination = ref.replace(/^HEAD:/, '').replace(/^refs\/heads\//, '');
  if (destination !== branch) return null;
  try {
    const urls = git(project.root, ['remote', 'get-url', '--push', '--all', remote])
      .trim()
      .split('\n');
    if (urls.length !== 1 || !urls[0]) return null;
    return { branch, remote, url: urls[0] };
  } catch {
    return null;
  }
}
