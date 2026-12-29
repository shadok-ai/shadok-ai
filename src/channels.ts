import fs from "node:fs";
import { type Group, type Nature, MAIN_GROUP_ID } from "./groups.js";
import { type Folder, sanitizeFolders } from "./agent-folders.js";
import os from "node:os";
import path from "node:path";
import { findWaChannel, type WaBinding } from "./wa-guests.js";
import type { WebBinding } from "./web-guests.js";
import type { WebLink } from "./web-link.js";
import { type DeliveredMark } from "./tg-replay.js";

/** A Telegram chat/topic a channel is bound to (folded into the channel). */
export interface TgBinding {
  chatId: number;
  threadId?: number;
}

/** A remembered session — the ONE registry, whatever created it (web or
 *  Telegram). Enough to restore, resume, and route it. */
export interface Channel {
  sessionId: string;
  cwd: string;
  name?: string;
  branch?: string | null;
  /** Repo the worktree belongs to, to recreate a reclaimed checkout. */
  repo?: string;
  /** Id of the `Group` this agent lives in. Server-owned: a client PUT changes
   *  it only through `mergeChannels`' `mayMove` — freely in mono-tenant, and
   *  under multi-tenant only between groups that share an OS user (public ↔
   *  public/Main, `groupMoveRefusal`), never across an isolation wall. */
  group?: string | null;
  /** The agent folder it is filed in (src/agent-folders.ts) — cosmetic, client-
   *  owned like `name`, and only ever a folder of the agent's own group. */
  folder?: string | null;
  /** The environment's home base: pinned, never closable. Server-owned, so a
   *  stale client's PUT cannot clear it. See `isHomeChannel`. */
  home?: boolean;
  /** Present iff the session is bound to a Telegram chat/topic — what IS. */
  telegram?: TgBinding | null;
  /** Present iff the session belongs to a WhatsApp sender — its OWN field,
   *  never `telegram`: Telegram code reads the sign of a `chatId` all over
   *  (home channel, DM reattach, owner adoption), and a phone number written
   *  there would be read as a Telegram chat. Server-owned; written by the
   *  WhatsApp bridge only, from an inbound message (src/wa-guests.ts). */
  whatsapp?: WaBinding | null;
  /** Present iff the session belongs to a website visitor who came through a
   *  web widget — its own field, for the reason `whatsapp` has one.
   *  Server-owned; written by the widget bridge only (src/web-guests.ts). */
  web?: WebBinding | null;
  /** A Telegram guest's web link (src/web-link.ts): the epoch of the one key
   *  that opens this conversation in a browser. Server-owned; written only
   *  when the guest sends `/web`. */
  webLink?: WebLink | null;
  /** The conversation of an agent spawned INTO an external group rather than
   *  admitted through a door (`agentConversationName`: `ag-<its session id>`).
   *  In such a group the conversation is the isolation unit — its Unix user,
   *  its HOME, its vault slice — so it is stored at birth and read back on
   *  every resume (`guestConversationKey`), never derived from the caller.
   *  Server-owned; written once, by the start handler. */
  conversation?: string | null;
  /** What the user WANTS: should this channel also live in Telegram?
   *  Distinct from `telegram` — without an explicit intent, "not mirrored yet"
   *  and "deliberately not mirrored" are indistinguishable, and the reconcile
   *  loop would recreate the very topic we just deleted. */
  mirror?: boolean;
  /** Agent profile applied at spawn (role/guardrails/secrets) — re-applied on
   *  resume/restart so the guardrails aren't lost. */
  profile?: string | null;
  /** The model THIS agent runs on, overriding its profile's — an alias, with an
   *  optional `[1m]` suffix for the long window. Stored for the same reason
   *  `profile` is: it is applied at spawn, so a resume or a restart that forgot
   *  it would silently move a running agent to another model. Absent means the
   *  profile decides, which is the default and emits no flag at all. */
  model?: string | null;
  /** How hard THIS agent thinks, overriding its profile's effort. Stored for
   *  the same reason `model` is: it is a spawn flag, so a resume or a restart
   *  that forgot it would silently drop a running agent back to the default
   *  effort. Absent means the profile decides, and emits no flag at all. */
  effort?: string | null;
  /** The channel that spawned this one, or one attached to it by hand. Only
   *  this parent is told when the agent finishes, blocks on a question or dies
   *  — without that scoping a chatty channel would wake a boss on every turn,
   *  and a wake in a large session is not free. The CHILD stores its parent and
   *  never the reverse, so there is one writer per fact and the two directions
   *  cannot disagree. */
  parent?: string | null;
  /** Muted channel: it raises no global signal (favicon pip, title badge,
   *  blink, chime). Client-owned like `name`/`group`, stored here so the mute
   *  survives a reload and follows the user's other devices. */
  muted?: boolean;
  /** The PEER (another instance/harness) that spawned this agent, when a remote
   *  party created it via `x-shadok-peer`. A peer is scoped to agents it created,
   *  so this is the ownership key: only that peer may resume/drive/diff it, and
   *  this instance's admin sees who is driving what. Server-owned; absent for a
   *  locally-spawned agent. See `src/peers.ts`. */
  createdByPeer?: string;
  /** Fingerprint of what shadok injected into the RUNNING process at its last
   *  real spawn (a hash of the preprompt: role, guardrails, skills, secret
   *  names, permission mode, pilot prompt, ledger reflex). Compared to the
   *  current fingerprint to tell whether a long-lived agent is running a stale
   *  prompt/guardrails/skill set — the thing a server auto-update changes while
   *  a tmux agent survives it. `"legacy"` marks an agent adopted with no stored
   *  fingerprint, i.e. one that predates this field: it reads as stale until
   *  reloaded. Durable (on disk, survives restart) BECAUSE the in-memory
   *  snapshot is reset to "current" when a surviving pane is re-adopted, which
   *  would hide exactly the drift this detects. Server-owned, write-once per
   *  real spawn (never on adoption of an existing pane). See `stalenessReasons`. */
  spawnFp?: string;
  /** When that real spawn happened (ms). Lets the cockpit flag an agent whose
   *  injected auth cookie is past its one-week validity (invariant 33). */
  spawnAt?: number;
  /** The `claude` binary version at that real spawn, to flag an agent still on
   *  an older binary than the one now installed. Null when it couldn't be read. */
  spawnClaudeVer?: string | null;
  /** LEGACY, no longer read: the per-agent factory attachments of before
   *  skills ran by sharing (`availableAttachments`, src/factory.ts). Nothing
   *  writes it any more; kept in the type so old rows still parse, and still
   *  server-owned so a browser PUT cannot reintroduce it. */
  skills?: { skill: string; release: number }[];
  /** The account that created this agent (at its first spawn). Server-owned,
   *  assert-only: what a "just me" factory skill is scoped by. Absent on agents
   *  that predate it, which then count as the bootstrap admin's. */
  createdBy?: string;
}

