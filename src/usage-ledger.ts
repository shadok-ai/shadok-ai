// The instance's token-usage ledger: a compact, durable record of what every
// agent of this instance consumed, that outlives both the agent and its
// transcript.
//
// Why it exists: the instance total used to be summed live over the OPEN
// agents' current transcripts. Closing an agent made its consumption vanish from
// the total, a new session made the previous one vanish, and Claude Code deletes
// transcripts after 30 days (`cleanupPeriodDays`) anyway — so the figure only
// ever under-reported, by an unknown amount. Re-scanning every transcript on
// each open is no answer either: they weigh about a gigabyte a month, almost all
// of it conversation text, for a few dozen bytes of usage per message.
//
// So the server folds the usage into time buckets as transcripts grow, keyed by
// (bucket start, session, model), and keeps a byte offset per transcript so each
// line is read once. The first sweep reads whatever transcripts are still on
// disk — the backfill, bounded by Claude Code's own retention — and from then on
// only the bytes appended since. Buckets get coarser with age (5 min → 1 h →
// 1 day), which keeps a year of history to a few hundred kilobytes.
//
// Pure functions first (tested), then the small IO layer the server drives.

import fs from "node:fs";
import path from "node:path";
import { parseUsage, type TokenUsage } from "./tail.js";
import { messageCostUSD, type TokenStats, type WindowStat } from "./token-stats.js";
import { visibleChannels, canSeeGroup, type Group, type Viewer } from "./groups.js";
import type { Channel } from "./channels.js";

/** One bucket: the usage of one session on one model over [t, t + g). */
export interface Bucket {
  t: number; // bucket start, epoch ms
  g: number; // bucket length, ms
  s: string; // session id the usage is attributed to (a subagent's goes to its parent)
  m: string; // resolved model name ("" when the transcript carries none)
  i: number; // input (not cached)
  o: number; // output
  cw: number; // cache write (cache_creation_input_tokens)
  cr: number; // cache read
}

/** A message already counted, kept so a later record of the SAME message can
 *  replace its contribution instead of adding to it. Claude Code writes one
 *  line per content block, all carrying the message's usage. */
export interface CountedMsg {
  id: string;
  at: number;
  m: string;
  u: TokenUsage;
}

/** How far a transcript has been read. */
export interface FileState {
  off: number; // bytes consumed (always at a line boundary)
  recent: CountedMsg[]; // the last few messages counted, newest last
}

/** What we last knew about a session, so its usage stays attributable — and
 *  correctly SCOPED — once its agent is closed. */
export interface SessionMeta {
  name?: string;
  group?: string | null; // null = commons; absent = never seen as a channel
}

export interface UsageLedger {
  v: 1;
  createdAt: number;
  backfilled: boolean; // the first full sweep finished
  files: Record<string, FileState>;
  buckets: Bucket[];
  sessions: Record<string, SessionMeta>;
}

export const MIN5 = 5 * 60_000;
export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
// The lines of one message are written back to back, so only the last few
// messages can still receive a record; a short list keeps the per-file state
// (persisted for every transcript on disk) to a few hundred bytes.
const RECENT_MAX = 4;

export function emptyLedger(now: number): UsageLedger {
  return { v: 1, createdAt: now, backfilled: false, files: {}, buckets: [], sessions: {} };
}

/** Bucket length for usage of a given age: fine while the short windows (1 h,
 *  24 h) still need it, coarser once only the long ones do. */
export function granularityFor(age: number): number {
  if (age < 2 * DAY) return MIN5;
  if (age < 90 * DAY) return HOUR;
  return DAY;
}

const keyOf = (t: number, s: string, m: string) => `${t}|${s}|${m}`;

