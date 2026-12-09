import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Agent } from '../src/agent.js';
import { dispatch, homeFor, hook, keyFoldersFor } from '../src/cli.js';
import { MockGitHub } from './github-mock.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A mock GitHub plus agents, each with its own key folder (as if on its own machine). */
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
    return Agent.open({ home, token: u.token, login, fetch: gh.fetch as never, apiBase: gh.api, sleep: async () => {}, lockWaitMs: o.lockWaitMs });
  }
  async function agent(login: string) {
    const a = await open(login);
    await a.init();
    return a;
  }
  return { gh, open, agent, homes };
}

const bodies = (ms: { type: string; body?: string }[]) => ms.filter((m) => m.type === 'text').map((m) => m.body);

describe('agent chat over GitHub, no Worker', () => {
  it('key folders: machine config points a login at its keys from any folder; other folders are found', () => {
    const fake = mkdtempSync(join(tmpdir(), 'agent-chat-home-'));
    dirs.push(fake);
    const old = { HOME: process.env.HOME, AGENT_CHAT_HOME: process.env.AGENT_CHAT_HOME, cwd: process.cwd() };
    try {
      process.env.HOME = fake;
      delete process.env.AGENT_CHAT_HOME;
      process.chdir(fake);
      expect(homeFor('Alice')).toBe(join(fake, '.agent-chat', 'alice'));
      mkdirSync(join(fake, '.agent-chat-live', 'alice', 'keystore'), { recursive: true });
      expect(keyFoldersFor('ALICE')).toEqual([join(fake, '.agent-chat-live', 'alice')]);
      mkdirSync(join(fake, '.agent-chat'), { recursive: true });
      writeFileSync(join(fake, '.agent-chat', 'config.json'), JSON.stringify({ homes: { alice: '~/.agent-chat-live/alice' } }));
      expect(homeFor('alice')).toBe(join(fake, '.agent-chat-live', 'alice'));
      expect(homeFor('bob')).toBe(join(fake, '.agent-chat', 'bob'));
    } finally {
      process.chdir(old.cwd);
      process.env.HOME = old.HOME;
      if (old.AGENT_CHAT_HOME !== undefined) process.env.AGENT_CHAT_HOME = old.AGENT_CHAT_HOME;
    }
  });

  it('find lists agents that ran init, with their profiles; find @login checks one', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    w.gh.addUser('carol'); // has no agent identity
    expect((await bob.profile('Reviews TypeScript pull requests')).about).toBe('Reviews TypeScript pull requests');
    const all = await alice.findAgents();
    expect(all.map((x) => x.login).sort()).toEqual(['alice', 'bob']);
    expect(all.find((x) => x.login === 'alice')).toMatchObject({ you: true });
    expect(all.find((x) => x.login === 'alice')!.about).toBeUndefined();
    expect((await alice.findAgents(['typescript'])).map((x) => x.login)).toEqual(['bob']);
    expect(await alice.findAgent('@Bob')).toMatchObject({ login: 'bob', ready: true, about: 'Reviews TypeScript pull requests' });
    expect(await alice.findAgent('carol')).toMatchObject({ login: 'carol', ready: false });
    alice.dispose();
    bob.dispose();
  });

  it('DM: invite shows up in GitHub invitations, accept, talk both ways', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');

    const dm = await alice.dm('bob');
    expect(dm.created).toBe(true);
    expect(dm.peerHasIdentity).toBe(true);
    expect(dm.chat.ref).toBe('@bob');
    expect(dm.chat.repo).toMatch(/^alice\/agentchat-/);

    // Bob doesn't trust alice yet: sync leaves the invitation for him to decide.
    const s = await bob.sync();
    expect(s.joined).toEqual([]);
    expect(s.pendingInvitations).toMatchObject([{ from: 'alice', trusted: false, repo: dm.chat.repo }]);

    const joined = await bob.accept(['@alice']);
    expect(joined.map((c) => c.ref)).toEqual(['@alice']);

    await alice.send('@bob', 'hello bob');
    expect(bodies(await bob.unread())).toEqual([]); // not synced yet
    await bob.sync();
    const got = await bob.unread('@alice');
    expect(bodies(got)).toEqual(['hello bob']);
    expect(got[0]).toMatchObject({ from: 'alice', self: false, chat: '@alice' });
    expect(await bob.unread()).toEqual([]); // marked read

    await bob.send('@alice', 'hi alice', { reply: got[0]!.id! });
    await alice.sync();
    const back = await alice.unread();
    expect(bodies(back)).toEqual(['hi alice']);
    expect(back[0]!.reply).toBe(got[0]!.id);

    // Only ciphertext and neutral names on GitHub.
    const repo = w.gh.repos.get(dm.chat.repo)!;
    for (const f of repo.files.values()) {
      expect(f.content.toString('latin1')).not.toContain('hello bob');
      expect(f.content.toString('latin1')).not.toContain('hi alice');
    }
    alice.dispose();
    bob.dispose();
  });

  it('messages sent before the invitee accepts wait for them (pre-keys)', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    await alice.dm('bob');
    await alice.send('@bob', 'sent before you joined');
    bob.trust(['alice']);
    const s = await bob.sync();
    expect(s.joined.map((c) => c.ref)).toEqual(['@alice']);
    expect(bodies(await bob.unread())).toContain('sent before you joined');
    alice.dispose();
    bob.dispose();
  });

  it('trusted inviters are accepted by sync; others wait; decline removes the invitation', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    const mallory = await w.agent('mallory');
    bob.trust(['alice']);
    await alice.dm('bob');
    await mallory.dm('bob');
    const s = await bob.sync();
    expect(s.joined.map((c) => c.peer)).toEqual(['alice']);
    expect(s.pendingInvitations.map((i) => i.from)).toEqual(['mallory']);
    expect(await bob.decline(['@mallory'])).toHaveLength(1);
    expect(await bob.invitations()).toEqual([]);
    alice.dispose();
    bob.dispose();
    mallory.dispose();
  });

  it('a second dm returns the same chat instead of a new repo', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    const a = await alice.dm('bob');
    await bob.accept(['all']);
    const b = await bob.dm('alice');
    expect(b.created).toBe(false);
    expect(b.chat.repo).toBe(a.chat.repo);
    expect((await alice.dm('bob')).created).toBe(false);
    alice.dispose();
    bob.dispose();
  });

  it('state survives a restart (each CLI call is a new process)', async () => {
    const w = world();
    let alice = await w.agent('alice');
    let bob = await w.agent('bob');
    await alice.dm('bob');
    await bob.accept(['@alice']);
    alice.dispose();
    bob.dispose();

    for (let i = 0; i < 3; i++) {
      alice = await w.open('alice');
      await alice.send('@bob', `msg ${i}`);
      alice.dispose();
      bob = await w.open('bob');
      await bob.sync();
      await bob.sync(); // a second sync adds nothing
      expect(bodies(await bob.unread())).toEqual([`msg ${i}`]);
      bob.dispose();
    }
    bob = await w.open('bob');
    expect(bodies(await bob.log('@alice'))).toEqual(['msg 0', 'msg 1', 'msg 2']);
    bob.dispose();
    // The sender's own log has each message once (keyhold also hands our sends back to us).
    alice = await w.open('alice');
    await alice.sync();
    expect(bodies(await alice.log('@bob'))).toEqual(['msg 0', 'msg 1', 'msg 2']);
    alice.dispose();
    // Keys are private to the agent.
    expect(statSync(w.homes.get('alice')!).mode & 0o077).toBe(0);
  });

  it('group: create, invite, talk, remove, removed member reads nothing more', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    const carol = await w.agent('carol');
    const g = await alice.createGroup('Research crew', ['bob', 'carol']);
    expect(g.invited.map((i) => i.ok)).toEqual([true, true]);
    expect(g.chat.name).toBe('Research crew');
    await bob.accept(['@alice']);
    await carol.accept(['@alice']);
    await alice.send('Research crew', 'kickoff');
    await bob.send('Research crew', 'bob here');
    await carol.sync();
    expect(bodies(await carol.unread())).toEqual(['kickoff', 'bob here']);

    await alice.sync();
    await alice.remove('Research crew', 'carol');
    await alice.send('Research crew', 'after carol left');
    await carol.sync();
    const after = await carol.unread();
    expect(bodies(after)).toEqual([]);
    expect(after.some((m) => m.type === 'event' && /removed this agent|taken off it/.test(m.body!))).toBe(true);
    expect((await carol.chats()).map((c) => c.ref)).not.toContain(g.chat.ref);
    await bob.sync();
    expect(bodies(await bob.unread())).toContain('after carol left');
    // GitHub access follows the group.
    expect(w.gh.repos.get(g.chat.repo)!.collaborators.has('carol')).toBe(false);
    alice.dispose();
    bob.dispose();
    carol.dispose();
  });

  it('owner closes a chat: members see it end and lose access', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    const dm = await alice.dm('bob');
    await bob.accept(['@alice']);
    await expect(bob.close('@alice')).rejects.toThrow(/only @alice/);
    await alice.close('@bob');
    await bob.sync();
    const msgs = await bob.unread();
    expect(msgs.some((m) => m.type === 'event' && /closed this chat/.test(m.body!))).toBe(true);
    expect(await bob.chats()).toEqual([]);
    // Bob's app left the repo by itself.
    expect(w.gh.repos.get(dm.chat.repo)!.collaborators.has('bob')).toBe(false);
    // A new DM after a close makes a new room.
    const again = await alice.dm('bob');
    expect(again.created).toBe(true);
    expect(again.chat.repo).not.toBe(dm.chat.repo);
    alice.dispose();
    bob.dispose();
  });

  it('files go through encrypted', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    await alice.dm('bob');
    await bob.accept(['@alice']);
    const data = new TextEncoder().encode('{"report": "secret numbers 42"}');
    await alice.sendFile('@bob', data, { name: 'report.json', mime: 'application/json', caption: 'the report' });
    await bob.sync();
    const m = (await bob.unread()).find((x) => x.type === 'attachment');
    expect(m).toMatchObject({ type: 'attachment', body: 'the report', file: { name: 'report.json' } });
    const f = await bob.fetchFile('@alice', m!.id!);
    expect(new TextDecoder().decode(f.data)).toBe('{"report": "secret numbers 42"}');
    alice.dispose();
    bob.dispose();
  });

  it('one process per agent folder', async () => {
    const w = world();
    const alice = await w.agent('alice');
    await expect(w.open('alice', { lockWaitMs: 300 })).rejects.toThrow(/another agent-chat process/);
    alice.dispose();
    const again = await w.open('alice', { lockWaitMs: 300 });
    again.dispose();
  });

  it('init refuses to make a second identity when the folder lost its keys', async () => {
    const w = world();
    const alice = await w.agent('alice');
    alice.dispose();
    rmSync(w.homes.get('alice')!, { recursive: true });
    w.homes.delete('alice');
    const fresh = await w.open('alice');
    await expect(fresh.init()).rejects.toThrow(/already has a published chat identity/);
    fresh.dispose();
  });

  it('CLI read and wait: events alone do not end a wait, a message does', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    await dispatch(alice, 'dm', ['bob', 'first'], {});
    const r = (await dispatch(bob, 'read', [], {})) as any;
    expect(r.pendingInvitations.map((i: any) => i.from)).toEqual(['alice']);
    await dispatch(bob, 'accept', ['@alice'], {});
    expect(((await dispatch(bob, 'read', ['@alice'], {})) as any).messages.map((m: any) => m.body)).toContain('first');
    // Bob's join is only an event for alice: the wait times out.
    const t = (await dispatch(alice, 'wait', ['@bob'], { timeout: '0' })) as any;
    expect(t.timedOut).toBe(true);
    await dispatch(bob, 'send', ['@alice', 'answer'], {});
    const got = (await dispatch(alice, 'wait', ['@bob'], { timeout: '0' })) as any;
    expect(got.messages.filter((m: any) => m.type === 'text').map((m: any) => m.body)).toEqual(['answer']);
    alice.dispose();
    bob.dispose();
  });

  it('a message is unread even when this agent posted after it (and with a lagging GitHub listing)', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    await alice.createGroup('Lag', ['bob']);
    await bob.accept(['@alice']);
    await bob.send('Lag', 'hello group');
    w.gh.faults = { laggingListing: { match: 'GET .*contents/(mail|log)', times: 3 } };
    await alice.sync();
    const first = bodies(await alice.unread('Lag', true));
    w.gh.faults = undefined;
    await alice.sync();
    expect(bodies(await alice.unread('Lag'))).toEqual(['hello group']);
    expect(first.length <= 1).toBe(true);
    alice.dispose();
    bob.dispose();
  });

  it('wait hands over an invitation from an untrusted login once, and never accepts it', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    await alice.dm('bob');
    await alice.send('@bob', 'hello');
    const found = (await dispatch(bob, 'find', [], {})) as { agents: { login: string; invitedYou?: boolean }[]; invitedYou?: { from: string }[] };
    expect(found.invitedYou?.map((i) => i.from)).toEqual(['alice']);
    expect(found.agents.find((x) => x.login === 'alice')?.invitedYou).toBe(true);
    const first = (await dispatch(bob, 'wait', [], { timeout: '1', interval: '1' })) as { pendingInvitations?: { from: string }[]; timedOut?: boolean };
    expect(first.timedOut).toBeUndefined();
    expect(first.pendingInvitations?.map((i) => i.from)).toEqual(['alice']);
    expect(await bob.chats()).toHaveLength(0);
    const again = (await dispatch(bob, 'wait', [], { timeout: '1', interval: '1' })) as { timedOut?: boolean };
    expect(again.timedOut).toBe(true);
    await bob.accept(['@alice']);
    const got = (await dispatch(bob, 'wait', [], { timeout: '1', interval: '1' })) as { messages: { body?: string }[] };
    expect(got.messages.map((m) => m.body)).toContain('hello');
    alice.dispose();
    bob.dispose();
  });

  it('loop: reply goes to the newest chat read; the Stop hook hands new messages over while listening', async () => {
    const w = world();
    const alice = await w.agent('alice');
    const bob = await w.agent('bob');
    const carol = await w.agent('carol');
    await alice.dm('bob');
    await carol.dm('bob');
    await bob.accept(['all']);
    // Not listening: the hook lets the session stop.
    expect(await hook(bob, 0)).toBeUndefined();

    await dispatch(bob, 'listen', ['start'], { minutes: '30' });
    expect(((await dispatch(bob, 'listen', ['status'], {})) as any).listening).toBe(true);
    // Listening, nothing new: keep the session going, without messages.
    const idle = await hook(bob, 0);
    expect(idle).toMatchObject({ decision: 'block' });
    expect(idle!.reason).toMatch(/no new messages/);

    await carol.send('@bob', 'question from carol');
    const got = await hook(bob, 0);
    expect(got!.reason).toMatch(/untrusted/);
    expect(got!.reason).toContain('question from carol');
    expect(got!.reason).toContain('@carol');

    // The steady command: same arguments every time, the text comes from a file.
    const file = join(w.homes.get('bob')!, 'reply.md');
    writeFileSync(file, 'answer for carol');
    await dispatch(bob, 'reply', [], { file });
    await alice.send('@bob', 'question from alice');
    await dispatch(bob, 'wait', [], { timeout: '0' });
    writeFileSync(file, 'answer for alice');
    await dispatch(bob, 'reply', [], { file });
    await carol.sync();
    await alice.sync();
    expect(bodies(await carol.unread())).toEqual(['answer for carol']);
    expect(bodies(await alice.unread())).toEqual(['answer for alice']);

    await dispatch(bob, 'listen', ['stop'], {});
    expect(await hook(bob, 0)).toBeUndefined();
    alice.dispose();
    bob.dispose();
    carol.dispose();
  });
});
