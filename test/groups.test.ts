import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canSeeGroup,
  canAdministerGroup,
  membershipVerdict,
  visibleGroupIds,
  memberOf,
  MAIN_GROUP_ID,
  visibleChannels,
  viewerFor,
  canResumeAs,
  canRestartInto,
  privateGroupFor,
  newPrivateGroup,
  membersWithout,
  accountDeleteGroups,
  lastMemberRefusal,
  orphanedGroupsHeal,
  mergeGroupsPut,
  groupNameConflict,
  secretOwnGroupIds,
  viewerInGroup,
  viewerBox,
  canSeeSession,
  canWriteSecretGroup,
  ledgerGroupsFor,
  memberGroupIds,
  type Group,
} from "../src/groups.js";

test("public group is visible and drivable by everyone, incl. a non-member", () => {
  const g: Group = { id: "x", name: "X", nature: "public", members: [], createdAt: 0 };
  assert.equal(canSeeGroup(g, { name: "zoe", role: "member" }), true);
  assert.equal(canSeeGroup(g, null), true);
});
test("restricted group is visible only to its members", () => {
  const g: Group = { id: "comex", name: "COMEX", nature: "restricted", members: ["ada"], createdAt: 0 };
  assert.equal(canSeeGroup(g, { name: "ada", role: "member" }), true);
  assert.equal(canSeeGroup(g, { name: "zoe", role: "member" }), false);
  assert.equal(canSeeGroup(g, { name: "zoe", role: "admin" }), false);
  assert.equal(canSeeGroup(g, null), false);
});
test("private group is sealed even to an admin", () => {
  const g: Group = { id: "p", name: "Ada", nature: "private", members: ["ada"], owner: "ada", createdAt: 0 };
  assert.equal(canSeeGroup(g, { name: "root", role: "admin" }), false);
  assert.equal(canAdministerGroup(g, { name: "root", role: "admin" }), false);
  assert.equal(canAdministerGroup(g, { name: "ada", role: "member" }), false);
});
test("private owner counts as a member even if absent from members", () => {
  const g: Group = { id: "p", name: "Ada", nature: "private", members: [], owner: "ada", createdAt: 0 };
  assert.equal(memberOf(g, "ada"), true);
  assert.equal(canSeeGroup(g, { name: "ada", role: "member" }), true);
});
test("admin has NO reach over a restricted group it is not in; a member does", () => {
  const g: Group = { id: "rh", name: "RH", nature: "restricted", members: ["ada"], createdAt: 0 };
  const admin = { name: "root", role: "admin" as const };
  assert.equal(canAdministerGroup(g, admin), false);
  assert.equal(canSeeGroup(g, admin), false);
  assert.equal(canAdministerGroup(g, { name: "ada", role: "member" }), true);
  assert.equal(canAdministerGroup(g, { name: "ada", role: "admin" }), true);
  assert.equal(canAdministerGroup(g, null), false);
});
test("visibleGroupIds filters by visibility", () => {
  const gs: Group[] = [
    { id: MAIN_GROUP_ID, name: "Main", nature: "public", members: [], createdAt: 0 },
    { id: "a", name: "A", nature: "restricted", members: ["ada"], createdAt: 0 },
    { id: "b", name: "B", nature: "restricted", members: ["leo"], createdAt: 0 },
  ];
  assert.deepEqual([...visibleGroupIds(gs, { name: "ada", role: "member" })].sort(), ["a", "main"]);
  assert.deepEqual([...visibleGroupIds(gs, null)], ["main"]);
});
test("membershipVerdict: any member invites, self leaves, only a member removes", () => {
  const g: Group = { id: "t", name: "T", nature: "restricted", members: ["ada", "leo"], createdAt: 0 };
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, g, "invite", "zoe").ok, true);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, g, "leave", "ada").ok, true);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, g, "leave", "leo").ok, false);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, g, "remove", "leo").ok, true);
  assert.equal(membershipVerdict({ name: "zoe", role: "member" }, g, "remove", "ada").ok, false);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, { ...g, nature: "private" }, "remove", "leo").ok, false);
  assert.equal(membershipVerdict({ name: "root", role: "admin" }, g, "remove", "leo").ok, false);
  assert.equal(membershipVerdict({ name: "zoe", role: "member" }, g, "invite", "x").ok, false);
  assert.equal(membershipVerdict(null, g, "invite", "x").ok, false);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, { ...g, nature: "private" }, "invite", "z").ok, false);
  assert.equal(membershipVerdict({ name: "root", role: "admin" }, { ...g, nature: "public" }, "remove", "leo").ok, false);
});

// ── Task 16: account lifecycle (invite → provision, delete → cascade) ──────────

test("newPrivateGroup: one sealed group, owner is sole member (the brief's shape)", () => {
  const g = newPrivateGroup("ada", "g1", 42);
  assert.equal(g.nature, "private");
  assert.equal(g.owner, "ada");
  assert.deepEqual(g.members, ["ada"]);
  assert.equal(g.id, "g1");
  assert.equal(g.createdAt, 42);
  assert.equal(g.osUser, null); // the server sets it via groupOsUser before persist
});

