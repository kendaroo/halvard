import './environment.ts';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { Raw } from '../core/harnesses/types.ts';
import { toHookPayload } from '../core/harnesses/index.ts';
import { handle } from '../core/runtime.ts';
import { git, loadProject } from '../core/project.ts';
import { readState, sessionKey } from '../core/state.ts';
import { teamOnBranch } from '../core/events.ts';
import { runGate } from '../core/workflow/gate.ts';
import { reviewKey } from '../core/workflow/review.ts';
import { readTask, startTask } from '../core/workflow/tasks.ts';
import { fixture } from './review-fixture.ts';

for (const harness of ['claude', 'pi', 'codex', 'grok', 'cursor']) {
  test(`${harness}: equivalent native pre/post inputs complete a Team task`, async (t) => {
    const root = fixture(t, { requireReview: false });
    const file = join(root, '.halvard.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    config.team = {
      lead: harness === 'claude' ? 'codex' : 'claude',
      dev: harness,
      reviewer: harness === 'grok' ? 'codex' : 'grok',
    };
    writeFileSync(file, JSON.stringify(config));
    git(root, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qam',
      'configure team',
    ]);
    const task = startTask(root, {
      id: 'host-completion',
      title: 'Complete safely',
      author: harness,
      team: true,
    });
    const key = sessionKey(root, harness, 'host-completion');
    await runGate(root, key);
    const before = readFileSync(join(root, task.task), 'utf8');
    const after = before.replace('**Status:** open.', '**Status:** done.');
    const raw = (post: boolean): Raw => {
      if (harness === 'grok')
        return {
          cwd: root,
          sessionId: 'host-completion',
          hookEventName: post ? 'post_tool_use' : 'pre_tool_use',
          toolName: 'write_file',
          toolInput: post
            ? { content: after, file_path: task.task }
            : { path: task.task, contents: after },
        };
      if (harness === 'cursor')
        return {
          workspace_roots: [root],
          conversation_id: 'host-completion',
          hook_event_name: post ? 'postToolUse' : 'preToolUse',
          tool_name: 'write_file',
          tool_input: post
            ? JSON.stringify({ text: after, target_file: task.task })
            : { target_file: task.task, text: after },
        };
      return {
        cwd: root,
        session_id: 'host-completion',
        hook_event_name: post ? 'PostToolUse' : 'PreToolUse',
        tool_name: harness === 'pi' ? 'write' : harness === 'codex' ? 'apply_patch' : 'Write',
        tool_input:
          harness === 'pi'
            ? post
              ? { content: after, path: task.task }
              : { path: task.task, content: after }
            : harness === 'codex'
              ? {
                  command: `*** Begin Patch\n*** Update File: ${task.task}\n@@\n-**Status:** open.\n+**Status:** done.\n*** End Patch`,
                }
              : post
                ? { content: after, file_path: task.task }
                : { file_path: task.task, content: after },
      };
    };
    const pre = toHookPayload(harness, raw(false))!;
    const post = toHookPayload(harness, raw(true))!;
    assert.equal((await handle(harness, pre)).decision, undefined);
    assert.ok(teamOnBranch(root, task.branch));
    writeFileSync(join(root, task.task), after);
    await handle(harness, post);
    assert.equal(teamOnBranch(root, task.branch), null);
    assert.ok(readState(root, reviewKey(readTask(loadProject(root), task.task)))?.completion);
  });
}

test('disabling review still requires a status-only completion on the gated tree', async (t) => {
  const root = fixture(t, { requireReview: false });
  const task = startTask(root, {
    id: 'gate-only',
    title: 'Keep the proof intact',
    author: 'claude',
  });
  const key = sessionKey(root, 'claude', 'gate-only');
  await runGate(root, key);
  const before = readFileSync(join(root, task.task), 'utf8');
  const done = before.replace('**Status:** open.', '**Status:** done.');
  const edit = (content: string) =>
    handle('claude', {
      cwd: root,
      session_id: 'gate-only',
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: task.task, content },
    });
  assert.equal((await edit(done + '\nUnverified notes.\n')).decision, 'deny');
  assert.equal((await edit(done)).decision, undefined);
  writeFileSync(join(root, 'source.txt'), 'changed after verification\n');
  assert.equal((await edit(done)).decision, 'deny');
});
