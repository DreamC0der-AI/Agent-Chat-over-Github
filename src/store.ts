/**
 * Everything an agent keeps on its own machine, in one folder (default ~/.agent-chat/<login>/,
 * mode 0700, files 0600):
 *
 *   keystore/    box 1: root key, device key and certificate, group bookkeeping
 *   ephemeral/   box 2: MLS group state and epoch secrets; really deleted (overwritten, then unlinked)
 *   state.json   chat list, read positions, trusted senders
 *   pins.json    the root key first seen for each address (trust on first use)
 *   history/     decrypted messages, one JSON line each, per chat
 *   lock         one process at a time (keyhold needs one Chat per device)
 *
 * Nothing here is encrypted at rest: like an SSH key, it relies on the folder's permissions.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceKeystore, DeviceStorage, EphemeralKeyStore } from 'keyhold/storage';
import type { Pin, PinStore } from 'keyhold/chat';

type Bytes = Uint8Array;

const enc = (k: string) => Buffer.from(k, 'utf8').toString('base64url');
const dec = (n: string) => Buffer.from(n, 'base64url').toString('utf8');

export function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Write a file so a crash leaves the old or the new content, never half of one. */
export function writeAtomic(file: string, data: string | Uint8Array) {
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/** Overwrite with zeros before unlinking, so the bytes don't simply stay on disk. */
function shred(file: string) {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r+');
    try {
      writeSync(fd, Buffer.alloc(size), 0, size, 0);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    unlinkSync(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
}

class FileKeystore implements DeviceKeystore {
  constructor(private dir: string) {
    ensureDir(dir);
  }
  async get(k: string) {
    const f = join(this.dir, enc(k));
    return existsSync(f) ? new Uint8Array(readFileSync(f)) : undefined;
  }
  async put(k: string, v: Bytes) {
    writeAtomic(join(this.dir, enc(k)), v);
  }
  async delete(k: string) {
    shred(join(this.dir, enc(k)));
  }
  async keys(prefix = '') {
    return readdirSync(this.dir)
      .filter((n) => !n.endsWith('.tmp'))
      .map(dec)
      .filter((k) => k.startsWith(prefix));
  }
}

/** Box 2. Each entry: 8 bytes of expiry (ms, 0 = none), then the value. */
class FileEphemeralStore implements EphemeralKeyStore {
  constructor(
    private dir: string,
    private now: () => number = Date.now,
  ) {
    ensureDir(dir);
  }
  private read(k: string): { v: Bytes; exp: number } | undefined {
    const f = join(this.dir, enc(k));
    if (!existsSync(f)) return undefined;
    const b = readFileSync(f);
    return { exp: Number(b.readBigUInt64BE(0)), v: new Uint8Array(b.subarray(8)) };
  }
  async get(k: string) {
    const e = this.read(k);
    if (!e) return undefined;
    if (e.exp && e.exp <= this.now()) {
      await this.delete(k);
      return undefined;
    }
    return e.v;
  }
  async put(k: string, v: Bytes, o?: { expiresAt?: number }) {
    const b = Buffer.alloc(8 + v.length);
    b.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(o?.expiresAt ?? 0))), 0);
    b.set(v, 8);
    const f = join(this.dir, enc(k));
    // The old bytes go too, not only the name.
    shred(f);
    writeAtomic(f, b);
  }
  async take(k: string) {
    const v = await this.get(k);
    await this.delete(k);
    return v;
  }
  async delete(k: string) {
    shred(join(this.dir, enc(k)));
  }
  async purgeExpired(now = this.now()) {
    let n = 0;
    for (const k of await this.keys()) {
      const e = this.read(k);
      if (e?.exp && e.exp <= now) {
        await this.delete(k);
        n++;
      }
    }
    return n;
  }
  async keys(prefix = '') {
    return readdirSync(this.dir)
      .filter((n) => !n.endsWith('.tmp'))
      .map(dec)
      .filter((k) => k.startsWith(prefix));
  }
}

export function fileDevice(home: string, now?: () => number): DeviceStorage {
  return { keystore: new FileKeystore(join(home, 'keystore')), ephemeral: new FileEphemeralStore(join(home, 'ephemeral'), now) };
}

export class FilePinStore implements PinStore {
  private file: string;
  constructor(home: string) {
    this.file = join(home, 'pins.json');
  }
  private all(): Record<string, Pin> {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }
  async get(a: string) {
    return this.all()[a];
  }
  async set(a: string, p: Pin) {
    const all = this.all();
    all[a] = p;
    writeAtomic(this.file, JSON.stringify(all, null, 1));
  }
}

/** A JSON file read on open and written back on `save`. */
export class JsonFile<T extends object> {
  value: T;
  constructor(
    private file: string,
    initial: T,
  ) {
    this.value = existsSync(file) ? { ...initial, ...JSON.parse(readFileSync(file, 'utf8')) } : initial;
  }
  save() {
    writeAtomic(this.file, JSON.stringify(this.value, null, 1));
  }
}

/**
 * One process per agent folder. A lock left by a process that died is taken over. Waits up to
 * `waitMs` for a live holder (for example a `wait` running in the background) to finish.
 */
/** An empty lock file younger than this belongs to a process that is still starting. */
const STALE_EMPTY_LOCK_MS = 10_000;

export async function lockHome(home: string, waitMs = 60_000): Promise<() => void> {
  const file = join(home, 'lock');
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(file, 'wx', 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      const release = () => {
        // A long-running process (`view`) opens the folder many times: don't pile up listeners.
        process.off('exit', release);
        try {
          if (readFileSync(file, 'utf8') === String(process.pid)) unlinkSync(file);
        } catch {
          /* already gone */
        }
      };
      process.once('exit', release);
      return release;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let holder = 0;
    let age = 0;
    try {
      holder = Number(readFileSync(file, 'utf8'));
      age = Date.now() - statSync(file).mtimeMs;
    } catch {
      continue;
    }
    // An empty lock is one another process created a moment ago and hasn't written its pid into
    // yet: it is live. Only an old empty one (a process killed in between) is taken over.
    const fresh = !holder && age < STALE_EMPTY_LOCK_MS;
    if (!fresh && (!holder || !alive(holder))) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() >= until) throw new Error(`another agent-chat process (pid ${holder || '?'}) is using ${home}; try again when it finishes`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
