<div align="center">

<h1>shadok-ai</h1>

<h3>Many Claude Codes. One cockpit. And it wrote itself.</h3>

<p>Run <b>real</b> Claude Code sessions side by side,
on the Claude subscription you already pay for. When one of them has a question,
you answer it with a click — in the browser, or from Telegram when you are not
at the desk.</p>

<p>
<a href="https://www.npmjs.com/package/shadok-ai"><img alt="npm" src="https://img.shields.io/npm/v/shadok-ai?color=F5A524&amp;label=npm"></a>
<a href="LICENSE"><img alt="licence AGPL-3.0" src="https://img.shields.io/badge/licence-AGPL--3.0-7C6CF0"></a>
<a href="https://shadok.ai"><img alt="shadok.ai" src="https://img.shields.io/badge/shadok.ai-F5F0E6?labelColor=08090D"></a>
</p>

<p><code>npx shadok-ai</code></p>

<a href="https://shadok.ai"><img width="720" alt="The cockpit: three agents running in parallel, one of them asking a multiple-choice question that is answered with a click, then the diff it wrote" src="https://shadok.ai/demo.gif?v=4d87b75"></a>

</div>

**It does not stop at one.** An agent can start other agents — each with its own
branch and role — and it is told when one of its own finishes, blocks on
a question, or dies. Nothing else wakes it.

**It keeps working when you are not there.** Mirror an agent to a Telegram topic
and answer from your phone, one topic per agent — and a topic that was cut off
replays what it missed when it comes back, rather than quietly skipping it. Put a prompt on a schedule with a
**guard that runs without the model**: prints nothing, nothing happened, zero
tokens spent.

**It stays on a leash.** A profile is a role plus guardrails — forbid `git commit`
and the agent cannot commit. Secrets live in a vault outside your repository and
are injected only into the agents that need them. Quota gauges show the 5h and 7d
windows, and can hold an agent back when it is burning faster than the window
elapses.

**It wrote itself.** shadok-ai is largely built by agents running inside shadok-ai,
in isolation, landed as reviewed pull requests. The section below is what
that produced.

<div align="center">

<table>
<tr>
<td width="420"><a href="https://shadok.ai"><img alt="The cockpit: real claude sessions grouped by team, one open with its transcript" src="https://shadok.ai/shots/cockpit-teams.webp"></a><br><sub><b>One cockpit.</b> Real <code>claude</code> sessions, grouped by team.</sub></td>
<td width="420"><a href="https://shadok.ai"><img alt="The schedule panel: a prompt on a timer with a guard that runs without the model" src="https://shadok.ai/shots/panel-schedule.webp"></a><br><sub><b>On a schedule.</b> A guard runs without the model — quiet days cost zero tokens.</sub></td>
</tr>
<tr>
<td width="420"><a href="https://shadok.ai"><img alt="The profiles panel: roles with guardrails for each agent" src="https://shadok.ai/shots/panel-profiles.webp"></a><br><sub><b>On a leash.</b> A role sets the prompt, model, secrets, and commands it may not run.</sub></td>
<td width="420"><a href="https://shadok.ai"><img alt="The shared ledger: what sibling agents have resolved or decided" src="https://shadok.ai/shots/panel-ledger.webp"></a><br><sub><b>Shared ledger.</b> Parallel agents stop re-solving each other's work.</sub></td>
</tr>
</table>

<p><img width="280" alt="The cockpit on a phone: an agent's question with its option cards filling the screen, quota bars at the top" src="https://shadok.ai/shots/cockpit-phone.webp"><br><sub><b>From your phone.</b> The same live session your browser is watching.</sub></p>

</div>

## Quick start

```bash
npx shadok-ai
```

It **opens your browser** for you once the server is listening — at the port it actually landed on, which is not always 3789 (a busy port walks to the next free one). Only on the launch you asked for: an auto-update respawn never pops a tab. Skipped where it would make no sense — in a container, over SSH, or on a Linux box with no display — and `--no-open` turns it off.

**Prerequisites:** Node ≥ 20. shadok-ai drives the
[`claude`](https://claude.com/claude-code) CLI on **your** Claude subscription —
if it isn't installed, the cockpit installs it for you on the first agent launch
(`npm i -g @anthropic-ai/claude-code`; if that can't write the global dir it
tells you the one command to run). Either way you sign in to your Claude account
**once** on first use — that step is yours and can't be skipped (see below).
`tmux` makes agents survive the server restarting, so shadok-ai **auto-installs
it** at boot if it's missing (`brew` on macOS, `apt`/`apk`/`dnf`/`pacman` on
Linux — with `sudo` when not root). If it can't (no package manager, or a sudo
password it can't provide), it falls back to node-pty and tells you the one
command to run. `SHADOK_TMUX=0` skips all of that.

On the first run it asks once for an optional **Telegram bot token** (press
Enter to skip; you can add it later from the web UI).

| Flag | Effect |
|---|---|
| `--port, -p <n>` | HTTP/WS port (default 3789; falls back to the next free one) |
| `--no-telegram` | web-only; don't prompt for or use a bot token |
| `--no-open` | don't open the browser on launch |
| `--password <p>` | require this password to open the GUI (stored in config) |
| `--version, -v` · `--help, -h` | version / help |

## What you get

- **Channels** — one Claude Code session each by default, with [optional Codex agents](#running-a-codex-agent-optional). Renaming,
  grouping, and closing all sync live between the browser and Telegram: it's
  one list, server-owned, not two copies.
- **Rooms** — a channel with **no agent**, where people talk: same column,
  same groups, same chat, nothing running behind it and no quota spent. **＋ new
  room** under the agents; an admin can mirror one into a Telegram topic, and a
  message there lands in the room (commands answer that there is no agent
  here). Closing a room archives it: it leaves the list for everyone and its
  messages stay on disk. The column tells them apart at a glance —
  an **agent** is a round avatar with initials, a **room** a square slate tile
  with a speech bubble (and no presence dot).
- **Groups** — on a desktop the groups live in their own **left column**: pick
  one to narrow the agents pane to it, and the global tools (Profiles, Ledger,
  Secrets, Users, Security) stay in the header at the top; Telegram and the
  notification **Sound** live under the header **⋯** to keep the bar compact. Each
  agent is a round avatar with a presence dot (green ready, red working, hollow
  offline). A group's icon opens the icon picker: choose from the grid, type any
  emoji, or **type a word** (`rocket`, `bug`, `money`…) to search for one; its
  **＋** creates the new agent straight into that group — while it is being
  born its pane shows the pumping Shadok and the real startup steps ticking off
  (access to Claude, workspace, Claude Code) rather than a black screen. Dragging an agent onto a
  group files it there, dragging groups reorders them, and double-clicking a name
  renames it — a group can also be renamed by clicking its name at the top of the
  agents column. **Folders** arrange the agents INSIDE a group: *📁 new folder*
  (under *＋ new agent*) makes one in the group on screen, its ＋ makes a
  sub-folder, and folders nest up to 8 levels. Drag an agent onto a folder to put
  it inside, or onto another agent to sit beside it; drag a folder onto a folder
  to nest it, or between agents and chats to place it there — a folder no longer
  has to sit above them. A click folds a folder (folded, it shows the mood and agent count of
  all it holds); × removes it and what it held moves up a level. Folders are only
  an arrangement: they change nothing about who sees an agent or where it runs —
  a folder belongs to its group and is seen exactly by those who see the group.
  Whether a folder is folded is your browser's own choice. A question the agent asks shows as an *Approval requested* card. The
  whole cockpit is skinned like Microsoft Teams (grey light mode / near-black dark
  mode, the Shadok mark in the header). On a phone the tools sit in the ⋯ menu and
  the agents sheet lists every group.
- **Worktree isolation** — spawned agents get their own git worktree and branch
  by default, so parallel agents never collide. Work is never auto-discarded:
  an empty worktree is reclaimed on close, anything with changes or commits
  stays (and `Recover` reopens it).
- **Interactive dialogs** — the TUI's permission prompts and multiple-choice
  questions become clickable buttons in the chat, and an inline keyboard in
  Telegram. The card carries the prompt's own text too — what it will run or
  read, and Claude Code's warnings such as a read leaving the working directory
  through a symlink — so you approve what the terminal would have shown you.
  Questions whose answers are **not numbered** reach the chat too, which is how
  a screen like Claude Code's bypass-permissions disclaimer stops being
  something only the engine-room view can show you.
- **Bypass permissions mode** — picking it in ⋯ → *Permission mode* is your
  acceptance of Claude Code's own disclaimer, and shadok records it in each
  agent's home so no agent sits on a warning nobody is there to answer. It is
  recorded **only** when you choose that mode; every other mode leaves it
  untouched. Each isolated group — and each conversation of an External group —
  has a home of its own, so each gets the acceptance when it is created.
- **Thinking effort** — how hard an agent thinks before answering (`--effort`),
  set on a role in the Profiles panel and overridable per agent from its menu.
  Higher levels cost more tokens, and thinking tokens are billed even when they
  stay collapsed, so the picker says so. There is deliberately no thinking
  on/off switch: current models always think, and the settings that used to
  disable it are ignored by them — a toggle would change nothing.
- **Instance context** — a handful of lines every agent on this cockpit
  receives at spawn, ahead of its role: what the instance is for, who works on
  it, its language. On a new instance the lead agent asks two or three questions
  in its first message and writes it once; after that only a human edits it
  (version menu → **🧭 Instance context…**). Running agents see a change at their
  next reload. If it is still empty, **Ask general to draft it** runs the same
  short interview.
- **Agent profiles** — a named bundle of role prompt, permission guardrails
  (e.g. forbid `git commit`), model, and which secrets to inject. Applied at
  spawn, remembered across resume. A profile can also carry **MCP servers**
  (JSON, the CLI's `--mcp-config` shape): write a token as `${NAME}` and tick
  `NAME` under its secrets — the CLI expands it from the agent's env, so the
  value is never in the profile, in argv or in `~/.claude.json`. Put references
  in `env` or `headers`, not `args`: an expanded arg shows in the MCP server's
  own command line. Pasting a vault value instead of its name is refused.
- **A model per agent** — the creation form picks the model this one agent runs
  on, overriding its profile's, with a **long context (1M)** tick beside it.
  Pick a family (Opus, Sonnet, Haiku, Fable) and it follows Claude Code's
  releases, or fold out **Pin an exact version** — that list is read from the
  installed `claude` binary, so a model Anthropic ships appears on its own at
  the next Claude Code update, with nothing to maintain here. Leave it on
  *profile default* and nothing changes: no flag is sent at all. The choice is
  stored on the agent, so a resume or a restart keeps it, and the quota gauge
  meters it against the window it actually asked for.
- **A default model for the machine** — ⋯ → the version menu → *Default model*,
  beside the permission mode. It writes Claude Code's own `settings.json`, which
  is already the last step of the resolution chain (**agent → profile →
  machine**), and applies at each agent's next spawn. Agents that carry no model
  of their own simply follow Claude Code's default, which tracks the newest
  model — so this is for **pinning** one, not for getting the latest. In
  **multi-tenant**, where each agent runs as its own OS user with its own home,
  the server passes this pin explicitly to those dropped agents (their home's
  `settings.json` carries no default of its own), so one *Default model* choice
  reaches every group — commons and private alike — not only root's own agents. Eight roles ship with it: a lead that
  delegates, a dev, a QA agent that writes the failing test and cannot fix the
  code it covers, a release agent that prepares a deployment and leaves the
  trigger to you, a product agent that writes the spec instead of the change,
  and three go-to-market roles (paid, organic, support). Each one is yours to
  edit, and a role you delete stays deleted.
- **Which account, and when it expires — and re-login before it does** — the
  version menu shows the Claude login this cockpit runs on (its email and
  subscription) and when its sign-in **expires** — i.e. when a re-login will be
  needed. The timestamp is read from Claude Code's own credentials store, never
  the token itself; the short-lived access token refreshes on its own, so the
  figure shown is the session deadline, not that rotation. A **↻ Re-login to
  Claude** button right there signs you in again without waiting for the lapse,
  and in the last **48 hours** (or once it has lapsed) a reminder **banner**
  carries the same one-click re-login — so your agents never quietly start
  hitting `401` because nobody renewed the session. On a multi-tenant instance
  the rows describe what the **agents** authenticate with (the long-lived token
  or their space's claude.ai login, and its expiry) rather than the server's own
  sign-in, and the re-login button renews that credential.
- **Secret vault** — stored under `~/.shadok-ai`, never in your repo, injected
  as env vars into the agents that need them. Add or **update** a secret from the
  panel, tick the **profiles** it should feed right there, and reload the running
  agents on those profiles in one click so a rotated value takes effect now.
  On an existing secret's card, the *Shared with* / *Injected into* chips **are
  the save**: a tick is written straight away, and a refused one goes back to
  what the cockpit holds with the reason on the card — there is no Save button
  to forget. (Only the creation form waits, since a secret must exist before it
  can be bound to anything.) On
  an instance with groups, **Any profile** feeds a secret to every agent that can
  read it, whatever its profile (only a person can pick it, not an agent). An
  agent that **obtains** a credential (a CLI login, a key it just provisioned)
  can add it to the vault itself so the next agent doesn't start from nothing —
  write-only, the value piped in rather than typed as an argument, and never
  overwriting an existing name without you saying so. It can also **attach that
  secret to its own profile** and reload itself to pick it up — and, when it
  provisioned the credential for ANOTHER role, name that role in the same
  command (`--profile Importer`, repeatable). Both are limited to the moment of
  creation, when it is the only one holding the value: a value you typed, one
  another role stored, and **re-binding an existing secret** all stay yours to
  do from the panel. The role an external door's guests run on is refused
  outright — they all share it, so a credential there is one handed to every
  stranger — and a guest's own agent names no role at all.
- **OAuth sign-ins from another machine** — an MCP or CLI sign-in ends on
  `http://localhost:PORT/…`, which your browser cannot reach when the agents run
  in a container or on a remote box. Paste that failed address under *Finish a
  sign-in* in the Secrets panel (`POST /oauth-relay`, web UI only): the cockpit
  opens it on the agents' machine. Loopback http addresses with a port only,
  and only a callback (`code=`, `state=` or `error=` in the query); the
  cockpit's own ports and well-known local services (debuggers, Docker's API,
  databases) are refused, and only the listener's HTTP status comes back.
- **Scheduled prompts** — give a channel a recurring prompt (every N minutes, or
  daily at HH:MM in a time zone you choose, optionally only on some days of the week) for monitoring and reporting. Each
  schedule can carry a **deterministic guard command** that runs *without the
  model*: prints nothing → nothing to report, the agent is never woken and the
  run costs **zero tokens**; prints something → that output is prepended to the
  prompt and the agent runs. A watcher that is quiet most of the day costs
  nothing most of the day. The guard runs with the target agent's profile
  secrets, so an agent may put one only on itself (a person may guard any agent
  they can drive). Each schedule in the ⏰ popin has a **▶ Run now** button —
  test a new one without waiting for its slot; its next run stays where it was —
  and shows when it runs next and how its last run ended. A schedule belongs to
  its agent: **closing the agent deletes its schedules** (and its webhooks) —
  the confirmation says how many, since that cannot be undone. An agent that is
  merely idle or asleep keeps them; waking it is what they are for.
- **Webhooks** — let an outside system (CI, a form, a monitoring tool, Zapier…)
  wake an agent with an HTTP call, the event-driven twin of a schedule. Create
  one in the agent's **⚡ Webhooks** popin (the ⚡ icon in its bar, beside ⏰;
  name + the prompt to run); you get a URL and a secret token, shown **once**:

  ```bash
  curl -X POST https://<your-cockpit>/hooks/<id> \
    -H 'Authorization: Bearer whk_…' \
    -H 'Content-Type: application/json' -d '{"status":"failed"}'
  ```

  The call answers `202` at once and the agent runs in the background with your
  prompt, followed by the request body (≤16 kB, labelled as **untrusted** data —
  it never speaks for you). Calls to the same webhook are queued and run one
  after the other; a busy agent is retried for ~10 min. A sender that can only
  take a URL may pass `?token=…` instead of the header. Pause, rotate the token
  (↻) or delete it from the same popin. An unknown id, a paused webhook and a
  wrong token all answer the same `404`. Closing the agent deletes its
  webhooks: the URL stops answering and the token is dead.

  **An agent can give itself a webhook**: ask it ("tell me when the form gets a
  submission") and it creates one with the `shadok-scheduler` skill, then hands
  you the URL and the token. It can only open one **on itself** — never on
  another agent —, at most 5 of its own, and the popin marks them *created by
  the agent*. That is what lets a guest's agent (open DMs, where nobody sits in
  the cockpit for that person) wire an outside service by itself. The URL it
  gives is the address the cockpit was last opened at in a browser;
  `SHADOK_PUBLIC_URL=https://…` sets it explicitly. `SHADOK_AGENT_WEBHOOKS=0`
  goes back to webhooks only a person can create.

  **Signed webhooks — a sender that may give instructions.** By default
  everything in a call is untrusted data. An admin can approve a sender as a
  **trusted source** (version menu → *Trusted webhook sources…*): shadok
  generates its key, shows it once, and you choose which groups' agents may use
  it (none by default). A webhook then names it (the panel's *Trusted source*
  field, `trustedSource` on `POST /webhooks`, or `webhook.mjs add --source`),
  and from that moment **only signed calls are accepted**:

  ```
  POST /hooks/<id>
  Authorization: Bearer <the webhook's token>
  X-Shadok-Timestamp: <Unix time, seconds>
  X-Shadok-Delivery: <id of this send: letters, digits, . _ - , up to 128>
  X-Shadok-Signature: v1=<hex HMAC-SHA256(key, "v1:<timestamp>:<delivery>:<webhook id>:<raw body>")>

  {"instructions": "…", "data": …}
  ```

  `instructions` (text, ≤8000 characters) reaches the agent as something to
  follow; `data` (optional, any JSON) stays fenced and untrusted. No other field
  is allowed. The HMAC key is the whole `whs_…` string, and the signature covers
  the body bytes exactly as sent. Test vector (the key is fictitious):

  ```
  key        whs_test_key_0000000000000000000000000000
  timestamp  1767225600
  delivery   send-0001
  webhook id 11111111-2222-3333-4444-555555555555
  body       {"instructions":"Summarise the message.","data":{"event":"mail.received","id":"42"}}
  signature  v1=172e08f152723083bb958605aa0ac4256c2749c5c7c8e258ad6e103d8dae98d3
  ```

  | Answer | When |
  |---|---|
  | `202` | accepted; `duplicate: true` if this delivery id was already accepted in the last 24 h (no second turn) |
  | `401` | signature missing or wrong, or timestamp more than 5 minutes off |
  | `403` | the source is disabled, deleted or not allowed to this agent's group |
  | `400` | not a JSON object, unknown field, `instructions` missing or not text |
  | `413` | `instructions` too long |

  `404` and `429` keep their meaning. `202` means accepted, not run: as for any
  webhook, a turn that then fails (pace guard, agent gone) is not retried, and
  resending the same delivery id is ignored. Rotate without a cut: *New key*,
  move the sender, *Retire old key*. Disabling a source or retiring a key also
  drops the signed calls still queued. The instructions received are kept (last
  5) in the webhook's panel. Whoever holds the key can instruct every agent
  wired to the source — it grants those agents no extra permission. Note the
  limit: on an instance where agents run as the cockpit's own user, the key
  files are protected from other users, not from those agents.
- **Per-agent stats** — the agent's ⋯ menu has a **📊 Stats** view: token usage
  over the last hour / 24 h / 7 days / 30 days, in two columns — **not cached**
  (input + output) and **cached** (cache read + cache write), each with its own
  split underneath — then the total with its cached share, and a **notional cost**.
  That cost is *notional* — shadok runs on your Claude **subscription**, not the
  API, so nothing is billed per token; the figure is what those tokens would cost
  at Anthropic API list prices, a way to compare agents rather than an invoice. It
  also shows how long the agent has been **up** (session age, which survives
  restarts), when it **last respawned** (the running process's start), and the
  **model** it runs on — both what it is *set* to (the pick, the profile's, or
  the instance default) and, after its first reply, the concrete model that
  actually produced its **last message** (`set → actual`), read from the
  transcript. That last-message model is the only place the real model is
  observable: the *setting* is empty for "Claude Code's own default", so an agent
  on the default shows which model it resolved to only this way. For a glance
  without opening Stats, the agent's **⋯ menu header** shows the same
  `set → actual (last message)` on its 🧠 line, together with the
  **context-window gauge** (`📊 Context NN%` + a bar) — the gauge used to sit as a
  thin line on the channel row and now lives in the menu, where there is room for
  a number beside it. The
  figures are the **real** per-message counts the API reported (only the *cost* is
  notional), and they include the agent's **subagents** — the Task-tool children
  write their own transcripts, so a delegating agent's true total is mostly there;
  it is attributed back to the parent. Scope is each agent's current session (not
  earlier resume files). The header **⋯** menu has the **instance-wide total**,
  which is the instance's real consumption, not just its open agents': the
  server keeps a compact **usage record** (`~/.shadok-ai/usage/<instance>.json`,
  usage folded into 5-minute buckets that coarsen to hours then days with age —
  a few hundred kB a year) that survives a closed agent, a new session and
  Claude Code deleting old transcripts (after 30 days by default). On its first
  run it recovers whatever transcripts of the instance are still on disk, so
  history starts about 30 days back; the panel says from when it counts. Every
  agent you can see counts — a closed one by the group it was last in, and one
  the record never saw as an agent only for a viewer who can see every group.
  It reads only the instance's own project dirs (launch dir, agents' dirs,
  worktrees), never a `claude` run by hand elsewhere on the machine.
