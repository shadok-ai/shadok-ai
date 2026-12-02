import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CHECK_ENV_ALLOW } from "./group-exec.js";
import type { Group } from "./groups.js";
import { dropArgv, dropEnv } from "./osusers.js";
import { instanceKey } from "./paths.js";

/**
 * The FIRST-RUN SCRIPT of an external group: a shell script the operator
 * writes once, run for every NEW conversation of that group before its agent
 * is given the first message, as that conversation's own Unix user and in its
 * own directory.
 *
 * It runs once the agent and its channel EXIST, on purpose: the first version
 * ran before the spawn, and could prepare files but nothing that belongs to an
 * agent — a morning schedule, a webhook — because a key is only honoured for a
 * session the server knows. Those stayed on the agent's first turn, which is
 * the very thing the script is there to keep free. So it now holds the agent's
 * own key (`SHADOK_SESSION_KEY`), and `ready` — what makes a bridge deliver the
 * person's message — waits for it.
 *
 * It exists so the account is ready before the first message is answered. The
 * alternative is to describe the setup in the profile's prompt and let the
 * agent do it on its first turn: slower (the person waits on a model following
 * instructions), and it hands a stranger's very first message to an agent that
 * is busy with something else. A script is deterministic, costs no quota, and
 * the agent's first turn is only the answer.
 *
 * Three rules shape everything below.
 *
 * - **It runs as the conversation, never as the server.** The server is root in
 *   the only deployment where an external group exists, so "run it as the
 *   server" would make this field a root shell (the lesson of the cron guard,
 *   invariant 60). It gets the same `setpriv` drop, the same allow-listed
 *   environment and the same profile secrets as that conversation's agent — it
 *   is strictly no more powerful than the agent it prepares the ground for.
 * - **A conversation whose script did not succeed has no agent.** A half
 *   prepared account is the one outcome nobody chose: the admission is refused,
 *   the account is erased, and the person's next message starts over.
 * - **Only an admin writes it.** It is stored beside the other door
 *   settings, root-owned. A person writes it from the browser; the one machine
 *   credential that may is an ADMIN-scope peer (`guestInitAccess`) — a grant a
 *   person made by name. An agent's own key never reaches it.
 *
 * Everything here is pure except the store at the bottom, so the rules are
 * tested with no root, no account and no shell.
 */

/** What a script may weigh. Far past any setup script; a ceiling, not a need. */
export const GUEST_INIT_MAX_BYTES = 16 * 1024;

/**
 * How long one run may take. The person's first message waits on it, so it is
 * short on purpose: a script that needs longer belongs in the background of
 * the script itself, not in front of someone waiting for an answer.
 */
export const GUEST_INIT_TIMEOUT_MS = 60_000;

export { GUEST_INIT_CODE } from "./guest-admit.js";

/** Through which door the conversation came — `agent` for one a member opened
 *  in the group themselves, which is also how a script is tried without a phone. */
export type GuestInitDoor = "telegram" | "whatsapp" | "widget" | "agent";

/** How many runs a group keeps, newest first. */
export const GUEST_INIT_RUNS_KEPT = 20;
/** How many earlier texts a group keeps, newest first. */
export const GUEST_INIT_HISTORY_KEPT = 10;

/** The outcome of one run. */
export interface GuestInitRun {
  at: number;
  ok: boolean;
  /** The conversation it ran for (`wa-…`, `tg-…`, `web-…`). */
  conversation: string;
  ms: number;
  /** Why it failed — first line of stderr, or the timeout. Absent on success. */
  detail?: string;
  /** The exit code; null when it was killed or never started. Absent on a row
   *  written before codes were kept. */
  code?: number | null;
  /** The last lines the script wrote to stderr (`stderrTail`). Kept on a
   *  SUCCESS too: "exit 0, and it said it skipped everything" is the run a
   *  maintainer most needs to see. */
  stderr?: string;
  door?: GuestInitDoor;
  /** `updatedAt` of the text that ran, so a run is never read against a text
   *  written after it. */
  scriptAt?: number;
}

