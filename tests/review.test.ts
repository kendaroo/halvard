import type { TestContext } from 'node:test';
import type { ProjectConfig } from '../src/types.ts';
import './environment.ts';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { loadProject, git } from '../src/project/project.ts';
import { flowConfig, personalSettings } from '../src/project/config.ts';
import { headlessReviewer } from '../src/workflow/review.ts';
import { relatedFiles } from '../src/workflow/related.ts';
import { handoffTask, readTask, taskWorkspace } from '../src/workflow/tasks.ts';
import {
  parseVerdict,
  settleVerdict,
  runReview as rawReview,
  reviewSnapshot,
  hasReview,
  reviewCommand,
  reviewKey,
  reviewDigests,
  changedSince,
  changedLines,
} from '../src/workflow/review.ts';
import { fingerprint, sessionKey, withState } from '../src/state.ts';
import { handle } from '../src/hook/handle.ts';
import { runGate } from '../src/workflow/gate.ts';
import { eventFile, readEvents, repoLogDirectory } from '../src/events.ts';
import { fixture, runReview, fakeReviewers, start } from './review-fixture.ts';
import { pluginRoot } from '../src/plugin.ts';

for (const [author, reviewer] of [
  ['claude', 'codex'],
  ['codex', 'claude'],
] as [string, string][]) {
  {
    test(`${author} to ${reviewer}: two independent subprocess rounds produce a tree-bound receipt`, async (t) => {
      const root = fixture(t);
      const task = start(root, author);
      const log = fakeReviewers(t);
      writeFileSync(join(root, 'source.txt'), 'implementation change');
      const before = fingerprint(root);
      // A preexisting alias at the summary path must be replaced, not written through.
      const workspace = taskWorkspace(root, basename(task.task, '.md'));
      const victim = join(mkdtempSync(join(tmpdir(), 'workflow-victim-')), 'victim.txt');
      t.after(() => rmSync(join(victim, '..'), { recursive: true, force: true }));
      writeFileSync(victim, 'untouched');
      symlinkSync(victim, join(workspace, `${reviewer}-review-round1.md`));
      const first = await runReview(root, task.task, { author, reviewer, round: 1 });
      assert.equal(first.verdict, 'pass');
      assert.equal(readFileSync(victim, 'utf8'), 'untouched');
      assert.equal(lstatSync(join(workspace, `${reviewer}-review-round1.md`)).isFile(), true);
      assert.equal(await hasReview(loadProject(root), task.task, before), true);
      const second = await runReview(root, task.task, { author, reviewer, round: 2 });
      assert.equal(second.verdict, 'pass');
      assert.equal(await hasReview(loadProject(root), task.task, before), true);
      assert.match(
        readFileSync(join(workspace, `${reviewer}-review-round2.md`), 'utf8'),
        /^# Review round 2 by .*\n\nVerdict: pass\./,
      );
      const invocation = JSON.parse(readFileSync(log, 'utf8')) as {
        name: string;
        args: string[];
        input: string;
        cwd: string;
      };
      // The reviewer reads the repository, read-only, with no network.
      assert.equal(invocation.cwd, root);
      assert.match(invocation.input, /original/);
      const after = (flag: string) => invocation.args[invocation.args.indexOf(flag) + 1];
      if (reviewer === 'claude') {
        assert.equal(after('--tools'), 'Read,Grep,Glob');
        assert.ok(invocation.args.includes('--restricted'));
        assert.equal(after('--permission-mode'), 'dontAsk');
      }
      if (reviewer === 'codex') {
        assert.equal(after('--sandbox'), 'read-only');
        assert.equal(after('--cd'), root);
        assert.ok(invocation.args.includes('web_search="disabled"'));
        assert.ok(invocation.args.includes('mcp_servers={}'));
      }
      assert.equal(fingerprint(root), before);
      writeFileSync(join(root, 'source.txt'), 'changed after review');
      assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
      await assert.rejects(
        runReview(root, task.task, { author, reviewer, round: 2 }),
        /already recorded/,
      );
    });
  }
}

test('a re-review receives the preceding findings and the first review does not', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const log = fakeReviewers(t, 'blocked');
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  const input = () => (JSON.parse(readFileSync(log, 'utf8')) as { input: string }).input;
  await runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 });
  const first = input();
  assert.doesNotMatch(first, /Report every finding/);
  assert.match(first, /Review only what this diff introduces or makes worse/);
  assert.match(first, /starts with "Pre-existing:"/);
  assert.match(first, /name the file or symbol you needed/);
  assert.match(first, /Your working folder is the repository/);
  assert.doesNotMatch(first, /PREVIOUS FINDINGS/);
  await runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 2 });
  const second = input();
  assert.match(second, /This is a re-review\. Round 1 by claude/);
  assert.match(second, /PREVIOUS FINDINGS \[\{"severity":"blocking","location":"source\.txt:1"/);
  assert.match(second, /"Follow-up:"/);
});

test('a review event names the chat whose gate it checked', async (t) => {
  const root = fixture(t);
  const task = start(root);
  fakeReviewers(t);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  await runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 });
  const id = basename(task.task, '.md');
  const review = readEvents(eventFile(repoLogDirectory(root), id)).find(
    (e) => e.kind === 'review',
  )!;
  assert.equal(review.gateSession, sessionKey(root, 'codex', 'review-test'));
  assert.equal(review.session, reviewKey(readTask(loadProject(root), task.task)));
});

test('the other harness reviews, with the model its settings name', async (t) => {
  const root = fixture(t, { reviewers: { claude: { model: 'opus' } } });
  const task = start(root);
  const log = fakeReviewers(t);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  const result = await runReview(root, task.task, { author: 'codex', round: 1 });
  assert.equal(result.reviewer, 'claude');
  assert.equal(result.requestedModel, 'opus');
  const { args } = JSON.parse(readFileSync(log, 'utf8')) as { args: string[] };
  assert.equal(args[args.indexOf('--model') + 1], 'opus');
  assert.match(
    readFileSync(join(task.workspace, 'claude-review-round1.md'), 'utf8'),
    /Author: codex\. Model: opus, effort high\./,
  );
});

test('both reviewers run at the same explicit effort unless settings name one', async (t) => {
  for (const [author, reviewers, flag, expected] of [
    ['codex', {}, '--effort', 'high'],
    ['claude', {}, '-c', 'model_reasoning_effort="high"'],
    ['codex', { claude: { effort: 'xhigh' } }, '--effort', 'xhigh'],
    ['claude', { codex: { effort: 'low' } }, '-c', 'model_reasoning_effort="low"'],
  ] as const) {
    await t.test(`${author} with ${JSON.stringify(reviewers)}`, async (t) => {
      const root = fixture(t, { reviewers });
      const task = start(root, author);
      const log = fakeReviewers(t);
      writeFileSync(join(root, 'source.txt'), 'implementation change');
      const result = await runReview(root, task.task, { author, round: 1 });
      const { args } = JSON.parse(readFileSync(log, 'utf8')) as { args: string[] };
      const values = args.flatMap((arg, i) => (args[i - 1] === flag ? [arg] : []));
      assert.ok(values.includes(expected), JSON.stringify(args));
      assert.equal(result.effort, expected.replace(/^.*="(.*)"$/, '$1'));
    });
  }
  assert.throws(() => flowConfig({ reviewers: { claude: { effort: 'max' } } }), /effort/);
});

