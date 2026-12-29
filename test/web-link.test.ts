import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  createLinkCodes,
  isGuestDmRow,
  linkHonoured,
  nextWebLink,
  readLinkKey,
  signLinkKey,
  webLinkReply,
  type WebLink,
} from "../src/web-link.js";
import { guestCommandRefusal, guestOpeningPrompt, guestPatchFlow, guestWebLinkOn, isGuestOpeningPrompt, normalizeGuestSetup, type GuestSetup } from "../src/tg-guests.js";
import { applyGuestSetup, guestSetupForCwd, type Config } from "../src/config.js";
import { startWidgetBridge, type SocketLike } from "../src/widget-bridge.js";
import { promptEchoLabel } from "../src/telegram.js";
import { renderLinkFrame, widgetFrameCsp } from "../src/widget-page.js";

// A Telegram guest reaching their agent from a hosted web page.
// docs/superpowers/specs/2026-12-29-telegram-dm-web-link-design.md

const SECRET = "test-signing-secret";
const S1 = "11111111-2222-4333-8444-555555555555";
const S2 = "99999999-2222-4333-8444-555555555555";
const NOW = 1_700_000_000_000;

// ── Codes ─────────────────────────────────────────────────────────────────

test("a code opens once, and an unknown, used or expired code all read the same", () => {
  const codes = createLinkCodes({ ttlMs: 1000 });
  const c = codes.mint(S1, 3, NOW);
  assert.match(c, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(codes.consume(c, NOW + 10), { sessionId: S1, epoch: 3 });
  assert.equal(codes.consume(c, NOW + 20), null);
  const late = codes.mint(S1, 4, NOW);
  assert.equal(codes.consume(late, NOW + 1000), null);
  for (const bad of [undefined, 42, "", "x".repeat(22), "../../etc/passwd"]) assert.equal(codes.consume(bad, NOW), null);
});

test("a new code for a conversation kills its previous one; other conversations keep theirs", () => {
  const codes = createLinkCodes();
  const a1 = codes.mint(S1, 1, NOW);
  const b = codes.mint(S2, 1, NOW);
  const a2 = codes.mint(S1, 2, NOW);
  assert.equal(codes.consume(a1, NOW), null);
  assert.deepEqual(codes.consume(a2, NOW), { sessionId: S1, epoch: 2 });
  assert.deepEqual(codes.consume(b, NOW), { sessionId: S2, epoch: 1 });
});

test("the store is bounded: past the cap the oldest code goes first", () => {
  const codes = createLinkCodes({ max: 2 });
  const ids = ["a", "b", "c"].map((x) => x.repeat(8) + "-2222-4333-8444-555555555555");
  const [c1, c2, c3] = ids.map((id) => codes.mint(id, 1, NOW));
  assert.equal(codes.size(), 2);
  assert.equal(codes.consume(c1, NOW), null);
  assert.ok(codes.consume(c2, NOW));
  assert.ok(codes.consume(c3, NOW));
});

// ── Keys ──────────────────────────────────────────────────────────────────

test("a key round-trips, and a tampered, foreign or malformed one reads nothing", () => {
  const k = signLinkKey(SECRET, S1, 2);
  assert.deepEqual(readLinkKey(SECRET, k), { sessionId: S1, epoch: 2 });
  assert.equal(readLinkKey("another-secret", k), null);
  assert.equal(readLinkKey(SECRET, k.replace(".2.", ".3.")), null);
  assert.equal(readLinkKey(SECRET, k.replace(S1, S2)), null);
  for (const bad of [undefined, "", "l1", `l1.${S1}.0.x`, `v1.${S1}.2.x`, "x".repeat(300)]) assert.equal(readLinkKey(SECRET, bad), null);
});

test("each link is a new epoch, starting at 1 and surviving a malformed record", () => {
  assert.deepEqual(nextWebLink(undefined, NOW), { epoch: 1, issuedAt: NOW });
  assert.equal(nextWebLink({ epoch: 4, issuedAt: 1 }, NOW).epoch, 5);
  assert.equal(nextWebLink({ epoch: -3, issuedAt: 1 } as WebLink, NOW).epoch, 1);
});

// ── Which conversation a key opens ────────────────────────────────────────

const guestRow = (over: object = {}) => ({
  sessionId: S1,
  group: "g1",
  name: "Ada",
  telegram: { chatId: 4242 },
  webLink: { epoch: 2, issuedAt: NOW },
  ...over,
});

test("only a guest's DM conversation in the door's group is a linkable one", () => {
  assert.ok(isGuestDmRow(guestRow(), "g1"));
  assert.ok(!isGuestDmRow(guestRow({ group: "other" }), "g1"), "another group (the owner's DM in group+dm mode)");
  assert.ok(!isGuestDmRow(guestRow({ telegram: { chatId: -100123, threadId: 7 } }), "g1"), "a board topic");
  assert.ok(!isGuestDmRow(guestRow({ telegram: null }), "g1"), "a web or WhatsApp conversation");
  assert.ok(!isGuestDmRow(guestRow(), null));
});

test("a key is honoured only for the current epoch, while the door hands out links", () => {
  const key = signLinkKey(SECRET, S1, 2);
  const h = (rows: object[], guestGroup: string | null = "g1", k: unknown = key) =>
    linkHonoured({ secret: SECRET, key: k, channels: rows as any, guestGroup });
  assert.equal(h([guestRow()])?.sessionId, S1);
  assert.equal(h([guestRow({ webLink: { epoch: 3, issuedAt: NOW } })]), null, "a newer /web revokes it");
  assert.equal(h([guestRow({ webLink: undefined })]), null);
  assert.equal(h([guestRow()], null), null, "the switch off refuses every key");
  assert.equal(h([]), null, "an erased conversation");
  assert.equal(h([guestRow({ group: "g2" })]), null);
  assert.equal(h([guestRow()], "g1", signLinkKey("other", S1, 2)), null);
});

test("what the guest is told carries the URL, its limits and the rotation", () => {
  const ok = webLinkReply({ ok: true, url: "https://cockpit.example/c/abc" });
  assert.ok(ok.includes("https://cockpit.example/c/abc"));
  assert.match(ok, /once/);
  assert.match(ok, /10 minutes/);
  assert.match(ok, /previous browser/);
  assert.match(webLinkReply({ ok: false, reason: "no-conversation" }), /first message/);
  assert.match(webLinkReply({ ok: false, reason: "no-address" }), /not available/);
});

// ── The switch ────────────────────────────────────────────────────────────

const OPEN: GuestSetup = { mode: "dm-only", group: "g1", profile: "Helper" };

test("the switch is on only with an open door and an explicit true", () => {
  assert.ok(guestWebLinkOn({ ...OPEN, webLink: true }));
  assert.ok(!guestWebLinkOn(OPEN));
  assert.ok(!guestWebLinkOn({ ...OPEN, mode: "group", webLink: true }), "a closed door hands out nothing");
  assert.equal(normalizeGuestSetup({ ...OPEN, webLink: true }).webLink, true);
  assert.equal(normalizeGuestSetup({ ...OPEN, webLink: "yes" as any }).webLink, undefined);
});

test("the switch is assert-only: a patch that does not name it keeps it, an explicit false clears it", () => {
  const groups = [{ id: "g1", name: "Guests", nature: "external", members: ["admin"] }] as any;
  const flow = (previous: GuestSetup, want: GuestSetup) =>
    guestPatchFlow({ mode: "multi-tenant", previous, want, groups, profileExists: () => true, hasOwner: true });
  const kept = flow({ ...OPEN, webLink: true }, OPEN);
  assert.ok(kept.ok && kept.setup.webLink === true);
  const off = flow({ ...OPEN, webLink: true }, { ...OPEN, webLink: false });
  assert.ok(off.ok && off.setup.webLink === undefined);
  const on = flow(OPEN, { ...OPEN, webLink: true });
  assert.ok(on.ok && on.setup.webLink === true);
});

test("the switch survives the config file", () => {
  const cfg = applyGuestSetup({} as Config, "/srv/x", { ...OPEN, webLink: true });
  assert.equal(guestSetupForCwd(cfg, "/srv/x").webLink, true);
  const off = applyGuestSetup({} as Config, "/srv/x", OPEN);
  assert.equal(guestSetupForCwd(off, "/srv/x").webLink, undefined);
});

test("/web is answered by the bridge before the guest refusal, and is refused like any command when no link is handed out", () => {
  assert.ok(guestCommandRefusal("web"), "with the switch off, /web is just another refused command");
  const src = fs.readFileSync(new URL("../src/telegram.ts", import.meta.url), "utf8");
  const web = src.indexOf('if (cmd.cmd === "web")');
  const refusal = src.indexOf("const refusal = guestCommandRefusal(cmd.cmd);");
  assert.ok(web > 0 && web < refusal, "the /web branch sits above the refusal");
  assert.ok(src.slice(web, refusal).includes("opts.webLink?.(chat.id)"), "it asks the server for THIS chat only");
});

test("what the person writes on the page shows in their DM under their name, in words a stranger reads", () => {
  assert.equal(promptEchoLabel("widget", false, "Ada"), "👤 Ada · web page");
});

// ── The page ──────────────────────────────────────────────────────────────

test("the linked page is the widget frame in its linked mode, never embeddable", () => {
  const tpl = fs.readFileSync(new URL("../context/widget/frame.html", import.meta.url), "utf8");
  const html = renderLinkFrame(tpl, { nonce: "N0nce", socketUrl: "wss://cockpit.example/widget/ws", version: "1.2.3" });
  assert.ok(html.includes('var WIDGET = "";'), "an empty widget id is the linked mode");
  assert.ok(html.includes("var LINKED = WIDGET === \"\";"));
  assert.ok(!html.includes("__"), "every marker filled");
  assert.match(widgetFrameCsp({ nonce: "N0nce", origins: [], socketOrigin: "wss://x" }), /frame-ancestors 'none'/);
});

// ── The bridge, with fake sockets on both sides ───────────────────────────

class Fake implements SocketLike {
  sent: any[] = [];
  closed = false;
  private handlers: Record<string, ((arg?: unknown) => void)[]> = {};
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.emit("close");
  }
  on(event: string, cb: (arg?: unknown) => void) {
    (this.handlers[event] ??= []).push(cb);
  }
  emit(event: string, arg?: unknown) {
    for (const cb of this.handlers[event] ?? []) cb(arg);
  }
  recv(frame: object) {
    this.emit("message", JSON.stringify(frame));
  }
  types() {
    return this.sent.map((f) => f.type);
  }
  last(type: string) {
    return [...this.sent].reverse().find((f) => f.type === type);
  }
}

