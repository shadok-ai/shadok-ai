import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  GUEST_INIT_CODE,
  GUEST_INIT_MAX_BYTES,
  cleanInitScript,
  guestInitCommand,
  guestInitEnv,
  guestInitOf,
  guestInitWriteFlow,
  initOutcome,
  normalizeGuestInits,
  publicGuestInit,
  runInitScript,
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

test("an empty script removes the row; one row per group", () => {
  const first = guestInitWriteFlow({ ...base, group: "g-ext", script: "one" });
  assert.ok(first.ok);
  const second = guestInitWriteFlow({ ...base, list: first.ok ? first.list : [], group: "g-ext", script: "two" });
  assert.ok(second.ok && second.list.length === 1 && second.list[0].script === "two");
  const gone = guestInitWriteFlow({ ...base, list: second.ok ? second.list : [], group: "g-ext", script: "  " });
  assert.deepEqual(gone, { ok: true, list: [], init: null });
});

test("the last run is forgotten when the text changes, kept when it does not", () => {
  const run = { at: 5, ok: false, conversation: "wa-33600000000", ms: 12, detail: "exit 1: boom" };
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
  // The agent it prepares: what the scheduler and webhook scripts read.
  assert.equal(env.SHADOK_SESSION_ID, "s-1");
  assert.equal(env.SHADOK_PORT, "3789");
  assert.equal(env.SHADOK_SESSION_KEY, "s-1.mac");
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
  assert.deepEqual(publicGuestInit(null), { script: "", updatedAt: null, by: null, last: null });
  const init: GuestInit = { group: "g", script: "true", updatedAt: 9, by: "ada" };
  assert.deepEqual(publicGuestInit(init), { script: "true", updatedAt: 9, by: "ada", last: null });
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
  assert.deepEqual(ok, { ok: true });
  assert.equal(fs.readFileSync(path.join(dir, "who"), "utf8"), `${hostile}|widget|k`);
  assert.equal(fs.existsSync(path.join(dir, "pwned")), false);
  const bad = await run("echo cannot reach it >&2; exit 3", env, dir);
  assert.deepEqual(bad, { ok: false, detail: "exit 3: cannot reach it" });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the deadline holds even when the script leaves children behind", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "guest-init-"));
  const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  const started = Date.now();
  // A background child that would write later, and a foreground one the shell
  // waits on: both hold the output pipe open past the shell's own death.
  const slow = await run("(sleep 2; touch late) & sleep 30", env, dir, 400);
  assert.deepEqual(slow, { ok: false, detail: "timed out after 0s" });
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

test("both routes are admin-only, and the write is browser-only", () => {
  assert.match(SERVER, /app\.get\("\/groups\/init", \(req, res\) => \{\s+if \(!accountAdmin\(req, res, false,/);
  assert.match(SERVER, /app\.put\("\/groups\/init", \(req, res\) => \{\s+const me = accountAdmin\(req, res, true,/);
});

test("every bridge closes on the refusal and tells the person to write again", () => {
  const WA = fs.readFileSync(new URL("../src/wa-bridge.ts", import.meta.url), "utf8");
  const TG = fs.readFileSync(new URL("../src/telegram.ts", import.meta.url), "utf8");
  assert.match(WA, /if \(m\.code === GUEST_INIT_CODE\) noticeTo\(b\.to, "error"\)/);
  assert.match(TG, /if \(m\.code === GUEST_INIT_CODE\) \{[\s\S]*?sendOps\(b, "⚠️ " \+ m\.message, "error"\);[\s\S]*?ws\.close\(\)/);
});