test('when the other harness does not answer, a fresh session of the author reviews', async (t) => {
  assert.equal(
    headlessReviewer('claude', undefined, () => true),
    'codex',
  );
  assert.equal(
    headlessReviewer('claude', undefined, () => false),
    'claude',
  );
  assert.equal(
    headlessReviewer('claude', 'claude', () => true),
    'claude',
  );
  const root = fixture(t);
  const task = start(root, 'claude');
  const log = fakeReviewers(t, 'pass', ['codex']);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  const gateSession = sessionKey(root, 'claude', 'review-test');
  await runGate(root, gateSession);
  // A pane reviewer is never the author.
  await assert.rejects(
    rawReview(root, task.task, {
      author: 'claude',
      reviewer: 'claude',
      round: 1,
      gateSession,
      pane: true,
    }),
    /not the author/,
  );
  // A headless review names no reviewer but the other harness, which older instructions passed.
  await assert.rejects(
    rawReview(root, task.task, { author: 'claude', reviewer: 'claude', round: 1, gateSession }),
    /leave out --reviewer/,
  );
  const result = await rawReview(root, task.task, {
    author: 'claude',
    reviewer: 'codex',
    round: 1,
    gateSession,
  });
  assert.equal(result.verdict, 'pass');
  assert.equal(result.transport, 'self-fallback');
  const { name, args } = JSON.parse(readFileSync(log, 'utf8')) as { name: string; args: string[] };
  assert.equal(name, 'claude');
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.match(
    readFileSync(join(task.workspace, 'claude-review-round1.md'), 'utf8'),
    /self-review fallback/,
  );
});

test('a re-review keeps the reviewer of the preceding round', async (t) => {
  const root = fixture(t);
  const task = start(root, 'claude');
  const dir = fakeReviewers(t, 'blocked', ['codex']);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  const first = await runReview(root, task.task, { author: 'claude', round: 1 });
  assert.equal(first.reviewer, 'claude');
  // Codex answers by round 2, but the re-review stays with round 1's reviewer.
  fakeReviewers(t, 'blocked');
  void dir;
  const second = await runReview(root, task.task, { author: 'claude', round: 2 });
  assert.equal(second.reviewer, 'claude');
  const paneRoot = fixture(t);
  const paneTask = start(paneRoot);
  const paneSession = sessionKey(paneRoot, 'codex', 'review-test');
  await runGate(paneRoot, paneSession);
  await assert.rejects(
    rawReview(paneRoot, paneTask.task, {
      author: 'codex',
      reviewer: 'codex',
      round: 1,
      gateSession: paneSession,
      pane: true,
    }),
    /not the author/,
  );
});

test('reviewer settings keep only a model, and a project setting replaces a personal one', (t) => {
  // Older configurations load: other harnesses and fields are dropped, never acted on.
  assert.deepEqual(
    flowConfig({
      reviewers: {
        ollama: { model: 'm', transport: 'pi' },
        claude: { reviewer: 'codex', command: 'evil' },
        codex: { model: 'x', transport: 'pi' },
      },
    }).reviewers,
    { claude: {}, codex: { model: 'x' } },
  );
  assert.deepEqual(flowConfig({ reviewers: { codex: { effort: 'xhigh' } } }).reviewers, {
    codex: { effort: 'xhigh' },
  });
  for (const reviewers of [{ claude: { model: '-o' } }, { codex: 'fast' }, { claude: null }]) {
    assert.throws(() => flowConfig({ reviewers }), /reviewer/);
  }
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-personal-')));
  const previous = process.env.HALVARD_HOME;
  t.after(() => {
    if (previous === undefined) {
      delete process.env.HALVARD_HOME;
    } else {
      process.env.HALVARD_HOME = previous;
    }
    rmSync(home, { recursive: true, force: true });
  });
  process.env.HALVARD_HOME = home;
  writeFileSync(
    join(home, 'personal.json'),
    JSON.stringify({ reviewers: { claude: { model: 'personal' }, codex: { model: 'kept' } } }),
  );
  const root = fixture(t, { reviewers: { claude: { model: 'project' } } });
  const { reviewers } = loadProject(root).config.workflow;
  assert.equal(reviewers.claude!.model, 'project');
  assert.equal(reviewers.codex!.model, 'kept');
});

test('a pane review records only the independent reviewer own verdict file', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const gateSession = sessionKey(root, 'codex', 'review-test');
  await runGate(root, gateSession);
  const review = (reviewer: string) =>
    rawReview(root, task.task, { author: 'codex', reviewer, round: 1, gateSession, pane: true });
  await assert.rejects(review('codex'), /not the author/);
  await assert.rejects(review('ollama'), /not the author/);
  await assert.rejects(review('claude'), /pane reviewer has not written/);
  const verdict = join(task.workspace, 'reviewer-verdict-round1.json');
  const elsewhere = join(root, 'elsewhere.json');
  symlinkSync(elsewhere, verdict);
  await assert.rejects(review('claude'), /pane reviewer has not written/);
  rmSync(verdict);
  writeFileSync(
    verdict,
    JSON.stringify({
      verdict: 'pass',
      standards: 'Checked project rules and concrete source.',
      spec: 'Checked the stated acceptance criteria.',
      findings: [],
    }),
  );
  const result = await review('claude');
  assert.equal(result.verdict, 'pass');
  assert.equal(result.transport, 'pane');
  assert.equal(result.model, 'pane session');
  assert.ok(existsSync(join(task.workspace, 'claude-review-round1.md')));
  assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), true);
});

test('completion uses a passing current-tree review from either round and rejects blocked or stale reviews', async (t) => {
  for (const scenario of ['pass', 'blocked', 'changed', 'fixed', 'later blocked']) {
    await t.test(scenario, async (t) => {
      const root = fixture(t);
      const task = start(root);
      const reviewer = 'claude';
      fakeReviewers(t, scenario === 'blocked' || scenario === 'fixed' ? 'blocked' : 'pass');
      const first = await runReview(root, task.task, { author: 'codex', reviewer, round: 1 });
      assert.equal(
        first.verdict,
        scenario === 'blocked' || scenario === 'fixed' ? 'blocked' : 'pass',
      );
      // A later round blocks only on what changed since the round before it.
      if (scenario === 'changed' || scenario === 'fixed' || scenario === 'later blocked') {
        writeFileSync(join(root, 'source.txt'), 'changed after first review');
      }
      if (scenario === 'fixed' || scenario === 'later blocked') {
        fakeReviewers(t, scenario === 'fixed' ? 'pass' : 'blocked');
        const second = await runReview(root, task.task, { author: 'codex', reviewer, round: 2 });
        assert.equal(second.verdict, scenario === 'fixed' ? 'pass' : 'blocked');
      }
      const accepted = scenario === 'pass' || scenario === 'fixed';
      const project = loadProject(root);
      assert.equal(await hasReview(project, task.task, fingerprint(root)), accepted);
      const metadata = readTask(project, task.task).metadata;
      const receipt = await withState(
        root,
        reviewKey(readTask(project, task.task)),
        (state) => state.pass,
      );
      if (accepted) assert.equal(receipt!.base, metadata.base);
      if (scenario === 'blocked' || scenario === 'later blocked') assert.equal(receipt, null);
      const key = sessionKey(root, 'codex', 'completion-test');
      // A fresh gate isolates review rejection from a stale gate, including after a tree change.
      await runGate(root, key);
      const content = readFileSync(join(root, task.task), 'utf8').replace(
        '**Status:** open.',
        '**Status:** done.',
      );
      const result = await handle('codex', {
        cwd: root,
        session_id: 'completion-test',
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: task.task, content },
      });
      assert.equal(result.decision, accepted ? undefined : 'deny');
      if (!accepted) assert.match(result.reason!, /passing.*review/);
    });
  }
});

