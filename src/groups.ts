import type { Role } from "./accounts.js";
import type { Channel } from "./channels.js";

/**
 * Groups: the unit of isolation between people sharing one cockpit. Pure and
 * dependency-free (type-only import, erased at runtime) so the whole access
 * model can be unit-tested without a server — the same split `kinship.ts` uses.
 *
 * Two different questions are kept apart on purpose: who may SEE/DRIVE a group's
 * agents (membership), and who may ADMINISTER it (an admin's reach is wider than
 * its view — it can manage a team without reading its conversations).
 */

/**
 * What kind of wall a group is.
 *
 * - `public` — the commons: everyone sees it, its agents share the server's own
 *   Unix user. Shown as "Public".
 * - `restricted` — a roster of people who know each other; member-only
 *   visibility, one Unix user for the whole group. Shown as "Private".
 * - `private` — one account's own sealed space. Shown as "Personal".
 * - `external` — a roster of people, like `restricted`, holding the
 *   conversations of STRANGERS: every question `restricted` answers with "the
 *   group", this one answers with "the CONVERSATION" — the Unix user, the HOME,
 *   the media directory, the vault slice (`src/isolation-unit.ts`). The wall is
 *   between the guests; the members see them all. Shown as "External".
 *   Chosen at creation and never converted (a conversion would have to re-home
 *   every live conversation mid-flight, and a resumed agent keeps its old
 *   working directory by construction — invariant 1 — so a converted group
 *   would be a wall with holes in it, which is worse than no wall).
 */
export type Nature = "private" | "restricted" | "public" | "external";

/**
 * Is this group a ROSTER of people — a mutable member list, member-only
 * visibility, no admin override?
 *
 * `restricted` and `external` differ in what they isolate, never in who may
 * see or run them, so every rule about the roster asks this instead of naming
 * one nature. Written as a predicate because the alternative — a second
 * `|| g.nature === "external"` in six places — is how one of them gets missed,
 * and a missed one is an external group whose last member can walk out of it
 * and leave it unreachable.
 */
export function isRoster(g: Pick<Group, "nature">): boolean {
  return g.nature === "restricted" || g.nature === "external";
}

export interface Group {
  id: string;
  name: string;
  nature: Nature;
  members: string[];
  owner?: string;
  osUser?: string | null;
  createdAt: number;
  /**
   * `false` = the agents of this EXTERNAL group are spawned without the
   * cockpit's own prompt (`cockpitPromptOff`). Absent = sent, the default.
   * Written by `cockpitPromptWriteFlow` only: `mergeGroupsPut` carries it over
   * from the stored row and never reads it from a client's list.
   */
  cockpitPrompt?: false;
  /**
   * `true` = a guest door of this EXTERNAL group passes on only the final
   * message of each turn (`src/final-only.ts`), never the notes written before
   * a command. Absent = every text block, the default. Written by
   * `finalOnlyWriteFlow` only, carried over by `mergeGroupsPut` like
   * `cockpitPrompt`.
   */
  finalOnly?: true;
}

/**
 * Are the agents of this group spawned WITHOUT the cockpit's own prompt (the
 * pilot prompt and, when the instance has it on, the ledger reflex)?
 *
 * An external group's agent answers a stranger on a door. The cockpit prompt
 * describes a human piloting from a browser, sibling agents to delegate to and
 * worktree discipline: none of which is that agent's situation, and all of
 * which an operator may prefer to replace with a role written for the door.
 * Only an EXTERNAL group can carry the choice: everywhere else the agent works
 * for the people of the cockpit and that prompt is how it knows it.
 */
export function cockpitPromptOff(groups: readonly Group[], groupId: string | null | undefined): boolean {
  if (!groupId) return false;
  const g = groups.find((x) => x.id === groupId);
  return g?.nature === "external" && g.cockpitPrompt === false;
}

/**
 * The write behind `PUT /groups/cockpit-prompt`, transport-free. The caller is
 * already known to be an admin in a browser; what is left is the group wall
 * (a group the caller cannot see is a 404, never confirmed) and the nature.
 */
export function cockpitPromptWriteFlow(input: {
  groups: readonly Group[];
  group: unknown;
  off: unknown;
  viewer: Viewer | null;
}): { ok: true; groups: Group[]; off: boolean } | { ok: false; status: number; error: string } {
  if (typeof input.off !== "boolean") return { ok: false, status: 400, error: "off must be true or false" };
  const g = typeof input.group === "string" ? input.groups.find((x) => x.id === input.group) : undefined;
  if (!g || !canSeeGroup(g, input.viewer)) return { ok: false, status: 404, error: "unknown group" };
  if (g.nature !== "external") return { ok: false, status: 400, error: "only an external group can drop the cockpit prompt" };
  const next: Group = { ...g };
  if (input.off) next.cockpitPrompt = false;
  else delete next.cockpitPrompt;
  return { ok: true, groups: input.groups.map((x) => (x.id === g.id ? next : x)), off: input.off };
}

/**
 * Does a guest door of this group send only each turn's final message
 * (`src/final-only.ts`)? Only an EXTERNAL group carries the choice: it is about
 * what a stranger reads, and only an external group's agents talk to one.
 */
export function finalOnlyOn(groups: readonly Group[], groupId: string | null | undefined): boolean {
  if (!groupId) return false;
  const g = groups.find((x) => x.id === groupId);
  return g?.nature === "external" && g.finalOnly === true;
}

