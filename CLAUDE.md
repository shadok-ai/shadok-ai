# CLAUDE.md — shadok-ai

Read this first. It exists so you can evolve shadok-ai **without re-scanning
the whole codebase** and **without repeating the mistakes already made**.
Keep it up to date when you change architecture, invariants, or the protocol.

This file is the **map and the rules**, kept small on purpose so it costs
little context. The **detail** lives one hop away and is load-bearing, not
optional: the full war stories behind each rule in
**[`docs/invariants.md`](docs/invariants.md)**, the per-file and per-subsystem
deep dive (and the full `/ws` + HTTP reference) in
**[`docs/architecture.md`](docs/architecture.md)**. The invariant NUMBERS here
are stable cross-reference handles ("see invariant 32") into that file — do not
renumber them. **Before you change a subsystem, read its architecture section
and the invariants it cites.**

## What shadok-ai is

A **web cockpit that drives multiple real Claude Code TUI sessions in
parallel**. Each "channel" in the UI is one `claude` process. It runs on the
user's **Claude subscription** (not the API), via a pseudo-terminal or tmux —
so it's Claude Code piloting Claude Code, with a browser chat on top.

It largely **built itself** (agents in git worktrees). See `docs/architecture.md`
for the deep dive; `docs/superpowers/specs/*` for per-feature design specs.

## Build / run / restart (do it exactly this way)

```bash
npm run build          # tsc → dist/  (ALWAYS build before restarting)
```

The server runs under a **detached supervisor**, `node dist/main.js`, launched
from the repo. The supervisor doesn't run your working tree: it runs the
**npm-installed** copy (`~/.shadok-ai/app/node_modules/shadok-ai/dist/server.js`)
and auto-updates it. Every merge to main publishes a new version
(`.github/workflows/publish.yml`, version = `major.minor.<commits since that minor>`), so a
running instance picks up merged work on its own within minutes.

UI: **http://localhost:3789**. Logs: `~/.shadok-ai/local-supervisor.log`.
Health: `curl -s -o /dev/null -w '%{http_code}' localhost:3789/`.

- `package.json` only sets the `major.minor` base — the CI computes the published
  patch. A local version "behind" npm is normal, not a symptom.
- `CLAUDE_CODE_OAUTH_TOKEN` is only for the `/usage` (pace) endpoint; `claude`
  itself authenticates via the keychain.
- Never `cat` the token or print it. Extract it in the shell, pass via env.

### Running YOUR build (to check a fix before merging)

**Run it side by side on a free port. Never take over 3789.** Stopping the
running instance kills every sibling `sk-*` session mid-work — including, when an
agent does it, the very session driving the change (invariant 8,
`context/pilot-prompt.md`). Don't edit `~/.shadok-ai/config.json` either: the
running instance reads it.

```bash
npm run build
PORT=3899 SHADOK_VERSION_CHECK_MIN=0 SHADOK_SEED_SKILLS=0 node dist/server.js
```

Four properties make that safe, and all four are load-bearing — change one and
you're back to the old failure:

- `PORT` sets where the port walk *starts* (`START_PORT` in `server.ts`). It does
  not remove the walk: `MAX_PORT_TRIES = 20` still applies, so a busy 3899 climbs
  to 3900 — never down toward 3789.
- `SHADOK_VERSION_CHECK_MIN=0` closes the gate on the version poll
  (`if (VERSION_CHECK_MIN > 0)` in `server.ts`). That poll is what would install
  the npm release and exit for the supervisor to respawn — i.e. your build
  vanishing without a word. Note `triggerUpdate` has a *second* caller, the
  `POST /autoupdate` handler; it needs a deliberate request, so
  just don't tick the GUI checkbox. `autoUpdate: false` in the config reaches the
  same end, but by mutating state the running instance shares — prefer the env var,
  which now genuinely forces it OFF rather than merely failing to turn it on.
  Self-update DEFAULTS to on, so this belt carries more than it used to — but it is
  no longer the only one: that default is gated on `SHADOK_SUPERVISED`, set by
  `main.ts` alone, so a `dist/server.js` you launched yourself does not self-update
  even when you forget this variable (`resolveAutoUpdate`). Keep setting it anyway;
  it is what silences the poll itself.
- The Telegram token is keyed by **launch dir** (`cfg.tokens?.[cwd]` in
  `config.ts`), so an instance started from a worktree has no token and starts no
  bridge. That's what lets the two coexist: only one process can long-poll the bot.
  A `TELEGRAM_BOT_TOKEN` in the env overrides the per-dir lookup and *would* steal
  the bot — so confirm your startup output has no `telegram:` line.
- `SHADOK_SEED_SKILLS=0` stops the boot from rewriting the **machine-wide** skill
  scripts (the server HOME's `~/.claude/skills`, plus `/etc/claude-code/.claude/skills`
  in multi-tenant). Those live OUTSIDE your tree and are refreshed at every boot,
  so without this your build hands every agent on the host — the production
  server's included — scripts newer than the server they call. Measured: the
  ledger skill began posting a route the running build did not serve, so `record`
  answered 404 host-wide while `check` kept working. See invariant 57.
