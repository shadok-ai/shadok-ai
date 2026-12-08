/**
 * Why a respawn did not apply a changed role, and the one flag that makes it.
 *
 * Claude Code RECORDS the system prompt of a conversation (a `prompt_snapshot`
 * attachment in the transcript) on its first request and sends that record
 * verbatim on every later request AND every `--resume`, "even when a later
 * launch passes different text, until the conversation is compacted" (its own
 * `--help`, 2.1.337). So a profile prompt edited, then a restart: the new
 * process carries the new `--append-system-prompt` on its command line, and the
 * model never sees it. Reported from a live instance as "restarting an agent
 * does not apply the new prompt": the new text was in `/proc/<pid>/cmdline`, the
 * agent answered from the old one, 5 times out of 5. The same trap made every
 * "reload to apply" of a changed pilot prompt a silent no-op.
 *
 * The cure is the CLI's own switch, `--system-prompt-snapshot off` ("the prompt
 * is rendered fresh every request"), passed ONLY when it is needed: on a resume
 * whose recorded prompt does not contain the text we are about to append. An
 * unchanged agent keeps the record, and with it a byte-stable prompt-cache
 * prefix. `off` never records, so the stale record stays the latest one and the
 * next resume reaches the same verdict on its own: derived from the transcript
 * every time, never a flag stored on the channel.
 */
import fs from "node:fs";

export const SNAPSHOT_FLAG = "--system-prompt-snapshot";

/** The text of the ONE `--append-system-prompt` in a merged argument list
 *  (`mergeAppendedPrompts` leaves at most one), or null without one. */
export function appendedPromptOf(args: readonly string[]): string | null {
  const i = args.lastIndexOf("--append-system-prompt");
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

/** Pure: the sections of the LAST `prompt_snapshot` in a run of transcript
 *  lines, or null when none of them is one. Lines that do not parse are
 *  skipped: a transcript being written can end on half a line. */
export function lastRecordedPrompt(lines: readonly string[]): string[] | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"prompt_snapshot"')) continue;
    try {
      const o = JSON.parse(line);
      const a = o?.type === "attachment" ? o.attachment : undefined;
      if (a?.type === "prompt_snapshot" && Array.isArray(a.systemPrompt))
        return a.systemPrompt.filter((s: unknown): s is string => typeof s === "string");
    } catch {
      /* a half-written line, keep looking */
    }
  }
  return null;
}

/**
 * Pure: the flag this spawn needs, as argv. Nothing when it is not a resume (a
 * fresh conversation records the current text), when nothing is recorded yet
 * (the first request records the current text), when we append nothing (no
 * section of ours to compare — a corner left as it was), or when the record
 * already holds our text verbatim. Measured on a live transcript: the record's
 * last section IS the `--append-system-prompt` value, byte for byte.
 */
export function snapshotArgs(o: {
  resuming: boolean;
  appended: string | null;
  recorded: readonly string[] | null;
}): string[] {
  if (!o.resuming || !o.appended || o.recorded === null) return [];
  return o.recorded.includes(o.appended) ? [] : [SNAPSHOT_FLAG, "off"];
}

/** How much of a transcript we read back, at most, looking for the record. A
 *  record is re-written at every compaction, so it sits near the end of any
 *  long conversation; a bound keeps one odd file from costing a spawn. */
const MAX_SCAN = 64 << 20;
const CHUNK = 1 << 20;

/**
 * The last recorded prompt of a transcript file, read BACKWARDS from its end.
 * Null on any failure, or when the file is not a regular file: the transcript
 * sits in the agent's own writable HOME and this runs as the server, so a
 * symlink to a device (`/dev/zero`) must not be read at all. What comes back is
 * only ever compared, never shown or sent anywhere.
 */
export function readRecordedPrompt(file: string): string[] | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    let end = st.size;
    // Bytes, not strings: a chunk boundary can split a multi-byte character,
    // and a decoded half would make the record differ from our text.
    let carry = Buffer.alloc(0);
    const floor = Math.max(0, st.size - MAX_SCAN);
    while (end > floor) {
      const start = Math.max(floor, end - CHUNK);
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      let text = Buffer.concat([buf, carry]);
      // The bytes before the first newline may be the tail of a line that
      // started before `start`: carry them into the next (earlier) chunk.
      carry = Buffer.alloc(0);
      if (start > floor) {
        const nl = text.indexOf(0x0a);
        if (nl < 0) { carry = text; end = start; continue; }
        carry = text.subarray(0, nl);
        text = text.subarray(nl + 1);
      }
      const found = lastRecordedPrompt(text.toString("utf8").split("\n"));
      if (found) return found;
      end = start;
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

/** Does this `claude` build know the flag? An older one would refuse to start
 *  on an unknown option, so the flag is only ever passed after this says yes.
 *  Scanned once per binary identity (path, size, mtime), and only on the rare
 *  spawn that needs the flag. */
const supportMemo = new Map<string, boolean>();
export function claudeSupportsSnapshotFlag(bin: string): boolean {
  let key: string;
  try {
    const s = fs.statSync(bin);
    key = `${bin}\0${s.size}\0${s.mtimeMs}`;
  } catch {
    return false;
  }
  const memo = supportMemo.get(key);
  if (memo !== undefined) return memo;
  const found = binaryMentions(bin, SNAPSHOT_FLAG);
  // A failed read (mid-upgrade binary) answers false WITHOUT being remembered.
  if (found !== null) supportMemo.set(key, found);
  return found ?? false;
}

function binaryMentions(bin: string, needle: string): boolean | null {
  let fd: number | null = null;
  try {
    fd = fs.openSync(bin, "r");
    const buf = Buffer.allocUnsafe(4 << 20);
    const target = Buffer.from(needle, "latin1");
    let carry = Buffer.alloc(0);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n <= 0) return false;
      const hay = Buffer.concat([carry, buf.subarray(0, n)]);
      if (hay.includes(target)) return true;
      carry = hay.subarray(Math.max(0, hay.length - target.length));
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}
