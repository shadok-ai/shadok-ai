# Web widget: a chat box on a website as a door into an external group

Design, drafted 2026-11-30 from a cockpit conversation with the operator and
checked against the code as it was at `cd58f42`. Status: **approved by the
operator 2026-11-30. Steps 1 to 3 are built: the record and its admin routes,
the binding / origin / admission, the bridge, the visitor socket, the frame,
the loader, the panel and retention. Step 5 was run in a
real browser up to the agent's spawn; an agent actually answering a visitor has
not been observed yet.** A fresh reader checked it against the
code once; what that check changed is folded in below. Points the operator settled are
marked **[OPERATOR]**; a call made here that the operator did not make is
**[CALL]**; points deliberately left for later are **[LATER]**.

## Intent

An external group already gives every stranger who writes to the instance's
WhatsApp number an agent of their own, sealed from the other strangers'
([design](2026-11-26-external-groups-per-conversation-isolation-design.md),
[WhatsApp door](2026-11-23-whatsapp-open-dm-design.md)). The operator wants the
same thing **for the plain web** **[OPERATOR]**: a site adds one script tag, a
chat box appears, and a visitor who writes in it gets an agent in an external
group of the instance the script points at.

Two uses are named **[OPERATOR]**: customer support on a public site, and an
assistant inside a SaaS that helps its users configure it. The first place it
will run is the project's own public site.

## Scope of this version

**Anonymous visitors only [OPERATOR].** A visitor is recognised by their
browser: the conversation continues on that browser and on that site, nowhere
else. An email or a name the site passes along is **information handed to the
agent, never an identity** — a value written in a page's JavaScript proves
nothing, and treating it as a key would let anyone resume someone else's
conversation, files included.

### Goals

- One script tag on a site opens a door into one external group.
- Several widgets per instance, each configured by an admin in the cockpit.
- Nothing is created until the visitor sends a first message **[OPERATOR]**.
- A returning visitor (same browser, same site) finds their conversation and
  its history, including after the agent went to sleep.
- The operator can cap how many conversations a widget's group holds
  **[OPERATOR]**, and a flood stops costing at a known number.
- Members of the external group read and drive these conversations in the
  cockpit exactly as they do WhatsApp ones.
- The site may pass a little context (email, name, a few free fields)
  **[OPERATOR]**.

### Non-goals (this version)

- **Identity signed by the site's backend [LATER]** — the SaaS case where a
  conversation follows a logged-in person across devices. The shapes below
  leave room for it (see "Room for signed identity") but none of it is built.
- Attachments in either direction, voice, and notifications to a visitor whose
  tab is closed **[CALL]**. A reply that arrives while they are away is in the
  history when they return.
- A captcha **[OPERATOR: not in the first version]**.
- Mono-tenant instances. An external group cannot exist there; the door is
  refused with the existing capability refusal, as WhatsApp's is.

### Anti-goals — what would make this a failure even if it works

- **A visitor reaching another visitor's conversation**, by any route: a
  guessed id, a replayed token from another widget, the site's context fields.
- **The widget becoming a way into the cockpit.** The chat frame is served by
  the same host as the cockpit; a script injection in it must not be able to
  read the cockpit's cookies or storage, nor open `/ws`.
- **A visitor's text read as something the server wrote** (invariant 61), or
  site-supplied context believed about who the visitor is.
- **A stranger driving Claude Code itself**: a message that starts with a
  command name (`/clear`, `/model`, `/login`) must be refused before it is
  submitted, as it is for WhatsApp.
- **A door that fills up and stays full.** Anonymous visitors mostly write once
  and never return; without a retention rule the live ceiling is reached in
  days and every later visitor is refused for ever.
- **An agent landing anywhere but the widget's configured group**, or a
  fallback to the commons when resolution fails (the `guest-group` rule).
- **A stranger answering a permission prompt.** Only a question the agent
  asked on purpose may reach a visitor (decision 5).