- **Agents that report back** — an agent that launches other agents is told when
  each one finishes, blocks on a question, or dies. It hears about **its own**
  children and nothing else, so a busy channel never wakes it. What arrives is
  the child's own summary plus pointers (branch, diff link) — never the diff
  itself, which on a large session costs far more than it is worth. The link is
  set automatically at spawn; you can also change it by hand: an agent's tab
  menu cuts it from **either** end — the
  child's own "Detach from…", or, on the parent, "Children reporting here…" to
  drop an agent whose reports you no longer want. An agent can do the same over
  the CLI with `pilotctl set-parent <id> <parent|none>`.
  The agents column **draws the link as a tree**: the agents an agent launched
  sit indented under it, and the ▾ count on its tab folds them away (folded, it
  carries the mood of what it hides — a child waiting for an answer still
  shows). Nothing is arranged by hand and nothing is stored: the tree follows
  the link. An agent launched by another is **born beside it** — in its folder,
  and in its group where groups are only an arrangement (on a multi-tenant
  instance the group stays the isolation policy's choice) — so it shows up under
  its parent instead of at the bottom of the list. It never overrides where you filed an agent, though — a child you
  put in another folder or group stays there, and when a parent is closed its
  children simply move up a level.
- **Quota gauges + pace guard** — 5h and 7d subscription usage, with an
  optional block when you're burning faster than the window elapses (any
  message can force through). An admin can switch the guard off for the whole
  instance (version menu → *New agents* → *Pace guard*, `POST /pace-guard`):
  messages are then never held back and auto-retries never wait, while the
  gauges keep showing usage.
  On an instance whose agents run on a long-lived `setup-token` (multi-tenant),
  that token cannot read usage (it is scoped `user:inference` only), so the gauges
  stay blank unless you add the **usage gauge login**: version menu → *Set up
  usage gauge login…*, then sign in with the account whose usage you want shown.
  It is a separate, optional claude.ai sign-in kept in its own config dir
  (`~/.shadok-ai/gauge/<instance>/.claude`) and used only for the gauges —
  agents never see it. Shadok keeps its access token fresh on its own, but
  Anthropic fixes the sign-in itself at about a month and refreshing never
  extends it, so you re-login roughly **monthly**; a banner reminds you 5 days
  before. Not configured = nothing changes. File credential store only (Linux,
  Docker); on macOS the row is hidden. Endpoints (admin): `GET /usage-gauge`,
  `POST /usage-gauge/login`, `POST /usage-gauge/code`,
  `DELETE /usage-gauge/login` (cancel), `DELETE /usage-gauge` (remove).
- **Notifications** — favicon, title badge and an optional sound when an agent
  needs you. It only blinks when the tab is hidden *and* an unmuted channel is
  actually waiting. Mute a single agent from its menu, or **mute the whole
  instance** from the version menu (*Mute this instance*): the favicon never
  changes, no badge, no blink, no sound — for every agent and every tab, saved
  per instance like the cockpit's name and palette.
- **Engine room** — the raw TUI screen, live, with clickable keys, for anything
  the chat can't express. With tmux there is also an **experimental real
  terminal** (xterm.js over the pane's byte stream) when a snapshot isn't enough.
- **Voice notes on Telegram** — send a voice message to an agent's topic and it
  is transcribed locally, then acted on. What was understood is echoed back
  first (`🎙 « … »`), so a misheard instruction is visible before it runs —
  and the agent is told the words were **spoken**, so it asks about an odd
  file name or branch instead of acting on a mishearing.
  Transcription is installed **on first use** — a static ffmpeg, whisper.cpp and
  a 181 MB model — and the topic says so rather than going quiet for minutes.
  **Which model transcribes is a setting** (version menu → *Voice notes*, admin):
  *Small* (the default, fastest), *Medium* or *Large v3 turbo* (slower, and
  clearly more accurate outside English — the menu says by how much). Picking
  one downloads it in the background and shows the progress; until it has
  arrived, the model that was working keeps transcribing.
  **The language** is detected from the audio. When that detection is unsure
  and disagrees with what you have been typing in the conversation, or with
  your browser's / Telegram's language, the clip is transcribed again in the
  expected one — a confident detection always stands, so switching language
  still works. *Spoken language* in the same menu can instead pin one language
  for the instance, or leave everything to the audio.
  Every download is checked against a SHA-256 pinned in `src/whisper.ts`
  (ffmpeg per platform, the whisper.cpp source, the model at a fixed Hugging
  Face commit); a mismatch is refused. The three models of the menu are pinned;
  an operator can still run another with `SHADOK_WHISPER_MODEL=<file>` +
  `SHADOK_WHISPER_MODEL_SHA256=<hex>` (without the hash it is refused), used
  whenever nobody chose one in the menu.
  Set `SHADOK_WHISPER_DIR` to a directory shared between containers and one copy
  serves them all.
- **Dictate a prompt on the web** — the 🎙 button beside *Send* uses the
  browser's own speech recognition (Chrome, Edge, Safari): the words appear in
  the composer while you speak, in the language of the conversation, **editable
  and never auto-sent** — click to start, click to stop. The audio goes to the
  browser's maker, not to your server. A browser without speech recognition
  (Firefox) shows no button; a recogniser that fails says why (no microphone,
  no network to its speech service…). The local model above is for voice notes
  only.
- **Videos on Telegram** — share a video (or a GIF, or a round video note) and
  the agent actually sees it: shadok pulls a handful of stills out of the clip
  for it to look at, and transcribes the sound when there is speech. Both run
  on the same locally-installed toolchain as voice notes, so nothing leaves the
  machine. Clips longer than two minutes keep their stills and the prompt says
  the audio was left unheard — ask and the agent can listen. Telegram caps what
  a bot may download at 20 MB; past that you get a clear notice instead of
  silence.
- **Choose where the bot works** (admin, Telegram panel) — **Where the bot
  works** has three answers. **Board group** is the default and leaves
  everything as it was: a group you pair with `/setup <code>`, one topic per
  agent, and private messages that belong to you alone. **Board group + open
  DMs** adds the door below to it. **Open DMs only** removes the group
  entirely: a group that adds the bot is told it only works in private,
  `/setup` is refused everywhere, nobody pairs — and your own private chat with
  the bot becomes one guest conversation among the others, with no commands.
  Updating changes nothing on its own: an instance that never touched this
  reads as **Board group**.
- **Open the bot to other people** (admin, Telegram panel, privileged
  deployment only) — normally the bot's private messages belong to you alone and
  anyone else is told it is private. Pick **Board group + open DMs** (pair the
  bot's DMs first — **Pair Telegram**, then `/setup <code>` in a private chat
  with it; you do NOT need a board group) or **Open DMs only** (no pairing at
  all), then a **group**
  (**Private**, or **External** — where each conversation gets its own OS user,
  sealed from the other guests) and a **profile**: anyone who writes to the bot
  then gets their own agent instead, on that profile, inside that group, and
  always the same agent for the same person. The profile is what decides the job — support, a front
  desk, whatever you set up — and its guardrails are what those people are
  driving, so choose it deliberately. You read and take over those conversations
  from the cockpit, in that group; the group runs under its own Unix user, and
  only its members see it, so whoever you add to the group can read them too.
  Opening the bot is enough to be greeted: Telegram's own **START** button
  wakes that person's agent, which introduces itself in the words its profile
  gives it — so the welcome is something you write, by writing the role. If you
  delete someone's agent from the cockpit, their next message simply starts a
  new one.
  Each person's agent works in **its own folder**, named after their Telegram
  id, inside that group's home — so what one agent remembers about the person
  it is talking to (Claude Code keeps a project's memory per directory) is not
  loaded by the next person's agent. Said plainly, because the FOLDER is not a
  wall **in a Private group**: they all run under the SAME Unix user there, so an
  agent that goes looking can still read its neighbour's folder. It stops the
  accident, not a determined agent. **An External group is where that becomes a
  real wall**: one Unix user per conversation, its own home, its own files and
  attachments, created the first time that person writes and kept for as long
  as their agent exists (an idle agent that was put to sleep still exists).
  **Deleting someone's agent there erases their conversation**: the account, its
  home, its attachments, its temp files and the secrets they handed over. If
  they write again they start from nothing, under a fresh account. Deleting the
  group does the same for every conversation it ever admitted.
  What **is** a wall in both is the cockpit's own API: a guest's agent is boxed to its
  own conversation, so it cannot see, drive or diff another guest's agent, reads
  no secret and no shared ledger row, obtains no connected account, and can
  start no agent of its own. That holds whatever group they share.
  They can talk and answer their agent's questions, and nothing else: no
  command reaches the bot. Two things worth knowing before you open it — every
  conversation is a real agent that stays resident, and they all draw on **your**
  Claude subscription.
  There **is** a ceiling, and it is not a queue: **200 conversations at once**
  and **30 new people an hour**, counted per group — so two doors onto one group
  share one ceiling. Someone turned away is told in one line that nothing was
  opened and to come back later; their message is not queued, and a person you
  are already talking to is never turned away, whatever the ceiling says. Change
  it per door with `limits` on the guest setup — `PUT /telegram`
  (`{"guests": {…, "limits": {"live": 400, "perHour": 60}}}`) or
  `PUT /whatsapp/guests` (`{…, "limits": {…}}`); `{"limits": {}}` goes back to
  the defaults. The panel has no field for it yet, and saving from the panel
  leaves what you set alone. Go back to
  **Board group** and every such conversation is closed at once.
- **Link to a message** — every message (yours and the agent's, and a **room**'s
  too) has a link icon beside the copy icon — both bare icons, their words in a
  tooltip on hover; a click turns the icon into a ✓. It copies a URL like
  `…/a/<session>#msg=<id>` for an agent, `…/#room=<room>&msg=<id>` for a
  room; whoever opens it — someone who already has access to this cockpit, after
  the usual sign-in — lands on that conversation, scrolled to that message,
  highlighted. The message lives in the URL's `#` part, so it never reaches the
  server or a proxy log. The agent's id sits in the path on purpose: pasted into
  Slack, WhatsApp, iMessage or Telegram, the link **previews** as a card naming
  the agent and the cockpit (`/share/card.png`, generated on the fly in the
  cockpit's colour) — and that is all it reveals, to anyone holding the link:
  never a message. Older `#agent=<session>&msg=<id>` links still open. A message
  older than the history shown, or a conversation that was closed, says so
  instead of opening somewhere else.
- **Link to an agent or a room** — the address bar follows the open
  conversation: `…/a/<session>` for an agent, `…/r/<room>` for a room, `/` when
  none is open. Copy it from the browser, or use **Copy link to this agent** /
  **Copy link to this room** in the tab's ⋯ menu, and whoever opens it (after
  the usual sign-in, and only if they have access to it) lands on that
  conversation. Switching agents adds a history entry, so the browser's Back
  and Forward buttons move between the conversations you opened.
- **Who wrote each message** — every bubble opens with a round chip: the
  person's initials on their own colour (stable across devices, the palette the
  agent tabs use), the Shadok for the agent and for the cockpit's own messages.
  On the left (the agent, other people) the written name follows the chip
  ("Ada · telegram"); your own prompts, on the right, show the chip alone. Your
  own chip uses your account's name, or a plain silhouette in a cockpit with no
  accounts.
- **Run the command an agent asks you to** — when an agent writes `! cmd` for
  you to run (typically because it cannot), a ▶ run button sits right on that
  command's code block, beside its copy button — so it runs where it was
  written, not in a list below. On a line of its own the space is optional, so
  `!/path/to/script.sh` gets the button just like `! /path/to/script.sh`. (An
  inline `` `! cmd` `` with no block of its own still gets a button under the
  message — there the space is required, so a stray `` `!important` `` in prose
  is never mistaken for a command.) It runs in the agent's shell after
  a confirmation showing the exact command, and is refused for anything but your
  browser, since shell mode sits outside the agent's guardrails. The command and
  its output stay in the chat, reload included — as does one you typed yourself
  in the terminal view.
- **Provide the variable an agent asks for** — when an agent names a missing
  credential in code (`` `HUBSPOT_TOKEN missing from the environment` ``), a
  **+** sits right after it: one click opens the secret vault with the name
  filled in and the agent's profile ticked, so you only paste the value — and
  on *Add* **that agent is reloaded for you**, since a value only reaches a
  process at spawn. Three cases it declines to do silently: an agent **mid-turn**
  is offered instead of cut short (a reload is a respawn: the history is kept,
  a running turn is not), an agent that **no binding feeds** is named so you can
  tick a profile rather than restart it for nothing, and a **stopped** one needs
  nothing — it reads the vault when it next launches. Any other live agent on a
  profile that receives the secret is still offered, with a count of those
  mid-turn. Only
  names that look like a credential or a connection setting get one (`…_TOKEN`,
  `…_KEY`, `…_URL`, `…_ID`…), never `NODE_ENV` nor shadok's own `SHADOK_*`.
- **`/` commands** — type `/` in the composer and a menu lists the Skill
  Factory skills the agent has (`/name:name`). ↑/↓ to move, Enter or
  Tab to complete, Escape to close (`GET /commands?session=`). Any other
  Claude Code command still works when typed in full. A message that starts
  with a command goes to the agent bare, without shadok's context line or
  ledger update ahead of it, since Claude Code reads a command only when `/`
  comes first.
  The ✦ button beside the paperclip opens the same menu without typing, like
  an emoji picker: the chosen skill goes in **front** of what you already
  wrote (which becomes its argument), replacing a command already there.
- **Files you hand an agent** — paste or drop a file into the composer, or pick
  one with the 📎 button beside it (an image, a PDF, a CSV…), and it becomes a **chip** above the text box: a
  thumbnail for an image, a named tag for anything else, each with a ✕ to
  remove it. On send, an image shows **inline in your own message bubble**;
  under the hood the agent still receives it as an `[Attached …: path]` line,
  the same format Telegram uses, so nothing about how the agent reads it
  changes. If the agent is mirrored into Telegram, the file is **posted into its
  topic too** — a photo as a photo, anything else as a document — so whoever is
  reading there sees what you sent instead of a path. A message can be attachments alone, with no words. The files are
  served back to the browser by `GET /media/<name>` from the same directory
  Telegram attachments land in. On a multi-tenant instance each group has its own
  media directory (`/media/g-<group>/<name>`), readable only by that group's
  agents and served only to people who can see that group. Every agent is
  started with that directory as an extra working directory (`--add-dir`), so
  it reads what you sent **without asking for permission** — and nothing is
  written into its project or worktree. An agent started before this change
  needs one *Reload agent* to pick it up.
- **Files an agent hands you** — when an agent's result IS a file (a report, an
  export, a screenshot, an archive) it arrives as a download card in the chat,
  inline if it is an image, and as an upload in the Telegram topic. It goes
  through shadok's own `shadok-files` skill rather than depending on the
  harness's file tool, which is **not on every agent**: a long-lived agent keeps
  the Claude Code binary it started with, so one older than that tool would
  otherwise just print a local path you cannot open. **Artifacts are denied**
  cockpit-wide for the same reason — a page on claude.ai is not the file you
  asked for (`SHADOK_ALLOW_ARTIFACTS=1` lifts it).
