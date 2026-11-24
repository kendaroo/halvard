import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { teamConfig } from '../src/project/config.ts';

// The watchtower's modules that import nothing from Herdr.
const watch = resolve(import.meta.dirname, '../herdr-app/mods/halvard-watch');
const skip = existsSync(watch) ? false : 'herdr-app/ is not packaged';

interface Event {
  kind: string;
  time: number;
  [field: string]: unknown;
}
interface Parsed {
  end: number;
  tail: string;
  events: Event[];
}
interface Verdict {
  gate?: { passed: boolean; at: number };
  review?: { verdict: string; round: number | null };
}
interface Summary {
  mood: string;
  alarm: { kind: string; text: string; time: number } | null;
  alarms: number;
  feed: unknown[];
  open: number;
  streak: number;
  score: Record<string, number>;
  skills: { name: string; count: number }[];
}
interface Log {
  parseEvents(text: string): Event[];
  summarize(events: Event[], now: number, task: string | null): Summary;
  watchShown(state: {
    remote: boolean;
    root: string | null;
    halvard: boolean;
    settled: boolean;
  }): boolean | null;
  verdicts(events: Event[]): Record<string, Verdict>;
  terminalVerdicts(events: Event[]): Record<string, Record<string, Verdict>>;
  appendEvents(before: Parsed | null, text: string): Parsed;
}
interface Rules {
  validTeam(team: unknown): Record<string, string | null> | null;
  paneArgv(role: string, harness: string): string[];
  parseTask(
    source: unknown,
    branch: string | null,
    name: string,
  ): { title: string; status: string | null; next: string | null } | null;
}

const load = async () => ({
  log: (await import(`${watch}/log.js`)) as Log,
  rules: (await import(`${watch}/rules.js`)) as Rules,
});

const NOW = Date.parse('2026-11-14T12:00:00Z');
const line = (minutesAgo: number, kind: string, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ at: new Date(NOW - minutesAgo * 60000).toISOString(), kind, ...fields }) + '\n';

test(
  'a summoned pane carries its role, and Codex runs without its shared server',
  { skip },
  async () => {
    const { rules } = await load();
    assert.deepEqual(rules.paneArgv('lead', 'claude'), ['env', 'HALVARD_ROLE=lead', 'claude']);
    assert.deepEqual(rules.paneArgv('dev', 'codex'), [
      'env',
      'HALVARD_ROLE=dev',
      'codex',
      '--no-daemon',
    ]);
  },
);

test('the watchtower accepts exactly the teams Halvard accepts', { skip }, async () => {
  const { rules } = await load();
  const teams: unknown[] = [
    { lead: 'claude', dev: 'codex', reviewer: 'claude' },
    { lead: 'codex', dev: 'codex', reviewer: 'claude' },
    { lead: 'claude', dev: 'claude', reviewer: 'codex' },
    {
      lead: 'claude',
      dev: 'codex',
      reviewer: 'claude',
      monitor: { watch: false, approve: 'none' },
    },
    { lead: 'codex', dev: 'claude', reviewer: 'codex', monitor: {} },
    { lead: 'claude', dev: 'codex', reviewer: 'codex' },
    { lead: 'claude', dev: 'codex' },
    { lead: 'claude', dev: 'codex', reviewer: 'pi' },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', investigator: 'claude' },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', extra: true },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: { watch: 'yes' } },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: { approve: 'all' } },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: { other: true } },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: null },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', monitor: [] },
    { lead: 'claude', dev: 'codex', reviewer: 'claude', __proto__: { x: 1 } },
    [],
    null,
    'claude',
  ];
  for (const team of teams) {
    let accepted = true;
    try {
      teamConfig(team);
    } catch {
      accepted = false;
    }
    assert.equal(rules.validTeam(team) !== null, accepted, JSON.stringify(team));
  }
  assert.deepEqual(rules.validTeam({ lead: 'claude', dev: 'codex', reviewer: 'claude' }), {
    lead: 'claude',
    dev: 'codex',
    reviewer: 'claude',
  });
});