/** A text the script used to be. */
export interface GuestInitVersion {
  script: string;
  updatedAt: number;
  by: string;
  via?: "peer";
}

export interface GuestInit {
  /** The external group this script belongs to. */
  group: string;
  /** "" once removed, on a row kept for its history. */
  script: string;
  updatedAt: number;
  /** Who last wrote it: an admin account, or a peer when `via` says so. */
  by: string;
  /** Present when a peer wrote it — an account and a peer may share a name. */
  via?: "peer";
  /** The latest run OF THE CURRENT TEXT (dropped when the text changes). */
  last?: GuestInitRun;
  /** The latest runs whatever text they ran, newest first. */
  runs?: GuestInitRun[];
  /** The earlier texts, newest first — what makes a write undoable. */
  history?: GuestInitVersion[];
}

/**
 * A script as typed in the panel → what is stored. Line endings are unified
 * (a textarea posts CRLF, and `sh` reads the CR as part of the last word of
 * every line); nothing else is touched, because it is a program.
 */
export function cleanInitScript(v: unknown): { ok: true; script: string } | { ok: false; error: string } {
  if (typeof v !== "string") return { ok: false, error: "the script must be text" };
  const script = v.replace(/\r\n?/g, "\n");
  if (script.includes("\0")) return { ok: false, error: "the script contains a NUL byte" };
  if (Buffer.byteLength(script, "utf8") > GUEST_INIT_MAX_BYTES)
    return { ok: false, error: `the script is over ${GUEST_INIT_MAX_BYTES} bytes` };
  return { ok: true, script: script.trim() ? script : "" };
}

const DOORS: readonly string[] = ["telegram", "whatsapp", "widget", "agent"];

function cleanRun(v: unknown): GuestInitRun | undefined {
  const r = (v ?? {}) as Record<string, unknown>;
  if (typeof r.at !== "number" || typeof r.ok !== "boolean" || typeof r.conversation !== "string") return undefined;
  return {
    at: r.at,
    ok: r.ok,
    conversation: r.conversation,
    ms: typeof r.ms === "number" ? r.ms : 0,
    ...(typeof r.detail === "string" && r.detail ? { detail: r.detail } : {}),
    ...(typeof r.code === "number" || r.code === null ? { code: r.code as number | null } : {}),
    ...(typeof r.stderr === "string" && r.stderr ? { stderr: r.stderr } : {}),
    ...(typeof r.door === "string" && DOORS.includes(r.door) ? { door: r.door as GuestInitDoor } : {}),
    ...(typeof r.scriptAt === "number" ? { scriptAt: r.scriptAt } : {}),
  };
}

function cleanVersions(v: unknown): GuestInitVersion[] {
  if (!Array.isArray(v)) return [];
  const out: GuestInitVersion[] = [];
  for (const x of v) {
    const r = (x ?? {}) as Record<string, unknown>;
    const s = cleanInitScript(r.script);
    if (!s.ok || !s.script) continue;
    out.push({
      script: s.script,
      updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
      by: typeof r.by === "string" ? r.by : "",
      ...(r.via === "peer" ? { via: "peer" as const } : {}),
    });
  }
  return out.slice(0, GUEST_INIT_HISTORY_KEPT);
}

