import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GUEST_INIT_CODE,
  GUEST_INIT_HISTORY_KEPT,
  GUEST_INIT_MAX_BYTES,
  GUEST_INIT_RUNS_KEPT,
  cleanInitScript,
  guestInitAccess,
  guestInitCommand,
  guestInitEnv,
  cleanGuestFact,
  guestInitOf,
  guestInitRowOf,
  guestInitWriteFlow,
  initOutcome,
  normalizeGuestInits,
  publicGuestInit,
  runInitScript,
  stderrTail,
  withInitRun,
  withoutStaleInits,
  type GuestInit,
} from "../src/guest-init.js";
import { GUEST_INIT_CODE as CODE_FROM_ADMIT } from "../src/guest-admit.js";
import {
  normalizeExternalUsers,
  withInitDone,
  withInitPending,
  type ExternalUserRow,
} from "../src/external-users.js";

// The first-run script of an external group:
// docs/superpowers/specs/2026-11-30-external-group-first-run-script-design.md

const GROUPS = [
  { id: "g-ext", nature: "external" as const },
  { id: "g-res", nature: "restricted" as const },
];
const base = { list: [] as GuestInit[], groups: GROUPS, unavailable: null, by: "ada", now: 1000 };

test("a script is kept as typed, with one kind of line ending", () => {
  assert.deepEqual(cleanInitScript("mkdir a\r\necho b\r"), { ok: true, script: "mkdir a\necho b\n" });
  // Blank means "no script", whatever the whitespace.
  assert.deepEqual(cleanInitScript("  \r\n\t"), { ok: true, script: "" });
});

test("a script that is not text, carries a NUL, or is too large is refused", () => {
  assert.equal(cleanInitScript(12).ok, false);
  assert.equal(cleanInitScript("a\0b").ok, false);
  assert.equal(cleanInitScript("x".repeat(GUEST_INIT_MAX_BYTES + 1)).ok, false);
  assert.equal(cleanInitScript("x".repeat(GUEST_INIT_MAX_BYTES)).ok, true);
});

test("only an external group takes a first-run script", () => {
  const ok = guestInitWriteFlow({ ...base, group: "g-ext", script: "true" });
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok && ok.init, { group: "g-ext", script: "true", updatedAt: 1000, by: "ada" });
  const other = guestInitWriteFlow({ ...base, group: "g-res", script: "true" });
  assert.deepEqual(other, { ok: false, status: 400, error: "a first-run script belongs to an external group" });
  assert.equal((guestInitWriteFlow({ ...base, group: "nope", script: "true" }) as { status: number }).status, 404);
});

test("an instance that cannot isolate conversations refuses the write", () => {
  const r = guestInitWriteFlow({ ...base, unavailable: "needs the privileged deployment", group: "g-ext", script: "true" });
  assert.deepEqual(r, { ok: false, status: 409, error: "needs the privileged deployment" });
});

test("an empty script removes the script, not what it replaced; one row per group", () => {
  const first = guestInitWriteFlow({ ...base, group: "g-ext", script: "one" });
  assert.ok(first.ok);
  const second = guestInitWriteFlow({ ...base, list: first.ok ? first.list : [], group: "g-ext", script: "two", now: 2000 });
  assert.ok(second.ok && second.list.length === 1 && second.list[0].script === "two");
  const gone = guestInitWriteFlow({ ...base, list: second.ok ? second.list : [], group: "g-ext", script: "  ", now: 3000 });
  assert.ok(gone.ok && gone.init === null && gone.list.length === 1);
  const list = gone.ok ? gone.list : [];
  // Nothing to run any more — and the removal can still be undone.
  assert.equal(guestInitOf(list, "g-ext"), null);
  assert.deepEqual(guestInitRowOf(list, "g-ext")?.history?.map((v) => v.script), ["two", "one"]);
  assert.equal(normalizeGuestInits(JSON.parse(JSON.stringify(list))).length, 1, "the emptied row survives a reload");
  // Removing what was never there writes nothing.
  assert.deepEqual(guestInitWriteFlow({ ...base, group: "g-ext", script: "" }), { ok: true, list: [], init: null });
});

