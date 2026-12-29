import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Reaching a Telegram guest's agent from the web: the rules, pure and
 * transport-free like `src/web-guests.ts`.
 *
 * The proof that a browser belongs to the person behind a Telegram DM comes
 * from that DM and nothing else. The person asks for a link there (`/web`),
 * gets a SINGLE-USE code that dies in minutes, and opening it hands their
 * browser a durable key. A name or an email a page claims is never used: it
 * would let anyone attach to anyone's conversation.
 *
 * See docs/superpowers/specs/2026-12-29-telegram-dm-web-link-design.md.
 */

/** What a channel row remembers about its web link. Server-owned. */
export interface WebLink {
  /** Bumped by every `/web`: a key carries the epoch it was issued under, and
   *  only the current one is honoured — one browser at a time. */
  epoch: number;
  issuedAt: number;
}

/** How long the code sent through Telegram can be opened. */
export const LINK_CODE_TTL_MS = 10 * 60_000;
/** Codes held at once. A code costs nothing to mint for a guest who already
 *  has a conversation; the cap only bounds memory against a guest who loops. */
export const LINK_CODES_MAX = 2_000;

export const LINK_CODE_RE = /^[A-Za-z0-9_-]{22}$/;

/** The next link of a conversation: a new epoch, which revokes the last key. */
export function nextWebLink(prev: WebLink | null | undefined, now: number): WebLink {
  const epoch = prev && Number.isSafeInteger(prev.epoch) && prev.epoch > 0 ? prev.epoch + 1 : 1;
  return { epoch, issuedAt: now };
}

/**
 * The single-use codes, in memory. A restart drops them, and that is fine: the
 * guest sends `/web` again. Nothing durable ever travels through Telegram.
 */
export function createLinkCodes(opts: { ttlMs?: number; max?: number } = {}) {
  const ttl = opts.ttlMs ?? LINK_CODE_TTL_MS;
  const max = opts.max ?? LINK_CODES_MAX;
  const codes = new Map<string, { sessionId: string; epoch: number; expiresAt: number }>();
  const prune = (now: number) => {
    for (const [k, v] of codes) if (v.expiresAt <= now) codes.delete(k);
  };
  return {
    /** A fresh code for this conversation and epoch. Any older code for the
     *  same conversation goes: it names an epoch that is no longer current. */
    mint(sessionId: string, epoch: number, now: number): string {
      prune(now);
      for (const [k, v] of codes) if (v.sessionId === sessionId) codes.delete(k);
      // Oldest first (a Map keeps insertion order).
      while (codes.size >= max) codes.delete(codes.keys().next().value as string);
      const code = randomBytes(16).toString("base64url");
      codes.set(code, { sessionId, epoch, expiresAt: now + ttl });
      return code;
    },
    /** Use a code — once. Unknown, used and expired all read the same. */
    consume(code: unknown, now: number): { sessionId: string; epoch: number } | null {
      if (typeof code !== "string" || !LINK_CODE_RE.test(code)) return null;
      const v = codes.get(code);
      codes.delete(code);
      if (!v || v.expiresAt <= now) return null;
      return { sessionId: v.sessionId, epoch: v.epoch };
    },
    size: () => codes.size,
  };
}

const SESSION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function mac(secret: string | Buffer, sessionId: string, epoch: number): Buffer {
  // Its own label, NUL-separated like the widget's visitor token, so no token
  // of one kind ever verifies as another.
  return createHmac("sha256", secret).update(["web-link", sessionId, String(epoch)].join("\0")).digest();
}

/**
 * The durable key: `l1.<sessionId>.<epoch>.<mac>`. No expiry inside it — a key
 * kept in a bookmark cannot be refreshed. What revokes it is the conversation
 * (`linkHonoured`): erased, or a newer `/web`, and it is worth nothing.
 */
export function signLinkKey(secret: string | Buffer, sessionId: string, epoch: number): string {
  return `l1.${sessionId}.${epoch}.${mac(secret, sessionId, epoch).toString("base64url")}`;
}

export function readLinkKey(secret: string | Buffer, key: unknown): { sessionId: string; epoch: number } | null {
  if (typeof key !== "string" || key.length > 200) return null;
  const parts = key.split(".");
  if (parts.length !== 4 || parts[0] !== "l1") return null;
  const [, sessionId, e, sig] = parts;
  if (!SESSION_RE.test(sessionId) || !/^[1-9][0-9]{0,8}$/.test(e)) return null;
  const epoch = Number(e);
  let presented: Buffer;
  try {
    presented = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  const want = mac(secret, sessionId, epoch);
  return want.length === presented.length && timingSafeEqual(want, presented) ? { sessionId, epoch } : null;
}

interface LinkRow {
  sessionId: string;
  group?: string | null;
  telegram?: { chatId: number; threadId?: number } | null;
  webLink?: WebLink | null;
}

/** Is this row a Telegram GUEST's DM conversation? A DM has a positive chat id
 *  and no topic; a guest's lives in the door's group. */
export function isGuestDmRow(row: LinkRow, guestGroup: string | null): boolean {
  const tg = row.telegram;
  return !!tg && tg.chatId > 0 && tg.threadId == null && !!guestGroup && row.group === guestGroup;
}

/**
 * Is this key good right now? All of: the door allows web links; it is ours; a
 * row with that session is still a guest DM conversation of the door's group;
 * and its epoch is the current one. Returns the row.
 */
export function linkHonoured<R extends LinkRow>(input: {
  secret: string | Buffer;
  key: unknown;
  channels: readonly R[];
  /** The Telegram door's group while it is open WITH web links on, else null. */
  guestGroup: string | null;
}): R | null {
  if (!input.guestGroup) return null;
  const k = readLinkKey(input.secret, input.key);
  if (!k) return null;
  const row = input.channels.find((c) => c.sessionId === k.sessionId);
  if (!row || !isGuestDmRow(row, input.guestGroup)) return null;
  return row.webLink?.epoch === k.epoch ? row : null;
}

/** What a guest who sent `/web` is told. */
export type WebLinkAnswer =
  | { ok: true; url: string }
  | { ok: false; reason: "no-conversation" | "no-address" };

export function webLinkReply(a: WebLinkAnswer): string {
  if (a.ok)
    return (
      `Open this link to continue this conversation in your browser:\n${a.url}\n\n` +
      "It works once and expires in 10 minutes. The page it opens is your key — keep its address private, " +
      "and send /web again for a new one (the previous browser then loses access)."
    );
  if (a.reason === "no-conversation") return "Write me a first message here, then send /web.";
  return "The web version is not available right now.";
}
