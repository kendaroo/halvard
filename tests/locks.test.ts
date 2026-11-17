import './environment.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { tryFileLock } from '../core/shared/lock.ts';

test('an old release token cannot remove a replacement lock', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'halvard-lock-token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'runner.lock');
  const first = tryFileLock(path)!;
  assert.ok(first);
  assert.equal(tryFileLock(path), null);
  rmSync(path);
  const second = tryFileLock(path)!;
  first();
  assert.ok(existsSync(path));
  second();
  assert.equal(existsSync(path), false);
});

test('stale recovery serializes ownership rechecks across two real processes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'halvard-lock-race-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'runner.lock');
  writeFileSync(lock, String(spawnSync(process.execPath, ['-e', '']).pid));
  const module = new URL('../core/shared/lock.ts', import.meta.url).href;
  const script = `import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const [lock,dir,name]=process.argv.slice(1);
const original=fs.readFileSync;
if(name==='a') fs.readFileSync=function(path,...args){
  const value=original.call(fs,path,...args);
  if(String(path)===lock){
    fs.writeFileSync(dir+'/observed','');
    const until=Date.now()+5000;
    while(!fs.existsSync(dir+'/continue')){
      if(Date.now()>until)throw Error('scheduler timeout');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);
    }
  }
  return value;
};
syncBuiltinESMExports();
const {tryFileLock}=await import(${JSON.stringify(module)});
const release=tryFileLock(lock);
fs.writeFileSync(dir+'/'+name,release?'owned':'busy');
if(release){while(!fs.existsSync(dir+'/release'))await new Promise(r=>setTimeout(r,5));release();}
`;
  const workers: ReturnType<typeof spawn>[] = [];
  t.after(() =>
    workers.forEach((child) => {
      try {
        child.kill('SIGKILL');
      } catch {}
    }),
  );
  const start = (name: string) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, lock, dir, name], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    workers.push(child);
    return new Promise<void>((done, fail) => {
      let error = '';
      child.stderr!.on('data', (d) => (error += d));
      child.on('error', fail);
      child.on('close', (code) => (code === 0 ? done() : fail(Error(error))));
    });
  };
  const wait = async (name: string) => {
    const until = Date.now() + 5000;
    while (!existsSync(join(dir, name))) {
      if (Date.now() > until) throw Error(`timed out: ${name}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const a = start('a');
  await wait('observed');
  const b = start('b');
  await wait('b');
  assert.equal(readFileSync(join(dir, 'b'), 'utf8'), 'busy');
  writeFileSync(join(dir, 'continue'), '');
  await wait('a');
  assert.equal(readFileSync(join(dir, 'a'), 'utf8'), 'owned');
  writeFileSync(join(dir, 'release'), '');
  await Promise.all([a, b]);
});
