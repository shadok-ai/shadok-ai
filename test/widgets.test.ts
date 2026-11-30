import { test } from "node:test";
import assert from "node:assert/strict";
import { BOOTSTRAP_ADMIN } from "../src/accounts.js";
import type { Group } from "../src/groups.js";
import { guestPatchFlow, type GuestSetup } from "../src/tg-guests.js";
import {
  type Widget,
  cleanLabel,
  normalizeOrigin,
  normalizeWidgets,
  parseOrigins,
  publicWidget,
  widgetAsDoor,
  widgetDeleteFlow,
  widgetDoors,
  widgetOpen,
  widgetPerAddress,
  widgetRetentionDays,
  widgetSnippet,
  widgetWriteFlow,
  withWidgetJoined,
  WIDGET_ID_RE,
  newWidgetId,
} from "../src/widgets.js";

// The web widget's record: docs/superpowers/specs/2026-11-30-web-widget-door-design.md,
// decisions 1 and 10.

const ID_A = "wg_" + "a".repeat(24);
const ID_B = "wg_" + "b".repeat(24);
const ext = (id = "g1", members: string[] = ["ada"]): Group =>
  ({ id, name: "Support", nature: "external", members }) as Group;
const SHUT: GuestSetup = { mode: "group", group: null, profile: null };
const ctx = (over: Record<string, unknown> = {}) => ({
  mode: "multi-tenant" as const,
  widgets: [] as Widget[],
  groups: [ext()],
  profileExists: () => true,
  profileSecrets: () => [] as string[],
  telegram: SHUT,
  whatsapp: SHUT,
  now: 1000,
  newId: () => ID_A,
  ...over,
});
const OPEN = { name: "Site", group: "g1", profile: "Helper", origins: ["https://example.org"], enabled: true };

test("a site is an https origin, with nothing after the host", () => {
  assert.equal(normalizeOrigin("https://example.org"), "https://example.org");
  assert.equal(normalizeOrigin(" https://Example.org/ "), "https://example.org");
  assert.equal(normalizeOrigin("https://example.org:8443"), "https://example.org:8443");
  assert.equal(normalizeOrigin("http://localhost:5173"), "http://localhost:5173");
  for (const bad of [
    "http://example.org",
    "https://example.org/shop",
    "https://example.org?x=1",
    "https://*.example.org",
    "example.org",
    "https://a.example https://b.example",
    "https://user:pw@example.org",
    "javascript:alert(1)",
    "https://example.org; script-src *",
    "",
    42,
  ])
    assert.equal(normalizeOrigin(bad), null, String(bad));
});

test("a list of sites reports the lines it would not take, and drops duplicates", () => {
  const r = parseOrigins(["https://example.org", "https://example.org/", "nope", " "]);
  assert.deepEqual(r.origins, ["https://example.org"]);
  assert.deepEqual(r.rejected, ["nope"]);
});

test("a label is one line with no control character", () => {
  assert.equal(cleanLabel("  Hello\n\tthere\u0000 ", 60), "Hello there");
  assert.equal(cleanLabel("x".repeat(100), 10), "x".repeat(10));
  assert.equal(cleanLabel("   ", 10), undefined);
  assert.equal(cleanLabel(7, 10), undefined);
});

test("a widget id is unguessable and recognisable", () => {
  const id = newWidgetId();
  assert.match(id, WIDGET_ID_RE);
  assert.notEqual(id, newWidgetId());
});

test("creating an open widget joins the instance to the group and remembers it did", () => {
  const r = widgetWriteFlow(ctx({ want: OPEN }));
  assert.ok(r.ok);
  assert.equal(r.widget.id, ID_A);
  assert.equal(r.widget.joined, true);
  assert.ok(widgetOpen(r.widget));
  assert.ok(r.groups[0].members.includes(BOOTSTRAP_ADMIN));
  assert.equal(r.widgets.length, 1);
});

