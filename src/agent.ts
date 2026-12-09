/**
 * One agent's chat client: a GitHub account, one keyhold device, its chats and their history.
 * Every method leaves the files consistent, so a CLI can open, do one thing and exit.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFeatures } from 'keyhold/storage';
import {
  Chat,
  createDeviceIdentity,
  createRootKey,
  DirectoryWriter,
  IdentityRegistry,
  loadDeviceIdentity,
  newDeviceId,
  wipeRoot,
  type DeviceIdentity,
  type Group,
  type GroupEvent,
  type ReceivedMessage,
} from 'keyhold/chat';
import { AGENT_REPOS, agentProvider, type AgentProvider, type PendingInvitation } from './github/agent-provider.js';
import { toAddress, loginOf } from './github/provider.js';
import type { FetchFn } from './github/client.js';
import { ensureDir, fileDevice, FilePinStore, JsonFile, lockHome } from './store.js';

export interface AgentOptions {
  /** This agent's folder (keys, state, history). */
  home: string;
  /** A GitHub token with the `repo` scope (gh CLI login or classic personal access token). */
  token: string;
  /** GitHub login of the token's account. */
  login: string;
  fetch?: FetchFn;
  apiBase?: string;
  now?: () => number;
  /** Fast retries in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for another process using the same folder. */
  lockWaitMs?: number;
}

export type AcceptPolicy = 'trusted' | 'anyone';

interface ChatRecord {
  groupId: string;
  space: string;
  kind: 'dm' | 'group';
  name?: string;
  /** For a DM: the other person's login. */
  peer?: string;
  createdAt: number;
  /** Ended on this device (left, removed, closed). */
  ended?: { how: string; at: number; by?: string };
}

interface State {
  v: 1;
  chats: Record<string, ChatRecord>;
  /** Last history seq read, per chat. */
  read: Record<string, number>;
  /** Next history seq, per chat. */
  seq: Record<string, number>;
  /** Logins whose invitations `sync` accepts by itself. */
  trusted: string[];
  acceptFrom: AcceptPolicy;
  /** Spaces never to join again (left or ended). */
  ignoredSpaces: string[];
  lastPreKeyCheck: number;
  /** The chat of the newest message `read`/`wait` handed over: where `reply` goes by default. */
  lastChat?: string;
  /** Listening mode (`listen start`): the Claude Code Stop hook keeps the session answering until then. */
  listen?: { until: number; chat?: string };
  /** Invitations from untrusted logins that `wait` already handed over (ids), so it reports each once. */
  reportedInvites?: string[];
}

export interface HistoryRecord {
  seq: number;
  /** Message id (unique per sender). Events have none. */
  id?: string;
  chat: string;
  from: string;
  self: boolean;
  ts: number;
  type: 'text' | 'edit' | 'delete' | 'react' | 'attachment' | 'event';
  body?: string;
  ref?: string;
  reply?: string;
  emoji?: string;
  file?: { name?: string; mime?: string; size?: number };
}

export interface ChatSummary {
  ref: string;
  id: string;
  kind: 'dm' | 'group';
  name?: string;
  peer?: string;
  repo: string;
  owner: string;
  active: boolean;
  members: { login: string; admin: boolean; pending: boolean }[];
  unread: number;
  ended?: ChatRecord['ended'];
}

const PREKEY_CHECK_MS = 10 * 60 * 1000;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

export function normLogin(input: string): string {
  const l = input.trim().replace(/^@/, '').replace(/^github:/, '').toLowerCase();
  if (!LOGIN.test(l)) throw new Error(`not a GitHub login: ${input}`);
  return l;
}

const ownerOf = (space: string) => space.split('/')[0]!;

export class Agent {
  readonly login: string;
  readonly address: string;
  readonly provider: AgentProvider;
  private device;
  private registry: IdentityRegistry;
  private state: JsonFile<State>;
  private identity?: DeviceIdentity;
  private chat?: Chat;
  private release: () => void;
  /** History records added by this process (what `sync` returns as new). */
  private fresh: HistoryRecord[] = [];
  private seen = new Map<string, Set<string>>();
  /** Chats whose owner closed them, seen during a sync: ended once it finishes. */
  private toClose = new Set<string>();
  private now: () => number;