test("every write keeps the text it replaces, who wrote it, and a bounded number of them", () => {
  let list: GuestInit[] = [];
  for (let i = 0; i < GUEST_INIT_HISTORY_KEPT + 3; i++) {
    const w = guestInitWriteFlow({ ...base, list, group: "g-ext", script: `v${i}`, by: i % 2 ? "remote" : "ada", ...(i % 2 ? { via: "peer" as const } : {}), now: i });
    assert.ok(w.ok);
    list = w.ok ? w.list : [];
  }
  const row = guestInitRowOf(list, "g-ext")!;
  assert.equal(row.script, `v${GUEST_INIT_HISTORY_KEPT + 2}`);
  assert.equal(row.history?.length, GUEST_INIT_HISTORY_KEPT);
  assert.deepEqual(row.history?.[0], { script: `v${GUEST_INIT_HISTORY_KEPT + 1}`, updatedAt: GUEST_INIT_HISTORY_KEPT + 1, by: "remote", via: "peer" });
  assert.equal(row.history?.[1].via, undefined);
  // Writing the same text again is not a version.
  const same = guestInitWriteFlow({ ...base, list, group: "g-ext", script: row.script, now: 99 });
  assert.deepEqual(same.ok && guestInitRowOf(same.list, "g-ext")?.history, row.history);
});

test("the runs outlive an edit, each tied to the text that ran, and are bounded", () => {
  let list: GuestInit[] = [{ group: "g-ext", script: "old", updatedAt: 7, by: "ada" }];
  for (let i = 0; i < GUEST_INIT_RUNS_KEPT + 2; i++)
    list = withInitRun(list, "g-ext", { at: i, ok: true, conversation: "tg-7", ms: 1, code: 0 });
  assert.equal(list[0].runs?.length, GUEST_INIT_RUNS_KEPT);
  assert.equal(list[0].runs?.[0].at, GUEST_INIT_RUNS_KEPT + 1);
  assert.equal(list[0].runs?.[0].scriptAt, 7);
  const edited = guestInitWriteFlow({ ...base, list, group: "g-ext", script: "new" });
  const row = edited.ok ? guestInitRowOf(edited.list, "g-ext") : null;
  assert.equal(row?.last, undefined);
  assert.equal(row?.runs?.length, GUEST_INIT_RUNS_KEPT);
  assert.ok(row!.runs!.every((r) => r.scriptAt === 7 && r.scriptAt !== row!.updatedAt));
});

test("what is kept of stderr is its end, cut short, with what the script held blanked", () => {
  const out = ["one", "two", "three", "four", "", "+ curl -H 'Authorization: Bearer tok-abcdef123'", "x".repeat(300), "done   "].join("\n");
  const tail = stderrTail(out, ["tok-abcdef123", "abc"]);
  const lines = tail.split("\n");
  assert.equal(lines.length, 5);
  assert.equal(lines[0], "three");
  assert.equal(lines[2], "+ curl -H 'Authorization: Bearer [redacted]'");
  assert.equal(lines[3].length, 201);
  assert.equal(lines[4], "done");
  // A value too short to be a credential would blank ordinary words.
  assert.equal(stderrTail("abc is fine", ["abc"]), "abc is fine");
  assert.equal(stderrTail(""), "");
});

test("an admin reads and writes it; among machines, only an admin-scope peer in the group", () => {
  const no = { agent: false, peerScope: null, peerSeesGroup: false, adminPerson: false, browser: false };
  // A person: unchanged.
  assert.deepEqual(guestInitAccess({ ...no, write: false, adminPerson: true }), { ok: true, via: "person" });
  assert.deepEqual(guestInitAccess({ ...no, write: true, adminPerson: true, browser: true }), { ok: true, via: "person" });
  assert.equal(guestInitAccess({ ...no, write: true, adminPerson: true }).ok, false);
  assert.equal(guestInitAccess({ ...no, write: false }).ok, false);
  // The admin-scope peer, for a group it can see.
  for (const write of [false, true])
    assert.deepEqual(guestInitAccess({ ...no, write, peerScope: "admin", peerSeesGroup: true }), { ok: true, via: "peer" });
  assert.equal(guestInitAccess({ ...no, write: false, peerScope: "admin" }).ok, false);
  // Reduced rights: neither read nor write.
  for (const peerScope of ["member", "restricted"] as const)
    for (const write of [false, true])
      assert.equal(guestInitAccess({ ...no, write, peerScope, peerSeesGroup: true }).ok, false);
  // An agent's own key never, whatever else the request claims.
  for (const write of [false, true]) {
    const v = guestInitAccess({ write, agent: true, peerScope: "admin", peerSeesGroup: true, adminPerson: true, browser: true });
    assert.equal(v.ok, false);
    assert.match(v.ok ? "" : v.error, /admin-scope peer/);
  }
});

