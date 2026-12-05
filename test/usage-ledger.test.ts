import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BucketSet,
  ingestLines,
  ledgerWindows,
  activeSessions,
  granularityFor,
  isInstanceDir,
  encodeProjectDir,
  sessionScope,
  listTranscripts,
  UsageLedgerStore,
  MIN5,
  HOUR,
  DAY,
  type FileState,
} from "../src/usage-ledger.js";
import type { Group, Viewer } from "../src/groups.js";
import type { Channel } from "../src/channels.js";

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const line = (id: string, at: number, u: Partial<Record<string, number>>, model = "claude-opus-5-5") =>
  JSON.stringify({
    type: "assistant",
    timestamp: new Date(at).toISOString(),
    message: { id, model, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...u } },
  });
const fresh = (): FileState => ({ off: 0, recent: [] });
const all = () => true;

test("each message counts once, whatever the number of lines it spans (last record wins)", () => {
  const set = new BucketSet();
  const st = fresh();
  ingestLines(
    [
      line("m1", NOW - 60_000, { input_tokens: 10, output_tokens: 1 }),
      line("m1", NOW - 60_000, { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 1000 }),
      line("m2", NOW - 30_000, { input_tokens: 5, cache_creation_input_tokens: 200 }),
      '{"type":"user","message":{"content":"hi"}}',
      "not json",
    ],
    "s1",
    st,
    set,
    NOW,
  );
  const w = ledgerWindows(set.values(), NOW, all).h1;
  assert.deepEqual([w.input, w.output, w.cacheRead, w.cacheCreation, w.tokens], [15, 50, 1000, 200, 1265]);
});

test("a replacement arriving in a LATER sweep still replaces rather than adds", () => {
  const set = new BucketSet();
  const st = fresh();
  ingestLines([line("m1", NOW - 60_000, { output_tokens: 1 })], "s1", st, set, NOW);
  ingestLines([line("m1", NOW - 60_000, { output_tokens: 9 })], "s1", st, set, NOW + 1000);
  assert.equal(ledgerWindows(set.values(), NOW, all).h1.output, 9);
});

test("synthetic messages carry no request and are not counted", () => {
  const set = new BucketSet();
  ingestLines([line("x", NOW - 1000, { input_tokens: 99 }, "<synthetic>")], "s1", fresh(), set, NOW);
  assert.equal(ledgerWindows(set.values(), NOW, all).h1.tokens, 0);
});

test("buckets coarsen with age, and compaction keeps every total", () => {
  assert.equal(granularityFor(HOUR), MIN5);
  assert.equal(granularityFor(10 * DAY), HOUR);
  assert.equal(granularityFor(200 * DAY), DAY);
  const set = new BucketSet();
  const st = fresh();
  for (let k = 0; k < 50; k++) ingestLines([line("m" + k, NOW - k * 7 * MIN5, { input_tokens: 1 })], "s1", st, set, NOW);
  const before = ledgerWindows(set.values(), NOW, all).d30.input;
  const n = set.values().length;
  set.compact(NOW + 20 * DAY);
  assert.ok(set.values().length < n, "aged buckets merge");
  assert.equal(ledgerWindows(set.values(), NOW, all).d30.input, before);
});

test("windows nest, and usage older than 30 days is out of every window", () => {
  const set = new BucketSet();
  const st = fresh();
  ingestLines(
    [
      line("a", NOW - 10 * 60_000, { output_tokens: 1 }),
      line("b", NOW - 5 * HOUR, { output_tokens: 10 }),
      line("c", NOW - 3 * DAY, { output_tokens: 100 }),
      line("d", NOW - 20 * DAY, { output_tokens: 1000 }),
      line("e", NOW - 40 * DAY, { output_tokens: 10000 }),
    ],
    "s1",
    st,
    set,
    NOW,
  );
  const w = ledgerWindows(set.values(), NOW, all);
  assert.deepEqual([w.h1.output, w.h24.output, w.d7.output, w.d30.output], [1, 11, 111, 1111]);
});

test("the cost is priced per model; an unknown model marks it partial", () => {
  const set = new BucketSet();
  const st = fresh();
  ingestLines([line("a", NOW - 1000, { output_tokens: 1_000_000 }), line("b", NOW - 1000, { output_tokens: 5 }, "mystery")], "s1", st, set, NOW);
  const w = ledgerWindows(set.values(), NOW, all).h1;
  assert.equal(w.costUSD, 20);
  assert.equal(w.costPartial, true);
});