test("a widget refuses a group that is not external, on or off", () => {
  const restricted = { id: "g1", name: "Team", nature: "restricted", members: ["ada"] } as Group;
  for (const enabled of [true, false]) {
    const r = widgetWriteFlow(ctx({ groups: [restricted], want: { ...OPEN, enabled } }));
    assert.ok(!r.ok);
    assert.match(r.error, /not an External group/);
  }
});

test("an open widget needs a profile and at least one site; a closed one may be a draft", () => {
  const noSite = widgetWriteFlow(ctx({ want: { ...OPEN, origins: [] } }));
  assert.ok(!noSite.ok && /at least one site/.test(noSite.error));
  const noProfile = widgetWriteFlow(ctx({ want: { ...OPEN, profile: "" } }));
  assert.ok(!noProfile.ok && /profile/.test(noProfile.error));
  const draft = widgetWriteFlow(ctx({ want: { name: "Draft", group: "g1" } }));
  assert.ok(draft.ok);
  assert.equal(draft.widget.enabled, false);
  assert.equal(draft.widget.joined, undefined);
  assert.ok(!draft.groups[0].members.includes(BOOTSTRAP_ADMIN));
});

test("omitting `enabled` never opens a door", () => {
  const { enabled: _e, ...rest } = OPEN;
  const r = widgetWriteFlow(ctx({ want: rest }));
  assert.ok(r.ok);
  assert.equal(r.widget.enabled, false);
});

test("a bad site address is refused by name rather than dropped", () => {
  const r = widgetWriteFlow(ctx({ want: { ...OPEN, origins: ["https://example.org", "http://plain.example"] } }));
  assert.ok(!r.ok);
  assert.match(r.error, /plain\.example/);
});

test("the shared rule holds: an external door's profile may carry no secret", () => {
  const r = widgetWriteFlow(ctx({ want: OPEN, profileSecrets: () => ["API_KEY"] }));
  assert.ok(!r.ok);
  assert.match(r.error, /API_KEY/);
});

test("a patch that names one field keeps the others", () => {
  const made = widgetWriteFlow(ctx({ want: { ...OPEN, perAddress: 7, retentionDays: 10, title: "Hi", accent: "#AA00FF" } }));
  assert.ok(made.ok);
  const r = widgetWriteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, want: { welcome: "Hello" } }));
  assert.ok(r.ok);
  assert.deepEqual(r.widget.origins, ["https://example.org"]);
  assert.equal(r.widget.enabled, true);
  assert.equal(r.widget.perAddress, 7);
  assert.equal(r.widget.retentionDays, 10);
  assert.equal(r.widget.title, "Hi");
  assert.equal(r.widget.accent, "#aa00ff");
  assert.equal(r.widget.welcome, "Hello");
  assert.equal(r.widget.joined, true);
  assert.equal(r.widget.createdAt, 1000);
});

test("a number that is not a positive integer goes back to the default", () => {
  const made = widgetWriteFlow(ctx({ want: { ...OPEN, perAddress: 7 } }));
  assert.ok(made.ok);
  const r = widgetWriteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, want: { perAddress: null } }));
  assert.ok(r.ok);
  assert.equal(r.widget.perAddress, undefined);
  assert.equal(widgetPerAddress(r.widget), 3);
  assert.equal(widgetRetentionDays({ retentionDays: -4 }), 30);
});

test("closing a widget takes back the membership it added — and only that one", () => {
  const made = widgetWriteFlow(ctx({ want: OPEN }));
  assert.ok(made.ok);
  const shut = widgetWriteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, want: { enabled: false } }));
  assert.ok(shut.ok);
  assert.ok(!shut.groups[0].members.includes(BOOTSTRAP_ADMIN));
  assert.equal(shut.widget.joined, undefined);
  // The admin was already a member before the door opened: theirs to keep.
  const own = widgetWriteFlow(ctx({ groups: [ext("g1", ["ada", BOOTSTRAP_ADMIN])], want: OPEN }));
  assert.ok(own.ok);
  assert.equal(own.widget.joined, undefined);
  const ownShut = widgetWriteFlow(ctx({ widgets: own.widgets, groups: own.groups, id: ID_A, want: { enabled: false } }));
  assert.ok(ownShut.ok);
  assert.ok(ownShut.groups[0].members.includes(BOOTSTRAP_ADMIN));
});