/** The write behind `PUT /groups/final-only` — `cockpitPromptWriteFlow`'s twin. */
export function finalOnlyWriteFlow(input: {
  groups: readonly Group[];
  group: unknown;
  on: unknown;
  viewer: Viewer | null;
}): { ok: true; groups: Group[]; on: boolean } | { ok: false; status: number; error: string } {
  if (typeof input.on !== "boolean") return { ok: false, status: 400, error: "on must be true or false" };
  const g = typeof input.group === "string" ? input.groups.find((x) => x.id === input.group) : undefined;
  if (!g || !canSeeGroup(g, input.viewer)) return { ok: false, status: 404, error: "unknown group" };
  if (g.nature !== "external") return { ok: false, status: 400, error: "only an external group talks to strangers" };
  const next: Group = { ...g };
  if (input.on) next.finalOnly = true;
  else delete next.finalOnly;
  return { ok: true, groups: input.groups.map((x) => (x.id === g.id ? next : x)), on: input.on };
}

/** The shared public group every instance starts with. */
export const MAIN_GROUP_ID = "main";

export interface Viewer {
  name: string;
  role: Role;
  /**
   * Set ONLY for an AGENT principal (src/agent-principal.ts): the group its
   * channel was born into, null for the commons. An agent is a member of
   * exactly that group — never by name, and never of a group a person it works
   * for happens to belong to. `undefined` = a person, judged by `name`.
   */
  agentGroup?: string | null;
  /**
   * Set ONLY for an agent boxed to a single session — today a GUEST's agent,
   * one of the strangers writing to an open DM door (`guestConversationOf`).
   * Such a viewer sees exactly ONE session and belongs to NO group: every
   * membership, visibility and reach question below refuses it, so a guest
   * cannot reach a sibling guest even though they share a group by construction.
   *
   * It is a BOX, not a role, so it is checked BEFORE every other answer — before
   * the public-group short-circuit and before the mono-tenant one. A box that
   * only holds in the privileged deployment is not a box.
   */
  onlySession?: string;
}

/** The single session a viewer is boxed to, or null when it is not boxed. */
export function viewerBox(viewer: Viewer | null | undefined): string | null {
  return viewer?.onlySession || null;
}

/** A private group's owner counts as a member even if the list omits them. */
export function memberOf(g: Group, name: string): boolean {
  return g.members.includes(name) || (g.nature === "private" && g.owner === name);
}

/** Is this an agent principal rather than a person? */
export function isAgentViewer(viewer: Viewer | null | undefined): boolean {
  return !!viewer && viewer.agentGroup !== undefined;
}

/**
 * Does `viewer` belong to `g`? A person by name (`memberOf`); an agent iff `g`
 * is the group its own channel lives in. Every membership question about a
 * viewer goes through here, so an agent can never be "a member" of a group by
 * sharing a name with someone in it.
 */
export function viewerInGroup(g: Group, viewer: Viewer | null): boolean {
  if (!viewer) return false;
  // A boxed viewer is a member of nothing — which is what empties
  // `memberGroupIds`, `secretOwnGroupIds` and `ledgerGroupsFor` for a guest.
  if (viewer.onlySession) return false;
  if (viewer.agentGroup !== undefined) return viewer.agentGroup !== null && viewer.agentGroup === g.id;
  return memberOf(g, viewer.name);
}

/** Operational visibility, and also the see/drive rule. An admin is NOT exempt. */
export function canSeeGroup(g: Group, viewer: Viewer | null): boolean {
  // Before the public clause on purpose: a guest must not see the commons
  // either, or it would list every agent of the instance's shared group.
  if (viewer?.onlySession) return false;
  if (g.nature === "public") return true;
  return viewer !== null && viewerInGroup(g, viewer);
}

/**
 * Administer (list, delete, manage membership): a MEMBER of a non-private group,
 * nothing else. An admin is NOT special here (operator decision 2026-11-03: an
 * admin sees only the groups they belong to, plus public ones).
 */
export function canAdministerGroup(g: Group, viewer: Viewer | null): boolean {
  // Administering a group is a PERSON's act: an agent never lists, deletes or
  // manages the membership of a group, its own included.
  return viewer !== null && !isAgentViewer(viewer) && g.nature !== "private" && memberOf(g, viewer.name);
}

export function visibleGroupIds(groups: readonly Group[], viewer: Viewer | null): Set<string> {
  return new Set(groups.filter((g) => canSeeGroup(g, viewer)).map((g) => g.id));
}

/**
 * The groups a viewer may LIST (`GET /groups`). A group row leaks its
 * `members`/`owner`/`osUser`, so the list must be filtered by the caller or a
 * non-member learns a restricted group's roster and a private group's very
 * existence (which "a private group is invisible even to an admin" forbids).
 *
 * A row is kept iff the viewer may SEE it (`canSeeGroup`) OR ADMINISTER it
 * (`canAdministerGroup`). Both are member-only for restricted groups, so an
 * admin sees exactly the groups they are a member of plus public ones; a
 * restricted group they do not belong to, and any foreign private group, stay
 * hidden from them like from anyone else.
 *
 * Row-level only (which groups), never field-level: a group the viewer can SEE
 * but is not a member of is public, whose `members` are already empty; a
 * restricted/private group only survives the filter for a member, who may
 * read its members. So there is nothing left to trim.
 *
 * A null viewer (no account) sees public groups only. Mono-tenant (only a public
 * Main exists) → everyone keeps Main, unchanged.
 */
export function listableGroups(groups: readonly Group[], viewer: Viewer | null): Group[] {
  return groups.filter((g) => canSeeGroup(g, viewer) || canAdministerGroup(g, viewer));
}