/** An indexed, mutable view of the buckets. */
export class BucketSet {
  private map = new Map<string, Bucket>();
  constructor(buckets: Iterable<Bucket> = []) {
    for (const b of buckets) this.merge(b);
  }
  /** Adds `sign` × usage at `at`, in the bucket its age calls for. */
  add(at: number, s: string, m: string, u: TokenUsage, sign: 1 | -1, now: number): void {
    const g = granularityFor(now - at);
    const t = Math.floor(at / g) * g;
    this.merge({ t, g, s, m, i: sign * u.input, o: sign * u.output, cw: sign * u.cacheCreation, cr: sign * u.cacheRead });
  }
  private merge(b: Bucket): void {
    const k = keyOf(b.t, b.s, b.m);
    const cur = this.map.get(k);
    if (!cur) {
      this.map.set(k, { ...b });
      return;
    }
    cur.i += b.i;
    cur.o += b.o;
    cur.cw += b.cw;
    cur.cr += b.cr;
    cur.g = Math.max(cur.g, b.g);
  }
  /** Re-files every bucket that has aged past its granularity into the coarser
   *  one. A replaced message whose old contribution sits in a bucket that has
   *  since been coarsened is subtracted from the right place by `add`, which
   *  re-derives the bucket from the age; compaction keeps that consistent by
   *  always flooring to the same grid. */
  compact(now: number): void {
    const all = [...this.map.values()];
    this.map.clear();
    for (const b of all) {
      const g = Math.max(b.g, granularityFor(now - b.t));
      const t = Math.floor(b.t / g) * g;
      if (b.i === 0 && b.o === 0 && b.cw === 0 && b.cr === 0) continue;
      this.merge({ ...b, t, g });
    }
  }
  values(): Bucket[] {
    return [...this.map.values()];
  }
}

/**
 * Folds transcript lines into the buckets. Returns nothing: `state.recent` and
 * `set` are updated in place. A record of a message already counted REPLACES
 * its earlier contribution (subtract the old, add the new), so the final usage
 * of each message is counted once whatever the number of lines it spans.
 */
export function ingestLines(lines: Iterable<string>, sessionId: string, state: FileState, set: BucketSet, now: number): number {
  let counted = 0;
  for (const line of lines) {
    if (!line.includes('"usage"')) continue; // cheap pre-filter: most lines are content
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e?.type !== "assistant") continue;
    const u = parseUsage(e.message);
    const at = Date.parse(e.timestamp ?? "");
    if (!u || !Number.isFinite(at)) continue;
    const id = String(e.message?.id ?? e.uuid ?? "");
    const m = typeof e.message?.model === "string" ? e.message.model : "";
    if (m === "<synthetic>") continue; // a locally injected message, no request behind it
    const prev = id ? state.recent.find((r) => r.id === id) : undefined;
    if (prev) {
      set.add(prev.at, sessionId, prev.m, prev.u, -1, now);
      prev.at = at;
      prev.m = m;
      prev.u = u;
    } else {
      counted++;
      state.recent.push({ id, at, m, u });
      if (state.recent.length > RECENT_MAX) state.recent.shift();
    }
    set.add(at, sessionId, m, u, 1, now);
  }
  return counted;
}

function emptyWindow(): WindowStat {
  return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokens: 0, costUSD: 0, costPartial: false };
}

/**
 * The four rolling windows, summed from buckets. A bucket counts in a window
 * when its MIDPOINT falls inside it, so a window edge is accurate to half a
 * bucket: ±2.5 min for the last hour and day, ±30 min at 7 days, ±12 h past 90.
 */
export function ledgerWindows(buckets: Iterable<Bucket>, now: number, include: (sessionId: string) => boolean): TokenStats {
  const out: TokenStats = { h1: emptyWindow(), h24: emptyWindow(), d7: emptyWindow(), d30: emptyWindow() };
  const spans: [keyof TokenStats, number][] = [["h1", HOUR], ["h24", DAY], ["d7", 7 * DAY], ["d30", 30 * DAY]];
  for (const b of buckets) {
    const age = now - (b.t + b.g / 2);
    if (age > 30 * DAY || !include(b.s)) continue;
    const u: TokenUsage = { input: b.i, output: b.o, cacheCreation: b.cw, cacheRead: b.cr };
    const cost = messageCostUSD(b.m, u);
    for (const [k, span] of spans) {
      if (age > span) continue;
      const w = out[k];
      w.input += b.i;
      w.output += b.o;
      w.cacheCreation += b.cw;
      w.cacheRead += b.cr;
      w.tokens += b.i + b.o + b.cw + b.cr;
      if (cost === null) w.costPartial = true;
      else w.costUSD += cost;
    }
  }
  return out;
}

