import type { Role, TeamConfig } from '../types.ts';
import { ROLES } from '../types.ts';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { eventFile, existingLogDirectory, readEvents } from '../events.ts';
import { teamConfig } from '../project/config.ts';
import { CONFIG, findRoot, loadProject } from '../project/project.ts';

export function showTeam(cwd: string) {
  const { root, config } = loadProject(cwd);
  return { root, team: config.team };
}

// The terminals herdr-core runs now, or null when herdr-core is not installed or not running.
export function liveTerminals(): Set<string> | null {
  const result = spawnSync('herdr-core', ['ls', '--json'], { encoding: 'utf8', timeout: 10000 });
  if (result.error || result.status !== 0) return null;
  const { terminals } = JSON.parse(result.stdout) as { terminals: { address: string }[] };
  return new Set(terminals.map((terminal) => terminal.address));
}

// The Herdr app terminal of each team role, from the session events summoned panes write
// at startup. The role comes from HALVARD_ROLE in the pane's environment, which agents
// cannot change. The newest terminal per role counts only while it runs: a closed pane is
// missing, never replaced by one from an earlier hall.
export function teamPanes(cwd: string, live: Set<string> | null = liveTerminals()) {
  const { root } = loadProject(cwd);
  const dir = existingLogDirectory(root);
  const panes: Partial<Record<Role, string>> = {};
  for (const event of dir ? readEvents(eventFile(dir, null)) : []) {
    const { kind, terminal, role } = event;
    if (kind !== 'session' || typeof terminal !== 'string') continue;
    if (!(ROLES as readonly unknown[]).includes(role)) continue;
    panes[role as Role] = terminal;
  }
  const missing = ROLES.filter((role) => !panes[role] || (live && !live.has(panes[role])));
  if (missing.length) {
    throw new Error(
      `no live ${missing.join(', ')} pane in this repository's run log; close the hall tab, then press Summon the hall in the Herdr app`,
    );
  }
  return panes as Record<Role, string>;
}

const toggle = (value: unknown, name: string) => {
  if (value === undefined) return undefined;
  if (value === 'on' || value === 'off') return value === 'on';
  throw new Error(`--${name} takes on or off`);
};

// Writes the team section of the root .halvard.json, keeping every other setting.
export function setTeam(cwd: string, flags: Record<string, string | boolean | undefined>) {
  const root = findRoot(cwd);
  if (!root) throw new Error('no repository or workflow configuration found');
  const file = resolve(root, CONFIG);
  let raw: Record<string, unknown> = { version: 1 };
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const current = (raw.team ?? {}) as Partial<TeamConfig>;
  const monitor = { ...current.monitor } as Record<string, unknown>;
  const watch = toggle(flags.watch, 'watch');
  const nudge = toggle(flags.nudge, 'nudge');
  if (watch !== undefined) monitor.watch = watch;
  if (nudge !== undefined) monitor.nudge = nudge;
  if (flags.approve !== undefined) monitor.approve = flags.approve;
  const team = teamConfig({
    lead: flags.lead ?? current.lead,
    dev: flags.dev ?? current.dev,
    reviewer: flags.reviewer ?? current.reviewer,
    monitor,
  });
  const next = { ...raw, team };
  // The whole configuration must still load before anything is written.
  loadProject(root, next);
  writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
  return { root, team };
}
