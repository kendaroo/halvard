import type { FileChange, Project } from '../types.ts';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG, gateSteps, inside, matches, projectPath } from '../project.ts';
import { drivers } from '../harnesses/index.ts';

// Edits that could rewrite the agent's own permissions, Git internals or the checks
// behind the done proof still ask.
export function protectedPatterns(project: Project, _includeManifests = true) {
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
    ...config.gateInputs.map((path) => projectPath(root, root, path)),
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

// Dependency and descriptive metadata edits are ordinary development. Scripts,
// workspace routing and package-manager settings define which checks actually run.
// Unknown/invalid manifests fail closed; explicit gateInputs always protect the file.
export function manifestChecksChanged(before: string, after: string | null) {
  const canonical = (value: unknown): string => {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return (
        '{' +
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, entry]) => JSON.stringify(key) + ':' + canonical(entry))
          .join(',') +
        '}'
      );
    }
    return JSON.stringify(value) ?? 'null';
  };
  const definitions = (text: string) => {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('invalid manifest');
    const ordinary = new Set([
      'name',
      'version',
      'description',
      'keywords',
      'homepage',
      'bugs',
      'license',
      'author',
      'contributors',
      'funding',
      'repository',
      'private',
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'peerDependenciesMeta',
      'optionalDependencies',
    ]);
    return canonical(
      Object.fromEntries(Object.entries(value).filter(([key]) => !ordinary.has(key))),
    );
  };
  try {
    return after === null || definitions(before) !== definitions(after);
  } catch {
    return true;
  }
}

export function protectedChange(project: Project, file: FileChange) {
  return protectedChanges(project, [file]);
}

export function protectedChanges(project: Project, files: FileChange[]) {
  const strict = protectedPatterns(project, false);
  const all = protectedPatterns(project);
  return files.some(
    (file) =>
      matches(file.path, strict) ||
      (matches(file.path, all) && (file.opaque || manifestChecksChanged(file.before, file.after))),
  );
}