test("the last run is forgotten when the text changes, kept when it does not", () => {
  // `scriptAt` is stamped from the row: the text this run ran.
  const run = { at: 5, ok: false, conversation: "wa-33600000000", ms: 12, detail: "exit 1: boom", scriptAt: 1 };
  const list = withInitRun([{ group: "g-ext", script: "old", updatedAt: 1, by: "ada" }], "g-ext", run);
  assert.deepEqual(guestInitOf(list, "g-ext")?.last, run);
  const same = guestInitWriteFlow({ ...base, list, group: "g-ext", script: "old" });
  assert.deepEqual(same.ok && same.init?.last, run);
  const changed = guestInitWriteFlow({ ...base, list, group: "g-ext", script: "new" });
  assert.equal(changed.ok && changed.init?.last, undefined);
});

test("the store drops malformed rows and the rows of deleted groups", () => {
  const list = normalizeGuestInits([
    { group: "g-ext", script: "true", updatedAt: 3, by: "ada", last: { at: 1, ok: true, conversation: "tg-7", ms: 4 } },
    { group: "g-ext", script: "duplicate" },
    { group: "", script: "true" },
    { group: "g-2", script: "   " },
    { group: "g-3", script: 5 },
    null,
  ]);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].last, { at: 1, ok: true, conversation: "tg-7", ms: 4 });
  assert.deepEqual(normalizeGuestInits("nope"), []);
  assert.deepEqual(withoutStaleInits(list, [{ id: "other" }]), []);
  assert.equal(withoutStaleInits(list, [{ id: "g-ext" }]).length, 1);
});

test("the environment is an allow-list, then the secrets, then the run, then the drop user", () => {
  const env = guestInitEnv({
    base: { PATH: "/usr/bin", HOME: "/root", SHADOK_GUI_PASSWORD: "x", GH_TOKEN: "t", LANG: "C" },
    secrets: { API_KEY: "k", HOME: "/elsewhere", SHADOK_GUEST_KEY: "forged" },
    user: "sk-xabc",
    home: "/home/sk-xabc",
    group: "g-ext",
    conversation: "wa-33600000000",
    door: "whatsapp",
    dir: "/home/sk-xabc/wa-33600000000",
    session: { id: "s-1", port: "3789", key: "s-1.mac" },
  });
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.LANG, "C");
  assert.equal(env.API_KEY, "k");
  // Nothing of the server's own leaks through.
  assert.equal(env.SHADOK_GUI_PASSWORD, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  // A secret cannot rename the conversation nor move the home.
  assert.equal(env.SHADOK_GUEST_KEY, "wa-33600000000");
  assert.equal(env.HOME, "/home/sk-xabc");
  assert.equal(env.USER, "sk-xabc");
  assert.equal(env.SHADOK_GUEST_DOOR, "whatsapp");
  assert.equal(env.SHADOK_GROUP_ID, "g-ext");
  assert.equal(env.SHADOK_GUEST_DIR, "/home/sk-xabc/wa-33600000000");
  // A door that said nothing about the person: set, and empty.
  assert.equal(env.SHADOK_GUEST_NAME, "");
  assert.equal(env.SHADOK_GUEST_PHONE, "");
  // The agent it prepares: what the scheduler and webhook scripts read.
  assert.equal(env.SHADOK_SESSION_ID, "s-1");
  assert.equal(env.SHADOK_PORT, "3789");
  assert.equal(env.SHADOK_SESSION_KEY, "s-1.mac");
});

test("the script is told who wrote, as one line of data a secret cannot replace", () => {
  const env = guestInitEnv({
    base: {},
    secrets: { SHADOK_GUEST_NAME: "forged", SHADOK_GUEST_PHONE: "forged" },
    user: null,
    home: null,
    group: "g-ext",
    conversation: "wa-100000000000002@lid",
    door: "whatsapp",
    dir: "/tmp/x",
    name: "  Ada\n$(id) \u0000Lovelace ",
    phone: "33600000000",
    session: { id: "s-1", port: "3789", key: "s-1.mac" },
  });
  assert.equal(env.SHADOK_GUEST_NAME, "Ada $(id) Lovelace");
  assert.equal(env.SHADOK_GUEST_PHONE, "33600000000");
  // Not text, or far too long: unknown, or cut — never a throw.
  assert.equal(cleanGuestFact(42), "");
  assert.equal(cleanGuestFact(undefined), "");
  assert.equal(cleanGuestFact("x".repeat(500)).length, 128);
});

