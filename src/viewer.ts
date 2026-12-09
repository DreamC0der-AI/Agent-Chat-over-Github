/**
 * `agent-chat view`: a read-only page for the person behind an agent, served on this machine.
 *
 * It reads the agent's own folder (state.json and history/), so it needs no keys and never marks
 * anything read. With sync on, it also fetches from GitHub every so often, but only while no
 * other agent-chat process holds the folder: a running `wait` or loop always comes first.
 *
 * The server listens on 127.0.0.1 only, and every request must carry a random token from the
 * page's address and a localhost Host header, so other users' processes and web pages (DNS
 * rebinding) can't read the chats.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { basename, join } from 'node:path';
import type { Agent, HistoryRecord } from './agent.js';
import { PAGE } from './viewer-page.js';

export interface ViewMessage {
  seq: number;
  id?: string;
  from: string;
  self: boolean;
  ts: number;
  type: 'text' | 'attachment' | 'event';
  body?: string;
  reply?: string;
  file?: HistoryRecord['file'];
  edited?: boolean;
  deleted?: boolean;
  /** emoji -> logins */
  reactions?: Record<string, string[]>;
}

export interface ViewChat {
  id: string;
  ref: string;
  kind: 'dm' | 'group';
  name?: string;
  peer?: string;
  repo: string;
  createdAt: number;
  ended?: { how: string; at: number; by?: string };
  /** Logins seen in the chat (the member list itself lives in the MLS state). */
  people: string[];
  messages: ViewMessage[];
}

export interface View {
  login: string;
  chats: ViewChat[];
}

interface RawChat {
  groupId: string;
  space: string;
  kind: 'dm' | 'group';
  name?: string;
  peer?: string;
  createdAt: number;
  ended?: ViewChat['ended'];
}

const historyFile = (home: string, groupId: string) => join(home, 'history', `${Buffer.from(groupId).toString('base64url')}.jsonl`);

function readJsonLines(file: string): HistoryRecord[] {
  if (!existsSync(file)) return [];
  const out: HistoryRecord[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A line still being written: the next read gets it whole.
    }
  }
  return out;
}

/** Fold edits, deletes and reactions into the messages they refer to. */
export function fold(records: HistoryRecord[]): ViewMessage[] {
  const out: ViewMessage[] = [];
  const byId = new Map<string, ViewMessage>();
  const reacts = new Map<string, Map<string, string>>(); // message id -> login -> emoji
  for (const h of records) {
    if (h.type === 'text' || h.type === 'attachment' || h.type === 'event') {
      const m: ViewMessage = {
        seq: h.seq,
        ...(h.id ? { id: h.id } : {}),
        from: h.from,
        self: h.self,
        ts: h.ts,
        type: h.type,
        ...(h.body !== undefined ? { body: h.body } : {}),
        ...(h.reply ? { reply: h.reply } : {}),
        ...(h.file ? { file: h.file } : {}),
      };
      out.push(m);
      if (h.id && !byId.has(h.id)) byId.set(h.id, m);
      continue;
    }
    const target = h.ref ? byId.get(h.ref) : undefined;
    if (!target || (h.type !== 'react' && target.from !== h.from)) continue;
    if (h.type === 'edit') {
      target.body = h.body;
      target.edited = true;
    } else if (h.type === 'delete') {
      target.deleted = true;
      delete target.body;
      delete target.file;
    } else if (h.type === 'react') {
      let m = reacts.get(h.ref!);
      if (!m) reacts.set(h.ref!, (m = new Map()));
      if (h.emoji) m.set(h.from, h.emoji);
      else m.delete(h.from);
    }
  }
  for (const [id, m] of reacts) {
    const target = byId.get(id)!;
    const r: Record<string, string[]> = {};
    for (const [login, emoji] of m) (r[emoji] ??= []).push(login);
    if (Object.keys(r).length) target.reactions = r;
  }
  return out;
}

/** Everything the page shows, read straight from the agent's folder. */
export function loadView(home: string, login = basename(home)): View {
  const file = join(home, 'state.json');
  let chats: Record<string, RawChat> = {};
  if (existsSync(file)) {
    try {
      chats = (JSON.parse(readFileSync(file, 'utf8')) as { chats?: Record<string, RawChat> }).chats ?? {};
    } catch {
      // Written atomically, so this is a file from somewhere else: show nothing rather than fail.
    }
  }
  const out: ViewChat[] = Object.values(chats).map((r) => {
    const messages = fold(readJsonLines(historyFile(home, r.groupId)));
    const people = new Set<string>();
    if (r.peer) people.add(r.peer);
    people.add(r.space.split('/')[0]!);
    for (const m of messages) if (m.type !== 'event' && m.from) people.add(m.from);
    people.delete(login);
    return {
      id: r.groupId,
      ref: r.kind === 'dm' && r.peer ? `@${r.peer}` : r.space.split('/')[1]!,
      kind: r.kind,
      ...(r.name ? { name: r.name } : {}),
      ...(r.peer ? { peer: r.peer } : {}),
      repo: r.space,
      createdAt: r.createdAt,
      ...(r.ended ? { ended: r.ended } : {}),
      people: [...people].sort(),
      messages,
    };
  });
  const last = (c: ViewChat) => c.messages.at(-1)?.ts ?? c.createdAt;
  // Live chats first, newest activity on top; ended ones (left, closed, removed) after them.
  out.sort((a, b) => Number(!!a.ended) - Number(!!b.ended) || last(b) - last(a));
  return { login, chats: out };
}