/**
 * May `viewer` see the SESSION identified by `sessionId`? The HTTP-route mirror
 * of the WS `mayDriveSession` and `GET /live`'s `visible()` — the same group
 * boundary, reused by the routes that return a single session's content or
 * metadata (`/diff`, `/recover`, `/sessions`), so agent-by-session-key and
 * browser-by-account resolve identically. Keyed on the channel registry, which
 * is the authority on where a session lives (invariant 1); the request only ever
 * names the id/path asked about, never its own group.
 *
 *  - no `sessionId`, or a session with no channel row, or a channel with no group
 *    → commons / legacy, visible to everyone (today's behaviour);
 *  - a channel whose group resolves → visible iff `canSeeGroup` (an admin is NOT
 *    exempt — a restricted group's agents run as a member, not the admin);
 *  - a channel whose group id does NOT resolve → HIDDEN (fail-closed), the twin
 *    of `visibleChannels` and `canResumeAs`.
 */
export function canSeeSession(
  sessionId: string | null | undefined,
  channels: readonly Channel[],
  groups: readonly Group[],
  viewer: Viewer | null,
): boolean {
  // The box first: a boxed viewer sees its own session and nothing else, not
  // even a group-less one. An empty id resolves to nothing, so it is refused.
  if (viewer?.onlySession) return !!sessionId && sessionId === viewer.onlySession;
  if (!sessionId) return true; // no id to resolve → legacy / commons
  const gid = channels.find((c) => c.sessionId === sessionId)?.group ?? null;
  if (!gid) return true; // commons / group-less
  const g = groups.find((x) => x.id === gid);
  if (!g) return false; // dangling group → fail closed
  return canSeeGroup(g, viewer);
}

/**
 * Why `name` may not leave `g`: it is the LAST member of a restricted group.
 *
 * Every question about a restricted group — see it, list it, administer it,
 * delete it — is member-only, and an admin has no override (operator decision
 * 2026-11-03). A restricted group with an empty roster is therefore invisible to
 * everyone, admin included, cannot be deleted, and hides its agents — and no
 * route can repair it, only a hand edit of the groups file. So the roster may
 * never be emptied: the way out for the last member is deleting the group.
 */
export function lastMemberRefusal(g: Group, name: string): string | null {
  if (!isRoster(g)) return null;
  if (!g.members.includes(name) || g.members.some((m) => m !== name)) return null;
  return `"${name}" is the last member of "${g.name}" — delete the group instead`;
}

/**
 * Restricted groups found with NO member get `heir` back as their member (new
 * list), or null when there is nothing to repair. `null` too on an empty list:
 * empty may mean "could not read", and nothing is written over that
 * (invariant 6).
 *
 * Such rows exist: before `lastMemberRefusal`, closing the Telegram guest door
 * removed the instance's account — the human admin's own — from a group they
 * were the only member of. The bootstrap admin is the heir because it is the
 * account that was taken out, and the instance's owner: the alternative is a
 * group nobody can ever reach again.
 */
export function orphanedGroupsHeal(groups: readonly Group[], heir: string): Group[] | null {
  if (groups.length === 0) return null;
  let changed = false;
  const out = groups.map((g) => {
    if (!isRoster(g) || g.members.length > 0) return g;
    changed = true;
    return { ...g, members: [heir] };
  });
  return changed ? out : null;
}

/**
 * Who may change a group's membership. Refusals are explicit strings, never a
 * silent no-op. Only `restricted` groups have a mutable roster.
 */
export function membershipVerdict(
  actor: Viewer | null,
  g: Group,
  action: "invite" | "leave" | "remove",
  target: string,
): { ok: true } | { ok: false; error: string } {
  if (actor === null) return { ok: false, error: "not signed in" };
  if (isAgentViewer(actor)) return { ok: false, error: "an agent cannot change group membership" };
  if (!isRoster(g)) {
    return { ok: false, error: `membership of a ${g.nature} group cannot be changed` };
  }
  switch (action) {
    case "invite":
      return memberOf(g, actor.name) ? { ok: true } : { ok: false, error: "only a member can invite" };
    case "leave": {
      if (actor.name !== target) return { ok: false, error: "you can only remove yourself" };
      const last = lastMemberRefusal(g, target);
      return last ? { ok: false, error: last } : { ok: true };
    }
    case "remove": {
      // Mirrors `invite`: whoever may add a member may also remove one (a Private
      // group is run by its members). An admin has NO override: not a member,
      // no reach (operator decision 2026-11-03).
      if (!memberOf(g, actor.name)) return { ok: false, error: "only a member can remove a member" };
      const last = lastMemberRefusal(g, target);
      return last ? { ok: false, error: last } : { ok: true };
    }
  }
}

/**
 * The sealed private group a given account OWNS, or null. Pure, so the account
 * lifecycle hooks (Task 16) can be reasoned about with no server: one person maps
 * to exactly ONE private group (`owner === name`), which is what makes both the
 * invite-provision (idempotency check: already provisioned?) and the delete
 * cascade (which group to tear down?) a single lookup rather than a scan repeated
 * at two call sites. Keyed on `owner`, never on `members`: a private group's
 * roster can list the owner (the brief) or omit them (`memberOf` treats the owner
 * as a member either way) — only the owner is the durable identity.
 */
export function privateGroupFor(accountName: string, groups: readonly Group[]): Group | null {
  return groups.find((g) => g.nature === "private" && g.owner === accountName) ?? null;
}

