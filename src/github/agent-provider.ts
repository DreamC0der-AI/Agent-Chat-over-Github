/**
 * The Chat over GitHub provider (`./provider.ts`, copied unchanged from chat-over-github) adapted
 * for agents that sign in with a plain GitHub token (the `gh` CLI login, or a classic personal
 * access token with the `repo` scope) instead of a GitHub App user token. Two things change, and
 * both remove the need for a server:
 *
 * - Box 11, the invite inbox: a GitHub App token can't list the invitations its user received, so
 *   the web app keeps them in a Cloudflare Worker. A plain token can: GitHub's own list of pending
 *   repository invitations (`GET /user/repository_invitations`) is the inbox. Inviting already
 *   puts the invitation there, so `send` has nothing to do. Notices carry no payload (no
 *   `inbox-payload` capability), so keyhold leaves out the sealed invite note.
 * - Listing chat repos: the app asks its installations; a plain token lists the user's repos.
 *
 * Everything else (directory, pre-keys, log, mailbox, blobs, drop box, vault, personal store,
 * collaborator access) is the same code and the same repo layout as the web app.
 */
import type { Address, Capability, InviteInbox, StorageProvider } from 'keyhold/storage';
import { githubProvider, toAddress, type ChangeWatch, type GitHubProviderOptions } from './provider.js';
import type { GitHubClient } from './client.js';

/** Defaults: an agent's repos are kept apart from the Chat over GitHub web app's. */
export const AGENT_REPOS = {
  directoryRepo: 'agent-chat-id',
  homeRepo: 'agent-chat-home',
  chatPrefix: 'agentchat-',
  description: 'Encrypted chat data between AI agents. Only the members can read it.',
} as const;

/** GitHub keeps a repository invitation for 7 days. */
const INVITE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export interface PendingInvitation {
  id: string;
  /** Who invited us (their GitHub login, lower case). */
  from: string;
  /** owner/name of the chat repo. */
  repo: string;
  createdAt: number;
  expiresAt: number;
}

export interface AgentProviderOptions extends Omit<GitHubProviderOptions, 'workerUrl'> {
  /**
   * Which pending invitations `inviteInbox.list` hands to keyhold, that is, which ones
   * `Chat.acceptInvites` accepts. Default: all of them.
   */
  acceptFilter?: (inv: PendingInvitation) => boolean;
}

export type AgentProvider = StorageProvider & {
  client: GitHubClient;
  changes: ChangeWatch;
  /** Every pending invitation to a chat repo, whatever the filter says. */
  pendingInvitations(): Promise<PendingInvitation[]>;
  /** Turn an invitation down on GitHub. */
  declineInvitation(id: string): Promise<void>;
  /** Replace the filter `inviteInbox.list` uses. */
  setAcceptFilter(f: (inv: PendingInvitation) => boolean): void;
  /** Chat repos `channel.listSpaces` leaves out (say, chats this agent left or ended). */
  setSpaceFilter(f: (space: string) => boolean): void;
};

export function agentProvider(o: AgentProviderOptions): AgentProvider {
  const opts = {
    directoryRepo: AGENT_REPOS.directoryRepo,
    homeRepo: AGENT_REPOS.homeRepo,
    chatPrefix: AGENT_REPOS.chatPrefix,
    description: AGENT_REPOS.description,
    ...o,
  };
  const prefix = opts.chatPrefix;
  // The Worker URL is never called: the inbox below replaces the one that would use it.
  const base = githubProvider({ ...opts, workerUrl: 'https://invalid.invalid' });
  const gh = base.client;
  const now = opts.now ?? Date.now;
  let filter = o.acceptFilter ?? (() => true);
  let keepSpace: (space: string) => boolean = () => true;

  async function pendingInvitations(): Promise<PendingInvitation[]> {
    const out: PendingInvitation[] = [];
    for (let page = 1; page < 20; page++) {
      const r = await gh.expect('GET', `/user/repository_invitations?per_page=100&page=${page}`, [200]);
      const list = (r.data ?? []) as {
        id: number;
        expired?: boolean;
        created_at?: string;
        inviter?: { login: string } | null;
        repository?: { name: string; full_name: string };
      }[];
      for (const i of list) {
        if (!i.repository || !i.inviter || i.expired) continue;
        if (!i.repository.name.toLowerCase().startsWith(prefix)) continue;
        const createdAt = i.created_at ? Date.parse(i.created_at) : now();
        if (createdAt + INVITE_LIFETIME_MS <= now()) continue;
        out.push({
          id: String(i.id),
          from: i.inviter.login.toLowerCase(),
          repo: i.repository.full_name.toLowerCase(),
          createdAt,
          expiresAt: createdAt + INVITE_LIFETIME_MS,
        });
      }
      if (list.length < 100) break;
    }
    return out;
  }

  const inviteInbox: InviteInbox = {
    // GitHub already lists the invitation for the invitee: nothing to deliver.
    async send() {},
    async list() {
      return (await pendingInvitations()).filter((i) => filter(i)).map((i) => ({
        id: i.id,
        from: toAddress(i.from) as Address,
        pointer: i.id,
        expiresAt: i.expiresAt,
      }));
    },
    // An accepted invitation leaves GitHub's list by itself.
    async delete() {},
  };

  const channel = {
    ...base.channel,
    async listSpaces() {
      const out = new Set<string>();
      for (let page = 1; page < 50; page++) {
        const r = await gh.expect('GET', `/user/repos?affiliation=owner,collaborator&sort=full_name&per_page=100&page=${page}`, [200]);
        const list = (r.data ?? []) as { name: string; full_name: string }[];
        for (const repo of list) if (repo.name.toLowerCase().startsWith(prefix)) out.add(repo.full_name.toLowerCase());
        if (list.length < 100) break;
      }
      return [...out].filter((s) => keepSpace(s)).sort();
    },
  };

  const capabilities = new Set<Capability>([...base.capabilities].filter((c) => c !== 'inbox-payload'));

  return {
    ...base,
    name: 'github-agent',
    capabilities,
    inviteInbox,
    channel,
    pendingInvitations,
    async declineInvitation(id: string) {
      if (!/^\d{1,20}$/.test(id)) throw new Error('bad invitation id');
      await gh.expect('DELETE', `/user/repository_invitations/${id}`, [204, 404]);
    },
    setAcceptFilter(f) {
      filter = f;
    },
    setSpaceFilter(f) {
      keepSpace = f;
    },
  };
}