test('a task card shows only a task whose metadata Halvard accepts', { skip }, async () => {
  const { rules } = await load();
  const base = 'a'.repeat(40);
  const file = (metadata: Record<string, unknown>, end = '\n') =>
    [
      `# Fix the gate`,
      ``,
      `<!-- halvard ${JSON.stringify({ version: 1, author: 'codex', branch: 'fix/gate', base, title: 'Fix the gate', ...metadata })} -->`,
      ``,
      `**Status:** implementing.`,
      ``,
      `## Next step`,
      ``,
      `Run the`,
      `gate.`,
      ``,
      `Later text.`,
      ``,
    ].join(end);
  assert.deepEqual(rules.parseTask(file({}), 'fix/gate', 'fix-gate.md'), {
    title: 'Fix the gate',
    status: 'implementing',
    next: 'Run the gate.',
  });
  assert.equal(rules.parseTask(file({}), 'main', 'fix-gate.md'), null);
  for (const metadata of [
    { version: 2 },
    { author: 'vim' },
    { base: 'main' },
    { title: 7 },
    { plan: { digest: 'x', approvedBy: 'you', at: 'now' } },
  ]) {
    assert.equal(
      rules.parseTask(file(metadata), 'fix/gate', 'f.md'),
      null,
      JSON.stringify(metadata),
    );
  }
  const plan = { digest: 'b'.repeat(64), approvedBy: 'you', at: '2026-11-14' };
  assert.notEqual(rules.parseTask(file({ plan }), 'fix/gate', 'f.md'), null);
  // Halvard's metadata pattern also matches a line ending in \r\n; its sections still read.
  assert.deepEqual(rules.parseTask(file({}, '\r\n'), 'fix/gate', 'f.md'), {
    title: 'Fix the gate',
    status: 'implementing',
    next: 'Run the gate.',
  });
  assert.equal(rules.parseTask('<!-- halvard {not json} -->', 'fix/gate', 'f.md'), null);
});

test('the run log skips torn and timeless lines and sorts by time', { skip }, async () => {
  const { log } = await load();
  const events = log.parseEvents(
    line(1, 'deny') +
      '{"at":"2026' +
      '\n' +
      line(5, 'ask') +
      '{"kind":"gate"}\n[1]\n{"at":"2026-11-14T11:00:00Z","kind":7}\n',
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    ['ask', 'deny'],
  );
});

test(
  'the mascot is alarmed by a recent denial and watchful while a request waits',
  { skip },
  async () => {
    const { log } = await load();
    const mood = (text: string) => log.summarize(log.parseEvents(text), NOW, null).mood;
    assert.equal(mood(line(2, 'deny')), 'alarmed');
    assert.equal(mood(line(2, 'gate', { passed: false })), 'alarmed');
    assert.equal(mood(line(2, 'review', { verdict: 'blocked' })), 'alarmed');
    assert.equal(mood(line(20, 'deny')), 'calm');
    assert.equal(mood(line(2, 'ask', { request: 'r1' })), 'watchful');
    assert.equal(
      mood(
        line(2, 'ask', { request: 'r1' }) +
          line(1, 'outcome', { request: 'r1', outcome: 'expired' }),
      ),
      'calm',
    );
    assert.equal(mood(line(20, 'ask', { request: 'r1' })), 'calm');
  },
);

