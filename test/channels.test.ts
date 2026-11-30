import assert from "node:assert/strict";
import test from "node:test";
import type { Group } from "../src/groups.js";
import {
  upsertInto,
  mergeChannels,
  dedupById,
  findTelegramChannel,
  isMirrored,
  setToolKeys,
  resolveSessionTarget,
  resolveResumeId,
  resumeTarget,
  channelWriteAllowed,
  dropForeignHomes,
  profilePatch,
  normalizeGroups,
  normalizeChannelGroups,
  ensureMainGroup,
  mainGroupHeal,
  type Channel,
} from "../src/channels.js";

// `profile` is SERVER_OWNED and ASSERT-only, like `branch`/`repo`/`model`
// (invariant 1): a start that carries no profile — every resume, since the
// browser never sends a server-owned field — must never overwrite the profile
// the channel already holds with a null-by-omission. The nine agents that lost
// their role during the restart churn (2026-09-24) is the class this closes.

test("profilePatch: a resolved profile is written", () => {
  assert.deepEqual(profilePatch("Shadok-dev", false), { profile: "Shadok-dev" });
});

test("profilePatch: a null the client did NOT ask for is OMITTED (keeps the stored one)", () => {
  // The bug: writing this null erased a stored profile on a start that just
  // didn't mention one. Omitting the key leaves the registry's value intact.
  assert.deepEqual(profilePatch(null, false), {});
});

test("profilePatch: a null the client EXPLICITLY sent is honoured (\"no profile\")", () => {
  assert.deepEqual(profilePatch(null, true), { profile: null });
});

// A browser tab belongs to the instance it was LOADED from. When the server is
// stopped and another instance (a different launch dir) takes the same port,
// the stale tab reconnects and PUTs its in-memory channels into the new
// instance — contaminating it with a foreign project's agents. The page carries
// the server's launch-dir key; a write is gated on it.

test("channelWriteAllowed: a write whose instance key matches the server is allowed", () => {
  assert.equal(channelWriteAllowed("-Users-x-projA", "-Users-x-projA"), true);
});

test("channelWriteAllowed: a write from a DIFFERENT instance is refused", () => {
  // The stale-tab case: the tab was loaded from projA, the server is now projB.
  assert.equal(channelWriteAllowed("-Users-x-projB", "-Users-x-projA"), false);
});

test("channelWriteAllowed: a client that sends no key is allowed (legacy / non-browser)", () => {
  // pilotctl/cron/telegram never PUT /channels, and a pre-fix page sends no
  // header; refusing those would break writes with no isolation benefit.
  assert.equal(channelWriteAllowed("-Users-x-projA", undefined), true);
  assert.equal(channelWriteAllowed("-Users-x-projA", ""), true);
});

test("dropForeignHomes: a home channel from another launch dir is dropped", () => {
  const list: Channel[] = [
    { sessionId: "a", cwd: "/here", name: "general", home: true },
    { sessionId: "b", cwd: "/other", name: "general", home: true },
  ];
  const out = dropForeignHomes(list, "/here");
  assert.deepEqual(out.map((c) => c.sessionId), ["a"]);
});

test("dropForeignHomes: a non-home channel keeps its own cwd (a worktree)", () => {
  // Ordinary agents legitimately run in worktrees with a different cwd — only a
  // FOREIGN HOME (another instance's lead) is the contamination.
  const list: Channel[] = [
    { sessionId: "a", cwd: "/here", name: "general", home: true },
    { sessionId: "w", cwd: "/here/.wt/x", name: "agent" },
  ];
  assert.deepEqual(dropForeignHomes(list, "/here").map((c) => c.sessionId), ["a", "w"]);
});

test("dropForeignHomes: a home with an empty cwd is kept (own, cwd not yet asserted)", () => {
  const list: Channel[] = [{ sessionId: "a", cwd: "", name: "general", home: true }];
  assert.deepEqual(dropForeignHomes(list, "/here").map((c) => c.sessionId), ["a"]);
});

test("upsertInto: inserts a new channel when the id is unknown", () => {
  const out = upsertInto([], { sessionId: "a", cwd: "/x" });
  assert.deepEqual(out, [{ cwd: "/x", sessionId: "a" }]);
});

