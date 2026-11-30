import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DeploymentMode } from "./capability.js";
import type { GuestLimits } from "./guest-admit.js";
import type { Group } from "./groups.js";
import { instanceKey } from "./paths.js";
import { type GuestSetup, GUEST_SETUP_OFF, guestPatchFlow } from "./tg-guests.js";
import { WIDGET_ID_RE } from "./web-guests.js";

/**
 * Web widgets: a chat box a website embeds, as a door into an EXTERNAL group.
 *
 * This file is the door's RECORD and the rules for writing one — pure, plus a
 * thin store. Nothing here serves a visitor: the socket, the frame and the
 * loader are later steps of
 * docs/superpowers/specs/2026-11-30-web-widget-door-design.md.
 *
 * A widget is a third kind of door beside Telegram's and WhatsApp's, and the
 * trust decision is theirs, reused: `widgetAsDoor` states a widget in the
 * shared `GuestSetup` shape (as the WhatsApp route does — a door with no owner
 * is `dm-only`), so `guestPatchFlow` decides the profile rules and the
 * instance's membership of the group for all three.
 */

export interface Widget {
  /** Public and unguessable: it is what a site's snippet carries. Never reused. */
  id: string;
  name: string;
  enabled: boolean;
  /** Id of the EXTERNAL group visitors' agents are born into. */
  group: string;
  /** Profile every visitor's agent is spawned on. May be empty while disabled. */
  profile: string;
  /** Sites allowed to embed the box, as origins (`https://example.org`). */
  origins: string[];
  /** The admission ceiling (`guestLimitsOf`); absent means the defaults. */
  limits?: Partial<GuestLimits>;
  /** New conversations per hour from one client address; absent = default. */
  perAddress?: number;
  /** Days without activity before a conversation is ended; absent = default. */
  retentionDays?: number;
  title?: string;
  welcome?: string;
  placeholder?: string;
  accent?: string;
  /** True only when opening THIS widget put the instance into the group's
   *  members — see `GuestSetup.joined`. */
  joined?: boolean;
  createdAt: number;
  /**
   * When it was deleted. A deleted widget stays as a tombstone: its id must
   * never be minted again, and the conversations it left behind still need its
   * `retentionDays` to be cleared.
   */
  deleted?: number;
}

export const WIDGET_PER_ADDRESS = 3;
export const WIDGET_RETENTION_DAYS = 30;
export const WIDGET_ORIGINS_MAX = 20;

export { WIDGET_ID_RE };

export function newWidgetId(): string {
  return "wg_" + randomBytes(12).toString("hex");
}

const positiveInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;

/** A hand-edited value that is not a positive integer reads as "not set", for
 *  the reason `guestLimitsOf` gives: a typo must not shut a door in silence. */
export function widgetPerAddress(w: Pick<Widget, "perAddress">): number {
  return positiveInt(w.perAddress) ?? WIDGET_PER_ADDRESS;
}

export function widgetRetentionDays(w: Pick<Widget, "retentionDays">): number {
  return positiveInt(w.retentionDays) ?? WIDGET_RETENTION_DAYS;
}

/** May visitors write through it? */
export function widgetOpen(w: Widget): boolean {
  return w.enabled === true && w.deleted === undefined && !!w.group && !!w.profile && w.origins.length > 0;
}

/**
 * A site, as the origin a browser would name it — or null when the text is not
 * one. HTTPS only, except a loopback host (a developer's own page): the frame
 * is refused by `frame-ancestors` anywhere else, and an `http:` site would let
 * anyone on the path rewrite the page that holds the visitor's token.
 *
 * No wildcard: `frame-ancestors` would accept one, but a list that says
 * "every subdomain" is a list nobody reads again.
 */