test(
  'a settled problem no longer alarms the mascot, and the alarm says what is unsettled',
  { skip },
  async () => {
    const { log } = await load();
    const summary = (text: string) => log.summarize(log.parseEvents(text), NOW, null);
    const mood = (text: string) => summary(text).mood;
    const a = { branch: 'feat/a' };
    const b = { branch: 'feat/b' };
    // A later pass in the same scope settles a failed gate or blocked review.
    assert.equal(
      mood(line(5, 'gate', { ...a, passed: false }) + line(2, 'gate', { ...a, passed: true })),
      'calm',
    );
    assert.equal(
      mood(
        line(5, 'review', { ...a, verdict: 'blocked', round: 1 }) +
          line(2, 'review', { ...a, verdict: 'pass', round: 2 }),
      ),
      'calm',
    );
    // A pass of the other kind, or on another branch or task, settles nothing.
    assert.equal(
      mood(line(5, 'gate', { ...a, passed: false }) + line(2, 'review', { ...a, verdict: 'pass' })),
      'alarmed',
    );
    assert.equal(
      mood(line(5, 'gate', { ...a, passed: false }) + line(2, 'gate', { ...b, passed: true })),
      'alarmed',
    );
    assert.equal(
      mood(
        line(5, 'review', { ...a, task: 't1', verdict: 'blocked' }) +
          line(2, 'review', { ...a, task: 't2', verdict: 'pass' }),
      ),
      'alarmed',
    );
    assert.equal(
      mood(
        line(5, 'review', { ...a, task: 't1', verdict: 'blocked' }) +
          line(2, 'review', { task: 't1', verdict: 'pass' }),
      ),
      'calm',
    );
    // A pass before the failure does not settle it.
    assert.equal(
      mood(line(5, 'gate', { ...a, passed: true }) + line(2, 'gate', { ...a, passed: false })),
      'alarmed',
    );
    // A denial settles once its session moves on; another session's work does not settle it.
    assert.equal(
      mood(line(5, 'deny', { session: 's1' }) + line(2, 'skill', { session: 's1', skill: 'x' })),
      'calm',
    );
    assert.equal(
      mood(line(5, 'deny', { session: 's1' }) + line(2, 'skill', { session: 's2', skill: 'x' })),
      'alarmed',
    );
    // A denial settles with its own session's later request; one without a session stays.
    assert.equal(
      mood(
        line(5, 'deny', { session: 's1' }) +
          line(2, 'ask', { session: 's1', request: 'r' }) +
          line(1, 'outcome', { session: 's1', request: 'r', outcome: 'expired' }),
      ),
      'calm',
    );
    assert.equal(
      mood(line(5, 'deny') + line(2, 'skill', { session: 's2', skill: 'x' })),
      'alarmed',
    );
    // A failure before the task file existed is settled by a pass on its branch with the task.
    assert.equal(
      mood(
        line(5, 'gate', { ...a, passed: false }) +
          line(2, 'gate', { ...a, task: 't1', passed: true }),
      ),
      'calm',
    );
    // A failure with neither task nor branch is settled only by a pass with neither.
    assert.equal(
      mood(line(5, 'gate', { passed: false }) + line(2, 'gate', { ...a, passed: true })),
      'alarmed',
    );
    assert.equal(
      mood(line(5, 'gate', { passed: false }) + line(2, 'gate', { passed: true })),
      'calm',
    );
    // An unsettled problem older than ten minutes is history, not an alarm.
    assert.equal(mood(line(20, 'gate', { ...a, passed: false })), 'calm');
    // The alarm names the newest unsettled problem and counts the rest.
    const s = summary(
      line(6, 'deny', { session: 's1', harness: 'codex', tool: 'Bash' }) +
        line(4, 'gate', { ...a, passed: false, reason: 'npm test' }),
    );
    assert.equal(s.alarms, 2);
    assert.equal(s.alarm?.kind, 'gate');
    assert.match(s.alarm!.text, /gate fell on feat\/a: npm test/);
    assert.equal(summary('').alarm, null);
    const denied = summary(line(3, 'deny', { session: 's1', harness: 'codex', tool: 'Bash' }));
    assert.match(denied.alarm!.text, /guardian blocked codex \(Bash\)/);
    // Settling keeps the history: today's tallies still count the failure and the denial.
    const settled = summary(
      line(6, 'deny', { session: 's1' }) +
        line(5, 'gate', { ...a, passed: false }) +
        line(2, 'gate', { ...a, passed: true, session: 's1' }),
    );
    assert.equal(settled.mood, 'calm');
    assert.equal(settled.score.fell, 1);
    assert.equal(settled.score.blocked, 1);
    assert.equal(settled.feed.length, 3);
  },
);

test('the watchtower shows only for a local repository that uses Halvard', { skip }, async () => {
  const { log } = await load();
  const shown = (state: Partial<Parameters<typeof log.watchShown>[0]>) =>
    log.watchShown({ remote: false, root: '/r', halvard: true, settled: true, ...state });
  assert.equal(shown({}), true);
  assert.equal(shown({ halvard: false }), false);
  assert.equal(shown({ root: null, halvard: false }), false);
  assert.equal(shown({ remote: true }), false);
  // While a folder is being looked up, nothing changes.
  assert.equal(shown({ settled: false }), null);
  assert.equal(shown({ settled: false, remote: true }), false);
});

test('the scoreboard counts today, the streak and the runes of the task', { skip }, async () => {
  const { log } = await load();
  const text =
    line(60 * 30, 'gate', { passed: true }) +
    line(50, 'gate', { passed: false }) +
    line(40, 'gate', { passed: true }) +
    line(30, 'gate', { passed: true }) +
    line(25, 'review', { verdict: 'pass', round: 1 }) +
    line(24, 'review', { verdict: 'pass', round: 2 }) +
    line(20, 'skill', { skill: 'halvard-debug', task: 'fix-gate' }) +
    line(19, 'skill', { skill: 'halvard-debug', task: 'fix-gate' }) +
    line(18, 'skill', { skill: 'halvard-understand', task: 'fix-gate' }) +
    line(17, 'skill', { skill: 'halvard-spec', task: 'other' });
  const s = log.summarize(log.parseEvents(text), NOW, 'fix-gate');
  assert.equal(s.streak, 2);
  assert.equal(s.score.held, 2);
  assert.equal(s.score.fell, 1);
  assert.equal(s.score.firstRound, 1);
  assert.equal(s.score.reReviews, 1);
  assert.deepEqual(s.skills, [
    { name: 'halvard-debug', count: 2 },
    { name: 'halvard-understand', count: 1 },
  ]);
  assert.equal(log.summarize(log.parseEvents(text), NOW, null).skills.length, 3);
});