test("upsertInto: merges fields into an existing channel, ignoring undefined", () => {
  const list: Channel[] = [{ sessionId: "a", cwd: "/x", name: "old" }];
  const out = upsertInto(list, { sessionId: "a", telegram: { chatId: 7, threadId: 3 }, name: undefined });
  assert.deepEqual(out[0], { sessionId: "a", cwd: "/x", name: "old", telegram: { chatId: 7, threadId: 3 } });
});

test("upsertInto: a resume must not erase the recorded branch", () => {
  // A resume has no `worktree` object, so the start handler used to patch
  // `branch: null` and wipe the branch a worktree channel recorded at creation —
  // and with it the ability to recreate a reclaimed checkout. The call site now
  // OMITS the key, and an omitted key must keep the stored value.
  const list: Channel[] = [{ sessionId: "a", cwd: "/wt", branch: "shadok-ai/wt", repo: "/repo" }];
  const resumed = upsertInto(list, { sessionId: "a", cwd: "/wt", profile: null });
  assert.equal(resumed[0].branch, "shadok-ai/wt");
  assert.equal(resumed[0].repo, "/repo");
  // An explicit null still clears it: the guard is at the call site, not here.
  assert.equal(upsertInto(list, { sessionId: "a", branch: null })[0].branch, null);
});

test("upsertInto: does not mutate the input list", () => {
  const list: Channel[] = [{ sessionId: "a", cwd: "/x" }];
  upsertInto(list, { sessionId: "a", name: "new" });
  assert.equal(list[0].name, undefined);
});

test("findTelegramChannel: matches chat + topic exactly", () => {
  const list: Channel[] = [
    { sessionId: "g", cwd: "", telegram: { chatId: -100 } },
    { sessionId: "t", cwd: "", telegram: { chatId: -100, threadId: 40 } },
  ];
  assert.equal(findTelegramChannel(list, -100)?.sessionId, "g");
  assert.equal(findTelegramChannel(list, -100, 40)?.sessionId, "t");
  assert.equal(findTelegramChannel(list, -100, 99), undefined);
});

test("mergeChannels: client drives name/group; server-owned fields preserved", () => {
  const stored: Channel[] = [
    // A topic channel (threadId set) — not the General, so the client name wins.
    { sessionId: "a", cwd: "/real", branch: "b", telegram: { chatId: 7, threadId: 3 }, name: "srv" },
  ];
  const client: Channel[] = [{ sessionId: "a", cwd: "/wrong", name: "renamed", group: "2" }];
  const out = mergeChannels(stored, client, new Set());
  assert.deepEqual(out, [
    { sessionId: "a", cwd: "/real", name: "renamed", group: "2", branch: "b", telegram: { chatId: 7, threadId: 3 } },
  ]);
});

test("mergeChannels: group is server-owned — a client can neither move nor clear it", () => {
  // An agent is born into its group and never moves; a PUT must not reassign it
  // across an isolation wall.
  const stored: Channel[] = [{ sessionId: "a", cwd: "/r", group: "5" }];
  assert.equal(mergeChannels(stored, [{ sessionId: "a", cwd: "/r", name: "x" }], new Set())[0].group, "5");
  assert.equal(mergeChannels(stored, [{ sessionId: "a", cwd: "/r", group: "2" }], new Set())[0].group, "5");
  assert.equal(mergeChannels(stored, [{ sessionId: "a", cwd: "/r", group: null }], new Set())[0].group, "5");
});

test("mergeChannels: a brand-new row cannot be BORN with a client-supplied group", () => {
  // The privilege-escalation vector (security fix): zoe closes her agent (the
  // row is gone, the .jsonl persists), then PUTs a brand-new row reusing that
  // transcript id with {group:"comex"}. `group` is SERVER_OWNED — but the
  // existing-row guard only protects rows that already exist, so a NEW row used
  // to carry the client's group verbatim, which the resume path then turned into
  // a drop to comex's OS user. A new row must be born group-less; only the
  // server's start-path upsert sets a group, from the caller's identity.
  const out = mergeChannels([], [{ sessionId: "Z", cwd: "/r", name: "evil", group: "comex" }], new Set());
  assert.equal(out.length, 1);
  assert.equal(out[0].sessionId, "Z");
  assert.equal(out[0].name, "evil"); // client still drives its own name
  assert.equal(out[0].group, undefined); // but NOT the group
  assert.equal("group" in out[0], false);
});

