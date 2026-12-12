import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { lockHome } from '../src/store.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const home = () => {
  const d = mkdtempSync(join(tmpdir(), 'agent-chat-lock-'));
  dirs.push(d);
  return d;
};

describe('lockHome', () => {
  it('treats a just-created empty lock as held (its process has not written its pid yet)', async () => {
    const h = home();
    writeFileSync(join(h, 'lock'), '');
    await expect(lockHome(h, 300)).rejects.toThrow(/another agent-chat process/);
  });

  it('takes over an old empty lock (its process died before writing its pid)', async () => {
    const h = home();
    const f = join(h, 'lock');
    writeFileSync(f, '');
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(f, old, old);
    const release = await lockHome(h, 300);
    release();
  });

  it('takes over a lock whose process is gone', async () => {
    const h = home();
    writeFileSync(join(h, 'lock'), '999999999');
    const release = await lockHome(h, 300);
    release();
  });
});