test("the script reads the person's name without the shell ever parsing it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guest-init-name-"));
  const env = guestInitEnv({
    base: { PATH: process.env.PATH },
    secrets: {},
    user: null,
    home: null,
    group: "g-ext",
    conversation: "tg-7",
    door: "telegram",
    dir,
    name: 'Ada "$(touch pwned)" `touch pwned`',
    session: { id: "s-1", port: "3789", key: "s-1.mac" },
  });
  const r = await runInitScript({ cmd: "sh", argv: ["-c", 'printf "%s" "$SHADOK_GUEST_NAME" > who'], cwd: dir, env });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(dir, "who"), "utf8"), 'Ada "$(touch pwned)" `touch pwned`');
  assert.equal(fs.existsSync(path.join(dir, "pwned")), false);
});

test("the script runs under the conversation's user, and is never spliced with its id", () => {
  const cmd = guestInitCommand("sk-xabc", "echo hi");
  assert.equal(cmd.cmd, "setpriv");
  assert.deepEqual(cmd.argv.slice(-3), ["sh", "-c", "echo hi"]);
  assert.ok(cmd.argv.includes("sk-xabc"));
  assert.deepEqual(guestInitCommand(null, "echo hi"), { cmd: "sh", argv: ["-c", "echo hi"] });
});

test("the exit code decides: a silent non-zero exit is a failure", () => {
  const base = { code: 0, timedOut: false, stderr: "", timeoutMs: 60_000 };
  assert.deepEqual(initOutcome({ ...base, stderr: "warning on stderr" }), { ok: true });
  assert.deepEqual(initOutcome({ ...base, code: 1 }), { ok: false, detail: "exit 1" });
  assert.deepEqual(initOutcome({ ...base, code: 1, stderr: "no such host\nmore" }), { ok: false, detail: "exit 1: no such host" });
  // A timeout is said as one, whatever the kill left behind.
  assert.deepEqual(initOutcome({ ...base, code: null, timedOut: true, stderr: "half a line" }), { ok: false, detail: "timed out after 60s" });
  assert.deepEqual(initOutcome({ ...base, code: null, spawnError: "spawn setpriv ENOENT\nstack" }), { ok: false, detail: "spawn setpriv ENOENT" });
  assert.deepEqual(initOutcome({ ...base, code: null }), { ok: false, detail: "killed" });
});

test("the panel is shown the script and its last run, or blanks", () => {
  assert.deepEqual(publicGuestInit(null), { script: "", updatedAt: null, by: null, via: null, last: null, runs: [], versions: 0 });
  const init: GuestInit = { group: "g", script: "true", updatedAt: 9, by: "ada", history: [{ script: "false", updatedAt: 3, by: "ada" }] };
  assert.deepEqual(publicGuestInit(init), { script: "true", updatedAt: 9, by: "ada", via: null, last: null, runs: [], versions: 1 });
  // The earlier texts only when asked for.
  assert.deepEqual(publicGuestInit(init, { history: true }).history, init.history);
});

test("the wire code is the one the bridges read", () => {
  assert.equal(GUEST_INIT_CODE, "guest-init");
  assert.equal(GUEST_INIT_CODE, CODE_FROM_ADMIT);
});

// ── The registry mark ───────────────────────────────────────────────────

const ROWS: ExternalUserRow[] = [
  { user: "sk-xaaa", unit: "g-ext/wa-33600000000", createdAt: 1 },
  { user: "sk-xbbb", unit: "g-ext/tg-7", createdAt: 2 },
];

test("the debt is marked on one conversation and dropped on success", () => {
  const marked = withInitPending(ROWS, "sk-xaaa");
  assert.equal(marked[0].init, "pending");
  assert.equal(marked[1].init, undefined);
  const done = withInitDone(marked, "sk-xaaa");
  assert.deepEqual(done, ROWS);
  assert.ok(!("init" in done[0]));
});

test("a mangled mark still reads as owed, and an old row as nothing owed", () => {
  const rows = normalizeExternalUsers([
    { user: "sk-xaaa", unit: "g-ext/wa-33600000000", createdAt: 1, init: true },
    { user: "sk-xbbb", unit: "g-ext/tg-7", createdAt: 2 },
  ]);
  assert.equal(rows[0].init, "pending");
  assert.equal(rows[1].init, undefined);
});

// ── A real shell (no drop: a test machine has no root) ──────────────────