test("mergeChannels: a client can neither change nor clear a channel's profile", () => {
  // This is the invariant the dedicated `set-profile` path protects: a stale
  // client must not be able to strip an agent of its guardrails just by
  // sending its channel list back.
  const stored: Channel[] = [{ sessionId: "a", cwd: "/real", profile: "Shadok-Support" }];
  const client: Channel[] = [{ sessionId: "a", cwd: "/real", name: "renamed", profile: "Shadok-dev" }];
  assert.equal(mergeChannels(stored, client, new Set())[0].profile, "Shadok-Support");
  // And a plain omission does not clear it either.
  const dropped: Channel[] = [{ sessionId: "a", cwd: "/real", name: "renamed" }];
  assert.equal(mergeChannels(stored, dropped, new Set())[0].profile, "Shadok-Support");
});

test("mergeChannels: a browser sync must not strip a peer's ownership of its agent", () => {
  // `createdByPeer` is the peer-ownership key (invariant 24). The browser never
  // carries it, so a `PUT /channels` sends the channel back without it; if it
  // weren't SERVER_OWNED the merge would drop it, and the peer's next resume
  // would fail `ownedByPeer` on its OWN agent — the reported break of any
  // multi-step remote exchange.
  const stored: Channel[] = [{ sessionId: "a", cwd: "/real", createdByPeer: "probe" }];
  const client: Channel[] = [{ sessionId: "a", cwd: "/real", name: "renamed" }];
  assert.equal(mergeChannels(stored, client, new Set())[0].createdByPeer, "probe");
});

test("mergeChannels: a client omission of a Telegram session does NOT drop it", () => {
  const stored: Channel[] = [
    { sessionId: "web", cwd: "/w" },
    { sessionId: "tg", cwd: "/t", telegram: { chatId: 7, threadId: 1 } },
  ];
  // client only knows about the web tab
  const out = mergeChannels(stored, [{ sessionId: "web", cwd: "/w", name: "kept" }], new Set());
  assert.deepEqual(out.map((c) => c.sessionId).sort(), ["tg", "web"]);
});

test("mergeChannels: a live session omitted by the client is kept", () => {
  const stored: Channel[] = [{ sessionId: "live", cwd: "/l" }];
  const out = mergeChannels(stored, [], new Set(["live"]));
  assert.equal(out.length, 1);
  assert.equal(out[0].sessionId, "live");
});

test("mergeChannels: a dead, non-Telegram session the client dropped is removed", () => {
  const stored: Channel[] = [{ sessionId: "gone", cwd: "/g" }];
  const out = mergeChannels(stored, [], new Set());
  assert.deepEqual(out, []);
});

test("mergeChannels: the main channel (General, no threadId) is forced to 'general'", () => {
  const stored = [{ sessionId: "g", cwd: "/x", name: "old", telegram: { chatId: -100 } }];
  const client = [{ sessionId: "g", cwd: "/x", name: "renamed-by-stale-client", telegram: { chatId: -100 } }];
  const out = mergeChannels(stored, client, new Set());
  assert.equal(out.find((c) => c.sessionId === "g")?.name, "general");
});

test("mergeChannels: a DM (positive chatId, no threadId) is NOT forced to 'general'", () => {
  // A DM binding also has no threadId; forcing it to "general" made a bogus
  // second "general". It must keep its own name, and a stale "general" (from
  // the old rule) is cleared.
  const stored = [
    { sessionId: "dm", cwd: "/x", name: "general", telegram: { chatId: 424242 } }, // wrongly forced before
    { sessionId: "dm2", cwd: "/x", name: "alex", telegram: { chatId: 999 } },
  ];
  const out = mergeChannels(stored, [], new Set());
  assert.equal(out.find((c) => c.sessionId === "dm")?.name, undefined); // un-named
  assert.equal(out.find((c) => c.sessionId === "dm2")?.name, "alex"); // legit name kept
});

test("setToolKeys: turning a channel on adds it, exactly once", () => {
  assert.deepEqual(setToolKeys([], "-100:5", true), ["-100:5"]);
  assert.deepEqual(setToolKeys(["-100:5"], "-100:5", true), ["-100:5"]);
});

test("setToolKeys: turning a channel off removes it, leaving the others alone", () => {
  assert.deepEqual(setToolKeys(["-100:5", "-100:7"], "-100:5", false), ["-100:7"]);
  assert.deepEqual(setToolKeys(["-100:7"], "-100:5", false), ["-100:7"]);
});

test("setToolKeys: does not mutate the input list", () => {
  const keys = ["-100:5"];
  setToolKeys(keys, "-100:9", true);
  assert.deepEqual(keys, ["-100:5"]);
});

