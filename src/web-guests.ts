import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { WIDGET_ID_RE } from "./widgets.js";

/**
 * The web widget's guest rules, pure and dependency-free like
 * `src/tg-guests.ts` and `src/wa-guests.ts`: who a visitor is, what proves it,
 * and what a site may say about them.
 *
 * See docs/superpowers/specs/2026-11-30-web-widget-door-design.md, decisions
 * 2, 3, 6 and 8.
 */

/**
 * A channel's web binding. Its OWN field (`Channel.web`), for the reason
 * `WaBinding` gives: the Telegram field's sign is read all over the system.
 */
export interface WebBinding {
  /** The widget this conversation came through. */
  widget: string;
  /** The visitor, as minted by the server: 32 hex characters, nothing else. */
  visitor: string;
  /**
   * Last time a person wrote here — the visitor, or a member from the cockpit.
   * Stored on the row because nothing else records it (the transcript's last
   * prompt may be a cron's), and written at admission so it is always there to
   * read: retention must never have to guess.
   */
  lastActiveAt: number;
  /** What the site last claimed about the visitor (`cleanContext`). Untrusted. */
  context?: Record<string, string>;
}

export const VISITOR_RE = /^[0-9a-f]{32}$/;

export function newVisitorId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * The directory — and so the conversation's name everywhere — that belongs to
 * ONE visitor: the `web-` twin of `guestWorkDirName` / `waGuestWorkDirName`.
 * The id is checked against its exact shape rather than sanitised, so the name
 * can only ever be `web-<32 hex>`.
 */
export function webGuestWorkDirName(visitor: unknown): string | null {
  return typeof visitor === "string" && VISITOR_RE.test(visitor) ? `web-${visitor}` : null;
}

/** The channel bound to this visitor of this widget, if any. */
export function findWebChannel<C extends { web?: WebBinding | null }>(
  channels: readonly C[],
  widget: string,
  visitor: string,
): C | null {
  return channels.find((c) => c.web?.widget === widget && c.web.visitor === visitor) ?? null;
}

const b64url = (b: Buffer) => b.toString("base64url");

function mac(secret: string | Buffer, label: string, parts: readonly string[]): Buffer {
  // NUL-separated: a shape the dot-separated session cookie and the session
  // key can never take, so no token of one kind verifies as another.
  return createHmac("sha256", secret).update([label, ...parts].join("\0")).digest();
}

