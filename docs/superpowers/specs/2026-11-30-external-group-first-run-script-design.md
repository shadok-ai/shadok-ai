# External groups: a first-run script per conversation

Design, 2026-11-30, from a cockpit conversation with the operator. Status:
**built in the same change.** Points the operator settled are marked
**[OPERATOR]**; a call made here that the operator did not make is **[CALL]**;
points left for later are **[LATER]**.

## Intent

An external group gives each stranger an agent, a Unix account and a home of
their own. Until now that home starts empty, and whatever the conversation
needs before it can be useful — a folder layout, a file fetched from another
service, an address reserved for this person — has to be described in the
profile's prompt and done by the agent on its first turn.

The operator wants the account **prepared before the first message is
answered [OPERATOR]**: when a door creates the agent of a new person, the
instance runs an initialisation script for that group, as that agent's user.
The agent finds everything in place and its first turn is only the answer.
Faster, because nobody waits on a model following setup instructions, and
safer, because the setup is the same program every time.

## What it is

One shell script per external group, written by an admin in the group's
settings. For every **new conversation** of that group it runs once:

- after the conversation's Unix account, its working directory, its agent
  and that agent's channel row exist;
- before `ready` is sent — that is, before a bridge delivers the person's
  first message to the agent.

**Revised 2026-12-01 [OPERATOR].** The first version ran before the spawn. In
use, the operator's setup also needed a webhook and a 9:00 schedule for the
agent, and the script could create neither: a session key is honoured only for
a session the server knows, and none existed yet. They stayed on the agent's
first turn — the thing the script is there to keep free. The operator chose to
move the single script after the agent's creation rather than add a second
script or a declarative form.

It runs with `sh -c`, as the conversation's own user (`setpriv` drop, the one
an agent's spawn and a cron guard use), with the working directory as its cwd.

## Decisions

1. **One script per group, not per door [CALL].** Telegram, WhatsApp and every
   widget of a group prepare the same kind of account; a script that needs to
   tell them apart reads `SHADOK_GUEST_DOOR`. Per-door scripts can be added
   later without changing this one.
2. **A failure refuses the conversation and is retried [OPERATOR].** A
   non-zero exit, a timeout or a shell that could not start means no agent is
   started. The person is told to write again; their next message runs the
   script again. An agent in a half-prepared account is the one outcome nobody
   chose.
3. **A failure also erases the account [CALL].** The retry then starts from a
   fresh mint, so a script does not have to survive its own partial run, and a
   broken script does not strand one Unix account per stranger. The one case
   where a script meets its own leftovers is a server that stopped mid-run.
4. **It receives the profile's secrets [OPERATOR]** — the door's profile,
   resolved from the conversation's own vault slice exactly as its agent's will
   be. Nothing the agent would not get. Each run is written to the secret
   audit log (`guest-init`).
5. **The exit code decides [CALL].** This is the opposite of a cron guard,
   where exit 1 with no output means "nothing to report" — a setup script that
   exits non-zero did not set things up.
6. **Only new conversations [CALL].** The debt is recorded on the registry row
   when the account is minted. A conversation that existed before the script
   was written is never marked, so adding or changing a script changes nothing
   for people already talking. Removing the script cancels what is still owed.
7. **60 seconds [CALL].** The person's first message waits on it.
8. **The conversation is data, never code.** Its name — a phone number, a
   visitor id — is chosen by a stranger. It reaches the script in environment
   variables and is never spliced into the text the shell parses.
9. **Admin-only, and a person's write is browser-only.** The script is a
   program that runs with a profile's secrets: the same class as a profile's
   guardrails. No agent's own key can reach the route.
   **Revised 2026-12-01 [OPERATOR]:** an admin-scope peer may read and write
   it too — see "Read and written by an agent".
10. **A member's own agent in the group runs it too [CALL]**, with
    `SHADOK_GUEST_DOOR=agent`. Such an agent is walled exactly like a
    stranger's, and it is how a script is tried without a phone.