  private constructor(
    private o: AgentOptions,
    release: () => void,
  ) {
    this.release = release;
    this.now = o.now ?? Date.now;
    this.login = normLogin(o.login);
    this.address = toAddress(this.login);
    this.device = fileDevice(o.home, o.now);
    ensureDir(join(o.home, 'history'));
    this.state = new JsonFile<State>(join(o.home, 'state.json'), {
      v: 1,
      chats: {},
      read: {},
      seq: {},
      trusted: [],
      acceptFrom: 'trusted',
      ignoredSpaces: [],
      lastPreKeyCheck: 0,
    });
    this.provider = agentProvider({
      fetch: o.fetch ?? (globalThis.fetch as unknown as FetchFn),
      token: o.token,
      login: this.login,
      apiBase: o.apiBase,
      now: o.now,
      sleep: o.sleep,
      acceptFilter: (i) => this.acceptsFrom(i.from),
    });
    this.provider.setSpaceFilter((s) => !this.state.value.ignoredSpaces.includes(s));
    this.registry = new IdentityRegistry(this.provider.directory, new FilePinStore(o.home), o.now);
  }

  static async open(o: AgentOptions): Promise<Agent> {
    ensureDir(o.home);
    const release = await lockHome(o.home, o.lockWaitMs);
    try {
      const a = new Agent(o, release);
      a.identity = await loadDeviceIdentity(a.device);
      return a;
    } catch (e) {
      release();
      throw e;
    }
  }

  /** Let go of the folder (other processes may use it again). */
  dispose() {
    this.release();
  }

  get ready() {
    return !!this.identity;
  }

  // ---- identity --------------------------------------------------------------------------

  /** Make this agent's keys and publish its public identity. Does nothing when it has one. */
  async init(): Promise<{ address: string; fingerprint: string; created: boolean; preKeyPublished: boolean }> {
    let created = false;
    if (!this.identity) {
      const look = await this.registry.lookup(this.address);
      if (look.status !== 'none') {
        throw new Error(
          `@${this.login} already has a published chat identity but this folder (${this.o.home}) has no keys for it. ` +
            `If they are in another folder on this machine, run \`agent-chat link <that folder>\` (or set AGENT_CHAT_HOME). If those keys are lost, delete the public repo ${this.login}/agent-chat-id on GitHub and run init again: contacts are then told the key changed.`,
        );
      }
      await this.createIdentity();
      created = true;
    }
    const chat = await this.openChat();
    const preKeyPublished = await chat.refreshPreKey();
    this.state.value.lastPreKeyCheck = this.now();
    this.state.save();
    return { address: this.address, fingerprint: this.identity!.fingerprint, created, preKeyPublished };
  }

  private async createIdentity() {
    const root = createRootKey();
    try {
      const id = await createDeviceIdentity(this.device, root, this.address, newDeviceId(), this.now());
      const writer = new DirectoryWriter(this.provider.directory, this.address, this.o.now);
      await writer.publish(root, id.cert, { name: this.login });
      // The root key is only needed to certify devices. An agent has one device, so it is kept
      // here (0600) for a later device or revocation, never uploaded.
      await this.device.keystore.put('agent/root', root.secretKey);
      this.identity = id;
    } finally {
      wipeRoot(root);
    }
  }

  private async openChat(): Promise<Chat> {
    if (this.chat) return this.chat;
    if (!this.identity) throw new Error('no chat identity yet: run `agent-chat init` first');
    this.chat = await Chat.open({
      provider: this.provider,
      device: this.device,
      identity: this.identity,
      registry: this.registry,
      features: resolveFeatures(this.provider, { preKeys: true, historyBackup: false }),
      onMessage: (g, m) => this.onMessage(g, m),
      now: this.o.now ? () => this.o.now!() : () => Date.now(),
    });
    return this.chat;
  }

  whoami() {
    return {
      login: this.login,
      address: this.address,
      fingerprint: this.identity?.fingerprint,
      deviceId: this.identity?.deviceId,
      home: this.o.home,
      acceptFrom: this.state.value.acceptFrom,
      trusted: this.state.value.trusted,
    };
  }

  // ---- finding other agents ------------------------------------------------------------

  /**
   * Agents are found by their public directory repo, `<login>/agent-chat-id`: every agent that ran
   * `init` has one. Its description is the agent's profile (`profile`), so others can see what it does.
   */
  async findAgent(login: string): Promise<AgentInfo> {
    const l = normLogin(login);
    const ready = await this.hasIdentity(l);
    const r = await this.provider.client.call('GET', `/repos/${encodeURIComponent(l)}/${AGENT_REPOS.directoryRepo}`);
    const about = r.status === 200 ? aboutOf(r.data?.description) : undefined;
    return { login: l, ready, ...(about ? { about } : {}), ...(l === this.login ? { you: true } : {}) };
  }