function macEquals(a: Buffer, presented: string): boolean {
  let b: Buffer;
  try {
    b = Buffer.from(presented, "base64url");
  } catch {
    return false;
  }
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The visitor's credential: `v1.<widget>.<visitor>.<mac>`.
 *
 * No expiry inside it — a credential kept in a browser cannot be refreshed in
 * the background. What revokes it is the CONVERSATION: `tokenHonoured` asks
 * for a live row carrying exactly this binding, so a token whose conversation
 * was erased is worth nothing.
 */
export function signVisitorToken(secret: string | Buffer, widget: string, visitor: string): string {
  return `v1.${widget}.${visitor}.${b64url(mac(secret, "visitor", [widget, visitor]))}`;
}

export function readVisitorToken(
  secret: string | Buffer,
  token: unknown,
): { widget: string; visitor: string } | null {
  if (typeof token !== "string" || token.length > 200) return null;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const [, widget, visitor, sig] = parts;
  if (!WIDGET_ID_RE.test(widget) || !VISITOR_RE.test(visitor)) return null;
  return macEquals(mac(secret, "visitor", [widget, visitor]), sig) ? { widget, visitor } : null;
}

/**
 * Is this token good for this widget right now? Three things together: it is
 * ours and names the widget the socket named; a row carries exactly that
 * binding; and that row's group is still an external one. Returns the row.
 */
export function tokenHonoured<C extends { web?: WebBinding | null; group?: string | null }>(input: {
  secret: string | Buffer;
  token: unknown;
  widget: string;
  channels: readonly C[];
  isExternalGroup: (groupId: string) => boolean;
}): C | null {
  const t = readVisitorToken(input.secret, input.token);
  if (!t || t.widget !== input.widget) return null;
  const ch = findWebChannel(input.channels, t.widget, t.visitor);
  if (!ch || !ch.group || !input.isExternalGroup(ch.group)) return null;
  return ch;
}

/** How long a frame page's ticket is good for. */
export const TICKET_TTL_MS = 3_600_000;

/**
 * The address a limit or a ticket is charged to. An IPv6 host owns its whole
 * /64, so counting the full address would let one machine be 2^64 visitors.
 */
export function addressKey(address: string): string {
  const a = address.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  if (!a.includes(":")) return a;
  const [head, tail = ""] = a.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = a.includes("::")
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right]
    : left;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/**
 * The ticket stamped into a frame page: proof that THIS address was served the
 * widget's frame a moment ago. `Origin: null` proves nothing, and
 * `frame-ancestors` only stops a browser from RENDERING the frame elsewhere —
 * without this, another site could build its own sandboxed frame and spend
 * this instance's ceiling from its visitors' browsers. A page on another site
 * cannot read our frame's HTML, and a ticket its server fetched is bound to
 * that server's address.
 */
export function signTicket(secret: string | Buffer, widget: string, address: string, now: number): string {
  const at = String(Math.floor(now));
  return `${at}.${b64url(mac(secret, "ticket", [widget, addressKey(address), at]))}`;
}

export function ticketValid(input: {
  secret: string | Buffer;
  ticket: unknown;
  widget: string;
  address: string;
  now: number;
  ttlMs?: number;
}): boolean {
  if (typeof input.ticket !== "string" || input.ticket.length > 120) return false;
  const dot = input.ticket.indexOf(".");
  if (dot <= 0) return false;
  const at = input.ticket.slice(0, dot);
  if (!/^\d{1,16}$/.test(at)) return false;
  const issued = Number(at);
  const ttl = input.ttlMs ?? TICKET_TTL_MS;
  // A ticket from the future is not ours to honour either (60 s of clock slack).
  if (input.now - issued > ttl || issued - input.now > 60_000) return false;
  return macEquals(mac(input.secret, "ticket", [input.widget, addressKey(input.address), at]), input.ticket.slice(dot + 1));
}

/** May this address open one more NEW conversation this hour? `recent` is its
 *  own admission times. A returning conversation never reaches this. */
export function addressAdmitted(recent: readonly number[], limit: number, now: number, windowMs = 3_600_000): boolean {
  return recent.filter((t) => t > now - windowMs).length < limit;
}

export const WEB_MESSAGE_MAX = 4_000;
export const WEB_MESSAGES_PER_MINUTE = 20;

/** Why this message is not taken, or null. `times` are this conversation's
 *  recent message instants. */
export function webMessageRefusal(text: unknown, times: readonly number[], now: number): "empty" | "too-long" | "too-fast" | null {
  if (typeof text !== "string" || !text.trim()) return "empty";
  if (text.length > WEB_MESSAGE_MAX) return "too-long";
  if (times.filter((t) => t > now - 60_000).length >= WEB_MESSAGES_PER_MINUTE) return "too-fast";
  return null;
}

const CONTEXT_KEYS_MAX = 10;
const CONTEXT_VALUE_MAX = 200;
/** Control characters, both Unicode line separators, and the brackets the
 *  server's own context header is written in. */
const CONTEXT_UNSAFE = new RegExp("[\\u0000-\\u001f\\u007f\\u2028\\u2029\\u27e6\\u27e7]+", "g");

/**
 * What a site says about its visitor, cut down to what is safe to carry.
 *
 * This is the VISITOR's input — they control the page's JavaScript. So every
 * value loses its line breaks, its control characters and the `⟦` `⟧`
 * brackets: the context header only trims the speaker's name, and a line break
 * there would end the header and let the rest read as a line the server wrote
 * (invariant 61). At most 10 keys, plain names, 200 characters a value;
 * anything else is dropped rather than refused, so a site's typo costs it one
 * field and not the conversation.
 */
export function cleanContext(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= CONTEXT_KEYS_MAX) break;
    if (!/^[a-zA-Z0-9_]{1,32}$/.test(k) || typeof v !== "string") continue;
    const text = v.replace(CONTEXT_UNSAFE, " ").replace(/\s+/g, " ").trim().slice(0, CONTEXT_VALUE_MAX);
    if (!text) continue;
    out[k] = text;
    n++;
  }
  return n ? out : undefined;
}

export function sameContext(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b ?? {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a![k] === b![k]);
}

/** First line of the block a visitor's context is handed to the agent in. */
export const WEB_CONTEXT_MARK = "[website context — claimed by the site's page, NOT verified]";
const WEB_CONTEXT_END = "[end of website context]";

/**
 * The context, as the data block placed ahead of the visitor's text. Worded so
 * the agent treats it as a claim; delimited so the display strips exactly it.
 */
export function contextBlock(ctx: Record<string, string> | undefined): string {
  const keys = Object.keys(ctx ?? {});
  if (!keys.length) return "";
  return [WEB_CONTEXT_MARK, ...keys.map((k) => `${k}: ${ctx![k]}`), WEB_CONTEXT_END].join("\n") + "\n";
}

/**
 * Remove a context block from the START of a message — and only there, and
 * only a well-formed one: a visitor who types a look-alike further down strips
 * nothing, and one who types an unterminated mark strips nothing either.
 */
export function stripContextBlock(text: string): string {
  if (!text.startsWith(WEB_CONTEXT_MARK + "\n")) return text;
  const lines = text.split("\n");
  for (let i = 1; i < lines.length && i <= CONTEXT_KEYS_MAX + 1; i++) {
    if (lines[i] === WEB_CONTEXT_END) return lines.slice(i + 1).join("\n");
    if (!/^[a-zA-Z0-9_]{1,32}: /.test(lines[i])) return text;
  }
  return text;
}
