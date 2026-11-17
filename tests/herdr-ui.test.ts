import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
export const exec=async()=>({code:0,stdout:'',stderr:''});
export const watchFolder=async()=>new Promise(()=>{});
export const theme=()=>({foreground:'#ddd5c3',dim:'#aaa394',muted:'#a69f90',surface:'#1a1d23',raised:'#242830',accent:'#d4a84b',blocked:'#d0603f',done:'#8fa86a',solid:'#d4a84b',solid_foreground:'#15181d'});
export const props=()=>({pane:h().focus});
export function run(name,args){h().calls.push({name,args});if(name==='pane.focus')h().focus=args.pane;
if(name==='terminal.open'){const id='new-'+h().panes.length;h().panes.push({pane:id,terminal:'t-'+id,cwd:args.folder,tab:'hall',space:'local',branch:'feature/example',status:'working',program:{name:args.argv[0],agent:true}});}}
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
