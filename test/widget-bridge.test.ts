import { test } from "node:test";
import assert from "node:assert/strict";
import { GUEST_FULL_CODE } from "../src/guest-admit.js";
import { readVisitorToken, signTicket, signVisitorToken, type WebBinding } from "../src/web-guests.js";
import { startWidgetBridge, type SocketLike } from "../src/widget-bridge.js";
import type { Widget } from "../src/widgets.js";

// The widget bridge, end to end with fake sockets on both sides.
// docs/superpowers/specs/2026-11-30-web-widget-door-design.md, decisions 3, 5, 6.

const SECRET = "test-signing-secret";
const W = "wg_" + "a".repeat(24);
const ADDR = "203.0.113.7";
const NOW = 1_700_000_000_000;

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
  /** A frame arriving on this socket. */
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

type Row = { sessionId: string; group?: string | null; name?: string; web?: WebBinding | null };

function rig(over: { widgets?: Widget[]; rows?: Row[]; live?: string[]; clock?: { t: number }; finalOnly?: boolean } = {}) {
  const widget: Widget = {
    id: W, name: "Site", enabled: true, group: "g1", profile: "Helper",
    origins: ["https://example.org"], createdAt: 1, title: "Help", welcome: "Hello there",
  };
  const state = {
    widgets: over.widgets ?? [widget],
    rows: over.rows ?? ([] as Row[]),
    ups: [] as Fake[],
    logs: [] as string[],
    clock: over.clock ?? { t: NOW },
  };
  const bridge = startWidgetBridge({
    connect: () => {
      const up = new Fake();
      state.ups.push(up);
      return up;
    },
    widgets: () => state.widgets,
    secret: () => SECRET,
    channels: {
      load: () => state.rows,
      upsert: (p) => {
        const i = state.rows.findIndex((r) => r.sessionId === p.sessionId);
        if (i >= 0) state.rows[i] = { ...state.rows[i], ...p };
        else state.rows.push({ group: "g1", ...p });
      },
    },
    isExternalGroup: (g) => g === "g1",
    isLive: (id) => (over.live ?? []).includes(id),
    history: (id) => [{ role: "visitor", text: `hi from ${id}` }, { role: "agent", text: "hello" }],
    now: () => state.clock.t,
    log: (l) => state.logs.push(l),
    dialogGraceMs: 5,
    finalOnly: () => over.finalOnly === true,
    finalGraceMs: 10,
  });
  const visit = (address = ADDR) => {
    const ws = new Fake();
    bridge.accept(ws, address);
    return ws;
  };
  const ticket = (address = ADDR, at = state.clock.t) => signTicket(SECRET, W, address, at);
  /** A visitor who said hello and sent a first message that was admitted. */
  const admitted = (text = "hello", context?: object) => {
    const ws = visit();
    ws.recv({ type: "hello", widget: W, ticket: ticket() });
    ws.recv({ type: "message", text, ...(context ? { context } : {}) });
    const up = state.ups.at(-1)!;
    up.emit("open");
    up.recv({ type: "ready", sessionId: "s1" });
    return { ws, up };
  };
  return { state, bridge, visit, ticket, admitted };
}
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));

test("an unknown or closed widget is refused before anything else", () => {
  const { visit, ticket, state } = rig({ widgets: [] });
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket() });
  assert.deepEqual(ws.types(), ["closed"]);
  assert.ok(ws.closed);
  assert.equal(state.ups.length, 0);
});

test("a refused ticket is logged with the address it came from, at most once a minute", () => {
  const { visit, state } = rig();
  const other = signTicket(SECRET, W, "198.51.100.1", NOW);
  for (let i = 0; i < 3; i++) visit().recv({ type: "hello", widget: W, ticket: other });
  const lines = state.logs.filter((l) => l.includes("ticket refused"));
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes(ADDR), lines[0]);
  assert.match(lines[0], /Behind a CDN/);
  state.clock.t += 61_000;
  visit().recv({ type: "hello", widget: W, ticket: other });
  assert.equal(state.logs.filter((l) => l.includes("ticket refused")).length, 2);
});

test("a ticket that is missing, expired or from another address sends the frame back to reload", () => {
  for (const bad of [undefined, "nonsense", signTicket(SECRET, W, "198.51.100.1", NOW), signTicket(SECRET, W, ADDR, NOW - 3_700_000)]) {
    const { visit, state } = rig();
    const ws = visit();
    ws.recv({ type: "hello", widget: W, ticket: bad });
    assert.deepEqual(ws.types(), ["reload"]);
    assert.ok(ws.closed);
    assert.equal(state.ups.length, 0);
  }
});

