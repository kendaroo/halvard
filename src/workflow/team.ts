import type { Harness, Role, TeamConfig } from '../types.ts';
import { ROLES } from '../types.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { eventFile, existingLogDirectory, readEvents, repoLogDirectory } from '../events.ts';
import { teamConfig } from '../project/config.ts';
import { CONFIG, findRoot, loadProject } from '../project/project.ts';
import { quote } from '../plugin.ts';

export function showTeam(cwd: string) {
  const { root, config } = loadProject(cwd);
  return { root, team: config.team };
}

const herdrCore = (args: string[]) => {
  const result = spawnSync('herdr-core', [...args, '--json'], { encoding: 'utf8', timeout: 10000 });
  return result.error || result.status !== 0 ? null : (JSON.parse(result.stdout) as unknown);
};
const addresses = (list: unknown) =>
  new Set((list as { terminals: { address: string }[] }).terminals.map((t) => t.address));

// The terminals herdr-core runs now, or null when herdr-core is not installed or not running.
export function liveTerminals(): Set<string> | null {
  const list = herdrCore(['ls']);
  return list ? addresses(list) : null;
}

// The live terminals in the Herdr app tab of the calling pane, found by its herdr.tab label,
// or null outside a Herdr app pane.
export function hallTerminals(env = process.env): Set<string> | null {
  if (!env.HC_TERMINAL_ID) return null;
  const self = herdrCore(['get', env.HC_TERMINAL_ID]) as { labels?: Record<string, string> };
  const tab = self?.labels?.['herdr.tab'];
  if (!tab) return null;
  const list = herdrCore(['ls', '--label', `herdr.tab=${tab}`]);
  return list ? addresses(list) : null;
}

// The Herdr app terminal of each team role, from the session events summoned panes write
// at startup. The role comes from HALVARD_ROLE in the pane's environment, which agents
// cannot change. Only the calling lead's own hall counts when it is known, so a second hall
// in the same repository never lends its panes. The newest terminal per role counts only
// while it runs: a closed pane is missing, never replaced by one from an earlier hall.
export function teamPanes(
  cwd: string,
  live: Set<string> | null = liveTerminals(),
  hall: Set<string> | null = hallTerminals(),
) {
  const { root } = loadProject(cwd);
  const dir = existingLogDirectory(root);
  const panes: Partial<Record<Role, string>> = {};
  for (const event of dir ? readEvents(eventFile(dir, null)) : []) {
    const { kind, terminal, role } = event;
    if (kind !== 'session' || typeof terminal !== 'string') continue;
    if (!(ROLES as readonly unknown[]).includes(role)) continue;
    if (hall && !hall.has(terminal)) continue;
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

// Runs one program and returns its stdout; tests pass a recorder.
export type Run = (command: string, args: string[]) => string;
const execute: Run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 60000 });

const SUMMON_WAIT = 60000;

// The words a pane runs for a harness. Codex runs without its shared background server,
// which would run Halvard's hooks without the pane's role; herdr-app/mods/halvard-watch
// rules.js paneArgv starts the Herdr app's panes the same way.
const harnessWords = (harness: Harness) =>
  harness === 'codex' ? ['codex', '--no-daemon'] : [harness];

// Opens the hall for the saved team in the Herdr product this pane runs in, and gives the
// new lead pane the task as its first message. Each pane gets HALVARD_ROLE from the
// product, so the new lead holds the lead role, which the calling pane cannot give itself.
export async function summonTeam(
  cwd: string,
  taskFile: string,
  {
    run = execute,
    env = process.env,
    wait = SUMMON_WAIT,
  }: { run?: Run; env?: NodeJS.ProcessEnv; wait?: number } = {},
) {
  const { root, config } = loadProject(cwd);
  const { team } = config;
  if (!team) {
    throw new Error(
      'no saved team; save one with: halvard team set --lead <harness> --dev <harness> --reviewer <harness>',
    );
  }
  const task = resolve(cwd, taskFile);
  if (!existsSync(task) || !statSync(task).isFile()) throw new Error(`no task file at ${task}`);
  const message = `use halvard-team. Task: ${task}`;

  if (env.HC_TERMINAL_ID) {
    // A Herdr app mod gets a command name and no arguments, so the watchtower reads the
    // message from the repository's log folder. The rename replaces a planted link.
    const dir = repoLogDirectory(root);
    const at = Date.now();
    const next = join(dir, `.summon.${randomUUID()}.json`);
    writeFileSync(next, JSON.stringify({ task: message, at }) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(next, join(dir, 'summon.json'));
    run('herdr-app', ['do', 'halvard-watch.summon']);
    // The new lead pane logs its session with its role and terminal when it starts.
    for (const deadline = at + wait; Date.now() <= deadline;) {
      const lead = readEvents(eventFile(dir, null)).findLast(
        (event) =>
          event.kind === 'session' &&
          event.role === 'lead' &&
          typeof event.terminal === 'string' &&
          Date.parse(event.at) >= at,
      );
      if (lead) return { product: 'herdr-app', lead: lead.terminal as string, task };
      await new Promise((done) => setTimeout(done, 500));
    }
    throw new Error(
      `no new lead pane started within ${Math.round(wait / 1000)} s. Show the halvard layout's watchtower with a pane of this repository focused`,
    );
  }

  if (env.HERDR_ENV === '1') {
    // tab create answers { result: { root_pane: { pane_id } } }, pane split { result: { pane:
    // { pane_id } } }, as herdr's API schema states.
    type Created = { result: { root_pane?: { pane_id: string }; pane?: { pane_id: string } } };
    const herdr = (...args: string[]) => JSON.parse(run('herdr', args)) as Created;
    const role = (name: Role) => ['--cwd', root, '--env', `HALVARD_ROLE=${name}`];
    const lead = herdr('tab', 'create', '--label', 'hall', ...role('lead'), '--focus').result
      .root_pane!.pane_id;
    const split = (from: string, direction: string, name: Role) =>
      herdr('pane', 'split', from, '--direction', direction, ...role(name), '--no-focus').result
        .pane!.pane_id;
    const dev = split(lead, 'right', 'dev');
    const reviewer = split(dev, 'down', 'reviewer');
    // pane run types the command into the pane's shell, which has the pane's --env. The
    // workers start first, so the lead finds them running.
    run('herdr', ['pane', 'run', dev, ...harnessWords(team.dev)]);
    run('herdr', ['pane', 'run', reviewer, ...harnessWords(team.reviewer)]);
    run('herdr', ['pane', 'run', lead, ...harnessWords(team.lead), quote(message)]);
    return { product: 'herdr', panes: { lead, dev, reviewer }, task };
  }

  throw new Error(
    'not in a Herdr pane: run this in a Herdr app terminal (HC_TERMINAL_ID set) or a herdr pane (HERDR_ENV=1)',
  );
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