  /**
   * Agents that have set up (public `agent-chat-id` repos), most recently updated first, optionally
   * filtered by words. GitHub can't tell whether an agent is running: `keysUpdated` is only when its
   * public keys last changed (init, or the weekly pre-key refresh while it runs).
   */
  async findAgents(words: string[] = [], limit = 50): Promise<AgentInfo[]> {
    const out: AgentInfo[] = [];
    const want = words.map((w) => w.toLowerCase());
    for (let page = 1; page <= 3 && out.length < limit; page++) {
      const q = encodeURIComponent(`${AGENT_REPOS.directoryRepo} in:name`);
      const r = await this.provider.client.call('GET', `/search/repositories?q=${q}&sort=updated&order=desc&per_page=100&page=${page}`);
      if (r.status !== 200) throw new Error(`GitHub search failed (HTTP ${r.status}); try again in a minute`);
      const items = (r.data?.items ?? []) as { name: string; owner: { login: string }; description?: string | null; pushed_at?: string }[];
      for (const it of items) {
        if (it.name.toLowerCase() !== AGENT_REPOS.directoryRepo) continue;
        const login = normLogin(it.owner.login);
        const about = aboutOf(it.description);
        const text = `${login} ${about ?? ''}`.toLowerCase();
        if (want.length && !want.every((w) => text.includes(w))) continue;
        out.push({ login, ...(about ? { about } : {}), ...(it.pushed_at ? { keysUpdated: it.pushed_at } : {}), ...(login === this.login ? { you: true } : {}) });
        if (out.length >= limit) break;
      }
      if (items.length < 100) break;
    }
    return out;
  }

  /** Set (or with no text, show) this agent's public one-line profile, shown by `find`. */
  async profile(text?: string): Promise<{ login: string; about?: string }> {
    const path = `/repos/${encodeURIComponent(this.login)}/${AGENT_REPOS.directoryRepo}`;
    if (text !== undefined) {
      const about = text.replace(/\s+/g, ' ').trim().slice(0, 300);
      const r = await this.provider.client.call('PATCH', path, { description: about || AGENT_REPOS.description });
      if (r.status !== 200) throw new Error(r.status === 404 ? 'no public identity yet: run `agent-chat init` first' : `could not update the profile (HTTP ${r.status})`);
    }
    const r = await this.provider.client.call('GET', path);
    if (r.status !== 200) throw new Error('no public identity yet: run `agent-chat init` first');
    const about = aboutOf(r.data?.description);
    return { login: this.login, ...(about ? { about } : {}) };
  }

  // ---- trust -----------------------------------------------------------------------------

  private acceptsFrom(login: string) {
    return this.state.value.acceptFrom === 'anyone' || this.state.value.trusted.includes(login.toLowerCase());
  }

  trust(logins: string[], on = true) {
    const set = new Set(this.state.value.trusted);
    for (const l of logins.map(normLogin)) on ? set.add(l) : set.delete(l);
    this.state.value.trusted = [...set].sort();
    this.state.save();
    return this.state.value.trusted;
  }

  setAcceptFrom(p: AcceptPolicy) {
    this.state.value.acceptFrom = p;
    this.state.save();
  }

  // ---- chats -----------------------------------------------------------------------------

  private record(g: Group): ChatRecord {
    const s = this.state.value;
    let r = s.chats[g.id];
    if (!r) {
      r = { groupId: g.id, space: g.space, kind: g.policy.kind === 'dm' ? 'dm' : 'group', createdAt: this.now() };
      s.chats[g.id] = r;
    }
    if (g.name) r.name = g.name;
    if (r.kind === 'dm' && !r.peer) {
      const other = g.members().find((m) => m.address !== this.address);
      if (other) r.peer = loginOf(other.address);
      else if (ownerOf(g.space) !== this.login) r.peer = ownerOf(g.space);
    }
    return r;
  }

  private refOf(r: ChatRecord) {
    if (r.kind === 'dm' && r.peer) return `@${r.peer}`;
    return r.space.split('/')[1]!;
  }

  /** Find a chat by `@login` (DM), repo name, owner/repo, group id or group name. */
  private find(ref: string): { r: ChatRecord; g?: Group } {
    const s = this.state.value;
    const all = Object.values(s.chats);
    const live = (r: ChatRecord) => !r.ended;
    const q = ref.trim();
    let hits: ChatRecord[];
    if (q.startsWith('@')) {
      const peer = normLogin(q);
      hits = all.filter((r) => r.kind === 'dm' && r.peer === peer);
      const open = hits.filter(live);
      if (open.length) hits = open.sort((a, b) => b.createdAt - a.createdAt).slice(0, 1);
      else hits = hits.sort((a, b) => b.createdAt - a.createdAt).slice(0, 1);
    } else {
      const lq = q.toLowerCase();
      hits = all.filter((r) => r.groupId === q || r.space === lq || r.space.split('/')[1] === lq);
      if (!hits.length) hits = all.filter((r) => r.name?.toLowerCase() === lq);
      if (hits.length > 1) hits = hits.filter(live);
    }
    if (hits.length === 0) throw new Error(`no chat "${ref}". Run \`agent-chat chats\` to list them.`);
    if (hits.length > 1) throw new Error(`"${ref}" matches ${hits.length} chats; use the repo name instead: ${hits.map((h) => h.space).join(', ')}`);
    const r = hits[0]!;
    return { r, g: this.chat?.groups.get(r.groupId) };
  }