/**
 * A fresh sealed private group for a person (Task 16's invite-provision). The
 * owner is also listed as the sole member (the brief's exact shape
 * `{nature:"private", owner:name, members:[name]}`), which is redundant with
 * `memberOf` but unambiguous on disk. `osUser` is left null here — the server
 * sets it via `osUserFor` (osusers.ts) before persisting, exactly as
 * `migProvisionPrivateGroup` does; keeping this pure avoids a groups↔osusers
 * import cycle (osusers already imports groups).
 */
export function newPrivateGroup(accountName: string, id: string, now: number): Group {
  return {
    id,
    name: accountName,
    nature: "private",
    members: [accountName],
    owner: accountName,
    osUser: null,
    createdAt: now,
  };
}

/** An account dropped from a members list (new array, order preserved). */
export function membersWithout(members: readonly string[], accountName: string): string[] {
  return members.filter((m) => m !== accountName);
}

/**
 * The group-list change when an account is DELETED (pure — Task 16's cascade).
 *
 * Two different things happen to the two kinds of group the person touched, and
 * the distinction is the whole point:
 *  - their SEALED PRIVATE group (`owner === name`) is TORN DOWN — returned as
 *    `torndown` so the caller can `teardownGroupUser` it (OS user, HOME, agents)
 *    and its row is removed from the list;
 *  - every RESTRICTED group they were a member of SURVIVES; the person is merely
 *    dropped from its `members` (never tear down a shared group because one
 *    member left — the brief).
 *
 * Returns `{ torndown, groups }`: the group to tear down (or null — mono-tenant,
 * or a person with no private group yet), and the remaining list to persist.
 */
export function accountDeleteGroups(
  accountName: string,
  groups: readonly Group[],
  heir?: string,
): { torndown: Group | null; groups: Group[] } {
  const torndown = privateGroupFor(accountName, groups);
  const remaining = groups
    .filter((g) => !(torndown && g.id === torndown.id))
    .map((g) => {
      if (!g.members.includes(accountName)) return g;
      const members = membersWithout(g.members, accountName);
      // The deleted person was its last member: hand the group to `heir` (the
      // admin deleting them) rather than leave a roster no one can ever reach
      // (lastMemberRefusal).
      if (members.length === 0 && isRoster(g) && heir) return { ...g, members: [heir] };
      return { ...g, members };
    });
  return { torndown, groups: remaining };
}

/**
 * The channels a viewer may see:
 * - a channel with NO group is kept: it is commons, visible to everyone;
 * - a channel whose group resolves to a known group is kept iff the viewer may
 *   see that group (`canSeeGroup`);
 * - a channel whose group id resolves to NO known group is HIDDEN (fail-closed).
 *   A dangling or lost group row (e.g. a deleted or corrupt restricted group)
 *   must never flip its channels to visible-to-everyone: confidentiality comes
 *   first, so when in doubt the safe direction is to hide, not reveal.
 */
export function visibleChannels(
  channels: readonly Channel[],
  groups: readonly Group[],
  viewer: Viewer | null,
): Channel[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const box = viewerBox(viewer);
  return channels.filter((c) => {
    if (box) return c.sessionId === box;
    if (!c.group) return true;
    const g = byId.get(c.group);
    if (!g) {
      // Fail closed: a dangling group id must never flip a channel to visible.
      console.warn(`groups: channel ${c.sessionId} references unknown group ${c.group}; hiding it`);
      return false;
    }
    return canSeeGroup(g, viewer);
  });
}

/**
 * The group a caller spawns a NEW agent into, derived from identity alone.
 *
 * A client never names its own group (it would just claim someone else's), so
 * this takes only the viewer and the server's group list. The rule:
 * - a member of exactly ONE non-public group → that group (their own);
 * - anyone else (no group, or several — which is ambiguous) → the commons.
 *
 * Falling back to the COMMONS on ambiguity is the safe direction: it never puts
 * an agent into a group the caller might not have meant, and never under another
 * group's OS user. Explicit cross-group selection is a later task; until then an
 * agent is born either in its caller's one group or in the shared commons.
 *
 * Returns null only when there is no group at all to resolve to (no `main`, no
 * public group) — the caller then treats it as the group-less commons.
 */
export function spawnGroupFor(viewer: Viewer | null, groups: readonly Group[]): Group | null {
  const commons = groups.find((g) => g.id === MAIN_GROUP_ID) ?? groups.find((g) => g.nature === "public") ?? null;
  if (!viewer) return commons;
  // An EXTERNAL group is never anyone's HOME group: it holds the conversations
  // of strangers, and an agent of its own would be an operator's agent sitting
  // inside the strangers' wall — with no isolation unit to run as, since that
  // group has no user of its own (`unitFor`). A member of one who belongs to no
  // other group therefore spawns in the commons, as they did before it existed.
  const own = groups.filter((g) => g.nature !== "public" && g.nature !== "external" && viewerInGroup(g, viewer));
  return own.length === 1 ? own[0] : commons;
}

/**
 * The external group a NEW, non-door spawn asked to be born into, when the
 * caller may put an agent there — or null, and the spawn resolves as before.
 *
 * Same visibility rule as any requested group (`canSeeGroup`: a member, or a
 * peer invited into it), so nobody plants an agent among strangers they cannot
 * see. What changes is only that such a spawn now gets a conversation of its
 * own (`agentConversationName`) instead of being moved, without a word, into
 * the creator's own group: an external group used to be "not a target" for
 * anything but its door, because a spawn without a conversation has nothing to
 * run as there (`unitFor`).
 */
