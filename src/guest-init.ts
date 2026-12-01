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
 * - **Only the operator writes it.** It is stored beside the other door
 *   settings, root-owned, and reachable through an admin, browser-only route.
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

/** The outcome of the latest run, kept for the operator's panel. */
export interface GuestInitRun {
  at: number;
  ok: boolean;
  /** The conversation it ran for (`wa-…`, `tg-…`, `web-…`). */
  conversation: string;
  ms: number;
  /** Why it failed — first line of stderr, or the timeout. Absent on success. */
  detail?: string;
}

export interface GuestInit {
  /** The external group this script belongs to. */
  group: string;
  script: string;
  updatedAt: number;
  /** The admin account that last wrote it. */
  by: string;
  last?: GuestInitRun;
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

function cleanRun(v: unknown): GuestInitRun | undefined {
  const r = (v ?? {}) as Record<string, unknown>;
  if (typeof r.at !== "number" || typeof r.ok !== "boolean" || typeof r.conversation !== "string") return undefined;
  return {
    at: r.at,
    ok: r.ok,
    conversation: r.conversation,
    ms: typeof r.ms === "number" ? r.ms : 0,
    ...(typeof r.detail === "string" && r.detail ? { detail: r.detail } : {}),
  };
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
    if (!s.ok || !s.script) continue;
    seen.add(r.group);
    const last = cleanRun(r.last);
    out.push({
      group: r.group,
      script: s.script,
      updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
      by: typeof r.by === "string" ? r.by : "",
      ...(last ? { last } : {}),
    });
  }
  return out;
}

export function guestInitOf(list: readonly GuestInit[], group: string): GuestInit | null {
  return list.find((x) => x.group === group) ?? null;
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
  if (!s.script) return { ok: true, list: rest, init: null };
  const prev = guestInitOf(input.list, input.group);
  // The last run described the PREVIOUS text: showing "failed" under a script
  // that was just corrected would send the operator after a fixed fault.
  const init: GuestInit = {
    group: input.group,
    script: s.script,
    updatedAt: input.now,
    by: input.by,
    ...(prev?.last && prev.script === s.script ? { last: prev.last } : {}),
  };
  return { ok: true, list: [...rest, init], init };
}

/** Record a run's outcome on its group's row (new array). */
export function withInitRun(list: readonly GuestInit[], group: string, run: GuestInitRun): GuestInit[] {
  return list.map((x) => (x.group === group ? { ...x, last: run } : x));
}

/** Drop the rows of groups that no longer exist (new array). */
export function withoutStaleInits(list: readonly GuestInit[], groups: readonly Pick<Group, "id">[]): GuestInit[] {
  const live = new Set(groups.map((g) => g.id));
  return list.filter((x) => live.has(x.group));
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

/** How much of stderr is kept: the first line is all the panel shows. */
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
}): Promise<{ ok: true } | { ok: false; detail: string }> {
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
      resolve(initOutcome({ code, timedOut, spawnError, stderr, timeoutMs }));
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

/** What the panel is shown. The script itself is the operator's own text. */
export function publicGuestInit(init: GuestInit | null): {
  script: string;
  updatedAt: number | null;
  by: string | null;
  last: GuestInitRun | null;
} {
  return {
    script: init?.script ?? "",
    updatedAt: init?.updatedAt ?? null,
    by: init?.by || null,
    last: init?.last ?? null,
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