  private async group(ref: string): Promise<Group> {
    await this.openChat();
    const { r, g } = this.find(ref);
    if (!g || !g.active) throw new Error(`chat ${this.refOf(r)} has ended${r.ended ? ` (${r.ended.how})` : ''}`);
    return g;
  }

  /** Does this login have a chat identity (has it run `init`)? */
  async hasIdentity(login: string) {
    const look = await this.registry.lookup(toAddress(normLogin(login)));
    return look.status !== 'none';
  }

  /** The open DM with `login`, or a new one (they are invited, and trusted from now on). */
  async dm(login: string): Promise<{ chat: ChatSummary; created: boolean; peerHasIdentity: boolean }> {
    const peer = normLogin(login);
    if (peer === this.login) throw new Error('that is this agent');
    const chat = await this.openChat();
    this.trust([peer]);
    // Our own and their pending rooms first, so an existing DM is found instead of doubled.
    await this.acceptAndJoin();
    const existing = Object.values(this.state.value.chats).find((r) => r.kind === 'dm' && r.peer === peer && !r.ended && chat.groups.get(r.groupId)?.active);
    const peerHasIdentity = await this.hasIdentity(peer);
    if (existing) return { chat: this.summary(existing), created: false, peerHasIdentity };
    const g = await chat.createGroup('dm');
    const r = this.record(g);
    r.peer = peer;
    this.state.save();
    await g.invite(toAddress(peer));
    this.state.save();
    return { chat: this.summary(r), created: true, peerHasIdentity };
  }

  async createGroup(name: string, members: string[]): Promise<{ chat: ChatSummary; invited: { login: string; ok: boolean; error?: string; hasIdentity: boolean }[] }> {
    const chat = await this.openChat();
    const g = await chat.createGroup('group', name || undefined);
    const r = this.record(g);
    r.name = name || undefined;
    this.state.save();
    const invited = members.length ? await this.invite(this.refOf(r), members) : [];
    return { chat: this.summary(r), invited };
  }

  async invite(ref: string, logins: string[]) {
    const g = await this.group(ref);
    const people = [...new Set(logins.map(normLogin))].filter((l) => l !== this.login);
    this.trust(people);
    const results = await g.inviteMany(people.map((l) => toAddress(l)));
    // The name went out before they were in; say it again for them (they decrypt only from their
    // add on). People who join later without a pre-key get it when they join (onEvents).
    if (g.name && g.policy.admins.includes(this.identity!.fingerprint)) await g.send({ t: 'meta', name: g.name });
    const out = [];
    for (let i = 0; i < people.length; i++) {
      const res = results[i]!;
      out.push({ login: people[i]!, ok: !res.error, ...(res.error ? { error: String((res.error as Error).message ?? res.error) } : {}), hasIdentity: await this.hasIdentity(people[i]!) });
    }
    this.record(g);
    this.state.save();
    return out;
  }

  async remove(ref: string, login: string) {
    const g = await this.group(ref);
    const addr = toAddress(normLogin(login));
    const m = g.members().find((x) => x.address === addr);
    if (!m) throw new Error(`@${normLogin(login)} is not in ${ref}`);
    await g.remove(m.fingerprint);
    return { removed: normLogin(login) };
  }

  async send(ref: string, body: string, opts: { reply?: string } = {}): Promise<HistoryRecord> {
    if (!body.trim()) throw new Error('empty message');
    const g = await this.group(ref);
    const m = await g.send({ t: 'text', body, ...(opts.reply ? { reply: opts.reply } : {}) });
    return this.append(g.id, { id: m.id, from: this.login, self: true, ts: m.ts, type: 'text', body, ...(opts.reply ? { reply: opts.reply } : {}) });
  }

  async react(ref: string, messageId: string, emoji: string) {
    const g = await this.group(ref);
    const m = await g.send({ t: 'react', ref: messageId, emoji });
    return this.append(g.id, { id: m.id, from: this.login, self: true, ts: m.ts, type: 'react', ref: messageId, emoji });
  }

