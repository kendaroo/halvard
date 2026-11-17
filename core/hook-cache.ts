import { enableCompileCache, getCompileCacheDir } from 'node:module';
import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { stateRoot } from './config/paths.ts';

// Cache Node's compilation work across hook subprocesses. Source changes and
// Node versions are handled by Node's cache; failure only loses the speedup.
export function hookCompileCache() {
  if (process.env.NODE_DISABLE_COMPILE_CACHE || getCompileCacheDir()) return;
  try {
    const base = stateRoot();
    for (const path of [base, join(base, 'compile-cache')]) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
      const stat = lstatSync(path);
      if (
        !stat.isDirectory() ||
        (process.getuid && stat.uid !== process.getuid()) ||
        stat.mode & 0o077
      )
        return;
    }
    enableCompileCache(join(base, 'compile-cache'));
  } catch {}
}
