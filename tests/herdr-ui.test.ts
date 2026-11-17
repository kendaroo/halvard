import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const source = resolve(import.meta.dirname, '../herdr-app/mods/halvard-watch');
const skip = !existsSync(source);
interface Pane {
  pane: string;
  terminal: string;
  cwd: string;
  tab: string;
  space: string;
  branch: string;
  status: string;
  program: { name: string; agent: boolean };
}
interface Element {
  items: (Element | string)[];
  elementId?: string;
  click?: (...args: unknown[]) => unknown;
}
interface Host {
  panes: Pane[];
  focus: string;
  shared: Map<string, unknown>;
  files: Map<string, string>;
  calls: { name: string; args: Record<string, unknown> }[];
  exec?: (
    name: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  failRun?: string;
}
interface Watch {
  init: (props: unknown, cx: Context) => void;
  render: (cx: Context) => Element;
  root: string;
  cwd: string;
  shown: string;
  dir: string;
  taskKey: string;
  taskFor: string;
  task: object;
  events: object[];
  sagaOpen: boolean;
  refreshStatus: (cx: Context, force?: boolean) => void;
  statusBusy: boolean;
  statusFor: string | null;
  statusError: string | null;
  status: unknown;
  statusLegacy: boolean;
}
interface Context {
  spawn: (f: unknown) => void;
  notify: () => void;
  timer: { every: (...args: unknown[]) => void };
  sleep: (ms: number) => Promise<void>;
}
const pane = (id: string, name: string, status = 'working'): Pane => ({
  pane: id,
  terminal: `t-${id}`,
  cwd: '/repo',
  tab: 'hall',
  space: 'local',
  branch: 'feature/example',
  status,
  program: { name, agent: true },
});

test(
  'Herdr keeps task and action visible while Saga expands and focuses the approval owner',
  { skip },
  async (t) => {
    const { dir, host } = await environment(t);
    host.panes = [pane('dev', 'codex', 'blocked')];
    host.focus = 'dev';
    host.shared.set('halvard.repos', { '/repo': '/repo' });
    const { default: View } = (await import(pathToFileURL(join(dir, 'main.js')).href)) as {
      default: new () => Watch;
    };
    const watch = new View();
    const cx: Context = {
      spawn: () => {},
      notify: () => {},
      timer: { every: () => {} },
      sleep: async () => {},
    };
    watch.init({}, cx);
    Object.assign(watch, {
      root: '/repo',
      cwd: '/repo',
      shown: '/repo',
      dir: '/logs',
      taskKey: '/repo\nfeature/example',
      taskFor: '/repo\nfeature/example',
      task: {
        file: 'example.md',
        title: 'A very long task title with complete detail',
        status: 'implementing',
        next: 'Run checks',
      },
      sagaOpen: true,
    });
    const now = new Date().toISOString();
    watch.events = [
      {
        kind: 'session',
        at: now,
        time: Date.now(),
        session: 's',
        terminal: 't-dev',
        branch: 'feature/example',
      },
      {
        kind: 'ask',
        at: now,
        time: Date.now(),
        session: 's',
        request: 'one',
        branch: 'feature/example',
        task: 'example',
        harness: 'codex',
      },
    ];
    const tree = walk(watch.render(cx));
    assert.ok(tree.some((e) => e.elementId === 'task-card'));
    const action = tree.find((e) => e.elementId === 'focus-responsible');
    assert.ok(action?.click);
    action.click();
    assert.deepEqual(host.calls.at(-1), { name: 'pane.focus', args: { pane: 'dev' } });
    assert.equal(
      host.calls.some((c) => /approve|send|prompt/.test(c.name)),
      false,
    );
  },
);

test(
  'Team Hall repairs missing roles while preserving existing working panes',
  { skip },
  async (t) => {
    const { dir, host } = await environment(t);
    host.panes = [pane('lead', 'claude'), pane('review', 'pi')];
    host.focus = 'lead';
    host.shared.set('halvard.roles', { lead: 'lead', review: 'reviewer' });
    host.files.set(
      '/repo/.halvard.json',
      JSON.stringify({ team: { lead: 'claude', dev: 'codex', reviewer: 'pi' } }),
    );
    // The native APIs are mocked here; this checks coordination semantics, not pixels.
    const { summon } = (await import(pathToFileURL(join(dir, 'summon.js')).href)) as {
      summon: (root: string, cx: { sleep: () => Promise<void> }) => Promise<string | null>;
    };
    assert.equal(await summon('/repo', { sleep: async () => {} }), null);
    assert.equal(host.calls.filter((c) => c.name === 'tab.new').length, 0);
    const launches = host.calls.filter((c) => c.name === 'terminal.open');
    assert.equal(launches.length, 1);
    assert.deepEqual(launches[0]!.args.argv, ['codex']);
    assert.equal(host.panes.find((p) => p.pane === 'review')!.program.name, 'pi');
    assert.equal(
      host.calls.some((c) => c.name === 'pane.close'),
      false,
    );
    const count = host.panes.length;
    assert.equal(await summon('/repo', { sleep: async () => {} }), null);
    assert.equal(host.panes.length, count);
  },
);

function walk(root: Element): Element[] {
  return [root, ...root.items.flatMap((child) => (typeof child === 'object' ? walk(child) : []))];
}

async function environment(t: { after: (callback: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'halvard-herdr-host-'));
  const host: Host = { panes: [], focus: '', shared: new Map(), files: new Map(), calls: [] };
  const global = globalThis as typeof globalThis & { __halvardTestHost?: Host };
  global.__halvardTestHost = host;
  t.after(() => {
    delete global.__halvardTestHost;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(dir, 'herdr.mjs'),
    `const h=()=>globalThis.__halvardTestHost;
export const panes=()=>h().panes, focused=()=>({pane:h().focus,space:'local',terminal:'t-'+h().focus,cwd:'/repo'});
export const spaces=()=>[{id:'local',folder:'/repo',branch:'feature/example',tabs:[{id:'hall'}]}];
export const shared=k=>h().shared.get(k), setShared=(k,v)=>h().shared.set(k,v);
export const readTextFile=async p=>h().files.get(p)??null;
export const exec=async(name,args)=>h().exec?h().exec(name,args):({code:0,stdout:'',stderr:''});
export const watchFolder=async()=>new Promise(()=>{});
export const theme=()=>({foreground:'#ddd5c3',dim:'#aaa394',muted:'#a69f90',surface:'#1a1d23',raised:'#242830',accent:'#d4a84b',blocked:'#d0603f',done:'#8fa86a',solid:'#d4a84b',solid_foreground:'#15181d'});
export const props=()=>({pane:h().focus});
export function run(name,args){h().calls.push({name,args});if(h().failRun===name){h().failRun=undefined;throw Error('simulated native command failure');}if(name==='pane.focus')h().focus=args.pane;
if(name==='terminal.open'||name==='tab.new'){const id='new-'+h().panes.length;const tab=name==='tab.new'?'hall-'+id:(h().panes.find(p=>p.pane===h().focus)?.tab??'hall');h().panes.push({pane:id,terminal:'t-'+id,cwd:args.folder,tab,space:'local',branch:'feature/example',status:'working',program:{name:args.argv[0],agent:true}});}}
`,
  );
  writeFileSync(
    join(dir, 'ui.mjs'),
    `export class View{}
function element(){const value={children:[]};let proxy;proxy=new Proxy(value,{get:(target,key)=>{
if(key==='items')return target.children;if(key==='elementId')return target.id;if(key==='id')return v=>{target.id=v;return proxy;};
if(key==='when')return (yes,fn)=>yes?fn(proxy):proxy;
if(key==='child')return child=>{if(child!=null)target.children.push(child);return proxy;};
if(key==='children')return children=>{target.children.push(...children);return proxy;};
if(key==='on_click')return fn=>{target.click=fn;return proxy;};
if(key==='click')return target.click;
return ()=>proxy;}});return proxy;}
// The inspected items array is separate from the fluent children() method.
export const div=()=>{const e=element();return e;};
export const svg=div,image=div,h_flex=div,v_flex=div;
`,
  );
  for (const name of readdirSync(source).filter((n) => n.endsWith('.js'))) {
    let text = readFileSync(join(source, name), 'utf8')
      .replaceAll('from "herdr"', 'from "./herdr.mjs"')
      .replaceAll('from "gpui-kit"', 'from "./ui.mjs"')
      .replaceAll('from "gpui-base"', 'from "./ui.mjs"');
    writeFileSync(join(dir, name), text);
  }
  return { dir, host };
}

test(
  'Team Hall coalesces simultaneous requests and preserves role identity after partial failure',
  { skip },
  async (t) => {
    const { dir, host } = await environment(t);
    host.files.set(
      '/repo/.halvard.json',
      JSON.stringify({
        team: { lead: 'claude', dev: 'codex', reviewer: 'pi', investigator: 'grok' },
      }),
    );
    const { summon } = await import(pathToFileURL(join(dir, 'summon.js')).href);
    host.failRun = 'terminal.open';
    await assert.rejects(
      summon('/repo', { sleep: async () => {} }),
      /simulated native command failure/,
    );
    assert.equal(host.panes.length, 1);
    assert.deepEqual(host.shared.get('halvard.roles'), { 'new-0': 'lead' });
    await Promise.all([
      summon('/repo', { sleep: async () => {} }),
      summon('/repo', { sleep: async () => {} }),
    ]);
    assert.equal(host.panes.length, 4);
    assert.equal(host.calls.filter((call) => call.name === 'tab.new').length, 1);
    assert.equal(new Set(Object.values(host.shared.get('halvard.roles') as object)).size, 4);
  },
);

test(
  'approval focus follows the current branch and live owning session instead of an unrelated blocked pane',
  { skip },
  async (t) => {
    const { dir } = await environment(t);
    const { attentionPane } = await import(pathToFileURL(join(dir, 'workflow.js')).href);
    const open = [pane('other', 'pi', 'blocked'), pane('dev', 'codex'), pane('lead', 'claude')];
    const events = [
      { kind: 'session', session: 'old', terminal: 't-other' },
      { kind: 'session', session: 'new', terminal: 't-other' },
      { kind: 'session', session: 'dev', terminal: 't-dev' },
      { kind: 'ask', request: 'a', session: 'old', branch: 'feature/other' },
      { kind: 'ask', request: 'b', session: 'dev', branch: 'feature/example' },
    ];
    const pending = [
      { id: 'a', session: 'old' },
      { id: 'b', session: 'dev' },
    ];
    assert.equal(
      attentionPane(events, open, '/repo', {}, 'claude', pending, 'feature/example'),
      'dev',
    );
    assert.equal(
      attentionPane(events, open, '/repo', {}, 'claude', pending, 'feature/other'),
      null,
    );
    assert.equal(attentionPane(events, open, '/repo', {}, 'claude', [], 'feature/example'), 'lead');
  },
);

test(
  'status refresh debounces bursts, never overlaps, follows changed branches and exposes failures',
  { skip },
  async (t) => {
    const { dir, host } = await environment(t);
    host.panes = [pane('dev', 'codex')];
    host.focus = 'dev';
    const { default: View } = await import(pathToFileURL(join(dir, 'main.js')).href);
    const watch = new View() as Watch;
    const tasks: Promise<unknown>[] = [];
    const cx: Context = {
      spawn: () => {},
      notify: () => {},
      timer: { every: () => {} },
      sleep: async () => {},
    };
    watch.init({}, cx);
    Object.assign(watch, {
      root: '/repo',
      cwd: '/repo',
      shown: '/repo',
      events: [{ kind: 'session', runner: '/plugin/bin/halvard.ts' }],
    });
    cx.spawn = (fn) => {
      tasks.push((fn as (cx: Context) => Promise<unknown>)(cx));
    };
    let calls = 0;
    let release: (() => void) | undefined;
    host.exec = async () => {
      calls++;
      if (calls === 1)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return {
        code: 0,
        stdout: JSON.stringify({
          version: 1,
          root: '/repo',
          branch: host.panes[0]!.branch,
          stage: 'implementing',
          checkedAt: new Date().toISOString(),
          gate: { status: 'missing' },
          review: { status: 'missing' },
        }),
        stderr: '',
      };
    };
    watch.refreshStatus(cx);
    watch.refreshStatus(cx);
    watch.refreshStatus(cx);
    assert.equal(calls, 1);
    host.panes[0]!.branch = 'feature/next';
    watch.refreshStatus(cx);
    release!();
    await Promise.all(tasks);
    await Promise.all(tasks);
    assert.equal(calls, 2);
    assert.equal(watch.statusFor, '/repo\nfeature/next');
    watch.refreshStatus(cx);
    assert.equal(calls, 2);
    host.exec = async () => ({ code: 1, stdout: '', stderr: 'permission denied' });
    watch.refreshStatus(cx, true);
    await Promise.all(tasks);
    assert.match(watch.statusError!, /permission denied/);
    assert.equal(watch.status, null);
    watch.events = [];
    watch.refreshStatus(cx, true);
    assert.equal(watch.statusLegacy, true);
  },
);

test(
  'stale status from another branch does not label the current branch unavailable and Saga toggles both ways',
  { skip },
  async (t) => {
    const { dir, host } = await environment(t);
    host.panes = [pane('dev', 'codex')];
    host.focus = 'dev';
    const { default: View } = await import(pathToFileURL(join(dir, 'main.js')).href);
    const watch = new View() as Watch;
    const cx: Context = {
      spawn: () => {},
      notify: () => {},
      timer: { every: () => {} },
      sleep: async () => {},
    };
    watch.init({}, cx);
    Object.assign(watch, {
      root: '/repo',
      cwd: '/repo',
      shown: '/repo',
      dir: '/logs',
      statusFor: '/repo\nfeature/old',
      status: { checkedAt: new Date(Date.now() - 60000).toISOString() },
    });
    const render = () => walk(watch.render(cx));
    assert.ok(
      !render()
        .flatMap((element) => element.items)
        .includes('The last status check is stale.'),
    );
    const fold = render().find((element) => element.elementId === 'saga');
    fold!.click!(undefined, cx);
    assert.equal(watch.sagaOpen, true);
    render().find((element) => element.elementId === 'saga-fold')!.click!(undefined, cx);
    assert.equal(watch.sagaOpen, false);
    assert.ok(render().some((element) => element.elementId === 'refresh-workflow'));
  },
);

test(
  'unreadable log folders report access errors instead of an empty successful log',
  { skip: skip || process.getuid?.() === 0 },
  async (t) => {
    const { dir } = await environment(t);
    const logs = join(dir, 'unreadable');
    mkdirSync(logs);
    const { readLog } = await import(pathToFileURL(join(dir, 'main.js')).href);
    chmodSync(logs, 0);
    try {
      await assert.rejects(readLog(logs), /EACCES|permission/i);
    } finally {
      chmodSync(logs, 0o700);
    }
  },
);