function rig(over: { live?: string[] } = {}) {
  const state = {
    rows: [guestRow()] as any[],
    group: "g1" as string | null,
    ups: [] as Fake[],
    logs: [] as string[],
    histories: [] as string[],
  };
  const codes = createLinkCodes();
  const bridge = startWidgetBridge({
    connect: () => {
      const up = new Fake();
      state.ups.push(up);
      return up;
    },
    widgets: () => [],
    secret: () => SECRET,
    channels: { load: () => state.rows, upsert: () => assert.fail("a linked page writes no binding") },
    isExternalGroup: () => true,
    isLive: (id) => (over.live ?? []).includes(id),
    history: (_id, door) => {
      state.histories.push(door);
      return [{ role: "visitor", text: "from telegram" }, { role: "agent", text: "hello" }];
    },
    now: () => NOW,
    log: (l) => state.logs.push(l),
    dialogGraceMs: 5,
    link: {
      redeem: (code) => {
        const c = codes.consume(code, NOW);
        return c ? signLinkKey(SECRET, c.sessionId, c.epoch) : null;
      },
      honoured: (key) => linkHonoured({ secret: SECRET, key, channels: state.rows, guestGroup: state.group }),
      title: () => "Front desk",
    },
  });
  const open = (hello: object) => {
    const ws = new Fake();
    bridge.accept(ws, "203.0.113.7");
    ws.recv({ type: "hello", ...hello });
    return ws;
  };
  return { state, codes, open };
}
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

