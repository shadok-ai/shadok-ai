import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  filesAccessVerdict,
  folderRelPath,
  listArgv,
  parseListOutput,
  tarCreateArgv,
  tarExtractArgv,
} from "../src/agent-files.js";

const child = { sessionId: "c1", parent: "p1", createdByPeer: "bench" };

test("a restricted peer reaches only the agents it created — whatever it could otherwise see", () => {
  assert.deepEqual(filesAccessVerdict(child, { peer: "bench" }, false), { ok: true }, "ownership alone, like resume/stop/diff");
  const other = filesAccessVerdict(child, { peer: "elsewhere" }, true);
  assert.equal(other.ok, false, "a restricted peer is no member, whatever mayAct says");
  assert.equal(!other.ok && other.status, 403);
});

test("a member peer reads the agents of a group it belongs to, never a stranger's conversation", () => {
  const groupAgent = { sessionId: "g1" };
  // Added to the group by name, like a person: it reads what a member reads.
  assert.deepEqual(filesAccessVerdict(groupAgent, { peer: "partner", peerMember: true }, true), { ok: true });
  // ...within the group boundary only.
  assert.equal(filesAccessVerdict(groupAgent, { peer: "partner", peerMember: true }, false).ok, false);
  // An external group's conversation is the creator's alone, member or not:
  // a bench reading real patients' conversations is what the rule prevents.
  const patient = { sessionId: "x1", external: true };
  const refused = filesAccessVerdict(patient, { peer: "partner", peerMember: true }, true);
  assert.equal(refused.ok, false);
  assert.match(!refused.ok ? refused.error : "", /external group/);
  assert.deepEqual(filesAccessVerdict({ ...patient, createdByPeer: "partner" }, { peer: "partner", peerMember: true }, true), { ok: true }, "its own test agent there, still");
});

test("an agent reaches its own children, and only inside the group boundary", () => {
  assert.deepEqual(filesAccessVerdict(child, { agent: "p1" }, true), { ok: true });
  assert.equal(filesAccessVerdict(child, { agent: "p1" }, false).ok, false, "a parent link is no key into another group");
  assert.equal(filesAccessVerdict(child, { agent: "sibling" }, true).ok, false);
  assert.equal(filesAccessVerdict({ sessionId: "c2" }, { agent: "p1" }, true).ok, false);
});

test("a person keeps the cockpit's own rule; nobody else gets in", () => {
  assert.deepEqual(filesAccessVerdict(child, { person: true }, true), { ok: true });
  assert.equal(filesAccessVerdict(child, { person: true }, false).ok, false);
  assert.equal(filesAccessVerdict(child, {}, true).ok, false, "an unidentified caller is nobody");
  const missing = filesAccessVerdict(undefined, { person: true }, true);
  assert.equal(!missing.ok && missing.status, 404);
});

test("folderRelPath: inside the folder, or refused", () => {
  assert.equal(folderRelPath(undefined), ".");
  assert.equal(folderRelPath(""), ".");
  assert.equal(folderRelPath("./"), ".");
  assert.equal(folderRelPath("a//b/./c/"), "a/b/c");
  for (const bad of ["/etc", "../x", "a/../../b", "a/..", "-rf", "a/-x", "a\0b", 7, "x".repeat(1025)])
    assert.equal(folderRelPath(bad), null, String(bad).slice(0, 20));
});

test("every command runs as the agent's user when there is one", () => {
  for (const { cmd, argv } of [listArgv("sk-x1", "/home/sk-x1/ag", "."), tarCreateArgv("sk-x1", "/r", "a"), tarExtractArgv("sk-x1", "/r", "a")]) {
    assert.equal(cmd, "setpriv");
    assert.deepEqual(argv.slice(0, 6), ["--reuid", "sk-x1", "--regid", "sk-x1", "--init-groups", "--"]);
  }
  assert.equal(tarCreateArgv(null, "/r", "a").cmd, "tar", "mono-tenant: the server's own user, as every agent there");
  // Links are listed, never followed.
  assert.ok(listArgv(null, "/r", ".").argv.includes("-P"));
});

test("parseListOutput reads find's records and cuts at the limit", () => {
  const out = "f\t12\t1700000000.4\tb.txt\0d\t4096\t1700000001.0\tdir\0l\t7\t1700000002.0\tdir/link\0garbage\0";
  const { entries, truncated } = parseListOutput(out);
  assert.equal(truncated, false);
  assert.deepEqual(entries.map((e) => [e.path, e.type, e.size, e.mtime]), [
    ["b.txt", "file", 12, 1700000000],
    ["dir", "dir", 4096, 1700000001],
    ["dir/link", "link", 7, 1700000002],
  ]);
  assert.equal(parseListOutput(out, 2).truncated, true);
});

