import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Trusted sources: a sender an ADMIN has approved to give an agent
 * INSTRUCTIONS through a webhook, not only data.
 *
 * A signature proves WHO sends, not that everything they send is safe: a relay
 * forwards text strangers wrote. So a signed call has two fields, and only one
 * of them is trusted — `instructions` reaches the agent as something to follow,
 * `data` stays fenced and untrusted exactly like an unsigned payload.
 *
 * A source is created, rotated, disabled and allowed to groups by an admin in a
 * browser only: an agent that could mint one could open itself a trusted door.
 * Its keys are generated here, shown once, and stored AES-256-GCM encrypted
 * under a per-instance master key (an HMAC key must be recoverable, so it
 * cannot be hashed like a webhook token). Like the rest of `~/.shadok-ai`, that
 * protects against another OS user and against a copied store, not against an
 * agent running as the server's own user.
 */

export interface SourceKey {
  id: string;
  /** base64url `iv.ciphertext+tag` of the key string. */
  enc: string;
  createdAt: number;
}

export interface TrustedSource {
  id: string;
  name: string;
  /** Group ids whose agents may use it. Empty (the default) = none. */
  groups: string[];
  enabled: boolean;
  createdAt: number;
  /** One key, or two during a rotation (the new one and the old one). */
  keys: SourceKey[];
}

/** What leaves toward a client: never the key material. */
export type PublicSource = Omit<TrustedSource, "keys"> & { keys: { id: string; createdAt: number }[] };

export function publicSource(s: TrustedSource): PublicSource {
  return { ...s, keys: s.keys.map((k) => ({ id: k.id, createdAt: k.createdAt })) };
}

export const MAX_KEYS = 2;
/** Longest `instructions` a signed call may carry, in characters. */
export const INSTRUCTIONS_MAX = 8000;
/** A signed timestamp further than this from our clock is refused. */
export const MAX_SKEW_SEC = 5 * 60;
/** How long a delivery id is remembered, and how many per webhook. Longer than
 *  the skew on purpose: a sender retries later with a FRESH timestamp. */
export const DELIVERY_TTL_MS = 24 * 3600_000;
export const DELIVERIES_PER_HOOK = 1000;

/** No ":" in a delivery id: it is the separator of the signed text, and an id
 *  carrying one could move the boundaries between the signed parts. */
const DELIVERY_RE = /^[A-Za-z0-9._-]{1,128}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

export function newSourceKey(): string {
  return "whs_" + randomBytes(32).toString("base64url");
}

export function sourceNameRefusal(name: string, existing: readonly Pick<TrustedSource, "name">[]): string | null {
  if (!NAME_RE.test(name)) return "name: 1 to 40 letters, digits, spaces, dots, dashes or underscores";
  if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) return "a source with this name already exists";
  return null;
}

export function findSourceByName(list: readonly TrustedSource[], name: string): TrustedSource | undefined {
  return list.find((s) => s.name.toLowerCase() === name.trim().toLowerCase());
}

/** Why `group` may not use `source` right now, or null. */
export function sourceRefusal(source: TrustedSource | undefined, group: string): string | null {
  if (!source) return "unknown trusted source";
  if (!source.enabled) return "this trusted source is disabled";
  if (!source.groups.includes(group)) return "this trusted source is not allowed for this agent's group — an admin chooses which groups may use it";
  return null;
}

/** The exact text a sender signs; the body is the RAW bytes. */
export function signedText(timestamp: string, delivery: string, hookId: string, rawBody: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`v1:${timestamp}:${delivery}:${hookId}:`, "utf8"), rawBody]);
}

export function signCall(key: string, timestamp: string, delivery: string, hookId: string, rawBody: Buffer): string {
  return "v1=" + createHmac("sha256", key).update(signedText(timestamp, delivery, hookId, rawBody)).digest("hex");
}

export interface SignedHeaders {
  timestamp: string;
  delivery: string;
  signature: string;
}

export function signedHeaders(headers: Record<string, unknown>): SignedHeaders {
  const h = (n: string) => (typeof headers[n] === "string" ? (headers[n] as string).trim() : "");
  return { timestamp: h("x-shadok-timestamp"), delivery: h("x-shadok-delivery"), signature: h("x-shadok-signature") };
}

/**
 * Check a call's signature against the source's keys (decrypted by the caller).
 * Returns the id of the key that signed it, or why it is refused. The reason
 * never carries the expected signature.
 */
export function verifySignature(input: {
  keys: readonly { id: string; key: string }[];
  hookId: string;
  headers: SignedHeaders;
  rawBody: Buffer;
  nowMs: number;
}): { ok: true; keyId: string } | { ok: false; error: string } {
  const { timestamp, delivery, signature } = input.headers;
  if (!timestamp || !delivery || !signature)
    return { ok: false, error: "signed calls need X-Shadok-Timestamp, X-Shadok-Delivery and X-Shadok-Signature" };
  if (!/^\d{1,12}$/.test(timestamp)) return { ok: false, error: "X-Shadok-Timestamp must be a Unix time in seconds" };
  if (Math.abs(input.nowMs / 1000 - Number(timestamp)) > MAX_SKEW_SEC) return { ok: false, error: "timestamp too far from the server's clock" };
  if (!DELIVERY_RE.test(delivery)) return { ok: false, error: "X-Shadok-Delivery: 1 to 128 letters, digits, dots, dashes or underscores" };
  const presented = Buffer.from(signature);
  let keyId: string | null = null;
  // Every key is tried, match or not, so timing does not tell which one it was.
  for (const k of input.keys) {
    const expected = Buffer.from(signCall(k.key, timestamp, delivery, input.hookId, input.rawBody));
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) keyId = k.id;
  }
  return keyId ? { ok: true, keyId } : { ok: false, error: "bad signature" };
}