test("opening the box creates nothing: no agent, no account, no token", () => {
  const { visit, ticket, state } = rig();
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket() });
  assert.deepEqual(ws.sent, [{ type: "ready", title: "Help", welcome: "Hello there" }]);
  assert.equal(state.ups.length, 0);
  assert.equal(state.rows.length, 0);
  // A message before hello is ignored.
  const early = visit();
  early.recv({ type: "message", text: "hello" });
  assert.equal(early.sent.length, 0);
  assert.equal(state.ups.length, 0);
});

test("the first message asks the server to admit, and names widget, visitor and address", () => {
  const { visit, ticket, state } = rig();
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket() });
  ws.recv({ type: "message", text: "hello", context: { email: "ada@example.org", name: "Ada" } });
  assert.equal(state.ups.length, 1);
  const up = state.ups[0];
  up.emit("open");
  const start = up.sent[0];
  assert.equal(start.type, "start");
  assert.equal(start.guest, true);
  assert.equal(start.guestWidget, W);
  assert.equal(start.guestAddress, ADDR);
  // What the page claimed about the visitor, for the first-run script.
  assert.equal(start.guestName, "Ada");
  assert.equal(start.guestPhone, undefined);
  assert.match(start.guestKey, /^[0-9a-f]{32}$/);
  assert.equal(start.worktree, false);
  assert.equal(start.resume, undefined);
  // Nothing is promised before the server answers.
  assert.equal(ws.last("token"), undefined);
  assert.equal(state.rows.length, 0);
  up.recv({ type: "ready", sessionId: "s1" });
  // Admitted: the binding is written with a time, and the visitor gets a
  // token good for exactly this conversation.
  assert.deepEqual(state.rows[0].web, {
    widget: W, visitor: start.guestKey, lastActiveAt: NOW, context: { email: "ada@example.org", name: "Ada" },
  });
  assert.equal(state.rows[0].name, "Ada");
  assert.deepEqual(readVisitorToken(SECRET, ws.last("token").token), { widget: W, visitor: start.guestKey });
  // The prompt waited for `ready`. The text is the visitor's words alone; the
  // context travels beside it, and the speaker is named for the header.
  assert.deepEqual(up.sent[1], {
    type: "prompt", text: "hello", from: "Ada", context: { email: "ada@example.org", name: "Ada" },
  });
});

test("a refused admission creates nothing, says the door is full, and the next try is a new stranger", () => {
  const { visit, ticket, state } = rig();
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket() });
  ws.recv({ type: "message", text: "hello" });
  const up = state.ups[0];
  up.emit("open");
  const first = up.sent[0].guestKey;
  up.recv({ type: "error", code: GUEST_FULL_CODE, message: "full" });
  assert.equal(ws.last("notice").kind, "door-full");
  assert.equal(ws.last("token"), undefined);
  assert.equal(state.rows.length, 0);
  assert.ok(up.closed);
  assert.equal(ws.types().at(-1), "done");
  ws.recv({ type: "message", text: "again" });
  state.ups[1].emit("open");
  assert.notEqual(state.ups[1].sent[0].guestKey, first);
  assert.equal(state.ups[1].sent[0].guest, true);
});

test("a returning visitor re-reads their history, and a sleeping agent is not woken by it", () => {
  const visitor = "1".repeat(32);
  const rows: Row[] = [{ sessionId: "s9", group: "g1", web: { widget: W, visitor, lastActiveAt: 5, context: { name: "Ada" } } }];
  const clock = { t: NOW };
  const { visit, ticket, state } = rig({ rows, clock });
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket(), token: signVisitorToken(SECRET, W, visitor) });
  assert.deepEqual(ws.types(), ["ready", "history"]);
  assert.equal(ws.last("history").turns.length, 2);
  assert.equal(state.ups.length, 0);
  // Writing resumes it — a resume, never a second admission — and the context
  // the agent already has is not repeated.
  clock.t = NOW + 1000;
  ws.recv({ type: "message", text: "back again", context: { name: "Ada" } });
  const up = state.ups[0];
  up.emit("open");
  assert.deepEqual(up.sent[0], { type: "start", resume: "s9", origin: "widget" });
  up.recv({ type: "ready", sessionId: "s9" });
  assert.deepEqual(up.sent[1], { type: "prompt", text: "back again", from: "Ada" });
  assert.equal(ws.last("token"), undefined);
  assert.equal(state.rows[0].web!.lastActiveAt, NOW + 1000);
  // A changed context is handed over again.
  up.recv({ type: "turn-done" });
  ws.recv({ type: "message", text: "new plan", context: { name: "Ada", plan: "team" } });
  assert.deepEqual(up.sent[2], { type: "prompt", text: "new plan", from: "Ada", context: { name: "Ada", plan: "team" } });
  assert.deepEqual(state.rows[0].web!.context, { name: "Ada", plan: "team" });
});

