import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return files(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });
}

// Static and dynamic relative imports, as repository paths.
function imports(file: string) {
  const text = readFileSync(join(root, file), 'utf8');
  return [...text.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)].map((match) =>
    relative(root, resolve(root, dirname(file), match[1]!)),
  );
}

const sources = ['src', 'bin', 'scripts'].flatMap(files);

// Each rule names the files it applies to and the imports they may not make.
const rules: { name: string; from: (file: string) => boolean; to: (target: string) => boolean }[] =
  [
    {
      // The hook dispatcher is an entry point; modules take what they need from below it.
      name: 'only entry points import src/hook/handle.ts',
      from: (file) => file.startsWith('src/'),
      to: (target) => target === 'src/hook/handle.ts',
    },
    {
      // Each harness driver knows only its own tool; the engine decides what to do with it.
      name: 'src/harness imports only src/harness and src/types.ts',
      from: (file) => file.startsWith('src/harness/'),
      to: (target) => !target.startsWith('src/harness/') && target !== 'src/types.ts',
    },
    {
      name: 'src/project imports only src/project, src/types.ts and src/plugin.ts',
      from: (file) => file.startsWith('src/project/'),
      to: (target) =>
        !target.startsWith('src/project/') && !['src/types.ts', 'src/plugin.ts'].includes(target),
    },
    {
      // The hook reads runner calls with the CLI's parser, but never runs setup or the factory.
      name: 'the hook does not import the factory or setup',
      from: (file) => file.startsWith('src/hook/'),
      to: (target) => /^src\/(factory|setup)\//.test(target),
    },
    {
      // These two files move to halvard-forge, which sees only the engine's public surface.
      name: 'the factory runner and job store reach the engine only through src/engine.ts',
      from: (file) => ['src/factory/run.ts', 'src/factory/store.ts'].includes(file),
      to: (target) => !target.startsWith('src/factory/') && target !== 'src/engine.ts',
    },
    {
      name: 'only the factory and entry points import src/factory',
      from: (file) => file.startsWith('src/') && !file.startsWith('src/factory/'),
      to: (target) => target.startsWith('src/factory/'),
    },
  ];

test('imports point down the layers', () => {
  const violations = sources.flatMap((file) =>
    rules.flatMap((rule) =>
      rule.from(file)
        ? imports(file)
            .filter(rule.to)
            .map((target) => `${rule.name}: ${file} imports ${target}`)
        : [],
    ),
  );
  assert.deepEqual(violations, []);
});

// The first import cycle found by a depth-first walk, as the files around it.
function cycle(graph: Map<string, string[]>) {
  const done = new Set<string>();
  const path: string[] = [];
  const walk = (file: string): string[] | null => {
    const at = path.indexOf(file);
    if (at >= 0) return [...path.slice(at), file];
    if (done.has(file)) return null;
    path.push(file);
    for (const target of graph.get(file) ?? []) {
      const found = walk(target);
      if (found) return found;
    }
    path.pop();
    done.add(file);
    return null;
  };
  for (const file of graph.keys()) {
    const found = walk(file);
    if (found) return found;
  }
  return null;
}

test('src has no import cycles', () => {
  const src = sources.filter((file) => file.startsWith('src/'));
  const graph = new Map(src.map((file) => [file, imports(file)]));
  assert.equal(cycle(graph)?.join(' -> ') ?? null, null);
});

test('the import scan sees relative imports', () => {
  assert.ok(imports('bin/hook.ts').includes('src/hook/handle.ts'));
  assert.ok(imports('bin/halvard.ts').includes('src/workflow/complete.ts'));
});