test('review snapshot contains branch, staged, unstaged and untracked changes without index mutation', (t) => {
  const root = fixture(t);
  const created = start(root);
  const task = readTask(loadProject(root), created.task);
  writeFileSync(join(root, 'source.txt'), 'staged version');
  git(root, ['add', 'source.txt']);
  writeFileSync(join(root, 'source.txt'), 'unstaged final version');
  writeFileSync(join(root, 'new.txt'), 'untracked evidence');
  const before = fingerprint(root);
  const snapshot = reviewSnapshot(loadProject(root), task);
  assert.match(snapshot!, /unstaged final version/);
  assert.match(snapshot!, /untracked evidence/);
  assert.match(snapshot!, /-original/);
  assert.equal(fingerprint(root), before);
});

test('nonzero reviewer exits report only a bounded trimmed stderr tail and grant no receipt', async (t) => {
  for (const [name, stderr, expected] of [
    ['diagnostic', '  reviewer authentication failed\n', 'reviewer authentication failed'],
    [
      'bounded tail',
      'discarded prefix\n' + 'x'.repeat(1978) + '\nAUTHENTICATION_ERROR\n',
      'x'.repeat(1978) + '\nAUTHENTICATION_ERROR',
    ],
    ['empty stderr', '', ''],
    ['whitespace stderr', ' \n\t ', ''],
  ]) {
    await t.test(name!, async (t) => {
      const root = fixture(t);
      const task = start(root);
      const log = fakeReviewers(t);
      writeFileSync(
        join(log, '..', 'claude'),
        `#!${process.execPath}
if (process.argv.includes('--version')) process.exit(0);
process.stdin.resume();
process.stdin.on('end', () => {
  process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(1));
});
`,
      );
      const prefix = 'reviewer exited 1; no review receipt recorded';
      await assert.rejects(
        runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 }),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, expected ? `${prefix}: ${expected}` : prefix);
          return true;
        },
      );
      assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
    });
  }
});

test('failed, malformed, timed-out, and concurrently mutated reviews never grant a receipt', async (t) => {
  for (const mode of ['malformed', 'timeout', 'mutate']) {
    await t.test(mode, async (t) => {
      const root = fixture(t, { reviewTimeout: 1 });
      const task = start(root);
      if (mode === 'mutate') writeFileSync(join(root, 'source.txt'), `MUTATE_ROOT=${root}\n`);
      fakeReviewers(t, mode);
      await assert.rejects(
        runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 }),
      );
      assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
    });
  }
});

test('scratch creation and chmod failures clear running review state and allow retry', async (t) => {
  for (const method of ['mkdtempSync', 'chmodSync'] as const) {
    await t.test(method, async (t) => {
      const root = fixture(t);
      const task = start(root);
      const key = reviewKey(readTask(loadProject(root), task.task));
      fakeReviewers(t);
      const original = fs[method];
      const failure = new Error(`injected ${method} failure`);
      let scratch: fs.PathLike | undefined;
      t.after(() => {
        if (scratch) rmSync(scratch, { recursive: true, force: true });
      });
      const mock = t.mock.method(
        fs,
        method,
        (...args: [fs.PathLike, (fs.MakeDirectoryOptions | fs.Mode)?]) => {
          if (String(args[0]).includes('workflow-review-')) {
            if (method === 'chmodSync') scratch = args[0];
            throw failure;
          }
          return (
            original as (...args: [fs.PathLike, (fs.MakeDirectoryOptions | fs.Mode)?]) => unknown
          )(...args);
        },
      );
      syncBuiltinESMExports();
      try {
        await assert.rejects(
          runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 }),
          (error) => error === failure,
        );
      } finally {
        mock.mock.restore();
        syncBuiltinESMExports();
      }
      // Leaving scratch setup outside finally strands a running marker before any reviewer starts.
      assert.equal(await withState(root, key, (state) => state.running), null);
      assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
      if (scratch) assert.equal(existsSync(scratch), false);
      assert.equal(
        (await runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1 }))
          .verdict,
        'pass',
      );
    });
  }
});

test('self-review, wrong author, re-review first, and contradictory verdicts fail closed', async (t) => {
  const root = fixture(t);
  const task = start(root);
  await assert.rejects(
    runReview(root, task.task, { author: 'pi', reviewer: 'claude', round: 1 }),
    /author/,
  );
  await assert.rejects(
    runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 2 }),
    /first/,
  );
  assert.throws(
    () =>
      parseVerdict(
        JSON.stringify({
          verdict: 'pass',
          standards: 'rules',
          spec: 'spec',
          findings: [
            {
              severity: 'blocking',
              location: 'x:1',
              problem: 'bug',
              trigger: 'any input',
              introduced: true,
              suggestion: 'fix',
            },
          ],
        }),
      ),
    /unresolved/,
  );
  assert.throws(() => parseVerdict('{"verdict":"pass","findings":[]}'), /standards/);
});