export function normalizeOrigin(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (!text || text.length > 300 || /[\s*,;'"]/.test(text)) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return null;
  return u.origin;
}

/** What a list of sites amounts to: `rejected` names what was not an origin,
 *  so the panel can say WHICH line it would not take. */
export function parseOrigins(v: unknown): { origins: string[]; rejected: string[] } {
  const origins: string[] = [];
  const rejected: string[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    if (typeof raw === "string" && !raw.trim()) continue;
    const o = normalizeOrigin(raw);
    if (!o) rejected.push(String(raw).slice(0, 80));
    else if (!origins.includes(o)) origins.push(o);
  }
  return { origins, rejected };
}

/** Control characters and the two Unicode line separators. Built from a
 *  string: written as a regex literal, the separators end the literal for some
 *  parsers. */
const CONTROL_CHARS = new RegExp("[\\u0000-\\u001f\\u007f\\u2028\\u2029]+", "g");

/**
 * Display text an admin typed for the box: one line, no control character.
 * It is drawn as TEXT by the frame, never as markup — this is not what makes
 * it safe, it is what keeps a pasted line break out of a one-line header.
 */
export function cleanLabel(v: unknown, max: number): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return t || undefined;
}

export function cleanAccent(v: unknown): string | undefined {
  return typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim().toLowerCase() : undefined;
}

function cleanLimits(v: unknown): Partial<GuestLimits> | undefined {
  if (!v || typeof v !== "object") return undefined;
  const out: Partial<GuestLimits> = {};
  for (const k of ["live", "perHour"] as const) {
    const n = positiveInt((v as Record<string, unknown>)[k]);
    if (n) out[k] = n;
  }
  return out.live || out.perHour ? out : undefined;
}

/** The store's rows, with anything unreadable dropped. A row whose id is not a
 *  widget id is dropped rather than repaired: the id is public and load-bearing. */
export function normalizeWidgets(raw: unknown): Widget[] {
  const out: Widget[] = [];
  const seen = new Set<string>();
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || !WIDGET_ID_RE.test(o.id) || seen.has(o.id)) continue;
    if (typeof o.group !== "string" || !o.group) continue;
    seen.add(o.id);
    const w: Widget = {
      id: o.id,
      name: cleanLabel(o.name, 60) ?? "Widget",
      enabled: o.enabled === true,
      group: o.group,
      profile: typeof o.profile === "string" ? o.profile : "",
      origins: parseOrigins(o.origins).origins.slice(0, WIDGET_ORIGINS_MAX),
      createdAt: typeof o.createdAt === "number" ? o.createdAt : 0,
    };
    const limits = cleanLimits(o.limits);
    if (limits) w.limits = limits;
    const perAddress = positiveInt(o.perAddress);
    if (perAddress) w.perAddress = perAddress;
    const retentionDays = positiveInt(o.retentionDays);
    if (retentionDays) w.retentionDays = retentionDays;
    for (const [k, max] of [["title", 60], ["welcome", 300], ["placeholder", 80]] as const) {
      const t = cleanLabel(o[k], max);
      if (t) w[k] = t;
    }
    const accent = cleanAccent(o.accent);
    if (accent) w.accent = accent;
    if (o.joined === true) w.joined = true;
    if (typeof o.deleted === "number") w.deleted = o.deleted;
    out.push(w);
  }
  return out;
}

/**
 * A widget in the shape the shared door rules read. `dm-only` is how a door
 * with no owner to protect is written (the WhatsApp route does the same); a
 * widget that is off, deleted or incomplete is a closed door.
 */
export function widgetAsDoor(w: Widget | null | undefined): GuestSetup {
  if (!w) return GUEST_SETUP_OFF;
  const s: GuestSetup = { mode: widgetOpen(w) ? "dm-only" : "group", group: w.group, profile: w.profile || null };
  if (w.joined === true) s.joined = true;
  if (w.limits) s.limits = { ...w.limits };
  return s;
}

/** What the cockpit may be shown: everything but the bookkeeping. */
export type PublicWidget = Omit<Widget, "joined" | "deleted">;

export function publicWidget(w: Widget): PublicWidget {
  const { joined: _joined, deleted: _deleted, ...rest } = w;
  return rest;
}

/** The tag a site pastes, or null while the instance's public address is unknown. */
export function widgetSnippet(origin: string | null, id: string): string | null {
  if (!origin || !WIDGET_ID_RE.test(id)) return null;
  return `<script async src="${origin}/widget.js?id=${id}"></script>`;
}