test("the code is spent by the page's socket and traded for the key; the conversation is re-read", () => {
  const { codes, open, state } = rig();
  const code = codes.mint(S1, 2, NOW);
  const ws = open({ code });
  assert.deepEqual(ws.types(), ["key", "ready", "history"]);
  assert.deepEqual(readLinkKey(SECRET, ws.last("key").key), { sessionId: S1, epoch: 2 });
  assert.equal(ws.last("ready").title, "Front desk");
  assert.deepEqual(state.histories, ["link"], "the link history (their Telegram messages included)");
  assert.equal(state.ups.length, 0, "a sleeping agent is not woken by opening the page");
  // Spent: the same code a second time opens nothing.
  const again = open({ code });
  assert.deepEqual(again.types(), ["expired"]);
  assert.ok(again.closed);
});

test("a stale key, a switched-off door or an erased conversation opens nothing", () => {
  for (const spoil of [
    (s: any) => (s.rows[0].webLink = { epoch: 3, issuedAt: NOW }),
    (s: any) => (s.group = null),
    (s: any) => (s.rows = []),
  ]) {
    const { open, state } = rig();
    spoil(state);
    const ws = open({ link: signLinkKey(SECRET, S1, 2) });
    assert.deepEqual(ws.types(), ["expired"]);
    assert.ok(ws.closed);
    assert.equal(state.ups.length, 0);
  }
});