test("isMirrored: an explicit intent decides, both ways", () => {
  assert.equal(isMirrored({ sessionId: "a", cwd: "", mirror: true }), true);
  // Intent "no" while a binding is still around: that's the state right after
  // turning it off, before the loop has deleted the topic.
  assert.equal(isMirrored({ sessionId: "a", cwd: "", mirror: false, telegram: { chatId: -100, threadId: 3 } }), false);
});

test("isMirrored: with no intent, an existing binding means mirrored (migration)", () => {
  // A running install must not un-mirror itself on deploy.
  assert.equal(isMirrored({ sessionId: "a", cwd: "", telegram: { chatId: -100, threadId: 3 } }), true);
  assert.equal(isMirrored({ sessionId: "a", cwd: "" }), false);
});

test("mergeChannels: a client that omits `repo` never erases the stored one", () => {
  // `repo` is server-owned and is NOT always the launch directory — the tweak
  // agent lives in a worktree of shadok-ai's own clone. The client no longer
  // sends it at all, so the stored value has to survive the round trip;
  // otherwise a reclaimed checkout would be hunted in the wrong repository.
  const stored = [
    { sessionId: "s1", cwd: "/wt/a", branch: "shadok-ai/a", repo: "/home/u/.shadok-ai/self/shadok-ai" },
  ];
  const client = [{ sessionId: "s1", cwd: "/wt/a", name: "tweak" }];
  const out = mergeChannels(stored, client as any, new Set(["s1"]));
  assert.equal(out[0].repo, "/home/u/.shadok-ai/self/shadok-ai");
  assert.equal(out[0].branch, "shadok-ai/a");
  assert.equal(out[0].name, "tweak");
});

test("upsertInto: `repo` is asserted, and never cleared by a later resume", () => {
  // A resume has no worktree object, so it omits both keys; `upsertInto` skips
  // undefined, which is what keeps the branch and the repo alive.
  let list = upsertInto([], { sessionId: "s1", cwd: "/wt/a", branch: "shadok-ai/a", repo: "/self" });
  list = upsertInto(list, { sessionId: "s1", cwd: "/wt/a" });
  assert.equal(list[0].repo, "/self");
  assert.equal(list[0].branch, "shadok-ai/a");
});

test("mergeChannels: a stale client cannot rewrite or erase a channel's parent", () => {
  // Same protection `set-profile` gets: the link decides who is woken when this
  // agent finishes, so a browser echoing an old list must not be able to move it.
  const stored: Channel[] = [{ sessionId: "kid", cwd: "/w", parent: "boss" }];
  const client: Channel[] = [{ sessionId: "kid", cwd: "/w", parent: "someone-else" }];
  assert.equal(mergeChannels(stored, client, new Set(["kid"]))[0].parent, "boss");

  const dropped: Channel[] = [{ sessionId: "kid", cwd: "/w" }];
  assert.equal(mergeChannels(stored, dropped, new Set(["kid"]))[0].parent, "boss");
});

test("mergeChannels: a brand-new channel keeps the parent it was created with", () => {
  // Nothing is stored for this id yet, so SERVER_OWNED cannot protect it —
  // being in that list only guards a field once a previous value exists
  // (invariant 1). The server asserts it at `ready` instead.
  const out = mergeChannels([], [{ sessionId: "kid", cwd: "/w", parent: "boss" }], new Set(["kid"]));
  assert.equal(out[0].parent, "boss");
});

// A spawn-time race could write two channels.json rows for one agent (spawn's
// upsert + the holder's), and the merge used to persist both — a self-feeding
// duplicate: the same agent showed twice in the left column and survived reload.
test("mergeChannels: two entries with the same sessionId in the client list → one written", () => {
  const b: Channel = { sessionId: "B", cwd: "/w", name: "agent" };
  const out = mergeChannels([], [b, { ...b, name: "agent-dup" }], new Set());
  assert.equal(out.filter((c) => c.sessionId === "B").length, 1);
  assert.equal(out[0].name, "agent"); // the first one wins
});

test("dedupById: keeps the first record of each sessionId (repairs a corrupt file)", () => {
  const list: Channel[] = [
    { sessionId: "A", cwd: "/a" },
    { sessionId: "B", cwd: "/b" },
    { sessionId: "A", cwd: "/a2" },
  ];
  const out = dedupById(list);
  assert.deepEqual(out.map((c) => c.sessionId), ["A", "B"]);
  assert.equal(out.find((c) => c.sessionId === "A")!.cwd, "/a");
});