function run(script: string, env: Record<string, string>, cwd: string, timeoutMs = 5000) {
  return runInitScript({ ...guestInitCommand(null, script), cwd, env, timeoutMs });
}

test("a real run: its folder, its variables, and an id that is data, not code", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guest-init-"));
  // A conversation name built to break out of a spliced command line.
  const hostile = 'x"; touch pwned; echo "';
  const env = guestInitEnv({
    base: { PATH: process.env.PATH },
    secrets: { API_KEY: "k" },
    user: null,
    home: null,
    group: "g-ext",
    conversation: hostile,
    door: "widget",
    dir,
    session: { id: "s-1", port: "3789", key: "s-1.mac" },
  });
  const ok = await run('printf "%s|%s|%s" "$SHADOK_GUEST_KEY" "$SHADOK_GUEST_DOOR" "$API_KEY" > who', env, dir);
  assert.deepEqual(ok, { ok: true, code: 0, stderr: "" });
  assert.equal(fs.readFileSync(path.join(dir, "who"), "utf8"), `${hostile}|widget|k`);
  // Exit 0 while saying it prepared nothing: the run a maintainer must see.
  const hollow = await run("echo skipped: old client >&2", env, dir);
  assert.deepEqual(hollow, { ok: true, code: 0, stderr: "skipped: old client\n" });
  assert.equal(fs.existsSync(path.join(dir, "pwned")), false);
  const bad = await run("echo cannot reach it >&2; exit 3", env, dir);
  assert.deepEqual(bad, { ok: false, detail: "exit 3: cannot reach it", code: 3, stderr: "cannot reach it\n" });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the deadline holds even when the script leaves children behind", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guest-init-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  const started = Date.now();
  // A background child that would write later, and a foreground one the shell
  // waits on: both hold the output pipe open past the shell's own death.
  const slow = await run("(sleep 2; touch late) & sleep 30", env, dir, 400);
  assert.deepEqual(slow, { ok: false, detail: "timed out after 0s", code: null, stderr: "" });
  assert.ok(Date.now() - started < 1500, `answered in ${Date.now() - started}ms`);
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(fs.existsSync(path.join(dir, "late")), false, "the background child was killed with its group");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a shell that cannot be started is a failure, not a hang", async () => {
  const r = await runInitScript({ cmd: "/nonexistent/shell", argv: [], cwd: os.tmpdir(), env: {}, timeoutMs: 2000 });
  assert.equal(r.ok, false);
});

// ── Wiring: prose a refactor can quietly undo ───────────────────────────

const SERVER = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");

test("the script runs once the agent and its channel exist, and `ready` waits for it", () => {
  const created = SERVER.indexOf("session = await createSession(");
  const held = SERVER.indexOf("if (!initOwed) send(readyMsg);");
  const stored = SERVER.indexOf("pendingCtx.delete(id);\n          if (initOwed");
  const prepared = SERVER.indexOf("const prepared = await prepareConversation(");
  assert.ok(created > 0 && held > created && stored > held && prepared > stored);
  const tail = SERVER.slice(prepared, prepared + 1400);
  assert.match(tail, /if \(!prepared\.ok\) \{\s+session = null;\s+return fail\(prepared\.why, GUEST_INIT_CODE\);\s+\}\s+send\(readyMsg\);/);
  // The failing client is not told "stopped": to a bridge that means the
  // conversation was closed by someone.
  assert.match(tail, /live\.clients\.delete\(ws\);\s+await endChannel\(id\);/);
  // Asked on a resume too: the debt is read off the registry, not off `resumed`.
  assert.match(SERVER, /const owedConv = spawnConv \?\? guestConversationKey\(storedRow\);/);
});