/** The store as read from disk: malformed rows are dropped, one row per group. */
export function normalizeGuestInits(raw: unknown): GuestInit[] {
  if (!Array.isArray(raw)) return [];
  const out: GuestInit[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    const r = (x ?? {}) as Record<string, unknown>;
    if (typeof r.group !== "string" || !r.group || seen.has(r.group)) continue;
    const s = cleanInitScript(r.script);
    if (!s.ok) continue;
    const history = cleanVersions(r.history);
    // A row with no text is kept only for what it can still give back.
    if (!s.script && !history.length) continue;
    seen.add(r.group);
    const last = s.script ? cleanRun(r.last) : undefined;
    const runs = (Array.isArray(r.runs) ? r.runs : [])
      .map(cleanRun)
      .filter((x): x is GuestInitRun => !!x)
      .slice(0, GUEST_INIT_RUNS_KEPT);
    out.push({
      group: r.group,
      script: s.script,
      updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
      by: typeof r.by === "string" ? r.by : "",
      ...(r.via === "peer" ? { via: "peer" as const } : {}),
      ...(last ? { last } : {}),
      ...(runs.length ? { runs } : {}),
      ...(history.length ? { history } : {}),
    });
  }
  return out;
}

/** The group's row, whether or not it still has a script (its runs, its history). */
export function guestInitRowOf(list: readonly GuestInit[], group: string): GuestInit | null {
  return list.find((x) => x.group === group) ?? null;
}

/**
 * The group's SCRIPT, or null when it has none. A removed script leaves a row
 * behind for its history; everything that asks "is there something to run"
 * goes through here, so that row is never mistaken for a script.
 */
export function guestInitOf(list: readonly GuestInit[], group: string): GuestInit | null {
  const row = guestInitRowOf(list, group);
  return row?.script ? row : null;
}

/**
 * Who may read or write a group's first-run script.
 *
 * It is a program that runs with a profile's secrets, so the rule is the
 * narrowest that still lets an agent MAINTAIN one: an operator found that the
 * agent keeping a script up to date could not see what was actually stored,
 * and a stale text went unnoticed until someone looked at the panel.
 *
 * - A person: an admin; the write from the browser only (unchanged).
 * - A peer (`pilotctl --peer`): only an ADMIN-scope one, and only for a group
 *   it can see. That scope is a grant a person made by name, from the browser
 *   — the same delegation that lets such a peer rewrite a profile's prompt.
 *   The group wall has no admin override, for a peer as for a person.
 * - An agent's own key: never. As an account an agent is a member, and a
 *   stranger's agent in this very group holds such a key.
 */
export function guestInitAccess(input: {
  write: boolean;
  /** The request carries an agent's session key. */
  agent: boolean;
  /** The scope of the peer token it carries, or null when it carries none. */
  peerScope: "admin" | "member" | "restricted" | null;
  /** For a peer: the group exists and the peer can see it. */
  peerSeesGroup: boolean;
  /** For a person: holds the admin role. */
  adminPerson: boolean;
  /** For a person: a same-origin browser request. */
  browser: boolean;
}): { ok: true; via: "peer" | "person" } | { ok: false; status: number; error: string } {
  const what = input.write ? "write" : "read";
  if (input.agent)
    return {
      ok: false,
      status: 403,
      error: `an agent's own key cannot ${what} a group's first-run script: an admin does, in the browser or through an admin-scope peer (pilotctl --peer)`,
    };
  if (input.peerScope) {
    if (input.peerScope !== "admin")
      return { ok: false, status: 403, error: `only an admin-scope peer can ${what} a group's first-run script (this one is ${input.peerScope})` };
    if (!input.peerSeesGroup)
      return { ok: false, status: 403, error: "no such group, or this peer is not a member of it (an admin adds the peer's name to the group)" };
    return { ok: true, via: "peer" };
  }
  if (!input.adminPerson) return { ok: false, status: 403, error: "only an admin can view or change a group's first-run script" };
  if (input.write && !input.browser) return { ok: false, status: 403, error: "same-origin browser only" };
  return { ok: true, via: "person" };
}

/**
 * Write (or, with an empty script, remove) a group's first-run script.
 *
 * Refused outside an EXTERNAL group: that is the only nature with one Unix
 * account per conversation, and a script run once per stranger as the group's
 * shared user would be writing into every other stranger's files.
 */