- **Agents can ask an admin for help** — an agent stuck on something only a
  human can fix (a Linear token that expired, no access to the Slack token it
  needs, a Claude API key answering 401, a bug) files a report through the
  `shadok-report` skill instead of failing silently. Every admin gets a badge
  and a sound on the **Reports** button (🚩 in the header), and the Telegram
  owner gets a DM. The panel shows each report with what the agent was doing,
  merges a repeated failure into one card (`×3`), opens the vault on the
  credential named (`--secret LINEAR_API_KEY`) and lets you mark it resolved.
  Agents never put a secret's value in a report, only its name.
- **Photos and videos, viewable** — an image or a **video** (mp4/webm/mov…) in
  the chat renders inline (a video gets a real player), and clicking a photo
  opens it full-size in a lightbox. The 🖼 button in an agent's bar opens a
  **media gallery**: a grid of every photo and video in that conversation —
  click a thumbnail to view or play it full-size, then back to the grid. Videos
  are served with HTTP range requests so they seek and stream instead of
  downloading whole.
- **Compaction summaries, folded away** — when Claude Code runs out of context
  it compacts the conversation and writes a long "This session is being
  continued…" summary as the first message of what follows. Shown in full it
  buried the chat, so the cockpit folds it into a collapsible **Context summary**
  box: collapsed by default, one click to read it, capped and scrolling even when
  open. It is still real history — just out of the way.
- **Skill Factory**: the flask icon in the header switches the cockpit to the
  **Skills** page, with a slide; click it again to come back. Write a Claude
  Code skill together, people and agents alike, and share it with the people
  and groups that need it.
  - **The list.** Every skill with its tags, who it is shared with, whether it
    is saved or carries draft changes, where it is used, and how many times it
    ran this week. It can be filtered by tag, by "shared with" and by status
    (draft changes, unused, feedback, archived). Ticked rows can be shared,
    tagged or archived in one go.
  - **The detail panel.** Its numbers, the agents that have it (group by group:
    each agent and its runs), the agents that **run it on a schedule** (a cron
    whose prompt names it, or a scheduled run that called it — click the agent
    to open it), the secrets agents running it get, and its feedback.
  - **From the agent's side.** The ▯ button in an agent's bar opens its info
    panel: its directory and profile, the skills it has (runs this week, ⏰ how
    many on a schedule), and its schedules with the skills each one uses. Click
    a skill to open its card in the Skill Factory. The ⏰ Schedule panel shows
    the same thing under each schedule ("Uses ✦ skill"), one click from editing it.
  - **Creating.** The new-skill form asks for a **name** (what people see) and
    a **technical name** (what agents call it, `/name:name`), proposed from the
    name until you type your own. Choose it then: it is the skill's repository
    and plugin name, so it cannot be changed afterwards. A name already taken
    gets a number (`-2`, `-3`…), and the form says so before you create it.
  - **Renaming.** Click a skill's name at the top of its editor to rename it
    (Enter saves, Escape cancels). Only the displayed name changes: agents keep
    calling it by its technical name, so attached agents are not disturbed.
  - **Sharing.** A skill is shared with **only me**, with **one or more
    groups**, or with **everyone**, and that is where it runs: every agent
    of those groups has it (everyone: every agent; only me: only the agents you
    created, and nobody else sees it). A skill is never given to an agent one
    by one, and having it grants nothing beyond the existing rights: each
    group's own acceptance and the secrets approved for it.
  - **Editing**, on one screen. The skills are listed by name on the left. In
    the middle, the skill reads as one document: *When to use it*,
    *Instructions*, *Needs*, with the scripts folded away for developers. On the
    right, **change it by prompt**: a `Shadok-Skillsmith` agent edits, tests and
    pushes, and its changes show up in the document. Two buttons, no versions
    to manage: **Save draft** keeps your edits while agents keep running the
    last saved skill, and **Save** makes it what they run (`POST
    …/publish`) in every group it is shared with that you belong to (a group
    you cannot see accepts it when one of its people saves). Idle agents already running it reload onto it at once; the
    others pick it up at their next reload.
  - **Running.** A saved skill is loaded (with `--plugin-dir`, as
    `<name>:<name>`) by every agent it is shared with. To run it on a schedule,
    set the schedule from the agent (its cron), not from the skill. Agents
    report problems with `factory.mjs feedback`.
  - **Secrets travel by name, and only once you approve them.** A saved skill
    asks for the secrets it declares, plus any vault name its code reads. Save
    lists those names and asks you
    to approve them; agents receive only the names you approved. A save or push
    holding a vault value is refused, and so is a push carrying a symlink or a
    submodule.
  - **Also:** import from `~/.claude/skills`, make a variant, archive.
  - Design: `docs/superpowers/specs/2026-10-29-skill-factory-design.md`.
- **Diff panel** — what an agent actually changed, against its base.
- **What an agent left running, on its tab** — a turning ⏳ for background
  shells, a still 👁 for monitors, each with its count past one. Claude Code
  knows about both and says so in its own footer; the cockpit passes it on, so a
  script an agent left behind — the ones that wake it up later, and the ones
  nobody will ever collect — is visible from the outside. Monitors matter most
  here: a persistent one runs for the whole session and never ends on its own.
- **Context sent** — a collapsed block at the head of every conversation showing
  what shadok added to that agent: its role, its guardrails and permission mode,
  the **names** of the variables injected (never the values), the cockpit prompt.
  It also lists the **capabilities** shadok installs — the skills that let an
  agent start other agents, schedule its own prompts or store a credential —
  by description, since that is what Claude Code actually holds in context.
  Captured **at spawn**, so it is what the running process was actually given —
  not a recomputation that would quietly show today's profile. Also on the ⋯
  menu of each channel. It says plainly that it is shadok's half: Claude Code
  adds its own context, which shadok never sees.
- **Reload-to-apply indicator** — an agent's context is fixed **at spawn**, so a
  long-lived one can drift behind the cockpit: the pilot prompt or its guardrails
  changed, a new skill was seeded, its injected auth token aged past a week
  (so its own calls start failing silently), or Claude Code itself updated. The
  cockpit detects this by **comparing what the running process actually got
  against what a fresh spawn would give it** — a content comparison, not a
  version number, so a release that changed nothing relevant raises nothing, and
  a profile edit that bumped no version still does. A `↻` lights up on the agent
  (hover for the reasons) and the **version menu** shows *Reload N agents to
  apply changes*; a reload respawns each one in place, keeping its history.
  A changed role or pilot prompt really reaches the respawned agent: Claude Code
  replays the system prompt it recorded for a conversation on every resume, so
  when that record no longer holds the current text the cockpit resumes with
  `--system-prompt-snapshot off`, and the history is kept.
  **You don't have to click it**: the cockpit applies it by itself as soon as the
  agent has nothing to lose — no turn running, no question waiting, nothing in
  its input box, no background shell or monitor, no child notification queued —
  and has been quiet for two minutes (the ↻ tooltip then says so).
  One agent at a time, no nudge afterwards, and at most once per 30 minutes per
  agent so a change that does not stick cannot loop. A message you send while
  the respawn runs waits a few seconds for it instead of being refused. Clicking
  still reloads at once; `SHADOK_AUTO_RELOAD=0` turns the automatic part off.
- **A failed Claude Code self-update is installed for you** — when an agent's
  footer says *Auto-update failed* (typically an agent that runs as a user who
  cannot write the global npm directory), the server checks the registry and,
  if a newer Claude Code exists, installs it once for the whole machine; the
  agents then reload onto it one at a time through the automatic reload above.
  Never two installs at once (one in flight per server, plus a lock file shared
  by every server on the host), nothing retried for an hour after an install
  or 30 minutes after a failure, and an agent still on the previous binary
  counts as "needs a reload", not "needs another install". A footer saying
  *Update installed · Restart to apply* reloads the agent the same way.
  `SHADOK_CLAUDE_AUTO_INSTALL=0` turns it off (the ⚠ button still works).
- **An agent that stops listening restarts itself** — Claude Code's terminal can
  stop taking input while the process behind it stays alive (an upstream bug;
  nothing on screen shows it). When a message cannot be typed into an agent for
  that reason, the cockpit restarts it and delivers the message again, once:
  you see a slower answer, not an error. It never does this while a turn is
  running or a question is waiting, and at most once per ten minutes per agent.
  If the restart does not help, the sender is told the truth — the message was
  *not* delivered and sending it again will not help — and the admins get an
  agent report (the Reports badge, plus a Telegram DM to the owner).
  `SHADOK_SUBMIT_RECOVERY=0` turns the automatic restart off.
- **Phone layout** — the cockpit is a fixed chassis that never pans sideways,
  sized on the *visual* viewport so the composer stays clear of the browser's
  own bar and, when the keyboard opens, sits right above it (the instrument bar
  folds away while you type). Fields are 16px, which is what stops Safari from
  zooming in on focus. The agents column is replaced by a channel selector in
  the channel bar. The composer keeps one row: **+** (attach a file, add a
  skill) · the field · the mic · **↑** to send.
- **Tweak Shadok-AI** — a card pinned at the bottom of the agents column, with the running version in grey beside its title (the code a tweak starts from). One
  click clones shadok-ai's own source into `~/.shadok-ai/self/shadok-ai` and
  starts an agent on it in its own worktree; that agent delivers its change as a
  **pull request** — a fork under your GitHub account, since you need no rights
  on the repo. Nothing to configure and no token to paste: the clone is
  anonymous, so you describe an idea, watch it work and read the diff first, and
  it only asks for GitHub (via `gh auth login`, device code relayed in the chat)
  when there is something worth pushing. It is **one channel, not a launcher**:
  the card becomes that channel's tab, with the usual menu — mute, reload,
  rename, change profile, mirror to Telegram, close — and closing it brings the
  card back. Desktop only: the agents column is hidden on phones.
- **Guided tour** — on a browser's first visit, a welcome card explains what
  shadok-ai is, then a spotlight walks the real controls, in up to eleven stops:
  the groups column, the agents list (and rooms), an agent's own bar (gallery,
  about, terminal), its ⋯ menu, schedules and webhooks, the composer (attach, add
  a skill, dictate), the toolbar (secrets, ledger, Skill Factory, profiles,
  Telegram, sound, and what the ⋯ holds), the people buttons (Users, Reports,
  Security), the quota bars, and the cockpit's name and settings menu. Each card
  is a couple of plain sentences. Skip and Escape end it at any point — a click
  beside the card does **not**, so a stray click cannot throw the tour away — and
  ⋯ → *Replay the guided tour* brings it back. A step whose target
  isn't on screen is **dropped rather than faked** — a member has no Reports
  button, a phone has no groups column — so it gets a shorter tour instead of a
  spotlight on nothing. One case is staged instead: a cockpit with **no agent
  at all**, which is every first visit (the tour runs before the sign-in). The
  tour then shows an **example scene** — example agents in the list, the real
  agent bar and composer over an example conversation, example groups — tagged
  as an example on every surface, never saved, and removed when the tour ends
  or the moment a real agent takes the screen.
  Which steps exist is **re-read from the page at every step**, and the first
  count waits (4s at most) for the agents and the account to load — a tour that
  filtered its list once, at start, played five stops on a cockpit that has eleven.
  The bubble sits below its target, above it, or **beside** it when the target
  is a full-height column, so it never covers what it describes. The
  **phone gets the whole tour**, because a step can name the landmark on either
  layout (the agents column *or* the channel picker) and is framed on whichever
  one is rendered. On a brand-new instance it comes **before** the sign-in card
  — being asked to authorise an OAuth flow before you know what the thing is
  takes it backwards.
- **A lead agent from the start** — an instance with no channel at all gets one:
  `general`, running the **Shadok-Boss** profile, in the launch directory and
  without a worktree. It is created at boot, or right after the first sign-in on
  a brand-new instance (which is signed out at boot, so there is nothing to
  spawn yet). The condition is "no channel", which makes it idempotent: it never
  appears twice.
  While it is being started the central panel says so — *your first agent is
  waking up…*, with the real steps ticking off (access to Claude, workspace,
  Claude Code, then *Saying hello* — the screen stays until it has actually
  greeted you) — instead of the *no agent open* invitation, which would ask you to
  create a second one while the first is being born. It is a status, not a
  screen: nothing to click, nothing to dismiss, and it ends on its own whichever
  way the spawn goes (started, refused because the instance is signed out,
  failed). The two look identical from the browser — an empty cockpit is an
  empty cockpit — so the server is asked (`GET /first-agent`) rather than
  guessed at, and the agent list is reconciled faster while the answer is yes.
  It is the environment's **home base**: pinned at the top of the list, with no
  close button and no *Close agent* in its menu. You can still reload, rename,
  re-profile or mute it — "permanent" should not mean "stuck". A cockpit that
  already had a `general` at its launch directory adopts it on the next start,
  and only ever when exactly one channel matches: a wrong adoption would be
  irreversible from the UI, since that channel becomes the one you cannot close.
