/**
 * The WhatsApp door's ALLOWLIST: which phone numbers may talk to the guest
 * agents, and the one free-text line a number NOT on it is answered with.
 *
 * Pure and dependency-free like `src/wa-guests.ts`, so the whole decision is
 * unit-tested with no server and no phone.
 *
 * An empty list means "no list": the door admits whoever writes, exactly as it
 * did before the list existed — so an instance that never touches the setting
 * keeps its behaviour. A non-empty list is a WHITELIST and fails CLOSED: a
 * sender whose phone number cannot be established (WhatsApp may address a
 * person by an opaque LID only) is treated as not on it, because "we could not
 * tell" must never mean "let in".
 */

/** What is stored per launch dir (`config.whatsappAllow`). */
export interface WaAllow {
  /** Digits only, country code first, no `+` (`33612345678`). Empty = no list. */
  numbers: string[];
  /** Sent once in a while to a number that is not listed; empty = silence. */
  message: string;
}

export const WA_ALLOW_NONE: WaAllow = { numbers: [], message: "" };
/** A list is typed by a person; past this it is a paste gone wrong. */
export const WA_ALLOW_MAX_NUMBERS = 1000;
/** WhatsApp itself caps a message far higher; a refusal line is a sentence or two. */
export const WA_ALLOW_MAX_MESSAGE = 1000;
/**
 * At most one refusal line per number per this long. Without it every message
 * from a stranger costs a send from the linked number — a burst of sends is
 * what gets a number flagged — and two auto-responders would answer each other
 * for ever.
 */
export const WA_REFUSAL_EVERY_MS = 24 * 60 * 60_000;

/**
 * One number as a person types it — `+33 6 12 34 56 78`, `0033612345678`,
 * `33-612-345-678` — reduced to its digits, or an error that says why not.
 *
 * A NATIONAL form (`06 12…`) is refused rather than guessed: WhatsApp only
 * ever reports international numbers, so a stored `0612…` would silently match
 * no one, and the country it belongs to cannot be inferred.
 */
export function normalizeWaNumber(raw: string): { ok: true; number: string } | { ok: false; error: string } {
  const s = raw.trim();
  if (!/^[+\d\s().\-/]+$/.test(s)) return { ok: false, error: `“${s}” is not a phone number` };
  let d = s.replace(/\D/g, "");
  if (s.startsWith("+")) {
    // `+` already says "international": a `+0…` is a typo, not a prefix.
  } else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) return { ok: false, error: `“${s}” has no country code — write it as +<country code><number>` };
  if (d.startsWith("0")) return { ok: false, error: `“${s}” is not an international number` };
  // E.164: at most 15 digits; the shortest real ones are around 7.
  if (d.length < 7 || d.length > 15) return { ok: false, error: `“${s}” is not a valid international number` };
  return { ok: true, number: d };
}

/**
 * The allowlist a REQUEST asks for — `numbers` as an array or as text (one per
 * line, or separated by commas / semicolons), `message` as text — or the FIRST
 * reason it cannot be saved. All or nothing: a list saved without the entry
 * that failed would shut out the person it was typed for, unseen.
 */
export function parseWaAllow(body: unknown): { ok: true; allow: WaAllow } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const rawNumbers =
    Array.isArray(b.numbers) ? b.numbers : typeof b.numbers === "string" ? b.numbers.split(/[\n,;]/) : b.numbers == null ? [] : null;
  if (!rawNumbers) return { ok: false, error: "numbers must be a list" };
  const numbers: string[] = [];
  for (const r of rawNumbers) {
    if (typeof r !== "string" && typeof r !== "number") return { ok: false, error: "numbers must be a list of phone numbers" };
    const t = String(r).trim();
    if (!t) continue;
    const n = normalizeWaNumber(t);
    if (!n.ok) return n;
    if (!numbers.includes(n.number)) numbers.push(n.number);
  }
  if (numbers.length > WA_ALLOW_MAX_NUMBERS) return { ok: false, error: `at most ${WA_ALLOW_MAX_NUMBERS} numbers` };
  if (b.message != null && typeof b.message !== "string") return { ok: false, error: "message must be text" };
  const message = typeof b.message === "string" ? b.message.trim() : "";
  if (message.length > WA_ALLOW_MAX_MESSAGE) return { ok: false, error: `the message is limited to ${WA_ALLOW_MAX_MESSAGE} characters` };
  return { ok: true, allow: { numbers, message } };
}

/**
 * The stored allowlist, read tolerantly: the config file is hand-editable, so a
 * malformed entry is DROPPED, never widened into "no list" by a parse error on
 * a neighbour — only a file with no valid number at all reads as no list.
 */
export function waAllowOf(raw: unknown): WaAllow {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const numbers: string[] = [];
  for (const x of Array.isArray(r.numbers) ? r.numbers : []) {
    if (typeof x !== "string" && typeof x !== "number") continue;
    const n = normalizeWaNumber(String(x));
    if (n.ok && !numbers.includes(n.number)) numbers.push(n.number);
  }
  const message = typeof r.message === "string" ? r.message.trim().slice(0, WA_ALLOW_MAX_MESSAGE) : "";
  return { numbers, message };
}

/**
 * May this sender talk to an agent? `open` when no list is set, `listed` when
 * their number is on it, `refused` otherwise — an unknown number (`null`)
 * included, which is what makes the list fail closed.
 */
export function waAllowVerdict(allow: WaAllow, phone: string | null | undefined): "open" | "listed" | "refused" {
  if (!allow.numbers.length) return "open";
  return phone && allow.numbers.includes(phone) ? "listed" : "refused";
}

/** Is it time to answer this refused number again (`WA_REFUSAL_EVERY_MS`)? */
export function refusalDue(last: number | undefined, now: number, everyMs = WA_REFUSAL_EVERY_MS): boolean {
  return last === undefined || now - last >= everyMs || now < last;
}