export function guestInitWriteFlow(input: {
  list: readonly GuestInit[];
  groups: readonly Pick<Group, "id" | "nature">[];
  /** Why the instance cannot isolate conversations at all, or null. */
  unavailable: string | null;
  group: string;
  script: unknown;
  by: string;
  /** Set when a peer is the writer. */
  via?: "peer";
  now: number;
}): { ok: true; list: GuestInit[]; init: GuestInit | null } | { ok: false; status: number; error: string } {
  if (input.unavailable) return { ok: false, status: 409, error: input.unavailable };
  const g = input.groups.find((x) => x.id === input.group);
  if (!g) return { ok: false, status: 404, error: "no such group" };
  if (g.nature !== "external")
    return { ok: false, status: 400, error: "a first-run script belongs to an external group" };
  const s = cleanInitScript(input.script);
  if (!s.ok) return { ok: false, status: 400, error: s.error };
  const rest = input.list.filter((x) => x.group !== input.group);
  const prev = guestInitRowOf(input.list, input.group);
  if (!s.script && !prev?.script) return { ok: true, list: [...input.list], init: null };
  // The text being replaced goes to the history — a removal included, which is
  // why the row outlives its script. Rewriting the same text is not a version.
  const changed = prev?.script !== s.script;
  const history =
    changed && prev?.script
      ? [
          { script: prev.script, updatedAt: prev.updatedAt, by: prev.by, ...(prev.via ? { via: prev.via } : {}) },
          ...(prev.history ?? []),
        ].slice(0, GUEST_INIT_HISTORY_KEPT)
      : (prev?.history ?? []);
  // The last run described the PREVIOUS text: showing "failed" under a script
  // that was just corrected would send the operator after a fixed fault.
  const init: GuestInit = {
    group: input.group,
    script: s.script,
    updatedAt: input.now,
    by: input.by,
    ...(input.via ? { via: input.via } : {}),
    ...(prev?.last && !changed ? { last: prev.last } : {}),
    ...(prev?.runs?.length ? { runs: prev.runs } : {}),
    ...(history.length ? { history } : {}),
  };
  return { ok: true, list: [...rest, init], init: s.script ? init : null };
}

/** Record a run's outcome on its group's row (new array). */
export function withInitRun(list: readonly GuestInit[], group: string, run: GuestInitRun): GuestInit[] {
  return list.map((x) => {
    if (x.group !== group) return x;
    const stamped = { ...run, scriptAt: run.scriptAt ?? x.updatedAt };
    return { ...x, last: stamped, runs: [stamped, ...(x.runs ?? [])].slice(0, GUEST_INIT_RUNS_KEPT) };
  });
}

/** How much of stderr a run keeps: a few lines, each cut short. */
const STDERR_TAIL_LINES = 5;
const STDERR_TAIL_COLS = 200;

/**
 * The end of what a script wrote to stderr, with every value in `secrets`
 * blanked. A script is not supposed to print a credential, but it holds the
 * profile's and its agent's key, and one `set -x` is enough: what is kept and
 * shown must not be where they leak.
 */
export function stderrTail(stderr: string, secrets: readonly string[] = []): string {
  let text = stderr;
  // Longest first, so a value that contains another is blanked whole.
  for (const v of [...secrets].filter((x) => x.length >= 6).sort((a, b) => b.length - a.length))
    text = text.split(v).join("[redacted]");
  return text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l)
    .slice(-STDERR_TAIL_LINES)
    .map((l) => (l.length > STDERR_TAIL_COLS ? l.slice(0, STDERR_TAIL_COLS) + "…" : l))
    .join("\n");
}

/** Drop the rows of groups that no longer exist (new array). */
export function withoutStaleInits(list: readonly GuestInit[], groups: readonly Pick<Group, "id">[]): GuestInit[] {
  const live = new Set(groups.map((g) => g.id));
  return list.filter((x) => live.has(x.group));
}

/** How long a person's name or number may be once it is handed to a script. */
const GUEST_FACT_MAX = 128;