// A Claude stand-in that returns whatever verdict the test sets and keeps the last prompt.
function scriptedReviewer(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-scripted-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = process.env.PATH;
  process.env.PATH = `${dir}:${previous}`;
  t.after(() => {
    process.env.PATH = previous;
  });
  writeFileSync(
    join(dir, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
if (process.argv.includes('--version')) process.exit(0);
let input = '';
process.stdin.on('data', (bytes) => (input += bytes));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(join(dir, 'prompt.txt'))}, input);
  const result = fs.readFileSync(${JSON.stringify(join(dir, 'verdict.json'))}, 'utf8');
  process.stdout.write(JSON.stringify({ result, is_error: false }));
});
`,
  );
  chmodSync(join(dir, 'claude'), 0o755);
  return {
    returns: (verdict: string, findings: Record<string, unknown>[]) =>
      writeFileSync(
        join(dir, 'verdict.json'),
        JSON.stringify({ verdict, standards: 'Walked the rules.', spec: 'Checked.', findings }),
      ),
    prompt: () => readFileSync(join(dir, 'prompt.txt'), 'utf8'),
  };
}

function defer(root: string, task: string, deferrals: Record<string, unknown>[]) {
  const file = join(root, '.halvard.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as { workflow: Record<string, unknown> };
  config.workflow.reviewDeferrals = { [task]: deferrals };
  writeFileSync(file, JSON.stringify(config));
}

const finding = (severity: string, problem: string) => ({
  severity,
  location: 'source.txt:1',
  problem,
  trigger: 'Run it on the fixture; line 1 returns the wrong value.',
  introduced: true,
  suggestion: 'Fix it.',
});

test('each review records digests of raw file content and writes nothing to Git', async (t) => {
  const root = fixture(t);
  const task = start(root);
  fakeReviewers(t, 'pass');
  // A clean filter changes what Git stores; the digest is of the file as it is on disk.
  git(root, ['config', 'filter.upper.clean', 'tr a-z A-Z']);
  writeFileSync(join(root, '.gitattributes'), 'added.txt filter=upper\n');
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  writeFileSync(join(root, 'added.txt'), 'untracked\n');
  const status = git(root, ['status', '--porcelain']);
  const objects = join(root, '.git/objects');
  const count = () => fs.readdirSync(objects).length;
  const before = count();
  const record = await runReview(root, task.task, {
    author: 'codex',
    reviewer: 'claude',
    round: 1,
  });
  assert.equal(count(), before);
  assert.equal(git(root, ['status', '--porcelain']), status);
  assert.deepEqual(Object.keys(record.files!).sort(), [
    '.gitattributes',
    'added.txt',
    'docs/tasks/example.md',
    'source.txt',
  ]);
  assert.equal(
    record.files!['added.txt'],
    createHash('sha256').update('untracked\n').digest('hex'),
  );
  assert.match(record.scope!, /^## Out of scope\n\nNone recorded\./);
});

test('a re-review sees the files changed since the preceding round and new issues outside them do not block', async (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'untouched.txt'), 'old\n');
  git(root, ['add', 'untouched.txt']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'more']);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  writeFileSync(join(root, 'untouched.txt'), 'changed in round 1\n');
  reviewer.returns('blocked', [finding('blocking', 'Wrong behavior.')]);
  await runReview(root, task.task, { ...args, round: 1 });

  writeFileSync(join(root, 'source.txt'), 'fixed attempt');
  // A new blocking issue in a file the fix did not touch becomes a follow-up nit, and so
  // does a new should-fix anywhere.
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Old code is fragile.'), location: 'untouched.txt:1' },
    finding('should-fix', 'Name the constant.'),
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.match(reviewer.prompt(), /CHANGED LINES SINCE ROUND 1[^\n]*\{"source\.txt":\[\[1,1\]\]\}/);
  assert.equal(second.verdict, 'pass');
  assert.deepEqual(
    second.findings.map((f) => [f.severity, f.problem]),
    [
      ['nit', 'Follow-up: Old code is fragile.'],
      ['nit', 'Follow-up: Name the constant.'],
    ],
  );
});

test('changed lines are the lines a round added; a change without one counts in full', () => {
  const lines = (text: string) => text.split('\n');
  assert.deepEqual(
    {
      ...changedLines(
        { 'a.ts': lines('one\ntwo\nthree'), 'mode.sh': lines('run') },
        {
          'a.ts': lines('one\nnew\nnewer\nthree\nlast'),
          'mode.sh': lines('run'),
          'b.ts': lines('x'),
        },
        ['a.ts', 'b.ts', 'gone.ts', 'mode.sh'],
      ),
    },
    {
      'a.ts': [
        [2, 3],
        [5, 5],
      ],
      'b.ts': null,
      'mode.sh': null,
    },
  );
  assert.deepEqual({ ...changedLines(null, { 'a.ts': lines('x') }, ['a.ts']) }, { 'a.ts': null });
});

test('a blocking finding without a trigger, or not introduced by the diff, is recorded as should-fix', () => {
  const settle = (extra: Record<string, unknown>) =>
    settleVerdict(
      parseVerdict(
        JSON.stringify({
          verdict: 'blocked',
          standards: 'Checked.',
          spec: 'Checked.',
          findings: [{ ...finding('blocking', 'Crash.'), ...extra }],
        }),
      ),
    );
  const proven = settle({});
  assert.equal(proven.verdict, 'blocked');
  assert.equal(proven.findings[0]!.severity, 'blocking');
  assert.equal(proven.findings[0]!.downgraded, undefined);
  for (const [extra, reason] of [
    [{ trigger: undefined }, 'no trigger'],
    [{ trigger: '  ' }, 'no trigger'],
    [{ introduced: false }, 'not introduced by this diff'],
    [{ introduced: undefined }, 'not introduced by this diff'],
  ] as const) {
    const settled = settle(extra);
    assert.equal(settled.verdict, 'pass', JSON.stringify(extra));
    assert.equal(settled.findings[0]!.severity, 'should-fix');
    assert.equal(settled.findings[0]!.downgraded, reason);
  }
  // Only the runner downgrades: a reviewer's own field is dropped.
  assert.equal(settle({ downgraded: 'no trigger' }).findings[0]!.downgraded, undefined);
  assert.throws(() => settle({ trigger: 3 }), /trigger must be a string/);
  assert.throws(() => settle({ introduced: 'yes' }), /introduced must be true or false/);
});

test('a first round with only should-fix findings passes', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  // A should-fix finding alone is recorded but does not block.
  reviewer.returns('blocked', [finding('should-fix', 'Unclear name.')]);
  assert.equal((await runReview(root, task.task, { ...args, round: 1 })).verdict, 'pass');
});

test('a re-review blocks a new finding on a fixed line but not elsewhere in the same file', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  const body = (changed: string) =>
    Array.from({ length: 40 }, (_, i) => (i === 29 ? changed : `line ${i + 1}`)).join('\n');
  writeFileSync(join(root, 'source.txt'), body('first attempt'));
  reviewer.returns('blocked', [{ ...finding('blocking', 'Wrong.'), location: 'source.txt:30' }]);
  await runReview(root, task.task, { ...args, round: 1 });
  writeFileSync(join(root, 'source.txt'), body('fixed attempt'));
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Old edge case.'), location: 'source.txt:3' },
    { ...finding('blocking', 'The fix breaks parsing.'), location: 'source.txt:33' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.match(reviewer.prompt(), /\{"source\.txt":\[\[30,30\]\]\}/);
  assert.match(reviewer.prompt(), /A previous finding is resolved when the scenario/);
  assert.equal(second.verdict, 'blocked');
  assert.deepEqual(
    second.findings.map((f) => [f.severity, f.location]),
    [
      ['nit', 'source.txt:3'],
      ['blocking', 'source.txt:33'],
    ],
  );
});

test('a re-review keeps cited findings at their recorded severity and blocking regressions in changed files', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  writeFileSync(join(root, 'other.txt'), 'first\n');
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Leaks a handle.'), location: 'other.txt:1' },
    finding('should-fix', 'Unclear name.'),
  ]);
  await runReview(root, task.task, { ...args, round: 1 });
  // A file named with a colon and digits is still that file.
  writeFileSync(join(root, 'check:2.ts'), 'new file\n');
  writeFileSync(join(root, 'source.txt'), 'second attempt');
  for (const [previous, error] of [
    ['round1#3', /cites round1#3, which round 1 did not record/],
    ['round2#1', /cites round2#1, which round 1 did not record/],
    [7, /invalid form/],
  ] as const) {
    reviewer.returns('blocked', [
      { ...finding('blocking', 'Leaks a handle.'), previous } as unknown as Record<string, unknown>,
    ]);
    await assert.rejects(runReview(root, task.task, { ...args, round: 2 }), error);
  }
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Leaks a handle.'), location: 'other.txt:1', previous: 'round1#1' },
    { ...finding('blocking', 'Leaks a handle.'), location: 'other.txt:2', previous: 'round1#1' },
  ]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites round1#1 for more than one finding/,
  );
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Leaks a handle.'), location: 'other.txt:1', previous: 'round1#1' },
    // A cited should-fix cannot come back as blocking.
    { ...finding('blocking', 'Unclear name.'), previous: 'round1#2' },
    { ...finding('blocking', 'The new file breaks parsing.'), location: 'check:2.ts:17' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.verdict, 'blocked');
  assert.deepEqual(
    second.findings.map((f) => f.severity),
    ['blocking', 'should-fix', 'blocking'],
  );
  assert.match(reviewer.prompt(), /"previous": "round1#<number>"/);
  assert.match(
    readFileSync(join(taskWorkspace(root, 'example'), 'claude-review-round2.md'), 'utf8'),
    /1\. blocking \(repeats round1#1\) at other\.txt:1/,
  );
});

test('review-status lists the files changed since the last round for a pane brief', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [finding('should-fix', 'Something.')]);
  await runReview(root, task.task, { author: 'codex', round: 1 });
  writeFileSync(join(root, 'source.txt'), 'second attempt');
  const status = JSON.parse(
    execFileSync(
      process.execPath,
      [join(pluginRoot, 'bin/halvard.ts'), 'review-status', task.task],
      {
        cwd: root,
        encoding: 'utf8',
      },
    ),
  ) as { changedSinceLastRound: string[] | null };
  assert.deepEqual(status.changedSinceLastRound, ['source.txt']);
});

test('digests read unusual paths and a folder replaced by a file', (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'tools'));
  writeFileSync(join(root, 'tools/run.sh'), 'echo run\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'more']);
  const task = start(root);
  writeFileSync(join(root, '__proto__'), 'odd name\n');
  fs.rmSync(join(root, 'tools'), { recursive: true });
  writeFileSync(join(root, 'tools'), 'now a file\n');
  const project = loadProject(root);
  const digests = reviewDigests(project, readTask(project, task.task));
  assert.ok(Object.hasOwn(digests, '__proto__'));
  assert.equal(digests['tools/run.sh'], 'deleted');
  assert.deepEqual(changedSince({ ...digests }, digests), []);
});

test('digests count the executable bit and stay out of review state', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'run.sh'), 'echo run\n');
  reviewer.returns('blocked', [finding('should-fix', 'Something.')]);
  const first = await runReview(root, task.task, { ...args, round: 1 });
  const key = reviewKey(readTask(loadProject(root), task.task));
  const stored = await withState(root, key, (state) => state.first!);
  assert.equal('files' in stored, false);
  assert.ok(JSON.parse(readFileSync(first.report, 'utf8')).files['run.sh']);
  chmodSync(join(root, 'run.sh'), 0o755);
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Runs as a script now.'), location: 'run.sh:1' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.findings[0]!.severity, 'blocking');
  assert.match(reviewer.prompt(), /CHANGED LINES SINCE ROUND 1[^\n]*\{"run\.sh":null\}/);
});

test('a citation in another form or alongside a deferral keeps its recorded severity', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [finding('blocking', 'Deferred later.'), finding('nit', 'Other.')]);
  await runReview(root, task.task, { ...args, round: 1 });
  defer(root, task.task, [
    { finding: 'round1#1', approvedBy: 'Andranik', reason: 'Later.', override: true },
  ]);
  writeFileSync(join(root, 'source.txt'), 'second attempt');
  reviewer.returns('blocked', [
    { ...finding('nit', 'Other.'), previous: 'round1#2' },
    { ...finding('nit', 'Other.'), previous: 'round01#02' },
  ]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites round1#2 for more than one finding/,
  );
  reviewer.returns('pass', [
    { ...finding('blocking', 'Deferred later.'), deferral: 'round1#1', previous: 'round1#1' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.verdict, 'pass');
  assert.equal(second.findings[0]!.severity, 'blocking');
});

test('a renamed file counts as changed under both its names', async (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'old-name.txt'), 'content\n');
  git(root, ['add', 'old-name.txt']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'more']);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [finding('should-fix', 'Something.')]);
  await runReview(root, task.task, { ...args, round: 1 });
  git(root, ['mv', 'old-name.txt', 'new-name.txt']);
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Removal breaks callers.'), location: 'old-name.txt:1' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.findings[0]!.severity, 'blocking');
  assert.match(reviewer.prompt(), /"new-name\.txt":null,"old-name\.txt":null/);
});

test('the binding scope is the task text at round 1, and a first review cannot cite', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [{ ...finding('blocking', 'Bad.'), previous: 'round1#1' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 1 }),
    /first review has no previous findings/,
  );
  reviewer.returns('blocked', [finding('blocking', 'Unsafe for attackers.')]);
  await runReview(root, task.task, { ...args, round: 1 });
  const file = join(root, task.task);
  writeFileSync(
    file,
    readFileSync(file, 'utf8').replace(
      '## Out of scope\n\nNone recorded.',
      '## Out of scope\n\nAttackers.',
    ),
  );
  reviewer.returns('pass', []);
  await runReview(root, task.task, { ...args, round: 2 });
  const prompt = reviewer.prompt();
  assert.match(prompt, /BINDING SCOPE[^\n]*\n## Out of scope\n\nNone recorded\./);
  assert.match(prompt, /A later edit to those sections in the task does not retire a finding/);
});

test('a preceding round recorded before digests falls back to the whole diff', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  const args = { author: 'codex' };
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [finding('should-fix', 'Something.')]);
  await runReview(root, task.task, { ...args, round: 1 });
  // Strip what a round recorded by an earlier Halvard would lack.
  const key = reviewKey(readTask(loadProject(root), task.task));
  const report = await withState(root, key, (state) => {
    delete state.first!.scope;
    return state.first!.report!;
  });
  const { files: _files, ...legacy } = JSON.parse(readFileSync(report, 'utf8'));
  writeFileSync(report, JSON.stringify(legacy));
  writeFileSync(join(root, 'source.txt'), 'second attempt');
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Old code is fragile.'), location: 'unchanged.txt:1' },
  ]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.match(reviewer.prompt(), /CHANGED LINES SINCE ROUND 1 are unknown/);
  assert.match(reviewer.prompt(), /DIFF from /);
  assert.equal(second.verdict, 'blocked');
  assert.equal(second.findings[0]!.severity, 'blocking');
});

test('a should-fix finding alone passes, and its user-approved deferral is recorded', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  reviewer.returns('blocked', [
    finding('blocking', 'Crash.'),
    finding('should-fix', 'Missing retry.'),
    finding('nit', 'Name.'),
  ]);
  const args = { author: 'codex' };
  assert.equal((await runReview(root, task.task, { ...args, round: 1 })).verdict, 'blocked');
  const workspace = taskWorkspace(root, basename(task.task, '.md'));
  assert.match(
    readFileSync(join(workspace, 'claude-review-round1.md'), 'utf8'),
    /\n2\. should-fix at source\.txt:1: Missing retry\. .*\n3\. nit at /,
  );
  defer(root, task.task, [
    { finding: 'round1#2', approvedBy: 'Andranik', reason: 'Moved to the retry task.' },
  ]);
  // A should-fix deferral cannot excuse a blocking finding or cover two findings.
  reviewer.returns('pass', [{ ...finding('blocking', 'Unrelated crash.'), deferral: 'round1#2' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites deferral round1#2 at another severity/,
  );
  reviewer.returns('pass', [{ ...finding('should-fix', 'Unrelated leak.'), deferral: 'round1#2' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites deferral round1#2 but is not the deferred finding/,
  );
  reviewer.returns('pass', [
    { ...finding('should-fix', 'Missing retry.'), deferral: 'round1#2' },
    { ...finding('should-fix', 'Missing retry.'), deferral: 'round1#2' },
  ]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites one deferral for more than one finding/,
  );
  assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
  reviewer.returns('pass', [{ ...finding('should-fix', 'Missing retry.'), deferral: 'round1#2' }]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.verdict, 'pass');
  assert.deepEqual(second.deferrals, [
    {
      finding: 'round1#2',
      approvedBy: 'Andranik',
      reason: 'Moved to the retry task.',
      severity: 'should-fix',
      location: 'source.txt:1',
      problem: 'Missing retry.',
    },
  ]);
  assert.match(reviewer.prompt(), /DEFERRED FINDINGS[^]*"finding":"round1#2"/);
  assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), true);
  assert.match(
    readFileSync(join(workspace, 'claude-review-round2.md'), 'utf8'),
    /1\. should-fix \(deferred as round1#2\)[^]*## Deferred\n\n- round1#2, should-fix, approved by Andranik: Moved to the retry task\.\n$/,
  );
});

test('a deferred blocking finding still blocks unless the user records an override', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  reviewer.returns('blocked', [finding('blocking', 'Data loss.')]);
  const args = { author: 'codex' };
  await runReview(root, task.task, { ...args, round: 1 });
  defer(root, task.task, [{ finding: 'round1#1', approvedBy: 'Andranik', reason: 'Later.' }]);
  reviewer.returns('pass', [{ ...finding('blocking', 'Data loss.'), deferral: 'round1#1' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /cites a deferral the user has not approved/,
  );
  assert.doesNotMatch(reviewer.prompt(), /DEFERRED FINDINGS/);
  assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
  defer(root, task.task, [
    { finding: 'round1#1', approvedBy: 'Andranik', reason: 'Later.', override: true },
  ]);
  // An overridden blocking deferral covers only its own finding.
  reviewer.returns('pass', [{ ...finding('blocking', 'Other crash.'), deferral: 'round1#1' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /is not the deferred finding/,
  );
  reviewer.returns('pass', [{ ...finding('blocking', 'Data loss.'), deferral: 'round1#1' }]);
  const second = await runReview(root, task.task, { ...args, round: 2 });
  assert.equal(second.verdict, 'pass');
  assert.equal(second.deferrals![0]!.override, true);
  assert.equal(second.deferrals![0]!.severity, 'blocking');
});

test('deferrals must name a recorded finding and stay out of personal settings', async (t) => {
  for (const deferral of [
    { finding: 'round1', approvedBy: 'A', reason: 'r' },
    { finding: 'round1#0', approvedBy: 'A', reason: 'r' },
    { finding: 'round1#1', approvedBy: ' ', reason: 'r' },
    { finding: 'round1#1', approvedBy: 'A', reason: 'r', override: false },
    { finding: 'round1#1', approvedBy: 'A', reason: 'r', extra: 1 },
  ]) {
    assert.throws(
      () => flowConfig({ reviewDeferrals: { 'docs/tasks/a.md': [deferral] } }),
      /invalid task review deferral/,
      JSON.stringify(deferral),
    );
  }
  const twice = { finding: 'round1#1', approvedBy: 'A', reason: 'r' };
  assert.throws(
    () => flowConfig({ reviewDeferrals: { 'docs/tasks/a.md': [twice, twice] } }),
    /invalid task review deferral/,
  );
  assert.throws(
    () => personalSettings({ reviewDeferrals: { 'docs/tasks/a.md': [twice] } }),
    /belong in project configuration/,
  );
  const root = fixture(t);
  const task = start(root);
  scriptedReviewer(t).returns('blocked', [finding('should-fix', 'Missing retry.')]);
  writeFileSync(join(root, 'source.txt'), 'implementation change');
  const args = { author: 'codex' };
  await runReview(root, task.task, { ...args, round: 1 });
  defer(root, task.task, [{ finding: 'round1#2', approvedBy: 'A', reason: 'r' }]);
  await assert.rejects(
    runReview(root, task.task, { ...args, round: 2 }),
    /deferral round1#2 names no recorded review finding/,
  );
});

for (const harness of ['codex', 'claude']) {
  test(`${harness}: done requires review plus gate; handoff stales review`, async (t) => {
    const root = fixture(t);
    const task = start(root, harness);
    const key = sessionKey(root, harness, 'pack-test');
    const reviewer = harness === 'codex' ? 'claude' : 'codex';
    fakeReviewers(t);
    const content = readFileSync(join(root, task.task), 'utf8');
    const done = content.replace('**Status:** open.', '**Status:** done.');
    const payload = {
      cwd: root,
      session_id: 'pack-test',
      hook_event_name: 'PreToolUse',
      tool_name: 'Write',
      tool_input: { file_path: task.task, content: done },
    };
    assert.equal((await handle(harness, payload)).decision, 'deny');
    await runGate(root, key);
    assert.equal((await handle(harness, payload)).decision, 'deny');
    await runReview(root, task.task, { author: harness, reviewer, round: 1 });
    await runReview(root, task.task, { author: harness, reviewer, round: 2 });
    await runGate(root, key);
    assert.equal(
      (
        await handle(harness, {
          ...payload,
          tool_input: {
            ...payload.tool_input,
            content: done.replace('Build example', 'Different scope'),
          },
        })
      ).decision,
      'deny',
    );
    assert.equal((await handle(harness, payload)).decision, undefined);
    handoffTask(root, task.task, harness === 'codex' ? 'claude' : 'codex');
    assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), false);
  });
}

test('explicit generated exclusions are disclosed and still stale receipts', (t) => {
  const root = fixture(t, { reviewExclude: ['generated/**'] });
  const created = start(root);
  mkdirSync(join(root, 'generated'));
  writeFileSync(join(root, 'generated/large.json'), 'generated-content');
  writeFileSync(join(root, 'source.txt'), 'reviewed-source');
  const before = fingerprint(root);
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot!, /generated/);
  assert.doesNotMatch(snapshot!, /generated-content/);
  assert.match(snapshot!, /reviewed-source/);
  writeFileSync(join(root, 'generated/large.json'), 'changed-generated-content');
  assert.notEqual(fingerprint(root), before);
});

test('review cannot start with a missing or stale gate receipt', async (t) => {
  const root = fixture(t);
  const task = start(root);
  await assert.rejects(rawReview(root, task.task, { author: 'codex', round: 1 }), /gate session/);
  const gateSession = sessionKey(root, 'codex', 'gate-required');
  await runGate(root, gateSession);
  writeFileSync(join(root, 'source.txt'), 'changed after gate');
  await assert.rejects(
    rawReview(root, task.task, { author: 'codex', round: 1, gateSession }),
    /full session gate/,
  );
});

test('review snapshot includes required bundled skills outside the repository', (t) => {
  const root = fixture(t);
  const created = start(root);
  const config = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8')) as ProjectConfig;
  config.requiredSkills = ['halvard'];
  writeFileSync(join(root, '.halvard.json'), JSON.stringify(config));
  const project = loadProject(root);
  const snapshot = reviewSnapshot(project, readTask(project, created.task));
  assert.match(snapshot!, /name: halvard/);
  assert.match(snapshot!, /Never approve your own workflow request/);
});

test('review context includes unchanged dependencies and required project skills', (t) => {
  const root = fixture(t, { reviewContext: ['source.txt'] });
  const created = start(root);
  mkdirSync(join(root, '.agents/skills/local-review'), { recursive: true });
  writeFileSync(
    join(root, '.agents/skills/local-review/SKILL.md'),
    '---\nname: local-review\ndescription: Project review\n---\nCheck actual acceptance evidence.\n',
  );
  const config = JSON.parse(readFileSync(join(root, '.halvard.json'), 'utf8')) as ProjectConfig;
  config.requiredSkills = ['local-review'];
  writeFileSync(join(root, '.halvard.json'), JSON.stringify(config));
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot!, /FILE source.txt\noriginal/);
  assert.match(snapshot!, /Check actual acceptance evidence/);
});

test('the glossary and decision log always reach the reviewer', (t) => {
  const root = fixture(t, {
    domainDocs: ['GLOSSARY.md', 'docs/decisions.md', 'docs/private.md'],
    reviewExclude: ['docs/private.md'],
  });
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'GLOSSARY.md'), '**Vault**:\nThe Git folder of task notes.\n');
  writeFileSync(join(root, 'docs/decisions.md'), 'Push only to origin.\n');
  writeFileSync(join(root, 'docs/private.md'), 'Excluded note.\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'docs']);
  const created = start(root);
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot!, /GLOSSARY AND DECISION LOG \["GLOSSARY.md","docs\/decisions.md"\]/);
  assert.match(snapshot!, /FILE GLOSSARY.md\n\*\*Vault\*\*/);
  assert.match(snapshot!, /FILE docs\/decisions.md\nPush only to origin/);
  assert.doesNotMatch(snapshot!, /Excluded note/);
});

test('without a glossary or decision log the reviewer is told there is none', (t) => {
  const root = fixture(t);
  const created = start(root);
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot!, /GLOSSARY AND DECISION LOG none in this repository/);
});

test('domainDocs defaults to the glossary and docs/adr and takes only repo-relative patterns', () => {
  assert.deepEqual(flowConfig({}).domainDocs, [
    'GLOSSARY.md',
    'GLOSSARY-MAP.md',
    '**/GLOSSARY.md',
    'docs/adr/**',
  ]);
  assert.deepEqual(flowConfig({ domainDocs: ['docs/decisions.md'] }).domainDocs, [
    'docs/decisions.md',
  ]);
  for (const domainDocs of [['/etc/decisions.md'], ['../decisions.md'], [''], 'GLOSSARY.md']) {
    assert.throws(() => flowConfig({ domainDocs }), /domainDocs/);
  }
});

test('review survives native pre/post hooks', async (t) => {
  fakeReviewers(t);
  for (const author of ['codex', 'claude']) {
    const root = fixture(t);
    const task = start(root, author);
    const key = sessionKey(root, author, 'review-test');
    const reviewer = author === 'claude' ? 'codex' : 'claude';
    const { pluginRoot, quote } = await import('../src/plugin.ts');
    const command = `node ${quote(pluginRoot + 'bin/halvard.ts')} review ${task.task} --author ${author} --round 1 --gate-session ${key}`;
    const payload = {
      cwd: root,
      session_id: 'review-test',
      tool_name: 'Bash',
      tool_input: { command },
    };
    const config = JSON.parse(
      readFileSync(join(root, '.halvard.json')).toString('utf8'),
    ) as ProjectConfig;
    config.review = ['scripts/review.sh'];
    writeFileSync(join(root, '.halvard.json'), JSON.stringify(config));
    const wrapper = {
      ...payload,
      tool_input: {
        command: `REVIEW_GATE_SESSION=${key} scripts/review.sh ${task.task} ${author} 1`,
      },
    };
    await runGate(root, key);
    assert.equal(
      (await handle(author, { ...payload, hook_event_name: 'PreToolUse' })).decision,
      undefined,
    );
    assert.equal(
      (await handle(author, { ...wrapper, hook_event_name: 'PreToolUse' })).decision,
      undefined,
    );
    assert.equal(
      (await rawReview(root, task.task, { author, round: 1, gateSession: key })).verdict,
      'pass',
    );
    await handle(author, { ...wrapper, hook_event_name: 'PostToolUse' });
    await handle(author, { ...payload, hook_event_name: 'PostToolUse' });
    assert.equal(
      (await rawReview(root, task.task, { author, round: 2, gateSession: key })).verdict,
      'pass',
    );
  }
});

test('additional rounds require an exact-task exception and retain preceding reports', async (t) => {
  const log = fakeReviewers(t);
  const input = () => (JSON.parse(readFileSync(log, 'utf8')) as { input: string }).input;
  const root = fixture(t);
  const task = start(root);
  const args = { author: 'codex', reviewer: 'claude' };
  await assert.rejects(runReview(root, task.task, { ...args, round: 3 }), /configured task limit/);
  const file = join(root, '.halvard.json');
  const config = JSON.parse(readFileSync(file).toString('utf8')) as ProjectConfig;
  config.workflow.reviewExceptions = {
    [task.task]: { maxRound: 3, reason: 'Explicit test user authorization' },
  };
  writeFileSync(file, JSON.stringify(config));
  await assert.rejects(runReview(root, task.task, { ...args, round: 3 }), /preceding review/);
  await runReview(root, task.task, { ...args, round: 1 });
  await runReview(root, task.task, { ...args, round: 2 });
  assert.doesNotMatch(input(), /EARLIER ROUNDS' FINDINGS/);
  const extra = await runReview(root, task.task, { ...args, round: 3 });
  assert.equal(extra.authorization, 'Explicit test user authorization');
  // Round 3 also sees round 1's findings, so it cannot reverse a fix round 1 asked for.
  assert.match(input(), /EARLIER ROUNDS' FINDINGS[^\n]*\[\{"round":1,"findings":\[\]\}\]/);
  const { withState } = await import('../src/state.ts');
  const { reviewKey } = await import('../src/workflow/review.ts');
  const state = await withState(root, reviewKey(readTask(loadProject(root), task.task)), (s) => s);
  assert.equal(state.first!.round, 1);
  assert.equal(state.second!.round, 2);
  assert.equal(state.extraReviews![0]!.round, 3);
  assert.equal(await hasReview(loadProject(root), task.task, fingerprint(root)), true);
  await assert.rejects(runReview(root, task.task, { ...args, round: 3 }), /already recorded/);
  await assert.rejects(runReview(root, task.task, { ...args, round: 4 }), /configured task limit/);
  for (const entry of [
    { maxRound: 3.5, reason: 'x' },
    { maxRound: 3, reason: '' },
    { maxRound: 11, reason: 'x' },
  ]) {
    assert.throws(() => flowConfig({ reviewExceptions: { 'task.md': entry } }), /exception/);
  }
  assert.throws(
    () => flowConfig({ reviewExceptions: { '../escape': { maxRound: 3, reason: 'x' } } }),
    /exception/,
  );
});

test('related files are the tests, importers and imports of a changed file, one hop', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-related-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files: Record<string, string> = {
    'src/a.ts': "import { b } from './b.ts';\nexport const a = b;\n",
    'src/b.ts': "import { deep } from './deep';\nexport const b = deep;\n",
    'src/deep.ts': 'export const deep = 1;\n',
    'src/c.ts': "export * from './a.ts';\n",
    'src/d.ts': "const x = require('./unrelated.js');\n",
    'tests/a.test.ts': "import { a } from '../src/a.ts';\n",
    'tests/other.test.ts': 'a\n',
    'go.mod': 'module example.com/app\n',
    'pkg/store/store.go': 'package store\n',
    'pkg/store/store_test.go': 'package store\n',
    'cmd/main.go': 'package main\n\nimport (\n\t"fmt"\n\t"example.com/app/pkg/store"\n)\n',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const all = Object.keys(files);
  assert.deepEqual(relatedFiles(root, all, ['src/a.ts']), [
    'tests/a.test.ts',
    'src/c.ts',
    'src/b.ts',
  ]);
  // An import without its extension resolves too, and only one hop is taken.
  assert.deepEqual(relatedFiles(root, all, ['src/b.ts']), ['src/a.ts', 'src/deep.ts']);
  assert.deepEqual(relatedFiles(root, all, ['pkg/store/store.go']), [
    'pkg/store/store_test.go',
    'cmd/main.go',
  ]);
  assert.deepEqual(relatedFiles(root, all, ['cmd/main.go']), ['pkg/store/store.go']);
});

test('review snapshot adds related files and names those over the budget', (t) => {
  const root = fixture(t);
  writeFileSync(join(root, 'lib.ts'), "export const value = 'old';\n");
  writeFileSync(
    join(root, 'user.ts'),
    "import { value } from './lib.ts';\nexport const shown = value;\n",
  );
  // Two importers of 600 KiB each: the first fits the 1 MiB budget, the second does not.
  for (const name of ['big.ts', 'big2.ts']) {
    writeFileSync(join(root, name), `import './lib.ts';\n// ${'x'.repeat(600 * 1024)}\n`);
  }
  writeFileSync(join(root, 'unrelated.ts'), 'export const other = 1;\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'lib']);
  const created = start(root);
  writeFileSync(join(root, 'lib.ts'), "export const value = 'new';\n");
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot, /RELATED FILE user\.ts\nimport \{ value \}/);
  assert.match(snapshot, /RELATED FILE big\.ts\n/);
  assert.doesNotMatch(snapshot, /RELATED FILE big2\.ts/);
  assert.match(snapshot, /RELATED FILES NOT INCLUDED.*\["big2\.ts"\]/);
  assert.doesNotMatch(snapshot, /unrelated\.ts/);
});