export type WidgetFlow =
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      widgets: Widget[];
      groups: Group[];
      widget: Widget;
      /** The door that inherits a membership this widget no longer needs. A
       *  widget heir is already marked in `widgets`; the two bridges' setups
       *  live in the config, so the route marks those. */
      handOver?: "telegram" | "whatsapp";
    };

interface FlowContext {
  mode: DeploymentMode;
  widgets: readonly Widget[];
  groups: readonly Group[];
  profileExists: (name: string) => boolean;
  profileSecrets: (name: string) => readonly string[];
  telegram: GuestSetup;
  whatsapp: GuestSetup;
  now: number;
}

/** Run the shared door decision for `next` replacing `prev`, and fold the
 *  membership bookkeeping back into the list. */
function settle(ctx: FlowContext, prev: Widget | null, next: Widget, rest: Widget[]): WidgetFlow {
  const flow = guestPatchFlow({
    mode: ctx.mode,
    previous: widgetAsDoor(prev),
    want: widgetAsDoor(next),
    groups: ctx.groups,
    profileExists: ctx.profileExists,
    profileSecrets: ctx.profileSecrets,
    // A widget has no owner to protect, like WhatsApp's door.
    hasOwner: true,
    other: ctx.telegram,
    others: [ctx.whatsapp, ...rest.map(widgetAsDoor)],
  });
  if (!flow.ok) return flow;
  const widget: Widget = { ...next };
  if (flow.setup.joined === true) widget.joined = true;
  else delete widget.joined;
  let handOver: "telegram" | "whatsapp" | undefined;
  if (flow.handOver) handOver = "telegram";
  else if (flow.handOverTo === 0) handOver = "whatsapp";
  else if (flow.handOverTo !== undefined) rest[flow.handOverTo - 1] = { ...rest[flow.handOverTo - 1], joined: true };
  // Position is kept: the list is what the panel shows, in creation order.
  const widgets = ctx.widgets.map((w) => (w.id === widget.id ? widget : rest.find((r) => r.id === w.id) ?? w));
  if (!prev) widgets.push(widget);
  return { ok: true, widgets, groups: flow.groups, widget, ...(handOver ? { handOver } : {}) };
}

/**
 * Create a widget (no `id`) or change one — the whole decision, transport-free.
 *
 * A field the request does not name is KEPT (assert-only, like the admission
 * ceiling in `guestPatchFlow`): a panel that saves only the switch must not
 * erase the sites list.
 *
 * The group must be EXTERNAL, whether or not the widget is on. A restricted
 * group gives every stranger the same Unix user; behind a public web page that
 * is the leak the external nature exists to prevent, so it is refused here
 * rather than left to whoever flips the switch later.
 */