test("a seed round-trips through the real commands, dates kept", () => {
  // The mono-tenant argv (no setpriv) against real tar/find: what the routes run.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-files-"));
  try {
    const src = path.join(tmp, "src");
    fs.mkdirSync(path.join(src, "case"), { recursive: true });
    fs.writeFileSync(path.join(src, "case", "notes.md"), "opened\n");
    const tenDaysAgo = new Date(Date.now() - 10 * 86400_000);
    fs.utimesSync(path.join(src, "case", "notes.md"), tenDaysAgo, tenDaysAgo);
    const tarball = execFileSync("tar", ["-c", "-f", "-", "-C", src, "."]);
    const root = path.join(tmp, "agent");
    fs.mkdirSync(root);
    const x = tarExtractArgv(null, root, "seed");
    execFileSync(x.cmd, x.argv, { input: tarball });
    const landed = path.join(root, "seed", "case", "notes.md");
    assert.equal(fs.readFileSync(landed, "utf8"), "opened\n");
    assert.ok(Math.abs(fs.statSync(landed).mtimeMs - tenDaysAgo.getTime()) < 2000, "the ten days survive");
    const l = listArgv(null, root, "seed");
    const listed = parseListOutput(execFileSync(l.cmd, l.argv, { encoding: "utf8" })).entries.map((e) => e.path);
    assert.deepEqual(listed, ["case", "case/notes.md"]);
    const c = tarCreateArgv(null, root, "seed");
    const back = execFileSync(c.cmd, c.argv);
    const names = execFileSync("tar", ["-t", "-f", "-"], { input: back, encoding: "utf8" });
    assert.match(names, /seed\/case\/notes\.md/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pilotctl builds the creator routes' URLs, encoded", async () => {
  const { agentRouteUrl, buildStartMsg } = await import("../context/agents-skill/pilotctl.mjs");
  assert.equal(agentRouteUrl("http://h", "abc", "transcript"), "http://h/agents/abc/transcript");
  assert.equal(agentRouteUrl("http://h", "abc", "transcript", { format: "turns" }), "http://h/agents/abc/transcript?format=turns");
  assert.equal(agentRouteUrl("http://h", "a/b", "files", { path: "x y/z", list: "1", out: undefined }), "http://h/agents/a%2Fb/files?path=x+y%2Fz&list=1");
  assert.throws(() => agentRouteUrl("http://h", "", "files"), /usage/);
  assert.equal(buildStartMsg({ group: "g1" }, {}).group, "g1");
});

test("the routes are wired to the verdict, the agent's user, and the restricted-peer door", () => {
  const SRC = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const target = SRC.slice(SRC.indexOf("function creatorTarget("), SRC.indexOf('app.get("/agents/:id/transcript"'));
  assert.match(target, /filesAccessVerdict\(/);
  assert.match(target, /resolveResumeId\(/, "a prefix id resolves (invariant 17)");
  assert.match(target, /sessionOsUser\(ch!\.sessionId\)/);
  for (const r of ['app.get("/agents/:id/transcript"', 'app.get("/agents/:id/files"', 'app.put("/agents/:id/files"']) {
    const body = SRC.slice(SRC.indexOf(r), SRC.indexOf(r) + 400);
    assert.match(body, /const t = creatorTarget\(req, res\);\s*if \(!t\) return;/, r);
  }
  assert.match(SRC, /\/\^\\\/agents\\\/\[\^\/\]\+\\\/\(transcript\|files\)\$\/\.test\(req\.path\) && peerName\(req\)/);
  // The bug this needed fixed: an external group's agent resolves its user by
  // its conversation, or every file route refuses it.
  const sou = SRC.slice(SRC.indexOf("function sessionOsUser("), SRC.indexOf("function statForOfferAs("));
  assert.match(sou, /guestConversationKey\(ch\)/);
});

test("the transcript's TURNS are read with the agent's rights too, never root's", () => {
  // The file is in the agent's writable HOME: a root read follows a symlink it
  // planted to a neighbour's transcript, which parses perfectly (invariant 60).
  const SRC = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const route = SRC.slice(SRC.indexOf('app.get("/agents/:id/transcript"'), SRC.indexOf('app.get("/agents/:id/files"'));
  const turns = route.slice(route.indexOf('req.query.format === "turns"'), route.indexOf("// Otherwise the raw"));
  assert.match(turns, /if \(!user\) return res\.json\(historyWithOffers\(loadHistory\(/, "root reads only where agents run as the server");
  assert.match(turns, /readAsUserArgv\(user, transcriptFilePath\(/);
  assert.match(turns, /historyFromRaw\(raw\)/);
});

test("historyFromRaw is loadHistory's parser, byte for byte", async () => {
  const { historyFromRaw } = await import("../src/extract.js");
  const raw = [
    JSON.stringify({ type: "user", message: { role: "user", content: "hello" }, uuid: "u1", timestamp: "2026-11-30T10:00:00Z" }),
    "not json",
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "hi" }] }, uuid: "a1", timestamp: "2026-11-30T10:00:01Z" }),
  ].join("\n");
  assert.deepEqual(historyFromRaw(raw).map((t) => [t.role, t.text]), [["user", "hello"], ["assistant", "hi"]]);
});

test("a seed never keeps the archive's mode bits", () => {
  assert.match(tarExtractArgv(null, "/r", ".").argv.join(" "), /--no-same-owner --no-same-permissions/);
});

test("the server says whether the peer is a member and whether the agent is a stranger's", () => {
  const SRC = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const fn = SRC.slice(SRC.indexOf("function creatorTarget("), SRC.indexOf("function streamChildOut("));
  // From the token's scope, never from the request.
  assert.match(fn, /peerMember: scope === "member" \|\| scope === "admin"/);
  assert.match(fn, /const scope = peer \? peerScopeFor\(req\) : null;/);
  // External by the group's nature OR by the channel's own conversation box.
  assert.match(fn, /nature === "external" \|\| !!guestConversationOf\(ch, loadTgOwner\(\)\)/);
  assert.match(fn, /mayActFor\(req, ch\.sessionId\)/);
});
