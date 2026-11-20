#!/usr/bin/env node
import type { HookPayload } from '../src/types.ts';
import { handle } from '../src/hook/handle.ts';
import { driver } from '../src/harness/index.ts';

// Each harness's hook entry runs this with its own name: claude or codex.
try {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 12 * 1024 * 1024) throw new Error('hook payload exceeds 12 MiB');
  }
  const payload = JSON.parse(raw) as HookPayload;
  const host = driver(process.argv[2]);
  if (!host) throw new Error('unknown harness');
  const result = await handle(host.name, payload);
  process.stdout.write(JSON.stringify(host.output(payload.hook_event_name, result)));
} catch (err) {
  process.stderr.write(`halvard: ${(err as Error).message}\n`);
  process.exitCode = 2;
}