/** The body of a signed call: `{ instructions, data? }`, nothing else. */
export function parseSignedBody(rawBody: Buffer):
  | { ok: true; instructions: string; data: unknown; hasData: boolean }
  | { ok: false; status: 400 | 413; error: string } {
  let v: unknown;
  try {
    v = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { ok: false, status: 400, error: "the body must be JSON" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, status: 400, error: "the body must be a JSON object" };
  const unknown = Object.keys(v).filter((k) => k !== "instructions" && k !== "data");
  if (unknown.length) return { ok: false, status: 400, error: `unknown field(s): ${unknown.join(", ").slice(0, 200)} — only instructions and data` };
  const { instructions, data } = v as { instructions?: unknown; data?: unknown };
  if (typeof instructions !== "string" || !instructions.trim()) return { ok: false, status: 400, error: "instructions must be a non-empty string" };
  if ([...instructions].length > INSTRUCTIONS_MAX) return { ok: false, status: 413, error: `instructions are limited to ${INSTRUCTIONS_MAX} characters` };
  // The text is typed into a terminal: control characters (ESC above all) are
  // keystrokes there, not text.
  // eslint-disable-next-line no-control-regex
  const clean = instructions.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();
  return { ok: true, instructions: clean, data, hasData: data !== undefined };
}

// ── Delivery ids ──────────────────────────────────────────────────────────

export type Deliveries = Record<string, Record<string, number>>;

export function seenDelivery(d: Deliveries, hookId: string, delivery: string, nowMs: number): boolean {
  const at = d[hookId]?.[delivery];
  return at !== undefined && nowMs - at < DELIVERY_TTL_MS;
}

/** A new map with `delivery` recorded and expired or excess entries dropped. */
export function withDelivery(d: Deliveries, hookId: string, delivery: string, nowMs: number): Deliveries {
  const out: Deliveries = {};
  for (const [hook, ids] of Object.entries(d)) {
    const live = Object.entries(ids).filter(([, at]) => nowMs - at < DELIVERY_TTL_MS);
    if (live.length) out[hook] = Object.fromEntries(live);
  }
  const mine = Object.entries(out[hookId] ?? {}).filter(([id]) => id !== delivery);
  mine.push([delivery, nowMs]);
  out[hookId] = Object.fromEntries(mine.slice(-DELIVERIES_PER_HOOK));
  return out;
}

// ── Store ─────────────────────────────────────────────────────────────────

function storeFile(): string {
  const enc = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
  return path.join(os.homedir(), ".shadok-ai", "trusted-sources", enc + ".json");
}

function writePrivate(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function masterKey(): Buffer {
  const f = storeFile().replace(/\.json$/, ".key");
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    fs.writeFileSync(f, randomBytes(32), { mode: 0o600, flag: "wx" });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return fs.readFileSync(f);
}

export function sealKey(key: string, master: Buffer = masterKey()): SourceKey {
  const id = randomUUID().slice(0, 8);
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", master, iv);
  const ct = Buffer.concat([c.update(key, "utf8"), c.final(), c.getAuthTag()]);
  return { id, enc: `${iv.toString("base64url")}.${ct.toString("base64url")}`, createdAt: Date.now() };
}

/** The usable keys of a source; one that cannot be decrypted is skipped. */
export function openKeys(source: TrustedSource, master: Buffer = masterKey()): { id: string; key: string }[] {
  const out: { id: string; key: string }[] = [];
  for (const k of source.keys) {
    try {
      const [iv, ct] = k.enc.split(".").map((p) => Buffer.from(p, "base64url"));
      const d = createDecipheriv("aes-256-gcm", master, iv);
      d.setAuthTag(ct.subarray(ct.length - 16));
      out.push({ id: k.id, key: Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString("utf8") });
    } catch {
      console.log(`trusted-sources: key ${k.id} of "${source.name}" cannot be decrypted`);
    }
  }
  return out;
}

export function loadSources(): TrustedSource[] {
  try {
    const v = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    return Array.isArray(v)
      ? v.filter((s) => s && typeof s.id === "string" && typeof s.name === "string" && Array.isArray(s.groups) && Array.isArray(s.keys))
      : [];
  } catch {
    return [];
  }
}

export function saveSources(list: TrustedSource[]): void {
  writePrivate(storeFile(), JSON.stringify(list, null, 2));
}

export function loadDeliveries(): Deliveries {
  try {
    const v = JSON.parse(fs.readFileSync(storeFile().replace(/\.json$/, ".deliveries.json"), "utf8"));
    return v && typeof v === "object" ? (v as Deliveries) : {};
  } catch {
    return {};
  }
}

export function saveDeliveries(d: Deliveries): void {
  writePrivate(storeFile().replace(/\.json$/, ".deliveries.json"), JSON.stringify(d));
}