- **Another site using the box from its own visitors' browsers**, spending
  this instance's ceiling (decision 2, the ticket).
- **Observable Telegram, WhatsApp or cockpit behaviour changing** because this
  was added. Some of their code is necessarily touched (the upgrade router,
  the door hand-over, the origin lists); what they do must not move. The tests that
  pin their behaviour stay green untouched; the ones that pin the exact TEXT
  of a line this adds a branch to are updated to the new text, keeping every
  assertion they made.

## The model in one page

A **widget** is a door, like the WhatsApp door, with the site as the place
people come from. An admin creates it in the cockpit, points it at one
**external** group and one profile, and copies a snippet:

```html
<script async src="https://<instance host>/widget.js?id=<widget id>"></script>
```

(The id rides in the URL, not in a `data-` attribute: the instance can then
answer an empty script for a widget that is off, and stamp the loader with the
widget's own labels, without a cross-origin request from the host page.)

The script (the *loader*) draws a launcher button and, when opened, an iframe
(the *frame*) served by the instance. The frame talks to the instance over a
dedicated WebSocket, `/widget/ws`. Server-side, a **widget bridge** holds one
loopback connection to `/ws` per live conversation — the same construction as
the Telegram and WhatsApp bridges — so a widget conversation is an ordinary
`Live` session that the cockpit sees.

A conversation is keyed by a **visitor id** the server mints at the first
message and hands back inside a signed **visitor token**. The conversation's
name is `web-<visitor id>`, the twin of `wa-<digits>` / `tg-<id>`; everything
the external nature already does per conversation (Unix user, home, vault
slice, media directory, erasure when the agent is deleted) applies unchanged.

## Decisions

### 1. The widget record

Stored per instance (`~/.shadok-ai/widgets/<instance key>.json`, mode 600),
admin-only, every write browser-only (like `PUT /telegram`).

| Field | Meaning |
|---|---|
| `id` | Public, random, unguessable (it appears in the snippet). Never reused. |
| `name` | For the admin's list. |
| `enabled` | Off = the loader draws nothing and the socket refuses. |
| `group` | Id of an **external** group. A restricted group is refused **[CALL]** — a public web door without the per-conversation wall is the leak the external nature exists to prevent. |
| `profile` | The profile every visitor's agent is spawned on. The existing rule for external doors applies: it carries no secrets. |
| `origins` | The sites allowed to embed the widget (scheme + host, e.g. `https://example.org`). At least one is required to enable it. |
| `limits` | `live` and `perHour`, the existing `GuestLimits`; absent = the defaults (200 / 30). |
| `perAddress` | New conversations per hour from one client address. Default 3 **[CALL]**. |
| `retentionDays` | See decision 7. Default 30 **[CALL]**. |
| `title`, `welcome`, `placeholder`, `accent` | What the box shows: its header, a first line, the input hint, one colour. Plain text and a validated colour only. |

A widget is a third kind of door beside Telegram's and WhatsApp's, and the
door rules are reused **where their shape fits** and widened where it does not —
never forked:

- `GuestSetup` assumes a Telegram mode (`guestsOpen` reads `mode`). A widget
  keeps its own record and is stated in that shape only to be judged
  (`widgetAsDoor`), the way the WhatsApp route already writes its door: a door
  with no owner to protect is `dm-only`.
- `guestEnableRefusal` and `guestGroupChoices` accept restricted groups; the
  widget's versions wrap them and keep external groups only.
- `guestPatchFlow` knows ONE other door. It learns a list, and the Telegram and
  WhatsApp writes pass the widgets too: the instance leaves a group only when
  no door of any kind still targets it. `joined` is kept per widget.
- The `start` handler picks the setup by which bridge secret the socket proved,
  today a two-way choice. It gains a third branch, and because one secret
  stands for all widgets, a `guestWidget` field names which one — believed
  only from the widget bridge, and asserted to have been consumed
  (invariant 24).

Re-pointing a widget at another group or profile affects **new** conversations
only: a resume takes both from the stored row (invariant 1).

**Disabling or deleting [CALL].** Either one closes the door completely: no
new conversation, no message on an existing one, no history served; the box
draws nothing. Existing conversations stay in the group for the members.
Deletion leaves a tombstone (the id and `retentionDays`), so the id is never
reused and retention (decision 7) still clears what the widget left behind.

### 2. The frame is sandboxed into its own origin, and carries a ticket

The frame page is served by the instance, so by default it would share the
cockpit's origin. It is therefore served with its own policy **[CALL]**:

`Content-Security-Policy: sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors <the widget's origins>; default-src 'none'; script-src 'nonce-…'; style-src 'nonce-…'; connect-src wss://<public host>; base-uri 'none'; form-action 'none'`

- `sandbox` without `allow-same-origin` gives the frame an **opaque origin**
  whether it is embedded or opened directly: no cockpit cookie, no cockpit
  storage (`localStorage` throws there — the frame never touches it), and its
  socket presents `Origin: null`. The header, not the iframe attribute, is what
  enforces it — an attribute is the embedder's to omit.
- `frame-ancestors` makes a browser refuse to render the frame on any site not
  in `origins`.
- Sources are named by **explicit host**, never `'self'`: what `'self'` matches
  from an opaque origin differs between browsers. The public host and scheme
  come from the request (`Host`, `requestIsHttps`).
- **Everything the frame runs is inline under the nonce or a classic script
  from a public route.** No `type="module"`, no `fetch`: from an opaque origin
  those are cross-origin requests carrying `Origin: null`, which the server's
  global origin middleware refuses. The sanitiser and the Markdown parser are
  served to the frame by public routes of their own, registered before the
  password gate (the frame has no cookie).
- Links in an agent's answer open in a new tab (`rel="noopener noreferrer"`);
  that is what the two `allow-popups` tokens are for.

The cockpit's own pages keep `frame-ancestors 'none'`.

**The ticket.** `Origin: null` proves nothing, and `frame-ancestors` alone
would not stop another site from building its own sandboxed frame and speaking
the protocol from its visitors' browsers. So the frame page is stamped with a
short-lived **ticket** — an HMAC over the widget id, the client address the
page was served to, and the issue time — and `hello` must present it from the
same address. A page on another site cannot read our frame's HTML, and a ticket
its server fetched is bound to that server's address. An expired or mismatched
ticket answers `reload`, and the frame reloads itself. A ticket is valid one
hour **[CALL]**.

What this still does not stop is a robot that fetches the frame page and
speaks the protocol itself, from its own address: that is what the ceiling
and the per-address limit are for. The panel says so in one line.

Agent text is rendered as Markdown through the same sanitiser as the cockpit
(`DOMPurify.sanitize(marked.parse(…))`, falling back to plain text when the
sanitiser is absent — invariant 13).

### 3. The visitor token, and where it lives

- The server mints a visitor id (128 random bits, hex) **when the first message
  is accepted**, never before, and returns a token
  `v1.<widget id>.<visitor id>.<mac>`. The MAC is an HMAC over the widget id and
  the visitor id under the instance's signing secret (`src/accounts.ts`, the
  one never exported into an agent's environment), with a purpose label so a
  visitor token can never be read as a session cookie or a session key.
- The MAC's input is NUL-separated (`visitor\0<widget>\0<visitor>`), a shape
  the dot-separated session cookie can never take.
- A token is honoured only when three things hold together: it names the
  widget the `hello` names; a channel row carries exactly that
  `{widget, visitor}` binding; and that row's group is still external.
- It carries no expiry — a credential kept in a browser cannot be refreshed in
  the background — and **what revokes it is the conversation**: once the
  conversation is erased (deleted by an operator, or by retention) its token
  matches no row and is worth nothing. The visitor's next message is admitted
  as a stranger's, under a **freshly minted id** and a new token. An id is
  never re-admitted, so a token copied once does not outlive the conversation
  it was copied from.
- **The loader keeps the token in the host page's own storage and hands it to
  the frame by `postMessage` [CALL].** The frame cannot keep it: its origin is
  opaque (decision 2), and a third-party frame's storage is in any case
  partitioned and, on some browsers, discarded when the browser closes. The
  cost is stated plainly: any script running on the host site can read the
  token and so read or continue that visitor's conversation. The site is the
  party that installed the widget; this is the same trust it already has over
  everything the visitor types on its pages.
- `postMessage` is checked in both directions. An opaque origin cannot be
  named, so the loader must post to `"*"` and can only check `event.source`
  (its own frame window); the frame accepts only `window.parent` as source and
  checks `event.origin` against the widget's origins, stamped into the page.
  The token is posted **once**, in answer to the frame's handshake, never
  repeated.
- Stated limit: some browsers discard script-written storage after a week
  without a visit to the site. Such a visitor comes back as a new one.
- The conversation name is **rebuilt** from the visitor id (`web-` + exactly 32
  hex characters) by a `webGuestWorkDirName`, never sanitised from input.

### 4. The binding, and the origin

A channel gains a server-owned `web` binding
`{ widget, visitor, lastActiveAt, context? }`, its own field, for the reasons the WhatsApp design gave for not reusing `telegram`.
It joins `mergeChannels`' keep-rule, `guestConversationKey` /
`liveGuestKeys` (whose parameter types name only the two existing bindings, as
do the callers that derive a conversation's unit from that key), and the
mirror exclusions (never offered "Mirror to
Telegram", never picked up by the topic-creating loop).

The widget bridge connects to `/ws` with the internal cookie and its own
per-process secret, which yields its own connection fact and its own origin,
**`widget`** **[CALL]** (`web` already means the cockpit). It is never taken
from a frame. The origin lists are exact-match and an unknown origin is
dropped **in silence**, so each one is edited and tested: the context header's
gate in the `prompt` handler (`⟦widget · time · name⟧`), `ConnectionFacts` /
`connectionOrigin`, `promptAuthor`, the secret audit's `spawnActor`,
`promptEchoLabel`, the typed-language list, and the server's bare-slash-command
refusal (today WhatsApp-only) — and `context/pilot-prompt.md` gains
the sentence that tells an agent what a `widget` message is: a visitor of a
website, usually a stranger, read in a small chat box that renders basic
Markdown.

### 5. The socket, `/widget/ws`

Public, outside the password gate (like `/hooks/:id`), and **never `/ws`**.

- **One upgrade router.** The `ws` library aborts any upgrade whose path is not
  its own, so two path-bound servers on one HTTP server would kill each
  other's handshakes. Both become `noServer` behind a single `upgrade` handler
  that routes by path; `/ws` keeps its `verifyClient` exactly, and a test pins
  that. The heartbeat is started on both.
- Its own verifier: it ignores cookies, accepts `Origin: null` only (a real or
  absent origin is refused), and never goes through `requestAuthed` or
  `originAllowed`.
- `maxPayload` is 64 kB, and one address holds at most 10 sockets **[CALL]**.

Frames, all JSON:

- client → server: `hello { widget, ticket, token? }`, `message { text, context? }`,
  `answer { … }` (a reply to a dialog).
- server → client: `ready { title, welcome, placeholder, accent }`,
  `token { token }`, `history { turns }`, `working`, `text { markdown }`,
  `done`, `dialog { question, options, multi }`, `notice { kind, text }`,
  `reload`, `closed`.

Rules:

- `hello` with no token, or with one that is not honoured (decision 3), creates
  nothing and reads nothing: the box shows the welcome line.
- `hello` with an honoured token replays the conversation's history — the
  visitor's own messages and the agent's text blocks only. Tool calls, hidden
  prompts (cron, notifications), an operator's prompts from the cockpit
  **[CALL]** and the ledger block are never sent. A sleeping agent is **not**
  woken by a `hello`; the next `message` resumes it.
- Two tabs of one visitor are two sockets on one conversation; both receive
  everything.
- The first `message` is the admission (decision 6). A `message` on a known
  conversation is submitted to its agent; while a turn is running it is
  refused with a notice rather than queued **[CALL]**.
- Limits on one conversation **[CALL]**: a message is at most 4 000 characters,
  and at most 20 messages per minute.
- **Slash commands**, as on WhatsApp: the bridge neutralises a leading command
  (`neutralizeCommand`) so it reaches the agent as text, and the server refuses
  a bare one from this origin as a backstop.
- **Dialogs.** The server's `dialog` frame does not say what kind of question
  it is, and a permission prompt ("Do you want to proceed?") looks like any
  other. Only a question the agent asked on purpose is relayed: the bridge
  relays a dialog only when the last tool call it saw streamed is
  `AskUserQuestion`. Anything else is **declined automatically** — the
  refusing option is chosen, so the agent is told no and carries on rather
  than sitting wedged — the visitor sees nothing, and one line is logged
  **[CALL]**. When the bridge cannot tell, it declines.
- Notices are `guestNotice`'s lines (`door-full`, `pace-blocked`, `error`,
  `unresponsive`, `ended`), plus three new kinds this door needs: `busy` (a
  turn is running), `too-fast` and `too-long`.
- An operator typing in the cockpit drives the same session; the agent's reply
  reaches the visitor like any other.

### 6. Admission, and the ceiling

**Admission stays where it is: in the server's `start` handler**, which is
where `guestAdmitVerdict`, the hourly charge and `ensureExternalUser` already
run, because a bridge is not trusted to decide anything. The widget bridge
never runs the verdict itself (it would charge the hour twice). At the first
`message` of a visitor with no honoured token:

1. the bridge draws a candidate visitor id and sends `start` with it, the
   widget id and the client address (`clientAddress`, which already handles
   the reverse proxy) — three fields believed only from this bridge;
2. the handler refuses unless the widget exists and is enabled, the address is
   under `perAddress` new conversations per hour, and `guestAdmitVerdict`
   passes with the widget's `limits`, counted **per group** as today (two
   doors onto one group share one ceiling);
3. on `ready` the bridge sends the visitor their `token`; on a refusal
   (`GUEST_FULL_CODE`) the candidate id is discarded, nothing was provisioned,
   and the visitor gets `notice { kind: "door-full" }`.

A returning conversation is never subject to any limit. An IPv6 address is
counted by its /64 **[CALL]**.

Stated limits: the hourly counters live in memory, as today, and restart with
the server. And a robot that changes address can fill the hourly allowance
and keep real visitors out for that hour — the cost of having no captcha in
this version; the ceiling guarantees it stops at a refusal and not at a crash.

### 7. Lifetime, and retention

- An idle agent is reclaimed as today; its channel row, account and files stay,
  and the visitor's next message resumes it.
- Deleting the agent in the cockpit erases the conversation (account, home,
  temp files, media, secrets). The visitor's token still verifies; their next
  message is a **new** admission that starts from nothing.
- **Retention [CALL]:** a widget conversation with no activity for
  `retentionDays` (default 30) is ended automatically, through the same path
  as a manual deletion, so it is erased and its place in the ceiling is freed.
  A periodic sweep does it; each ending is logged in one line. This is the
  "retention sweep" the external-groups design left as its step 5, scoped here
  to widget conversations only — WhatsApp and Telegram conversations are not
  touched by this change.
- "Activity" is `lastActiveAt` on the binding: written at admission, at each
  visitor message, and at each prompt a member types into the conversation
  from the cockpit. It is stored on the row because nothing else records it
  (the transcript's last prompt may be a cron's), and because a time written
  at admission is always there to read — a conversation that never wrote a
  transcript still expires.
- A conversation that carries a schedule or a webhook is never swept
  **[CALL]**: someone set it up to keep working.
- The sweep **ends nothing when the channel list cannot be read**: that is
  "do not know", never "expired".

### 8. Context from the site

The site may give context before or after the box opens:

```js
window.shadokWidget = { context: { email: "ada@example.org", name: "Ada", plan: "team" } };
// or later: window.shadokWidget.setContext({ … })
```

- Shape **[CALL]**: a flat map of at most 10 keys, names `[a-zA-Z0-9_]{1,32}`,
  string values of at most 200 characters; anything else is dropped. The page's
  URL is added by the loader.
- **It is the visitor's input** — they control the page's JavaScript. Every
  value loses its control characters, its line breaks and the `⟦` `⟧`
  brackets before anything else: the context header only trims the speaker's
  name, so a line break in `name` would otherwise end the header and let the
  rest read as a line the server wrote (invariant 61).
- It travels with a `message` and is handed to the agent as a labelled data
  block ahead of the visitor's text — once, and again only when it changed —
  worded so the agent treats it as what the site **claims**, unverified.
- It is never a key, never used for admission, and never shown to the visitor.
  The `name`, when present, is what the context header and the cockpit show as
  the speaker; untrusted, display only.
- The block sits at one fixed, server-placed position (directly under the
  context header) and is stripped from the display **only there**, so a
  visitor typing a look-alike block in their message strips nothing.
- The current context is also stored on the binding, and that is what the
  cockpit shows to members — never a re-parse of the transcript.

### 9. The loader

`GET /widget.js?id=…`, public, short cache. The instance stamps it with the
widget's id and its own address. It draws the launcher, creates the frame on
first open, keeps the token, forwards context, and exposes
`window.shadokWidget.open()`, `.close()` and `.setContext()`. It shows an
unread mark on the launcher when a reply arrives while the box is closed and
the page is still open. It adds no dependency to the host page and touches no
global beyond `shadokWidget`. A disabled or unknown widget draws nothing.

### 10. Doors are configured from the group [OPERATOR]

A widget is set up **from its external group**, not from a global panel: the
group's settings show its doors, and "Add a web widget" there creates one
already pointed at that group. The form carries the remaining fields of
decision 1 (the profile picker reuses the door picker and its refusals), the
snippet with a copy button, on/off and delete. Admin-only. A group that is not
external offers no widget, and a mono-tenant or unmigrated instance says why
the feature is unavailable.

An instance holds as many widgets as its admin creates **[OPERATOR]**; several
may target one group, and then share that group's ceiling.

The WhatsApp door stays what it is in this change — one linked number per
instance, set up in its own panel. Several numbers, each with its own group,
is the operator's next project and gets its own design **[LATER]**; when it
lands, a group's doors list is where a number will be shown too.

## Room for signed identity [LATER]

Nothing here is built, but the shapes are chosen so it is an addition: the
token carries a version, the binding's `visitor` is an opaque string, and a
widget can later gain an `identity: "signed"` mode with its own secret, under
which the site's backend signs a user id and the visitor id is derived from it
instead of minted at random.

## Stated limits

- The Claude credential is not sealed from a guest's agent — the external
  design's stated limit, unchanged.
- Site-supplied context can be forged by the visitor; it is labelled as such.
- A script on the host site can read the visitor's token (decision 3).
- No captcha: see decision 6.

## Suggested build order

1. The widget record, its pure rules, the admin endpoints and panel.
2. The `web` binding, the `widget` origin, the bridge, `/widget/ws`, admission.
3. The frame and the loader.
4. Retention.
5. End to end on a throwaway multi-tenant instance behind HTTPS, with a real
   browser on a second origin: first message creates the account, a reload
   resumes, a second browser cannot reach the first's conversation, a site not
   in `origins` cannot render the frame, the frame cannot read the cockpit's
   storage, the ceiling refuses, deletion erases, retention ends.

## Docs that ship with it

`README.md` (the feature, the snippet, the limits), `docs/architecture.md`
(the door and the frame's sandbox), `docs/invariants.md` (the frame's opaque
origin; the token's bound), `CLAUDE.md` (new modules and endpoints), and
`context/pilot-prompt.md` (the `widget` platform).