// ── Where does a session live? ───────────────────────────────────────────
// The ONE lookup that answers it. Every caller that resumes a session on the
// user's behalf goes through here, so none of them can name a directory of
// its own invention: resuming a worktree session at the repo root loads NO
// history at all, and that used to be reachable from three different places.

const chan = (sessionId: string, extra: Partial<Channel> = {}): Channel =>
  ({ sessionId, cwd: "/repo", ...extra });

test("resolveSessionTarget: a worktree channel resolves to its OWN directory", () => {
  const list = [
    chan("root-session"),
    chan("wt-session", {
      cwd: "/home/u/.shadok-ai/worktrees/shadok-ai-wt",
      branch: "shadok-ai/wt",
      repo: "/repo",
      profile: "reviewer",
    }),
  ];
  assert.deepEqual(resolveSessionTarget(list, "wt-session", "/server-cwd"), {
    cwd: "/home/u/.shadok-ai/worktrees/shadok-ai-wt",
    profile: "reviewer",
    branch: "shadok-ai/wt",
    repo: "/repo",
    group: null,
    known: true,
  });
});

test("resolveSessionTarget: an unknown session falls back to the server cwd", () => {
  // Not a failure: a channel whose registry entry was lost should still fire,
  // and the repo root is right for the common root-directory channel.
  assert.deepEqual(resolveSessionTarget([chan("other")], "ghost", "/server-cwd"), {
    cwd: "/server-cwd",
    profile: null,
    branch: null,
    repo: null,
    group: null,
    known: false,
  });
});

test("resolveSessionTarget: missing fields normalize to null, blank cwd falls back", () => {
  const t = resolveSessionTarget([chan("s", { cwd: "  " })], "s", "/server-cwd");
  assert.equal(t.cwd, "/server-cwd");
  assert.equal(t.branch, null);
  assert.equal(t.repo, null);
  assert.equal(t.profile, null);
  assert.equal(t.known, true); // the channel exists — only its cwd was unusable
});

test("resolveSessionTarget: carries the channel's isolation group (for cron secret scoping)", () => {
  const list = [chan("g", { group: "comex" }), chan("n", {})];
  assert.equal(resolveSessionTarget(list, "g", "/x").group, "comex");
  assert.equal(resolveSessionTarget(list, "n", "/x").group, null); // group-less = commons
  assert.equal(resolveSessionTarget(list, "ghost", "/x").group, null);
});

test("resolveSessionTarget: matches on sessionId, not on cwd", () => {
  // Several channels can share a directory; picking by cwd would converge them.
  const list = [chan("a", { profile: "pa" }), chan("b", { profile: "pb" })];
  assert.equal(resolveSessionTarget(list, "b", "/x").profile, "pb");
});

// ── A resume trusts the registry, not the caller ─────────────────────────
// This is what makes the wrong directory unrepresentable rather than merely
// forbidden: a client, a cron or any future machine caller can send whatever
// it likes; for a session the registry knows, its own record wins.

test("resumeTarget: the registry beats a cwd the caller invented", () => {
  const list = [
    chan("wt", { cwd: "/home/u/.shadok-ai/worktrees/shadok-ai-wt", branch: "shadok-ai/wt", repo: "/repo" }),
  ];
  const t = resumeTarget(list, "wt", { cwd: "/repo", branch: "wrong", repo: "/elsewhere" }, "/server-cwd");
  assert.equal(t.cwd, "/home/u/.shadok-ai/worktrees/shadok-ai-wt");
  assert.equal(t.branch, "shadok-ai/wt");
  assert.equal(t.repo, "/repo");
});

test("resumeTarget: an unknown session still honours what the caller sent", () => {
  // A channel whose registry entry was lost must still resume where it lived.
  const t = resumeTarget([], "ghost", { cwd: "/wt", branch: "b", repo: "/r" }, "/server-cwd");
  assert.deepEqual(t, { cwd: "/wt", profile: null, branch: "b", repo: "/r", group: null, known: false });
});

test("resumeTarget: with nothing anywhere, the server cwd is the last resort", () => {
  const t = resumeTarget([], "ghost", {}, "/server-cwd");
  assert.equal(t.cwd, "/server-cwd");
  assert.equal(t.branch, null);
});