test('a re-review records what became of each preceding finding', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const reviewer = scriptedReviewer(t);
  writeFileSync(join(root, 'source.txt'), 'first attempt');
  reviewer.returns('blocked', [
    finding('blocking', 'Crash.'),
    finding('blocking', 'Data loss.'),
    finding('should-fix', 'Slow.'),
  ]);
  const first = await runReview(root, task.task, { author: 'codex', round: 1 });
  assert.equal(first.outcomes, undefined);
  defer(root, task.task, [
    { finding: 'round1#3', approvedBy: 'Andranik', reason: 'Disputed; no repro.' },
  ]);
  writeFileSync(join(root, 'source.txt'), 'second attempt');
  // Round 1's first finding is fixed, the second cited as still open (in a padded form),
  // the third deferred.
  reviewer.returns('blocked', [
    { ...finding('blocking', 'Data loss.'), previous: 'round01#02' },
    { ...finding('should-fix', 'Slow.'), deferral: 'round1#3' },
  ]);
  const second = await runReview(root, task.task, { author: 'codex', round: 2 });
  const expected = [
    { finding: 'round1#1', severity: 'blocking', outcome: 'fixed' },
    { finding: 'round1#2', severity: 'blocking', outcome: 'unresolved' },
    { finding: 'round1#3', severity: 'should-fix', outcome: 'deferred' },
  ];
  assert.deepEqual(second.outcomes, expected);
  const events = readEvents(eventFile(repoLogDirectory(root), basename(task.task, '.md')));
  assert.deepEqual(events.filter((e) => e.kind === 'review').at(-1)!.outcomes, expected);
});

test('a docs-only change brings the unchanged files it cites as file:line', (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'internal/proxy'), { recursive: true });
  mkdirSync(join(root, 'docs/maps'), { recursive: true });
  writeFileSync(join(root, 'internal/proxy/proxy.go'), 'package proxy\n\nfunc deny() {}\n');
  writeFileSync(join(root, 'internal/proxy/other.go'), 'package proxy\n');
  writeFileSync(join(root, 'docs/maps/helper.md'), 'helper\n');
  git(root, ['add', '.']);
  git(root, ['-c', 'user.name=F', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'go']);
  const created = start(root);
  writeFileSync(
    join(root, 'docs/maps/map.md'),
    'Deny wins (internal/proxy/proxy.go:3-5), see `./helper.md:1` and gone.go:9 or http://host.example:8080.\n',
  );
  const snapshot = reviewSnapshot(loadProject(root), readTask(loadProject(root), created.task));
  assert.match(snapshot, /RELATED FILE internal\/proxy\/proxy\.go\npackage proxy/);
  assert.match(snapshot, /RELATED FILE docs\/maps\/helper\.md\nhelper/);
  assert.doesNotMatch(snapshot, /other\.go/);
});
