import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { secretNameRefusal } from "./secrets.js";
import { sourceNameRefusal, type TrustedSource } from "./trusted-sources.js";

/**
 * An AGENT asking an admin for a trusted source, instead of asking a person to
 * create one by hand and paste its key somewhere.
 *
 * The admin stays the one who decides — an agent that could mint a source would
 * be able to give itself instructions, which is the whole thing a source
 * guards — but the decision shrinks to one click, and the key never travels
 * through a person: on approval the server generates it and writes it straight
 * into the vault, bound to the requesting agent's profile. Nobody sees it,
 * nobody copies it into a chat, and the agent receives it as an environment
 * variable at its next spawn.
 */

export interface SourceRequest {
  id: string;
  /** The source name asked for. */
  name: string;
  /** Group ids asked for. The admin may change them at approval. */
  groups: string[];
  /** The vault name the key is stored under. */
  secret: string;
  /** Why the agent needs it, in its own words (shown to the admin). */
  reason?: string;
  sessionId: string;
  /** The agent's cockpit name at request time. */
  agent: string;
  /** The vault unit the key is written into: the agent's own. */
  unit: string;
  /** The profile the key is bound to: the agent's own. */
  profile: string;
  requestedAt: number;
  status: "pending" | "approved" | "declined";
  decidedBy?: string;
  decidedAt?: number;
  /** The source created on approval. */
  sourceId?: string;
  /** The admin report filed to notify; resolved with the decision. */
  reportId?: string;
}

export const REASON_MAX = 500;
/** Pending requests one agent may have at once. */
export const MAX_PENDING_PER_AGENT = 3;
/** Decided requests are kept this long, for the record. */
export const DECIDED_TTL_MS = 30 * 24 * 3600_000;

export type RequestInput = { name: string; groups: string[]; secret: string; reason?: string };

/**
 * Validate what an agent asked for. Groups may be named by id or by name, but an
 * unknown one is REFUSED, never dropped: a source quietly allowed to fewer
 * groups than asked would look granted and fail at the first call.
 */
export function requestInput(
  raw: unknown,
  ctx: {
    sources: readonly Pick<TrustedSource, "name">[];
    pending: readonly SourceRequest[];
    groups: readonly { id: string; name: string }[];
    /** Whether `secret` already exists in the agent's vault unit. */
    secretExists: (name: string) => boolean;
  },
): { ok: true; input: RequestInput } | { ok: false; error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const bad = sourceNameRefusal(name, ctx.sources);
  if (bad) return { ok: false, error: bad };
  if (ctx.pending.some((r) => r.status === "pending" && r.name.toLowerCase() === name.toLowerCase()))
    return { ok: false, error: "a request for this source name is already waiting for an admin" };

  const asked = Array.isArray(b.groups) ? b.groups.filter((g): g is string => typeof g === "string" && !!g.trim()).map((g) => g.trim()) : [];
  if (!asked.length) return { ok: false, error: "name at least one group whose agents will use the source" };
  const ids: string[] = [];
  const unknown: string[] = [];
  for (const g of asked) {
    const hit = ctx.groups.find((x) => x.id === g) ?? ctx.groups.find((x) => x.name.toLowerCase() === g.toLowerCase());
    if (hit) ids.push(hit.id);
    else unknown.push(g);
  }
  if (unknown.length) return { ok: false, error: `unknown group(s): ${unknown.join(", ").slice(0, 200)} — known: ${ctx.groups.map((g) => g.name).join(", ").slice(0, 300)}` };

  const secret = typeof b.secret === "string" ? b.secret.trim() : "";
  if (!secret) return { ok: false, error: "name the vault secret the key will be stored under (e.g. GATEWAY_HOOK_KEY)" };
  const badSecret = secretNameRefusal(secret);
  if (badSecret) return { ok: false, error: badSecret };
  // Never overwrite: an approval that replaced an existing credential would
  // break whatever used it, and the admin would not have been told.
  if (ctx.secretExists(secret)) return { ok: false, error: `a secret named ${secret} already exists — choose another name` };
  if (ctx.pending.some((r) => r.status === "pending" && r.secret === secret)) return { ok: false, error: `a pending request already uses the secret name ${secret}` };

  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (reason.length > REASON_MAX) return { ok: false, error: `reason too long (max ${REASON_MAX} characters)` };
  return { ok: true, input: { name, groups: [...new Set(ids)], secret, ...(reason ? { reason } : {}) } };
}

/** Why this agent may not file another request now, or null. */
export function pendingRefusal(list: readonly SourceRequest[], sessionId: string): string | null {
  const n = list.filter((r) => r.sessionId === sessionId && r.status === "pending").length;
  return n >= MAX_PENDING_PER_AGENT ? `this agent already has ${n} requests waiting for an admin` : null;
}

export function newRequest(
  input: RequestInput,
  who: { sessionId: string; agent: string; unit: string; profile: string },
  now: number,
): SourceRequest {
  return { id: randomUUID(), ...input, ...who, requestedAt: now, status: "pending" };
}

/** Drop decided requests past their TTL. Pending ones stay until decided. */
export function pruneRequests(list: readonly SourceRequest[], now: number): SourceRequest[] {
  return list.filter((r) => r.status === "pending" || now - (r.decidedAt ?? r.requestedAt) <= DECIDED_TTL_MS);
}

/** The admin notification's body. Never carries a key (there is none yet). */
export function requestReportBody(r: SourceRequest, groupNames: (id: string) => string, link: string | null): string {
  return [
    `Source: ${r.name}`,
    `Groups: ${r.groups.map(groupNames).join(", ")}`,
    `Key stored as secret ${r.secret}, for the profile ${r.profile}`,
    ...(r.reason ? ["", r.reason] : []),
    "",
    `Approve or decline it in ${link ?? "the cockpit"} → settings menu → Trusted webhook sources…`,
    "On approval the key goes straight into the vault — nobody sees it.",
  ].join("\n");
}

/** What the agent is told once an admin decided. */
export function decisionMessage(r: SourceRequest, groupNames: (id: string) => string): string {
  if (r.status === "declined")
    return `[shadok] Your request for the trusted webhook source "${r.name}" was declined by ${r.decidedBy ?? "an admin"}. Nothing was created. Do not try another way around it; tell the person if it matters.`;
  return [
    `[shadok] Your request for the trusted webhook source "${r.name}" was approved by ${r.decidedBy ?? "an admin"}, for the group(s): ${r.groups.map(groupNames).join(", ") || "none"}.`,
    `Its key is in the vault as ${r.secret}, bound to the profile ${r.profile}. Agents receive secrets when they start, so reload yourself (the shadok-reload skill) to have it as $${r.secret}; agents of that profile spawned from now on get it too.`,
    "Never print the key or paste it in a chat. Then carry on with what you were doing.",
  ].join("\n");
}

// ── Store ─────────────────────────────────────────────────────────────────

function storeFile(): string {
  const enc = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
  return path.join(os.homedir(), ".shadok-ai", "trusted-sources", enc + ".requests.json");
}

export function loadRequests(): SourceRequest[] {
  try {
    const v = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    return Array.isArray(v) ? v.filter((r) => r && typeof r.id === "string" && typeof r.name === "string" && Array.isArray(r.groups)) : [];
  } catch {
    return [];
  }
}

export function saveRequests(list: readonly SourceRequest[]): void {
  const file = storeFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