test("a running agent is followed live from the hello", () => {
  const visitor = "1".repeat(32);
  const rows: Row[] = [{ sessionId: "s9", group: "g1", web: { widget: W, visitor, lastActiveAt: 5 } }];
  const { visit, ticket, state } = rig({ rows, live: ["s9"] });
  const ws = visit();
  ws.recv({ type: "hello", widget: W, ticket: ticket(), token: signVisitorToken(SECRET, W, visitor) });
  assert.equal(state.ups.length, 1);
  state.ups[0].emit("open");
  assert.deepEqual(state.ups[0].sent[0], { type: "start", resume: "s9", origin: "widget" });
});

test("a token for another widget, or for an erased conversation, reads nothing", () => {
  const visitor = "1".repeat(32);
  const other = "wg_" + "b".repeat(24);
  const rows: Row[] = [{ sessionId: "s9", group: "g1", web: { widget: other, visitor, lastActiveAt: 5 } }];
  const { visit, ticket } = rig({ rows });
  for (const token of [signVisitorToken(SECRET, other, visitor), signVisitorToken(SECRET, W, visitor), signVisitorToken("forged", W, visitor)]) {
    const ws = visit();
    ws.recv({ type: "hello", widget: W, ticket: ticket(), token });
    assert.deepEqual(ws.types(), ["ready"]);
  }
});

test("the agent's text reaches the visitor; tool calls and an operator's prompts do not", () => {
  const { admitted } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "working" });
  up.recv({ type: "stream-tool", name: "Bash", summary: "ls /root" });
  up.recv({ type: "stream-result", text: "secret listing" });
  up.recv({ type: "prompt-echo", origin: "web", from: "admin", text: "answer in French" });
  up.recv({ type: "stream-text", text: "Here you go." });
  up.recv({ type: "turn-done" });
  const seen = ws.sent.slice(ws.types().indexOf("token") + 1);
  assert.deepEqual(seen, [{ type: "working" }, { type: "text", markdown: "Here you go." }, { type: "done" }]);
  // Their own message typed in another tab is shown.
  up.recv({ type: "prompt-echo", origin: "widget", text: "from my other tab" });
  assert.deepEqual(ws.sent.at(-1), { type: "echo", text: "from my other tab" });
});

test("a permission prompt never reaches the visitor: it is declined for them", async () => {
  const { admitted, state } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "stream-tool", name: "Bash" });
  up.recv({
    type: "dialog", question: "Do you want to proceed?", multi: false,
    options: [{ n: 1, label: "Yes" }, { n: 2, label: "Yes, and don't ask again" }, { n: 3, label: "No, and tell Claude what to do differently" }],
  });
  await tick();
  assert.equal(ws.last("dialog"), undefined);
  assert.deepEqual(up.sent.at(-1), { type: "choose", n: 3 });
  assert.ok(state.logs.some((l) => /declined/.test(l)));
  // With no refusing option, Escape.
  up.recv({ type: "dialog", question: "Trust this folder?", multi: false, options: [{ n: 1, label: "Proceed" }] });
  await tick();
  assert.deepEqual(up.sent.at(-1), { type: "key", key: "\u001b" });
  // An answer to a question that was never shown does nothing.
  const before = up.sent.length;
  ws.recv({ type: "answer", n: 1 });
  assert.equal(up.sent.length, before);
});

test("a question the agent asked on purpose is relayed, and answered once", async () => {
  const { admitted } = rig();
  const { ws, up } = admitted();
  const q = { type: "dialog", question: "Which plan?", multi: false, options: [{ n: 1, label: "Free" }, { n: 2, label: "Team" }] };
  up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  up.recv(q);
  assert.deepEqual(ws.last("dialog"), { type: "dialog", question: "Which plan?", options: q.options, multi: false });
  // A repaint of the same question is not a second question.
  up.recv(q);
  assert.equal(ws.types().filter((t) => t === "dialog").length, 1);
  // While it is on screen a typed message does not jump the queue.
  ws.recv({ type: "message", text: "hm" });
  assert.equal(ws.last("notice").kind, "busy");
  ws.recv({ type: "answer", n: 7 });
  assert.notEqual(up.sent.at(-1).type, "choose");
  ws.recv({ type: "answer", n: 2 });
  assert.deepEqual(up.sent.at(-1), { type: "choose", n: 2 });
  const count = up.sent.length;
  ws.recv({ type: "answer", n: 1 });
  assert.equal(up.sent.length, count);
});

