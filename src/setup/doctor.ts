import { existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { AUTHOR_ERROR, isHarness, otherHarness } from '../project/config.ts';
import { dataRoot } from '../project/paths.ts';
import { currentBranch, loadProject } from '../project/project.ts';
import { pluginRoot } from '../plugin.ts';
import { answers } from '../workflow/review.ts';
import { stacksDirectory } from './bootstrap.ts';

export function doctor(cwd: string, author?: string) {
  if (author !== undefined && !isHarness(author)) throw new Error(AUTHOR_ERROR);
  const { root, config } = loadProject(cwd);
  const issues = [];
  if (!config.gate) issues.push('No gate is configured; managed task completion is unavailable.');
  if (config.review) {
    const path = resolve(root, config.review[0]!);
    // existsSync also covers a parent that is a file, where statSync throws ENOTDIR.
    const wrapper = existsSync(path) ? statSync(path) : null;
    if (!wrapper?.isFile() || !(wrapper.mode & 0o111)) {
      issues.push(`Review wrapper ${config.review[0]} is missing or not executable.`);
    }
  }
  const stacks = stacksDirectory(config.workflow);
  if (stacks && !(existsSync(stacks) && statSync(stacks).isDirectory())) {
    issues.push(`Stacks directory ${stacks} is missing or not a directory.`);
  }
  const reviewer = author ? otherHarness(author) : null;
  if (config.workflow.requireReview && reviewer && !answers(reviewer)) {
    issues.push(
      `${reviewer} does not answer --version; reviews of ${author}'s work fall back to a fresh ${author} session until it does.`,
    );
  }
  const data = dataRoot();
  if (existsSync(data)) {
    const known = new Set(['config', 'factory', 'logs', 'metrics', 'workspace']);
    const stray = readdirSync(data).filter((name) => !known.has(name) && !name.startsWith('.'));
    if (stray.length) {
      issues.push(`${data} holds ${stray.join(', ')}, which Halvard does not use.`);
    }
  }
  return {
    root,
    branch: currentBranch(root),
    runner: resolve(pluginRoot, 'bin/halvard.ts'),
    gate: config.gate,
    requireReview: config.workflow.requireReview,
    reviewer,
    issues,
    note: 'Configuration checks do not prove native hooks are loaded or trusted.',
  };
}