test("the debt is written with the mint, and a failure closes the agent then erases the account", () => {
  assert.match(SERVER, /saveExternalUsers\(guestInitOf\(loadGuestInits\(\), g\.id\) \? withInitPending\(minted, r\.user\) : minted\)/);
  const fn = SERVER.slice(SERVER.indexOf("async function prepareConversation("), SERVER.indexOf("Task 16 — the invite→provision hook"));
  assert.match(fn, /if \(!row \|\| row\.init !== "pending"\) return \{ ok: true \}/);
  assert.match(fn, /await run\.closeAgent\(\)\.catch\(\(\) => \{\}\);\s+await retireConversationUser\(row\);\s+return \{ ok: false/);
  // Never the server's own user: the command is built for the conversation's.
  assert.match(fn, /guestInitCommand\(run\.user, cfg\.script\)/);
});

test("while the script runs, its agent's key is boxed to that one session", () => {
  const fn = SERVER.slice(SERVER.indexOf("async function prepareConversation("), SERVER.indexOf("Task 16 — the invite→provision hook"));
  assert.match(fn, /preparingSessions\.add\(run\.sessionId\);[\s\S]*?\.finally\(\(\) =>\s+preparingSessions\.delete\(run\.sessionId\),?\s+\)/);
  assert.match(SERVER, /boxed: !!guestConversationOf\(ch, loadTgOwner\(\)\) \|\| preparingSessions\.has\(id\)/);
  assert.match(SERVER, /return p\.guest \|\| !preparingSessions\.has\(id\) \? p : \{ \.\.\.p, guest: `init:\$\{id\}` \};/);
});

test("both routes ask the one rule who is calling, before they do anything", () => {
  assert.match(SERVER, /app\.get\("\/groups\/init", \(req, res\) => \{\s+const group = [^\n]+\n\s+if \(!guestInitCaller\(req, res, false, group\)\) return;/);
  assert.match(SERVER, /const me = guestInitCaller\(req, res, true, group\);\s+if \(!me\) return;\s+const flow = guestInitWriteFlow\(/);
  const fn = SERVER.slice(SERVER.indexOf("function guestInitCaller("), SERVER.indexOf('app.get("/groups/init"'));
  // A person keeps the admin gate (browser-only on a write); a machine is
  // judged by `guestInitAccess`, an agent's key checked before any peer token.
  assert.match(fn, /accountAdmin\(req, res, write,/);
  assert.match(fn, /const agent = !!agentPrincipal\(req\);\s+const prow = agent \? null : peerRow\(req\);/);
  assert.match(fn, /canSeeGroup\(g, viewerFor\(/);
});

test("a kept run carries its exit code and a blanked end of stderr", () => {
  const fn = SERVER.slice(SERVER.indexOf("async function prepareConversation("), SERVER.indexOf("Task 16 — the invite→provision hook"));
  assert.match(fn, /const held = \[\.\.\.Object\.values\(secrets\), env\.SHADOK_SESSION_KEY\];/);
  assert.match(fn, /stderrTail\(outcome\.stderr, held\)/);
  assert.match(fn, /code: outcome\.code,/);
});

test("every bridge closes on the refusal and tells the person to write again", () => {
  const WA = fs.readFileSync(new URL("../src/wa-bridge.ts", import.meta.url), "utf8");
  const TG = fs.readFileSync(new URL("../src/telegram.ts", import.meta.url), "utf8");
  assert.match(WA, /if \(m\.code === GUEST_INIT_CODE\) noticeTo\(b\.to, "error"\)/);
  assert.match(TG, /if \(m\.code === GUEST_INIT_CODE\) \{[\s\S]*?sendOps\(b, "⚠️ " \+ m\.message, "error"\);[\s\S]*?ws\.close\(\)/);
});

test("a mint decides and saves on the registry as it is AFTER the provisioning, never the snapshot before it", () => {
  // The provisioning awaits seconds; saving the earlier snapshot erased any
  // row written meanwhile — two agents spawned together into an external
  // group, and the first one's first-run debt vanished with its row.
  const fn = SERVER.slice(SERVER.indexOf("async function ensureExternalUser("), SERVER.indexOf("const preparingSessions"));
  const provisioned = fn.indexOf("await provisionOsUserFor(g, conversation);");
  const reread = fn.indexOf("const fresh = loadExternalUsers();");
  assert.ok(provisioned > 0 && reread > provisioned, "the registry is read again after the await");
  assert.match(fn.slice(reread), /externalUserVerdict\(fresh,/);
  assert.match(fn.slice(reread), /withExternalUser\(fresh, now\.row\)/);
  assert.doesNotMatch(fn.slice(provisioned), /withExternalUser\(rows,/, "never the pre-await snapshot");
});

test("a new agent that owes no run, in a group with a script, leaves a run saying why", () => {
  const at = SERVER.indexOf("if (!initOwed) send(readyMsg);");
  const block = SERVER.slice(at, at + 1800);
  assert.match(block, /if \(!initOwed && !resumed && spawnConv && owedGroup\?\.nature === "external"\)/);
  assert.match(block, /guestInitOf\(loadGuestInits\(\), owedGroup\.id\)/);
  assert.match(block, /withInitRun\(loadGuestInits\(\), owedGroup\.id, \{[\s\S]*?ok: false,[\s\S]*?detail: `not run: \$\{why\}`/);
});