test("privateGroupFor: finds the account's private group by owner, idempotency guard", () => {
  const groups: Group[] = [
    { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
    { id: "comex", name: "COMEX", nature: "restricted", members: ["ada"], createdAt: 0 },
    newPrivateGroup("ada", "ada-priv", 1),
  ];
  assert.equal(privateGroupFor("ada", groups)?.id, "ada-priv");
  // A new person has no private group yet → redeeming provisions exactly one.
  assert.equal(privateGroupFor("zoe", groups), null);
  // Owner, not membership: a private row listing the owner only in `members`
  // (not as owner) is NOT theirs — owner is the durable identity.
  const quirky: Group = { id: "q", name: "Q", nature: "private", members: ["leo"], owner: "x", createdAt: 0 };
  assert.equal(privateGroupFor("leo", [quirky]), null);
});

test("membersWithout: drops the account, preserves order, leaves others untouched", () => {
  assert.deepEqual(membersWithout(["ada", "leo", "zoe"], "leo"), ["ada", "zoe"]);
  assert.deepEqual(membersWithout(["ada"], "zoe"), ["ada"]);
});

test("accountDeleteGroups: tears down ONLY the private group, drops restricted memberships", () => {
  const groups: Group[] = [
    { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
    { id: "comex", name: "COMEX", nature: "restricted", members: ["ada", "leo"], createdAt: 0 },
    { id: "rh", name: "RH", nature: "restricted", members: ["leo"], createdAt: 0 },
    newPrivateGroup("ada", "ada-priv", 1),
  ];
  const r = accountDeleteGroups("ada", groups);
  // The private group is the one torn down…
  assert.equal(r.torndown?.id, "ada-priv");
  // …and its row is gone from the remaining list.
  assert.equal(r.groups.some((g) => g.id === "ada-priv"), false);
  // COMEX SURVIVES — ada is merely dropped from its members (leo stays).
  const comex = r.groups.find((g) => g.id === "comex")!;
  assert.deepEqual(comex.members, ["leo"]);
  // RH never had ada → untouched; main untouched.
  assert.deepEqual(r.groups.find((g) => g.id === "rh")!.members, ["leo"]);
  assert.ok(r.groups.some((g) => g.id === "main"));
  // No group is torn down just because a member left (only the private one).
  assert.equal(r.groups.filter((g) => g.nature === "restricted").length, 2);
});

test("delete→re-invite: removing the private-group ROW first means a re-invite mints a FRESH group, never reusing the old id/HOME", () => {
  // The delete handler now removes the row BEFORE the teardown await, so even if
  // the teardown crashed the row is gone. Re-inviting the SAME name must then mint
  // a fresh private group (new id → new sk-<id> → new HOME), never match+reuse a
  // lingering owner-matched row (the data-reuse leak this ordering closes).
  const before: Group[] = [
    { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
    newPrivateGroup("ada", "ada-priv-OLD", 1),
  ];
  // Step 1 — delete ada: the row is removed from the list that gets persisted.
  const afterDelete = accountDeleteGroups("ada", before).groups;
  assert.equal(privateGroupFor("ada", afterDelete), null, "the private row is gone before any teardown await");
  // Step 2 — re-invite ada: no existing private group → a fresh one, new id.
  const reinvited = privateGroupFor("ada", afterDelete) ?? newPrivateGroup("ada", "ada-priv-NEW", 2);
  assert.notEqual(reinvited.id, "ada-priv-OLD", "a re-invite never reuses the deleted person's group id (→ new sk-<id>/HOME)");

  // Contrast — the OLD buggy ordering (row still present at re-invite time) would
  // have matched the lingering row by owner and REUSED it (the leak).
  const stillPresent = privateGroupFor("ada", before);
  assert.equal(stillPresent?.id, "ada-priv-OLD", "owner match would reuse the old row if it were not removed first");
});

test("accountDeleteGroups: a person with no private group tears nothing down", () => {
  const groups: Group[] = [
    { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
    { id: "comex", name: "COMEX", nature: "restricted", members: ["ada"], createdAt: 0 },
  ];
  const r = accountDeleteGroups("ada", groups);
  assert.equal(r.torndown, null);
  assert.deepEqual(r.groups.find((g) => g.id === "comex")!.members, []); // still dropped
  assert.equal(r.groups.length, 2); // nothing removed
});

const ch = (sessionId: string, group?: string | null) =>
  ({ sessionId, cwd: "/x", group }) as unknown as import("../src/channels.js").Channel;
const gs: Group[] = [
  { id: "pub", name: "Pub", nature: "public", members: [], createdAt: 0 },
  { id: "r", name: "R", nature: "restricted", members: ["ann"], createdAt: 0 },
];

test("visibleChannels keeps public, own-group and group-less channels, and drops an unresolved group (fail closed)", () => {
  const v = { name: "ann", role: "member" as const };
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (m: unknown) => void warned.push(String(m));
  try {
    const out = visibleChannels([ch("a", "pub"), ch("b", "r"), ch("c"), ch("d", null), ch("e", "ghost")], gs, v);
    assert.deepEqual(out.map((c) => c.sessionId), ["a", "b", "c", "d"]);
  } finally {
    console.warn = warn;
  }
  assert.equal(warned.length, 1);
  assert.match(warned[0], /ghost/);
  assert.match(warned[0], /\be\b/);
});

test("visibleChannels drops a restricted channel for a null viewer", () => {
  assert.deepEqual(visibleChannels([ch("b", "r")], gs, null).map((c) => c.sessionId), []);
});

test("visibleChannels drops a restricted channel for a non-member admin", () => {
  assert.deepEqual(visibleChannels([ch("b", "r")], gs, { name: "root", role: "admin" }).map((c) => c.sessionId), []);
});

test("groupNameConflict: case-insensitive, excludes private groups and the renamed group itself", () => {
  const groups: Group[] = [
    { id: "a", name: "Backend", nature: "restricted", members: ["ada"], createdAt: 0 },
    { id: "b", name: "Design", nature: "public", members: [], createdAt: 0 },
    { id: "p", name: "Backend", nature: "private", members: ["zoe"], owner: "zoe", createdAt: 0 },
  ];
  assert.equal(groupNameConflict("backend", groups), true); // matches "Backend" (restricted), case-insensitive
  assert.equal(groupNameConflict("  DESIGN ", groups), true); // trimmed + case-insensitive
  assert.equal(groupNameConflict("Sales", groups), false); // free
  assert.equal(groupNameConflict("Backend", groups, "a"), false); // excluding the group itself (a rename no-op)
  // A name equal only to a PRIVATE group's is NOT a conflict (private excluded).
  assert.equal(groupNameConflict("backend", [groups[2]]), false);
});

test("mergeGroupsPut: a rename onto an existing (non-private) group's name is refused", () => {
  const stored: Group[] = [
    { id: "a", name: "Backend", nature: "restricted", members: ["ada"], createdAt: 0 },
    { id: "b", name: "Design", nature: "restricted", members: ["ada"], createdAt: 0 },
  ];
  // Rename "Design" → "backend" (clashes with group a, case-insensitive) → refused.
  const bad = mergeGroupsPut(stored, [{ id: "b", name: "backend" }], "ada");
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.match(bad.error, /already exists/);
  // A distinct rename is fine.
  const good = mergeGroupsPut(stored, [{ id: "b", name: "Frontend" }], "ada");
  assert.equal(good.ok, true);
});

test("secretOwnGroupIds: member groups PLUS public non-Main groups (a public group's secrets are visible to all)", () => {
  const groups: Group[] = [
    { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
    { id: "pub", name: "Pub", nature: "public", members: [], createdAt: 0 },
    { id: "r", name: "R", nature: "restricted", members: ["ann"], createdAt: 0 },
    { id: "s", name: "S", nature: "restricted", members: ["zoe"], createdAt: 0 },
    { id: "p", name: "Ada", nature: "private", members: ["ada"], owner: "ada", createdAt: 0 },
  ];
  // A non-member, non-admin still sees the public group "pub" — the bug was a
  // secret added to a public group being invisible to everyone, author included.
  // Main is NOT in the set (it is surfaced as source "main", the commons).
  // A restricted group they are not in, and someone else's private group, stay out.
  assert.deepEqual([...secretOwnGroupIds(groups, { name: "ann", role: "member" })].sort(), ["pub", "r"]);
  // An admin is not special here either: membership + public only, never a
  // restricted group they do not belong to.
  assert.deepEqual([...secretOwnGroupIds(groups, { name: "root", role: "admin" })].sort(), ["pub"]);
  // A null viewer (no session) still sees public groups.
  assert.deepEqual([...secretOwnGroupIds(groups, null)].sort(), ["pub"]);
});

test("visibleChannels drops a restricted channel for a non-member", () => {
  const out = visibleChannels([ch("a", "pub"), ch("b", "r")], gs, { name: "zoe", role: "member" });
  assert.deepEqual(out.map((c) => c.sessionId), ["a"]);
});

test("viewerFor passes null through and round-trips an account", () => {
  assert.equal(viewerFor(null), null);
  assert.deepEqual(viewerFor({ name: "ann", role: "admin" }), { name: "ann", role: "admin" });
});

const resumeGroups: Group[] = [
  { id: "main", name: "main", nature: "public", members: [], createdAt: 0 },
  { id: "comex", name: "COMEX", nature: "restricted", members: ["ada"], createdAt: 0 },
];

test("canResumeAs: a group-less / null channel is always resumable (commons, no drop)", () => {
  assert.equal(canResumeAs(null, resumeGroups, { name: "zoe", role: "member" }), true);
  assert.equal(canResumeAs(undefined, resumeGroups, null), true);
});

test("canResumeAs: a public group is resumable by anyone", () => {
  assert.equal(canResumeAs("main", resumeGroups, { name: "zoe", role: "member" }), true);
  assert.equal(canResumeAs("main", resumeGroups, null), true);
});

test("canResumeAs: the privilege-escalation vector — a non-member cannot resume into a restricted group", () => {
  // zoe plants {sessionId, group:"comex"} and resumes it; without this gate she
  // would come up under comex's OS user driving comex's transcript.
  assert.equal(canResumeAs("comex", resumeGroups, { name: "zoe", role: "member" }), false);
  // An admin is NOT exempt (canSeeGroup rule).
  assert.equal(canResumeAs("comex", resumeGroups, { name: "root", role: "admin" }), false);
  // A real member resumes fine.
  assert.equal(canResumeAs("comex", resumeGroups, { name: "ada", role: "member" }), true);
});

test("canResumeAs: a dangling group id is refused (fail closed, never falls back to commons)", () => {
  assert.equal(canResumeAs("ghost", resumeGroups, { name: "ada", role: "member" }), false);
  assert.equal(canResumeAs("ghost", resumeGroups, { name: "root", role: "admin" }), false);
});

test("canRestartInto: resolution-only (no membership) — a restart re-derives the session's own user", () => {
  // No human principal drives a restart; the people-boundary was enforced at
  // spawn. So an admin's /restart-all and a member's self-restart both succeed
  // for a resolvable group, regardless of who triggered it.
  assert.equal(canRestartInto("comex", resumeGroups), true);
  assert.equal(canRestartInto("main", resumeGroups), true);
  assert.equal(canRestartInto(null, resumeGroups), true);
  // But a dangling group is refused: respawning would drop to the commons/root
  // user and keep the private transcript running — a silent downgrade.
  assert.equal(canRestartInto("ghost", resumeGroups), false);
});

test("mergeGroupsPut: a private group is sealed even against an admin", () => {
  const p: Group = { id: "p", name: "Ada", nature: "private", members: ["ada"], owner: "ada", createdAt: 0 };
  for (const patch of [{ members: ["intruder"] }, { nature: "public" }, { owner: "intruder" }]) {
    const r = mergeGroupsPut([p], [{ id: "p", ...patch }], "ada");
    assert.equal(r.ok, false);
  }
});

test("mergeGroupsPut: a member may change a restricted group's members", () => {
  const g: Group = { id: "r", name: "R", nature: "restricted", members: ["a"], createdAt: 0 };
  const r = mergeGroupsPut([g], [{ id: "r", members: ["a", "b"] }], "a");
  assert.equal(r.ok, true);
  assert.equal(mergeGroupsPut([g], [{ id: "r", members: ["a", "b"] }], "root").ok, false);
});

// ── spawnGroupForRequest ──────────────────────────────────────────────────────
import { spawnGroupFor, spawnGroupForRequest, externalSpawnGroup, isRoster } from "../src/groups.js";
import { readFileSync } from "node:fs";
{
  const mainG: Group = { id: MAIN_GROUP_ID, name: "Main", nature: "public", members: [], createdAt: 0 };
  const pub: Group = { id: "pub", name: "Pub", nature: "public", members: [], createdAt: 0 };
  const a: Group = { id: "a", name: "A", nature: "restricted", members: ["ada"], createdAt: 0 };
  const b: Group = { id: "b", name: "B", nature: "restricted", members: ["ada"], createdAt: 0 };
  const c: Group = { id: "c", name: "C", nature: "restricted", members: ["bob"], createdAt: 0 };
  const all = [mainG, pub, a, b, c];
  const ada = { name: "ada", role: "member" as const };
  const zoe = { name: "zoe", role: "member" as const };

  test("spawnGroupForRequest: a member of 2 groups requesting one gets THAT group, not commons", () => {
    assert.equal(spawnGroupFor(ada, all)?.id, MAIN_GROUP_ID);
    assert.equal(spawnGroupForRequest(ada, all, "b")?.id, "b");
  });
  test("spawnGroupForRequest: a requested public group is returned", () => {
    assert.equal(spawnGroupForRequest(zoe, all, "pub")?.id, "pub");
  });
  test("spawnGroupForRequest: a non-member's request for a foreign group falls back", () => {
    assert.equal(spawnGroupForRequest(ada, all, "c")?.id, spawnGroupFor(ada, all)?.id);
    assert.equal(spawnGroupForRequest(zoe, all, "a")?.id, MAIN_GROUP_ID);
    assert.equal(spawnGroupForRequest(zoe, all, "nope")?.id, MAIN_GROUP_ID);
  });
  test("spawnGroupForRequest: an explicit commons request beats the caller's Personal", () => {
    // The Main view's spawn: with no request, an account with exactly ONE private
    // group is filed there — which is why the client now names "main" outright.
    const personal: Group = { id: "p", name: "admin", nature: "private", members: ["admin"], createdAt: 0 };
    const admin = { name: "admin", role: "admin" as const };
    assert.equal(spawnGroupForRequest(admin, [mainG, personal], null)?.id, "p");
    assert.equal(spawnGroupForRequest(admin, [mainG, personal], MAIN_GROUP_ID)?.id, MAIN_GROUP_ID);
  });
  test("spawnGroupForRequest: no request equals spawnGroupFor", () => {
    assert.equal(spawnGroupForRequest(ada, all, null)?.id, spawnGroupFor(ada, all)?.id);
  });

  // ── parent-group inheritance ────────────────────────────────────────────────
  // A new agent launched BY another agent is born into its launcher's group, not
  // the admin viewer's own. The launcher's group is a server-stored fact (the
  // parent channel's `group`, derived from the unforgeable session key), so it is
  // honoured without a `canSeeGroup` check — the launcher already runs in that
  // isolation domain, so a child joining it is no escalation.
  test("spawnGroupForRequest: with no explicit request, the launcher's group is inherited over the viewer default", () => {
    // ada is a member of both a and b, so her own spawnGroupFor is ambiguous →
    // commons. A child she launches from group b must land in b, not commons.
    assert.equal(spawnGroupFor(ada, all)?.id, MAIN_GROUP_ID);
    assert.equal(spawnGroupForRequest(ada, all, null, "b")?.id, "b");
  });
  test("spawnGroupForRequest: an explicit visible request still beats the parent group", () => {
    assert.equal(spawnGroupForRequest(ada, all, "a", "b")?.id, "a");
  });
  test("spawnGroupForRequest: the parent group is proven from the launcher, not the viewer — no canSeeGroup gate", () => {
    // zoe is in no group and could not SEE group a, but the launcher runs in a:
    // the child inherits a. (In practice the agent viewer is the admin, who can
    // see everything; this pins that the authority is the launcher's membership.)
    assert.equal(spawnGroupForRequest(zoe, all, null, "a")?.id, "a");
  });
  test("spawnGroupForRequest: a dangling parent group falls back to the viewer default", () => {
    assert.equal(spawnGroupForRequest(ada, all, null, "nope")?.id, spawnGroupFor(ada, all)?.id);
  });
}

test("server start handler passes a !resumed-gated msg.group to resolveSpawnIsolation", () => {
  const src = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  // Two sources, in this order. A GUEST's group (open DMs, src/tg-guests.ts)
  // comes from the CONFIGURATION and therefore needs no `!resumed` gate of its
  // own — `guestSpawnPlan` already refuses a marker on a resume. The frame's
  // `msg.group` stays gated, which is what this test has always been about.
  assert.match(
    src,
    /const requestedGroupId =\s*guestGroupId \?\?\s*\(!resumed && typeof msg\.group === "string" && msg\.group\.trim\(\)/,
  );
  assert.match(src, /resolveSpawnIsolation\(\{[^}]*storedGroupId,\s*requestedGroupId,/);
});

test("server start handler derives parentGroupId from callerAgent (not msg.parent) and threads it to the isolation", () => {
  // The launcher's group must come from the unforgeable session key, never the
  // client-declared parent link — else a browser could plant a child in a group
  // it does not belong to. Both isolation call sites (early token pre-check and
  // the real resolution) receive it.
  const src = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(
    src,
    /const parentGroupId = callerAgent\s*\?\s*loadChannels\(\)\.find\(\(c\) => c\.sessionId === callerAgent\.id\)\?\.group \?\? null\s*:\s*null;/,
  );
  // Threaded into resolveSpawnIsolation at both call sites — now followed by
  // the CONVERSATION and the guest marker, since an external group isolates per
  // conversation and only the door's own spawn may land in one.
  assert.equal((src.match(/parentGroupId,\n\s*(\/\/[^\n]*\n\s*)*conversation:/g) ?? []).length, 2);
  assert.equal((src.match(/guest: !!spawnConv,/g) ?? []).length, 2);
});

// ── A restricted group can never be left with no member ─────────────────────
// Every question about a restricted group is member-only and an admin has no
// override, so an empty roster made a group no one could see, use or delete —
// repairable only by hand-editing the groups file.

const solo: Group = { id: "p", name: "Patients", nature: "restricted", members: ["admin"], createdAt: 0 };

test("lastMemberRefusal: only the last member of a restricted group is held back", () => {
  assert.match(lastMemberRefusal(solo, "admin") ?? "", /last member of "Patients"/);
  assert.equal(lastMemberRefusal({ ...solo, members: ["admin", "ada"] }, "admin"), null);
  assert.equal(lastMemberRefusal(solo, "ada"), null, "not a member: nothing to hold back");
  assert.equal(lastMemberRefusal({ ...solo, nature: "public", members: [] }, "admin"), null);
});

test("membershipVerdict: the last member can neither leave nor be removed", () => {
  const me = { name: "admin", role: "admin" as const };
  const leave = membershipVerdict(me, solo, "leave", "admin");
  assert.equal(leave.ok, false);
  const remove = membershipVerdict(me, solo, "remove", "admin");
  assert.equal(remove.ok, false);
  if (!remove.ok) assert.match(remove.error, /delete the group instead/);
  assert.equal(membershipVerdict(me, { ...solo, members: ["admin", "ada"] }, "remove", "ada").ok, true);
});

test("mergeGroupsPut: a PUT that empties a restricted roster is refused", () => {
  const r = mergeGroupsPut([solo], [{ id: "p", members: [] }], "admin");
  assert.equal(r.ok, false);
  assert.equal(mergeGroupsPut([solo], [{ id: "p", members: ["admin", "ada"] }], "admin").ok, true);
});

test("accountDeleteGroups: a group the deleted person was alone in goes to the heir", () => {
  const groups: Group[] = [{ ...solo, members: ["ada"] }, { ...solo, id: "q", members: ["ada", "leo"] }];
  const r = accountDeleteGroups("ada", groups, "admin");
  assert.deepEqual(r.groups.find((g) => g.id === "p")!.members, ["admin"]);
  assert.deepEqual(r.groups.find((g) => g.id === "q")!.members, ["leo"]);
});

test("orphanedGroupsHeal: an empty restricted roster gets the heir back, nothing else moves", () => {
  const main: Group = { id: "main", name: "main", nature: "public", members: [], createdAt: 0 };
  const healed = orphanedGroupsHeal([main, { ...solo, members: [] }, { ...solo, id: "q", members: ["leo"] }], "admin");
  assert.ok(healed);
  assert.deepEqual(healed!.map((g) => g.members), [[], ["admin"], ["leo"]]);
  assert.equal(orphanedGroupsHeal([main, solo], "admin"), null, "nothing to repair → nothing to write");
  assert.equal(orphanedGroupsHeal([], "admin"), null, "an empty read is never written over (invariant 6)");
});

// ── The viewer box (a guest's agent) ────────────────────────────────────────

const BOXED = { name: "agent:s1", role: "member" as const, agentGroup: "door", onlySession: "s1" };
const DOOR: Group = { id: "door", name: "Door", nature: "restricted", members: ["ann"], createdAt: 0 };
const COMMONS: Group = { id: "main", name: "Main", nature: "public", members: [], createdAt: 0 };

test("a boxed viewer belongs to no group — not even the one its channel lives in", () => {
  assert.equal(viewerInGroup(DOOR, BOXED), false);
  assert.equal(canSeeGroup(DOOR, BOXED), false);
  // Before the public clause on purpose: the commons would otherwise hand a
  // stranger's agent every agent of the instance's shared group.
  assert.equal(canSeeGroup(COMMONS, BOXED), false);
  // The unboxed agent of the same group still sees it — the box is what differs.
  assert.equal(canSeeGroup(DOOR, { ...BOXED, onlySession: undefined }), true);
});

test("a boxed viewer sees exactly ONE session", () => {
  const chans = [
    { sessionId: "s1", cwd: "/a", group: "door" },
    { sessionId: "s2", cwd: "/b", group: "door" },
    { sessionId: "s3", cwd: "/c" },
  ];
  assert.equal(canSeeSession("s1", chans, [DOOR], BOXED), true);
  assert.equal(canSeeSession("s2", chans, [DOOR], BOXED), false, "a SIBLING guest of the same group");
  assert.equal(canSeeSession("s3", chans, [DOOR], BOXED), false, "a group-less commons session");
  assert.equal(canSeeSession("", chans, [DOOR], BOXED), false, "an empty id resolves to nothing");
  assert.deepEqual(
    visibleChannels(chans, [DOOR, COMMONS], BOXED).map((c) => c.sessionId),
    ["s1"],
  );
});

test("a boxed viewer owns no secret, no ledger and no membership", () => {
  const groups = [DOOR, COMMONS];
  assert.deepEqual([...memberGroupIds(groups, BOXED)], []);
  assert.deepEqual([...secretOwnGroupIds(groups, BOXED)], []);
  assert.deepEqual([...ledgerGroupsFor(groups, BOXED)], []);
  assert.equal(canWriteSecretGroup(DOOR, BOXED), false);
  assert.equal(canAdministerGroup(DOOR, BOXED), false);
  // And it cannot be resumed into its own group either: a resume drives a
  // process AS that group, which is exactly what the box refuses.
  assert.equal(canResumeAs("door", groups, BOXED), false);
});

test("viewerBox names the box, and nothing else has one", () => {
  assert.equal(viewerBox(BOXED), "s1");
  assert.equal(viewerBox({ name: "ann", role: "admin" }), null);
  assert.equal(viewerBox({ ...BOXED, onlySession: undefined }), null);
  assert.equal(viewerBox(null), null);
});

// ── The EXTERNAL nature (design decisions 1, 9) ─────────────────────────────
// A roster of people like a restricted group; what differs is what it isolates
// (the conversation, not the group) and that it carries no ledger scope.

const doorG: Group = { id: "door", name: "Door", nature: "external", members: ["ada"], createdAt: 0 };

test("external is a ROSTER: the roster rules apply to it unchanged", () => {
  // Written as a predicate on purpose: the alternative — a second
  // `|| nature === "external"` in six places — is how one of them gets missed,
  // and a missed one is an external group whose last member can walk out and
  // leave it unreachable.
  assert.equal(isRoster(doorG), true);
  assert.equal(isRoster({ nature: "restricted" }), true);
  assert.equal(isRoster({ nature: "public" }), false);
  assert.equal(isRoster({ nature: "private" }), false);
  assert.match(lastMemberRefusal(doorG, "ada") ?? "", /last member of "Door"/);
  assert.equal(membershipVerdict({ name: "ada", role: "member" }, doorG, "invite", "bob").ok, true);
  assert.deepEqual(orphanedGroupsHeal([{ ...doorG, members: [] }], "admin")?.[0].members, ["admin"]);
});

test("an external group is seen and administered exactly like a restricted one", () => {
  const ada = { name: "ada", role: "member" as const };
  const bob = { name: "bob", role: "admin" as const };
  assert.equal(canSeeGroup(doorG, ada), true);
  assert.equal(canSeeGroup(doorG, bob), false, "an admin has no override (operator decision 2026-11-03)");
  assert.equal(canAdministerGroup(doorG, ada), true);
  assert.equal(canAdministerGroup(doorG, bob), false);
});

test("an external group is in NO ledger scope, for anyone", () => {
  // Decision 9: the ledger is how sibling agents stop re-surfacing resolved
  // work, and an external group holds no siblings — it holds strangers, sealed
  // from one another. A row written there would be a stranger's words pushed to
  // the instance; a row read there, the instance's notes pushed to a stranger.
  const groups = [{ id: "main", name: "main", nature: "public" as const, members: [], createdAt: 0 }, doorG];
  const ada = { name: "ada", role: "member" as const };
  assert.ok(memberGroupIds(groups, ada).has("door"), "she IS a member");
  assert.ok(!ledgerGroupsFor(groups, ada).has("door"));
  // And it is not her home group either, so she still reads the commons'.
  assert.ok(ledgerGroupsFor(groups, ada).has("main"));
});

test("an external group is never a HOME group, and never a spawn target", () => {
  // An agent of its own would be an operator's agent inside the strangers'
  // wall — with no isolation unit to run as, since the group has no user.
  const groups = [{ id: "main", name: "main", nature: "public" as const, members: [], createdAt: 0 }, doorG];
  const ada = { name: "ada", role: "member" as const };
  assert.equal(spawnGroupFor(ada, groups)?.id, "main");
  assert.equal(spawnGroupForRequest(ada, groups, "door")?.id, "main", "an explicit request is refused");
  assert.equal(spawnGroupForRequest(ada, groups, null, "door")?.id, "main", "a parent group too");
  // …except a spawn carrying a conversation — the door's guest, proven by the
  // bridge's secret, or one a member opens (`externalSpawnGroup` below): a
  // conversation is the only thing in that group with a unit to run as.
  assert.equal(spawnGroupForRequest(ada, groups, "door", null, true)?.id, "door");
});

test("externalSpawnGroup: a visible external group is a target — with a conversation of its own", () => {
  const groups = [
    { id: "main", name: "main", nature: "public" as const, members: [], createdAt: 0 },
    doorG,
    { id: "team", name: "Team", nature: "restricted" as const, members: ["ada"], createdAt: 0 },
  ];
  const ada = { name: "ada", role: "member" as const };
  assert.equal(externalSpawnGroup(ada, groups, "door")?.id, "door", "a member may spawn there");
  // Nothing else changes: other natures resolve the way they always did.
  assert.equal(externalSpawnGroup(ada, groups, "team"), null);
  assert.equal(externalSpawnGroup(ada, groups, "main"), null);
  assert.equal(externalSpawnGroup(ada, groups, null), null);
  assert.equal(externalSpawnGroup(ada, groups, "nope"), null);
  // Nobody plants an agent among strangers they cannot see…
  assert.equal(externalSpawnGroup({ name: "zoe", role: "admin" as const }, groups, "door"), null);
  // …and a guest, boxed to its own session, sees no group at all.
  assert.equal(externalSpawnGroup({ ...ada, onlySession: "s1" }, groups, "door"), null);
});

test("the nature is chosen at creation and never converted", () => {
  // A conversion would have to re-home every live conversation mid-flight, and
  // a resumed agent keeps its old working directory by construction
  // (invariant 1) — so a converted group would be a wall with holes in it.
  const prev = [{ id: "g1", name: "Team", nature: "restricted" as const, members: ["ada"], createdAt: 0 }];
  const r = mergeGroupsPut(prev, [{ id: "g1", name: "Team", nature: "external", members: ["ada"] }], "ada");
  assert.ok(r.ok, "the PUT is not refused…");
  assert.equal(r.ok && r.groups[0].nature, "restricted", "…the nature simply does not move");
});

// ── An external group can drop the cockpit's own prompt ──
{
  const { cockpitPromptOff, cockpitPromptWriteFlow, mergeGroupsPut } = await import("../src/groups.js");
  const fs = await import("node:fs");
  const ext = { id: "ext1", name: "Site visitors", nature: "external" as const, members: ["ada"], osUser: null, createdAt: 1 };
  const team = { id: "team1", name: "Team", nature: "restricted" as const, members: ["ada"], osUser: null, createdAt: 1 };
  const ada = { name: "ada", role: "admin" as const };

  test("cockpit prompt: sent by default, and only an external group can drop it", () => {
    assert.equal(cockpitPromptOff([ext, team], "ext1"), false);
    assert.equal(cockpitPromptOff([{ ...ext, cockpitPrompt: false }, team], "ext1"), true);
    // The flag on a non-external row (a hand-edited file) changes nothing.
    assert.equal(cockpitPromptOff([{ ...team, cockpitPrompt: false }], "team1"), false);
    assert.equal(cockpitPromptOff([{ ...ext, cockpitPrompt: false }], null), false);
    assert.equal(cockpitPromptOff([{ ...ext, cockpitPrompt: false }], "gone"), false);
  });

  test("cockpit prompt: the write turns it off and back on, leaving no residue", () => {
    const off = cockpitPromptWriteFlow({ groups: [ext, team], group: "ext1", off: true, viewer: ada });
    assert.ok(off.ok);
    assert.equal(cockpitPromptOff(off.groups, "ext1"), true);
    assert.deepEqual(off.groups[1], team);
    const on = cockpitPromptWriteFlow({ groups: off.groups, group: "ext1", off: false, viewer: ada });
    assert.ok(on.ok);
    assert.deepEqual(on.groups[0], ext);
  });

  test("cockpit prompt: refused on another nature, a group the caller cannot see, a non-boolean", () => {
    const r1 = cockpitPromptWriteFlow({ groups: [ext, team], group: "team1", off: true, viewer: ada });
    assert.deepEqual([r1.ok, !r1.ok && r1.status], [false, 400]);
    // An admin has no reach over a group it is not a member of: same answer as a missing one.
    const r2 = cockpitPromptWriteFlow({ groups: [ext], group: "ext1", off: true, viewer: { name: "grace", role: "admin" } });
    assert.deepEqual([r2.ok, !r2.ok && r2.status], [false, 404]);
    const r3 = cockpitPromptWriteFlow({ groups: [ext], group: "nope", off: true, viewer: ada });
    assert.deepEqual([r3.ok, !r3.ok && r3.status], [false, 404]);
    const r4 = cockpitPromptWriteFlow({ groups: [ext], group: "ext1", off: "yes", viewer: ada });
    assert.deepEqual([r4.ok, !r4.ok && r4.status], [false, 400]);
  });

  test("cockpit prompt: the browser's cosmetic group PUT keeps it and cannot set it", () => {
    const kept = mergeGroupsPut([{ ...ext, cockpitPrompt: false }], [{ id: "ext1", name: "Renamed" }], "ada");
    assert.ok(kept.ok);
    assert.equal(cockpitPromptOff(kept.groups, "ext1"), true);
    const forged = mergeGroupsPut([ext], [{ id: "ext1", name: "Site visitors", cockpitPrompt: false }], "ada");
    assert.ok(forged.ok);
    assert.equal(cockpitPromptOff(forged.groups, "ext1"), false);
  });

  test("cockpit prompt: the spawn and the panel's snapshot read the same answer", () => {
    const server = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
    // One helper decides; a second caller of pilotPrompt() would be a spawn or
    // a snapshot that ignores the group's choice.
    assert.equal(server.match(/pilotPrompt\(\)/g)?.length, 2, "pilotPrompt() is called from cockpitPromptsFor only (plus its definition)");
    assert.match(server, /const \{ pilot: sp, ledger: lr \} = cockpitPromptsFor\(group\)/);
    assert.match(server, /const cockpit = cockpitPromptsFor\(groupId\)/);
    assert.match(server, /app\.put\("\/groups\/cockpit-prompt"[\s\S]{0,120}accountAdmin\(req, res, true/);
  });
}

// ── An external group can send only each turn's final message ──
{
  const { finalOnlyOn, finalOnlyWriteFlow, mergeGroupsPut } = await import("../src/groups.js");
  const ext = { id: "ext1", name: "Site visitors", nature: "external" as const, members: ["ada"], osUser: null, createdAt: 1 };
  const team = { id: "team1", name: "Team", nature: "restricted" as const, members: ["ada"], osUser: null, createdAt: 1 };
  const ada = { name: "ada", role: "admin" as const };

  test("final message only: off by default, and only an external group carries it", () => {
    assert.equal(finalOnlyOn([ext], "ext1"), false);
    assert.equal(finalOnlyOn([{ ...ext, finalOnly: true }], "ext1"), true);
    assert.equal(finalOnlyOn([{ ...team, finalOnly: true }], "team1"), false);
    assert.equal(finalOnlyOn([{ ...ext, finalOnly: true }], null), false);
  });

  test("final message only: the write flow turns it on and off, refuses the rest", () => {
    const on = finalOnlyWriteFlow({ groups: [ext, team], group: "ext1", on: true, viewer: ada });
    assert.ok(on.ok && finalOnlyOn(on.groups, "ext1"));
    const off = on.ok ? finalOnlyWriteFlow({ groups: on.groups, group: "ext1", on: false, viewer: ada }) : on;
    assert.ok(off.ok && !("finalOnly" in off.groups[0]));
    assert.equal((finalOnlyWriteFlow({ groups: [team], group: "team1", on: true, viewer: ada }) as { status: number }).status, 400);
    assert.equal((finalOnlyWriteFlow({ groups: [ext], group: "ext1", on: true, viewer: { name: "grace", role: "admin" } }) as { status: number }).status, 404);
    assert.equal((finalOnlyWriteFlow({ groups: [ext], group: "ext1", on: "yes", viewer: ada }) as { status: number }).status, 400);
  });

  test("final message only: a groups PUT keeps it and cannot plant it", () => {
    const kept = mergeGroupsPut([{ ...ext, finalOnly: true }], [{ id: "ext1", name: "Renamed" }], "ada");
    assert.ok(kept.ok && finalOnlyOn(kept.groups, "ext1"));
    const forged = mergeGroupsPut([ext], [{ id: "ext1", name: "Site visitors", finalOnly: true }], "ada");
    assert.ok(forged.ok && !finalOnlyOn(forged.groups, "ext1"));
  });
}