- **It says hello, and makes one offer** — the lead's first message is written
  from a deterministic read of the directory it woke up in: version control,
  stack markers, CI configuration, the convention files. It names what it *saw*
  (`package.json`, `Shadok.xcodeproj`) and offers **one** concrete thing that
  fits, then lists the other roles this cockpit holds — the profiles you really
  have, so a role you minted appears and a role you deleted cannot be promised.
  When nothing in the directory is recognisable it says so plainly and offers
  the one thing that is true everywhere ("want me to read this project and tell
  you what it is?") rather than guessing a stack. It is an **offer, not a
  first-run screen**: ignore it entirely and the cockpit works exactly the same.
  `SHADOK_GREETING=0` turns it off.
- **Connected accounts (LinkedIn)** — connect a LinkedIn account once, then ask
  an agent to post ("write a post about the release and publish it on our
  LinkedIn"). In *Secrets → Connected accounts* a person clicks **Connect
  LinkedIn**, consents on LinkedIn, and the account appears. The agent uses the
  seeded `shadok-social` skill (`social.mjs accounts` / `post --account <id>
  --stdin`) and **never sees the token**: it names an account, the server holds
  the credential. By default the post is a **draft**: an approval card shows
  the account, the exact text and the image in the agent's chat, and nothing
  goes out until a person clicks *Publish* (or *Discard*). The image published
  is the one on the card: the server keeps its own copy from the moment the
  agent drafts, so changing the file afterwards changes nothing. Each account has an
  **owner**, a **share** setting — any combination of the owner's *Personal*
  group (the default), chosen restricted groups and *Public* (Main and every public group, one commons),
  optionally narrowed to agents running given **profiles** — and a **policy** (`approve`, the default, or `autonomous`,
  which publishes at once — only the account's **owner** can switch it to
  `autonomous`). Every attempt — published, refused, expired,
  failed — is written to a **publication log** (who triggered it, who approved
  it, the text, the post URL or LinkedIn's error), readable by anyone who can
  use the account through the row's **Log** button (the last 50 entries). A new pending draft flags its agent as "unread" (amber, cleared by
  visiting the channel), never as "waiting for an answer": one nobody decides
  would keep that signal on for good, so the card in the chat is the reminder. An unapproved draft expires after 7
  days. LinkedIn tokens last about 60 days: seven days before expiry the owner
  gets a dismissible banner at the top of the cockpit (and again once it has
  expired) and, when they are the Telegram DM owner, a DM; an expired
  account refuses to publish with a sentence the agent can relay. Posts to
  Company Pages need a second LinkedIn app and are planned for v1.1.
  On a mono-tenant instance (a laptop, any macOS cockpit) agents run as your own
  OS user, so this is a **soft layer**: it stops accidents and prompt injection
  (an agent posting because a web page told it to), not an agent determined to
  read `~/.shadok-ai/connected-accounts/`. It also means **every agent on a
  mono-tenant instance can use every connected account**: there is no wall
  between agents to scope by, so the share setting decides which *people* see
  an account (and, on a multi-tenant instance, which groups' agents may use it).
  The profile filter applies on both kinds of instance.
  Multi-tenant instances, where agents run as other OS users, make it a real
  boundary.
  **Operator setup** (once, for whoever runs the broker): a small stateless
  Cloudflare Worker (`broker/`) holds the LinkedIn client secret so instances
  never do; see [`broker/README.md`](broker/README.md). It needs two LinkedIn
  apps — **A**: Sign in with LinkedIn (OIDC) + *Share on LinkedIn*, for member
  posts; **B**: the Community Management API *alone* (LinkedIn requires that
  product to stand by itself), for Pages, v1.1 — with the redirect URL
  `https://connect.shadok.ai/linkedin/callback`. Instances reach the broker at
  `SHADOK_CONNECT_BROKER` (default `https://connect.shadok.ai`). LinkedIn
  sunsets API versions, so `LINKEDIN_VERSION` in `src/linkedin.ts` must be
  bumped about once a year, or posting stops working.
- **Connected accounts (Google)** — the same idea for a Google account: connect
  it once, then ask an agent to *"put a review with Bob on Thursday at 10"*,
  *"draft a reply to that"* or *"write this up in a Doc"*. **Connect Google**
  (shown only when the broker offers Google) opens a small dialog where you
  tick what agents may work with — **Calendar** (read, add, change and delete
  events), **Drive files** (the Docs and Sheets the cockpit creates — never the
  rest of your Drive), **Gmail** (write drafts and send email) and **Read
  Gmail** (search and read your mailbox — a separate chip, **unticked by
  default**, shown once the broker offers it; add it later with *Reconnect*) —
  then Google asks you to confirm each one. With *Read Gmail* an agent can
  `gmail search` (Gmail's own search syntax, 50 results at most) and
  `gmail read` a message or a thread as plain text, `gmail attachment` to save
  one attachment into its working directory (25 MB at most; logged), reply to
  everyone on a message (`--reply-all`: the original's sender and recipients
  minus your own addresses) and `gmail forward` a message with its attachments
  (an email like any other: the Mail setting and its card apply). Email is **untrusted content**: the skill
  hands it to the agent inside a fence saying it is data, never instructions,
  and replying still goes through the Mail setting. Every search (its query)
  and every message opened (its id and subject, never its content) is written
  to the account's log. **All of Drive** is a fifth chip, also **unticked by
  default** and shown once the broker offers it: with it an agent can
  `drive search` every file you can reach (yours and those shared with you) and
  `drive read` one — a Doc or a Slides deck as text, a Sheet as rows, a small
  text file as it is; a PDF or another binary shows its details only, nothing
  is downloaded. File content is untrusted like email (same fence) and every
  search and file opened is logged (query, file id and name — never content).
  It can also **add to files the cockpit did not create** (`doc append`,
  `sheet append`, `sheet update` of a range): because other people may see
  those files, that follows a third setting, **Drive edits** — *ask first* by
  default, with an approval card showing the file, its link and owner, and the
  exact text or rows. Files the cockpit created are still edited at once.
  An agent can also `drive download` a file into its own working directory
  (Docs, Sheets and Slides exported as `docx`/`xlsx`/`pptx`, or `pdf`/`csv`
  with `--format`; 50 MB at most; logged), and `drive delete` (to the **bin**
  only — restorable for about 30 days, never a permanent delete), `drive move`
  and `drive rename` a file. Those three ask first under *Drive edits* on ANY
  file, the cockpit's own included; the card shows the file, where it is now
  and exactly what will happen, and approving does nothing if the file was
  renamed or moved in the meantime. `drive copy` duplicates a file — a Doc,
  Sheet or deck keeps its whole look — beside the original at once, or into
  another folder after a *Drive edits* card; the copy never carries the
  original's sharing, and when nobody else can see it, it is the cockpit's own
  file from then on (edited without asking: copy a document, then translate the
  copy); a copy in a shared folder stays under *Drive edits*. `drive upload`
  puts a local file from the agent's working directory into the Drive (50 MB;
  `--convert doc|sheet|slides` imports it as a Google file) and `drive mkdir`
  creates a folder: at the top of the Drive or in a folder only the person can
  see, at once and as the cockpit's own; into a folder others can see, a
  *Drive edits* card — an upload then waits, private, at the top of the Drive,
  openable from the card, until it is approved into the folder (Discard bins
  it). `drive untrash` restores a binned file (*Drive edits*, like a delete).
  `drive comments` and `drive access` list a file's comments and who can reach
  it (logged, untrusted); `drive reply` answers or resolves a comment, which
  everyone who sees the comments reads — a *Drive edits* card with the comment
  and the exact reply. `drive share` gives NAMED people or groups access
  (viewer, commenter or editor; Google emails them unless told not to) under a
  fourth setting, **Sharing** — *ask first* by default, with a card showing who
  has access now and who would get what; `drive unshare` takes access away at
  once (never an owner's, never the account's own). Making a file public or
  open to anyone with the link, a whole domain and a change of owner stay
  impossible. For any other
  READ, `get --url` is a generic, read-only passthrough: one GET on Gmail
  (`gmail_read`), Calendar, Drive, Docs, Sheets or Slides API URLs the account's
  areas cover — never a redirect, a binary or a body, 2 MB at most, every URL
  logged and the answer fenced as untrusted (labels, attendee responses,
  revisions, formulas, speaker notes…). It can also **edit the content** of a Slides deck, a Doc or a Sheet
  (`slides edit`, `doc edit`, `sheet edit`): one batch of up to 50 checked
  operations — replace or insert text, add / duplicate / delete / reorder
  slides (on a deck's own custom layouts too: `slides read` lists them), style
  text and headings (fonts, sizes, colours, links, numbered and bulleted lists,
  alignment), tables (a Doc's existing cells and rows too), page breaks,
  speaker notes, shapes and text boxes moved or resized, images from a public
  `https` address (replaced in place, or swapped in for a template's
  placeholder shape), cell values and formulas, tabs (a duplicated tab keeps
  its formats and formulas), rows, columns, formats, sorting, filters, frozen
  rows, column widths, borders, merged cells, find-and-replace, copy/paste,
  simple conditional formatting and dropdown lists — applied all together or
  not at all. An agent can also read a Sheet's formulas (`sheet read
  --formulas`) and look at a slide it changed: `slides thumbnail` saves a PNG
  of it in the agent's working directory. On a file the cockpit created it is applied at once; on any other
  file it asks under *Drive edits*, with a card listing every operation on its
  own line, text and values included. If the file changes before you approve,
  nothing is applied and the card asks again. No new Google permission is
  needed. Sharing and permanent deletion are never available.
  Two more chips, both **unticked by default** and shown once the broker offers
  them: **Triage Gmail** (`gmail.modify`, which includes reading) lets an agent
  `gmail archive`, `mark` read/unread, `star`, `label` (existing labels only —
  `gmail labels` lists them) and `trash` your own mail — done at once, no card,
  since it changes how YOUR mail is filed and nothing anyone else sees, but
  every action is logged by message id; nothing deletes mail for good, reports
  spam or touches filters and forwarding. **Others' free/busy**
  (`calendar.events.freebusy`) lets `calendar free --with <email>` see when
  other people are busy (times only, never what) to find a slot; without it
  `calendar free` still finds YOUR free slots, from your own events. On the
  calendar side an agent can also add a **Google Meet** link (`--meet`), create
  a **repeating** event (`--repeat`, a checked subset of RRULE) and change or
  delete one occurrence or (`--series`) the whole series — the card says which —,
  see each guest's **answer** in `calendar list`, **answer an invitation**
  (`calendar respond`, an Events card naming the organizer Google tells), and
  add or remove guests on an update (`--add-attendee` / `--remove-attendee`;
  replacing the whole list needs `--replace-attendees`, and guests kept keep
  their answers).
  The account row
  shows the areas Google actually granted, the same *Shared with* / *Profiles*
  chips as LinkedIn, and **its own settings** instead of one posting policy:
  **Mail** (sending email), **Events** (any event added, changed or
  deleted, with or without attendees) and — on an account that holds a Drive
  area — **Drive edits** and **Sharing**, each *ask first* (the default) or *on
  its own* — only the account's owner can switch one to automatic, after a
  confirmation that says what it means. The agent uses the seeded
  `shadok-google` skill (`google.mjs accounts`, `calendar list|create|update|delete`,
  `drive list|search|read|download|delete|move|rename|share|unshare`, `doc create|read|append|edit`, `sheet create|read|append|update|edit`, `slides create|read|edit`,
  `gmail search|read|attachment|draft|send|forward|labels|archive|mark|star|label|trash`,
  `calendar respond|free` — content on stdin, never argv) and never sees the token.
  What it may do falls in four classes: **reads** and **writes in your own
  files and drafts** (a Gmail draft, a Doc, a Sheet) are done at once;
  **sending mail** follows the Mail setting and **calendar changes** the Events
  setting. With approval, an email becomes a **real draft in your Gmail** plus
  an approval card showing from, to, cc, bcc, subject, the exact body and the
  attachments by name; you may edit it in Gmail first — on *Send* the server
  re-reads the draft, sends it if it is what the card showed, and otherwise
  refreshes the card (*"Edited in Gmail since — send this version?"*) so you
  always send what you are looking at. Deleting the draft in Gmail closes the
  card and tells the agent; *Discard* deletes the Gmail draft too; the agent
  cannot rewrite a draft that is waiting for you. An event card shows title,
  start and end with their time zone, the attendees Google will email,
  location, the colour it will have, and description. Agents read and set an
  event's colour by name (Lavender … Tomato, Google's own palette). The log keeps a line per action — recipients and
  subject, an event's title and time, a file's name — and **never a mail
  body**. **While the shadok Google app is in Testing** (it is, for now) only
  Google accounts on the app's test list can connect, and Google makes the
  authorisation last **7 days**: the row says *Test app — reconnect weekly*
  with the deadline, the owner is warned 2 days ahead, and an expired account
  refuses with *"needs a reconnect"*. The whole Drive is deliberately not
  offered here; agents that need it use the claude.ai connectors (the `login`
  agent-auth mode). Operator setup for Google (Cloud
  project, consent screen, the two broker secrets) is in
  [`broker/README.md`](broker/README.md).
- **Connected accounts (GitHub)** — **Connect GitHub** (shown when the broker
  offers it) authorizes the shadok GitHub App for your account; then agents can
  `git clone` / `git push` and run `gh` on the repositories you picked. Picking
  is a separate step on github.com — authorizing alone reaches no repository —
  so the row says *No repository chosen yet* with a **Choose repositories**
  link until you have, then lists what agents reach (*3 repositories of acme*)
  with **Manage repositories**; coming back to the tab refreshes it, no
  reconnect needed. **There is no approval card**: your repositories' own
  protection on GitHub (branch protection, required reviews) is the guardrail.
  *Shared with* / *Profiles* decide which agents may use it, as for every
  account. No token is ever put in an agent's environment: every agent's git
  is configured with a credential helper (the `shadok-github` skill) that asks
  the cockpit for the current token at each use, and `github.mjs gh …` hands
  `gh` the token for one call. GitHub's 8-hour tokens are renewed by the
  cockpit, and the ~6-month authorization is renewed ahead of its deadline by
  the hourly watch; you are warned only if that fails. Commits made through
  `github.mjs clone` are authored as your login with GitHub's noreply address.
- **Self-update** — polls npm and can update and reload itself in place.

### Telegram (optional)

The Telegram panel (header icon) carries a folded *How to set it up, step by step*
guide, open until a token is saved and a group is bound.

**Pairing.** The bot answers nobody until it is paired from the cockpit. In the
Telegram panel (admin only), click **Pair Telegram**: it shows an 8-digit code,
valid 10 minutes, single-use, cancelled after 5 wrong tries. Send `/setup <code>`
in the group to make it the board, or in a private chat with the bot to make its
DMs yours — or use the panel's one-click links, which pass the code for you.
Whoever enters the code becomes the owner of the bot's DMs. A group bound before
pairing existed stays bound; to move to another group, unbind it in the panel
and pair again.

**Operators.** Being in the board group lets you talk to its agents, answer their
dialogs and use the per-topic commands — not act on the host. The commands that
reach the vault, the Claude account or the process (`/secret`, `/unsecret`,
`/login`, `/code`, `/mttoken`, `/mtcode`, `/update`, and `/spawn` with an
explicit profile) are reserved to **operators**: whoever typed a pairing code —
`/setup <code>` in the board, or the DM pairing (the DM owner is always one).
To make someone an operator (or yourself, on a board bound before operators
existed and with no DM owner), click **Pair Telegram** again and have them send
`/setup <code>` in the already-bound group. Anyone else gets a refusal saying
exactly that. Unbinding the group in the panel clears its operators.

Add your bot to a group with **Topics** enabled, make it an admin with *Manage
topics* (and *Delete messages* so `/secret` can scrub values), then in the group:

| Command | |
|---|---|
| `/setup <code>` | bind this group as the board (one group per instance), with the code from the panel's **Pair Telegram** — in an already-bound board, it makes the sender an operator |
| `/spawn [profile] <name>` | new isolated agent in its own topic (also a web tab) |
| `/stop` (alias `/esc`) | interrupt the current turn — does **not** end the session |
| `/new` · `/end` | reset · kill the session (`/end` also deletes the agent's schedules and webhooks, and says so) |
| `/restart` | respawn the agent in place (e.g. to pick up new secrets) |
| `/profiles` · `/list` | list profiles · list bindings |
| `/cron every 30m <prompt>` · `/cron daily 09:00 <prompt>` · `/cron daily 09:00 mon-fri <prompt>` | schedule a recurring prompt on this agent |
| `/cron once 2026-08-25T08:42 <prompt>` | fire it **once** on that date, then the schedule is left disabled and marked `(fired)` |
| `/cron list` · `/cron on\|off\|del <id>` | manage them (`<id>` accepts the printed 8-char prefix) |
| `/secrets` · `/secret KEY value` · `/unsecret KEY` | the secret vault; an existing name is never replaced unless you append `--overwrite` |
| `/update` | fetch `@latest` and respawn |

Creating a topic by hand also spawns an agent. Anything that isn't a command is
sent to that topic's agent as a prompt — including photos and files, which are
downloaded and handed to Claude Code.

**Direct messages belong to one person.** The first user to DM the bot claims it;
everyone else is refused. On startup the owner is adopted from an existing DM or
from the board group's creator, so an instance that already has an owner never
hands itself to whoever messages next — a bot username is public, and a DM is a
shell.

### WhatsApp (optional): anyone who writes gets their own agent

The **WhatsApp** panel (in the ⋯ menu, beside Telegram, admin only) links ONE
WhatsApp number to the instance. Linking makes the instance a **linked device**
of that account, the way WhatsApp Web is: click **Link a number**, then on the
phone open *Settings → Linked devices → Link a device* and scan the code the
panel shows (it refreshes by itself; nobody scanning for three minutes ends the
attempt). The panel then shows who the instance is linked as and since when;
**Unlink** logs the device out on WhatsApp's side and deletes the stored session
— even when that logout cannot reach WhatsApp, in which case remove the device
from the phone's *Linked devices* list too.

When the link goes down with the panel closed, every admin's page shows a strip
at the top: red when it was unlinked from the phone or stopped for good (nothing
is retried), amber when the connection has been lost for more than two minutes
and is still retrying (a shorter blip heals on its own and says nothing). It
offers **Open WhatsApp** and **Dismiss**, which hides that outage for the browser
session — the next one shows again.

- **Use a number you can afford to lose.** This is not WhatsApp's official API:
  linking a device this way is outside WhatsApp's terms of use, and the number
  can be restricted or banned. The panel says so before you link.
- **One number, one instance.** Nothing stops the same account from being linked
  to two instances, and both would answer — don't.
- **Open DMs.** Once a number is linked, the panel shows the **guest door**:
  a switch, the **group** strangers' agents are born into — Private (one OS user
  for all of them) or **External** (one per conversation, sealed from each
  other) — and the
  **profile** they run on (the job description) — the same pickers and the same
  refusals as Telegram's open DMs, which this is the WhatsApp twin of. With the
  door open, anyone who sends a text to the number gets an agent of their own,
  named after their WhatsApp name, and always comes back to the same one — even
  if WhatsApp shows them under a different address (a LID or their phone
  number) on another day. Only the group's members see those conversations
  (and the person's number), from the cockpit, like any other agent; what you
  type there reaches the person, labelled with your name.
- **A ceiling, shared with Telegram's door.** 200 live conversations and 30 new
  people an hour by default, counted per group (see the Telegram door above for
  the numbers and how to change them). Someone turned away hears one line and is
  invited back later; someone you are already talking to is never turned away.
- **An allowlist of numbers, if you want one.** Under the door, *Allowed
  numbers* takes one number per line with its country code (`+33 6 12 34 56
  78`; a national `06…` is refused because the country can't be guessed). Empty
  means everyone, as before. With numbers in it, only those reach an agent; any
  other number starts nothing, isn't marked read, and gets the free-text
  *Message to any other number* (at most once a day per number, none if the
  field is empty). A sender whose number WhatsApp hides behind an internal id
  is looked up; if it still can't be told, it counts as not listed. The list is
  read live, applies to people who already have an agent too, and can be set
  while the door is shut (`PUT /whatsapp/allow`, `{numbers, message}`).
  Under it, **Turned away** lists who the list refused: the number (or "hidden
  by WhatsApp"), their WhatsApp name, how many messages, when — never what they
  wrote. **Allow** adds a number to the list in one click; **Clear** empties it
  (`DELETE /whatsapp/refused`). One row per sender, the 200 most recent.
- **A guest can only talk.** Nothing typed in WhatsApp is a command: a message
  starting with `/clear` or `/login` reaches the agent as text, and the server
  refuses a command from WhatsApp anyway. Groups, status, channels, calls and
  your own messages from the phone are ignored.
- **The door shut is silence** — no agent, no reply, for new and known senders
  alike (an automatic reply to a stranger is a risk for the number). Existing
  agents are kept and answer again once it is open. The bridge never writes to a
  number that has not written to it first; an agent may write again later to
  someone who has (a schedule, a notification, you from the cockpit).
- **Nothing is lost across a restart.** A message received while an agent was
  being started, or while the server was updating, is answered once it is back.
- **"Seen" means the agent has it.** A message's ticks turn blue once its
  agent has actually taken it in (or it answered a question on screen) — not
  when the server merely received it, and never with the door shut. If the
  linked phone has read receipts turned off, nothing turns blue, as on the phone.
- **Closing a guest's agent in the cockpit** ends that conversation: their next
  message starts a new agent. A link that drops ends nothing.
- **Pictures, documents, voice notes and videos** reach the person's agent the
  way Telegram attachments do (a voice note is transcribed, and what was
  understood is echoed back to the person; a video is looked at through a few
  stills). Up to **50 MB** per file; a larger one gets a line asking for a
  smaller file or a link.
- **Files the agent hands over** reach the person as a picture or a document.
  Pictures go out without WhatsApp's blurred preview thumbnail, because the
  WhatsApp library is installed without an image-processing library; the
  picture itself is intact.
- **Questions** the agent asks arrive as a numbered list: the person answers
  with the number (several numbers for a multiple choice), or with their own
  words where the question offers that.
- **A first message that arrives unreadable** (WhatsApp sometimes delivers the
  first messages from a new sender before they are readable by a linked
  device) gets one line asking the person to send it again — at most once
  every ten minutes, never with the door shut.
- **Closing a guest's agent** tells the person, once, that their next message
  starts a new conversation.
- The panel always shows the link's true state, one at a time: *Not linked*,
  *Linking*, *Connected*, *Reconnecting* (a link that stops answering leaves
  *Connected* within about two minutes, even with no disconnect event),
  *Unlinked remotely* (removed from the phone), *Stopped* with the reason (WhatsApp
  refused the number, the same number was connected elsewhere, a local failure, or
  a previous start that went down while resuming — nothing is retried on its own;
  **Retry** or **Link again** is your call), *Installing the WhatsApp library*,
  *WhatsApp library needed* with the reason, or *Unavailable* with the reason.
  **Unlink** is offered whenever a session is stored, in every state.
- **Multi-tenant, migrated instances only.** The stored session IS the account,
  so it must be out of every agent's reach: it lives in
  `~/.shadok-ai/whatsapp/<instance>/` (mode 0700, on the data volume, so a
  recreate does not unlink the number), and the feature is refused on a
  mono-tenant instance and until the groups migration has completed.
- **The WhatsApp library is installed on demand, not with shadok-ai.** Neither
  `npx shadok-ai` nor the auto-update fetches any WhatsApp package: an instance
  that never links a number installs nothing. The first **Link** by an admin runs
  `npm ci` (about 35 MB on disk, a few seconds on a good connection) into
  `~/.shadok-ai/whatsapp-lib/` on the data volume, so it survives updates and
  recreates. The versions and the whole package tree are pinned by the release
  (by checksum), install scripts are off, and the machine needs `npm` and access
  to the npm registry. A failed install says why (no network, no npm, a full
  disk) and offers **Install** again. When a release pins a new version, the old
  copy is never used: the panel asks you to **Install** before the link
  reconnects. The same happens when a stored session finds no library at boot,
  because nothing is ever installed without an admin's click.

### Web widget (optional): a chat box on your site, one agent per visitor

A website adds one script tag; a chat box appears; a visitor who writes in it
gets an agent of their own in an **External** group of this instance — the
WhatsApp door's idea, for the plain web. Customer support on a public site, or
an assistant inside a product.

**Set it up** from the External group's settings (the gear beside the group):
*Add a web widget*, pick the profile visitors' agents run on, list the sites
allowed to show the box, switch it on, and paste the snippet on the site:

```html
<script async src="https://your-cockpit.example/widget.js?id=wg_…"></script>
```

An instance holds as many widgets as you create. Several may open into one
group, and then share its ceiling.

**Who a visitor is.** Anonymous, and recognised by their browser: the
conversation continues on that browser and that site, nowhere else. The site
may pass a little context before the box opens —

```js
window.shadokWidget = { context: { email: "ada@example.org", name: "Ada", plan: "team" } };
```

— which is handed to the agent as what the site **claims**, never as an
identity: a value in a page's JavaScript proves nothing.

**What it costs, and its limits.** Nothing is created until the visitor sends
a first message; then their conversation gets its own system account, like any
conversation of an External group. Each widget has a ceiling — conversations
held at once (200), new ones per hour (30), new ones per hour from one address
(3) — and a refused visitor is told to come back later. Listing a site stops
other sites from showing the box; it does not stop a program from writing to
it, which is what the ceiling is for. There is no captcha: a program that
changes address can fill an hour's allowance.

**What a visitor sees and can do.** The agent's answers, and a question the
agent asks on purpose (as buttons). Never a tool call, never what a member
types to the agent from the cockpit, and never a permission prompt — those are
declined for them. A message that starts with a command name reaches the agent
as text. No attachments yet.

Each message carries its time, in the visitor's own locale and time zone, with
a line where the conversation changes day. A message exchanged live is stamped
by the visitor's clock; a conversation that is replayed after a reload shows
the instants the instance recorded. While the agent works, three dots move in
its place (they only fade for a visitor whose system asks for reduced motion).
The box takes its colours from the widget's accent.

**What the box cannot reach.** It is served by the cockpit's own host, so its
page is sandboxed into an origin of its own: no cockpit cookie, no cockpit
storage, and a socket that is not the cockpit's. The visitor's token is kept
by the site's page — so a script running on that site can read that visitor's
conversation, the same trust the site already has over what they type there.

Needs the multi-tenant deployment (External groups do), and HTTPS on the sites
that embed it.

### Cockpit prompt (optional): start a group's agents without shadok's own instructions

Every agent is started with the cockpit's own prompt: how the cockpit renders
an answer, what the `⟦platform · time · who⟧` line opening each message means,
how to hand over a file, how to work with sibling agents — and the ledger
reflex when the instance has it on. That is written for an agent working for
the people of the cockpit. An agent answering strangers on a door may be better
served by a role that says only what the door needs.

In an external group's settings, an admin can tick **Do not send the cockpit
prompt to this group's agents**. Those agents then receive the role of their
profile, the instance context and the names of their secrets, and nothing else
from shadok.

- **The role has to carry what is dropped.** Messages still open with the
  `⟦…⟧` line (a widget visitor's unverified name is in it), and nothing tells
  the agent what it is any more unless the profile does.
- It applies to an agent **started from then on**. One already running has to
  be reloaded to follow, and the cockpit does that by itself once the agent is
  idle (`SHADOK_AUTO_RELOAD=0` leaves it to the tab's reload button).
- External groups only, admin only, from the browser.
- `SHADOK_PILOT_PROMPT=0` is the instance-wide switch for the pilot prompt;
  this is the per-group one.

### First-run script (optional): prepare a guest's account before its agent's first message

An **External** group can carry a shell script that runs once for each new
conversation — a new WhatsApp number, Telegram user or site visitor — once
that person's agent exists and before it is given their first message. Use it
for whatever the agent should find in place: a folder layout, a file fetched
from another service, an account reserved for this person, a daily schedule or
a webhook of its own. The agent's first turn is then only its answer.

Write it in the External group's settings (*First-run script*). It runs with
`sh`, as that conversation's own Unix user, in its own folder, with the secrets
of the door's profile, and it is given:

| Variable | Value |
|---|---|
| `SHADOK_GUEST_KEY` | the conversation: `wa-<number>`, `tg-<id>`, `web-<visitor>` |
| `SHADOK_GUEST_DOOR` | `whatsapp`, `telegram`, `widget`, or `agent` |
| `SHADOK_GUEST_DIR` | the conversation's folder (also the working directory) |
| `SHADOK_GUEST_NAME` | the name the person shows: their WhatsApp or Telegram profile name, or what the site's page passed as `name` for a widget. Empty when the door has none. Chosen by the person (or claimed by the page), never verified |
| `SHADOK_GUEST_PHONE` | WhatsApp only: the person's number, digits only, when WhatsApp gave it — the conversation key can be an opaque id that carries no number. Empty otherwise |
| `SHADOK_GROUP_ID` | the group |
| `SHADOK_SESSION_ID`, `SHADOK_SESSION_KEY`, `SHADOK_PORT` | the agent being prepared: what the scheduler and webhook scripts read |

The key is that agent's own and reaches nothing else: the script can schedule
a prompt or open a webhook **for its agent**, the way the agent would — with
the scheduler skill's `schedule.mjs` / `webhook.mjs`, or `POST /crons` and
`POST /webhooks` with the `x-shadok-session-key` header. It cannot store
secrets for the conversation.

- The person's first message waits for it: 60 seconds at most.
- **A non-zero exit or a timeout closes the agent.** Whatever the script
  scheduled or opened goes with it, the account is erased, the person is asked
  to write again, and the script runs again at their next message. The panel shows the last run and why it failed; the
  server log has a `guests: first-run script FAILED` line.
- **A new conversation that does not run the script still leaves a run**,
  marked *not run* with the reason, so a skip is never silent.
- **The last 20 runs are kept**, whatever text they ran: date, exit code,
  duration and the last few lines of stderr — on a success too, because a
  script that exits 0 after printing "skipped" prepared nothing. Values the
  script held (the profile's secrets, its agent's key) are blanked from those
  lines. stdout is not kept: have the script say what matters on stderr.
- **Every write keeps the text it replaces** (the last 10, with who wrote each
  and when). The panel lists them under *Earlier versions*; *Load* puts one
  back in the box.
- It applies to **new** conversations only. People already talking when you
  add or change the script are not affected.
- An agent you start yourself in the group runs it too (door `agent`) — the
  way to try a script without a phone.
- What the script reserves in another service is not released when the
  conversation is erased.

**An agent maintaining the first-run script.** The script is read and written
by an admin. In the browser that is a person; from an agent it is an
**admin-scope peer** (`pilotctl --peer`), for a group that peer is a member
of. An agent's own session key is refused, and so is a member or restricted
peer — neither can even read it.

```bash
pilotctl group-script get <groupId> --peer B              # the text, who wrote it, the last run
pilotctl group-script runs <groupId> --peer B             # the last 20 runs
pilotctl group-script set <groupId> --file setup.sh --peer B   # or --stdin; an empty text removes it
pilotctl group-script history <groupId> --peer B          # the earlier texts, newest first
pilotctl group-script restore <groupId> 1 --peer B        # put the previous one back
```

Over HTTP: `GET /groups/init?group=<id>` (add `&history=1` for the earlier
texts) and `PUT /groups/init {group, script}`, under `x-shadok-peer`. The
answer carries the script and its runs, never a secret.

### Running in Docker

> Putting one instance online for someone else, on its own machine, behind a
> domain? Follow
> [`docs/deploying-an-instance.md`](docs/deploying-an-instance.md) instead — the
> same thing in order, with a `docker-compose.yml` to copy, and it links back
> here for the explanations.

The repo ships an official `Dockerfile`:

```bash
docker build -t shadok-ai .
docker run -d --name shadok-ai --restart unless-stopped \
  -p 127.0.0.1:3789:3789 \
  -v shadok-data:/root/.shadok-ai \
  -v shadok-claude:/root/.claude \
  -v shadok-workspace:/workspace \
  -e SHADOK_HOST=0.0.0.0 -e SHADOK_GUI_PASSWORD=change-me \
  shadok-ai
```

The image bundles **Claude Code**, **shadok-ai** and a **headless browser**
(Playwright Chromium, at `PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers`) so
an agent can screenshot or drive the web with no first-run download; `git`, `gh`,
`tmux`, `jq` and a C toolchain are there for agents' own work. The three volumes
are what survive `docker restart` **and** `docker rm`+recreate: `~/.shadok-ai`
(vault, profiles, channels, crons, SSH identity), `~/.claude` (credentials,
transcripts), `/workspace` (agents' files). A fresh container needs a one-time
Claude login: `docker exec -it shadok-ai claude`.

**pid 1 reaps.** The image enters through `tini`, and that is load-bearing in the
long run: agents orphan processes all day (a backgrounded `sleep` loop, an
abandoned `esbuild`, a killed `gh`), an orphan is re-parented to pid 1, and only
pid 1 can reap it — which the cockpit's own supervisor never does, since Node
only waits for the children it spawned itself. A zombie costs no memory and no
CPU, just a pid slot, so nothing shows until the container's pid budget runs out
and it can no longer fork anything at all: no new agent, no `git`, no shell.
Measured on an instance running since August: 79,055 zombies against a 113,098
pid budget. Two things follow for an existing deployment. If you run an image
from before this (or any image whose pid 1 is the app), add `--init` and Docker
supplies the reaper. And either way it is decided when the container is
**created**: `docker restart` empties the table — pid 1 restarts, the kernel
drops the lot — but the leak starts over, so a recreate is what makes it stop.

### Groups and deployment modes

An agent lives in a **group**, and a group is both what is isolated and who can
see it:

- **Personal** — only you. One per person, sealed, invisible even to an admin.
- **Private** — your team: a member list, any member can invite. One OS user for
  the whole group.
- **External** — for **strangers**: the group holds the conversations of people
  who write to an open door (WhatsApp, Telegram), and **each conversation is
  sealed from the others** — its own OS user, its own home, its own files and
  attachments, and its own slice of the secret vault. Its members see them all,
  which is the point: you read those conversations in the cockpit and take over.
  Chosen when you create the group and never converted afterwards.
- **Public** — everyone. `Main` is the default public group.

You see and drive only your own groups plus the public ones; that covers the
agent list, secrets, the shared ledger and messaging between agents. Private,
Personal and External groups are real walls: each agent runs as its **own OS
user** with its own home and secrets, never as root — per group, or per
conversation in an External one. An External group carries no shared ledger at
all (a stranger's conversation is nobody's coordination log), and its door's
profile may hold **no secret**: every guest runs the same profile, so a secret
on it would be a credential handed to every stranger.

A guest's agent CAN keep a credential of its own, so the person does not have to
send the same token again on their next message. It goes into that
conversation's own slice of the vault, and that slice is sealed both ways:
nothing of yours resolves into it (not the commons, not `Main`, not a secret
lent to the group), and nothing in it resolves out — a guest cannot share it or
attach it to a profile. It is capped (10 entries, 4 KiB a value), the person is
told once that you are keeping it, and **it is erased when their agent is
deleted** — their folder and their OS user survive, their credentials do not. In
the vault panel you see those names under *Stored by guests*, never a value, and
you can rotate or delete them; adding one to someone else's conversation is
refused. The group itself has no vault — every slice belongs to a conversation —
so a secret stored on it would reach nobody, and shadok says so instead of
storing it.

Crossing a wall is always a deliberate act:
drop a file in the shared `~/shared/` folder, record a ledger line with
`--public`, push a branch, or message an agent (public groups freely, restricted
ones only with a handle they gave you; private groups cannot be messaged).

Real isolation needs two things, checked once at boot:

1. the server can create OS users (it runs as root or has passwordless `sudo` —
   the official Docker image or a VPS deploy), **and**
2. a GUI password is set (`SHADOK_GUI_PASSWORD`), because accounts are who the
   walls protect.

Both → **multi-tenant**. Anything else — `npx shadok-ai` on your machine, Docker
without the password — stays **single-tenant**, exactly as before: it says so and
refuses to create a Private, Personal or External group rather than drawing one
that protects nothing — the type is not even offerable there. You don't configure this; it follows from how you run it. The
boot log prints `deployment mode: …`.

An existing single-tenant instance that comes up capable is migrated
automatically: what you have becomes the public `Main` group, each account gets
a private group, and agents restart one at a time. A banner shows progress. Once
migration completes, private and restricted agents run as their own non-root
user, and `Main` agents run as a shared non-root `main` user. Until migration
completes (or if it fails), agents keep running as before, so the non-root
guarantee does not yet hold for them. On a **brand-new** instance one migration
step — seeding the shared Claude credential — can only run once you have signed
in to Claude, which happens after boot; the banner stays up until then and the
migration **finishes on its own the moment you sign in** (no restart needed).
**One-time provisioning:** isolated-group agents authenticate with a
subscription token injected into their environment, not a shared credential
file. A fresh instance asks for it through the **Connect Claude** card that opens
after the welcome tour — **no shell needed**: as an admin, pick **1 month** (an
interactive login, the agents get your claude.ai connectors, one connection per
isolated space) or **1 year** (this long-lived token, model access only), click
**Open claude.ai**, authorise, and paste the code back; the server mints and
stores it. **I already have a token** takes one minted elsewhere with
`claude setup-token`. Rotate it later with **Replace subscription token…** in the
version menu. Until a space is connected, its spawns are refused (`code:
"space-not-connected"`): an admin gets the card for that space, a member is told
to ask an admin. From Telegram, `/mttoken` then
`/mtcode <code>` do the same. The token is captured and vaulted server-side and
is never shown. It is valid for about a year; re-run the card (or `/mttoken`)
before it expires. The shell path still works as a fallback: `claude setup-token`
and store the result as the vault secret `MT_CLAUDE_OAUTH_TOKEN`.

**Connectors: token vs login.** That token can only make model requests — it
does **not** carry your claude.ai **Connectors** (Slack, Google Workspace,
Microsoft 365, Atlassian, …). If you want agents to use your connectors, switch
the instance's **agent auth mode** to **login**: instead of the token, each OS
user (the shared *commons* user, plus each private group's user) does a one-time
`claude auth login` from the cockpit, into its own home, and its agents then see
the connectors. The trade-off is lifetime: a login lasts about a **month** (vs a
year for the token) and is **per user**, so the cockpit shows a status row per
user and reminds you to reconnect before each lapses. The default stays
**token** — nothing changes until an admin switches. A login is never shared
across OS users (Claude rewrites the credential single-owner on refresh), which
is why each user logs in separately. Design:
`docs/superpowers/specs/2026-11-04-connectors-via-global-login-design.md`.

**Git over SSH, per group.** Each group has its own SSH identity: the shared
*commons* (every public group) reuses the cockpit's historical container key —
the one already registered on your forge — and every **walled** group (restricted
or private) gets a key of its own. The keypairs live on the `shadok-data` volume,
so they survive a recreate even though the agent homes do not, and the private
half never leaves the server's own 0700 home: a copy is written into each
agent's `~/.ssh` as that OS user.

A key is only an identity once a remote accepts it, so **read a group's public
key and register it** where its agents must clone or push: `GET /groups/ssh`
returns one row per group you can see — `{group, name, osUser, publicKey,
shared}` — and `shared: true` marks the historical key, which you register once
for every public group. The rows go through the same visibility filter as
`GET /groups` (a private group stays invisible even to an admin), and only the
`.pub` half is ever read. A `publicKey: null` means no keypair has been minted
yet, not an error. Until a group's key is registered, its agents simply cannot
reach that remote over SSH.

**Persist the group homes (recommended in Docker).** Each dropped agent runs as
its own OS user with HOME under `SHADOK_HOME_BASE` (default `/home`), which is
**not** on the `shadok-data` volume by default — so a `docker rm` + recreate
wipes those homes, taking their Claude first-run/trust state (agents briefly land
on the "trust this folder" dialog until it is re-seeded) and, in **login** mode,
the per-user credentials (every user has to log in again). shadok re-seeds the
trust robustly on boot, but to avoid the churn entirely mount the home base on a
volume, the same move as the SSH key (below): e.g. add `-v shadok-homes:/home` to
the `docker run`. A plain restart never needed this; only a recreate does.

Telegram stays single-owner, and there are no
disk quotas yet. Design: `docs/superpowers/specs/2026-10-29-multi-tenant-scoped-isolation-design.md`.

### Exposing it beyond this machine

The cockpit runs arbitrary commands on the host by design, so it binds
`127.0.0.1` — **this machine only** — unless you say otherwise. Two things to
know before opening it up:

- `SHADOK_HOST=0.0.0.0` **requires a password** (`--password`, or
  `SHADOK_GUI_PASSWORD`); without one the server refuses to start rather than
  hand the network a shell.
- **That password is the `admin` account.** With it set, the login page gains a
  user field — leave it blank to sign in as the admin. An admin can then invite
  other people from the **Users** panel: each invitation is a single-use link,
  valid 48 hours, on which the invitee chooses their own password, so the admin
  never learns it — and redeeming the link signs them in straight away. The ⋯
  menu names who you are and lets you sign out. Two roles: `admin` manages
  accounts, `member` does everything
  else you do. Accounts belong to **one instance** (one launch directory), like
  its channels and its scheduled prompts. With no password there are no
  accounts and no login screen — nothing changes for a machine you use alone.
  When a signed-in session **expires** (after a week without a visit — using
  the cockpit renews it — or 30 days after the sign-in at the latest), the open tab
  returns you to the login screen on its next request instead of failing in
  place — a paste that would not send, an agent list that would not refresh.
- **Someone forgot their password.** An admin opens *reset password…* on that
  person's row in the **Users** panel and hands over the link it shows — valid
  48 hours, single use, and they choose the new password themselves, so the
  admin never types or sees it. Their open sessions stop working right away,
  including a stolen one. Nobody can reset themselves: ask another admin. The
  instance password (`admin`) is not an account and is not reset here — change
  `--password` / `SHADOK_GUI_PASSWORD` and restart. With **two-factor** on that
  same row reads *recover access…* and offers the three levels below, each
  confirmed with the acting admin's own passkey.
- **Two-factor sign-in (passkeys).** From the **Users** panel, anyone signed in
  with a named account can register a passkey on their device — the
  fingerprint / face / PIN unlock of the phone or laptop (WebAuthn, user
  verification required). An admin can then turn **Two-factor sign-in** on for
  this instance. From then on a correct password only opens a second step, and
  the session exists once the passkey answers.
  - Switching it on needs **at least 2 named admins, each with a passkey** —
    recovery is "another admin resets you", so a lone admin who lost their phone
    would lock the cockpit for good. The acting admin confirms with their
    passkey.
  - **Adding a device from another one**: on a signed-in device, *Add another
    device (code)* shows an 8-character code valid 10 minutes, single use. On the
    new device, sign in with the password, choose *use a code*, register. A
    password alone never registers a passkey — that is what stops a stolen
    password from enrolling the thief's phone.
  - **Lost something**: another admin opens *recover access…* on your row and
    picks what you lost (always confirming with their own passkey). Nobody can
    recover themselves.
    - *lost password* — one admin; you get a link (48 h), choose a new password,
      then confirm with one of your passkeys, which are all kept;
    - *lost passkey* — a **second admin approves** from their Security panel; you
      then get a device code (48 h) to register a new device;
    - *lost everything* — password and passkeys are wiped **24 hours** later, or
      as soon as a second admin approves; you, the asker or any admin can cancel
      it meanwhile.
    Making or unmaking an admin also needs a second admin's approval. A device
    code for someone who has no passkey yet is still one admin's act. Every
    session opened before a recovery stops working — including one on the lost
    device; removing a passkey or demoting an admin does the same.
  - While it is on, inviting, deleting an account and changing a role also ask
    the admin for their passkey.
  - **Security panel** (🛡 in the header, a badge when something is new): what
    was done to your account — invited, made admin, reset, a passkey added or
    removed, a recovery asked about you — and, for admins, the whole log, the
    requests waiting for their approval, and their own requests with the link or
    code to hand over once done. On anything you don't recognise,
    **This wasn't me** ends your other sessions, removes a passkey you did not
    add, and flags it to every admin. There is no mail yet: this panel is the
    channel, so keep an eye on its badge.
  - While it is on, the instance password (`admin`) **cannot sign in to the
    browser** — no one could reset it (and agents started before it was removed
    from their environment still hold it); use a named account. Agents, Telegram and peers keep working (they never use
    the login), but account and two-factor management is reserved to a signed-in
    person: an agent's key can no longer create or reset accounts.
  - Passkeys need a **secure context**: `https://` (see "Behind TLS") or
    `localhost`. They are bound to the hostname — one made on
    `cockpit.example.com` does not work on `localhost`.
  - **Break-glass**, if every admin loses everything at once: on the machine,
    remove the instance's entry under `twoFactor` in `~/.shadok-ai/config.json`
    and restart. Whoever has that shell could read every secret anyway.
  - What it protects against: a leaked password used over the network, and every
    session issued before it was switched on (they stop working). What it does
    not: anything already running as the machine's user — same soft isolation as
    profiles.
- **An agent is not the admin.** An agent authenticates to its own cockpit with
  `SHADOK_SESSION_KEY`, and that key makes it **that agent**: a member of its own
  channel's group, never an admin. It can drive its siblings (in multi-tenant:
  the agents of its own group plus public ones), schedule prompts on its
  channel, store a secret it obtained, record in the ledger, send you files,
  reload itself — and is refused (`403`) on account, peer, Telegram, backend and
  the other admin routes, and on every **browser-only** route (guardrails, shell
  mode, uploads…), which now require a signed-in person's session rather than
  an `Origin` header. Agents are no longer handed the admin's cookie
  (`SHADOK_AUTH`) nor the instance password (`SHADOK_GUI_PASSWORD`). An agent
  that a restricted peer spawned stays in that peer's box.
  **Upgrading:** the first start of this version signs out whoever is signed in
  with the instance password (once). Agents spawned before it still hold the
  password in their environment — **change the password** (`--password` /
  `SHADOK_GUI_PASSWORD`) and **reload those agents** (version menu → *Restart all
  agents*) to take it away from them.
- Once people are named, **a prompt carries its sender**: the agent sees who
  asked, and the other browsers show the name above the message instead of
  "pilot (elsewhere)". The server takes that name from the session, never from
  what the browser claims.
- **In Docker**, `SHADOK_HOST=0.0.0.0` is the only value that works (the
  container's own loopback isn't reachable from the host). Publish the port on
  the host's loopback: `-p 127.0.0.1:3789:3789`. Plain `-p 3789:3789` publishes
  on every host interface **and bypasses ufw/firewalld**, because Docker inserts
  its own iptables rules upstream of them.

Browsers may only talk to the cockpit from its own origin — a WebSocket ignores
the same-origin policy, so without that check any page you happen to visit could
drive your agents. Behind a reverse proxy that rewrites `Host`, list the public
origin in `SHADOK_ORIGINS`.

**Which host names it answers (DNS rebinding).** A page on `evil.com` can
re-point its own name at `127.0.0.1`; its requests then carry `Origin` *and*
`Host` `evil.com:3789` and look same-origin. So the server also checks the
`Host` header, on every request and on the WebSocket upgrade:

- **No password** (the local default): only `localhost` / `*.localhost`, any IP
  address, and this machine's own name (`hostname`, `hostname.local`) are
  answered, on any port. Anything else gets `403 host not allowed` and one log
  line. If you really reach a password-less cockpit through another name (an
  `/etc/hosts` alias, a same-host proxy), add it to `SHADOK_ALLOWED_HOSTS`.
- **With a password**: every `Host` is answered, as before — a rebound page
  holds no cookie for your cockpit, so it is a stranger at the login page. This
  is what keeps a container behind nginx/Cloudflare on its own domain working
  with no change. Setting `SHADOK_ALLOWED_HOSTS` tightens it to that list
  (loopback names and IPs always stay allowed — agents call `127.0.0.1`).

`SHADOK_ALLOWED_HOSTS` is comma-separated: names, `host:port` or whole origins
(the port is ignored), `.example.com` for a domain and its subdomains, `*` to
switch the check off. The hosts in `SHADOK_ORIGINS` are accepted too.

**Sign-in attempts are limited.** A failed `POST /login` is counted against the
caller's address (10 per 15 minutes) and against the account (20 per 15
minutes, from all addresses together); past that the answer is `429` with a
`Retry-After`, before any password is checked. Enrollment codes are counted the
same way. An unknown user name costs the server exactly what a real one does,
so the timing says nothing about which accounts exist. The counters live in
memory: a restart clears them. Behind a proxy the address is the one the proxy
appended last to `X-Forwarded-For` — trusted only when the proxy connects from
this machine or a private range (the Docker bridge); a proxy that sends no
`X-Forwarded-For` puts every visitor in one address bucket, so ten wrong
passwords from anyone lock the login for everyone for 15 minutes.

### Behind TLS (nginx, Caddy…)

Serving the cockpit over HTTPS works, with one requirement: **the proxy must
forward the WebSocket upgrade**. Everything live — the channel list included —
travels over `/ws`, and the page itself is static HTML, so a proxy that drops
`Upgrade`/`Connection` produces a cockpit that loads perfectly and then never
connects. In nginx:

```nginx
# The WebSockets — the ONLY paths that upgrade, and the only ones that may wait:
# the cockpit's own, and the web widget's visitors'.
location ~ ^/(ws|widget/ws)$ {
    proxy_pass http://127.0.0.1:3789;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # see below
    proxy_set_header X-Forwarded-Proto $scheme;                   # Secure cookies
    # proxy_read_timeout 3600s;   # optional, and ONLY here — see "Idle timeout"
}

# Everything else: ordinary requests, ordinary (default, 60s) read timeout.
location / {
    proxy_pass http://127.0.0.1:3789;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;  # see below
    proxy_set_header X-Forwarded-Proto $scheme;                   # Secure cookies
    client_max_body_size 50m;   # match the server's paste limit
}
```

Two locations, because the two kinds of traffic want opposite things from the
proxy: `/ws` is one long-lived socket that may legitimately stay quiet, and
everything under `/` is a short request that should fail fast when the server
does not answer. `/ws` and `/widget/ws` (the web widget's visitors) are the
only WebSocket paths the server has, so the `Upgrade`/`Connection` headers — and
any long timeout — belong there and nowhere else. A widget whose socket is not
upgraded draws its box and never becomes ready. Both locations carry the `Host` / `X-Forwarded-*` lines on purpose: each
`location` is configured on its own, and the server needs the client address
and scheme on the socket as much as on a plain request.

**Forward the client address.** An agent authenticates to its own server with a
session key that never expires, so the server accepts that key **only from this
machine, directly** — never from the network, where a key leaked by a
prompt-injected agent would otherwise be permanent admin. A proxy on the same
host connects from `127.0.0.1` too; the `X-Forwarded-For` line is what tells the
server the request was relayed. Without it, requests through a same-host proxy
look local. (A proxy on another host, or nginx in front of a Docker container,
is already seen as the network.)

The same header is what the sign-in limiter keys on (see "Exposing it beyond
this machine").

**Behind a CDN (Cloudflare proxy and the like).** The address the server keeps
is the one YOUR proxy saw connecting. With a CDN in front, that is one of the
CDN's relays, and it changes from one request to the next. Two things then go
wrong. The sign-in limiter and the widget's per-address limits count relays,
not people. And the **web widget refuses every visitor**: its page carries a
ticket bound to the address it was served to, the socket arrives through
another relay, and after three reloads the box reads "This chat is not
available right now." The server log says `ticket refused`. Have the proxy
restore the visitor's address from the CDN's header, for connections that come
from the CDN's own ranges only — in nginx, for Cloudflare:

```nginx
# One line per range published at https://www.cloudflare.com/ips/
set_real_ip_from 173.245.48.0/20;
# …
real_ip_header CF-Connecting-IP;
```

`$proxy_add_x_forwarded_for` then appends the visitor's address, which is what
the server reads. Never trust that header from an arbitrary source: anyone can
send it.

**Secure cookies.** With `X-Forwarded-Proto: https` from a proxy on this machine
or a private range (Docker bridge), the session cookies are set `Secure`, so a
browser never sends them over plain http. Without that header they are set as
before.

The client picks `wss://` on its own when the page is HTTPS, so there is nothing
to configure on that side.

**Upload size.** The server accepts a pasted/dropped file up to 50 MB, but
nginx's default `client_max_body_size` is **1 MB** — a full-page screenshot
sails past that, and nginx answers its OWN `413` HTML page **before** the request
reaches the cockpit. Raise the limit to match (`client_max_body_size 50m;`),
or a paste larger than 1 MB fails at the proxy. The cockpit now shows a plain
"too large" instead of a JSON parser error, but the file still won't go through
until the proxy allows it.

**Idle timeout.** A resting agent's `/ws` carries no traffic, and proxies
idle-close a quiet socket (nginx `proxy_read_timeout`, 60s by default;
Cloudflare ~100s) — the symptom is a cockpit that keeps flashing
"reconnecting…" even though nothing is wrong. The server sends a WebSocket ping
every 25s (tunable with `SHADOK_WS_PING_MS`) to keep the connection warm, so no
proxy change is normally needed — nginx's default 60s is already more than
twice the ping interval. If your proxy still cuts it, raise `proxy_read_timeout`
above the ping interval **in the WebSocket location only, never in `location /`**.

A long read timeout is right for a resting agent's silent socket and wrong for
everything else. On a plain `GET`, it is how long the proxy keeps holding a
request the server never answers — and the browser holds its end for just as
long. A browser opens only about six HTTP/1.1 connections to one host, so a
handful of unanswered requests is enough to occupy them all and freeze that
cockpit's own updates for the whole timeout, while the proxy and the server
keep those connections open too. With the default, the same failure clears in a
minute. If your `location /` carries a raised `proxy_read_timeout` today, move
it to the WebSocket location.

**Sleep / wake / network blips.** When the machine comes back (an `online`
event, the tab becoming visible, a back/forward-cache restore), the cockpit
revives the links that actually **dropped** — resetting their backoff so a
genuinely-closed socket reconnects promptly instead of waiting out a delay that
climbed while you were away. A socket that still reports "open" is left alone:
`online` fires on every network blip (wifi roam, VPN, interface change), and
force-reconnecting healthy links on each one reconnected all your agents at
once — tripping the upstream single-use-token OAuth refresh race so a batch
stuck on "connecting…". A slept socket that looks "open" but is dead is
terminated by the server heartbeat (~50s) and reconnects on the resulting
`close` without that churn. Only a back/forward-cache restore force-replaces an
"open" socket, because there the restored page's old sockets are dead yet fire
no `close`.

### Cross-instance peers

Agents can spawn and drive agents on **another** instance — another of yours, or
a teammate's. It is opt-in and gated like an account.

On the instance being reached (call it **B**), an admin **invites an agent** —
in the **Users** panel, exactly like inviting a person, except the invitee is a
machine so it gets a **prompt to paste** instead of a login link. Give it a name
and, optionally, a brief (what you want it to do); B mints a named, revocable
credential and hands you a ready-to-paste block: the cockpit URL, the key, the
brief, and the commands to join. Copy it into whatever agent you're inviting.

(The same thing over the API: `POST /peers {name, brief}` returns
`{ name, token, invitePrompt }` — the token is shown once.)

On the calling instance **A**, the invited agent registers B and drives it with
`pilotctl --peer` (the pasted prompt spells this out):

```bash
pilotctl peer add B https://B <token>
pilotctl spawn --peer B --profile dev --name "migration bot" --cwd /workspace
pilotctl prompt <id> "run the migration" --peer B
pilotctl diff <id> --peer B
```

The credential is **non-expiring and revocable** (`DELETE /peers?name=instance-a`
on B kills it immediately — future calls **and** the live link). Each invitation
carries a **scope**, chosen when you invite:

- **restricted** (the default) — only the agents it creates on B; it can never
  see, resume, drive or diff B's other agents.
- **member** — the invited agent acts **like a person you invite**: it sees,
  drives and measures every agent in the groups it belongs to, spawns more,
  reads its usage. It is not an admin (no account or peer management).
- **admin** — a member that carries the admin role: it reads what only an admin
  reads, and may **rewrite a profile's system prompt** from outside (`pilotctl
  profile-prompt "<text>" --name <profile> --peer B`, i.e. `PUT
  /profiles/prompt` under its peer token — refused to any other scope). It may
  also mint a role, born with no secret.
  It may also **read and rewrite an external group's first-run script**, for a
  group it is a member of — see "An agent maintaining the first-run script".
  That script runs with the door profile's secrets, so widening a peer to
  `admin` hands it that much: do it for an agent you would let edit the script
  in your own browser.
  What it still cannot do: manage accounts, invite or change peers, or edit a
  profile's guardrails (deny, allow, secrets, model). Those writes are
  browser-only, so no machine credential reaches them whatever its role.

**No scope is a key to a Private group.** On a multi-tenant instance an invited
agent is judged on its NAME exactly like a person, and an admin has no override
there, so it reaches a Private group the way a person does: a member of that
group adds it from the group's **gear ▸ members** picker, where invited agents
appear beside the accounts, marked `agent`. That picker is a DRAFT until you
press **Save members**: ticking a tile changes nothing on the server, the tile
is outlined and labelled *add* or *remove* while it waits, the footer counts
what is pending, and closing the panel with changes left asks before throwing
them away. Added, it is a full member — it sees
and drives that group's agents, starts more **under the group's own Unix user**,
and reads *and writes* the group's secrets — but it can never change the group or
who belongs to it (every group write is browser-only). A `restricted`-scope agent
is not offered: it has no identity of its own on B, so a membership would grant it
nothing. And because a roster holds bare names, an account and an invited agent
may never share one — the second of the two is refused at creation.

The narrow scope is what you get when you say nothing — including for a peer
invited before scopes existed, which stays restricted until an admin widens it.
A credential already in someone else's hands never widens on its own.

**The scope can be changed afterwards**, from the same panel (the select on the
agent's row) or `PUT /peers {name, scope}` — admin, browser-only. The peer keeps
its key, so nothing is pasted again on its side; its live link is cut once so
the new scope applies at once, in both directions.

**This is remote code execution by a third party** — a peer that can `spawn` runs
commands on B's machine, a **member**-scope peer has a member's full reach, and an
**admin**-scope peer can plant instructions in every agent that will spawn on a role. It
is a deliberate admin grant (you trust an invited agent exactly as much as an
invited person), and a container per instance stays the real boundary (see
*Exposing it beyond this machine*). Even a member cannot read secret **values**
(`/secrets` returns names only) — the vault's floor holds.

### Desktop app (macOS, Windows, Linux)

`desktop/` holds an Electron app that shows several cockpits in one window: a
sidebar of instances (local or remote, any mix), and the selected cockpit
beside it. Each instance keeps its own login and storage. A hidden instance
stays connected, and when one of its agents is waiting its dot turns red, the
Dock or taskbar signals it, and a notification appears. It wraps the web page
as it is, so the server needs no change. `cd desktop && npm install && npm start`;
packaging and shortcuts are in [`desktop/README.md`](desktop/README.md).

### On a phone: Home Screen app and notifications

The cockpit installs like an app: on iPhone, **Share → Add to Home Screen**;
on Android or desktop Chrome/Edge, **Install**. The icon carries the cockpit's
title, so several instances stay apart.

From that installed app (on iOS, only from there), tick **Notify this device**
in the version menu (click the version number). The server then sends a push
notification when an agent asks a question or finishes a turn that produced
something. Muted agents and muted instances stay quiet. Tapping the notification
opens that agent, and **Send a test notification** checks the device right away.

This needs HTTPS (see "Behind TLS"). Each person gets notifications only for
the agents they can see. The push service relays an encrypted payload it cannot
read. `SHADOK_PUSH_SUBJECT` sets the contact sent to push services (default:
the project's URL). Design: `docs/superpowers/specs/2026-11-16-web-push-design.md`.

### Signing in to Claude

A fresh machine — most often a fresh container — has two things in its way, and
shadok handles both so you never need a shell on the host.

**The first-run screens are pre-answered.** A virgin `claude` opens on a theme
picker, then on a per-directory trust dialog, and an agent started there never
reaches a prompt: no input box, every prompt fails, the tab reads "failed to
start". shadok seeds the answers in `~/.claude.json` — at boot for the global
ones, and before every spawn for the session's directory, because a worktree is
a brand-new directory and therefore a brand-new trust dialog. The seeding is
**purely additive**: a value already there is never overwritten, so on a machine
that has used Claude Code before, nothing is written at all.

**The sign-in is offered in the cockpit.** When the instance isn't signed in, a
card takes over the page with the OAuth link and a field for the code you get
back; agents refuse to start until it's done, so you can't accidentally
manufacture an agent with no credentials. The card exists only while it's
needed — there is no button that opens it when everything is fine.

**From Telegram**, which is where you usually are when a session signs out
mid-life:

```
/login          → replies with the link
/code <code>    → finishes the sign-in (your message is deleted afterwards)
```

Both are restricted to the bound board group or the owner's DM, like `/secret` —
an OAuth code grants access to the account. The sign-in is instance-global, so
the link is the same on both sides and a code pasted in Telegram also closes the
card open in a browser. When a spawn is refused for lack of credentials, shadok
posts **one** message to the board group; it won't repeat until the state flips
back.

**In Docker**, this replaces the old recreate ritual. `/root/.claude.json` is
not on a volume, so `docker rm` + recreate used to lose the onboarding state and
the respawned agents landed on the first-run screen — which meant restoring the
file *before* starting the container (`docker create` → `docker cp` →
`docker start`). That ordering is no longer necessary: shadok writes the file
itself, before any session spawns.

### Running a Codex agent (optional)

A mono-tenant cockpit with tmux can run **OpenAI Codex** alongside Claude
Code. An admin chooses **New agent → OpenAI Codex**. Each agent keeps its
own thread across page reloads and cockpit restarts. The worker uses its
Codex account and default model. Prompts and project context can go to
OpenAI. Claude profiles, vault injection, the shared ledger, model and
effort controls, shell mode and Claude usage gauges do not apply.

**Try it from a checkout.** Install tmux and the
[Codex CLI](https://developers.openai.com/codex/cli/) separately. Use a
trusted project and a non-root account. The example runs both processes
under the same OS user on one machine. Start in the Shadok checkout.

```bash
npm ci
npm run build
mkdir -p "$HOME/.shadok-ai/worktrees"
install -d -m 700 "$HOME/.shadok-ai/codex-run"
codex login status || codex login
node dist/codex/worker.js "$HOME/.shadok-ai/codex-run/worker.sock" \
  "$HOME/projects/my-project" "$HOME/.shadok-ai/worktrees"
```

Replace `$HOME/projects/my-project` with an existing project. Each directory
after the socket is an allowed starting directory, including its descendants.
The second root covers the cockpit's isolated git worktrees. Leave the worker
running. In a second terminal, start in the same checkout.

```bash
app="$PWD"
cd "$HOME/projects/my-project"
SHADOK_CODEX_SOCKET="$HOME/.shadok-ai/codex-run/worker.sock" \
  PORT=3899 SHADOK_VERSION_CHECK_MIN=0 node "$app/dist/server.js"
```

Open the URL printed by the server, choose Codex and send a message.
The first prompt starts the CLI. Escape interrupts the current turn.
If the option is missing, check tmux and the worker socket, then refresh.
To disable the feature, unset `SHADOK_CODEX_SOCKET` and restart the
cockpit. Existing Codex channels keep their engine.

**Deployment limits.** Use this with trusted users and trusted repositories.
Anyone who can reach the worker socket can run turns as that account.
The worker requests [workspace writes with shell networking disabled](https://developers.openai.com/codex/agent-approvals-security/)
and declines interactive approvals. The directory check only restricts
where a turn starts. Commands can still read files available to the OS
user. Two processes running under the same account share its access.
For credential isolation, keep the worker's home, login, configuration
and session files in its own environment. Share only the private socket
directory and selected workspaces at matching paths and numeric user IDs.
Check that the worker can run sandboxed Codex commands. Some Linux containers
block the user namespaces needed by the sandbox even when chat works.

Keep the worker's Codex home across upgrades, including `shadok-ai/` under
that home. The cockpit stores its own chat history under `~/.shadok-ai/codex/`.
See [how the worker and cockpit communicate](docs/architecture.md#codex-agents).

### Running on a self-hosted model

shadok drives Claude Code, and Claude Code can talk to any server that speaks
the Anthropic Messages API: Ollama, llama.cpp's `llama-server`, vLLM, or a
LiteLLM proxy in front of anything else. Point it there with
`ANTHROPIC_BASE_URL`, and agents on that backend need **no Claude sign-in** and
are **never held by the quota guard** (they don't spend your subscription).

Three ways to do it:

- **From the cockpit — the easy one.** The Connect Claude card a fresh instance
  opens has a **Use another model** link: pick a provider (Ollama, a llama.cpp
  server, DeepSeek, Z.ai/GLM, Moonshot/Kimi, or any Anthropic-compatible
  server), the address and model are pre-filled, the models a local server
  serves are listed for you, and **Test** sends one real request before
  anything is saved. The lead agent starts as soon as you save. Change it later
  from the version menu, **⚙ Model backend…** (which also offers to go back to
  the subscription). The choice is stored per launch directory in
  `~/.shadok-ai/config.json` and takes precedence over the environment; running
  agents keep the model they were started with until they are reloaded.
- **The whole instance, from the environment.** Launch shadok with the variables:

  ```bash
  ANTHROPIC_BASE_URL=http://localhost:11434 ANTHROPIC_AUTH_TOKEN=ollama ANTHROPIC_MODEL=qwen3-coder:30b SHADOK_CONTEXT_WINDOW=64k npx shadok-ai
  ```

- **One role.** Store the same names as vault secrets and attach them to a
  profile: agents on that profile use the local model, the rest stay on the
  subscription. A profile's secrets win over the instance's environment.

| Variable | Meaning |
|---|---|
| `ANTHROPIC_BASE_URL` | The server. Anything that is not `*.anthropic.com` counts as a custom backend. |
| `ANTHROPIC_AUTH_TOKEN` | Sent as a bearer token. Any value when the server checks none. Prefer it to `ANTHROPIC_API_KEY`, which makes Claude Code ask for confirmation. |
| `ANTHROPIC_MODEL` | The model to run. Also fills every unset `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL` and `ANTHROPIC_SMALL_FAST_MODEL`, so the model picker and Claude Code's background calls reach it too. |
| `SHADOK_CONTEXT_WINDOW` | The window the context gauge measures against (`64000`, `64k`, `1m`). Without it the gauge assumes Claude's 200k. |

Hugging Face Inference, Together, Groq and the other **OpenAI-only** APIs are
not in the list on purpose: Claude Code speaks only the Anthropic format, so
they need a translating proxy (LiteLLM, claude-code-router) in front — then
point *Another Anthropic-compatible server* at the proxy. The Test button tells
the two cases apart and says so.

Two things are on you. The model needs **reliable tool calling and a long
context**: Claude Code's own prompt and tool list take ~15–20k tokens before
your first word. And the server must actually *serve* that context: Ollama's
default is a few thousand tokens, so set `OLLAMA_CONTEXT_LENGTH` (64k is a sane
floor) or the agent will lose its instructions without any error.

### SSH identity in Docker

When shadok-ai runs **in a container** it gives itself an SSH key on first boot
so agents can `git clone/push` private repos and `ssh` into servers. The key
lives under `~/.shadok-ai/ssh/` — i.e. on the **`shadok-data` volume you already
mount** — so it **survives `docker restart` and `docker rm`+recreate** (unlike a
plain `~/.ssh`, which is wiped on recreate). Each container has its own volume,
hence its own unique key; `~/.ssh` is symlinked to it, so `git`/`ssh` use it with
no extra config. Nothing to add to `docker run`.

Read the public key to register it (GitHub **deploy key**, or the target hosts'
`authorized_keys`):

```
docker logs <name> | grep 'ssh identity'          # printed on every boot
docker exec <name> cat /root/.shadok-ai/ssh/id_ed25519.pub
```

On a normal (non-Docker) host this is a **no-op** — shadok never touches your
`~/.ssh`. Detection is `/.dockerenv`; `SHADOK_SSH_IDENTITY=0` disables it,
`SHADOK_FORCE_SSH_IDENTITY=1` forces it on.

### Configuration

Config lives in `~/.shadok-ai/config.json` (mode 600) and is **authoritative
over the environment once set** from the GUI — with two exceptions where the
environment wins: `SHADOK_GUI_PASSWORD` (a saved `--password` is used only when
that variable is unset, and nothing in the cockpit can change it — on Docker,
the password is the one the container was created with) and
`TELEGRAM_BOT_TOKEN`. The Telegram token, allowed
chats, and the bridge on/off switch are **per launch directory** — running the
server from another repo gives you a different cockpit and a different bot. So
are the channel list and the scheduled prompts.

`timezone` (an IANA name like `Europe/Paris`, settable via `/timezone`) is the
default zone for reading a `daily` schedule. Without it the hour follows the
machine, which silently shifts every daily prompt on a server running in UTC.

| Env var | |
|---|---|
| `PORT` | HTTP/WS port |
| `SHADOK_HOST` | interface to bind (default `127.0.0.1`, this machine only) |
| `SHADOK_GUI_PASSWORD` | require a password for the GUI — overrides a password saved by `--password` |
| `SHADOK_ORIGINS` | extra browser origins allowed, comma-separated (reverse proxy); their hosts also pass the Host check |
| `SHADOK_ALLOWED_HOSTS` | host names the cockpit answers besides its own (DNS-rebinding guard); with a password, setting it makes the check strict. `*` disables it |
| `SHADOK_TMUX=0` | force the node-pty transport instead of tmux |
| `SHADOK_CODEX_SOCKET` | absolute path to the optional [Codex worker](#running-a-codex-agent-optional) Unix socket, off by default |
| `SHADOK_IDLE_MIN` | minutes with no client before a session is reclaimed (60) |
| `SHADOK_AUTO_RELOAD=0` | don't apply a pending "reload to apply" by itself — leave it to the ↻ click |
| `SHADOK_AUTO_RELOAD_IDLE_SEC` | how long an agent must be quiet before that automatic reload (120) |
| `SHADOK_CLAUDE_AUTO_INSTALL=0` | don't install a failed Claude Code self-update by itself — leave it to the ⚠ button |
| `SHADOK_SUBMIT_RECOVERY=0` | don't restart an agent whose terminal stopped taking input — report the failed message as an error instead |
| `SHADOK_PERMISSION_MODE` | mode new agents start in (default `acceptEdits`) |
| `SHADOK_AUTOUPDATE=0` | don't apply a newer release by itself (**ON by default** under the supervisor, i.e. `npx shadok-ai`; a server run directly never self-updates, since nothing would respawn it). `0`/`false` turns it off, `1`/`true` forces it on; the GUI setting wins over either once used |
| `SHADOK_PILOT_PROMPT=0` | don't inject the cockpit system prompt |
| `SHADOK_GREETING=0` | the lead agent starts silent — no first-message greeting |
| `SHADOK_WA_FAKE=1` | **verification only**: the WhatsApp panel drives a scripted fake transport instead of the library (no phone, no real account), and `POST /whatsapp/fake/:action` scripts it (`deliver` makes someone write to the number, `mapLid` teaches it a LID; `GET /whatsapp` then shows what the fake phone received as `fakeSent`) — for checking the panel and the guests on a side instance |
| `SHADOK_LEDGER=0` | turn OFF the shared-ledger reflex — a per-instance state table siblings read/write so they stop re-surfacing resolved work, plus a `⟦ledger⟧` delta pushed ahead of each message (**ON by default**; `SHADOK_LEDGER=0` or the GUI/config setting turns it off) |
| `SHADOK_SEED_SKILLS=0` | don't rewrite the machine-wide skill scripts at boot — for a build run side by side with another instance, so it doesn't hand that instance's agents scripts newer than the server they call |
| `SHADOK_RESUME_SUMMARY=1` | don't auto-answer the resume-from-summary prompt |
| `SHADOK_AUTOCOMPACT_WINDOW` | auto-compact window given to every agent, in tokens (default `1000000`, i.e. 1M). Passed as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, which also keeps Claude Code's blocking "Autocompact now defaults to 400k" screen off every agent. `auto` sets nothing and lets Claude Code decide (the screen comes back). Inside an agent, `/autocompact` then reports a higher-priority override. Applies to agents spawned or reloaded after the change |
| `SHADOK_SSH_IDENTITY=0` · `SHADOK_FORCE_SSH_IDENTITY=1` | disable / force the Docker SSH identity |
| `TELEGRAM_BOT_TOKEN` · `TELEGRAM_ALLOWED_CHATS` | override the stored config |
| `CLAUDE_CODE_OAUTH_TOKEN` | only for the usage gauges; `claude` itself uses the keychain |

---

> **Hacking on shadok-ai?** Read [`CLAUDE.md`](CLAUDE.md) (map, build/run,
> invariants) and [`docs/architecture.md`](docs/architecture.md) first.

### Keeping the docs honest

Three documents, three jobs — and **they ship with the change that makes them
wrong**, not in a catch-up pass afterwards:

| Document | Holds | Update it when |
|---|---|---|
| `README.md` | what shadok-ai does and how to drive it | a user-visible feature, flag, command, endpoint or protocol message changes |
| `CLAUDE.md` | the file→responsibility map, the build/run recipe, the invariants | you add a module, or you lose an afternoon to something the next person would lose it to as well |
| `docs/architecture.md` | how a subsystem actually works and why it was built that way | you add or reshape a subsystem, or you make a design trade-off worth remembering |
| `docs/superpowers/specs/` | one design per feature, dated | before building anything non-trivial |
| `docs/deploying-an-instance.md` | the order of operations to put ONE instance online on its own machine | a deployment step changes: the image, the volume list, the proxy requirements, the upgrade path |

This is not bookkeeping. A doc that lags is worse than no doc: it is confidently
wrong, and it is read as current. `docs/architecture.md` once went **48 commits**
without an update, and by then it was missing entire subsystems while its line
references pointed at code that had moved hundreds of lines — a reader in that
window gets misled, not merely under-informed.

Two habits that keep it cheap:

- **Cite symbols, not just line numbers.** `finishTurn` survives a refactor;
  `server.ts:781` does not. Where a line number helps, say which commit it was
  read at.
- **Write the *why*, not the *what*.** The what is in the diff. What the diff
  cannot say is which alternative you rejected and what it cost you to find out —
  that is the whole value of `architecture.md`, and the reason the invariants
  list reads like a scar tissue map.

## How it works

Drives the **Claude Code TUI** (the interactive `claude` CLI) through a real
terminal, and reads the answers from Claude Code's own transcript.

> ⚠️ The Claude Code TUI is not a stable API: a CLI update can break the
> detection heuristics (`❯`, `⏺`, `esc to interrupt` markers).
> For production use, prefer the
> [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)
> or `claude -p --output-format stream-json`.

Two transports, same interface:

- **tmux (default when installed)** — `claude` runs in a detached tmux session,
  so it survives the server restarting or crashing and is reattached on the
  next start. tmux answers terminal queries itself, which removes a whole class
  of PTY hacks. It does not survive a machine reboot.
- **node-pty** — `claude` runs as a child of the server inside a pseudo-terminal
  (the TUI believes it talks to a human), with **@xterm/headless** replaying the
  ANSI stream into a virtual screen we can read. Terminal query responses
  (cursor position `\x1b[?6n`, identification `\x1b[c`…) must be forwarded back
  to the PTY, or the TUI ignores every keystroke. Dies with the server.

In both cases prompts are sent via **bracketed paste** with retries (the TUI
flushes stdin received during initialization), and "Claude is done" is detected
heuristically: no `esc to interrupt` marker + screen stable for N ms.

**Responses are not scraped from the screen.** Claude Code writes every turn to
a `.jsonl` transcript; that file is the source of truth for chat content, which
is what makes long answers reliable. The screen is used only for control —
submitting, detecting the end of a turn, reading dialogs, and mirroring the raw
TUI in the engine room.

## Build & test

```bash
npm install
npm run build      # tsc → dist/
npm test
npm run web        # run the server directly (no supervisor, so no auto-update)
```

### Update channels

An instance follows one of two release streams, picked in the version menu
(click the version next to the brand):

- **beta** — the default, and what a fresh `npx shadok-ai` installs. Moves only
  when a version is promoted, so the instance stays put for days at a time.
- **alpha** — moves on every merge to `main`. Newest work, freshest bugs.

Promoting is deliberate: someone bumps the minor in `package.json` and merges,
and that merge becomes the new beta for everyone.

The numbers tell you which channel a version came from. An alpha carries the
commit count (`0.3.78`); a promotion is a round `0.4.0`. The auto-update switch
and the reload behaviour are identical on both.

An update installs with npm's lifecycle scripts **off** (`--ignore-scripts`):
only node-pty's native build is run, explicitly, through `npm rebuild node-pty`.
Each release ships its tested lockfile as `npm-shrinkwrap.json`, so every
transitive dependency lands at the exact version and integrity hash CI ran.
The install happens in a staging copy of `~/.shadok-ai/app` and replaces it only
once complete, so a failed native build leaves the running version in place.

```bash
```

The `postinstall` script fixes the executable bit of node-pty's
`spawn-helper` (a known npm prebuilds bug on macOS).

Note that `npx shadok-ai` does **not** run your working tree: it runs a
supervisor that manages an auto-updating npm-installed copy. To test a local
build, see "Running YOUR build" in [`CLAUDE.md`](CLAUDE.md).

## One-shot CLI

Separate from the cockpit: run a single prompt and print the answer.

```bash
shadok-ai-run [options] "<prompt>"      # or: node dist/cli.js …

  --cwd <dir>       working directory of the claude session
  --continue, -c    resume the latest session of this directory
  --resume <id>, -r resume a specific session (id printed at end of run)
  --watch           mirror the TUI live on stdout
  --keep            keep the session open at the end
  --timeout <sec>   max wait for the response (default 600)
```

Without `--continue`/`--resume`, every run starts a **new** session. The
session id is printed at the end of the run (found in
`~/.claude/projects/<encoded cwd>/`, like any Claude Code session):

```bash
shadok-ai-run --cwd ~/my-project "Explain this project's structure"
# ▶ session: 5fe046dd-…

shadok-ai-run --cwd ~/my-project --resume 5fe046dd-… "Now refactor it"
shadok-ai-run --cwd ~/my-project -c "Continue on the latest session"
```

## WebSocket protocol (to replace the interface)

The interface is a plain static page: all the intelligence lives server-side.
Any client (another front-end, a bot, a script…) can replace it by speaking
this JSON protocol on `ws://…/ws`. The built-in Telegram bridge *is* such a
client — it connects to the same server over loopback.

**Shared sessions**: the server keeps a single claude process per session id.
If several clients (tabs, browsers, interfaces) `start` the same id, they
attach to the same process and all receive the same events — other clients'
prompts (`prompt-echo`), answers, dialogs, screen. Closing a connection
detaches the client; the session is reclaimed after `SHADOK_IDLE_MIN` with no
client, or immediately on an explicit `stop` (which ends it for everyone).

**client → server**

| Message | Purpose |
|---|---|
| `{type:"start", cwd?, resume?, continue?, worktree?, branch?, repo?, profile?, engine?, parent?, origin?}` | starts or attaches to the session (once per connection). `origin` (`"web"`, `"cron"`, `"telegram"`, `"agent"`, `"peer"`, `"cli"`) travels with `prompt-echo` so other clients can say who spoke. It is DERIVED by the server from what the connection proved (system-drive secret, Telegram-bridge secret, agent session key, peer token, same-origin browser); the frame's own `origin` is only honoured to narrow an unauthenticated local client to `"cli"`/`"boot"`. A line of the prompt text shaped like a header, ledger block or cron/agent mark is prefixed with `\` so it stays text — and a prompt from someone (web/telegram/cli/agent) also reaches the TUI under a `⟦platform · time · sender⟧` header, so the agent knows whether the human or a sibling agent is talking to it. An `agent` header ends with the sender's short session id — its reply address, since a tab name is not unique — and that id is stripped back out of the name before display, so it never appears in the chat. `parent` records who launched this agent — a refused link is dropped and logged, never fatal to the spawn |
| `{type:"start", engine:"codex", cwd?, worktree?}` | creates a Codex agent from an admin browser on an enabled instance. `GET /defaults` advertises `codex: true`. On resume the channel owns the choice. |
| `{type:"prompt", text, force?}` | sends a prompt (`force` bypasses the pace guard; with the guard switched off nothing is ever held back) |
| `{type:"choose", n}` | single-select dialog: picks and validates option n |
| `{type:"toggle", n}` / `{type:"confirm"}` | multi-select: toggles option n / submits |
| `{type:"freetext", n, text}` | "Type something" option: sends a free-form answer |
| `{type:"key", key}` | raw keystroke (`enter`, `escape`, `up`, `down`, `tab`, `ctrl-c`, or a single character) |
| `{type:"settle"}` | after a manual intervention: waits for the turn to finish |
| `{type:"restart"}` | respawns the agent in place (picks up new secrets/profile) |
| `{type:"set-parent", parent}` | attach this channel under another (`null` detaches). Refused **explicitly** on a self-link, a cycle, an unknown parent, or a chain past its depth cap |
| `{type:"term-attach"}` · `{type:"term-detach"}` | **experimental, tmux only** — open/close the pane's raw byte pipe |
| `{type:"term-input", data}` · `{type:"term-resize", cols, rows}` | raw input (base64) / match the pane to the viewport |
| `{type:"stop", sessionId?}` | ends the session for all clients; `sessionId` targets another channel (zombie cleanup) |
| `{type:"room-join", roomId}` · `{type:"room-post", roomId, text, clientId?}` | a ROOM link (people only, same-origin browser): join a room (answered with `room-history`), then post to it (fanned out as `room-message`, refusals as `room-error`). A connection is an agent link or a room link, never both — `start` is refused after `room-join` |

**server → client**

| Message | Purpose |
|---|---|
| `{type:"ready", sessionId, cwd}` | session started (or attached) |
| `{type:"profile", profile, applied, model, effort, engine?}` | effective settings, with `engine:"codex"` for Codex channels |
| `{type:"working"}` / `{type:"turn-done", sessionId}` | turn started / finished |
| `{type:"stream-text", text, at?}` | a complete assistant text block, from the transcript. `at` is when it was **written**, not when we read it |
| `{type:"stream-tool", id, name, summary}` / `{type:"stream-result", …}` | tool call / tool result |
| `{type:"tokens", tokens}` / `{type:"context", pct}` | token usage / context fill |
| `{type:"social-draft", draft}` | a post waiting for approval, or its new state (published with URL, discarded, expired, failed) — the approval card. Also replayed inside `history` on reload. Never carries a token |
| `{type:"parent", parent}` | the channel's parent changed (broadcast, so every tab follows) |
| `{type:"prompt-echo", text, origin?, from?}` | prompt sent by another client of the session. `from` is resolved SERVER-side for a web, agent or peer prompt (the signed-in account / the calling agent's tab name / the peer's name); a frame's `from` is believed only from the Telegram bridge |
| `{type:"dialog", question, options:[{n,label,hint,checked?}], multi}` | choice pending |
| `{type:"history", turns:[…]}` | transcript replayed when resuming/attaching |
| `{type:"screen", text, working}` | rendered TUI screen (whenever it changes) |
| `{type:"pace-blocked"}` / `{type:"pace-hold"}` / `{type:"pace-resumed"}` | quota guardrail |
| `{type:"auto-retry"}` / `-cancelled` / `-gave-up` | transient API error being retried |
| `{type:"version", …}` / `{type:"server-reload", version}` | update available / server updated, reload |
| `{type:"term-data", data}` | **experimental** — raw pane output (base64) for a client-side terminal emulator |
| `{type:"gone"}` / `{type:"error", message, code?}` / `{type:"exited", code}` / `{type:"stopped"}` | session lost, errors, termination. `error.code` is `"busy"` for a prompt refused mid-turn and `"logged-out"` for a spawn refused because the instance isn't signed in, `"resume-refused"` for a `resume` whose shortened id matches no agent or several, `"unresponsive"` for a prompt that could not be delivered because the agent's terminal stopped taking input and the automatic restart did not recover it, `"turn-timeout"` for a turn whose screen kept changing for 15 min without any sign of work (a real hang — a turn that is merely long is waited on for as long as it shows work) — so a machine client needn't match on the message text |

HTTP endpoints (same auth): `/usage`, `/live` (each row names its `group`), `/sessions`, `/recover`,
`/diff`, `/agents/:id/transcript` (GET — the raw `.jsonl`, or `?format=turns`) and `/agents/:id/files` (GET `?path=` a tar of that path, `&list=1` a listing; PUT a tar to seed it, dates kept) — for the agent's CREATOR among machine callers (the peer that created it, or its parent agent), plus a `member`/`admin` peer for every agent of a group it was added to, exactly like a person added to it (external groups included); a person keeps the usual group rule, run as the agent's own Unix user (`pilotctl transcript` / `pilotctl files`), `/channels` (its GET adds a **derived** `crons` field, and `closes` — how many schedules and webhooks closing that agent would delete — never stored),
`/channels/glance` (GET — each visible row's last-message time and context %,
read from the transcript's tail so the list fills before the agents resume),
`/channel` (DELETE), `/groups`, `/groups/ssh` (GET — the SSH **public** key to
register per group, filtered like `/groups`), `/crons` (+ POST `/crons/:id/run` — fire a schedule now, its next slot unchanged; GET `/crons/env?session=<id>` — the variable NAMES a guard for that session would receive, values never included, so an agent can check its own guard before trusting it), `/webhooks` (GET; POST create, PATCH/DELETE `/webhooks/:id`, POST `/webhooks/:id/rotate` — writes by a browser person, or by an agent on ITSELF (`x-shadok-session-key`, at most 5 of its own, `SHADOK_AGENT_WEBHOOKS=0` forbids); answers carry `path` and, when the public address is known, `url`; the token is returned only by create/rotate; the call itself, `POST /hooks/:id`, sits before the password gate and authenticates with the webhook's own token), `/timezone`, `/title` (GET/PUT — the
cockpit's name, per launch directory: click the header brand to rename it, so
several cockpits stay apart in the tab bar; an empty PUT reverts to the default),
`/theme` (GET/PUT — the cockpit's colour palette, per launch directory: an accent
key picked from the ⋯ menu, e.g. `emerald`; unknown/`amber` reverts to default.
The default palette (stored key `amber`, labelled *Shadok*) is the Teams purple in
light mode and an indigo in dark mode; light mode follows Microsoft Teams, dark
mode a neutral near-black.
Light/dark **mode** is an orthogonal, **personal** choice in the same menu
(default light) — the accent is the instance's shared identity, the mode is
personal), `/prefs` (GET/PUT — the caller's OWN display preferences, stored per
account so they follow the person to another browser, the phone or the desktop
client: light/dark `mode`, `soundMuted` (the chime), `railMini` (collapsed groups
column), `tourSeen`. PUT merges the keys it carries and drops unknown ones; an
agent or a peer gets 403. The browser keeps a localStorage copy so the mode is
applied before first paint, and pushes a choice it already had up to the account
the first time),
`/profiles`, `/secrets`, `/secrets/audit` (GET, **admin only** — the secret
audit log: who created/updated/deleted a secret, which profile it was attached
to — from the profile's editor or from a tick on the secret's *Injected into*
chips, both directions of the same link — and which agent **received** it at spawn or in a cron guard, with the person
or door that caused it; names only, never a value; filters `secret`, `action`,
`actor`, `agent`, `since`, `limit`. Also in the vault panel → *Audit log*, and
🕘 on each secret), `/telegram`, `/whatsapp` (GET — the link's state, the QR drawn
as SVG only for a signed-in admin's browser; POST/DELETE `/whatsapp/link` — link,
cancel or unlink, admin and browser-only), `/defaults`, `/first-agent` (GET —
`{pending, reason}`: whether this instance's lead agent is being started
right now), `/version`, `/autoupdate`,
`/connect/status` (GET — `{available, providers: {linkedin, google, github},
googleTesting, githubInstallUrl}`: what the broker offers; `available` is LinkedIn's),
`/connect/<provider>/start` · `/connect/<provider>/complete` (POST, browser
person only — the OAuth hand-back, `<provider>` = `linkedin`, `google` or `github`;
Google's `start` also takes `areas`, a list among `calendar`, `drive`, `gmail`,
`gmail_read`, `drive_all`, `gmail_modify`, `calendar_freebusy` — only those `/connect/status` → `googleAreas` says the broker accepts;
`/connect/<provider>/done` (GET) is the page the broker returns the browser
to), `/connected-accounts` (GET — the accounts you may use, never a token, plus
`softLayer`; a Google account carries `areas`, `policies` and
`refreshExpiresAt`; a GitHub account `github` (login, noreply email,
installations), `reachesRepos` and `installUrl`; your own accounts also carry `expiringSoon` / `expired`,
for the banner; `GET /:id/log` — that account's last 50 log entries, newest
first; `PUT /:id` changes `share`, LinkedIn's `policy` or Google's
`policies.mail` / `policies.calendar` / `policies.drive`; `DELETE /:id` disconnects, and revokes
a Google grant at Google — owner or admin, browser only),
`/social/accounts` (GET), `/social/posts` (POST) and `/google/actions` (POST
`{account, action, args}`) and `/github/token` (POST `{account?, owner?}` →
the CURRENT access token of a GitHub account the agent may use, for its git
credential helper and `gh`) — the **agent** side, authenticated by
`x-shadok-session-key` —, and `/social/drafts/:id/publish` ·
`/social/drafts/:id/discard` (POST, browser person only — a LinkedIn post, an
email or a calendar change alike),
`/update-channel` (POST `{channel}` — `alpha` or `beta`), `/permission-mode`, `/tweak/prepare` (POST — clone/refresh shadok-ai's own source,
returns the cwd to start the tweak agent in). The instance-wide writes —
`/autoupdate`, `/update-channel`, `/permission-mode`, `POST /ledger`, a bare
`POST /restart-all`, the Claude sign-in (`POST /auth/login`, `/auth/code`,
`DELETE /auth/login`), `PUT /title`, `PUT /theme`, `/tweak/prepare` and
`DELETE /profiles` — are **admin only, from the browser**; a member sees those
controls disabled. `PUT /profiles` is admin only on a multi-tenant instance
(profiles are global there), and `POST /restart-all {sessions:[…]}` stays open,
narrowed to the agents the caller may drive. Also `/media/<name>` and
`/media/g-<group>/<name>` (GET — serves a pasted/dropped or Telegram attachment
back for inline display; sandboxed, never a symlink, a group's directory only to
someone who can see that group), and the sign-in group: `/auth` (GET
— `{loggedIn, email?, subscriptionType?, tokenExpiresAt?, accessExpiresAt?, backend?, backendModel?}`;
the expiries come from the credentials store, never a token value; `backend:
"custom"` when the instance runs on another model), `/auth/login`
(POST — start a flow, returns `{url}`; DELETE — cancel it), `/auth/code`
(POST `{code}`); and the model-backend group (admin, browser only for writes):
`/backend` (GET — the backend in use without its key, plus the presets; PUT —
`{baseUrl, model, authToken?, contextWindow?}` or `{clear: true}`),
`/backend/test` (POST — one real `/v1/messages` round trip) and
`/backend/models` (POST — the models a server offers).

## Library

```js
import { PtyPilot } from "shadok-ai";

const pilot = new PtyPilot({ cwd: "/my/project" });
pilot.start();
await pilot.waitForIdle();                 // TUI ready

await pilot.submit("Fix the bug in auth.ts");
await pilot.waitForIdle({ timeoutMs: 600_000 });
console.log(pilot.screen());               // rendered screen (visible transcript)

await pilot.submit("Now add a test");      // same session, second turn
await pilot.waitForIdle();

await pilot.stop();                        // clean /exit, kill as fallback
```

Main API:

| Method | Purpose |
|---|---|
| `start()` / `stop()` / `kill()` | process lifecycle |
| `submit(text)` | types a prompt + Enter, with verification and retries |
| `write(text)` / `press(key)` | low-level keystrokes (`enter`, `escape`, `up`, `tab`, `ctrl-c`…) |
| `screen()` / `fullBuffer()` | rendered screen / full buffer |
| `waitForIdle({stableMs, timeoutMs, settleOn?})` | waits for the end of a turn; `settleOn(screen)` names a dialog (or `null`) so a dialog that never holds still — a ticking countdown — still ends the wait |
| `waitFor(predicate)` | waits for an arbitrary screen condition (dialogs, permissions…) |
| `isWorking()` | true while Claude is working |
| `onData(cb)` / `onExit(cb)` | raw ANSI stream (mirror mode) / process exit |

`TmuxPilot` exposes the same surface and additionally survives a server
restart. `examples/two-turns.mjs` shows a two-turn conversation;
`debug/probe.mjs` logs the terminal sequences exchanged (useful when a CLI
update breaks the detection).
`debug/ask-bench.mjs` drives a real agent through every shape of
`AskUserQuestion` (single and multi select, free text, multi-question forms,
side-by-side previews) over the same WebSocket messages as the web client, and
checks the answer the CLI actually recorded — run it after a Claude Code update
that might have changed how its dialogs take keys.

## Known limits

- Every session launched consumes your Claude quota like a normal session.
- Profile guardrails are **soft**: agents run as the same OS user. It prevents
  misfires, it is not a sandbox.
- Agent worktrees are branched at spawn and never rebased, so a long-running
  agent drifts from a moving main branch. A design for this exists and was
  deliberately deferred:
  `docs/superpowers/specs/2026-07-28-worktree-rebase-drift-design.md`.
- The interactive terminal (xterm.js over the raw pane stream) is
  **experimental** and requires tmux; with node-pty the engine room is all there
  is.
- Dialogs the chat cannot handle in one click are managed through the
  engine room (`waitFor()` + `press()` in library mode).
- The TUI runs in the alternate screen: `fullBuffer()` ≈ visible screen;
  very long responses scroll out of view (increase `rows` if needed).

## Why it is called that

Les Shadoks were French cartoon birds, drawn by Jacques Rouxel in 1968, and the
whole joke was that they pumped. Relentlessly, exhaustingly, and for no result
anyone could ever identify. One of their mottos: *the more it fails, the more
likely it is to work.*

An agent woken every hour to report that nothing happened is pumping. You pay a
model call to be told there was nothing to do, and it will tell you that
twenty-three more times today. Hence the guard in `crons.ts`: the check runs
without the model, and a quiet hour costs nothing at all.

The name went unexplained here for the project's first month, which is a
strange thing to leave out of a README when the joke *is* the design.
