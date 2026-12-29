# Telegram DM → web: reach the same agent from a hosted chat page

Design, drafted 2026-12-29 from a cockpit conversation with the operator and
checked against the code at `f9fcd50`. Status: **approved by the operator
2026-12-29 and built.** Verified with unit tests (the codes, the key, the
switch, the bridge's link branch with fake sockets) and in a real browser
against an instance on a free port: the page in its sandbox, a key honoured, a
stale key and an unknown code refused, the code → key swap in the address, a
message reaching the bridge and a resume of the right session. NOT observed: the
`/web` round trip through a real Telegram bot, nor an agent actually answering
on the page (the bench was not signed in to Claude). Four points moved during
the build and are marked **[BUILT]** below. Points the operator settled are marked **[OPERATOR]**; a call made
here that the operator did not make is **[CALL]**; points left for later are
**[LATER]**.

## Intent

A person who writes to the instance's Telegram bot through the guest door
(`group+dm` or `dm-only`, `src/tg-guests.ts`) gets an agent of their own. The
operator wants that **same person to reach that same agent from the web**
**[OPERATOR]** — same conversation, same history, same files — instead of
getting a second, unrelated agent as they would through the web widget today.

Each door keys a conversation on its own identity: a Telegram chat id, a
WhatsApp number, a widget visitor id minted into one browser. Nothing links
them, so today one person on two doors is two agents.

The web side is **a chat page hosted by the instance itself** **[OPERATOR]**,
not the widget embedded on a third-party site.

## The one rule this design rests on

**The proof that it is the same person comes from the door that already knows
them — Telegram — and travels through it.** A web visitor is anonymous; a name
or an email a page passes along is a claim (widget spec, decision 6). Using a
claim to attach a browser to an existing conversation would hand anyone that
conversation, files included. So the browser never asks to be attached: the
Telegram chat hands it a key.

## Goals

- From their Telegram DM, a guest asks for a web link and receives it in that
  DM.
- Opening it shows a chat page with their conversation's history and lets them
  keep talking to the same agent.
- Both doors stay usable. What they write on one is visible on the other;
  the agent's answers reach both.
- The members of the group see one conversation in the cockpit, not two.

## Non-goals (this version)

- The other directions: web → Telegram, WhatsApp → web, or resuming inside an
  embedded widget on the operator's site **[OPERATOR: hosted page chosen]**.
- The board group's topics and the operator's own DM in `group` mode: those are
  already reachable from the cockpit by the people who own them.
- Attachments, voice, notifications to a closed tab — same limits as the
  widget **[CALL]**.

## How it works

### 1. Asking for the link

A guest sends `/web` in their DM. Today `guestCommandRefusal` lets only
`/start` through; `/web` becomes the second command a guest may send
**[CALL]** (a reply-keyboard button or a bot menu entry is nicer, but a command
is what Telegram already routes and costs no new UI). It is handled by the
bridge, never forwarded to the agent, and only exists for a chat that already
has a guest conversation (a `/web` before any message answers "write to me
first").

The bot answers in the DM with one link:
`https://<instance>/c/<code>`, where `<code>` is a **single-use code, good for
10 minutes** **[CALL]**, 128 random bits, held in server memory keyed to the
conversation's `sessionId`. A restart drops pending codes; the guest sends
`/web` again. Nothing durable is ever sent through Telegram's servers.

### 2. Opening it

**[BUILT]** `GET /c/<code>` spends nothing: a mail scanner or a messenger's
link expander fetching the URL would otherwise burn the code before the person
opens it. The route serves the page; the page's own script sends the code over
the socket (`hello {code}`), the bridge spends it and answers with the durable
key (below), and the page writes it into its fragment (`#k=<key>`) without
reloading. An unknown, used or expired code reads the same: "this link has
expired — send /web in Telegram for a new one". `GET /c` serves the same page
for a bookmark.

The page reads its key from the **fragment**, which the browser never sends to
the server or to a log, and drops it from the address bar only if the guest
chooses so — by default the address IS the bookmark **[CALL]**: the hosted page
runs sandboxed (see 4) and has no storage of its own, so a bookmark is the only
way the same browser comes back. The page says so in one line ("keep this
address private — it opens your conversation").

### 3. The web credential

`l1.<sessionId>.<epoch>.<mac>`, an HMAC under the instance's signing secret —
the same construction as the widget's visitor token (`signVisitorToken`), with
its own label so no token of one kind verifies as another.

- **No expiry inside it**, for the widget's reason: a key kept in a bookmark
  cannot be refreshed.
- **Revoked by the conversation**, like the widget token: it is honoured only
  while a channel row exists with that `sessionId`, a Telegram guest binding,
  and `webLink.epoch === epoch`. Erasing the conversation (deleting the agent,
  deleting the group) kills every key.
- **Each `/web` rotates the epoch [OPERATOR, 2026-12-29]**: a new link revokes the previous
  browser. One web browser at a time is the safer default for a credential
  that sits in an address bar; the guest who lost a device just sends `/web`
  again.

The channel row gains `webLink?: { epoch: number; issuedAt: number }` —
server-owned, like `web` and the Telegram binding, never writable through
`PUT /channels`.

### 4. The page

The hosted page is the widget's frame (`context/widget/frame.html`) opened at
top level, with the same policy: the `sandbox` CSP without `allow-same-origin`
(`widgetFrameCsp`), so a page served by the cockpit's own host still has no
cockpit cookie and no cockpit storage — this is what makes it safe to render
an agent's answers there. `frame-ancestors 'none'`: it is never embedded.
Title and accent come from the instance (cockpit title) **[CALL]**.

The socket is the widget's (`/widget/ws`) with a `hello` that carries the key
instead of a widget id + ticket, or a sibling path — the builder's choice. What
the guest sees and may send is exactly the widget's rule set
(`widget-bridge.ts`): the agent's text, a question the agent asked on purpose,
never a tool call, never a command, never what a member types from the
cockpit, and the External group's "final message only" setting applies.

**[BUILT] A permission prompt is left to Telegram.** The widget declines any
question that is not the agent's own `AskUserQuestion`, because a stranger on
a website must never approve one. A Telegram guest answers those in their DM
today, so a decline from the page would take that away: the page shows "a
question is waiting for you in Telegram" and leaves it there.

**No admission, no ceiling charge.** The page never creates a conversation; it
only attaches to one that exists. A sleeping agent is woken by a message sent
from the page, exactly as a Telegram message wakes it **[CALL]** (the widget
refuses to wake on `hello` alone, and so does this page).

### 5. One conversation, two doors

- **Web → Telegram.** **[BUILT]** A message sent from the page reaches the
  agent with the widget's header, `⟦widget · … · <Telegram name>⟧` — the origin
  is derived from the socket, which is the widget bridge's — and is echoed into the DM under the
  person's own label: the DM's bridge posts every `prompt-echo` it receives,
  guest or not, so nothing had to be added (read in the code, not observed
  through a real bot).
- **Telegram → web.** A message written in the DM shows on the page live and
  in its history (it is already in the transcript). **[BUILT]** Except the
  opening instruction a `/start` sends to the agent: it is recorded as a
  Telegram message, so the page drops it explicitly (`isGuestOpeningPrompt`).
- **The agent's answers** go to both, as they already go to every client of a
  `Live`.
- **The cockpit** shows the one channel it already shows; a web message is
  labelled as coming from the web door.

### 6. Where it applies

Any group the Telegram guest door may open into — Private or External
**[CALL]**. The link is about reaching *the agent*, not about the wall; an
External group keeps its per-conversation OS user, and the web page adds no
new reach into it (it sees what the Telegram DM sees, less attachments).

The door's switch: the guest setup gains `webLink: boolean`, **off by
default** **[CALL]**, toggled by an admin in the Telegram panel. Off means
`/web` answers the generic "I can't run commands here" and every key is
refused (without rotating epochs, so turning it back on restores bookmarks).

## Risks, said plainly

- **The address is the key.** Anyone who gets the bookmarked URL reads and
  writes the conversation until the next `/web`. That is the price of a page
  with no storage; the page says it, and rotation bounds it.
- **Telegram sees the single-use link**, not the durable key: a link read off
  Telegram's servers after it was used, or after 10 minutes, is worthless.
- **The guest door's guardrails are unchanged**: same profile, same "no
  command reaches the agent", same refused permission prompts.

## Steps

1. Pure core (`src/web-link.ts`): code mint/consume with TTL, key sign/read,
   `linkHonoured(rows, key)`, the `/web` command decision. Tests.
2. Telegram: `/web` in the guest path, the `webLink` epoch on the row, the
   panel switch and `PUT /telegram` field. Tests.
3. Server: `GET /c/:code`, `GET /c` (the page), the socket attach by key,
   reusing the widget bridge. Tests with fakes.
4. Web → DM echo with the person's label; context header for the web door.
5. Docs: README (Telegram door section), `docs/architecture.md`, CLAUDE.md
   module row + an invariant if one emerges.
6. Verified on a free-port instance in a real browser up to the page attaching
   and a message reaching the agent; a real Telegram bot is needed for the
   `/web` round trip, which this machine does not have.