test("the question may arrive before the tool call that names it", async () => {
  const { admitted } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "dialog", question: "Which plan?", multi: true, options: [{ n: 1, label: "A" }, { n: 2, label: "B" }, { n: 3, label: "C" }] });
  up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  await tick();
  assert.equal(ws.last("dialog").multi, true);
  ws.recv({ type: "answer", ns: [3, 1, 1, 9] });
  assert.deepEqual(up.sent.slice(-3), [{ type: "toggle", n: 3 }, { type: "toggle", n: 1 }, { type: "confirm" }]);
});

test("a command name is neutralised before it is submitted", () => {
  const { admitted } = rig();
  const { up } = admitted("/clear");
  assert.equal(up.sent[1].text, "\\/clear");
});

test("a message during a turn, too long, or one too many is refused with a line, never queued", () => {
  const clock = { t: NOW };
  const { admitted } = rig({ clock });
  const { ws, up } = admitted();
  const sentBefore = up.sent.length;
  ws.recv({ type: "message", text: "and another thing" });
  assert.equal(ws.last("notice").kind, "busy");
  up.recv({ type: "turn-done" });
  ws.recv({ type: "message", text: "x".repeat(4001) });
  assert.equal(ws.last("notice").kind, "too-long");
  ws.recv({ type: "message", text: "   " });
  assert.equal(up.sent.length, sentBefore);
  for (let i = 0; i < 19; i++) {
    ws.recv({ type: "message", text: `m${i}` });
    up.recv({ type: "turn-done" });
  }
  ws.recv({ type: "message", text: "one too many" });
  assert.equal(ws.last("notice").kind, "too-fast");
  clock.t += 61_000;
  ws.recv({ type: "message", text: "a minute later" });
  assert.equal(up.sent.at(-1).text, "a minute later");
});

test("closing the agent in the cockpit ends the conversation; the next message is a stranger's", () => {
  const { admitted, state } = rig();
  const { ws, up } = admitted();
  const first = up.sent[0].guestKey;
  up.recv({ type: "turn-done" });
  state.rows.length = 0;
  up.recv({ type: "stopped" });
  assert.equal(ws.last("notice").kind, "ended");
  assert.ok(up.closed);
  ws.recv({ type: "message", text: "hello again" });
  const next = state.ups.at(-1)!;
  next.emit("open");
  assert.equal(next.sent[0].guest, true);
  assert.notEqual(next.sent[0].guestKey, first);
});

test("a conversation erased behind the socket's back is not resumed", () => {
  const { admitted, state } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "turn-done" });
  state.rows.length = 0; // retention, or a deletion this socket never heard of
  ws.recv({ type: "message", text: "still there?" });
  const next = state.ups.at(-1)!;
  assert.notEqual(next, up);
  next.emit("open");
  assert.equal(next.sent[0].guest, true);
  assert.equal(next.sent[0].resume, undefined);
});

test("a widget switched off mid-conversation takes no more messages", () => {
  const { admitted, state } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "turn-done" });
  state.widgets = [{ ...state.widgets[0], enabled: false }];
  const before = up.sent.length;
  ws.recv({ type: "message", text: "hello?" });
  assert.equal(ws.types().at(-1), "closed");
  assert.ok(ws.closed);
  assert.equal(up.sent.length, before);
});

test("leaving the page ends nothing, and a dead upstream is said rather than left spinning", () => {
  const { admitted, bridge, state } = rig();
  const { ws, up } = admitted();
  // The upstream dies under a running turn.
  up.recv({ type: "working" });
  up.close();
  assert.equal(ws.last("notice").kind, "error");
  assert.equal(ws.types().at(-1), "done");
  ws.close();
  assert.equal(bridge.size(), 0);
  // No `stop` was ever sent upstream: the agent lives on.
  assert.ok(!state.ups.some((u) => u.sent.some((f) => f.type === "stop")));
});

