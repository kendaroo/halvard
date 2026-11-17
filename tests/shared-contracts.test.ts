import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { pendingRequests } from '../core/shared/requests.js';

test('request delivery, replacement, expiry and answers have one lifecycle', () => {
  const at = Date.parse('2026-11-16T12:00:00Z');
  const ask = { kind: 'ask', at: new Date(at).toISOString(), request: 'one', session: 's' };
  const repeat = { ...ask, at: new Date(at + 9 * 60000).toISOString(), repeat: true };
  assert.equal(pendingRequests([ask, repeat, repeat], at + 9 * 60000).length, 1);
  assert.equal(pendingRequests([ask, repeat], at + 11 * 60000).length, 0);
  assert.deepEqual(
    pendingRequests([ask, { ...ask, request: 'two' }, repeat], at).map((r) => r.id),
    ['two'],
  );
  assert.equal(
    pendingRequests(
      [ask, { kind: 'outcome', request: 'one', at: ask.at, outcome: 'rejected' }, repeat],
      at,
    ).length,
    0,
  );
});

test(
  'Herdr installs verbatim data-only validation and request contracts',
  { skip: !existsSync(resolve(import.meta.dirname, '../herdr-app')) },
  () => {
    for (const name of ['contracts.js', 'requests.js']) {
      assert.equal(
        readFileSync(
          resolve(
            import.meta.dirname,
            name === 'contracts.js' ? '../core/config' : '../core/shared',
            name,
          ),
          'utf8',
        ),
        readFileSync(resolve(import.meta.dirname, '../herdr-app/mods/halvard-watch', name), 'utf8'),
      );
    }
  },
);
