import './environment.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pluginRoot } from '../core/shared/plugin.ts';

test('startup context fits the native preview at long plugin paths', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'halvard-context-path-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  for (const length of [86, 140]) {
    const root = join(base, 'x'.repeat(Math.max(8, length - base.length - 1)));
    mkdirSync(join(root, 'tests'), { recursive: true });
    for (const path of [
      'core',
      'bin',
      'skills',
      'package.json',
      'tests/context.test.ts',
      'tests/environment.ts',
      'tests/hook-fixture.ts',
    ])
      cpSync(join(pluginRoot, path), join(root, path), { recursive: true });
    const result = spawnSync(
      process.execPath,
      [
        '--test',
        '--test-reporter=tap',
        '--test-name-pattern=^startup context stays inside the native preview',
        join(root, 'tests/context.test.ts'),
      ],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
        env: { ...process.env, NODE_TEST_CONTEXT: undefined },
      },
    );
    assert.equal(
      result.status,
      0,
      `${root.length}-character plugin path: ${result.stdout}${result.stderr}`,
    );
    assert.match(result.stdout, /# tests 1\b/);
    assert.match(result.stdout, /# pass 1\b/);
  }
});
