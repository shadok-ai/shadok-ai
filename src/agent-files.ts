import { dropArgv } from "./osusers.js";

/**
 * What the CREATOR of an agent — and a member of its group — may read and seed
 * in it: its full transcript, and the files of its working folder (read, and
 * seeded with a starting set).
 *
 * The need is a test bench. A peer instance spawns an agent into an external
 * group to play a patient, drives it, and then has to judge what happened:
 * the transcript says what the agent did (tool calls included, which the chat
 * stream leaves out), and the folder says what it left behind. A scenario such
 * as "a case opened ten days ago" also needs the folder SEEDED before the first
 * prompt, with the dates of a real ten-day-old case.
 *
 * Pure and dependency-light, so the access rule and the command lines are
 * tested without a server, root or a real Unix account.
 */

/** Who is asking, as the server resolved it — never as the request claims. */
export interface FilesCaller {
  /** A peer token's name (another instance), whatever its scope. */
  peer?: string | null;
  /** That peer is a `member` or `admin` one — a MEMBER of the groups it was
   *  added to, like a person invited by name. A `restricted` peer is not. */
  peerMember?: boolean;
  /** The session id behind an agent's session key. */
  agent?: string | null;
  /** A person signed in to this cockpit (cookie, or the bootstrap admin). */
  person?: boolean;
}

/**
 * May this caller read and seed THIS agent?
 *
 * The creator, and only the creator, among machine callers:
 *
 * - a PEER: the agent carries its name (`createdByPeer`, written at spawn from
 *   the token, never from the frame) — ownership alone, whatever the scope,
 *   exactly what lets a restricted peer resume, stop or diff its own agents.
 *   A MEMBER (or admin) peer also reaches every agent of a group it was added
 *   to (`mayAct`), as a person member reads their history in the cockpit: an
 *   operator added such a peer to a group precisely so it could follow the
 *   work there, and found it could read nothing. EXCEPT in an external group
 *   (`target.external`): those are strangers' conversations, and a test bench
 *   reading real patients' conversations is what the creator rule exists to
 *   prevent — there, the creator only;
 * - an AGENT: it is the agent's parent (`parent`, validated at spawn) AND the
 *   group boundary lets it act on it — a parent link is a label a person can
 *   re-point, never a key into another group;
 * - a PERSON keeps the cockpit's own rule (`mayAct`): they can already open the
 *   agent's chat and history there, so nothing is widened.
 *
 * A guest's boxed agent never qualifies: it can spawn nothing, so it is nobody's
 * parent, and it carries no peer token.
 */
export function filesAccessVerdict(
  target:
    | {
        sessionId: string;
        parent?: string | null;
        createdByPeer?: string;
        /** It lives in an external group (a stranger's conversation, or one an
         *  agent was spawned into). */
        external?: boolean;
      }
    | null
    | undefined,
  caller: FilesCaller,
  mayAct: boolean,
): { ok: true } | { ok: false; status: 403 | 404; error: string } {
  if (!target) return { ok: false, status: 404, error: "no such agent" };
  if (caller.peer) {
    if (target.createdByPeer === caller.peer) return { ok: true };
    if (caller.peerMember && !target.external && mayAct) return { ok: true };
    return {
      ok: false,
      status: 403,
      error: target.external
        ? "in an external group, only the instance that created this agent may read its transcript and files"
        : caller.peerMember
          ? "not an agent of a group this instance is a member of"
          : "only the instance that created this agent may read its transcript and files",
    };
  }
  if (caller.agent) {
    if (target.parent !== caller.agent)
      return { ok: false, status: 403, error: "only the agent that created this one may read its transcript and files" };
    return mayAct ? { ok: true } : { ok: false, status: 403, error: "not your agent" };
  }
  if (caller.person && mayAct) return { ok: true };
  return { ok: false, status: 403, error: "not your agent" };
}