/**
 * What a door knows about the person — a display name, a phone number — as it
 * is handed to a script. A stranger chose it, so it is flattened to one line
 * and cut short; anything that is not text reads as unknown. It stays DATA in
 * a variable either way, never part of the text the shell parses.
 */
export function cleanGuestFact(v: unknown): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/ {2,}/g, " ").trim().slice(0, GUEST_FACT_MAX).trim();
}

/**
 * The environment a run gets, in the order `cronCheckEnv` applies — and for
 * the same reasons: an allow-list of the server's own variables (never a
 * subtraction), then the profile's secrets, then the facts of THIS run, then
 * the drop user's identity last so nothing above can keep `HOME=/root`.
 *
 * The conversation is handed over as DATA, in variables: a phone number or a
 * visitor id is chosen by a stranger and must never be spliced into the text
 * the shell parses.
 */
export function guestInitEnv(input: {
  base: Record<string, string | undefined>;
  secrets: Record<string, string>;
  user: string | null;
  home: string | null;
  group: string;
  conversation: string;
  door: GuestInitDoor;
  dir: string;
  /**
   * What the door knows about the person, when it knows it: the name they
   * show (a WhatsApp or Telegram profile name; for a widget, what the site's
   * page CLAIMED — unverified) and, on WhatsApp, their phone number. The
   * conversation key cannot stand in for either: a WhatsApp key may be an
   * opaque id that carries no number.
   */
  name?: string;
  phone?: string;
  /**
   * The agent this script prepares the ground for — it exists by the time the
   * script runs, so the script can do for it what it could do for itself:
   * schedule a prompt, open a webhook. The key is that agent's own, and the
   * server boxes it to that one session for as long as the script runs.
   */
  session: { id: string; port: string; key: string };
}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.base)) {
    if (v !== undefined && CHECK_ENV_ALLOW.test(k)) env[k] = v;
  }
  Object.assign(env, input.secrets);
  env.SHADOK_GROUP_ID = input.group;
  env.SHADOK_GUEST_KEY = input.conversation;
  env.SHADOK_GUEST_DOOR = input.door;
  env.SHADOK_GUEST_DIR = input.dir;
  // Always set, empty when unknown: a script under `set -u` must not die on a
  // door that had no name to give, and a secret must not be able to supply one.
  env.SHADOK_GUEST_NAME = cleanGuestFact(input.name);
  env.SHADOK_GUEST_PHONE = cleanGuestFact(input.phone);
  env.SHADOK_SESSION_ID = input.session.id;
  env.SHADOK_PORT = input.session.port;
  env.SHADOK_SESSION_KEY = input.session.key;
  Object.assign(env, dropEnv(input.user, input.home));
  return env;
}

/** `sh -c <script>`, wrapped in the same `setpriv` drop as the agent's spawn. */
export function guestInitCommand(user: string | null, script: string): { cmd: string; argv: string[] } {
  return user ? dropArgv(user, "sh", ["-c", script]) : { cmd: "sh", argv: ["-c", script] };
}

/**
 * Did the run succeed? The EXIT CODE decides, which is the opposite of a cron
 * guard (invariant 16) and on purpose: a guard exits 1 to say "nothing to
 * report", a setup script exits non-zero to say it did not set things up.
 */
export function initOutcome(r: {
  /** The exit code, or null when it was killed or never started. */
  code: number | null;
  timedOut: boolean;
  /** Why the shell could not be started at all. */
  spawnError?: string;
  stderr: string;
  timeoutMs: number;
}): { ok: true } | { ok: false; detail: string } {
  if (r.timedOut) return { ok: false, detail: `timed out after ${Math.round(r.timeoutMs / 1000)}s` };
  if (r.spawnError) return { ok: false, detail: r.spawnError.split("\n")[0].slice(0, 200) };
  if (r.code === 0) return { ok: true };
  const first = (r.stderr || "").trim().split("\n")[0].slice(0, 200);
  const what = r.code === null ? "killed" : `exit ${r.code}`;
  return { ok: false, detail: `${what}${first ? `: ${first}` : ""}` };
}