export function widgetWriteFlow(
  ctx: FlowContext & { id?: string; want: Record<string, unknown>; newId?: () => string },
): WidgetFlow {
  const b = ctx.want;
  const prev = ctx.id ? ctx.widgets.find((w) => w.id === ctx.id && w.deleted === undefined) ?? null : null;
  if (ctx.id && !prev) return { ok: false, status: 404, error: "no such widget" };
  const groupId = typeof b.group === "string" ? b.group.trim() : prev?.group ?? "";
  if (!groupId) return { ok: false, status: 400, error: "choose the external group this widget opens into" };
  const g = ctx.groups.find((x) => x.id === groupId);
  if (!g) return { ok: false, status: 400, error: "no such group" };
  if (g.nature !== "external")
    return {
      ok: false,
      status: 400,
      error: `"${g.name}" is not an External group — a web widget needs one, so each visitor is sealed from the others`,
    };
  const name = "name" in b ? cleanLabel(b.name, 60) : prev?.name;
  if (!name) return { ok: false, status: 400, error: "give the widget a name" };
  let origins = prev?.origins ?? [];
  if ("origins" in b) {
    const parsed = parseOrigins(b.origins);
    if (parsed.rejected.length)
      return {
        ok: false,
        status: 400,
        error: `not a site address: ${parsed.rejected.join(", ")} — write each one like https://example.org (no path)`,
      };
    if (parsed.origins.length > WIDGET_ORIGINS_MAX)
      return { ok: false, status: 400, error: `at most ${WIDGET_ORIGINS_MAX} sites per widget` };
    origins = parsed.origins;
  }
  const profile = typeof b.profile === "string" ? b.profile.trim() : prev?.profile ?? "";
  // Only an explicit `true` opens: a hand-made request must never open a door
  // by omitting a field.
  const enabled = "enabled" in b ? b.enabled === true : prev?.enabled ?? false;
  if (enabled && !profile) return { ok: false, status: 400, error: "choose the profile visitors' agents run on" };
  if (enabled && !origins.length)
    return { ok: false, status: 400, error: "name at least one site allowed to show this widget" };
  let id = prev?.id;
  if (!id) {
    const taken = new Set(ctx.widgets.map((w) => w.id));
    const mint = ctx.newId ?? newWidgetId;
    for (let i = 0; i < 5 && (!id || taken.has(id)); i++) id = mint();
    if (!id || taken.has(id) || !WIDGET_ID_RE.test(id))
      return { ok: false, status: 500, error: "could not draw a widget id" };
  }
  const next: Widget = { id, name, enabled, group: groupId, profile, origins, createdAt: prev?.createdAt ?? ctx.now };
  // Numbers: an explicit null (or anything that is not a positive integer)
  // goes back to the default; an absent key keeps what was set.
  const limits = "limits" in b ? cleanLimits(b.limits) : prev?.limits;
  if (limits) next.limits = limits;
  const perAddress = "perAddress" in b ? positiveInt(b.perAddress) : prev?.perAddress;
  if (perAddress) next.perAddress = perAddress;
  const retentionDays = "retentionDays" in b ? positiveInt(b.retentionDays) : prev?.retentionDays;
  if (retentionDays) next.retentionDays = retentionDays;
  for (const [k, max] of [["title", 60], ["welcome", 300], ["placeholder", 80]] as const) {
    const t = k in b ? cleanLabel(b[k], max) : prev?.[k];
    if (t) next[k] = t;
  }
  const accent = "accent" in b ? cleanAccent(b.accent) : prev?.accent;
  if (accent) next.accent = accent;
  if (prev?.joined) next.joined = true;
  const rest = ctx.widgets.filter((w) => w.id !== id).map((w) => ({ ...w }));
  return settle(ctx, prev, next, rest);
}

/**
 * Delete a widget: the door closes, its membership is released or handed on,
 * and a tombstone stays (see `Widget.deleted`). Its conversations are not
 * touched here.
 */
export function widgetDeleteFlow(ctx: FlowContext & { id: string }): WidgetFlow {
  const prev = ctx.widgets.find((w) => w.id === ctx.id && w.deleted === undefined) ?? null;
  if (!prev) return { ok: false, status: 404, error: "no such widget" };
  const tomb: Widget = {
    id: prev.id,
    name: prev.name,
    enabled: false,
    group: prev.group,
    profile: "",
    origins: [],
    createdAt: prev.createdAt,
    deleted: ctx.now,
    ...(prev.retentionDays ? { retentionDays: prev.retentionDays } : {}),
  };
  const rest = ctx.widgets.filter((w) => w.id !== prev.id).map((w) => ({ ...w }));
  return settle(ctx, prev, tomb, rest);
}

/** The widgets as further doors for the Telegram and WhatsApp writes
 *  (`guestPatchFlow`'s `others`), index-aligned with `widgets`. */
export function widgetDoors(widgets: readonly Widget[]): GuestSetup[] {
  return widgets.map(widgetAsDoor);
}

/** Mark the widget a bridge's door handed its membership to. */
export function withWidgetJoined(widgets: readonly Widget[], index: number): Widget[] {
  return widgets.map((w, i) => (i === index ? { ...w, joined: true } : w));
}

// ── Store ─────────────────────────────────────────────────────────────────

function storeFile(): string {
  return path.join(os.homedir(), ".shadok-ai", "widgets", instanceKey() + ".json");
}

export function loadWidgets(): Widget[] {
  try {
    return normalizeWidgets(JSON.parse(fs.readFileSync(storeFile(), "utf8")));
  } catch {
    return [];
  }
}

export function saveWidgets(list: readonly Widget[]): void {
  const f = storeFile();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, f);
}
