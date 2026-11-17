import type { Harness, TeamConfig } from '../types.ts';
import { HARNESSES } from '../types.ts';

import { teamError } from './contracts.js';

export const isHarness = (value: unknown): value is Harness =>
  typeof value === 'string' && (HARNESSES as readonly string[]).includes(value);

// A Herdr team: three required roles and an optional investigator, each one harness.
export function teamConfig(input: unknown): TeamConfig {
  const error = teamError(input);
  if (error) throw new Error(error);
  const value = input as Record<string, unknown>;
  const investigator = value.investigator ?? null;
  const monitor = {
    watch: true,
    nudge: true,
    approve: 'reads-edits-gate',
    ...(value.monitor as Record<string, unknown> | undefined),
  };
  return {
    lead: value.lead as Harness,
    dev: value.dev as Harness,
    reviewer: value.reviewer as Harness,
    investigator: investigator as Harness | null,
    monitor: monitor as TeamConfig['monitor'],
  };
}
