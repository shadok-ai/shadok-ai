import fs from "node:fs";
import path from "node:path";

/**
 * Who the WhatsApp door's ALLOWLIST turned away (`src/wa-allow.ts`), so an
 * admin can see who tried — and let someone in with one click — instead of
 * learning it from a person who says "I wrote and nobody answered".
 *
 * One row per sender, not per message: a stranger writing fifty times is one
 * line with a count, and the file stays small however hard someone pushes.
 * Capped at `REFUSED_CAP` rows, the least recently seen dropped first.
 *
 * What is kept is the least that answers "who, how often, when": the number
 * (or, when WhatsApp hid it, the opaque id the message came from), the display
 * name they chose, and times. Never what they wrote: the operator decided not
 * to talk to them, so their words have no business on disk.
 *
 * Lives beside the inbox (`waStateDir`), 0700 / 0600, and leaves the server
 * only through `GET /whatsapp` to a PERSON's browser, like the allowlist.
 */

export interface RefusedSender {
  /** Their phone digits, country code first — or null when WhatsApp hid it. */
  phone: string | null;
  /** The address the message came from when the number is unknown (a LID). */
  address?: string;
  /** Their WhatsApp display name. Untrusted, display only. */
  name?: string;
  first: number;
  last: number;
  /** Messages refused from them. */
  count: number;
}

export const REFUSED_CAP = 200;
const MAX_NAME = 64;

const keyOf = (r: Pick<RefusedSender, "phone" | "address">) => r.phone ?? r.address ?? "";

/**
 * The list with one more refused message: the sender's row updated (count,
 * last time, latest name) or a new one, most recent first, capped. Pure.
 */
export function noteRefused(
  list: readonly RefusedSender[],
  e: { phone: string | null; address?: string | null; name?: string; at: number },
  cap = REFUSED_CAP,
): RefusedSender[] {
  const key = e.phone ?? e.address ?? "";
  if (!key) return [...list];
  const name = (e.name ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, MAX_NAME) || undefined;
  const old = list.find((r) => keyOf(r) === key);
  const row: RefusedSender = {
    phone: e.phone,
    ...(e.phone ? {} : { address: e.address! }),
    ...(name ?? old?.name ? { name: name ?? old!.name } : {}),
    first: old?.first ?? e.at,
    last: e.at,
    count: (old?.count ?? 0) + 1,
  };
  return [row, ...list.filter((r) => keyOf(r) !== key)].slice(0, cap);
}

/** The rows whose number is now on the list are no longer refused: dropped. */
export function withoutListed(list: readonly RefusedSender[], numbers: readonly string[]): RefusedSender[] {
  return list.filter((r) => !r.phone || !numbers.includes(r.phone));
}

export interface RefusedLog {
  note(e: { phone: string | null; address?: string | null; name?: string; at: number }): void;
  list(): RefusedSender[];
  /** Drop the rows of numbers that are allowed now. */
  forgetListed(numbers: readonly string[]): void;
  clear(): void;
}

export function openRefusedLog(file: string, o: { log?: (l: string) => void } = {}): RefusedLog {
  const log = o.log ?? ((l: string) => console.log(l));
  let rows: RefusedSender[] = [];
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as { refused?: unknown };
    if (Array.isArray(raw.refused))
      rows = raw.refused.filter(
        (r): r is RefusedSender =>
          !!r &&
          (typeof r.phone === "string" || (r.phone === null && typeof r.address === "string")) &&
          typeof r.first === "number" &&
          typeof r.last === "number" &&
          typeof r.count === "number",
      );
  } catch (e) {
    // Absent is the normal start; unreadable is said, never thrown — a log must
    // not take the bridge down.
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") log(`whatsapp: the refused-numbers file was unreadable, starting empty (${file})`);
  }
  const save = () => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.chmodSync(path.dirname(file), 0o700);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ refused: rows }), { mode: 0o600 });
      fs.chmodSync(tmp, 0o600);
      fs.renameSync(tmp, file);
    } catch (e) {
      log(`whatsapp: the refused-numbers file could not be written: ${(e as Error)?.message ?? e}`);
    }
  };
  return {
    note(e) {
      rows = noteRefused(rows, e);
      save();
    },
    list: () => rows.map((r) => ({ ...r })),
    forgetListed(numbers) {
      const next = withoutListed(rows, numbers);
      if (next.length !== rows.length) {
        rows = next;
        save();
      }
    },
    clear() {
      if (!rows.length) return;
      rows = [];
      save();
    },
  };
}
