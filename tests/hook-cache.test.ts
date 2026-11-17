import './environment.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fixture } from './hook-fixture.ts';
import { git } from '../core/project.ts';

test('hook compile caching preserves decisions and an unusable cache falls back without blocking reads', (t) => {
  const root = fixture(t);
  git(root, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  const temporary = mkdtempSync(join(tmpdir(), 'halvard-cache-probe-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const invoke = (write: boolean, disabled = false) =>
    spawnSync(process.execPath, [resolve(import.meta.dirname, '../bin/hook.ts'), 'claude'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        TMPDIR: temporary,
        NODE_COMPILE_CACHE: '',
        NODE_DISABLE_COMPILE_CACHE: disabled ? '1' : '',
      },
      input: JSON.stringify({
        cwd: root,
        session_id: 'cache',
        hook_event_name: 'PreToolUse',
        tool_name: write ? 'Write' : 'Bash',
        tool_input: write
          ? { file_path: 'source.txt', content: 'changed' }
          : { command: 'cat source.txt' },
      }),
    });
  const initial = invoke(false);
  assert.equal(initial.status, 0, initial.stderr);
  const cache = join(temporary, `halvard-${process.getuid?.() ?? 'user'}`, 'compile-cache');
  assert.equal(existsSync(cache), true);
  const deny = invoke(true);
  assert.match(deny.stdout, /"permissionDecision":"deny"/);
  chmodSync(cache, 0o777);
  const fallback = invoke(false);
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(fallback.stdout, initial.stdout);
  assert.equal(invoke(false, true).stdout, initial.stdout);
  assert.equal(invoke(true, true).stdout, deny.stdout);
});