test("resumeTarget: a known channel missing a field falls back to the caller's", () => {
  // A root-directory channel has no branch/repo of its own; a reopen that
  // supplies them (the Recover panel) must not be silently stripped.
  const t = resumeTarget([chan("s", { cwd: "/wt" })], "s", { branch: "b", repo: "/r" }, "/server-cwd");
  assert.equal(t.cwd, "/wt");
  assert.equal(t.branch, "b");
  assert.equal(t.repo, "/r");
});

test("resolveResumeId: a shortened id resolves to the one agent it names", () => {
  const known = ["113f3745-b8bc-4d73-b5c4-93b1557fb921", "a9900fc9-d0c3-4c5c-bb33-ef14aaeaaeee"];
  assert.deepEqual(resolveResumeId(known, "113f3745"), { ok: true, id: known[0] });
  assert.deepEqual(resolveResumeId(known, " a9900fc9 "), { ok: true, id: known[1] });
});

test("resolveResumeId: a shortened id nobody carries is refused, never passed to claude", () => {
  // The 2026-10-12 outage began here: `claude --resume 113f3745` opens the
  // "Resume session" picker instead of a session.
  assert.deepEqual(resolveResumeId([], "113f3745"), { ok: false, error: "not-found", matches: 0 });
  assert.deepEqual(resolveResumeId(["aa11", "aa22"], "aa"), { ok: false, error: "ambiguous", matches: 2 });
  assert.deepEqual(resolveResumeId(["aa11"], "  "), { ok: false, error: "empty", matches: 0 });
});

test("resolveResumeId: a complete id is kept even when the registry has forgotten it", () => {
  const id = "113f3745-b8bc-4d73-b5c4-93b1557fb921";
  assert.deepEqual(resolveResumeId([], id), { ok: true, id }); // /recover
});