/** The sessions with any usage in the last 30 days that `include` lets through. */
export function activeSessions(buckets: Iterable<Bucket>, now: number, include: (sessionId: string) => boolean): number {
  const seen = new Set<string>();
  for (const b of buckets) if (now - (b.t + b.g / 2) <= 30 * DAY && include(b.s)) seen.add(b.s);
  return seen.size;
}

/** Claude Code's project-directory name for a cwd. */
export function encodeProjectDir(cwd: string): string {
  return path.resolve(cwd).replace(/[^a-zA-Z0-9]/g, "-");
}

/** A transcript to account, and the session it is attributed to. */
export interface Transcript {
  file: string;
  sessionId: string;
}

/**
 * Pure: which project dirs belong to this instance. `exact` are the encoded
 * cwds the instance is known to use (its launch dir, every channel's cwd);
 * `prefixes` are encoded bases whose every subdirectory is the instance's (its
 * worktrees). A hand-run `claude` elsewhere on the machine matches neither.
 */
export function isInstanceDir(name: string, exact: ReadonlySet<string>, prefixes: readonly string[]): boolean {
  return exact.has(name) || prefixes.some((p) => name.startsWith(p + "-"));
}

/** Lists the transcripts (main + subagents) under the instance's project dirs. */
export async function listTranscripts(home: string, exact: ReadonlySet<string>, prefixes: readonly string[]): Promise<Transcript[]> {
  const root = path.join(home, ".claude", "projects");
  let dirs: string[];
  try {
    dirs = await fs.promises.readdir(root);
  } catch {
    return [];
  }
  const out: Transcript[] = [];
  for (const d of dirs) {
    if (!isInstanceDir(d, exact, prefixes)) continue;
    const dir = path.join(root, d);
    let names: fs.Dirent[];
    try {
      names = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const n of names) {
      if (n.isFile() && n.name.endsWith(".jsonl")) out.push({ file: path.join(dir, n.name), sessionId: n.name.slice(0, -6) });
      else if (n.isDirectory()) {
        const sub = path.join(dir, n.name, "subagents");
        let subs: string[];
        try {
          subs = await fs.promises.readdir(sub);
        } catch {
          continue;
        }
        for (const s of subs) if (s.endsWith(".jsonl")) out.push({ file: path.join(sub, s), sessionId: n.name });
      }
    }
  }
  return out;
}

const CHUNK = 4 * 1024 * 1024;

/** Reads `file` from `state.off` to its last complete line and folds it in.
 *  A file that SHRANK was rewritten: skip to its end rather than count it twice. */