/** How much of stderr is read; past it the rest of the output is dropped. */
const STDERR_KEEP = 64 * 1024;

/**
 * Run the script and say how it ended.
 *
 * Not `execFile` with a `timeout`, for one reason: that kills the shell and
 * then waits for its output pipes to close — and a child the script left
 * running (`something &`, or just the command the shell was in the middle of)
 * keeps them open. A script stuck on a slow network call would hold a person's
 * first message for as long as that call lasts, well past the ceiling. So the
 * script gets a process group of its own, the WHOLE group is killed at the
 * deadline, and the answer is taken when the shell exits, not when the pipes
 * close. `killStragglers` is an optional second sweep for a process that left
 * the group. The server passes none: the agent runs as the same Unix user by
 * then, so "everything this user runs" is no longer just the script — and on a
 * failure the whole account is erased anyway, processes first.
 */
export function runInitScript(input: {
  cmd: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  timeoutMs?: number;
  killStragglers?: () => void | Promise<unknown>;
}): Promise<{ ok: boolean; detail?: string; code: number | null; stderr: string }> {
  const timeoutMs = input.timeoutMs ?? GUEST_INIT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const settle = (code: number | null, spawnError?: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const o = initOutcome({ code, timedOut, spawnError, stderr, timeoutMs });
      // The RAW stderr: the caller knows which values to blank (`stderrTail`).
      resolve({ ok: o.ok, ...(o.ok ? {} : { detail: o.detail }), code: timedOut ? null : code, stderr });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(input.cmd, input.argv, {
        cwd: input.cwd,
        env: input.env,
        detached: true,
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (e) {
      return settle(null, e instanceof Error ? e.message : String(e));
    }
    child.stderr?.on("data", (d: Buffer) => {
      if (stderr.length < STDERR_KEEP) stderr += d.toString("utf8");
    });
    child.on("error", (e) => settle(null, e.message));
    child.on("exit", (code) => settle(code));
    timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        /* the group is already gone */
      }
      void Promise.resolve(input.killStragglers?.()).catch(() => {});
      // The shell's own exit normally settles this; if the kill could not
      // reach it, do not leave the admission hanging on a process we lost.
      setTimeout(() => settle(null), 2000).unref();
    }, timeoutMs);
  });
}

/**
 * What a reader is shown: the text, who wrote it, its runs. Never a secret —
 * there is none on the row, and a run's stderr was blanked before it was kept.
 * The earlier texts only on request (`history`): ten scripts is a lot to send
 * to a panel that shows one.
 */
export function publicGuestInit(
  init: GuestInit | null,
  opts: { history?: boolean } = {},
): {
  script: string;
  updatedAt: number | null;
  by: string | null;
  via: "peer" | null;
  last: GuestInitRun | null;
  runs: GuestInitRun[];
  versions: number;
  history?: GuestInitVersion[];
} {
  return {
    script: init?.script ?? "",
    updatedAt: init?.updatedAt ?? null,
    by: init?.by || null,
    via: init?.via ?? null,
    last: (init?.script && init.last) || null,
    runs: init?.runs ?? [],
    versions: init?.history?.length ?? 0,
    ...(opts.history ? { history: init?.history ?? [] } : {}),
  };
}

// ── Store ─────────────────────────────────────────────────────────────────

function storeFile(): string {
  return path.join(os.homedir(), ".shadok-ai", "guest-init", instanceKey() + ".json");
}

export function loadGuestInits(): GuestInit[] {
  try {
    return normalizeGuestInits(JSON.parse(fs.readFileSync(storeFile(), "utf8")));
  } catch {
    return [];
  }
}

export function saveGuestInits(list: readonly GuestInit[]): void {
  const f = storeFile();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