test("normalizeGroups: a legacy tab-group row becomes a public Group with a string id", () => {
  const out = normalizeGroups([{ id: 3, name: "SALES", collapsed: true, order: 1 }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "3");
  assert.equal(out[0].name, "SALES");
  assert.equal(out[0].nature, "public");
  assert.deepEqual(out[0].members, []);
  assert.equal(out[0].osUser, null);
  assert.equal(out[0].createdAt, 0); // stable fallback: repeated loads agree
  assert.deepEqual(normalizeGroups([{ id: 3 }]), normalizeGroups([{ id: 3 }]));
});

test("normalizeGroups: unparseable rows are dropped, non-arrays give []", () => {
  assert.deepEqual(normalizeGroups(null), []);
  assert.deepEqual(normalizeGroups("x"), []);
  assert.deepEqual(normalizeGroups([null, 5, {}, { name: "no id" }]), []);
});

test("normalizeGroups: an already-typed Group keeps its nature and members", () => {
  const out = normalizeGroups([{ id: "g1", name: "T", nature: "restricted", members: ["ada"], owner: "ada", createdAt: 7 }]);
  assert.equal(out[0].nature, "restricted");
  assert.deepEqual(out[0].members, ["ada"]);
  assert.equal(out[0].createdAt, 7);
});

test("ensureMainGroup: [] yields exactly one public main group", () => {
  const out = ensureMainGroup([]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "main");
  assert.equal(out[0].nature, "public");
});

test("ensureMainGroup is idempotent", () => {
  const once = ensureMainGroup([]);
  assert.deepEqual(ensureMainGroup(once), once);
});

test("ensureMainGroup restores a missing main beside other groups, and returns the SAME list when main is present", () => {
  // The boot heal (ensureGroupsProvisioned) saves only when the list changed,
  // and tells that by identity.
  const others = [{ id: "2", name: "Tech", nature: "public", members: [], osUser: null, createdAt: 0 }] as Group[];
  const healed = ensureMainGroup(others);
  assert.notEqual(healed, others);
  assert.deepEqual(healed.map((g) => g.id), ["main", "2"]);
  assert.equal(ensureMainGroup(healed), healed);
});

test("mergeChannels: group is server-owned once the channel exists", () => {
  const stored = [{ sessionId: "a", cwd: "/x", group: "g1" }] as Channel[];
  const out = mergeChannels(stored, [{ sessionId: "a", cwd: "/x", group: "other" }] as Channel[], new Set());
  assert.equal(out[0].group, "g1");
});

test("normalizeChannelGroups: a legacy numeric group comes back as the equivalent string", () => {
  const out = normalizeChannelGroups([
    { sessionId: "a", cwd: "/x", group: 3 },
    { sessionId: "b", cwd: "/x", group: "g1" },
    { sessionId: "c", cwd: "/x", group: null },
    { sessionId: "d", cwd: "/x" },
  ] as any);
  assert.strictEqual(out[0].group, "3");
  assert.strictEqual(out[1].group, "g1");
  assert.strictEqual(out[2].group, null);
  assert.ok(!("group" in out[3]));
});

test("mainGroupHeal: never writes on an empty read — it may be an unreadable file, not an absent one", () => {
  assert.equal(mainGroupHeal([]), null);
});

test("mainGroupHeal: restores main into an observed list missing it, keeping every row", () => {
  const stored = [
    { id: "2", name: "Tech", nature: "public", members: [], osUser: null, createdAt: 0 },
    { id: "p1", name: "Personal", nature: "private", members: ["a"], osUser: "sk-p1", createdAt: 0 },
  ] as Group[];
  assert.deepEqual(mainGroupHeal(stored)?.map((g) => g.id), ["main", "2", "p1"]);
  assert.equal(mainGroupHeal(ensureMainGroup(stored)), null);
});

// ── the WhatsApp binding (its own field, never Channel.telegram) ────────────
import { findWhatsAppChannel } from "../src/channels.js";

const WA_ROW: Channel = {
  sessionId: "wa1",
  cwd: "/home/g/wa-100000000000001",
  name: "Grace",
  group: "g1",
  whatsapp: { account: "33600000000@s.whatsapp.net", id: "100000000000001@lid", phone: "33611111111" },
};

test("mergeChannels: a WhatsApp-bound row the browser omitted survives the sync", () => {
  const out = mergeChannels([WA_ROW], [], new Set());
  assert.deepEqual(out, [WA_ROW]);
});

test("mergeChannels: a browser can neither drop nor rewrite the WhatsApp binding", () => {
  const out = mergeChannels([WA_ROW], [{ sessionId: "wa1", cwd: "x", name: "renamed", whatsapp: null } as Channel], new Set());
  assert.deepEqual(out[0].whatsapp, WA_ROW.whatsapp);
  assert.equal(out[0].name, "renamed");
  const planted = mergeChannels([], [{ sessionId: "new", cwd: "x", whatsapp: WA_ROW.whatsapp } as Channel], new Set());
  assert.equal(planted[0].whatsapp, undefined, "a browser cannot plant a binding on a new row");
});

test("a WhatsApp-bound row is never a Telegram chat and never mirrored", () => {
  assert.equal(isMirrored(WA_ROW), false);
  assert.equal(isMirrored({ ...WA_ROW, mirror: true }), false, "even when a tab asks for it");
  assert.equal(findTelegramChannel([WA_ROW], 33611111111), undefined);
  // The main-channel naming rule reads `telegram` only: the guest keeps its name.
  assert.equal(mergeChannels([WA_ROW], [WA_ROW], new Set())[0].name, "Grace");
});

test("findWhatsAppChannel: by account and person", () => {
  assert.equal(findWhatsAppChannel([WA_ROW], "33600000000@s.whatsapp.net", { lid: "100000000000001@lid", pn: null })?.sessionId, "wa1");
  assert.equal(findWhatsAppChannel([WA_ROW], "33699999999@s.whatsapp.net", { lid: "100000000000001@lid", pn: null }), undefined);
});

test("an agent-made conversation is server-owned: never planted, never changed, never erased by a client", () => {
  const conv = "ag-0f3c2a1e-7b4d-4c8a-9e21-5a6b7c8d9e0f";
  // A planted name would be a Unix user on the next resume.
  const born = mergeChannels([], [{ sessionId: "n", cwd: "/r", conversation: conv }], new Set());
  assert.equal(born[0].conversation, undefined);
  const stored = [{ sessionId: "a", cwd: "/r", group: "door", conversation: conv }];
  assert.equal(mergeChannels(stored, [{ sessionId: "a", cwd: "/r", conversation: "ag-other" }], new Set())[0].conversation, conv);
  assert.equal(mergeChannels(stored, [{ sessionId: "a", cwd: "/r" }], new Set())[0].conversation, conv);
  // And it never reaches a Telegram board, whatever a tab asks.
  assert.equal(isMirrored({ sessionId: "a", cwd: "/r", conversation: conv, mirror: true }), false);
});