- When your shell exports `SHADOK_GUI_PASSWORD` / `SHADOK_HOST` (an agent's does),
  launch with `env -i HOME=$HOME PATH=$PATH PORT=3899 SHADOK_VERSION_CHECK_MIN=0 node dist/server.js`
  — otherwise the side-by-side build silently becomes a password-gated (and, on a
  capable host, multi-tenant) instance.

Verify you're really on your build: `curl -s localhost:3899/version` must report
the local `current` (the `version` in your checkout's `package.json`), not the published one. Check
`curl -s -o /dev/null -w '%{http_code}' localhost:3789/` still answers `200`
before and after. Stop your instance when done; nothing to restore.

No interactive browser? Borrow Playwright from `~/projects/aibrowser`
(`node_modules/playwright`, required by absolute path — don't install into the
worktree), screenshot, and **read the screenshots back**. Capture the console too:
a CSP violation or a failed module import is how invariants 10 and 12 show up, and
both are silent in the DOM.

## Architecture map (file → responsibility)

A quick per-file index. The FULL responsibility of each file — the war stories, the invariants it owns, the traps — is in **[`docs/architecture.md`](docs/architecture.md)** (per-subsystem deep dive) and its module table there. Read that before changing a file here. A `§` below names a section of that file.

| File | Responsibility (one line) |
|---|---|
| `src/server.ts` | HTTP + WebSocket server. Session registry (`sessions` Map), the `Live` object, the WS message handlers, all endpoints. |
| `src/live-handover.ts` | `supersedeSession(old, next)` — the ONE-`Live`-per-agent rule (invariant 55). |
| `src/session.ts` | `PtyPilot` — drives `claude` in a node-pty PTY + `@xterm/headless`. |
| `src/claude-bin.ts` | Makes sure a RUNNABLE `claude` is there before every spawn, and says which binary that is. |
| `src/node-pty-fix.ts` | The OTHER `posix_spawnp failed`: node-pty's prebuilt `spawn-helper` must be `chmod +x` to run. |
| `src/tmux.ts` | `TmuxPilot` — same interface as `PtyPilot`, but runs `claude` in a detached tmux session (`sk-<sessionId>`). |
| `src/tmux-install.ts` | Auto-installs tmux at boot when it's missing, so the durable transport is the default without setup (node-pty agents die on every auto-update). |
| `src/tail.ts` | Tails a session's `.jsonl` transcript → streams assistant text/tool_use/tool_result + token usage. |
| `src/extract.ts` | Parses the transcript and the screen: history, dialogs, session ids. Trap: what counts as a dialog (§ Module map, invariant 23). |
| `src/download.ts` | Files an agent hands the user via the harness `SendUserFile` tool (`tool_use` name `SendUserFile`, `input.files` = absolute paths). |
| `src/whisper.ts` | Local speech-to-text, downloaded on first use and pinned by SHA-256. Trap: read § Module map before bumping or changing a model. |
| `src/speech-lang.ts` | Second opinion on whisper's language detection, from the person's typed prompts and client language. |
| `src/video.ts` | Makes a shared video readable: stills plus transcribed speech. |
| `src/agent-files.ts` | The creator's view of an agent it spawned: transcript and files. Trap: everything runs as the agent's own Unix user (§ Module map). |
| `src/files.ts` | Files an agent OFFERS the user through shadok's own path, beside the harness's `SendUserFile`. |
| `src/bang.ts` + `public/bang.js` | Running an agent's `!` command from the chat, on the HUMAN's behalf. |
| `src/detect.ts` | The fragile "is Claude working" heuristic, turn-end detection and the paste into the input box. Traps: § Module map, invariants 23 and 36. |
| `src/backend.ts` | Which model backend an agent talks to: the subscription, or a CUSTOM one (a self-hosted open model, a gateway) reached through Claude Code's own `ANTHROPIC_BASE_URL`. |
| `src/glance.ts` | A row's "xxx ago" + context % from the transcript's TAIL — `GET /channels/glance`, so the list fills at boot before the agents resume. |
| `src/history-delta.ts` | What a reconnecting tab is sent instead of its whole history. |
| `src/context.ts` | How full the model's context window is, from the TRANSCRIPT's token usage — `contextTokens` (input + cache creation + cache read; output excluded), `windowForModel` (the `[1m]` SETTING, never the model name), `effectiveWindow` (an over-run PROVES the assumed window too small → promote), `pctFromUsage`. |
| `src/worktree.ts` | Git worktree isolation; a private or restricted group gets a clone instead (§ Module map). |
| `src/worktree-relocate.ts` | Heals worktrees stranded by an interrupted multi-tenant migration. |
| `src/git-exec.ts` | `gitIn`: the server running git in a checkout another user owns. Trap: never `safe.directory` (§ Module map). |
| `src/selfrepo.ts` | The working copy of shadok-ai's OWN source (`<stateHome>/.shadok-ai/self/shadok-ai`) behind the "Tweak Shadok-AI" CTA: anonymous clone (no auth needed to start), `main` hard-reset to the remote on each use, never the launch directory. |
| `context/tweak-prompt.md` | Role of the tweak agent, written for a non-developer (§ Module map). |
| `context/tweak-pr-check.sh` | The cron guard behind that watch, seeded to `~/.shadok-ai/` at boot (`seedTweakPrCheck`) — outside the agent's worktree, which is pruned once its tree is clean. |
| `src/connect-crypto.ts` | Instance half of the connected-accounts hand-back: `newAttempt` (ephemeral ECDH key + nonce), `decryptPayload` (HKDF-SHA256 + AES-256-GCM, nonce as AAD), `PendingAttempts` (10 min, single-use). Pure, tested. |
| `src/connect-routes.ts` | Pure helpers for `/connect/*`: broker URL (`brokerBase`, `brokerStartUrl`), the fragment parser (`parseConnectHash`), outcome mapping, and the gates `connectedMember` / `connectReadAllowed`. |
| `src/connected-accounts.ts` | The connected-account store and who may use each account; only `publicView` leaves it, never a token. Traps: § Module map. |
| `src/linkedin.ts` | LinkedIn API calls; `LINKEDIN_VERSION` must be bumped about yearly (LinkedIn sunsets versions). |
| `src/google.ts` | Google client: token refresh, API calls, MIME builder. Trap: `expiresAt` is not the reconnect deadline (§ Google on the instance). |
| `src/github.ts` | Connected GitHub accounts (GitHub App). Traps: rotating refresh token, no token in an agent's env (invariant 33; § GitHub on the instance). |
| `context/github-skill/` | The `shadok-github` skill (`github.mjs credential` / `gh` / `clone` / `identity` / `accounts` / `token`): git's credential helper and the one-call `gh` wrapper, session key only. |
| `src/google-actions.ts` | What an agent may do in a Google account, and what needs approval. Read § Google on the instance before changing an action (invariant 60). |
| `src/google-passthrough.ts` | The read-only Google API passthrough behind `api.get`. Traps: § Google on the instance. |
| `src/google-edits.ts` | Editing the content of Slides / Docs / Sheets from a closed list of ops. Traps: § Google on the instance. |
| `src/social-drafts.ts` | Drafts of actions awaiting approval, and the publication log. Trap: the image snapshot (§ Module map). |
| `src/account-expiry.ts` | Hourly no-LLM watch on expiring accounts and stale drafts (§ Module map). |
| `public/social-card.js` | Pure helpers for the approval card and the Connected accounts panel. ESM, browser + tests. |
| `context/social-skill/` | The `shadok-social` skill (`social.mjs accounts` / `post --stdin`), seeded like the others; authenticates with `x-shadok-session-key`. |
| `context/google-skill/` | The `shadok-google` skill: session key only, content on stdin (§ Module map). |
| `context/connect-done.html` | The page the broker returns the browser to; outside `public/` on purpose (it carries the nonce marker). |
| `broker/` | The stateless Cloudflare Worker that holds the OAuth client secrets (LinkedIn, Google, GitHub) (`broker/README.md`). Its `/admin` page (behind Cloudflare Access, JWT verified in the Worker) sets each provider's default app and per-domain overrides, stored sealed in KV; the Worker secrets are the fallback. Deployed separately, not part of the npm package. |
| `src/usage.ts` | Subscription usage (5h/7d) for the gauges and the pace guard. Traps: which token is used, the in-flight guard (§ Module map). |
| `src/gauge-login.ts` | Optional claude.ai login that feeds only the 5h/7d gauge. Trap: the refresh token rotates (§ Usage-gauge login). |
| `src/usage-ledger.ts` | Durable token-usage record behind `GET /instance/stats` (§ Module map). |
| `src/pace.ts` | The quota guardrail: ideal-pace computation + block verdict. |
| `src/retry.ts` | Auto-retry of turns that died on a transient API error (529, 5xx, timeout). |
| `src/channels.ts` | Server-side persistence of the channel + group lists, and the one answer to "where does this session live" — `resolveSessionTarget` / `resumeTarget` (pure, tested), which EVERY caller acting on a session's behalf goes through; on a resume the registry beats whatever the caller sent (see invariant 1). |
| `src/rooms.ts` | Rooms: channels with no agent. Trap: never a row of the channel registry (invariant 64; § Rooms). |
| `src/telegram.ts` | The Telegram bridge: one topic = one agent. Traps (send queue, timeouts, attachments, DMs): § Module map and § The Telegram bridge (invariant 54). |
| `src/tg-replay.ts` | What a reconnecting Telegram bridge missed and may post (invariants 7 and 79; § Module map). |
| `src/whatsapp.ts` + `src/wa-link.ts` / `wa-transport.ts` / `wa-fake.ts` / `wa-baileys.ts` | The WhatsApp link to one number. Traps: § The WhatsApp link (invariants 75 and 88). |
| `src/wa-allow.ts` | The WhatsApp door's allowlist: fails closed (§ Module map). |
| `src/wa-refused.ts` | Who the allowlist turned away, for the panel's "Turned away" list (Allow in one click, Clear): one row per sender — number or hidden address, name, count, times; never the words — capped at 200, `refused.json` beside the inbox. Tested. |
| `src/wa-bridge.ts` + `src/wa-guests.ts` / `wa-format.ts` / `wa-inbox.ts` | The WhatsApp guests: each sender gets an agent of their own. Traps: § The WhatsApp guests (invariants 76 and 77). |
| `src/tg-guests.ts` | Where the Telegram bot works (`TgMode`) and its open DMs for strangers. Traps: § Module map (invariants 65 and 66). |
| `src/guest-admit.ts` | Admission ceiling on how many strangers a guest door takes (invariant 83; § Module map). |
| `src/guest-vault.ts` | What a stranger may put in the vault and who may touch it (invariant 85; § Module map). |
| `src/isolation-unit.ts` | What shadok walls off: a group, or one conversation of an `external` group. Trap: never fall back (invariant 84; § Module map). |
| `src/external-users.ts` | Registry of each conversation's hashed Unix account, and its erasure (§ Module map). |
| `src/tg-pairing.ts` | The Telegram pairing code — the only way a Telegram account binds the board group (`/setup <code>`) or becomes the DM owner. |
| `src/tg-operators.ts` | Telegram operators: who may run host-wide commands. Fails closed (§ Module map). |
| `src/main.ts` | The `npx shadok-ai` entry point: parses flags, first-run token prompt, then runs the supervisor. |
| `src/supervisor.ts` / `src/updater.ts` / `src/update-flag.ts` | Self-update: supervisor, updater, update flag. Trap: supply-chain rules on install (§ Module map). |
| `src/update-channel.ts` | Release channel (alpha / beta) and whether updates apply by themselves. Trap: § Module map. |
| `Dockerfile` | The official image (README "Running in Docker"): Claude Code + shadok-ai + a bundled headless browser (Playwright Chromium at `/opt/playwright-browsers`, `--with-deps` so the OS libs are present), plus `git`/`gh`/`tmux`/toolchain. |
| `src/open-browser.ts` | Opens the cockpit on launch. Done by the SERVER, not the supervisor, because only it knows the port the walk landed on (`START_PORT` is where the walk BEGINS). |
| `src/instance-context.ts` | The instance context: one short text per launch dir every agent gets at spawn BEFORE its role — general before specific (`instanceContextArgs`). Humans edit it (`PUT /instance-context`, browser + admin); the lead writes it ONCE while empty (`firstWriteVerdict`, `PUT /instance-context/first`, skill `shadok-instance-context`). Excluded from the staleness fingerprint. |
| `src/prompt-args.ts` | `mergeAppendedPrompts` — the spawn passes ONE `--append-system-prompt`: Claude Code keeps only the LAST of several (measured, 2.1.319), so the role, env note, pilot prompt and ledger reflex are joined into one value. Never add a second flag elsewhere. |
| `src/prompt-snapshot.ts` | Makes a resume apply a changed role despite Claude Code's recorded system prompt (invariant 89; § Module map). |
| `src/preprompt.ts` | Pure `prepromptParts` — what shadok adds to an agent's context, as labelled sections with their source. |
| `src/claude-auto-update.ts` | Installs Claude Code when an agent's footer says its auto-update failed (§ Module map). |
| `src/auto-reload.ts` | Pure `autoReloadVerdict` — applies a pending "reload to apply" by itself, only when the respawn would cut nothing (idle, no dialog, empty input box, no background task/queued notification, quiet 2 min, 30-min backoff). |
| `src/submit-recovery.ts` | Restarts an agent whose TUI stopped taking input, and re-delivers once (invariant 68; § Module map). |
| `src/busy-latch.ts` | Releases a `busy` flag nobody is entitled to hold (invariant 70; § Module map). |
| `src/csp.ts` | The Content-Security-Policy (`cspHeader`) and the nonce injection into the page (`injectNonce`, marker `__CSP_NONCE__`). |
| `src/net.ts` | Where we listen and who may speak: host, bind, origin and Host checks (invariants 11 and 62). |
| `src/login-limit.ts` | `AttemptLimiter` — failed `POST /login` and enrollment-code attempts per address and per account, in memory, refused with 429 BEFORE hashing. Pure over a clock, tested. |
| `src/heartbeat.ts` | Keeps idle `/ws` connections alive behind a reverse proxy: an idle agent sends no traffic, so a proxy (nginx `proxy_read_timeout` 60s, Cloudflare ~100s) cuts the socket and the client loops on "reconnecting" — with nothing actually broken. |
| `src/config.ts` | `~/.shadok-ai/config.json`, mostly per launch dir. Traps: atomic writes, env precedence (§ Module map). |
| `src/webhooks.ts` | `POST /hooks/<id>` wakes an agent. Traps: an agent manages only its own, body untrusted (§ Webhooks). |
| `src/channel-triggers.ts` | What goes away WITH a closed channel: pure `splitBySession` / `triggerCount` / `triggerSummary` over anything keyed by `sessionId` (schedules, webhooks). They take an id and nothing else, so they cannot ask whether a process is running — the delete is decided by `endChannel` (`forgetChannelTriggers`, `server.ts`), on an explicit close only. See invariant 67. |
| `src/crons.ts` | Per-channel scheduled prompts (`~/.shadok-ai/crons/<enc>.json`) + the deterministic `check` that avoids waking the LLM for nothing. |
| `src/lock.ts` | Single-instance lock, keyed by launch dir: two servers from the same directory share a registry and a Telegram bridge, so the second refuses to start. |
| `src/kinship.ts` | Who launched whom, and what a parent is told about it. |
| `src/promptmeta.ts` | The server's context header on a human prompt, and each connection's origin (invariant 61; § Module map). |
| `src/widgets.ts` | The record of a web widget, a third door into an external group (§ Module map). |
| `src/guest-init.ts` | First-run shell script of an external group, run per new conversation (invariant 87; § Module map). |
| `src/web-guests.ts` | Web widget guest rules: binding, visitor token, frame ticket. Trap: visitor context is untrusted (invariant 61; § Module map). |
| `src/widget-bridge.ts` | The web widget's bridge. Trap: what a visitor may see and answer (§ Module map). |
| `src/widget-page.ts` + `context/widget/` | What a third-party site loads: loader, iframe, visitor socket (invariant 86; § Module map). |
| `src/secrets.ts` | Central secret vault (`~/.shadok-ai/secrets.json`, 600), keyed by **isolation unit**: a group id for every group but an external one, one conversation there (invariant 85). |
| `src/secret-audit.ts` | The secret AUDIT log — who wrote, attached and RECEIVED which vault secret (`~/.shadok-ai/secret-audit.jsonl`, 600, global like the vault, launch dir on each row). |
| `context/secrets-skill/` | The `shadok-secrets` skill: an agent stores a credential it obtained; no `get` (§ Module map). |
| `context/reload-skill/` | The `shadok-reload` skill (seeded by `seedReloadSkill`, twin of the above): an agent respawns itself to pick up a changed pilot prompt or newly-seeded skills (the prompt/skills are fixed at spawn). |
| `context/files-skill/` | The `shadok-files` skill (seeded by `seedFilesSkill`, twin of secrets/reload/ledger): `send.mjs <abs path…> [--caption]` → `POST /files`, authenticated by `SHADOK_SESSION_KEY`. |
| `src/factory.ts` + `src/factory-scan.ts` + `src/factory-routes.ts` | The Skill Factory: skills written together, scanned for secrets, run by every agent they are shared with (§ The Skill Factory). |
| `src/skill-usage.ts` | Pure `cronUsers` — which agents run a skill ON A SCHEDULE: crons whose prompt names it (`cronMentionsSkill`) ∪ runs recorded during a cron fire (`via: "cron"` in `usage.jsonl`). Feeds the skill card's "Used by schedules" and the agent info panel (`#infopanel`). |
| `context/factory-skill/` + `context/skillsmith-prompt.md` | The agent side of the factory: the `shadok-factory` skill (`factory.mjs pull/push/scan`) and the managed `Shadok-Skillsmith` role. |
| `context/ledger-skill/` + `context/ledger-reflex.md` | The `shadok-ledger` skill and its gated reflex. Traps: § Module map (invariants 57 and 33). |
| `src/ledger.ts` | The SERVER side of the shared ledger (the skill's `ledger-core.mjs` is the agent side). |
| `src/claude-home.ts` | Seeds Claude Code's first-run state and settings. Traps: blocking first-run screens (invariant 23; § Module map). |
| `src/agent-folders.ts` + `public/agent-folders.js` | Folders of the agents INSIDE a group (nested, depth 8) — a VISUAL arrangement, never an ACL; a folder belongs to one group and is seen exactly where that group is; `/agent-folders` read and write are both filtered by the groups the viewer can see (invariant 58); an agent's `folder` rides `/channels`. |
| `src/groups.ts` | The group model and its ACL. Trap: `canSeeGroup` and `memberOf` are not interchangeable (§ Module map). |
| `src/capability.ts` | Decided ONCE at boot: is this process able to build a real wall? `probeCanProvision` (root, or passwordless `sudo -n`; `SHADOK_FORCE_MULTITENANT=1/0` overrides) AND `accountsEnabled` (a GUI password exists — accounts are what a wall is FOR) → `deploymentMode` `multi-tenant` or `mono-tenant`. |
| `src/osusers.ts` | The privileged orchestrator's OS-user lifecycle. `dropEnv` is also where the SERVER's own paths are taken back off a dropped spawn — `HOME`, `GH_CONFIG_DIR` and `GIT_SSH_COMMAND` all named something under `/root` that the drop user cannot traverse, so auth, `gh` and every `git` over SSH died there in silence. See invariant 60. |
| `src/group-exec.ts` | What the server does FOR a group, with that group's rights: who may act on a session (`mayActOnSession`), the cron guard's drop + allow-listed env (plus the one credential a dropped guard is handed, `ghToken` — without it every `gh` call in a guard failed and looked exactly like a calm repository), stat/read a file as the agent's user. See invariant 60. |
| `src/media-scope.ts` | Per-group media directories (`g-<group>`, root:<group user> 2750) and the `/media` serving rules. See invariant 60. |
| `src/privileged.ts` | Runs the privileged provisioning commands. Trap: recursive tree ops need `TREE_OP_TIMEOUT_MS` (§ Module map). |
| `src/talk.ts` | `talkVerdict` — the cross-group letter ACL behind `POST /talk`, decided by the RECIPIENT's nature and whether the sender holds a handle (public: free; restricted: only with a handle; private: sealed inbound, no break-glass — a handle does not open it). |
| `src/migrate-groups.ts` | The automatic one-shot migration of a running single-tenant instance into groups, on the first boot of a CAPABLE one. |
| `src/first-agent.ts` | The lead agent an instance starts life with: `general` on the `Shadok-Boss` profile, in the launch dir, no worktree. |
| `src/ground.ts` | What kind of project a directory holds, read deterministically — fs only, no model call, no network, no process spawn (not even `git`). |
| `src/greeting.ts` | What the lead says the first time a cockpit opens, as a BRIEF the model writes from — never finished prose. |
| `src/claude-auth.ts` | Auth status and the interactive sign-in. `claude auth login --claudeai` needs no PTY: run with pipes it prints the OAuth URL on stdout and reads the code from stdin — so the sign-in touches NONE of the screen heuristics. |
| `src/connect-gate.ts` | `connectVerdict` / `connectedState` — can THIS agent authenticate? Root sign-in for the server's own user, the token or the space's own login for a dropped multi-tenant agent; only an observed absence refuses (invariant 27). Feeds the spawn gate, the first-agent plan and `/auth` → `connect`. |
| `src/token-paste.ts` | `normalizePastedToken` — a `setup-token` token pasted on the Connect card: trimmed, shape-checked (`sk-ant-oat01-…`, never an API key), the error never echoes the input. |
| `src/setup-token.ts` | In-cockpit provisioning of the long-lived subscription token (`MT_CLAUDE_OAUTH_TOKEN`) a multi-tenant instance injects into its privilege-dropped agents — so an instance is autonomous (obtain + rotate from the cockpit, no hand-run shell). |
| `src/agent-login.ts` | In-cockpit `claude auth login` for one OS user. Trap: a refreshable credential is never shared (invariant 56). |
| `src/claude-creds.ts` | WHEN the Claude OAuth session expires, for the version menu's Account/Token rows — read from Claude Code's own credentials store (file first, then the macOS keychain, the same order `usage.ts` reads the token), and never a token value, only two timestamps. |
| `src/ssh.ts` | Persistent per-container SSH identity (`ensureSshIdentity`, called at boot in `server.ts`). |
| `src/profiles.ts` | Agent profiles: role, guardrails, secrets, model, applied at spawn (§ Module map). |
| `src/oauth-relay.ts` | Finish an OAuth sign-in whose redirect lands on an agent's `localhost:PORT` from a browser on another machine: `POST /oauth-relay` (browser-only) GETs the pasted address from the cockpit. |
| `src/peers.ts` | PEERS — other instances allowed to reach this one's agents, the cross-instance twin of a web account. Three scopes (`restricted` default / `member` / `admin`), changeable in place with `setPeerScope` (the token survives). An `admin` peer may write a profile's prompt (`peerPromptEditVerdict`); no peer reaches a browser-only write. |
| `src/route-guards.ts` | Per-route AUTHORIZATION verdicts, pure: who may write profiles (`profileWriteRefusal` — admin-only in multi-tenant), delete one, change an agent's profile (`setProfileRefusal` — a person, never an agent), restart every agent (`restartAllPlan`), overwrite/delete a mono-tenant secret; and the MCP value masking of `GET /profiles`. See invariant 58. |
| `src/user-prefs.ts` | Personal display preferences PER ACCOUNT (`GET/PUT /prefs`, `~/.shadok-ai/prefs/<key>.json`): mode, chime, collapsed rail, tour seen. A whitelist (`sanitizePrefs`); the browser's localStorage is only a pre-paint cache the server answer overrides. |
| `public/pref-sync.js` | Reconciles the browser's copy of personal preferences with the account's. Trap: § Module map (invariant 10). |
| `src/accounts.ts` | Web accounts per instance: roles, password hashes, invitations, session tokens. Traps: § Module map (invariant 33). |
| `src/agent-principal.ts` | An agent as a principal of its own, never the bootstrap admin (invariant 59). |
| `src/twofactor.ts` | Two-factor sign-in with a passkey (WebAuthn via `@simplewebauthn/server`), opt-in per instance (`config.twoFactor[<cwd>]`, `twoFactorForCwd`). |
| `src/agent-reports.ts` + `context/report-skill/` | A stuck agent asks the admins for help (`shadok-report` skill, § Module map). |
| `src/security-events.ts` | The Security panel's event log — 2FA v2's notification channel while no mail sender exists. |
| `src/admin-requests.ts` | 2FA v2's two-admin requests — `passkey-reset` (level 2), `full-reset` (level 3, effective after `FULL_RESET_DELAY_MS` or a second admin), `promote` / `demote`. |
| `src/paths.ts` | `instanceKey(cwd)` — the launch directory encoded as a filename, for anything stored per instance. |
| `src/share-card.ts` | Preview card of a shared link. Trap: it exposes names only, never a message (§ Module map). |
| `src/skill-paths.ts` | Retargets shipped skill script paths to where the skills are installed. Trap: always spell the full path in a SKILL.md (§ Module map). |
| `src/cli.ts` | One-shot CLI (`node dist/cli.js "prompt"`), separate from the server. |
| `public/index.html` | The entire web client (no framework, no build). Every PERIODIC fetch goes through `pollFetch` — a deadline plus an in-flight guard, GET only; `test/poll-guard.test.ts` runs that code and scans the page for a timer reaching a bare `fetch(`. See invariant 69. |
| `public/bar-overflow.js` | Which header icons move into the ⋯ menu on a phone. |
| `public/live-text.js` | Pure `extractLiveText(screen)` — pulls the in-flight assistant text block from the TUI screen for the web live preview. |
| `public/group-nav.js` | The groups column, the group roster draft and agent group sync across tabs (§ Module map). |
| `public/agent-family.js` | Draws the parent/child tree in the agents column, derived and never stored (§ Module map). |
| `public/emoji-search.js` | Pure `searchEmoji(query, limit)` + `looksLikeEmoji(s)` over a CURATED keyword→emoji dataset (`EMOJI`), feeding the group icon picker: typing a word (`rocket`, `bug`…) surfaces matching emojis instead of being truncated to two letters by `cleanGroupIcon`. |
| `public/deep-link.js` | Pure `buildMessageLink` / `buildRoomMessageLink` / `parseMessageLink` / `samePrompt` — a link to ONE message: `#agent=<full session id>&msg=<transcript uuid>` for an agent, `#room=<r_… id>&msg=<message uuid>` for a room (`parseMessageLink` returns `{agent,msg}` or `{room,msg}`; a room id is never UUID-shaped, so the two can't be confused). |
| `src/slash-commands.ts` | The `/` commands the composer offers (`GET /commands`): only the factory skills the agent has (shared with it). A `/command` prompt goes in bare (`isSlashCommand`), with no header or ledger paste. |
| `src/prompt-kind.ts` | `userPromptText` and `classifyUserLine` — the ONE rule for "is this transcript line a prompt a human sees in the chat", shared by `loadHistory` and the live tail (which emits a prompt's uuid for the link button). |
| `public/env-ask.js` | Pure `envVarAsks(text)` / `isEnvAsk(name)` — the env var names an agent's message asks the human to provide, feeding the + beside them (`decorateEnvAsks` → `openSecretFor`, which opens the vault on that name with the asking agent's profile pre-ticked and remembers which agent asked; the submit then writes it and reloads THAT agent — `plusReloadPlan`, invariant 73). |
| `public/echo-author.js` | Pure `echoAuthor(msg)` — the author label above a prompt that came from ANOTHER client: the sender's name when the emitting client knows it (Telegram does), else its origin, else the generic wording. |
| `public/avatar.js` | The speaker chip above a chat bubble. |
| `public/channel-store.js` | Pure `pickChannelSource` / `dirKey` — how the client's boot restore chooses its channel list. |
| `public/shadok-soul.js` | Pure `MAXIMS` / `pumpLine` / `gabuzomeu` / `pickMaxim` / `mascotSay` — the Shadok's VOICE (its body is `shadokInner` in `index.html`): what the header mark says when clicked, the thinking indicator's rotating pump lines, the empty states' maxim, counting in base 4 (GA BU ZO MEU). Randomness injected, so tested. |
| `public/notify.js` | Pure `notifyState(channels, {hidden, phase})` → `{color, badge, blink}` — the favicon/title/blink decision. |
| `public/wa-panel.js` | Pure `waPanelModel(view, now)` → `{tone, status, blocks, actions, text}` — the WhatsApp panel's whole display decision for ONE link state (an unknown view is `unavailable`, never linkable), and `agoText`. ESM: loaded by the browser (bridged, with a stub) AND imported by `test/wa-panel.test.ts`. |
| `public/connect-card.js` | Pure `connectCardPlan` — which step of the one Connect Claude card to show (choose / authorise / ask-admin) from `/auth` → `connect`, a spawn refusal and the viewer's role. Members never get an OAuth flow. |
| `public/spawn-steps.js` + `src/spawn-steps.ts` | The birth loader: a fresh spawn announces real steps (`starting`: connect → workspace → claude) and the page shows the pumping Shadok + those steps instead of a black pane, in a tab and in `#startingState`. |
| `public/auth-expiry.js` | When to nag about a re-login, and the agents' credential rows (§ Module map). |
| `public/profile-card.js` | Profile card labels, default agent name, managed-profile test. |
| `public/tour-steps.js` | The guided tour's steps and geometry. Trap: a new header or agent-bar button needs a step (§ Module map). |
| `src/claude-models.ts` | Which models THIS Claude Code build supports, read out of the binary's strings — one scan per upgrade, cached on the binary's path+size+mtime. |
| `public/effort-choice.js` | Pure `EFFORT_CHOICES` / `effortLabel` — the thinking-effort levels a picker offers (`--effort`). |
| `public/model-choice.js` | Pure `MODEL_CHOICES` / `composeModel` / `isLongContext` — the model a SINGLE agent runs on, picked in the creation popin and overriding its profile's. |
| `public/gauge-dial.js` | Pure `dialPos` / `dialColor` / `dialTitle` — the pure core of the quota meters (5h / 7d). |
| `public/ledger-view.js` | Pure `filterLedger` / `ledgerFacets` / `ledgerAge` / `ldgNorm` + the `LEDGER_AGES` / `LEDGER_SORTS` option lists — how the read-only ledger viewer narrows a table that is 144 rows here and 498 on a sibling instance one day later. |
| `public/live-dictation.js` | Pure helpers of the web dictation (the browser's recogniser, § Module map). |
| `public/upload.js` | Pure `uploadFailure(status, contentType)` — should `attachFile` refuse to parse a `/paste` response, and with what message? A proxy rejects an oversized body with its OWN `413 text/html` page that never reaches our JSON route, so `r.json()` on it threw `Unexpected token '<'` and the composer showed that instead of "too large". |
| `public/update-ready.js` | Reads Claude Code's update footer off the agent's screen (§ Module map). |
| `desktop/` | The Electron desktop client, never published to npm. Traps: § Module map (invariants 34 and 35). |
| `src/webpush.ts` | Web Push on `node:crypto`. Trap: the push-service allowlist prevents SSRF (§ Module map). |
| `src/push-store.ts` | Per-instance VAPID keys + device subscriptions (`~/.shadok-ai/push/<instanceKey>.json`, 600). Keyed by endpoint: one device notifies ONE account. Pure list ops tested. Visibility is checked at SEND time (`pushAttention` in `server.ts`, hooked in `publishDialog` after its dedup and in `finishTurn`'s non-silent `turn-done`), never at subscribe time. |
| `public/sw.js` | The service worker: show the push notification, open `#agent=<id>` on tap (focus + `postMessage` when a cockpit is already open). No fetch handler, no cache. Always shows something: Safari revokes a subscription whose pushes display nothing. |
| `context/pilot-prompt.md` | System prompt appended to every piloted session via `--append-system-prompt` (wired in `makePilot`, server.ts) — except the agents of an EXTERNAL group whose admin turned it off (`cockpitPromptOff` in `src/groups.ts`, read through `cockpitPromptsFor`, the single caller of `pilotPrompt()`; the ledger reflex goes with it, the role and the instance context stay). |
| `context/agents-skill/` (`pilotctl.mjs`) | The `shadok-ai-agents` skill: a thin client that lets an agent spawn/pilot other agents through the server. |

## Core model

- **One session = one `claude` process = one `Live` object**, shared by N
  WebSocket clients (several tabs/devices follow the same session live).
- **Content** flows from the `.jsonl` tail (complete, streamed, survives
  everything). **Control** (submit, detect turn end, dialogs, engine-room
  screen) flows through the pilot's rendered screen. Don't scrape the screen
  for response text — that's what caused truncation; use the tail.
  - The **context gauge** used to break this rule and paid for it: it scraped
    `ctx:NN%` off the footer, a string only a custom statusLine ever prints, so
    it worked nowhere but the author's machine. It now comes from the transcript
    like every other datum (`src/context.ts`, invariant 22).
  - **One deliberate exception (web only): the live text *preview*.** The
    `.jsonl` writes a text block only once it's *complete*, so a long paragraph
    stays invisible during generation then appears at once. `public/live-text.js`
    (`extractLiveText`) reads the in-flight block from the screen and shows it in
    a **provisional** grey bubble, **always replaced 1-for-1** by the authoritative
    tail block on `stream-text` (or dropped on `turn-done`/`dialog`). Never
    persisted; if extraction fails it returns `""` → falls back to block-level.
  - **The `preface` of a `dialog` comes from that same screen extraction**, so it
    can be the *previous* turn's answer when the new turn hasn't written yet.
    `isStalePreface` (telegram.ts) drops it when it matches a block already
    streamed (`Live.recentTexts`, last 8). Deliberately looser than
    `prefaceMatches`: dropping a fresh preface only delays it (the tail still
    delivers it), whereas keeping a stale one leaves a permanent duplicate —
    nothing ever comes to edit it away.
  - **On the web, the text written before a question must stay ABOVE it.** The
    transcript writes a suspended message (its text included) only once the
    tool resolves, i.e. after the answer — so its `stream-text` arrives AFTER
    the dialog card. The client promotes the in-flight text (grey preview, else
    the server's `preface`) above the card, and the authoritative block later
    takes THAT slot (`slot.replaceWith`), or lands before the card
    (`dialogAnchor`) when nothing was promoted. The anchor is cleared by the
    message's own `stream-tool`, by `turn-done` and by a new prompt. Removing
    the promoted copy and appending the block at the bottom put the text after
    the question and the answer — `test/dialog-preface-order.test.ts`.
- **Sessions outlive clients** on *disconnect* (reload, another device, a
  dropped WS): the process keeps running and is reclaimed only after
  `SHADOK_IDLE_MIN` min (default 60) with no client. With tmux, it also
  outlives the server. **Explicit close ends it everywhere**: the tab ✕, "End
  session", Telegram `/end`, and closing a topic all send `stop`, which drops
  the session from the registry and archives its Telegram topic. The
  schedules and webhooks that targeted it are deleted with it (invariant 67).

## WebSocket protocol (`/ws`) and HTTP

The full message + endpoint reference — every field, every refusal `code`, the reason each exists and the guard behind it — is in **[`docs/architecture.md`](docs/architecture.md)** (§ WebSocket protocol). This is the quick list.

**client → server:** `start`, `prompt`, `run`, `choose`, `toggle`, `confirm`, `freetext`, `key`, `settle`, `restart`, `set-parent`, `set-profile`, `set-model`, `set-effort`, `stop`; for a ROOM link only (never mixed with an agent link on one socket): `room-join`, `room-post`.

**server → client:** `agent-report` (admins only), `starting`, `ready`, `working`, `turn-done`, `stream-text`, `stream-tool`, `stream-result`, `stream-bash`, `history`, `dialog`, `screen`, `tokens`, `context`, `background`, `parent`, `profile`, `prompt-echo`, `prompt-id`, `pace-blocked`/`pace-hold`/`pace-resumed`, `auto-retry-*`, `version`, `server-reload`, `gone`, `error` (optional `code`: `unresponsive`/`busy`/`link-refused`/`logged-out`/`resume-refused`), `exited`, `stopped`, `stop-result` (answers a `stop`'s sender); rooms: `room-history`, `room-message`, `room-error` (with `code`), `room-closed`.

**HTTP** (everything but `/login` sits behind the optional password gate):

- usage/sessions: `/usage`, `/live`, `/sessions`, `/recover`, `/diff`, `/agents/:id/transcript`, `/agents/:id/files` (creator, or a member peer of the agent's group — src/agent-files.ts)
- schedules: `/crons` (+ `/crons/:id/run` — fire now, `/crons/env` — the variable
  NAMES a guard for that session would get, built by the same `cronGuardEnv` the
  tick uses), `/timezone`
- rooms (people only, src/rooms.ts): `/rooms` (GET/POST), `/rooms/:id` (PATCH), `/rooms/:id/{archive,read}` (POST), `/rooms/:id/messages` (GET); `/paste` takes `x-shadok-room`
- per-dir cockpit: `/channels` (+ `/glance`), `/groups`, `/agent-folders`, `/defaults`, `/first-agent`, `/title`, `/theme`, `/mute`
- push (src/webpush.ts): `/push` (GET — public key + own devices), `/push/{subscribe,unsubscribe,test}` (POST, browser person only); `/manifest.webmanifest` (per-instance name); `/icons/*` is served BEFORE the gate
- agents & roles: `/tweak/prepare`, `/profiles` (+ `/prompt`, `/secret`, `/restore`), `/secrets`, `/reload`, `/restart-all`, `/models`, `/backend`
- accounts & 2FA: `/users`, `/users/role`, `/peers`, `/invite/:token`, `/me`, `/login*`, `/2fa*`
- shared links (before the gate): `/a/:id` (an agent link — the cockpit when signed in, else the login page with its `og:*` preview, answered 200), `/r/:id` (a room link — the cockpit, else the plain login: no preview naming a room), `/share/card.png?a=<id>` (the preview PNG). The address bar shows the open conversation's link (`syncAddressBar`).
- media & voice: `/paste`, `/media/:name`, `/files`, `/reports` (+ `/seen`, `/resolve`), `/download`, `/speech` (+ `/listen`)
- webhooks: `/hooks/:id` (BEFORE the gate, token-authenticated), `/webhooks` (+ `/:id`, `/:id/rotate`) — writes by a browser person, or by an agent on itself
- ops: `/version`, `/autoupdate`, `/permission-mode`, `/pace-guard`, `/speech` (+ `/speech/listen`), `/ledger`, `/claude-update`, `/telegram`, `/whatsapp` (+ `/whatsapp/link`, `/whatsapp/guests`, `/whatsapp/allow`, `/whatsapp/refused`)
- connected accounts: `/connect/status`, `/connect/<provider>/{start,complete,done}` (`linkedin`, `google`, `github`), `/connected-accounts` (+ `/:id`, `/:id/log`) — browser person only; `/social/accounts`, `/social/posts`, `/google/actions`, `/github/token` — the agent side (`x-shadok-session-key`); `/social/drafts/:id/{publish,discard}` — browser person only. WS: `social-draft`
- skills: `/factory/*` (the Skill Factory, `src/factory-routes.ts`), `/commands`

Browser-only writes, `SERVER_OWNED` fields, the `x-shadok-instance` / `x-shadok-session-key` / `x-shadok-peer` gates, and which routes an agent may call are all spelled out in architecture.md — read it before adding or moving an endpoint.

## Invariants & hard-won gotchas (DO NOT relearn these the hard way)

The FULL text — every war story, every "measured on …", the reason each rule exists and the fix it encodes — lives in **[`docs/invariants.md`](docs/invariants.md)**. It is load-bearing, not optional reading: a short version is exactly what let several of these bugs come back. **Before you touch a subsystem, open that file and read the invariants its module row cites.** Below is only the index — the number (a stable cross-reference handle; 29/36/40 are reused on purpose) and the one-line thesis.

- **1.** The registry is the authority on where a session lives — resolve, never guess. · [detail](docs/invariants.md#inv-1)
- **2.** Detection heuristics are fragile. · [detail](docs/invariants.md#inv-2)
- **3.** Single-select dialogs are navigated, not typed. · [detail](docs/invariants.md#inv-3)
- **4.** The resume-from-summary prompt is auto-answered · [detail](docs/invariants.md#inv-4)
- **5.** Worktrees never lose work — but an empty one is pruned on close. · [detail](docs/invariants.md#inv-5)
- **6.** Persistence must never save a partial/empty list. · [detail](docs/invariants.md#inv-6)
- **7.** A restart must not eat content. · [detail](docs/invariants.md#inv-7)
- **8.** Don't let an agent restart the server. · [detail](docs/invariants.md#inv-8)
- **9.** Never `git merge` blind in the shared repo. · [detail](docs/invariants.md#inv-9)
- **10.** The ESM bridge in `index.html` isn't ready at parse time. · [detail](docs/invariants.md#inv-10)
- **11.** The origin guard must let `Origin`-less clients through. · [detail](docs/invariants.md#inv-11)
- **12.** Every inline `<script>` in `index.html` must carry `__CSP_NONCE__`. · [detail](docs/invariants.md#inv-12)
- **13.** The agent's Markdown is always sanitised before `innerHTML` — with the shared `AGENT_MD_PURIFY` config (no forms, no style), behind `form-action 'none'`. · [detail](docs/invariants.md#inv-13)
- **14.** Pace guard · [detail](docs/invariants.md#inv-14)
- **15.** A cron fire must say what it did, and a lost one must be replayed. · [detail](docs/invariants.md#inv-15)
- **16.** A guard's exit code is not a failure signal. · [detail](docs/invariants.md#inv-16)
- **17.** A cron id is never displayed in full — so every API that takes one must accept a PREFIX. · [detail](docs/invariants.md#inv-17)
- **18.** `active` (the current channel, web side) CAN be null. · [detail](docs/invariants.md#inv-18)
- **19.** The SSH identity must never touch a real host's `~/.ssh`, and must live on the mounted volume — not `/root/.ssh`. · [detail](docs/invariants.md#inv-19)
- **20.** The browser's socket scheme follows the page's — never hardcode `ws://`. · [detail](docs/invariants.md#inv-20)
- **21.** Dialog detection belongs to the screen watcher, not to one input path. · [detail](docs/invariants.md#inv-21)
- **22.** The context gauge reads the transcript, never the footer — and the window is a SETTING, not a model. · [detail](docs/invariants.md#inv-22)
- **23.** A restart must GUARANTEE a new process — `TmuxPilot.start()` adopts an existing pane by design. · [detail](docs/invariants.md#inv-23)
- **24.** A field accepted in `start` is not a field STORED — and only the browser tells you. · [detail](docs/invariants.md#inv-24)
- **25.** The diff baseline is COMPUTED, never stored — and `A...B` is the wrong way to compute it. · [detail](docs/invariants.md#inv-25)
- **26.** A profile carries the GUARDRAILS, so an agent must never be able to write one. · [detail](docs/invariants.md#inv-26)
- **27.** A signal you never observed is not a signal — and the sign-in's success is one of them. · [detail](docs/invariants.md#inv-27)
- **28.** On a phone the viewport is THREE different rectangles, and CSS only knows two of them. · [detail](docs/invariants.md#inv-28)
- **29.** The beta channel IS the `latest` dist-tag — CI can only ever SET a tag, not move one. · [detail](docs/invariants.md#inv-29)
- **30.** A multi-question `AskUserQuestion` is a form with a tab bar, not one dialog — answer each question, never auto-drive past it. · [detail](docs/invariants.md#inv-30)
- **31.** One agent = one channel row: dedup by `sessionId` at BOTH ends, because a duplicate self-feeds. · [detail](docs/invariants.md#inv-31)
- **29.** The transcript is ASSERTED, not merely un-poisoned — a session that writes none runs, works, and says nothing. · [detail](docs/invariants.md#inv-32)
- **32.** An executable file named `claude` is not a working `claude` — and the npm launcher is, intermittently, a 500-byte shell placeholder. · [detail](docs/invariants.md#inv-33)
- **33.** A credential frozen into a process's environment cannot be refreshed — so it must not be one that expires. · [detail](docs/invariants.md#inv-34)
- **34.** Per-launch-dir isolation is a CLIENT property too — the localStorage channel cache is scoped by ORIGIN, not by directory. · [detail](docs/invariants.md#inv-35)
- **35.** A browser tab belongs to the instance it was LOADED from — gate writes on the instance key, because two instances share a port sequentially. · [detail](docs/invariants.md#inv-36)
- **36.** The input box is not its first line — and an interrupted prompt comes BACK into it. · [detail](docs/invariants.md#inv-37)
- **36.** Nothing secret may ride on a command line — not the vault's own spawn either. · [detail](docs/invariants.md#inv-38)
- **37.** An agent may attach a secret it CREATED, and that word is the whole security boundary. · [detail](docs/invariants.md#inv-39)
- **38.** A job every agent runs periodically must not cost in proportion to GLOBAL state. · [detail](docs/invariants.md#inv-40)
- **39.** A LARGE prompt is recorded inside `<pasted_content>`, and the history must UNWRAP it, never drop it — the ledger push is what pushes ordinary prompts over that line. · [detail](docs/invariants.md#inv-41)
- **40.** "Is this agent behind?" is a CONTENT question with a DURABLE, adoption-aware anchor — not a version number, and not the in-memory snapshot. · [detail](docs/invariants.md#inv-42)
- **36.** A start that fails must take its watchers with it — and a short id is not a session id. · [detail](docs/invariants.md#inv-43)
- **40.** A setting the CLI merely WARNS about is one we must validate ourselves — and `--effort` is one. · [detail](docs/invariants.md#inv-44)
- **41.** A per-client message spelled by hand in several places WILL drift — the `profile` message had already. · [detail](docs/invariants.md#inv-45)
- **42.** The web tab turns busy only when the server's `working` comes back — so a fast second Enter sends a SECOND raw prompt the server refuses. · [detail](docs/invariants.md#inv-46)
- **43.** A dialog card must say what the TUI says above the question — the BODY is what a person approves by. · [detail](docs/invariants.md#inv-47)
- **44.** In a container, pid 1 is ours and pid 1 is the only reaper — so every orphan an agent leaves becomes a permanent zombie. · [detail](docs/invariants.md#inv-48)
- **45.** A pid number is not an identity — and in a container it is handed out again on every restart. · [detail](docs/invariants.md#inv-49)
- **46.** A password alone must never register a passkey — and two-factor is only as strong as the weakest door around it. · [detail](docs/invariants.md#inv-50)
- **47.** Never fake a wall. · [detail](docs/invariants.md#inv-51)
- **48.** Once migration completes, no agent runs as root — before that, agents keep the server's own user, which is root in the stock image. · [detail](docs/invariants.md#inv-52)
- **49.** A caller's group is derived server-side, from the SESSION — never from client input — and a resume is checked even for a LIVE session. · [detail](docs/invariants.md#inv-53)
- **50.** `$HOME` must be set at the privilege drop. · [detail](docs/invariants.md#inv-54)
- **51.** Ledger and talk default to the sender's own group; crossing is an explicit, consensual act. · [detail](docs/invariants.md#inv-55)
- **52.** A client that does not say who it is is shown as THE HUMAN — "anonymous" is not a state this cockpit has. · [detail](docs/invariants.md#inv-56)
- **53.** `claude setup-token` runs in a tmux session — read the RENDERED screen, not a raw stream — and the token it mints never leaves the server. · [detail](docs/invariants.md#inv-57)
- **54.** A dropped agent's on-disk STATE must live in its own home, not the server's `/root` — pointing `$HOME` there (invariant 50) is only half of it. · [detail](docs/invariants.md#inv-58)
- **55.** Exactly ONE `Live` per agent — a resume that can't attach must HAND OVER the old viewers, not orphan them. · [detail](docs/invariants.md#inv-59)
- **56.** A refreshable login credential is single-owner — share it only within one OS user, never across users. · [detail](docs/invariants.md#inv-60)
- **57.** A machine-wide seeded script may be NEWER than the server it calls — tolerate the skew, and don't re-seed from a side-by-side build. · [detail](docs/invariants.md#inv-61)
- **58.** An instance-wide or cross-group write is an AUTHORIZATION decision, not just an authentication one — and a filtered READ needs a matching WRITE. · [detail](docs/invariants.md#inv-62)
- **59.** An agent's credential is the AGENT, never the admin — and "browser-only" means a person's cookie, not an `Origin` header anyone can type. · [detail](docs/invariants.md#inv-63)
- **60.** What the server does on a group's behalf (cron checks, offered files, media) it does with that group's rights — never root's; and an agent may put a cron `check` only on ITSELF. · [detail](docs/invariants.md#inv-64)
- **61.** Who is speaking is decided by the CONNECTION (`connectionOrigin`), and text a person types can never pass for a header, ledger block or hiding mark the server wrote (`markHumanPrompt`). · [detail](docs/invariants.md#inv-65)
- **62.** Same-origin is not "ours": a rebound name is same-origin with itself, so the Host is checked too — strictly only with no password (or with `SHADOK_ALLOWED_HOSTS`), so proxied deployments on a domain keep working. · [detail](docs/invariants.md#inv-66)
- **63.** A global object an agent may write is a cross-group write — in multi-tenant an agent may not edit any profile prompt (`promptWriteRefusal`). · [detail](docs/invariants.md#inv-67)

- **64.** A room is not a channel: nothing that reads the CHANNEL registry may ever see one, or it resumes, bridges or counts it as an agent and spawns a `claude` behind it. · [detail](docs/invariants.md#inv-68)

- **65.** The moment a surface stops being operator-only, every line and every SHAPE that assumed "whoever is there is us" becomes a bug. · [detail](docs/invariants.md#inv-69)

- **66.** A mode that changes the rules must also disown the state the old rules created (a bound board, a stored owner) — else its guarantee depends on when the instance was set up. · [detail](docs/invariants.md#inv-70)

- **67.** What targets a channel (its schedules, its webhooks) dies with the CHANNEL being closed — never with its process: a dormant channel is exactly what a schedule wakes. · [detail](docs/invariants.md#inv-71)

- **68.** A prompt that provably did not go in is the ONLY signal of a dead terminal — recover on the submit failure (one enforced restart, one re-delivery, never a watchdog), and a failure the sender cannot act on must reach an admin. · [detail](docs/invariants.md#inv-72)

- **69.** A periodic poll must be UNABLE to accumulate: every timer-driven fetch in the web client goes through `pollFetch` (deadline + in-flight guard) — against an endpoint that never answers, a bare one either adds a stuck request per tick (a handful occupies the browser's few connections to that host) or, in a self-rescheduling loop, silently stops for good. Never a blanket timeout: legitimately long requests keep `fetch`. · [detail](docs/invariants.md#inv-73)

- **70.** `busy` gates every door into an agent and is only a BELIEF, so it must be unable to latch: when none of its four legitimate holders is behind it and the pane shows no work, the watcher takes it back — a flag left up makes the agent refuse every prompt for the life of the process, in silence, and Telegram's "/stop then send it again" cannot lower it. · [detail](docs/invariants.md#inv-74)

- **71.** A control that writes without a Save must put the screen back when the server refuses (the last CONFIRMED set, not the ticks on screen) and must be unable to race itself — the Save was also the moment screen and server were known to agree. · [detail](docs/invariants.md#inv-75)

- **72.** A missing Telegram topic never ends an agent, and a topic a channel claims is never an orphan: the boot reconcile UNBINDS on an inferred absence (`topicReconcilePlan`), because one failed probe once deleted a live agent's topic and the next boot then deleted the agent, leaving its process running with no row. · [detail](docs/invariants.md#inv-76)

- **73.** The secret↔profile link is written from BOTH ends (a profile's `secrets`, a secret's `profiles`), so anything asking "who receives this secret" must read both — one side alone answers "nobody", and a caller that reads an empty answer as "no one to tell" then shows nothing at all. · [detail](docs/invariants.md#inv-77)

- **74.** The input box is not always where its `❯` is: a prompt taller than the pane scrolls it, the `❯` line leaves the screen and the top border reads `─── ↑ N more ───`. Read by the `❯` alone the box looks EMPTY, so a long prompt is re-pasted on itself and never sent — and a respawn replays the same prompt into the same state (`boxRaw`, `src/detect.ts`). Read, it is also the one signal that says "there IS text in there" without having to tell content from the TUI's furniture — so `boxScrolled` empties such a box BEFORE pasting into it (`survives` cannot: it compares a first visible line that box has scrolled away), with the Ctrl-C rescue first, since Ctrl-U clears a visual ROW. [detail](docs/invariants.md#inv-78)

- **75.** Only the adapter (`src/wa-baileys.ts`) imports the WhatsApp library, and only from the copy installed ON DEMAND in the data directory (`src/wa-library.ts`: an admin's Link or Retry runs `npm ci` of a shipped, integrity-pinned tree, scripts off; never a boot's decision, and never a dependency of the app). A missing or stale library is the panel's `halted{library}` state, never a boot failure. A present one never runs in the server's thread: a worker contains what it throws (no `process.on` handler), and a boot breaker covers what it crashes. · [detail](docs/invariants.md#inv-79)

- **76.** One binding field per transport, never a shared one — a WhatsApp sender lives in `Channel.whatsapp`, which no Telegram code reads (they read the SIGN of a `chatId`), which a browser can neither drop nor plant, and which is never mirrored. · [detail](docs/invariants.md#inv-80)

- **77.** A bridge with no command dispatcher still owes the command refusal: the WhatsApp bridge neutralises a leading `/name`, and the server refuses a bare slash command from the `whatsapp` origin (`command-refused`) — the guarantee is the server's. · [detail](docs/invariants.md#inv-81)

- **78.** A gate must be satisfiable in every mode it guards: `/2fa/recover` demanded the acting admin's passkey unconditionally, so on an instance with two-factor OFF — where nobody can hold one and the bootstrap admin never can — every recovery answered 403 and a forgotten password had no remedy at all. `stepUpIfTwoFactor`, like the `/users` writes; the routes that defend the factor itself keep the unconditional assertion, and the client mirrors the condition or the dead end just moves earlier. · [detail](docs/invariants.md#inv-82)

- **79.** Content that exists only as a live frame has no safety net: a `prompt-echo` is derived from nothing on disk, so a mirrored channel whose Telegram bridge was detached at submit time lost the message for good — while the agent's answer to it arrived, because the tail persists a resume point (invariant 7). A bridge closing now SAYS so, a detached mirror is named at the broadcast site (from the bridge's secret, never from `origin`), and a reattach replays the gap and only the gap (`src/tg-replay.ts`). · [detail](docs/invariants.md#inv-83)
- **80.** A read-only view of an access rule must enumerate the SAME tiers the resolver does: secrets resolve own → shared-in → the commons, and the commons is Main **plus every public group** — but the vault panel's inherited section was `inheritedMain`, so a public group's secret (tagged `own` for everyone) matched neither the selected group nor the "Public" bucket in a walled group's view and vanished from all three sections. The panel showed a restricted group an empty vault while its agents were receiving the values. A view that hides an access someone HAS is not a conservative failure — the fix it invites is to duplicate the credential into a second group. · [detail](docs/invariants.md#inv-84)
- **81.** A principal a roster can HOLD must appear in that roster's picker: an invited agent (a peer) is a group member by NAME like a person, but no selector ever showed it — while the invitation panel blamed the scope ("admin also sees every group", which was never true). `GET /peers/names` is the agent half of `/accounts`, gated the same way; accounts and invited agents share ONE namespace, so they may never collide (`principalClashRefusal`). · [detail](docs/invariants.md#inv-85)
- **82.** A group is a wall between people who know each other; put STRANGERS in one (open DMs: every guest of a door lands in the same group) and its membership rule becomes a mutual-visibility grant — one guest's agent could reach a sibling guest's session, diff and transcript, and a connected account shared with that group. The fix is a box on the PRINCIPAL (`guestConversationOf` → `Viewer.onlySession`), asked before the public-group clause and before every mono-tenant short-circuit. · [detail](docs/invariants.md#inv-86)
- **83.** An open door is a resource allocator driven by strangers: every guest door was uncapped, and a guest costs a process today and a `useradd` tomorrow. The ceiling is READ from the channel registry (a counter in memory would widen the door at every restart), counted per GROUP, and a RETURNING conversation is exempt — a cap that refuses someone you are already talking to is a conversation killer, not a resource guard. · [detail](docs/invariants.md#inv-87)
- **84.** When the isolation unit moves BELOW the group (the `external` nature: one conversation, not one group), every resolution that cannot name it must REFUSE. `osUserFor(g): string | null` became `osUserOf(g, conversation)` with the refusal in its TYPE, because `null` already meant THE COMMONS — an external group on that path would have run a stranger as the shared user, and every call site would still have compiled. The name is hashed (32-char username limit), so a root-owned registry binds account → unit and provisioning refuses a collision in either direction. Deleting the LAST agent of a conversation erases it — processes, temp files owned by the uid (`useradd` recycles a freed uid at once), media, account, home — behind a `retiring` mark an admission and the boot reconciler both finish before anything is provisioned. A member spawning INTO an external group gets a minted conversation (`ag-<session id>`) and that whole wall — never a silent move to its own group. · [detail](docs/invariants.md#inv-88)
- **85.** A guest conversation's secrets are a vault slice that resolves to ITSELF in BOTH directions. Inward is one line in `resolveSecretEntry` (no shared-in, no commons, no Main — only the external GROUP's own slice, the door's group secrets that a PERSON writes, since 2026-11-28). Outward is the ORDER of `guestSliceWriteRefusal`: `sharedWith` is read from the SHARING side, so a guest's agent allowed to share its own entry could lend the operator's agents a value of its choosing under a name of its choosing — share and bind are refused for EVERYONE, ahead of the own-slice allowance. Same reason the FACTORY resolves by unit (`factoryVaultUnit`): by group it fell through to the commons and made the secret scan an oracle. An external GROUP's own slice holds the door's group secrets: every conversation receives them with no profile binding (a bind is refused), and the panel warns that every stranger's agent holds the value. The slice dies with the AGENT, ahead of the rest of the conversation's erasure (84), the slice is capped in UTF-8 BYTES, and the person is told once in guest words. · [detail](docs/invariants.md#inv-89)
- **86.** A page the cockpit's host serves to THIRD PARTIES is sandboxed into an opaque origin by a response header (`sandbox` without `allow-same-origin`), or it shares the cockpit's cookies and storage; and inside such a frame there is no storage, no `fetch`/module script (cross-origin, `Origin: null`) and no form — a sandboxed frame does not even dispatch `submit`. `Origin: null` proves nothing: a ticket bound to the client address is what ties a socket to a page we served. See `docs/invariants.md`.
- **87.** A program the operator configures to run on a stranger's behalf runs as THAT STRANGER's Unix user, with what their agent gets and nothing more — never as the server, which is root wherever an external group exists. The first-run script's success is its EXIT CODE (a cron guard's is not: invariant 16), a failure leaves no agent AND no account, the debt is written to disk with the mint, not kept in memory, and a key handed to such a program is boxed to its one agent for as long as it runs. `docs/invariants.md`.
- **88.** A version number a remote service checks is not configuration, it is a THIRD PARTY's current state — read it from that service, on every attempt, never from anything pinned. WhatsApp refuses a WhatsApp Web build it no longer accepts with a `405`, on every connect and on a fresh pairing too: when it dropped the build the library bundles (2026-12-01), two live instances lost their link five minutes apart, on different numbers, and no attempt could ever have succeeded again — while the session, the credentials, the network and the library were all fine. Both of the library's own answers were the refused number, so `waWebVersion` reads the build from WhatsApp's own `sw.js` at every connect, never cached, falling back to the library's own on any failure and always SAYING so; `405` stays in the retried family, since the retry is what picks up the build that works. And a close that changes no phase is now logged with its reason: ten hours of refusals had left no trace but the sends that timed out. · [detail](docs/invariants.md#inv-90)
- **89.** A flag on the command line is not what the model sees: Claude Code records a conversation's system prompt and replays the RECORD on every `--resume` until compaction, so a changed role, instance context or pilot prompt never reached a restarted agent while `/proc/<pid>/cmdline` showed the new text — and every "reload to apply" of a prompt change was a silent no-op. A resume whose record lacks our text passes `--system-prompt-snapshot off` (`src/prompt-snapshot.ts`), derived from the transcript each time. · [detail](docs/invariants.md#inv-91)

## Conventions

- TypeScript, ESM, Node 20. `.js` extensions in imports (NodeNext).
- Comments explain **why**.
- **Everything written into the repo is in English**: code comments, identifiers,
  commit messages, PR titles and bodies, specs, docs, test names, log and error
  strings. Do not translate lines you are not otherwise changing: it buries the
  real change.
  Chat replies to the user are **not** covered by this — they follow the user's
  language (see `context/pilot-prompt.md`). The web UI's own copy is English.
- Feature work: write a spec in `docs/superpowers/specs/`, build in a worktree,
  land reviewed.
- **Docs ship with the change that makes them wrong** — same PR, not a catch-up
  pass. `README.md` for anything user-visible (feature, flag, command, endpoint,
  WS message); `docs/architecture.md` for a new or reshaped subsystem and the
  trade-offs behind it, **plus the module-map row and the `/ws`+HTTP reference
  that now live there in full**; `docs/invariants.md` for a new or changed
  invariant (append it with its own `inv-<n>` anchor and the next sequential
  number, never renumbering existing ones); and THIS file for the one-line
  summary that points at each — a new module's one-liner in the Architecture map
  table, a new invariant's thesis + `#inv-<n>` link in the Invariants index. See
  "Keeping the docs honest" in the README for the split.
  Cite **symbols** (`finishTurn`), not line numbers, which do not survive a refactor.
- After any change with runtime surface: `npm run build`, then verify in the
  browser (not just tsc) — side by side on a free port, never by taking over
  3789. See "Running YOUR build" above.
- **`npm test` carries `--test-timeout`**, because `node --test` has no default
  timeout: a test that throws before its teardown leaves a socket open, node
  never exits and the suite reports nothing. Put teardown in a `finally` in any
  test that opens a socket, a tmux pane or a child process. The suite runs in
  ~20s, so 120s per test only ever catches a hang.