test("two widgets on one group: the first to close hands its membership to the other", () => {
  const a = widgetWriteFlow(ctx({ want: OPEN }));
  assert.ok(a.ok);
  const b = widgetWriteFlow(ctx({ widgets: a.widgets, groups: a.groups, want: OPEN, newId: () => ID_B }));
  assert.ok(b.ok);
  assert.equal(b.widget.joined, undefined);
  const shutA = widgetDeleteFlow(ctx({ widgets: b.widgets, groups: b.groups, id: ID_A }));
  assert.ok(shutA.ok);
  assert.ok(shutA.groups[0].members.includes(BOOTSTRAP_ADMIN));
  assert.equal(shutA.widgets.find((w) => w.id === ID_B)?.joined, true);
  assert.equal(shutA.handOver, undefined);
  const shutB = widgetDeleteFlow(ctx({ widgets: shutA.widgets, groups: shutA.groups, id: ID_B }));
  assert.ok(shutB.ok);
  assert.ok(!shutB.groups[0].members.includes(BOOTSTRAP_ADMIN));
});

test("a closing widget hands its membership to a bridge door that still needs the group", () => {
  const made = widgetWriteFlow(ctx({ want: OPEN }));
  assert.ok(made.ok);
  const door: GuestSetup = { mode: "dm-only", group: "g1", profile: "Helper" };
  const viaWa = widgetDeleteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, whatsapp: door }));
  assert.ok(viaWa.ok);
  assert.equal(viaWa.handOver, "whatsapp");
  assert.ok(viaWa.groups[0].members.includes(BOOTSTRAP_ADMIN));
  const viaTg = widgetDeleteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, telegram: door, whatsapp: door }));
  assert.ok(viaTg.ok);
  assert.equal(viaTg.handOver, "telegram");
});

test("a bridge door closing while a widget targets the group hands over to that widget", () => {
  const w = widgetWriteFlow(ctx({ groups: [ext("g1", ["ada", BOOTSTRAP_ADMIN])], want: OPEN }));
  assert.ok(w.ok);
  const open: GuestSetup = { mode: "dm-only", group: "g1", profile: "Helper", joined: true };
  const r = guestPatchFlow({
    mode: "multi-tenant",
    previous: open,
    want: { mode: "group", group: "g1", profile: "Helper" },
    groups: w.groups,
    profileExists: () => true,
    hasOwner: true,
    other: SHUT,
    others: widgetDoors(w.widgets),
  });
  assert.ok(r.ok);
  assert.equal(r.handOverTo, 0);
  assert.ok(r.groups[0].members.includes(BOOTSTRAP_ADMIN));
  assert.equal(withWidgetJoined(w.widgets, 0)[0].joined, true);
});

test("with no further doors the shared flow is what it was", () => {
  const open: GuestSetup = { mode: "dm-only", group: "g1", profile: "Helper", joined: true };
  const r = guestPatchFlow({
    mode: "multi-tenant",
    previous: open,
    want: { mode: "group", group: "g1", profile: "Helper" },
    groups: [ext("g1", ["ada", BOOTSTRAP_ADMIN])],
    profileExists: () => true,
    hasOwner: true,
  });
  assert.ok(r.ok);
  assert.equal(r.handOverTo, undefined);
  assert.ok(!r.groups[0].members.includes(BOOTSTRAP_ADMIN));
});