/**
 * Should this channel be mirrored into Telegram?
 *
 * Falling back to `!!c.telegram` is what makes the migration free: a channel
 * that already has a binding stays mirrored without writing anything, so a
 * running install doesn't un-mirror itself on deploy. It also makes the field
 * robust to a client that ignores it (`mirror` is client-owned, hence absent
 * from an old tab's PUT): with no intent, the binding decides.
 */
export function isMirrored(c: Channel): boolean {
  // A WhatsApp guest's conversation is never published elsewhere — whatever a
  // tab asks (`mirror` is client-owned, so asking is all a tab can do).
  if (c.whatsapp) return false;
  // Nor a website visitor's.
  if (c.web) return false;
  // Nor an agent living among them: it is boxed like a guest, so a board topic
  // would be the one place its conversation reached beyond its own group.
  if (c.conversation) return false;
  return c.mirror ?? !!c.telegram;
}

/** Fields the server owns; a browser PUT must never overwrite or drop them.
 * `createdByPeer` is the peer-ownership key (invariant 24): the browser never
 * carries it, so leaving it out here let every `PUT /channels` STRIP it, and the
 * next resume by the peer failed `ownedByPeer` on its own agent — "a peer may
 * only resume its own agents" — which broke any multi-step remote exchange
 * (the holder's first resume ran; the browser's next sync wiped the owner). Same
 * loss as `profile`/`parent` before they were listed here. */
const SERVER_OWNED = ["cwd", "branch", "repo", "telegram", "whatsapp", "web", "webLink", "conversation", "profile", "model", "effort", "parent", "home", "group", "createdByPeer", "spawnFp", "spawnAt", "spawnClaudeVer", "skills", "createdBy"] as const;

/**
 * Pure: is this channel the environment's home base — pinned and never closable?
 *
 * Two ways to be one, and both are needed. The explicit `home` flag is set on
 * the lead agent an instance starts life with. The Telegram clause is the rule
 * that predates the flag and is kept verbatim, so an instance already running
 * with a bound board does not lose its home base on upgrade.
 *
 * The `chatId < 0` half of that clause is load-bearing: a DM binding ALSO has no
 * threadId, but it is an ordinary channel that must stay closable — treating it
 * as home once made a bogus second "general" appear.
 */