test("a message resumes the SAME conversation, signed with the person's Telegram name — never a new one", () => {
  const { open, state } = rig();
  const ws = open({ link: signLinkKey(SECRET, S1, 2) });
  ws.recv({ type: "message", text: "/help me" });
  assert.equal(state.ups.length, 1);
  const up = state.ups[0];
  up.emit("open");
  assert.deepEqual(up.sent[0], { type: "start", resume: S1, origin: "widget" });
  up.recv({ type: "ready", sessionId: S1 });
  const prompt = up.sent.find((f) => f.type === "prompt");
  assert.equal(prompt.from, "Ada");
  assert.ok(!prompt.text.startsWith("/"), "a command name is neutralised");
  assert.equal(prompt.guest, undefined);
});

test("a newer /web cuts an open page off at its next message", () => {
  const { open, state } = rig({ live: [S1] });
  const ws = open({ link: signLinkKey(SECRET, S1, 2) });
  state.rows[0].webLink = { epoch: 3, issuedAt: NOW };
  ws.recv({ type: "message", text: "still there?" });
  assert.equal(ws.last("expired")?.type, "expired");
  assert.ok(ws.closed);
  assert.ok(!state.ups.some((u) => u.sent.some((f) => f.type === "prompt")));
});

test("the person's Telegram messages show on the page; an operator's prompts do not", () => {
  const { open, state } = rig({ live: [S1] });
  const ws = open({ link: signLinkKey(SECRET, S1, 2) });
  const up = state.ups[0];
  up.emit("open");
  up.recv({ type: "ready", sessionId: S1 });
  up.recv({ type: "prompt-echo", origin: "telegram", text: "typed in Telegram" });
  up.recv({ type: "prompt-echo", origin: "web", text: "an operator's note" });
  up.recv({ type: "prompt-echo", origin: "telegram", text: guestOpeningPrompt("fr") });
  assert.deepEqual(ws.sent.filter((f) => f.type === "echo").map((f) => f.text), ["typed in Telegram"]);
  assert.ok(isGuestOpeningPrompt(guestOpeningPrompt()) && !isGuestOpeningPrompt("hello"));
});

test("a permission prompt is left to Telegram, never declined from the page", async () => {
  const { open, state } = rig({ live: [S1] });
  const ws = open({ link: signLinkKey(SECRET, S1, 2) });
  const up = state.ups[0];
  up.emit("open");
  up.recv({ type: "ready", sessionId: S1 });
  const before = up.sent.length;
  up.recv({ type: "dialog", question: "Do you want to proceed?", options: [{ n: 1, label: "Yes" }, { n: 2, label: "No" }] });
  await tick();
  assert.equal(up.sent.length, before, "nothing chosen, no Escape");
  assert.match(ws.last("notice")?.text ?? "", /Telegram/);
  assert.equal(ws.last("dialog"), undefined);
});

test("closing the agent in the cockpit ends the page: its next message opens nothing", () => {
  const { open, state } = rig({ live: [S1] });
  const ws = open({ link: signLinkKey(SECRET, S1, 2) });
  const up = state.ups[0];
  up.emit("open");
  up.recv({ type: "ready", sessionId: S1 });
  up.recv({ type: "stopped" });
  state.rows = [];
  ws.recv({ type: "message", text: "hello?" });
  assert.equal(ws.last("expired")?.type, "expired");
  assert.equal(state.ups.length, 1, "no new conversation");
});

test("a widget socket and a link socket never mix: a link hello on a bridge without links is a widget hello", () => {
  const ws = new Fake();
  const bridge = startWidgetBridge({
    connect: () => assert.fail("nothing to connect"),
    widgets: () => [],
    secret: () => SECRET,
    channels: { load: () => [], upsert: () => {} },
    isExternalGroup: () => true,
    isLive: () => false,
    history: () => [],
  });
  bridge.accept(ws, "203.0.113.7");
  ws.recv({ type: "hello", link: signLinkKey(SECRET, S1, 2) });
  assert.deepEqual(ws.types(), ["closed"]);
});