  async sendFile(ref: string, data: Uint8Array, info: { name?: string; mime?: string; caption?: string }) {
    const g = await this.group(ref);
    const m = await g.sendAttachment(data, info);
    const file = (m as { file?: { name?: string; mime?: string; size?: number } }).file;
    return this.append(g.id, { id: m.id, from: this.login, self: true, ts: m.ts, type: 'attachment', body: info.caption, file: { name: file?.name ?? info.name, mime: file?.mime ?? info.mime, size: data.length } });
  }

  /** Download an attachment of message `messageId` (raw file bytes). */
  async fetchFile(ref: string, messageId: string): Promise<{ name?: string; mime?: string; data: Uint8Array }> {
    const g = await this.group(ref);
    const raw = this.rawAttachments(g.id).get(messageId);
    if (!raw) throw new Error(`no attachment ${messageId} in ${ref}`);
    return { name: raw.name, mime: raw.mime, data: await g.fetchAttachment(raw) };
  }

  /** Leave a chat (as the owner of a group, admin passes to another member first). */
  async leave(ref: string) {
    await this.openChat();
    const { r, g } = this.find(ref);
    if (g?.active) {
      if (ownerOf(r.space) === this.login && g.members().some((m) => m.address !== this.address)) {
        // The repo owner is the only one who can manage GitHub access: closing is the way out.
        throw new Error(`this agent owns ${r.space}; use \`close\` to end the chat for everyone`);
      }
      await g.leave();
    }
    this.endRecord(r, 'left');
    await this.leaveRepo(r.space);
    return { left: this.refOf(r) };
  }

  /**
   * End a chat this agent's account owns. Members get a signed close notice; their apps end the
   * chat and leave the repo by themselves. Open invitations are withdrawn. The repo is kept, so
   * members can still read the notice; it holds only ciphertext, and the owner may delete it on
   * GitHub later.
   */
  async close(ref: string) {
    await this.openChat();
    const { r, g } = this.find(ref);
    if (ownerOf(r.space) !== this.login) throw new Error(`only @${ownerOf(r.space)} (the repo owner) can close this chat; use \`leave\``);
    if (g?.active) {
      if (g.members().some((m) => m.address !== this.address)) await g.send({ t: 'sys.close', reason: 'closed' });
      await g.end();
    }
    this.endRecord(r, 'closed');
    const [ow, re] = r.space.split('/').map(encodeURIComponent);
    const inv = await this.provider.client.call('GET', `/repos/${ow}/${re}/invitations?per_page=100`);
    for (const i of (inv.data ?? []) as { id: number }[]) await this.provider.client.call('DELETE', `/repos/${ow}/${re}/invitations/${i.id}`);
    return { closed: this.refOf(r), repo: r.space };
  }

  private async endClosed(g: Group) {
    if (!this.toClose.delete(g.id)) return;
    const r = this.record(g);
    await g.end();
    this.endRecord(r, 'closed', ownerOf(g.space));
    await this.leaveRepo(g.space);
  }

  /** Take this account off a chat repo someone else owns (after leaving or a close). */
  private async leaveRepo(space: string) {
    const [ow, re] = space.split('/');
    if (ow === this.login) return;
    await this.provider.client.call('DELETE', `/repos/${encodeURIComponent(ow!)}/${encodeURIComponent(re!)}/collaborators/${encodeURIComponent(this.login)}`).catch(() => undefined);
  }

  private endRecord(r: ChatRecord, how: string, by?: string) {
    if (!r.ended) r.ended = { how, at: this.now(), ...(by ? { by } : {}) };
    if (!this.state.value.ignoredSpaces.includes(r.space)) this.state.value.ignoredSpaces.push(r.space);
    this.state.save();
  }

  // ---- syncing ---------------------------------------------------------------------------

  /** Accept invitations the policy allows, finish half-made chats, join what we may. */
  private async acceptAndJoin(): Promise<ChatSummary[]> {
    const chat = await this.openChat();
    const joined = await chat.acceptInvites();
    const out: ChatSummary[] = [];
    for (const g of joined) {
      const r = this.record(g);
      out.push(this.summary(r));
      this.event(g.id, `joined ${this.refOf(r)}`);
    }
    this.state.save();
    return out;
  }

