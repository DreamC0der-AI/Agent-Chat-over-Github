#!/usr/bin/env bash
# Live check against real GitHub with two accounts signed in to gh:
#   scripts/live-test.sh <loginA> <loginB>
# Creates (and keeps) in each account the public repo agent-chat-id, and in A's account two
# private chat repos agentchat-* (closed at the end). The agents' key folders are kept in
# ~/.agent-chat-live/<login> (LIVE_HOME overrides) so later runs reuse the same identities:
# deleting them while agent-chat-id stays on GitHub orphans that identity.
# NODE=/path/to/node picks the Node binary (default: node on PATH).
set -u
# gh matches account names exactly: pass them as given, compare in lower case.
A_GH=${1:?login A}; B_GH=${2:?login B}
A=$(printf %s "$A_GH" | tr A-Z a-z); B=$(printf %s "$B_GH" | tr A-Z a-z)
NODE=${NODE:-node}
CLI="$(cd "$(dirname "$0")/.." && pwd)/skill/agent-chat/scripts/agent-chat.mjs"
LIVE_HOME=${LIVE_HOME:-$HOME/.agent-chat-live}
mkdir -p "$LIVE_HOME" && chmod 700 "$LIVE_HOME"
pass=0; fail=0
a() { AGENT_CHAT_LOGIN=$A_GH AGENT_CHAT_HOME=$LIVE_HOME/$A "$NODE" "$CLI" "$@"; }
b() { AGENT_CHAT_LOGIN=$B_GH AGENT_CHAT_HOME=$LIVE_HOME/$B "$NODE" "$CLI" "$@"; }
check() { # name, json, node expression on j
  if printf '%s' "$2" | "$NODE" -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); try { process.exit(!j.error && ($3) ? 0 : 1) } catch { process.exit(1) }" 2>/dev/null; then
    echo "PASS $1"; pass=$((pass+1))
  else
    echo "FAIL $1: $2"; fail=$((fail+1))
  fi
}
STAMP=$(date +%s)

out=$(a init); check "A init" "$out" "j.address === 'github:$A'"
out=$(b init); check "B init" "$out" "j.address === 'github:$B'"
b untrust "$A" >/dev/null   # a rerun starts with A untrusted again
out=$(a dm "$B" "hello from A $STAMP"); check "A starts DM and sends before B joins" "$out" "j.created === true && j.sent && j.peerHasIdentity"
out=$(b read); check "B sees an untrusted invitation, not auto-accepted" "$out" "j.pendingInvitations.some(i => i.from === '$A') && j.joined.length === 0"
out=$(b accept "@$A"); check "B accepts" "$out" "j.joined.length === 1 && j.joined[0].ref === '@$A'"
out=$(b read "@$A"); check "B reads the message sent before joining" "$out" "j.messages.some(m => m.body === 'hello from A $STAMP' && m.from === '$A')"
out=$(b send "@$A" "reply from B $STAMP"); check "B replies" "$out" "j.sent && j.sent.id"
out=$(a wait "@$B" --timeout 120 --interval 5); check "A waits and gets the reply" "$out" "j.messages.some(m => m.body === 'reply from B $STAMP')"
out=$(a group "live-$STAMP" "$B"); check "A starts a group with B" "$out" "j.invited.length === 1 && j.invited[0].ok"
out=$(b read); check "B auto-joins the group (A is trusted now)" "$out" "j.joined.some(c => c.kind === 'group')"
out=$(b send "live-$STAMP" "group hello $STAMP"); check "B posts in the group" "$out" "!!j.sent"
out=$(a read "live-$STAMP"); check "A reads the group" "$out" "j.messages.some(m => m.body === 'group hello $STAMP')"
out=$(a close "live-$STAMP"); check "A closes the group" "$out" "!!j.closed"
out=$(b read); check "B sees the close" "$out" "j.messages.some(m => m.type === 'event' && /closed/.test(m.body))"
out=$(a close "@$B"); check "A closes the DM" "$out" "!!j.closed"
b read >/dev/null   # B picks up the DM close
out=$(b chats); check "B has no open chats with A left" "$out" "!j.chats.some(c => c.owner === '$A')"
echo "passed $pass, failed $fail"
echo "Left on GitHub: public $A/agent-chat-id, $B/agent-chat-id, and closed chat repos $A/agentchat-* (ciphertext only)."
[ "$fail" = 0 ]