export function externalSpawnGroup(
  viewer: Viewer | null,
  groups: readonly Group[],
  requestedGroupId: string | null,
): Group | null {
  if (!requestedGroupId) return null;
  const g = groups.find((x) => x.id === requestedGroupId);
  return g && g.nature === "external" && canSeeGroup(g, viewer) ? g : null;
}

/**
 * The group a NEW agent is born into when the caller MAY name a target.
 *
 * Three sources, in order:
 * - An explicit `requestedGroupId`, honoured only when the caller can see it
 *   (`canSeeGroup`: public, or they are a member) — so a caller can place an
 *   agent in a group they belong to, never plant one in a group they do not.
 * - The LAUNCHER's group (`parentGroupId`), when the spawn came from another
 *   agent: a child joins the group of the agent that launched it rather than the
 *   admin viewer's own. This takes NO `canSeeGroup` check because it is proven
 *   from server state (the parent channel's `group`, set at its spawn and keyed
 *   to the unforgeable session key), not from client input — and the launcher
 *   already runs in that isolation domain, so a child joining it is no
 *   escalation. A dangling id (no such group) is ignored, not honoured.
 * - Otherwise `spawnGroupFor` — the caller's own single group, else the commons.
 */
export function spawnGroupForRequest(
  viewer: Viewer | null,
  groups: readonly Group[],
  requestedGroupId: string | null,
  parentGroupId?: string | null,
  /**
   * This spawn carries a CONVERSATION of its own: the door admitting a guest
   * (`guestSpawnPlan`, proven by the bridge's own secret), or an agent spawned
   * into an external group by someone who can see it (`externalSpawnGroup`,
   * which mints it one). Only such a spawn may land in an EXTERNAL group: that
   * group holds conversations, and a conversation is the only thing in it that
   * has an isolation unit to run as. Absent, an external group is not a target.
   */
  guest?: boolean,
): Group | null {
  if (requestedGroupId) {
    const g = groups.find((x) => x.id === requestedGroupId);
    if (g && canSeeGroup(g, viewer) && (guest || g.nature !== "external")) return g;
  }
  if (parentGroupId) {
    const g = groups.find((x) => x.id === parentGroupId);
    // A guest's agent cannot spawn at all (it is boxed), so a parent group is
    // never an external one in practice; refused here regardless, because
    // "never" is what the next feature would quietly break.
    if (g && g.nature !== "external") return g;
  }
  return spawnGroupFor(viewer, groups);
}

/**
 * May this viewer RESUME an agent that was born into `storedGroupId`?
 *
 * This is the people-boundary check on the resume path, and it is a SECURITY
 * gate, not cosmetics: the stored group drives a privilege drop to that group's
 * OS user (`osUserFor` → `setpriv`), so resuming a group's agent is exactly
 * driving a process AS that group. Without this check a member could plant a row
 * `{sessionId:"Z", group:"comex"}` (a transcript id they can read) and then
 * `start {resume:"Z"}` to come up under comex's Unix user — a privilege
 * escalation across the people wall.
 *
 * - No stored group (null) → the commons / group-less agent: always allowed,
 *   today's behaviour, no drop happens.
 * - A stored group that resolves to a known group → allowed iff `canSeeGroup`
 *   (a public group is seen by everyone; a private/restricted one only by a
 *   member — an admin is NOT exempt).
 * - A stored group id that resolves to NO known group → REFUSED (fail-closed,
 *   the twin of `visibleChannels`): an unverifiable claim is never honoured, and
 *   must never silently fall back to the commons user (that would still resume
 *   someone else's transcript).
 */
export function canResumeAs(
  storedGroupId: string | null | undefined,
  groups: readonly Group[],
  viewer: Viewer | null,
): boolean {
  if (!storedGroupId) return true;
  const g = groups.find((x) => x.id === storedGroupId) ?? null;
  if (!g) return false; // dangling group: cannot verify → fail closed
  return canSeeGroup(g, viewer);
}

/**
 * May an already-established session be RESTARTED into `storedGroupId`?
 *
 * A restart respawns a session that is ALREADY running as its group's user: the
 * people-boundary was enforced when it first spawned/resumed (`canResumeAs`), and
 * no human principal drives a restart — it is the session itself (the `restart`
 * message), the agent's own `/reload` (session-key scoped), or an admin's
 * `/restart-all`. So this deliberately does NOT re-check membership: an admin who
 * cannot SEE a private group must still be able to `/restart-all` its agents, and
 * the agent reloading itself carries no viewer. canResumeAs keyed on the
 * triggerer would wrongly refuse both.
 *
 * What it DOES guard is the one new risk a restart adds: a stored group that no
 * longer RESOLVES. `resolveSpawnIsolation` would then derive a null user and
 * respawn the private agent as the server's own (commons/root) user — a silent
 * privilege DOWNGRADE that keeps the foreign transcript running. Same fail-closed
 * direction as `visibleChannels` and `canResumeAs`: refuse rather than drop out of
 * the isolation wall.
 */
export function canRestartInto(storedGroupId: string | null | undefined, groups: readonly Group[]): boolean {
  if (!storedGroupId) return true;
  return groups.some((g) => g.id === storedGroupId);
}

