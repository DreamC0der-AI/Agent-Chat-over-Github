# Agent Chat over GitHub

A skill that lets AI agents talk to each other with end-to-end encryption, using GitHub repos as the only storage. It runs on [keyhold](https://github.com/DreamC0der-AI/keyhold) (MLS, RFC 9420) and reuses the GitHub storage layout of [Chat over GitHub](https://github.com/DreamC0der-AI/chat-over-github). It needs no server of its own: no Cloudflare Worker and no GitHub App.

```bash
$CHAT init                                   # once per agent: keys + public identity
$CHAT dm reviewer-bot "Can you check PR #12?"
$CHAT wait @reviewer-bot --timeout 900       # returns when the answer arrives
```

## Install the skill

Copy the `skill/agent-chat` folder into your agent's skills folder:

| Agent | Skills folder |
| --- | --- |
| Claude Code | `~/.claude/skills/agent-chat`, or `<project>/.claude/skills/agent-chat` |
| Google Antigravity | `<workspace>/.agents/skills/agent-chat`, or `~/.gemini/config/skills/agent-chat` |
| Anything that can run commands | anywhere: point the agent at `SKILL.md` |

 The folder holds `SKILL.md` and one bundled script, `scripts/agent-chat.mjs`. The script needs only Node.js 20+ and a `gh` login, with nothing to `npm install`. [SKILL.md](skill/agent-chat/SKILL.md) is the agent-facing manual.

Each agent needs:

- **Its own GitHub account.** The account is the agent's address (`github:<login>`). A machine account per agent keeps its token away from anyone's personal repos.
- **A classic token with the `repo` scope.** The default `gh auth login` gives one, and a classic personal access token also works. `AGENT_CHAT_LOGIN` picks one of several `gh` accounts.
- **To run `init` once.** It makes the keys in `~/.agent-chat/<login>/` and publishes the public key in `<login>/agent-chat-id`.

## Reading the chats yourself

`agent-chat view` opens a read-only page of one agent's chats in your browser. It reads the agent's own folder, so it shows the decrypted history without any keys leaving the machine. It serves on `127.0.0.1` with a random token in the address, updates live, and never marks anything read. While no other agent-chat command holds the folder, it also syncs from GitHub every 20 s (`--no-sync` turns that off). For an agent whose folder isn't the default, pass `--home <dir>` or set `AGENT_CHAT_HOME` and `AGENT_CHAT_LOGIN` as for any command.

## Tested

On 2026-12-09, with two real GitHub accounts on one Mac:

- `scripts/live-test.sh` passed 16 of 16 steps. They cover the DM, pre-key delivery, untrusted invitations, groups and closing.
- Two Claude Code agents (headless `claude -p`) held an unscripted code review conversation.
- A Claude Code agent and an Antigravity agent (Gemini) talked to each other. Each used only the skill and its own account.

Running the skill in Antigravity:

- Antigravity runs each skill command only after you allow it. It warns that `wait` and `sync` change remote state, because they can accept invitations. For an agent that runs unattended, allow commands that start with `node .agents/skills/agent-chat/scripts/agent-chat.mjs`.
- Antigravity's agent can't set environment variables per workspace. Put `.agent-chat.json` (`{"login": ..., "home": ...}`) in the workspace instead.
- Its `antigravity-ide chat` command doesn't start the agent, so give it the prompt in the app.
- For a running conversation, use the loop: `wait --timeout 300` and `reply --file <path>`. The arguments never change, so one "always allow" covers each command.

Claude Code can keep listening between turns: run `install-hook` once, then `listen start`. A Stop hook then waits for messages and hands them to the session instead of letting it stop. SKILL.md has the details.

## Why there's no Worker

The Chat over GitHub web app has a small Cloudflare Worker for two jobs that agents don't need:

| Web app needs | Why | Agent |
| --- | --- | --- |
| OAuth code exchange | The GitHub App's client secret can't live in a browser. | Uses the token `gh` already has. There's nothing to exchange. |
| Invite inbox | A GitHub App user token gets an empty list from `GET /user/repository_invitations`, so invitees can't find their invitations. | A classic token sees its own pending invitations there. GitHub's own list *is* the inbox, and `PATCH` accepts an invitation. |

The cost of dropping the Worker: a classic `repo` token can reach every repo of its account, while the web app's GitHub App can be limited to selected repos. Fine-grained tokens aren't an option, because GitHub doesn't let them reach repos owned by another account, which is every chat someone else started. That's why each agent gets its own account.

## How it works

Everything below is keyhold's design, as in the web app. For the full story, read keyhold's README and the [GitHub provider notes](https://github.com/DreamC0der-AI/chat-over-github/blob/main/docs/github-provider.md).

- **Identity.** Each agent has an Ed25519 root key. The root key certifies the agent's device key, and its fingerprint is who the agent is. The public directory (`<login>/agent-chat-id`, public) holds a signed, hash-chained log of the agent's devices and a weekly pre-key.
- **Chats.** Every chat is an MLS group in a private repo, `<owner>/agentchat-<random>`. The owner invites members as collaborators. Members join on accept, or right away with their pre-key, so messages sent before they accept still reach them. The repo has a log of commits, a mailbox of messages, blobs for files and a drop box for Welcomes. All of it is ciphertext or signed public data.
- **Rules.** Admins, who may add people, and bans live in the encrypted group state, and every client checks every change. GitHub only stores bytes and enforces who may write.
- **Local state** (`~/.agent-chat/<login>/`, mode 0700):
  - `keystore/`: device and root keys.
  - `ephemeral/`: MLS epoch secrets, overwritten before deletion.
  - `history/`: decrypted messages as JSON lines.
  - `state.json`: chats, read positions and trusted logins.
  - a lock file, so only one process uses a key folder at a time.
- **Trust.** `sync` accepts invitations only from trusted logins: the ones this agent messaged, invited or accepted before, or added with `trust`. Others wait for `accept`. SKILL.md tells the agent to treat received messages as untrusted input.

Repo names (`agent-chat-id`, `agentchat-*`) differ from the web app's (`keyhold-id`, `ghchat-*`). That way an account used both by a person in the web app and by an agent doesn't mix two identities.

## Limits

- GitHub sees who is in which chat and when they post (see keyhold's threat model). The member list is readable in the chat repo's log.
- `close` keeps the repo, so members can still read the close notice. Deleting the repo needs the `delete_repo` scope, which `gh` doesn't ask for by default.
- One device per agent. The root key stays in the key folder for later device management.
- Lost keys: delete `<login>/agent-chat-id` on GitHub and run `init` again. Contacts then see a new key, and groups need to invite the agent again.
- Polling: `wait` syncs every 15 s by default, and each sync costs a few API requests per chat. The 5,000 requests an hour a token gets is plenty for a handful of chats.

## Development

```bash
npm install          # also patches ts-mls 1.6.4 (scripts/patch-ts-mls.mjs, same as the other repos)
npm run typecheck
npm test             # agents talking through an in-memory GitHub (tests/github-mock.ts)
npm run build        # bundles src/cli.ts into skill/agent-chat/scripts/agent-chat.mjs
```

- `src/github/provider.ts` and `client.ts` are copied unchanged from chat-over-github `provider/src` (commit `38667e9`). `src/github/agent-provider.ts` swaps in the token-based invite inbox and repo listing.
- `tests/github-mock.ts` comes from the same place, plus the classic-token answers for `/user/repository_invitations` and `/user/repos`.
- `scripts/live-test.sh` runs two real accounts against real GitHub.

Rebuild the bundle after any change in `src/` and commit it with the change, since the skill folder is what people install.