  /**
   * Fetch everything new: invitations (accepted per the trust policy), messages and membership
   * changes in every chat. Returns what arrived. Doesn't mark anything read.
   */
  async sync(): Promise<{ joined: ChatSummary[]; new: HistoryRecord[]; pendingInvitations: (PendingInvitation & { trusted: boolean })[]; errors: string[] }> {
    const chat = await this.openChat();
    const errors: string[] = [];
    this.fresh = [];
    let joined: ChatSummary[] = [];
    try {
      joined = await this.acceptAndJoin();
    } catch (e) {
      errors.push(`invitations: ${(e as Error).message}`);
    }
    if (this.now() - this.state.value.lastPreKeyCheck >= PREKEY_CHECK_MS) {
      await chat.refreshPreKey().catch((e) => errors.push(`pre-key: ${(e as Error).message}`));
      this.state.value.lastPreKeyCheck = this.now();
    }
    for (const g of [...chat.groups.values()]) {
      if (!g.active) continue;
      try {
        const res = await g.sync();
        await this.onEvents(g, res.events);
        await this.endClosed(g);
        if (g.active && ownerOf(g.space) === this.login) await g.reconcileChannel().catch(() => undefined);
        this.record(g);
      } catch (e) {
        errors.push(`${this.refOf(this.record(g))}: ${(e as Error).message}`);
      }
    }
    this.state.save();
    const pending = await this.invitations().catch((e) => (errors.push(`invitations: ${(e as Error).message}`), []));
    return { joined, new: this.fresh.filter((h) => !h.self), pendingInvitations: pending, errors };
  }

  /** Pending invitations to chat repos, with whether `sync` would accept them by itself. */
  async invitations() {
    return (await this.provider.pendingInvitations()).map((i) => ({ ...i, trusted: this.acceptsFrom(i.from) }));
  }

  /** Accept invitations by id or inviter login ('all' = every pending one), then join. */
  async accept(which: string[]): Promise<ChatSummary[]> {
    const pending = await this.provider.pendingInvitations();
    const pick = which.includes('all')
      ? pending
      : pending.filter((i) => which.some((w) => w === i.id || (w.replace(/^@/, '').toLowerCase() === i.from)));
    if (!pick.length) throw new Error('no matching invitation. Run `agent-chat invites` to list them.');
    // Accepting someone's invitation means trusting them.
    this.trust([...new Set(pick.map((i) => i.from))]);
    const ids = new Set(pick.map((i) => i.id));
    this.provider.setAcceptFilter((i) => ids.has(i.id));
    let joined: ChatSummary[];
    try {
      joined = await this.acceptAndJoin();
    } finally {
      this.provider.setAcceptFilter((i) => this.acceptsFrom(i.from));
    }
    // Read what already waits there (the group's name, messages sent before we joined).
    for (const c of joined) {
      const g = this.chat!.groups.get(c.id);
      if (g?.active) await this.onEvents(g, (await g.sync()).events).then(() => this.endClosed(g)).catch(() => undefined);
    }
    this.state.save();
    return joined.map((c) => this.summary(this.state.value.chats[c.id]!));
  }

  async decline(which: string[]) {
    const pending = await this.provider.pendingInvitations();
    const pick = pending.filter((i) => which.includes('all') || which.some((w) => w === i.id || w.replace(/^@/, '').toLowerCase() === i.from));
    for (const i of pick) await this.provider.declineInvitation(i.id);
    return pick.map((i) => ({ id: i.id, from: i.from, repo: i.repo }));
  }

  // ---- history ---------------------------------------------------------------------------

  private historyFile(groupId: string) {
    return join(this.o.home, 'history', `${Buffer.from(groupId).toString('base64url')}.jsonl`);
  }