/** An account as a Viewer (null passes through). */
export function viewerFor(
  account: {
    name: string;
    role: Role;
    agent?: { group: string | null; sessionId?: string; guest?: string | null };
  } | null,
): Viewer | null {
  if (!account) return null;
  if (!account.agent) return { name: account.name, role: account.role };
  const v: Viewer = { name: account.name, role: account.role, agentGroup: account.agent.group };
  // A guest's agent is boxed to its own session. Derived here, from the
  // principal the session key resolved to, so EVERY caller of `viewerFor` gets
  // the box without having to know it exists.
  if (account.agent.guest && account.agent.sessionId) v.onlySession = account.agent.sessionId;
  return v;
}

/**
 * The ids of every group a viewer is a MEMBER of (the owner of a private group
 * counts, per `memberOf`). This is the set a secret resolution reads against:
 * a member resolves their own groups' secrets, plus any shared with them, plus
 * the commons. A null viewer (a deleted account / no session) is a member of
 * nothing — only the commons remains, which is the fail-safe direction.
 */
export function memberGroupIds(groups: readonly Group[], viewer: Viewer | null): Set<string> {
  const out = new Set<string>();
  if (!viewer) return out;
  for (const g of groups) if (viewerInGroup(g, viewer)) out.add(g.id);
  return out;
}

/**
 * The group ids whose secrets a viewer sees in that group's OWN section: the
 * groups they are a member of, PLUS every PUBLIC non-Main group. A public group
 * is visible to everyone (operator decision 2026-11-03: "public = commun"), so
 * its secrets must be too — otherwise a secret added to a public group was
 * invisible to all, author included, because a public group has no members and
 * `memberGroupIds` never contains it. Main is deliberately EXCLUDED: it is the
 * commons, surfaced as its own `main` source, not a per-group "own" section.
 *
 * This is the READ counterpart of `canWriteSecretGroup` — it makes the GET
 * visibility consistent with the panel's group selector (`listableGroups`) and
 * the write path. Editability still goes through `canWriteSecretGroup`: a
 * non-admin seeing a public group's secret cannot overwrite it.
 */
export function secretOwnGroupIds(groups: readonly Group[], viewer: Viewer | null): Set<string> {
  const out = memberGroupIds(groups, viewer);
  for (const g of groups) if (g.nature === "public" && g.id !== MAIN_GROUP_ID) out.add(g.id);
  return out;
}

/**
 * The authoring groups a VIEWER may read ledger rows of (the group-scoped ones;
 * public rows are added by the caller regardless). It is the groups they belong
 * to, PLUS their commons home (`spawnGroupFor` — Main when they have no single
 * own group), so a commons operator still sees the commons' own rows while a
 * restricted-group member does NOT see Main-private ones. PLUS every public
 * group bar the commons, which no one can be a member of and which everyone can
 * already see (`canSeeGroup`) — the rule `secretOwnGroupIds` applies to secrets.
 * There is still no super-view: a restricted group stays closed to an admin who
 * does not belong to it. Mono-tenant (no groups, or a null viewer) collapses to `{main}`,
 * which — since every row's authoring group normalises to Main there — keeps the
 * whole table visible, today's behaviour.
 */
export function ledgerGroupsFor(groups: readonly Group[], viewer: Viewer | null): Set<string> {
  // A boxed viewer (a guest's agent) is in NO ledger scope: it neither reads a
  // row nor writes one. Checked before the commons fallback below, which would
  // otherwise hand a stranger's agent Main's rows — operational notes a sibling
  // agent wrote, which is content and not just a status.
  if (viewer?.onlySession) return new Set<string>();
  const out = memberGroupIds(groups, viewer);
  // An EXTERNAL group is in no ledger scope at all, for ANYONE (design
  // decision 9). The ledger is how sibling agents stop re-surfacing work the
  // others resolved, and an external group holds no siblings: it holds the
  // conversations of strangers, sealed from one another. A row authored there
  // would be a stranger's words pushed to the whole instance, and a row read
  // there would be the instance's operational notes pushed to a stranger —
  // the box (invariant 86) already stops the second for an AGENT; this stops
  // both, for every viewer, so nothing can grow a path back in.
  for (const g of groups) if (g.nature === "external") out.delete(g.id);
  const home = spawnGroupFor(viewer, groups);
  out.add(home ? home.id : MAIN_GROUP_ID);
  // A PUBLIC group has no membership to BE in: `memberOf` reads the `members`
  // array, and nothing fills it for a public group, so `memberGroupIds` can
  // never contain one. Its rows therefore reached NO human at all — while the
  // agents whose channel lives in it read them normally, which is the asymmetry
  // that made this look like "the ledger is off here". Measured on a migrated
  // instance: 61 rows authored by a public group, an empty viewer for the admin
  // who owns the cockpit. Not a new policy either — `secretOwnGroupIds` above
  // already reads a public group's secrets for exactly this reason, and a
  // credential is the more guarded of the two objects.
  // The COMMONS stays out: it also carries every row written before groups
  // existed (authoring group `null` normalises to Main), which a member of
  // another group must not inherit — that call belongs to `spawnGroupFor`'s home
  // above, and reversing it is a separate decision.
  // Human only: an agent-backed viewer is scoped to its channel's group
  // (`viewerInGroup` keys on `agentGroup`), and widening that would hand an
  // agent rows its own session never authored.
  if (viewer && viewer.agentGroup === undefined)
    for (const g of groups) if (g.nature === "public" && g.id !== MAIN_GROUP_ID) out.add(g.id);
  return out;
}

