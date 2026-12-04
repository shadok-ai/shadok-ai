import fs from "node:fs";
import path from "node:path";
import type { WaAccount } from "./wa-link.js";
import type { WaInbound } from "./wa-guests.js";

/**
 * The seam between shadok and whatever WhatsApp library sits behind it.
 *
 * The server, the handle and the panel import THIS file, never a library: the
 * library is not chosen for good yet (see the design's "The library"), it is an
 * optional dependency that may be absent, and a fake transport (`wa-fake.ts`)
 * is the only way to exercise the link without a phone. Only `wa-baileys.ts`
 * may import the library itself; a test scans for it.
 *
 * Step 2 adds the message-carrying half: inbound `message` events (already
 * reduced to the library-neutral `WaInbound`), `sendText`, `setTyping`, `markRead`
 * `resolveLid` and `resolvePn`. Files (`sendFile`) arrive with step 3.
 */

export type WaTransportEvent =
  | { type: "qr"; payload: string; ttlMs: number }
  | { type: "open"; account: WaAccount }
  | { type: "alive" }
  /** `fatal`: WhatsApp refused for good (banned, replaced, bad session) — retrying
   *  changes nothing, so the handle stops and the panel says `detail`. */
  | { type: "close"; reason: "restart" | "lost" | "logged-out" | "error" | "fatal"; detail?: string }
  /** One inbound message. The library ACKNOWLEDGES it on receipt, before
   *  anything of ours runs — whoever consumes this owes it a persisted inbox
   *  (`wa-inbox.ts`), or a restart in between loses it for good. */
  | { type: "message"; msg: WaInbound };

export interface WaTransport {
  /** Connect (or resume the stored session). Events until `stop`. */
  start(on: (e: WaTransportEvent) => void): Promise<void>;
  /** Log this device out on WhatsApp's side. May reject; the caller wipes the session either way. */
  logout(): Promise<void>;
  /** Resolves only once nothing more can be written to the session directory:
   *  an unlink wipes right after it, and the directory must STAY empty. */
  stop(): Promise<void>;
  /** Send a text to a person's address. Rejects when not connected. The bridge
   *  calls it only for an existing binding (`sendAllowed`). */
  sendText(to: string, text: string): Promise<void>;
  /** Show (or stop showing) "typing…" in that person's chat. */
  setTyping(to: string, on: boolean): Promise<void>;
  /** Mark one received message as read (the person's "seen" ticks), in the
   *  chat it ARRIVED on. Follows the linked account's own read-receipt
   *  privacy setting: with receipts off on the phone, nothing blue is shown. */
  markRead(chat: string, id: string): Promise<void>;
  /** The LID the transport knows for a phone-number address, or null — what
   *  lets a PN-only message find a person already bound under their LID. */
  resolveLid(pn: string): Promise<string | null>;
  /** The phone-number address the transport knows for a LID, or null — what
   *  lets the door's allowlist (`src/wa-allow.ts`) judge a person WhatsApp
   *  addressed by their LID alone. */
  resolvePn(lid: string): Promise<string | null>;
  /** The bytes of a medium received in THIS process (step 3). Only a recent
   *  message can be fetched — the library's message is not kept across a
   *  restart — so the bridge downloads at receipt. */
  downloadMedia(id: string): Promise<Uint8Array>;
  /** Send a file: as an image WhatsApp previews, or as a document. */
  sendFile(to: string, file: WaOutFile): Promise<void>;
}

export interface WaOutFile {
  data: Uint8Array;
  name: string;
  mime: string;
  image: boolean;
  caption?: string;
}

export type WaTransportFactory = (o: { sessionDir: string }) => Promise<WaTransport>;

/** The stored session IS the WhatsApp account: one directory per instance, on
 *  the data volume, so a container recreate does not unlink the number. */
export function waSessionDir(home: string, instanceKey: string): string {
  return path.join(home, ".shadok-ai", "whatsapp", instanceKey);
}

/** mkdir -p with 0700, re-asserted when the directory already exists — a
 *  directory created looser by hand or by an older build is tightened, not
 *  trusted. A symlink in its place is refused: the session would then live
 *  wherever the link points, with whatever rights that place has. */
export function ensureSessionDir(dir: string): void {
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error(`refusing a symlinked WhatsApp session directory: ${dir}`);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

const ACCOUNT_FILE = "account.json";

/** Is there a stored session, and whose? Reads only what the handle wrote
 *  through `rememberAccount` — never the library's own files, whose layout is
 *  the library's business and changes with it. */
export function storedAccount(dir: string): { account: WaAccount; linkedAt: number } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, ACCOUNT_FILE), "utf8"));
  } catch {
    return null;
  }
  const r = raw as { account?: Record<string, unknown>; linkedAt?: unknown };
  const a = r?.account;
  if (!a || typeof a.id !== "string" || typeof r.linkedAt !== "number") return null;
  const account: WaAccount = { id: a.id };
  if (typeof a.name === "string") account.name = a.name;
  if (typeof a.phone === "string") account.phone = a.phone;
  return { account, linkedAt: r.linkedAt };
}

export function rememberAccount(dir: string, account: WaAccount, linkedAt: number): void {
  const file = path.join(dir, ACCOUNT_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ account, linkedAt }) + "\n", { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** Remove the directory's content (the directory itself stays, 0700). Never
 *  follows a symlink out of it: a link is unlinked, not its target. */
export function wipeSession(dir: string): void {
  // `readdirSync` FOLLOWS a symlinked directory, so without this the wipe would
  // empty whatever the link points at. Checked here and not only in
  // `ensureSessionDir`: the wipe must be safe on its own, whoever calls it.
  let st: fs.Stats;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  if (st.isSymbolicLink()) throw new Error(`refusing to wipe a symlinked WhatsApp session directory: ${dir}`);
  if (!st.isDirectory()) throw new Error(`the WhatsApp session path is not a directory: ${dir}`);
  const entries = fs.readdirSync(dir);
  for (const name of entries) {
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    // `rmSync` uses lstat itself, so a symlink nested deeper is removed as a
    // link too — but the top level is spelled out, it is the case that matters.
    if (st.isSymbolicLink() || !st.isDirectory()) fs.unlinkSync(p);
    else fs.rmSync(p, { recursive: true, force: true });
  }
}