/**
 * A path INSIDE the agent's folder, as the caller wrote it: relative, no `..`
 * segment, no NUL. `""` and `"."` are the folder itself. Returned normalised
 * (`a//b/./c` → `a/b/c`), or null when refused.
 *
 * Refused rather than resolved, because a resolved path is a decision about
 * someone else's filesystem: the folder is the agent's, and the creator gets
 * that folder. Every command below ALSO runs as the agent's own Unix user, so a
 * symlink inside the folder can reach only what the agent itself could — the
 * check is the courtesy, the user is the wall.
 */
export function folderRelPath(raw: unknown): string | null {
  if (raw === undefined || raw === null) return ".";
  if (typeof raw !== "string" || raw.includes("\0") || raw.length > 1024) return null;
  if (raw.startsWith("/") || raw.startsWith("-")) return null;
  const parts = raw.split("/").filter((p) => p !== "" && p !== ".");
  if (parts.some((p) => p === ".." || p.startsWith("-"))) return null;
  return parts.length ? parts.join("/") : ".";
}

/** Run as `user` when there is one; as the server otherwise (mono-tenant,
 *  where every agent already runs as the server's own user). */
function asUser(user: string | null, cmd: string, argv: string[]): { cmd: string; argv: string[] } {
  return user ? dropArgv(user, cmd, argv) : { cmd, argv };
}

/** How many entries a listing returns at most. The folder of a test agent is
 *  small; a larger one is cut and says so. */
export const LIST_LIMIT = 2000;

/**
 * List `rel` inside `root`, recursively, as the agent's user: one
 * NUL-terminated record per entry — type, size, mtime (epoch seconds), path
 * relative to `rel`. `find` never follows a symlink here (`-P`), it lists it.
 */
export function listArgv(user: string | null, root: string, rel: string): { cmd: string; argv: string[] } {
  return asUser(user, "find", ["-P", "--", `${root}/${rel}`, "-mindepth", "1", "-printf", "%y\\t%s\\t%T@\\t%P\\0"]);
}

export interface FolderEntry {
  path: string;
  type: "file" | "dir" | "link" | "other";
  size: number;
  mtime: number;
}

/** Parse `listArgv`'s output; malformed records are skipped. */
export function parseListOutput(out: string, limit = LIST_LIMIT): { entries: FolderEntry[]; truncated: boolean } {
  const entries: FolderEntry[] = [];
  let truncated = false;
  for (const rec of String(out ?? "").split("\0")) {
    if (!rec) continue;
    const [y, size, mtime, ...rest] = rec.split("\t");
    const p = rest.join("\t");
    if (!p || !y) continue;
    if (entries.length >= limit) {
      truncated = true;
      break;
    }
    entries.push({
      path: p,
      type: y === "f" ? "file" : y === "d" ? "dir" : y === "l" ? "link" : "other",
      size: Number(size) || 0,
      mtime: Math.round(Number(mtime) || 0),
    });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return { entries, truncated };
}

/**
 * A tar of `rel` (a file or a directory) taken from `root`, on stdout, as the
 * agent's user. Symlinks are archived as links, never followed (tar's default),
 * so an archive holds what the folder holds and nothing it points at.
 */
export function tarCreateArgv(user: string | null, root: string, rel: string): { cmd: string; argv: string[] } {
  return asUser(user, "tar", ["-c", "-f", "-", "-C", root, "--", rel]);
}

/**
 * Extract a tar from stdin into `root/rel`, as the agent's user, creating
 * `rel` first. The archive's dates are KEPT — that is what makes a seeded
 * "ten-day-old case" ten days old — and its owners and mode bits never are
 * (the umask applies: a setuid bit in the archive does not survive, which
 * matters wherever this runs as root). GNU tar already
 * refuses members with a `..` and strips a leading `/`; the Unix user is what
 * guarantees the rest (an archive can only write where the agent could).
 */
export function tarExtractArgv(user: string | null, root: string, rel: string): { cmd: string; argv: string[] } {
  return asUser(user, "sh", [
    "-c",
    'mkdir -p -- "$1" && exec tar -x -f - --no-same-owner --no-same-permissions --no-overwrite-dir -C "$1"',
    "sh",
    `${root}/${rel}`,
  ]);
}

/** The largest archive a seed may upload. A test fixture, not a backup. */
export const SEED_MAX_BYTES = 100 * 1024 * 1024;