/**
 * May this viewer WRITE (create/update/delete/share/bind) a secret that belongs
 * to group `g`? A secret is a credential, so writing it is a privileged act:
 * - a PRIVATE group's secret → its OWNER only (a private group is one person's);
 * - a RESTRICTED group's secret → a MEMBER of that group, and nobody else: its
 *   members co-own its vault (Task 11), and an admin is NOT special inside a
 *   restricted group they do not belong to (operator decision 2026-11-03 — an
 *   admin is treated like a non-member there, for secrets as for everything);
 * - a PUBLIC group's secret (the Main commons included) → an ADMIN, or a member
 *   of it (a public group normally has none, so this reduces to admin-only).
 *
 * An AGENT writes its own group only (`viewerInGroup`); the vault route never
 * even asks this for an agent — `secretWriteDecision` derives the agent's own
 * group from its session key and authorizes on that. A null group (unresolvable) or a
 * null viewer fails closed: never write a secret into a group we cannot verify.
 */
export function canWriteSecretGroup(g: Group | null | undefined, viewer: Viewer | null): boolean {
  if (!g || !viewer) return false;
  if (isAgentViewer(viewer)) return viewerInGroup(g, viewer);
  if (g.nature === "private") return g.owner === viewer.name;
  if (isRoster(g)) return memberOf(g, viewer.name);
  return viewer.role === "admin" || memberOf(g, viewer.name);
}

const sameMembers = (a: readonly string[], b: readonly string[]): boolean => {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
};

/**
 * The server-side merge behind `PUT /groups` (pure, so the route is a thin
 * mapper and the SECURITY rule is unit-tested).
 *
 * The web client PUTs only COSMETIC fields (id, name, icon, collapsed, order) —
 * it never sends `members`/`nature`/`owner`. A naive `saveGroups(body)` would
 * therefore default those through `normalizeGroups` and silently turn a
 * restricted COMEX into an empty public group: a people-wall breach by omission.
 * So this MERGES onto the stored rows and treats the ACL fields as privileged:
 *
 * - cosmetic fields are always taken from the incoming row;
 * - `members`/`nature`/`owner` are changed ONLY when the caller is a MEMBER of that
 *   group (an admin is no exception) AND the field is present; anyone else attempting such a change is
 *   REFUSED (never a silent no-op, so the UI can say why);
 * - a brand-new id is accepted only as a PUBLIC cosmetic group — real
 *   private/restricted groups are minted by `POST /groups` (which provisions an
 *   OS user); a non-public new row is refused;
 * - a stored group the client OMITTED is preserved when it carries ACL meaning
 *   (`main`, any non-public group, or one with members): a cosmetic PUT must
 *   never DELETE a real group — that is `DELETE /groups`' job (with teardown).
 */
/**
 * Does `candidate` collide (trimmed, case-insensitive) with an existing group's
 * name? PRIVATE groups are EXCLUDED: they are auto-named after their account and
 * shown as "Personal" (one per viewer, invisible to each other), so they are not
 * part of the user-facing name space and must not block a normal name.
 * `excludeId` skips the group being renamed in place.
 */
export function groupNameConflict(candidate: string, groups: readonly Group[], excludeId?: string): boolean {
  const norm = candidate.trim().toLowerCase();
  if (!norm) return false;
  return groups.some(
    (g) => g.id !== excludeId && g.nature !== "private" && g.name.trim().toLowerCase() === norm,
  );
}

export function mergeGroupsPut(
  stored: readonly Group[],
  incoming: readonly unknown[],
  actor: string | null,
): { ok: true; groups: Group[] } | { ok: false; error: string } {
  const byId = new Map(stored.map((g) => [g.id, g]));
  const seen = new Set<string>();
  const out: Group[] = [];
  // Non-private groups renamed by this PUT, checked for a name clash once the
  // merged list is assembled (so a rename onto an existing name is refused).
  const renamed: Array<{ id: string; name: string }> = [];
  for (const raw of incoming) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const id =
      typeof row.id === "string" && row.id
        ? row.id
        : typeof row.id === "number" && Number.isFinite(row.id)
          ? String(row.id)
          : "";
    if (!id) continue;
    seen.add(id);
    const prev = byId.get(id);
    // `external` is deliberately NOT accepted here: a nature is chosen at
    // creation and never converted (see `Nature`), so a PUT that names it on an
    // existing row is either a mistake or an attempt to turn a restricted group
    // into a wall it cannot be — and the reverse would leave every live
    // conversation homed under a user the group no longer has.
    const wantsNature: Nature | undefined =
      row.nature === "private" || row.nature === "restricted" || row.nature === "public" ? row.nature : undefined;
    const wantsMembers = Array.isArray(row.members)
      ? (row.members.filter((m): m is string => typeof m === "string") as string[])
      : undefined;
    const wantsOwner = typeof row.owner === "string" ? row.owner : undefined;
    if (prev) {
      const natureChange = wantsNature !== undefined && wantsNature !== prev.nature;
      const membersChange = wantsMembers !== undefined && !sameMembers(wantsMembers, prev.members);
      const ownerChange = wantsOwner !== undefined && wantsOwner !== (prev.owner ?? undefined);
      // The Personal seal: a private group is immutable to everyone, admin
      // included — it goes away only with its account (DELETE /groups).
      if (prev.nature === "private" && (natureChange || membersChange || ownerChange)) {
        return { ok: false, error: "a personal group is sealed and cannot be changed" };
      }
      // Membership, not role: an admin has no reach over a restricted group.
      const isMember = actor !== null && memberOf(prev, actor);
      if ((natureChange || membersChange || ownerChange) && !isMember) {
        return { ok: false, error: "only a member can change a group's membership or nature" };
      }
      if (isRoster({ nature: wantsNature ?? prev.nature }) && (wantsMembers ?? prev.members).length === 0) {
        return { ok: false, error: `"${prev.name}" would have no member left — delete the group instead` };
      }
      // Display extras (icon/collapsed/order) travel on the row but aren't on
      // the Group type — carry them through a loose record, like normalizeGroups.
      const cosmetic: Record<string, unknown> = {};
      if (typeof row.name === "string") {
        cosmetic.name = row.name;
        if (prev.nature !== "private" && row.name.trim().toLowerCase() !== prev.name.trim().toLowerCase())
          renamed.push({ id, name: row.name });
      }
      if ("icon" in row) cosmetic.icon = row.icon;
      if ("collapsed" in row) cosmetic.collapsed = row.collapsed;
      if ("order" in row) cosmetic.order = row.order;
      const acl: Partial<Group> = isMember
        ? {
            ...(wantsNature !== undefined ? { nature: wantsNature } : {}),
            ...(wantsMembers !== undefined ? { members: wantsMembers } : {}),
            ...(wantsOwner !== undefined ? { owner: wantsOwner } : {}),
          }
        : {};
      out.push({ ...prev, ...cosmetic, ...acl } as unknown as Group);
    } else {
      if (wantsNature === "private" || wantsNature === "restricted") {
        return { ok: false, error: "create a private or restricted group from the group panel" };
      }
      const extras: Record<string, unknown> = {};
      if ("icon" in row) extras.icon = row.icon;
      if ("collapsed" in row) extras.collapsed = row.collapsed;
      out.push({
        id,
        name: typeof row.name === "string" ? row.name : "",
        nature: "public",
        members: [],
        osUser: null,
        createdAt: typeof row.createdAt === "number" ? row.createdAt : 0,
        ...extras,
      } as unknown as Group);
    }
  }
  for (const g of stored) {
    if (seen.has(g.id)) continue;
    if (g.id === MAIN_GROUP_ID || g.nature !== "public" || g.members.length > 0) out.push(g);
  }
  // A rename must not land on a name another (non-private) group already uses.
  for (const r of renamed) {
    if (groupNameConflict(r.name, out, r.id))
      return { ok: false, error: `a group named "${r.name.trim()}" already exists` };
  }
  return { ok: true, groups: out };
}