test('the latest verdict per branch treats every branch name as a name', { skip }, async () => {
  const { log } = await load();
  const v = log.verdicts(
    log.parseEvents(
      line(3, 'gate', { branch: '__proto__', passed: false }) +
        line(2, 'gate', { branch: '__proto__', passed: true }) +
        line(1, 'review', { branch: 'constructor', verdict: 'blocked', round: 1 }) +
        line(1, 'gate', { passed: true }),
    ),
  );
  assert.equal(Object.getPrototypeOf(v), null);
  assert.deepEqual(Object.keys(v), ['__proto__', 'constructor']);
  assert.equal(v['__proto__']!.gate!.passed, true);
  assert.equal(v['constructor']!.review!.verdict, 'blocked');
});

test('a pane shows only the verdicts of the chat now in its terminal', { skip }, async () => {
  const { log } = await load();
  const t = log.terminalVerdicts(
    log.parseEvents(
      line(9, 'session', { session: 'old', terminal: 't1' }) +
        line(8, 'gate', { session: 'old', branch: 'fix/a', passed: true }) +
        line(7, 'review', {
          session: 'rk',
          gateSession: 'old',
          branch: 'fix/a',
          verdict: 'pass',
          round: 2,
        }) +
        line(6, 'session', { session: 'other', terminal: 't2' }) +
        line(5, 'gate', { session: 'other', branch: 'fix/a', passed: false }) +
        line(4, 'session', { session: 'new', terminal: 't1' }) +
        line(3, 'session', { session: 'none', terminal: null }) +
        line(2, 'session', { session: 'proto', terminal: '__proto__' }),
    ),
  );
  assert.equal(Object.getPrototypeOf(t), null);
  assert.deepEqual(Object.keys(t), ['t1', 't2', '__proto__']);
  // The new chat in t1 has run no gate, so the old chat's pass does not follow it.
  assert.deepEqual({ ...t['t1'] }, {});
  assert.equal(t['t2']!['fix/a']!.gate!.passed, false);
  assert.equal(t['t2']!['fix/a']!.review, undefined);
  assert.deepEqual({ ...t['__proto__'] }, {});

  const resumed = log.terminalVerdicts(
    log.parseEvents(
      line(3, 'session', { session: 'same', terminal: 't1' }) +
        line(2, 'gate', { session: 'same', branch: 'fix/a', passed: true }) +
        line(2, 'review', {
          session: 'rk',
          gateSession: 'same',
          branch: 'fix/a',
          verdict: 'pass',
          round: 1,
        }) +
        line(1, 'session', { session: 'same', terminal: 't3' }),
    ),
  );
  // A chat resumed in another pane takes its verdicts along; a review counts for the chat
  // whose gate it checked, not for its own review key.
  assert.equal(resumed['t3']!['fix/a']!.gate!.passed, true);
  assert.equal(resumed['t3']!['fix/a']!.review!.verdict, 'pass');
});

test('a log read parses only appended lines and rereads a rewritten file', { skip }, async () => {
  const { log } = await load();
  const torn = line(5, 'gate', { passed: true }) + '{"at":"2026-11-14T11:59';
  const first = log.appendEvents(null, torn);
  assert.deepEqual(
    first.events.map((e) => e.kind),
    ['gate'],
  );
  // The torn line, once whole, is read in full.
  const whole = line(5, 'gate', { passed: true }) + line(1, 'deny');
  const second = log.appendEvents(first, whole);
  assert.deepEqual(
    second.events.map((e) => e.kind),
    ['gate', 'deny'],
  );
  assert.equal(log.appendEvents(second, whole), second);
  const rewritten = log.appendEvents(second, line(1, 'ask'));
  assert.deepEqual(
    rewritten.events.map((e) => e.kind),
    ['ask'],
  );
});