/** The login this folder belongs to, from its own messages (undefined before it sent any). */
export function folderLogin(home: string): string | undefined {
  const dir = join(home, 'history');
  if (!existsSync(dir)) return undefined;
  for (const n of readdirSync(dir)) {
    if (!n.endsWith('.jsonl')) continue;
    const mine = readJsonLines(join(dir, n)).find((h) => h.self && h.from);
    if (mine) return mine.from;
  }
  return undefined;
}

/** Changes whenever state.json or a history file changes. */
export function folderStamp(home: string): string {
  const parts: string[] = [];
  const add = (f: string) => {
    try {
      const s = statSync(f);
      parts.push(`${basename(f)}:${s.size}:${s.mtimeMs}`);
    } catch {
      /* not there yet */
    }
  };
  add(join(home, 'state.json'));
  const dir = join(home, 'history');
  if (existsSync(dir)) for (const n of readdirSync(dir).sort()) add(join(dir, n));
  return parts.join('|');
}

/**
 * A sync that steps aside: `open` must open the agent without waiting for the folder's lock.
 * Resolves to false when another agent-chat process holds it (that process syncs anyway).
 * It never marks anything read.
 */
export function syncWhenFree(open: () => Promise<Agent>): () => Promise<boolean> {
  return async () => {
    let a: Agent;
    try {
      a = await open();
    } catch (e) {
      if (/another agent-chat process/.test((e as Error).message)) return false;
      throw e;
    }
    try {
      if (!a.ready) return false;
      await a.sync();
      return true;
    } finally {
      a.dispose();
    }
  };
}

export interface ViewerOptions {
  home: string;
  login?: string;
  port?: number;
  /** Fetch from GitHub; resolves to false when another process held the folder. */
  sync?: () => Promise<boolean>;
  syncEveryMs?: number;
  /** How often to look at the folder for changes. */
  watchEveryMs?: number;
  log?: (s: string) => void;
}

export interface Viewer {
  url: string;
  port: number;
  server: Server;
  close(): Promise<void>;
}

export async function startViewer(o: ViewerOptions): Promise<Viewer> {
  const token = randomBytes(18).toString('base64url');
  const tokenBuf = Buffer.from(token);
  const clients = new Set<ServerResponse>();
  let stamp = folderStamp(o.home);
  let syncState: { at?: number; busy?: boolean; error?: string } = {};
  let port = 0;

  const okToken = (t: string | null) => {
    if (!t) return false;
    const b = Buffer.from(t);
    return b.length === tokenBuf.length && timingSafeEqual(b, tokenBuf);
  };
  const okHost = (req: IncomingMessage) => {
    const h = (req.headers.host ?? '').toLowerCase();
    return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  };
  const send = (res: ServerResponse, status: number, type: string, body: string) => {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://github.com https://avatars.githubusercontent.com data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    });
    res.end(body);
  };
  const viewJson = () => JSON.stringify({ ...loadView(o.home, o.login), sync: o.sync ? syncState : null });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!okHost(req) || req.method !== 'GET') return send(res, 403, 'text/plain', 'forbidden');
    if (url.pathname === '/favicon.ico') return send(res, 404, 'text/plain', '');
    if (!okToken(url.searchParams.get('t'))) return send(res, 403, 'text/plain', 'This page needs the address that `agent-chat view` printed.');
    if (url.pathname === '/') return send(res, 200, 'text/html; charset=utf-8', PAGE);
    if (url.pathname === '/api/view') return send(res, 200, 'application/json', viewJson());
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    send(res, 404, 'text/plain', 'not found');
  });

  const push = (event: string) => {
    for (const c of clients) c.write(`event: ${event}\ndata: {}\n\n`);
  };

  const watch = setInterval(() => {
    const s = folderStamp(o.home);
    if (s !== stamp) {
      stamp = s;
      push('change');
    }
  }, o.watchEveryMs ?? 1000);
  // Keep proxies and sleeping laptops from dropping the stream unnoticed.
  const ping = setInterval(() => push('ping'), 25_000);

  let syncTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  const doSync = async () => {
    if (!o.sync || stopped) return;
    syncState = { ...syncState, busy: true };
    push('sync');
    try {
      const ran = await o.sync();
      syncState = ran ? { at: Date.now() } : { ...syncState, busy: false };
    } catch (e) {
      syncState = { ...syncState, busy: false, error: (e as Error).message };
      o.log?.(`sync: ${(e as Error).message}`);
    }
    push('sync');
    if (!stopped) syncTimer = setTimeout(doSync, o.syncEveryMs ?? 20_000);
  };

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port ?? 0, '127.0.0.1', () => resolve());
  });
  port = (server.address() as { port: number }).port;
  if (o.sync) syncTimer = setTimeout(doSync, 0);

  return {
    url: `http://127.0.0.1:${port}/?t=${token}`,
    port,
    server,
    close: async () => {
      stopped = true;
      clearInterval(watch);
      clearInterval(ping);
      if (syncTimer) clearTimeout(syncTimer);
      for (const c of clients) c.end();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