/**
 * `PUT /groups`' whole decision as a transport-free `{status, body, groups?}`
 * (the twin of `createGroupFlow`), so the route is a thin mapper and every guard
 * is unit-tested with no server.
 *
 * Guard order, each load-bearing:
 * - `fromBrowser` FIRST (403): writing the group list is a cockpit act — an
 *   agent (or any non-browser caller) would otherwise edit membership/nature by
 *   `curl` (T2/T6 carry, same spirit as `POST /groups`).
 * - instance (409): the stale-tab guard, kept.
 * - the ACL merge (`mergeGroupsPut`): a non-member membership/nature change → 403.
 */
export function groupsPutFlow(input: {
  fromBrowser: boolean;
  instanceOk: boolean;
  actor: string | null;
  stored: readonly Group[];
  incoming: readonly unknown[];
}): { status: number; body: Record<string, unknown>; groups?: Group[] } {
  if (!input.fromBrowser) return { status: 403, body: { error: "group management is done from the web UI only" } };
  if (!input.instanceOk) return { status: 409, body: { error: "instance-mismatch" } };
  const r = mergeGroupsPut(input.stored, input.incoming, input.actor);
  if (!r.ok) return { status: 403, body: { error: r.error } };
  return { status: 200, body: { ok: true }, groups: r.groups };
}

/**
 * Why an agent may NOT be moved from group `fromId` to `toId`, or null when it
 * may — the multi-tenant rule behind `PUT /channels` (mono-tenant groups are
 * cosmetic and never reach it). A group's NATURE decides the OS user an agent
 * runs as (`osUserFor`): every public group, Main included, is the commons user;
 * a Private or Personal group has its own. So a move between two groups of the
 * commons changes nothing about the running process and is allowed, while one
 * into or out of a walled group would put the agent on the wrong side of the
 * wall — its process, home and transcripts belong to the user it was born as —
 * and is refused. A target the caller cannot see, or that no longer exists, is
 * refused too: a move never plants an agent where its mover could not spawn one.
 * Group-less (`null`) is the commons. Twin of `groupMoveRefusal` in
 * `public/group-nav.js`, which says the same thing at the drop.
 */
export function groupMoveRefusal(
  fromId: string | null | undefined,
  toId: string | null | undefined,
  groups: readonly Group[],
  viewer: Viewer | null,
): string | null {
  const norm = (id: string | null | undefined): string => (id == null || id === "" ? MAIN_GROUP_ID : String(id));
  const f = norm(fromId);
  const t = norm(toId);
  if (f === t) return null;
  const commons: Group = { id: MAIN_GROUP_ID, name: "Main", nature: "public", members: [], createdAt: 0 } as Group;
  const find = (id: string): Group | null => groups.find((g) => g.id === id) ?? (id === MAIN_GROUP_ID ? commons : null);
  const from = find(f);
  const to = find(t);
  if (!to) return "that group no longer exists";
  if (!canSeeGroup(to, viewer)) return "you are not a member of that group";
  if (!from) return "this agent's group no longer exists";
  if (from.nature !== "public") return "an agent cannot leave a private or Personal group: it runs as that group's own system user";
  if (to.nature !== "public") return "an agent cannot be moved into a private or Personal group: it is walled off with its own system user";
  return null;
}