async function ingestFile(t: Transcript, state: FileState, set: BucketSet, now: number): Promise<boolean> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(t.file);
  } catch {
    return false;
  }
  if (st.size < state.off) {
    state.off = st.size;
    return true;
  }
  if (st.size === state.off) return false;
  const fh = await fs.promises.open(t.file, "r");
  try {
    let pos = state.off;
    let carry = Buffer.alloc(0);
    while (pos < st.size) {
      const buf = Buffer.alloc(Math.min(CHUNK, st.size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const nl = data.lastIndexOf(0x0a);
      if (nl < 0) {
        carry = Buffer.from(data);
        continue;
      }
      ingestLines(data.subarray(0, nl).toString("utf8").split("\n"), t.sessionId, state, set, now);
      // `data` starts at `state.off` (the carried partial line came from there).
      state.off += nl + 1;
      carry = Buffer.from(data.subarray(nl + 1));
      // Yield between chunks: a backfill can be a gigabyte.
      await new Promise((r) => setImmediate(r));
    }
  } finally {
    await fh.close();
  }
  return true;
}

/** The IO half: load, sweep, save. One instance per server. */
export class UsageLedgerStore {
  ledger: UsageLedger;
  private set: BucketSet;
  private inflight: Promise<void> | null = null;

  constructor(private file: string, now = Date.now()) {
    let loaded: UsageLedger | null = null;
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      if (raw?.v === 1 && Array.isArray(raw.buckets) && raw.files && typeof raw.files === "object") loaded = raw;
    } catch {
      /* first run, or unreadable: start empty (the backfill rebuilds what is still on disk) */
    }
    this.ledger = loaded ?? emptyLedger(now);
    this.ledger.sessions ??= {};
    this.set = new BucketSet(this.ledger.buckets);
  }

  buckets(): Bucket[] {
    return this.set.values();
  }

  /** Reads every listed transcript forward. Single-flight: a caller arriving
   *  mid-sweep waits for that sweep instead of starting a second one. */
  sweep(list: () => Promise<Transcript[]>, sessions: Record<string, SessionMeta>): Promise<void> {
    this.inflight ??= this.doSweep(list, sessions).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async doSweep(list: () => Promise<Transcript[]>, sessions: Record<string, SessionMeta>): Promise<void> {
    const now = Date.now();
    let changed = false;
    for (const [id, meta] of Object.entries(sessions)) {
      const prev = this.ledger.sessions[id];
      if (prev?.name === meta.name && prev?.group === meta.group) continue;
      this.ledger.sessions[id] = { ...prev, ...meta };
      changed = true;
    }
    const transcripts = await list();
    const seen = new Set<string>();
    for (const t of transcripts) {
      if (seen.has(t.file)) continue;
      seen.add(t.file);
      const state = (this.ledger.files[t.file] ??= { off: 0, recent: [] });
      try {
        if (await ingestFile(t, state, this.set, now)) changed = true;
      } catch (e) {
        console.log(`usage-ledger: ${path.basename(t.file)} — ${(e as Error).message}`);
      }
    }
    // A transcript Claude Code deleted has nothing left to read; its usage
    // stays in the buckets. Only forget files that are really gone, not ones a
    // narrower listing (a channel closed meanwhile) merely did not mention.
    for (const f of Object.keys(this.ledger.files)) {
      if (!seen.has(f) && !fs.existsSync(f)) {
        delete this.ledger.files[f];
        changed = true;
      }
    }
    if (!this.ledger.backfilled) {
      this.ledger.backfilled = true;
      changed = true;
    }
    this.set.compact(now);
    // Nothing appended, nothing renamed: no rewrite (this runs every 5 minutes).
    if (changed) this.save();
  }

  private save(): void {
    this.ledger.buckets = this.set.values();
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.ledger), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.log(`usage-ledger: could not save — ${(e as Error).message}`);
    }
  }
}

/**
 * Pure: which sessions' usage a viewer may count. An open agent is judged
 * exactly like everywhere else (`visibleChannels`). A CLOSED one is judged by
 * the group it was last seen in, through the same function, so closing an agent
 * never widens who can read its figures. A session the server never saw as a
 * channel (a transcript read by the backfill, from before this ledger) has no
 * known group: it counts only for a viewer who can see EVERY group — fail
 * closed, as `visibleChannels` does for a dangling group id.
 */
export function sessionScope(
  open: readonly Channel[],
  meta: Record<string, SessionMeta>,
  groups: readonly Group[],
  viewer: Viewer | null,
  box: string | null,
  ownedByBox: (ch: Channel) => boolean,
): (sessionId: string) => boolean {
  const openIds = new Set(open.map((c) => c.sessionId));
  const visibleOpen = new Set(
    visibleChannels(open, groups, viewer)
      .filter((c) => !box || ownedByBox(c))
      .map((c) => c.sessionId),
  );
  const seesAll = !box && !viewer?.onlySession && groups.every((g) => canSeeGroup(g, viewer));
  const memo = new Map<string, boolean>();
  return (id) => {
    if (openIds.has(id)) return visibleOpen.has(id);
    if (box) return false; // a restricted peer only ever sees its own live agents
    let v = memo.get(id);
    if (v === undefined) {
      const m = meta[id];
      v =
        m && m.group !== undefined
          ? visibleChannels([{ sessionId: id, cwd: "", group: m.group ?? undefined } as Channel], groups, viewer).length > 0
          : seesAll;
      memo.set(id, v);
    }
    return v;
  };
}