test("the tool call vouches for ONE question: a permission prompt later in the same turn is declined", async () => {
  const { admitted } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  up.recv({ type: "dialog", question: "Which plan?", multi: false, options: [{ n: 1, label: "Free" }, { n: 2, label: "Team" }] });
  ws.recv({ type: "answer", n: 1 });
  // Same turn, no turn-done: a permission prompt whose dialog frame arrives
  // BEFORE its own tool call.
  up.recv({ type: "dialog", question: "Do you want to proceed?", multi: false, options: [{ n: 1, label: "Yes" }, { n: 2, label: "No" }] });
  up.recv({ type: "stream-tool", name: "Bash" });
  await tick();
  assert.equal(ws.types().filter((t) => t === "dialog").length, 1);
  assert.deepEqual(up.sent.at(-1), { type: "choose", n: 2 });
  // And when it arrives while the first question is still unanswered on screen.
  const second = rig();
  const b = second.admitted();
  b.up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  b.up.recv({ type: "dialog", question: "Which plan?", multi: false, options: [{ n: 1, label: "Free" }] });
  b.up.recv({ type: "dialog", question: "Allow this command?", multi: false, options: [{ n: 1, label: "Yes" }, { n: 2, label: "No" }] });
  await tick();
  assert.equal(b.ws.types().filter((t) => t === "dialog").length, 1);
  assert.deepEqual(b.up.sent.at(-1), { type: "choose", n: 2 });
  // A second real question in the same turn still gets through, on its own tool call.
  b.up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  b.up.recv({ type: "dialog", question: "Which region?", multi: false, options: [{ n: 1, label: "EU" }] });
  assert.equal(b.ws.last("dialog").question, "Which region?");
});

test("typed text answers an own-answer option only", () => {
  const { admitted } = rig();
  const { ws, up } = admitted();
  up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  up.recv({ type: "dialog", question: "Which plan?", multi: false, options: [{ n: 1, label: "Free" }, { n: 2, label: "Type something." }] });
  const shown = ws.last("dialog").options;
  assert.deepEqual(shown.map((o: any) => !!o.text), [false, true]);
  const before = up.sent.length;
  ws.recv({ type: "answer", n: 1, text: "not an option that takes text" });
  assert.equal(up.sent.length, before);
  ws.recv({ type: "answer", n: 2, text: "  Enterprise  " });
  assert.deepEqual(up.sent.at(-1), { type: "freetext", n: 2, text: "Enterprise" });
});

// ── final message only (src/final-only.ts) ─────────────────────────────────
test("final message only: the visitor gets the answer, not the note before a command, and `done` comes with it", async () => {
  const { admitted, state } = rig({ finalOnly: true });
  const { ws, up } = admitted();
  up.recv({ type: "working" });
  up.recv({ type: "stream-text", text: "Service available and linked: read the skill." });
  up.recv({ type: "stream-tool", name: "Bash" });
  up.recv({ type: "stream-text", text: "Here you go." });
  up.recv({ type: "turn-done" });
  const after = () => ws.sent.slice(ws.types().indexOf("token") + 1);
  assert.deepEqual(after(), [{ type: "working" }], "nothing until the grace is over — `working` still shows");
  await tick();
  assert.deepEqual(after(), [{ type: "working" }, { type: "text", markdown: "Here you go." }, { type: "done" }]);
  assert.ok(state.logs.some((l) => /kept from the visitor/.test(l)));
});

test("final message only: a question's context reaches the visitor with the question; NOTHING TO SHOW ends silent", async () => {
  const { admitted } = rig({ finalOnly: true });
  const { ws, up } = admitted();
  up.recv({ type: "working" });
  up.recv({ type: "stream-text", text: "Checking." });
  up.recv({ type: "stream-tool", name: "Bash" });
  up.recv({ type: "stream-text", text: "Two slots are free." });
  up.recv({ type: "stream-tool", name: "AskUserQuestion" });
  up.recv({ type: "dialog", question: "Which one?", multi: false, options: [{ n: 1, label: "Monday" }, { n: 2, label: "Tuesday" }] });
  await tick();
  const texts = () => ws.sent.filter((f) => f.type === "text").map((f) => f.markdown);
  assert.deepEqual(texts(), ["Two slots are free."]);
  assert.equal(ws.last("dialog")?.question, "Which one?");
  up.recv({ type: "working" });
  up.recv({ type: "stream-text", text: "Booking." });
  up.recv({ type: "stream-tool", name: "Bash" });
  up.recv({ type: "stream-silent" });
  up.recv({ type: "turn-done" });
  await tick();
  assert.deepEqual(texts(), ["Two slots are free."]);
  assert.equal(ws.sent.at(-1).type, "done");
});

test("final message only: an interrupted turn ends at once and sends nothing held", () => {
  const { admitted } = rig({ finalOnly: true });
  const { ws, up } = admitted();
  up.recv({ type: "working" });
  up.recv({ type: "stream-text", text: "Half an answer" });
  up.recv({ type: "turn-done", interrupted: true });
  assert.equal(ws.sent.filter((f) => f.type === "text").length, 0);
  assert.equal(ws.sent.at(-1).type, "done");
});