## What the script sees

- `SHADOK_GUEST_KEY` — the conversation: `wa-<number>`, `tg-<id>`,
  `web-<visitor>`, or the name of a member-opened agent's conversation;
- `SHADOK_GUEST_DOOR` — `whatsapp`, `telegram`, `widget` or `agent`;
- `SHADOK_GUEST_DIR` — the working directory (also its cwd);
- `SHADOK_GROUP_ID`;
- `SHADOK_SESSION_ID`, `SHADOK_SESSION_KEY`, `SHADOK_PORT` — the agent being
  prepared, so the script can schedule a prompt or open a webhook for it;
- the profile's secrets, by name;
- `HOME`, `USER`, `LOGNAME` of the conversation's user, and an allow-list of
  the server's own variables (`PATH`, locale, proxy and CA settings).

Not the server's tokens, not what a website claimed about
a visitor (unverified, and the agent is told it in the prompt already).

## The key is boxed while the script runs [CALL]

A door's guest is boxed to its own session by a binding (`whatsapp`, `web`, a
Telegram DM) that its bridge writes on `ready`. The script delays `ready`, so
for up to a minute the registry would describe its agent as an ordinary member
of the group, able to reach the other strangers' agents. The server therefore
boxes the key to its own session for the length of the run. Consequence: the
script can act on its agent (schedules, webhooks) and on nothing else; it
cannot write the conversation's secrets, which need the binding to be named.

On a failure the agent is closed first — which also drops whatever the script
scheduled or opened — then the account is erased.

## Read and written by an agent (2026-12-01)

The agent that maintains a group's script could not see what was stored. A
test group kept an old text that exited 0 while leaving the setup to the first
turn, and nothing showed it until someone looked.

- **Who [OPERATOR].** "An agent that is admin can; one with reduced rights
  cannot." The request this came from proposed writes only on groups flagged
  as test; the operator chose the simpler rule. **[CALL]** "An agent that is
  admin" is an ADMIN-scope peer — the only machine credential that carries
  the admin role, granted by a person, by name, from the browser. A local
  agent's key stays a member's whatever its profile: every stranger's agent
  in the group holds one. **[CALL]** Reduced rights means no read either: the
  text is a program an operator may have put anything in.
- **Only a group the peer can see [CALL].** The group wall has no admin
  override for a person; it has none here.
- **The latest 20 runs are kept [CALL]**: date, exit code, duration, door,
  the conversation, and the last five lines of stderr (200 characters each),
  on a success too. stdout is still not read.
- **What the script held is blanked from those lines [CALL]** — the profile's
  secrets and its agent's key. The script should not print them; one `set -x`
  does.
- **Every write keeps the text it replaces [CALL]**, the last 10 with author
  and date. A rollback is a write of an earlier text (`pilotctl group-script
  restore`, or *Load* in the panel), so it is itself undoable. Removing the
  script keeps the row for that history.
- **Unchanged:** when it runs, as whom, with what, the 60 seconds, the refusal
  on a failure.

## Where it lives

- `src/guest-init.ts` — the record, the write rule, the environment, the
  command, the outcome; pure, plus a small per-instance store
  (`~/.shadok-ai/guest-init/<instance>.json`, 0600), which also keeps the last
  run's outcome for the panel.
- `src/external-users.ts` — `init: "pending"` on a registry row.
- `src/server.ts` — the mark at the mint (`ensureExternalUser`), the run
  (`prepareConversation`), `GET`/`PUT /groups/init`.
- The three bridges recognise the refusal (`GUEST_INIT_CODE`) and say "send
  that again", which here is true.

## Left for later [LATER]

- A script per door.
- A way to re-run the script for an existing conversation.
- A cleanup script when a conversation is erased (what the first-run script
  reserved in another service is not released by erasing the account).
- Notifying the admins on a failure beyond the server log and the panel, or
  when a peer rewrites a script.
- Showing the kept runs in the panel (it shows the latest one).