export function isHomeChannel(c: Pick<Channel, "home" | "telegram">): boolean {
  if (c.home) return true;
  return !!c.telegram && c.telegram.threadId == null && c.telegram.chatId < 0;
}

/**
 * Pure: the channel an existing instance should adopt as its home base, or null.
 *
 * For cockpits that predate the flag. It only ever designates a channel already
 * playing the part — named `general`, in the launch directory, with no worktree
 * — and **refuses when it cannot tell**: zero candidates, or several. A wrong
 * adoption is irreversible from the UI, since the channel becomes precisely the
 * one that cannot be closed; doing nothing always stays recoverable.
 */
export function homeAdoptionTarget(channels: Channel[], launchCwd: string): string | null {
  if (channels.some((c) => isHomeChannel(c))) return null;
  const candidates = channels.filter(
    (c) => c.name === "general" && c.cwd === launchCwd && !c.branch,
  );
  return candidates.length === 1 ? candidates[0].sessionId : null;
}

/**
 * Pure: the sessionId a board group's General topic should ADOPT, or null.
 *
 * The web home base (`home: true`) carries no Telegram binding until a group is
 * bound, so `channelForTelegram(chatId, undefined)` misses it — and the bridge
 * then spawns a SECOND session for General, leaving two "general" channels (the
 * exact bug this fixes). Resuming the home session instead makes the one channel
 * gain the binding. Only a home WITHOUT a binding is a target: one already bound
 * is found by `channelForTelegram` and must not be re-adopted.
 */
export function homeChannelForGeneral(channels: Channel[]): string | null {
  const home = channels.find((c) => c.home && !c.telegram);
  return home ? home.sessionId : null;
}

/**
 * The registry is stored server-side, keyed by the directory the server was
 * launched from — so the set of sessions survives a wiped browser, another
 * device, a restart, or a reboot. One file per launch dir:
 * ~/.shadok-ai/channels/<encoded cwd>.json.
 */
function storeFile(kind: string): string {
  const enc = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
  const suffix = kind === "channels" ? "" : "-" + kind;
  return path.join(os.homedir(), ".shadok-ai", "channels", enc + suffix + ".json");
}