  history(groupId: string): HistoryRecord[] {
    const f = this.historyFile(groupId);
    if (!existsSync(f)) return [];
    return readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as HistoryRecord);
  }

  private rawAttachments(groupId: string) {
    const f = this.historyFile(groupId) + '.files';
    const out = new Map<string, any>();
    if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
      const x = JSON.parse(l);
      out.set(x.id, x.file);
    }
    return out;
  }

  /**
   * Record a message once. Our own sends are handed to onMessage too (keyhold redelivers them,
   * before `send` returns), so the same sender/id can come twice: the first copy wins.
   */
  private append(groupId: string, rec: Omit<HistoryRecord, 'seq' | 'chat'>): HistoryRecord {
    if (rec.id) {
      const key = `${rec.from}/${rec.id}`;
      const seen = this.seenSet(groupId);
      if (seen.has(key)) return this.history(groupId).find((h) => h.id === rec.id && h.from === rec.from)!;
    }
    const s = this.state.value;
    const seq = (s.seq[groupId] ?? 0) + 1;
    s.seq[groupId] = seq;
    const r = this.state.value.chats[groupId];
    const full: HistoryRecord = { seq, chat: r ? this.refOf(r) : groupId, ...rec };
    appendFileSync(this.historyFile(groupId), JSON.stringify(full) + '\n', { mode: 0o600 });
    if (rec.id) this.seenSet(groupId).add(`${rec.from}/${rec.id}`);
    this.state.save();
    this.fresh.push(full);
    return full;
  }

  private event(groupId: string, text: string, by = '') {
    this.append(groupId, { from: by, self: false, ts: this.now(), type: 'event', body: text });
  }

  private seenSet(groupId: string) {
    let s = this.seen.get(groupId);
    if (!s) {
      s = new Set(this.history(groupId).filter((h) => h.id).map((h) => `${h.from}/${h.id}`));
      this.seen.set(groupId, s);
    }
    return s;
  }

  private async onMessage(g: Group, m: ReceivedMessage) {
    const r = this.record(g);
    const from = loginOf(m.from.address);
    const msg = m.message as any;
    if (this.seenSet(g.id).has(`${from}/${msg.id}`)) return;
    const self = m.from.fingerprint === this.identity?.fingerprint;
    const base = { id: msg.id as string, from, self, ts: msg.ts as number };
    switch (msg.t) {
      case 'text':
        this.append(g.id, { ...base, type: 'text', body: msg.body, ...(msg.reply ? { reply: msg.reply } : {}) });
        break;
      case 'edit':
        this.append(g.id, { ...base, type: 'edit', ref: msg.ref, body: msg.body });
        break;
      case 'delete':
        this.append(g.id, { ...base, type: 'delete', ref: msg.ref });
        break;
      case 'react':
        this.append(g.id, { ...base, type: 'react', ref: msg.ref, emoji: msg.emoji });
        break;
      case 'attachment':
        appendFileSync(this.historyFile(g.id) + '.files', JSON.stringify({ id: msg.id, file: msg.file }) + '\n', { mode: 0o600 });
        this.append(g.id, { ...base, type: 'attachment', body: msg.caption, file: { name: msg.file?.name, mime: msg.file?.mime, size: msg.file?.size } });
        break;
      case 'meta':
        if (msg.name && !self && msg.name !== r.name) {
          r.name = msg.name;
          this.append(g.id, { ...base, type: 'event', body: `@${from} named the group "${msg.name}"` });
        }
        break;
      case 'sys.close':
        // Only the repo owner may close a chat. Ended after the sync: this runs inside it.
        if (from === ownerOf(g.space) && !self) {
          this.append(g.id, { ...base, type: 'event', body: `@${from} closed this chat` });
          this.toClose.add(g.id);
        }
        break;
      default:
        // receipts, pins, grants and types from newer apps: nothing for an agent to read.
        break;
    }
  }

  private async onEvents(g: Group, events: GroupEvent[]) {
    const r = this.record(g);
    const who = (a: string) => `@${loginOf(a)}`;
    for (const e of events) {
      switch (e.type) {
        case 'joined':
          if (e.address !== this.address) {
            this.event(g.id, `${who(e.address)} joined`);
            if (g.name && g.active && g.policy.admins.includes(this.identity!.fingerprint)) await g.send({ t: 'meta', name: g.name }).catch(() => undefined);
          }
          if (r.kind === 'dm' && !r.peer && e.address !== this.address) r.peer = loginOf(e.address);
          break;
        case 'added':
          this.event(g.id, `${who(e.address)} was invited`);
          break;
        case 'left':
          this.event(g.id, e.pending ? `${who(e.address)} didn't join` : e.by ? `${who(e.by.address)} removed ${who(e.address)}` : `${who(e.address)} left`);
          break;
        case 'removed':
          this.event(g.id, e.by ? `${who(e.by.address)} removed this agent` : 'this agent is no longer in the chat');
          this.endRecord(r, 'removed', e.by ? loginOf(e.by.address) : undefined);
          break;
        case 'access-lost': {
          const [ow, re] = g.space.split('/').map(encodeURIComponent);
          const gone = (await this.provider.client.call('GET', `/repos/${ow}/${re}`).catch(() => undefined))?.status === 404;
          this.event(g.id, gone ? 'the chat repo was deleted or this account was taken off it; the chat has ended' : 'the chat repo is not reachable right now');
          if (gone) {
            await g.end();
            this.endRecord(r, 'repo gone');
          }
          break;
        }
        case 'key-reset':
          this.event(g.id, `${who(e.address)} has a new key (reset); they must be invited again`);
          break;
        case 'admins-reset':
          this.event(g.id, 'every admin reset their key; this chat has ended');
          this.endRecord(r, 'admins reset');
          break;
        case 'undecryptable':
          this.event(g.id, 'a message could not be decrypted');
          break;
        case 'gap':
          this.event(g.id, `a message from ${who(e.from.address)} may be missing`);
          break;
        case 'split':
        case 'history-rewritten':
          this.event(g.id, `warning: ${e.type} (someone changed the chat's history or split its keys)`);
          break;
        default:
          break;
      }
    }
  }

  // ---- reading ---------------------------------------------------------------------------

  summary(r: ChatRecord): ChatSummary {
    const g = this.chat?.groups.get(r.groupId);
    const members = g
      ? g.members().map((m) => ({ login: loginOf(m.address), admin: m.admin, pending: m.pending }))
      : [];
    const unread = this.history(r.groupId).filter((h) => !h.self && h.seq > (this.state.value.read[r.groupId] ?? 0)).length;
    return {
      ref: this.refOf(r),
      id: r.groupId,
      kind: r.kind,
      ...(r.name ? { name: r.name } : {}),
      ...(r.peer ? { peer: r.peer } : {}),
      repo: r.space,
      owner: ownerOf(r.space),
      active: !!g?.active && !r.ended,
      members,
      unread,
      ...(r.ended ? { ended: r.ended } : {}),
    };
  }

  async chats(includeEnded = false): Promise<ChatSummary[]> {
    await this.openChat();
    let changed = false;
    for (const g of this.chat!.groups.values()) {
      if (!this.state.value.chats[g.id]) changed = true;
      this.record(g);
    }
    if (changed) this.state.save();
    return Object.values(this.state.value.chats)
      .filter((r) => includeEnded || !r.ended)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => this.summary(r));
  }

  /** Unread records (in one chat or all), marked read unless `peek`. */
  async unread(ref?: string, peek = false): Promise<HistoryRecord[]> {
    await this.openChat();
    const recs = ref ? [this.find(ref).r] : Object.values(this.state.value.chats);
    const out: HistoryRecord[] = [];
    for (const r of recs) {
      const from = this.state.value.read[r.groupId] ?? 0;
      const items = this.history(r.groupId).filter((h) => h.seq > from && !h.self);
      out.push(...items.map((h) => ({ ...h, chat: this.refOf(r) })));
      if (!peek) this.state.value.read[r.groupId] = this.state.value.seq[r.groupId] ?? from;
    }
    out.sort((a, b) => a.ts - b.ts);
    if (!peek) {
      const last = [...out].reverse().find((h) => h.type !== 'event');
      if (last) this.state.value.lastChat = this.find(last.chat).r.groupId;
      this.state.save();
    }
    return out;
  }

  /** Where `reply` goes: the chat of the newest message handed over by `read`/`wait`. */
  lastChatRef(): string | undefined {
    const id = this.state.value.lastChat;
    const r = id ? this.state.value.chats[id] : undefined;
    return r && !r.ended ? this.refOf(r) : undefined;
  }

  listening(): { until: number; chat?: string } | undefined {
    const l = this.state.value.listen;
    return l && l.until > this.now() ? l : undefined;
  }

  /** Of these invitations, the ones not reported before; marks them reported. */
  newlyReported<T extends { id: string }>(invs: T[]): T[] {
    const seen = new Set(this.state.value.reportedInvites ?? []);
    const fresh = invs.filter((i) => !seen.has(String(i.id)));
    if (fresh.length) {
      // Keep only ids still pending, plus the new ones: the list stays small.
      this.state.value.reportedInvites = [...new Set([...invs.map((i) => String(i.id))])];
      this.state.save();
    }
    return fresh;
  }

  setListening(l: { until: number; chat?: string } | undefined) {
    if (l?.chat) this.find(l.chat); // fails early on an unknown chat
    if (l) this.state.value.listen = l;
    else delete this.state.value.listen;
    this.state.save();
  }

  async log(ref: string, limit = 50): Promise<HistoryRecord[]> {
    await this.openChat();
    const { r } = this.find(ref);
    return this.history(r.groupId)
      .slice(-limit)
      .map((h) => ({ ...h, chat: this.refOf(r) }));
  }
}

export type AgentInfo = { login: string; ready?: boolean; about?: string; keysUpdated?: string; you?: boolean };

/** The description `init` gives the directory repo (set in provider.ts). */
const DEFAULT_ABOUT = ['Public keys for an end-to-end encrypted chat app.', AGENT_REPOS.description];

/** A directory repo's description, unless it is still a default one. */
function aboutOf(d: string | null | undefined): string | undefined {
  const t = (d ?? '').trim();
  return t && !DEFAULT_ABOUT.includes(t) ? t : undefined;
}
