import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

export function lockOwner(path: string) {
  try {
    if (!lstatSync(path).isFile()) return null;
    const pid = Number(readFileSync(path, 'utf8'));
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch (err) {
    if (['ENOENT', 'EISDIR'].includes((err as NodeJS.ErrnoException).code ?? '')) return null;
    throw err;
  }
}

export function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Every reclaimer rechecks ownership under the same guard. A contender that observed an
// old PID may never remove the live lock another contender subsequently acquired.
function reclaim(path: string) {
  const guard = `${path}.reclaim`;
  try {
    mkdirSync(guard, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  try {
    const owner = lockOwner(path);
    if (!owner || processAlive(owner)) return false;
    rmSync(path);
    return true;
  } finally {
    rmSync(guard, { recursive: true });
  }
}

// Publish a fully written PID atomically. The inode is also the release token, so an
// obsolete unlock cannot remove a replacement lock, including one from the same process.
export function tryFileLock(path: string): (() => void) | null {
  const owner = `${path}.${randomUUID()}.owner`;
  writeFileSync(owner, String(process.pid), { mode: 0o600, flag: 'wx' });
  let locked = false;
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        linkSync(owner, path);
        const token = lstatSync(owner);
        locked = true;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          try {
            const current = lstatSync(path, { throwIfNoEntry: false });
            if (current?.dev === token.dev && current.ino === token.ino) rmSync(path);
          } finally {
            rmSync(owner, { force: true });
          }
        };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        if (!reclaim(path)) return null;
      }
    }
    return null;
  } finally {
    // Keep the owner hard link until release so the inode cannot be recycled for a
    // replacement lock while this release token is still live.
    if (!locked) rmSync(owner);
  }
}