test("instance dirs: exact cwds and the worktree bases, never a stranger's project", () => {
  const exact = new Set([encodeProjectDir("/srv/app")]);
  const prefixes = [encodeProjectDir("/root/.shadok-ai/worktrees")];
  assert.ok(isInstanceDir("-srv-app", exact, prefixes));
  assert.ok(isInstanceDir("-root--shadok-ai-worktrees-app-ab12", exact, prefixes));
  assert.ok(!isInstanceDir("-srv-app-other", exact, prefixes));
  assert.ok(!isInstanceDir("-home-someone-elsewhere", exact, prefixes));
});

const g = (id: string, members: string[], nature = "private"): Group => ({ id, name: id, members, nature } as unknown as Group);
const ch = (sessionId: string, group?: string): Channel => ({ sessionId, cwd: "/x", group } as Channel);

test("scope: open agents as visibleChannels; closed ones by the group they were last in", () => {
  const groups = [g("ga", ["ann"]), g("gb", ["bob"])];
  const ann: Viewer = { name: "ann", role: "member" } as Viewer;
  const inc = sessionScope([ch("open-a", "ga"), ch("open-b", "gb")], { "closed-a": { group: "ga" }, "closed-b": { group: "gb" }, "closed-commons": { group: null } }, groups, ann, null, () => true);
  assert.deepEqual(
    ["open-a", "open-b", "closed-a", "closed-b", "closed-commons"].map(inc),
    [true, false, true, false, true],
  );
});

test("scope: a session never seen as an agent counts only for a viewer who sees every group", () => {
  const groups = [g("ga", ["ann"]), g("gb", ["bob"])];
  const ann: Viewer = { name: "ann", role: "admin" } as Viewer;
  assert.equal(sessionScope([], {}, groups, ann, null, () => true)("unknown"), false);
  assert.equal(sessionScope([], {}, [g("ga", ["ann"])], ann, null, () => true)("unknown"), true);
  // A restricted peer sees only its own live agents, never history.
  assert.equal(sessionScope([], {}, [], ann, "peer1", () => true)("unknown"), false);
});

test("store: backfills from disk once, then reads only what was appended", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ul-"));
  const dir = path.join(home, ".claude", "projects", encodeProjectDir("/srv/app"));
  fs.mkdirSync(path.join(dir, "s1", "subagents"), { recursive: true });
  const t = Date.now() - 60_000;
  fs.writeFileSync(path.join(dir, "s1.jsonl"), line("m1", t, { input_tokens: 3 }) + "\n");
  fs.writeFileSync(path.join(dir, "s1", "subagents", "agent-x.jsonl"), line("k1", t, { input_tokens: 4 }) + "\n");
  // A stranger's project on the same machine.
  fs.mkdirSync(path.join(home, ".claude", "projects", "-elsewhere"), { recursive: true });
  fs.writeFileSync(path.join(home, ".claude", "projects", "-elsewhere", "z.jsonl"), line("z", t, { input_tokens: 1000 }) + "\n");
  const exact = new Set([encodeProjectDir("/srv/app")]);
  const list = () => listTranscripts(home, exact, []);
  const file = path.join(home, "ledger.json");
  const store = new UsageLedgerStore(file);
  await store.sweep(list, { s1: { name: "one", group: null } });
  assert.equal(store.ledger.backfilled, true);
  assert.equal(ledgerWindows(store.buckets(), Date.now(), all).h1.input, 7, "main + subagent, attributed to s1, stranger excluded");
  assert.equal(activeSessions(store.buckets(), Date.now(), all), 1);
  // A partial line is left for the next sweep; a complete one is counted once.
  fs.appendFileSync(path.join(dir, "s1.jsonl"), line("m2", t, { input_tokens: 10 }).slice(0, 20));
  await store.sweep(list, {});
  assert.equal(ledgerWindows(store.buckets(), Date.now(), all).h1.input, 7);
  fs.writeFileSync(path.join(dir, "s1.jsonl"), line("m1", t, { input_tokens: 3 }) + "\n" + line("m2", t, { input_tokens: 10 }) + "\n");
  await store.sweep(list, {});
  assert.equal(ledgerWindows(store.buckets(), Date.now(), all).h1.input, 17);
  // The transcript disappears (Claude Code's cleanup): the usage stays, on reload too.
  fs.rmSync(dir, { recursive: true });
  await store.sweep(list, {});
  const reloaded = new UsageLedgerStore(file);
  assert.equal(ledgerWindows(reloaded.buckets(), Date.now(), all).h1.input, 17);
  assert.deepEqual(reloaded.ledger.files, {});
  assert.equal(reloaded.ledger.sessions.s1?.name, "one");
});
