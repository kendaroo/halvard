import './environment.ts';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { sessionKey, stateDirectory } from '../core/state.ts';
import { workflowStatus, formatStatus } from '../core/workflow/inspect.ts';
import { runGate } from '../core/workflow/gate.ts';
import { runReview } from '../core/workflow/review.ts';
import { completeTask } from '../core/workflow/complete.ts';
import { doctor, formatDoctor } from '../core/setup/doctor.ts';
import { fixture, start, fakeReviewers } from './review-fixture.ts';

test('status follows current receipts, completion and subsequent mutations without writing state', async (t) => {
  const root = fixture(t);
  const task = start(root);
  const gateSession = sessionKey(root, 'codex', 'status-test');
  assert.equal(workflowStatus(root, { gateSession }).gate.status, 'missing');
  await runGate(root, gateSession);
  assert.equal(workflowStatus(root, { gateSession }).stage, 'awaiting-review');
  fakeReviewers(t);
  await runReview(root, task.task, { author: 'codex', reviewer: 'claude', round: 1, gateSession });
  assert.equal(workflowStatus(root, { gateSession }).stage, 'ready-to-complete');
  const directory = stateDirectory(root);
  const before = readdirSync(directory).map((name) => [
    name,
    readFileSync(join(directory, name), 'utf8'),
  ]);
  const status = workflowStatus(root, { gateSession });
  assert.match(formatStatus(status), /Shipping still requires explicit approval/);
  assert.deepEqual(
    readdirSync(directory).map((name) => [name, readFileSync(join(directory, name), 'utf8')]),
    before,
  );
  await completeTask(root, task.task, gateSession);
  const completed = workflowStatus(root, { gateSession });
  assert.equal(completed.stage, 'done');
  assert.equal(completed.gate.status, 'passed');
  assert.equal(completed.review.status, 'passed');
  await runGate(root, gateSession);
  assert.equal(workflowStatus(root, { gateSession }).gate.status, 'passed');
  assert.equal(workflowStatus(root, { gateSession }).stage, 'done');
  writeFileSync(join(root, 'source.txt'), 'after completion');
  assert.equal(workflowStatus(root, { gateSession }).stage, 'done-unverified');
});

test('a failed gate is reported as failed rather than perpetually running', async (t) => {
  const root = fixture(t);
  start(root);
  const file = join(root, '.halvard.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as { gate: string[] };
  config.gate = [process.execPath, '-e', 'process.exit(1)'];
  writeFileSync(file, JSON.stringify(config));
  const gateSession = sessionKey(root, 'codex', 'failed-status');
  await assert.rejects(runGate(root, gateSession), /gate failed/);
  const status = workflowStatus(root, { gateSession });
  assert.equal(status.gate.status, 'failed');
  assert.equal(status.stage, 'blocked');
  assert.ok(status.gate.log);
});

test('readiness distinguishes configuration, executable discovery and unverified native permissions', (t) => {
  const result = doctor(fixture(t), 'codex');
  assert.equal(result.readiness.gate, 'configured');
  assert.ok(
    result.readiness.reviewers[0]!.providers.every((p) => p.authentication === 'unverified'),
  );
  assert.match(formatDoctor(result), /never grants trust automatically/);
  assert.match(formatDoctor(result), /Task workspace:/);
});