function readJson(kind: string): any[] {
  try {
    const v = JSON.parse(fs.readFileSync(storeFile(kind), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function writeJson(kind: string, value: any[]): void {
  const f = storeFile(kind);
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(value, null, 2));
  } catch {
    // best effort: losing the persisted list is non-fatal
  }
}

/**
 * Pure: keep the FIRST record of each sessionId, drop later duplicates. One
 * agent must map to one channel — a spawn-time race once wrote two rows for one
 * session and the merge persisted both, so the agent showed twice in the left
 * column and survived reloads. Reading through this heals a corrupted file on
 * the next save.
 */
export function dedupById(list: Channel[]): Channel[] {
  const seen = new Set<string>();
  const out: Channel[] = [];
  for (const c of list) {
    if (seen.has(c.sessionId)) continue;
    seen.add(c.sessionId);
    out.push(c);
  }
  return out;
}
/** A legacy file holds numeric `group` ids; the type says `string | null`, and
 *  the client compares with `===`, so coerce on read. Absent stays absent. */
export function normalizeChannelGroups(list: Channel[]): Channel[] {
  return list.map((c) => {
    const g = (c as any).group;
    if (g === undefined || g === null || typeof g === "string") return c;
    return { ...c, group: String(g) };
  });
}
export function loadChannels(): Channel[] {
  // dropForeignHomes on READ too: a file poisoned by an older build (a stale tab
  // that PUT another instance's home before the write guard existed) is cleaned
  // the moment it is read, so /channels never surfaces a foreign "general".
  return dropForeignHomes(
    normalizeChannelGroups(dedupById(readJson("channels").filter((c) => c && typeof c.sessionId === "string"))),
    process.cwd(),
  );
}
export function saveChannels(list: Channel[]): void {
  writeJson("channels", dropForeignHomes(list, process.cwd()));
}

/**
 * A browser tab belongs to the instance it was LOADED from. The page carries
 * that instance's launch-dir key (stamped by `injectInstanceKey`), and a
 * mutating call (`PUT /channels`, `PUT /groups`) sends it back. A stale tab
 * whose server was stopped and replaced by another instance on the same port
 * would otherwise PUT its in-memory channels into the NEW instance's file. The
 * write is refused only on an EXPLICIT mismatch: a client that sends no key
 * (a pre-fix page, or a non-browser caller that never PUTs channels anyway) is
 * allowed, so the guard adds isolation without breaking anything.
 */
export function channelWriteAllowed(serverKey: string, clientKey: string | undefined | null): boolean {
  return !clientKey || clientKey === serverKey;
}

/**
 * `profile` is SERVER_OWNED and ASSERT-only, like `branch`/`repo`/`model`
 * (invariant 1). A start carries no profile on a resume — the browser never
 * sends a server-owned field — so `msg.profile ?? null` resolves to null there,
 * and writing that null ERASES the role the channel already holds. This returns
 * the `{ profile }` to spread into the upsert: the resolved profile when there
 * is one; `{ profile: null }` only when the client EXPLICITLY asked for no
 * profile; and `{}` (omit, keep the stored value) for a null that is merely an
 * omission. Nine agents lost their role this way during the 2026-09-24 restart
 * churn.
 */
export function profilePatch(profile: string | null, clientSentProfile: boolean): { profile?: string | null } {
  return profile != null || clientSentProfile ? { profile } : {};
}

/**
 * Drop a channel that is another instance's HOME (lead) — a `home` channel whose
 * cwd is a different launch directory. Its "general" has no place in this
 * instance's file; it lands there only through the stale-tab contamination
 * above. Non-home agents legitimately run in worktrees with a different cwd, so
 * only `home` is filtered; an empty cwd is kept (own home, cwd not yet
 * asserted at `ready`). Applied on both read and write, so an already-poisoned
 * file self-heals on the next load or save.
 */
export function dropForeignHomes(list: Channel[], serverCwd: string): Channel[] {
  return list.filter((c) => !(c.home && c.cwd && c.cwd !== serverCwd));
}

/**
 * Insert or update a channel by sessionId, shallow-merging the given fields
 * (an `undefined` field never clobbers an existing value). The server calls
 * this whenever a session reaches `ready`, so every session — web or Telegram —
 * lands in the one list.
 */
/** Pure core of upsertChannel — returns a new list; exported for testing. */
export function upsertInto(list: Channel[], patch: Partial<Channel> & { sessionId: string }): Channel[] {
  const out = list.map((c) => ({ ...c }));
  const cur = out.find((c) => c.sessionId === patch.sessionId);
  if (!cur) {
    out.push({ cwd: "", ...patch });
  } else {
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (cur as any)[k] = v;
  }
  return out;
}

export function upsertChannel(patch: Partial<Channel> & { sessionId: string }): void {
  saveChannels(upsertInto(loadChannels(), patch));
}

export function removeChannel(sessionId: string): void {
  saveChannels(loadChannels().filter((c) => c.sessionId !== sessionId));
}

/** Pure lookup of the channel bound to a Telegram chat/topic. */
export function findTelegramChannel(list: Channel[], chatId: number, threadId?: number): Channel | undefined {
  return list.find(
    (c) => c.telegram && c.telegram.chatId === chatId && (c.telegram.threadId ?? undefined) === threadId,
  );
}

/** The channel bound to a given Telegram chat/topic, or undefined. */
export function channelForTelegram(chatId: number, threadId?: number): Channel | undefined {
  return findTelegramChannel(loadChannels(), chatId, threadId);
}

/** The channel bound to this WhatsApp sender on this linked account. */
export function findWhatsAppChannel(
  list: Channel[],
  account: string,
  sender: { lid: string | null; pn: string | null },
): Channel | undefined {
  return findWaChannel(list, account, sender);
}

/**
 * Pure core of the PUT merge (exported for testing). The client drives order
 * and its own metadata (name, group); server-owned fields are preserved per
 * sessionId, and any stored channel the client omitted is kept when its session
 * is live or it has a Telegram binding — so persistence never drops a
 * live/Telegram session (invariant #6).
 *
 * `group` is sent only by the tab that CHANGED it. Every open tab PUTs its whole
 * list on unrelated events (an agent's `ready`, a rename, a mute), so a tab that
 * had not seen a move made elsewhere used to write its old group back and the
 * agent jumped home. An omitted key therefore keeps the stored value — omit,
 * never null-by-omission (invariant 1); an explicit null still ungroups.
 */
export function mergeChannels(
  stored: Channel[],
  clientList: Channel[],
  liveIds: Set<string>,
  /**
   * Can the CALLER see this stored row? `GET /channels` filters by group, so a
   * member's tab never holds another group's rows — and its routine PUT used to
   * ERASE every one of them that was dormant (not live, not Telegram-bound):
   * their keys died with the row and the group binding was lost. A row the
   * caller cannot see is now preserved untouched, and a client row naming it is
   * ignored, so a caller can neither drop nor rename what it cannot see.
   * Omitted → every row is visible (mono-tenant, internal callers).
   */
  canSee: (c: Channel) => boolean = () => true,
  /**
   * May the caller move this stored row to group `to`? `group` is SERVER_OWNED,
   * so with no predicate a client can never change it (the safe default, and
   * what every internal caller gets). `PUT /channels` passes one: anything in
   * mono-tenant, where groups are cosmetic, and `groupMoveRefusal` under
   * multi-tenant, where a group decides the OS user an agent runs as.
   */
  mayMove?: (prev: Channel, to: string | null) => boolean,
): Channel[] {
  const byId = new Map(stored.map((c) => [c.sessionId, c]));
  const result: Channel[] = [];
  const seen = new Set<string>();
  for (const c of Array.isArray(clientList) ? clientList : []) {
    if (!c || typeof c.sessionId !== "string") continue;
    if (seen.has(c.sessionId)) continue; // the client sent the same agent twice → write it once
    const prev = byId.get(c.sessionId);
    if (prev && !canSee(prev)) continue; // not theirs to write: kept below, untouched
    seen.add(c.sessionId);
    if (!prev) {
      // A brand-new row the client just created. `group` is SERVER_OWNED and
      // drives a privilege drop to that group's OS user on resume, so a client
      // must NOT be able to plant one at birth — otherwise a member could PUT a
      // row `{sessionId:"Z", group:"comex"}` (reusing a transcript id they can
      // read) and then resume it to come up under comex's Unix user. Only the
      // server's start-path upsert sets a group, from the caller's identity.
      // The existing-row guard below (SERVER_OWNED) already protects births that
      // are UPDATES; this extends the same wall to genuinely new rows.
      const born = { ...c };
      delete born.group;
      // Same wall for the WhatsApp binding: a browser that planted one could
      // make the bridge send to a number that never wrote.
      delete born.whatsapp;
      // And for the web binding: a planted one would hand a browser someone
      // else's conversation name, i.e. their Unix user on the next resume.
      delete born.web;
      // And for an agent-made conversation: a planted name is a Unix user.
      delete born.conversation;
      result.push(born);
      continue;
    }
    const merged: Channel = { ...c };
    for (const k of SERVER_OWNED) if (prev[k] !== undefined) (merged as any)[k] = prev[k];
    // Legacy factory attachments (no longer read, see `Channel.skills`): a
    // browser PUT can neither change them (above) nor introduce them.
    if (prev.skills === undefined) delete merged.skills;
    if (prev.createdBy === undefined) delete merged.createdBy;
    if (prev.whatsapp === undefined) delete merged.whatsapp;
    if (prev.web === undefined) delete merged.web;
    if (prev.conversation === undefined) delete merged.conversation;
    if (!("group" in c) && prev.group !== undefined) merged.group = prev.group;
    // Same for `folder`: a tab pushes it only when it filed the agent itself, so
    // one that had not seen a move made elsewhere cannot write the old one back.
    if (!("folder" in c) && prev.folder !== undefined) merged.folder = prev.folder;
    // A move the caller is entitled to: the only way a client changes `group`.
    if (mayMove && "group" in c) {
      const to = c.group ?? null;
      if (to !== (prev.group ?? null) && mayMove(prev, to)) merged.group = to;
      else if (prev.group === undefined) delete merged.group;
    }
    result.push(merged);
  }
  for (const c of stored) {
    if (seen.has(c.sessionId)) continue;
    // never erase live/Telegram/WhatsApp/widget, nor a row the caller cannot even see
    if (liveIds.has(c.sessionId) || c.telegram || c.whatsapp || c.web || !canSee(c)) result.push(c);
  }
  // The main channel — a GROUP's General topic (no threadId) — is always named
  // "general", server-authoritative so a stale client can't rename it. A DM
  // binding ALSO has no threadId but is NOT the main channel; forcing it to
  // "general" made a bogus second "general" appear. Gate on chatId < 0 (a
  // group/supergroup); DMs (positive chatId) keep their own name, and one that
  // was wrongly forced to "general" gets un-named here.
  for (const c of result) {
    if (!c.telegram || c.telegram.threadId != null) continue;
    if (c.telegram.chatId < 0) c.name = "general";
    else if (c.name === "general") c.name = undefined;
  }
  return result;
}

export function mergeClientChannels(
  clientList: Channel[],
  liveIds: Set<string>,
  canSee?: (c: Channel) => boolean,
  mayMove?: (prev: Channel, to: string | null) => boolean,
): Channel[] {
  const result = mergeChannels(loadChannels(), clientList, liveIds, canSee, mayMove);
  saveChannels(result);
  return result;
}

/**
 * Coerce whatever is on disk (or in a PUT body) into typed Groups. Legacy rows
 * were cosmetic tab groups (`{id:number, name, collapsed, order}`); they become
 * PUBLIC groups with no members, so nobody loses sight of an existing tab.
 * Display extras (icon, collapsed, order) are kept. Rows with no usable id are
 * dropped rather than invented.
 */
export function normalizeGroups(raw: unknown): Group[] {
  if (!Array.isArray(raw)) return [];
  const out: Group[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const row = r as Record<string, any>;
    const idOk = (typeof row.id === "string" && row.id !== "") || (typeof row.id === "number" && Number.isFinite(row.id));
    if (!idOk) continue;
    // Every known nature, or a stored EXTERNAL group would be read back as
    // PUBLIC — i.e. every stranger's conversation published to the whole
    // instance by a reload. Unknown still falls back to public, which is the
    // right default for a row written by a version that knew less.
    const nature: Nature =
      row.nature === "private" || row.nature === "restricted" || row.nature === "external" || row.nature === "public"
        ? row.nature
        : "public";
    const g: Group = {
      ...row,
      id: String(row.id),
      name: typeof row.name === "string" ? row.name : "",
      nature,
      members: Array.isArray(row.members) ? row.members.filter((m: unknown) => typeof m === "string") : [],
      osUser: typeof row.osUser === "string" ? row.osUser : null,
      createdAt: typeof row.createdAt === "number" ? row.createdAt : 0, // stable: Date.now() made repeated loads differ
    };
    if (typeof row.owner !== "string") delete g.owner;
    out.push(g);
  }
  return out;
}

/** Guarantee the shared public group exists. Idempotent: never adds a second. */
export function ensureMainGroup(list: Group[]): Group[] {
  if (list.some((g) => g.id === MAIN_GROUP_ID)) return list;
  return [{ id: MAIN_GROUP_ID, name: "main", nature: "public", members: [], osUser: null, createdAt: Date.now() }, ...list];
}

/**
 * The boot heal's decision: the list to save so a migrated instance gets its
 * commons row back, or null to write nothing. Only a NON-EMPTY list missing
 * `main` is an observed state worth healing. An empty one is ambiguous —
 * `loadGroups` returns [] for an absent file AND for one it could not read — and
 * writing `[main]` over an unreadable file would erase every private/restricted
 * row, and with them the osUser that walls those agents (invariants 6 and 27).
 * The empty case is the migration's job (`migLabelExistingPublic`).
 */
export function mainGroupHeal(stored: Group[]): Group[] | null {
  if (stored.length === 0) return null;
  const healed = ensureMainGroup(stored);
  return healed === stored ? null : healed;
}

/** Groups, persisted per launch dir like channels. */
export function loadGroups(): Group[] {
  return normalizeGroups(readJson("groups"));
}
export function saveGroups(list: Group[]): void {
  writeJson("groups", normalizeGroups(list));
}

/** Agent folders (a visual arrangement of the agents inside a group,
 *  src/agent-folders.ts), persisted per launch dir beside the groups. */
export function loadFolders(): Folder[] {
  return sanitizeFolders(readJson("folders"));
}
export function saveFolders(list: Folder[]): void {
  writeJson("folders", sanitizeFolders(list));
}

/** The single group this instance is bound to (one board per instance), or null.
 *  Instance-level, not a session — kept separate from the channel registry. */
export function loadTgGroup(): number | null {
  const v = readJson("telegram-group")[0];
  return typeof v === "number" ? v : null;
}
export function saveTgGroup(groupId: number | null): void {
  writeJson("telegram-group", groupId == null ? [] : [groupId]);
}

/**
 * The Telegram channels (`bindKey`) where tool calls are SHOWN. An allowlist
 * rather than a key → boolean map: the default (hidden) costs no entry, and a
 * missing or unreadable file degrades to exactly "everything hidden" — the
 * intended default.
 *
 * The setting belongs to the topic, not to the session: `/new` recreates a
 * session in the same topic and must keep the user's choice.
 */
export function loadTgToolKeys(): string[] {
  return readJson("telegram-tools").filter((k) => typeof k === "string");
}

/** Pure core of setTgTools — returns a new list; exported for testing. */
export function setToolKeys(keys: string[], key: string, on: boolean): string[] {
  const without = keys.filter((k) => k !== key);
  return on ? [...without, key] : without;
}

export function tgToolsEnabled(key: string): boolean {
  return loadTgToolKeys().includes(key);
}

export function setTgTools(key: string, on: boolean): void {
  writeJson("telegram-tools", setToolKeys(loadTgToolKeys(), key, on));
}

/**
 * The owner of direct messages: the Telegram id of the first user to write to
 * the bot in a DM. Without it, a stranger who finds the bot gets a Claude
 * session on the machine — groups were already bounded to the bound group,
 * DMs were not.
 */
export function loadTgOwner(): number | null {
  const v = readJson("telegram-owner")[0];
  return typeof v === "number" ? v : null;
}
export function saveTgOwner(userId: number | null): void {
  writeJson("telegram-owner", userId == null ? [] : [userId]);
}

/**
 * Telegram OPERATORS: the user ids that redeemed a pairing code in the board
 * group (`src/tg-operators.ts`). Only they may run the host-wide commands
 * (`/secret`, `/login`, `/update`…). Beside the owner file, same shape.
 */
export function loadTgOperators(): number[] {
  return readJson("telegram-operators").filter((v): v is number => typeof v === "number");
}
export function saveTgOperators(ids: number[]): void {
  writeJson("telegram-operators", ids);
}

/**
 * What each Telegram binding has already DELIVERED into its chat — the mirror's
 * resume point, and the exact twin of the tail's byte offset (`writePos`,
 * invariant 7): a bridge dies with its WebSocket, and whatever was broadcast
 * while it was gone had no way back. Keyed by `bindKey`, not by session: the
 * setting belongs to the topic (a `/new` recreates a session in the same topic
 * and must not replay the previous one's tail), like `telegram-tools`.
 *
 * Bounded by construction — one entry per binding ever used, and the file is
 * capped: a mark is rewritten in place and the overflow drops the entries
 * touched longest ago, which are precisely the topics nobody writes in.
 */
const DELIVERED_CAP = 200;

/** Long enough that no ordinary prompt is truncated, so the head comparison
 *  stays exact for the case it exists for. */
export const DELIVERED_TEXT_MAX = 2000;

export function loadTgDelivered(): Record<string, DeliveredMark> {
  const out: Record<string, DeliveredMark> = {};
  for (const r of readJson("telegram-delivered")) {
    if (!r || typeof r.key !== "string" || typeof r.at !== "number") continue;
    out[r.key] = { at: r.at, ...(typeof r.text === "string" ? { text: r.text } : {}) };
  }
  return out;
}

/** Record one binding's resume point. The stored text is TRUNCATED: it is only
 *  ever compared against a replayed turn's head, and a 60k-character paste has
 *  no business sitting in a state file for ever. */
export function saveTgDelivered(key: string, mark: DeliveredMark): void {
  const rows = readJson("telegram-delivered").filter((r) => r && typeof r.key === "string" && r.key !== key);
  rows.push({ key, at: mark.at, ...(mark.text ? { text: mark.text.slice(0, DELIVERED_TEXT_MAX) } : {}) });
  writeJson("telegram-delivered", rows.slice(-DELIVERED_CAP));
}

/**
 * Every forum topic the bot has created or seen (the Telegram Bot API can't
 * list topics, so we track them ourselves). Used by the boot reconciliation to
 * find orphan topics — ones that exist but have no channel — and delete them.
 */
export function loadTgTopics(): number[] {
  return readJson("telegram-topics").filter((n) => typeof n === "number");
}
export function saveTgTopics(list: number[]): void {
  writeJson("telegram-topics", [...new Set(list)]);
}
export function addTgTopic(threadId: number): void {
  const l = loadTgTopics();
  if (!l.includes(threadId)) saveTgTopics([...l, threadId]);
}

/**
 * One-time migration of the old separate `…-telegram.json` bindings into the
 * channel registry. Idempotent: renames the file once folded so it's never
 * re-applied. cwd/name are filled in later when the session next reaches ready.
 */
export function migrateTgBindings(): void {
  const f = storeFile("telegram");
  let raw: string;
  try {
    raw = fs.readFileSync(f, "utf8");
  } catch {
    return; // already migrated or never existed
  }
  let bindings: any[];
  try {
    bindings = JSON.parse(raw);
  } catch {
    return;
  }
  if (Array.isArray(bindings)) {
    for (const b of bindings) {
      if (b && typeof b.sessionId === "string" && typeof b.chatId === "number") {
        upsertChannel({
          sessionId: b.sessionId,
          telegram: { chatId: b.chatId, ...(typeof b.threadId === "number" ? { threadId: b.threadId } : {}) },
        });
      }
    }
  }
  try {
    fs.renameSync(f, f + ".migrated");
  } catch {
    /* best effort */
  }
}

// ── Where does a session live? ───────────────────────────────────────────

/**
 * Everything a caller needs to resume a session: where it runs, and what it
 * takes to rebuild its checkout. The registry is the authority — these fields
 * are recorded when the session is created and are server-owned.
 */
export interface SessionTarget {
  /** The channel's own directory — NOT the server's cwd. */
  cwd: string;
  /** Profile whose secrets a guard gets, and whose guardrails a resume keeps. */
  profile: string | null;
  /** Worktree branch + origin repo, to recreate a reclaimed checkout. */
  branch: string | null;
  repo: string | null;
  /** The isolation group the agent belongs to (null = commons / mono-tenant),
   *  so a cron guard resolves this agent's secrets by its REAL group, not Main. */
  group: string | null;
  /** False when no channel carries this sessionId: `cwd` is the fallback. */
  known: boolean;
}

/**
 * The ONE lookup that answers "where does this session live". Pure on purpose:
 * every caller that acts on a session's behalf — the cron driver, the `start`
 * handler, any future webhook or "run now" button — reads it here instead of
 * naming a directory of its own.
 *
 * That single source is the whole point. `loadHistory` is keyed by the cwd, so
 * a worktree session resumed at the repo root wakes with no history at all;
 * when three callers each derived the directory separately, each of them got it
 * wrong once.
 *
 * An unknown sessionId falls back to `fallbackCwd` instead of failing: the
 * historical behaviour, and right for a root-directory channel whose registry
 * entry was lost.
 */
export function resolveSessionTarget(
  channels: readonly Channel[],
  sessionId: string,
  fallbackCwd: string,
): SessionTarget {
  const ch = channels.find((x) => x.sessionId === sessionId);
  return {
    cwd: ch?.cwd?.trim() || fallbackCwd,
    profile: ch?.profile ?? null,
    branch: ch?.branch ?? null,
    repo: ch?.repo ?? null,
    group: ch?.group ?? null,
    known: !!ch,
  };
}

/**
 * Where a RESUME should actually run, given what the caller sent.
 *
 * The registry wins. A caller may pass a cwd, a branch and a repo — the web
 * client does, the cron driver does — but for a session the registry knows,
 * those are ignored in favour of the record written when it was created. This
 * is what turns "always resume a worktree session with its worktree path" from
 * a rule to remember into something a caller cannot get wrong.
 *
 * What the caller sent is still honoured where the registry has nothing: an
 * unknown session (a lost entry), or a known channel with no branch/repo of its
 * own being reopened from the Recover panel.
 */
export function resumeTarget(
  channels: readonly Channel[],
  sessionId: string,
  sent: { cwd?: string; branch?: string; repo?: string },
  fallbackCwd: string,
): SessionTarget {
  const t = resolveSessionTarget(channels, sessionId, sent.cwd?.trim() || fallbackCwd);
  return {
    ...t,
    branch: t.branch ?? sent.branch?.trim() ?? null,
    repo: t.repo ?? sent.repo?.trim() ?? null,
  };
}

const FULL_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ResumeLookup =
  | { ok: true; id: string }
  | { ok: false; error: "empty" | "not-found" | "ambiguous"; matches: number };

/**
 * The full session id a `resume` names — or an explicit refusal.
 *
 * Ids are displayed 8 characters long everywhere (pilotctl, the tab menu,
 * Telegram), so that is what comes back from whoever read one. Passed through
 * verbatim, `claude --resume 113f3745` does not resume anything: it opens Claude
 * Code's "Resume session" PICKER, a screen with no prompt, in a pane named after
 * the truncated id — an agent that never becomes ready and that no channel
 * points at. Same family as `resolveCronId` (invariant 17): a short handle is
 * resolved to exactly one id, and an empty or ambiguous one is refused rather
 * than settled at random.
 *
 * A complete id is returned as it is even when the registry does not know it:
 * `/recover` resumes sessions whose channel is long gone.
 */
export function resolveResumeId(known: string[], given: string): ResumeLookup {
  const n = (given ?? "").trim();
  if (!n) return { ok: false, error: "empty", matches: 0 };
  if (known.includes(n) || FULL_SESSION_ID.test(n)) return { ok: true, id: n };
  const hits = [...new Set(known.filter((id) => id.startsWith(n)))];
  if (hits.length === 0) return { ok: false, error: "not-found", matches: 0 };
  if (hits.length > 1) return { ok: false, error: "ambiguous", matches: hits.length };
  return { ok: true, id: hits[0] };
}
