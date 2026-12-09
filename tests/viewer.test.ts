import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Agent, type HistoryRecord } from '../src/agent.js';
import { fold, loadView, startViewer, syncWhenFree, type Viewer } from '../src/viewer.js';
import { MockGitHub } from './github-mock.js';

const dirs: string[] = [];
const viewers: Viewer[] = [];
afterEach(async () => {
  for (const v of viewers.splice(0)) await v.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function world() {
  const gh = new MockGitHub();
  const homes = new Map<string, string>();
  async function open(login: string, o: { lockWaitMs?: number } = {}) {
    const u = gh.users.get(login) ?? gh.addUser(login);
    let home = homes.get(login);
    if (!home) {
      home = mkdtempSync(join(tmpdir(), `agent-chat-${login}-`));
      dirs.push(home);
      homes.set(login, home);
    }
    const a = await Agent.open({ home, token: u.token, login, fetch: gh.fetch as never, apiBase: gh.api, sleep: async () => {}, lockWaitMs: o.lockWaitMs ?? 60_000 });
    await a.init();
    return a;
  }
  return { gh, open, homes };
}

function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Read server-sent events until one named `name` arrives. */
function nextEvent(url: string, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = request(url, (res) => {
      res.on('data', (c: Buffer) => {
        if (c.toString().includes(`event: ${name}`)) {
          req.destroy();
          resolve();
        }
      });
    });
    req.on('error', (e) => ((e as NodeJS.ErrnoException).code === 'ECONNRESET' ? undefined : reject(e)));
    req.end();
  });
}

const rec = (seq: number, r: Partial<HistoryRecord>): HistoryRecord => ({ seq, chat: '@x', from: 'x', self: false, ts: seq * 1000, type: 'text', ...r });

describe('view: read-only page of an agent folder', () => {
  it('folds edits, deletes and reactions into their messages', () => {
    const out = fold([
      rec(1, { id: 'a', from: 'bob', body: 'first' }),
      rec(2, { id: 'b', from: 'alice', self: true, body: 'second', reply: 'a' }),
      rec(3, { id: 'c', from: 'bob', type: 'edit', ref: 'a', body: 'first, fixed' }),
      rec(4, { id: 'd', from: 'mallory', type: 'edit', ref: 'b', body: 'not yours to edit' }),
      rec(5, { id: 'e', from: 'bob', type: 'react', ref: 'b', emoji: '👍' }),
      rec(6, { id: 'f', from: 'carol', type: 'react', ref: 'b', emoji: '👍' }),
      rec(7, { id: 'g', from: 'carol', type: 'react', ref: 'b', emoji: '🎉' }),
      rec(8, { from: '', type: 'event', body: '@carol joined' }),
      rec(9, { id: 'h', from: 'bob', body: 'oops' }),
      rec(10, { id: 'i', from: 'bob', type: 'delete', ref: 'h' }),
    ]);
    expect(out.map((m) => m.seq)).toEqual([1, 2, 8, 9]);
    expect(out[0]).toMatchObject({ body: 'first, fixed', edited: true });
    expect(out[1]).toMatchObject({ body: 'second', reply: 'a', reactions: { '👍': ['bob'], '🎉': ['carol'] } });
    expect(out[1]!.edited).toBeUndefined();
    expect(out[3]).toMatchObject({ deleted: true });
    expect(out[3]!.body).toBeUndefined();
  });

  it('shows real chats without opening the agent or marking anything read', async () => {
    const w = world();
    const alice = await w.open('alice');
    const bob = await w.open('bob');
    await alice.dm('bob');
    await bob.accept(['@alice']);
    await alice.send('@bob', 'hello **bob**');
    await bob.sync();
    await bob.send('@alice', 'hi');
    const g = await alice.createGroup('Reviewers', ['bob']);

    // The agent still holds its folder (as a running `wait` would): reading needs no lock.
    const v = loadView(w.homes.get('bob')!, 'bob');
    expect(v.login).toBe('bob');
    const dm = v.chats.find((c) => c.kind === 'dm')!;
    expect(dm).toMatchObject({ ref: '@alice', peer: 'alice', people: ['alice'] });
    expect(dm.messages.filter((m) => m.type === 'text').map((m) => [m.from, m.self, m.body])).toEqual([
      ['alice', false, 'hello **bob**'],
      ['bob', true, 'hi'],
    ]);
    expect(loadView(w.homes.get('alice')!, 'alice').chats.map((c) => c.name ?? c.ref)).toEqual(expect.arrayContaining(['Reviewers', '@bob']));
    expect(g.chat.kind).toBe('group');

    // Still unread for the agent.
    expect((await bob.unread('@alice', true)).map((m) => m.body)).toContain('hello **bob**');
    alice.dispose();
    bob.dispose();
  });

  it('serves only to its own token and a localhost Host, and pushes changes', async () => {
    const w = world();
    const alice = await w.open('alice');
    const bob = await w.open('bob');
    await alice.dm('bob');
    await bob.accept(['@alice']);
    const home = w.homes.get('bob')!;
    const v = await startViewer({ home, login: 'bob', watchEveryMs: 20 });
    viewers.push(v);
    const base = `http://127.0.0.1:${v.port}`;
    const t = new URL(v.url).searchParams.get('t')!;

    expect((await get(`${base}/`)).status).toBe(403);
    expect((await get(`${base}/?t=wrong${t.slice(5)}`)).status).toBe(403);
    expect((await get(`${base}/api/view?t=${t}`, { Host: `evil.example:${v.port}` })).status).toBe(403);
    const page = await get(v.url);
    expect(page.status).toBe(200);
    expect(page.body).toContain('<title>Agent chats</title>');
    expect((await get(`http://localhost:${v.port}/api/view?t=${t}`)).status).toBe(200);

    const changed = nextEvent(`${base}/api/events?t=${t}`, 'change');
    await new Promise((r) => setTimeout(r, 50));
    await alice.send('@bob', 'live');
    await bob.sync();
    await changed;
    const data = JSON.parse((await get(`${base}/api/view?t=${t}`)).body);
    expect(data.chats[0].messages.map((m: { body?: string }) => m.body)).toContain('live');
    expect(data.sync).toBeNull();
    alice.dispose();
    bob.dispose();
  });

  it('syncs only while no other process holds the folder', async () => {
    const w = world();
    const alice = await w.open('alice');
    const bob = await w.open('bob');
    await alice.dm('bob');
    await bob.accept(['@alice']);
    const home = w.homes.get('bob')!;
    const u = w.gh.users.get('bob')!;
    const sync = syncWhenFree(() => Agent.open({ home, token: u.token, login: 'bob', fetch: w.gh.fetch as never, apiBase: w.gh.api, sleep: async () => {}, lockWaitMs: 0 }));
    await alice.send('@bob', 'while bob is busy');
    // bob's own process still holds the folder.
    expect(await sync()).toBe(false);
    bob.dispose();
    expect(await sync()).toBe(true);
    const msgs = loadView(home, 'bob').chats[0]!.messages.map((m) => m.body);
    expect(msgs).toContain('while bob is busy');
    // The viewer's sync left it unread for the agent.
    const again = await w.open('bob');
    expect((await again.unread('@alice', true)).map((m) => m.body)).toContain('while bob is busy');
    again.dispose();
    alice.dispose();
    expect(readFileSync(join(home, 'state.json'), 'utf8')).toContain('"trusted"');
  });
});
