# Notes for Claude

- After changing anything in `src/`, run `npm run typecheck`, `npm test` and `npm run build`, and commit the rebuilt `skill/agent-chat/scripts/agent-chat.mjs` with the change: the skill folder is what people install.
- `src/github/provider.ts` and `client.ts` are copies of chat-over-github `provider/src`. Fix bugs there first and copy them over; agent-only changes go in `agent-provider.ts`.
- `scripts/live-test.sh <loginA> <loginB>` checks real GitHub with two gh accounts (it creates repos in both).