test("deleting leaves a tombstone: closed, id kept, retention kept, never editable again", () => {
  const made = widgetWriteFlow(ctx({ want: { ...OPEN, retentionDays: 10 } }));
  assert.ok(made.ok);
  const del = widgetDeleteFlow(ctx({ widgets: made.widgets, groups: made.groups, id: ID_A, now: 2000 }));
  assert.ok(del.ok);
  assert.equal(del.widgets.length, 1);
  const tomb = del.widgets[0];
  assert.equal(tomb.deleted, 2000);
  assert.equal(tomb.retentionDays, 10);
  assert.ok(!widgetOpen(tomb));
  assert.equal(widgetAsDoor(tomb).mode, "group");
  const edit = widgetWriteFlow(ctx({ widgets: del.widgets, groups: del.groups, id: ID_A, want: { enabled: true } }));
  assert.ok(!edit.ok && edit.status === 404);
  // A new widget never takes a tombstone's id.
  const again = widgetWriteFlow(ctx({ widgets: del.widgets, groups: del.groups, want: OPEN }));
  assert.ok(!again.ok && again.status === 500);
});

test("the store drops what it cannot read and keeps tombstones", () => {
  const rows = normalizeWidgets([
    { id: ID_A, name: "Site", enabled: true, group: "g1", profile: "Helper", origins: ["https://example.org", "bad"], perAddress: "9", createdAt: 5 },
    { id: "wg_short", group: "g1" },
    { id: ID_A, group: "g1" },
    { id: ID_B, group: "g1", deleted: 9 },
    null,
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].origins, ["https://example.org"]);
  assert.equal(rows[0].perAddress, undefined);
  assert.equal(rows[1].deleted, 9);
  assert.deepEqual(normalizeWidgets("nonsense"), []);
});

test("the cockpit is never shown the bookkeeping, and the snippet needs a public address", () => {
  const made = widgetWriteFlow(ctx({ want: OPEN }));
  assert.ok(made.ok);
  const pub = publicWidget(made.widget) as Record<string, unknown>;
  assert.ok(!("joined" in pub) && !("deleted" in pub));
  assert.equal(widgetSnippet(null, ID_A), null);
  assert.equal(
    widgetSnippet("https://cockpit.example", ID_A),
    `<script async src="https://cockpit.example/widget.js" data-widget="${ID_A}"></script>`,
  );
  assert.equal(widgetSnippet("https://cockpit.example", '"><script>'), null);
});

// Wiring, read from the source: the pure flows above prove nothing if the
// routes do not call them — and the two bridge doors must count the widgets,
// or closing the Telegram door would evict the instance from a group a widget
// still serves.
test("the routes are admin-only writes from a browser, and the bridge doors count the widgets", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const route = (head: string) => {
    const i = src.indexOf(head);
    assert.ok(i > 0, head);
    return src.slice(i, i + 700);
  };
  assert.match(route('app.put("/widgets"'), /accountAdmin\(req, res, true,/);
  assert.match(route('app.put("/widgets"'), /migratedIsolationRefusal/);
  assert.match(route('app.delete("/widgets/:id"'), /accountAdmin\(req, res, true,/);
  assert.match(route('app.get("/widgets"'), /accountAdmin\(req, res, false,/);
  assert.match(route('app.get("/widgets"'), /deleted === undefined/);
  assert.equal(src.split("others: widgetDoors(loadWidgets())").length - 1, 2);
  assert.equal(src.split("saveWidgets(withWidgetJoined(loadWidgets(), flow.handOverTo))").length - 1, 2);
});

test("a widget's profile is a door profile: the secret seal reads the widgets too", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const i = src.indexOf("function externalDoorProfiles()");
  const body = src.slice(i, src.indexOf("\n}\n", i));
  assert.match(body, /widgetDoors\(loadWidgets\(\)\.filter\(\(w\) => w\.deleted === undefined\)\)/);
  assert.match(body, /\[guestSetupForCwd\(cfg, cwd\), waGuestSetupForCwd\(cfg, cwd\), \.\.\.widgets\]/);
  assert.match(body, /nature === "external"\) out\.push\(profile\)/);
  // What the loop reads off a widget: its group and profile, on or off.
  const off: Widget = { id: ID_A, name: "Site", enabled: false, group: "g1", profile: "Helper", origins: [], createdAt: 1 };
  assert.deepEqual([widgetAsDoor(off).group, widgetAsDoor(off).profile], ["g1", "Helper"]);
});
