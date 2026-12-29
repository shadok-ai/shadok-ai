import { GUEST_FULL_CODE } from "./guest-admit.js";
import { guestNotice, isGuestOpeningPrompt } from "./tg-guests.js";
import { isFreetextOption } from "./telegram.js";
import { neutralizeCommand } from "./wa-format.js";
import {
  type WebBinding,
  type WidgetNotice,
  cleanContext,
  newVisitorId,
  sameContext,
  ticketValid,
  tokenHonoured,
  signVisitorToken,
  webMessageRefusal,
  widgetOwnNotice,
} from "./web-guests.js";
import { type Widget, widgetOpen } from "./widgets.js";
import { finalOnlyTurn, type FinalOnlyTurn } from "./final-only.js";

/**
 * The web widget's bridge: one visitor socket (`/widget/ws`) on one side, one
 * loopback socket to our own `/ws` on the other — the construction of the
 * Telegram and WhatsApp bridges, so a visitor's conversation is an ordinary
 * `Live` session the cockpit sees.
 *
 * The bridge DECIDES nothing about admission: it names the widget, the
 * candidate visitor and the client address, and the server's `start` handler
 * admits or refuses (it would charge the hourly allowance twice otherwise).
 * What it does decide is what a stranger may see and send: only the agent's
 * text, only a question the agent asked on purpose, never a command.
 *
 * Transport-free: both kinds of socket are injected, so the whole behaviour is
 * tested with fakes. See
 * docs/superpowers/specs/2026-11-30-web-widget-door-design.md, decisions 3, 5, 6.
 */

export interface SocketLike {
  send(data: string): void;
  close(): void;
  on(event: "open" | "message" | "close" | "error", cb: (arg?: unknown) => void): void;
}

interface Row {
  sessionId: string;
  group?: string | null;
  name?: string;
  web?: WebBinding | null;
}

export interface WidgetBridgeDeps {
  /** A loopback socket to our own /ws, proving the widget bridge secret. */
  connect: () => SocketLike;
  /** The widgets, read LIVE: one switched off a second ago is off. */
  widgets: () => readonly Widget[];
  /** The instance's signing secret — never exported into an agent's env. */
  secret: () => string | Buffer;
  channels: {
    load(): Row[];
    upsert(patch: { sessionId: string; web?: WebBinding; name?: string }): void;
  };
  isExternalGroup: (groupId: string) => boolean;
  /** Is this session running right now? A `hello` attaches to a running agent
   *  and never wakes a sleeping one. */
  isLive: (sessionId: string) => boolean;
  /** The conversation as the visitor may re-read it: their own messages and
   *  the agent's text, nothing else. */
  /** `at`: when the turn was written (ms epoch). A replayed conversation has
   *  no other source for its times; a LIVE message carries none on purpose —
   *  the visitor's own clock stamps it. Absent on a transcript that recorded none. */
  history: (sessionId: string, door: "widget" | "link") => { role: "visitor" | "agent"; text: string; at?: number }[];
  /**
   * The web link of a Telegram guest (src/web-link.ts): the hosted page opens
   * the SAME conversation as their DM. Absent → the socket knows widgets only.
   * A linked page never creates a conversation, charges no ceiling, and its
   * key is re-checked at every message, so a newer `/web` or a closed switch
   * cuts it off at once.
   */
  link?: {
    /** A single-use code from the DM → the durable key, or null. Spends it. */
    redeem(code: unknown): string | null;
    /** The row this key opens right now, or null. */
    honoured(key: unknown): Row | null;
    /** The page's title (the cockpit's name). */
    title(): string | undefined;
  };
  now?: () => number;
  log?: (line: string) => void;
  /** How long a question waits for the tool call that names it (see `onDialog`). */
  dialogGraceMs?: number;
  /** Does this agent's group send only each turn's final message
   *  (`src/final-only.ts`)? Read at each turn's start. Absent = never. */
  finalOnly?: (sessionId: string | null) => boolean;
  /** How long a finished turn waits for a last text block still on its way. */
  finalGraceMs?: number;
}

export interface WidgetBridge {
  /** Take one visitor socket. `address` is the client's, as the server saw it. */
  accept(ws: SocketLike, address: string): void;
  size(): number;
  stop(): void;
}

interface Dialog {
  question: string;
  /** `text`: an own-answer option — picking it means typing the answer. */
  options: { n: number; label: string; text?: true }[];
  multi: boolean;
}

interface Visitor {
  ws: SocketLike;
  address: string;
  widgetId: string | null;
  /** A Telegram guest's web link key, when this socket came through one. A
   *  socket is a widget's or a link's, never both. */
  linkKey: string | null;
  visitor: string | null;
  sessionId: string | null;
  /** The context the agent was last given. */
  context: Record<string, string> | undefined;
  up: SocketLike | null;
  upReady: boolean;
  /** A spawn or a resume is under way, or a turn is running. */
  busy: boolean;
  /** This socket opened a FRESH conversation and awaits the server's verdict. */
  admitting: boolean;
  queue: object[];
  times: number[];
  lastTool: string | null;
  /** The question relayed to the visitor and not yet answered. */
  dialog: Dialog | null;
  dialogTimer?: ReturnType<typeof setTimeout>;
  closed: boolean;
  /** This turn's text, held while the group sends only the final message. */
  final: FinalOnlyTurn;
  finalOn: boolean;
  /** The flush scheduled by `turn-done`; `done` is sent with it. */
  finalTimer?: ReturnType<typeof setTimeout>;
}

const parse = (raw: unknown): any => {
  try {
    const v = JSON.parse(String(raw));
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};

/** Does this label refuse? A permission prompt's last such option is the plain
 *  "No". */
const refuses = (label: string) => /^no\b/i.test(label.trim());

export function startWidgetBridge(d: WidgetBridgeDeps): WidgetBridge {
  const now = d.now ?? (() => Date.now());
  const log = d.log ?? ((l: string) => console.log(l));
  let lastTicketLog = -Infinity;
  const grace = d.dialogGraceMs ?? 1500;
  const finalGraceMs = d.finalGraceMs ?? 1_000;
  const visitors = new Set<Visitor>();

  const out = (v: Visitor, frame: object) => {
    if (v.closed) return;
    try {
      v.ws.send(JSON.stringify(frame));
    } catch {
      /* the visitor is gone; their close handler cleans up */
    }
  };
  const finalOnlyFor = (v: Visitor) => {
    try {
      return d.finalOnly?.(v.sessionId) === true;
    } catch {
      return false;
    }
  };
  /** The held turn's final message, then `done` — the turn really ends here. */
  const flushFinal = (v: Visitor) => {
    clearTimeout(v.finalTimer);
    v.finalTimer = undefined;
    const { send, withheld } = v.final.finish();
    for (const t of send) out(v, { type: "text", markdown: t });
    if (withheld) log(`widget: ${short(v)} — ${withheld} working note(s) of this turn kept from the visitor (final message only)`);
    v.busy = false;
    out(v, { type: "done" });
  };
  /** Cut off or failed: nothing held is sent. */
  const dropFinal = (v: Visitor) => {
    // A grace still running belongs to a turn that FINISHED: its answer goes.
    if (v.finalTimer) {
      flushFinal(v);
      return;
    }
    const n = v.final.drop();
    if (n) log(`widget: ${short(v)} — an interrupted turn's ${n} held block(s) were not sent (final message only)`);
  };
  const notice = (v: Visitor, kind: WidgetNotice) => {
    const text =
      kind === "busy" || kind === "too-fast" || kind === "too-long" ? widgetOwnNotice(kind) : guestNotice(kind);
    if (text) out(v, { type: "notice", kind, text });
  };
  const openWidget = (id: string | null) => d.widgets().find((w) => w.id === id && widgetOpen(w)) ?? null;
  const short = (v: Visitor) =>
    v.linkKey ? `link/${(v.sessionId ?? "?").slice(0, 8)}` : `${v.widgetId ?? "?"}/${(v.visitor ?? "new").slice(0, 8)}`;
  /** The row a link socket may still drive, or null once it may not. */
  const linkRow = (v: Visitor) => (v.linkKey && d.link ? d.link.honoured(v.linkKey) : null);

  const dropUp = (v: Visitor) => {
    clearTimeout(v.dialogTimer);
    const up = v.up;
    v.up = null;
    v.upReady = false;
    v.busy = false;
    v.admitting = false;
    v.queue.length = 0;
    v.dialog = null;
    v.lastTool = null;
    try {
      up?.close();
    } catch {
      /* already closed */
    }
  };

  /** The conversation is over for this socket: the next message is a stranger's. */
  const forget = (v: Visitor) => {
    v.visitor = null;
    v.sessionId = null;
    v.context = undefined;
    dropUp(v);
  };

  const toUp = (v: Visitor, frame: object) => {
    if (v.up && v.upReady) v.up.send(JSON.stringify(frame));
    else v.queue.push(frame);
  };

  /**
   * A question reached the screen. The server's `dialog` frame does not say
   * what KIND it is, and a permission prompt ("Do you want to proceed?") looks
   * like any other — a stranger must never answer one. So a question is
   * relayed only when the last tool call streamed is `AskUserQuestion`; the
   * frame and the tool call travel by different paths, so the verdict waits a
   * moment for the tool call before deciding. Anything else is DECLINED: the
   * refusing option is chosen (Escape when there is none), so the agent is told
   * no and carries on instead of sitting on a question nobody will see.
   */
  const onDialog = (v: Visitor, m: any) => {
    const options: Dialog["options"] = (Array.isArray(m.options) ? m.options : [])
      .filter((o: any) => typeof o?.n === "number" && typeof o?.label === "string")
      .map((o: any) => ({ n: o.n, label: o.label, ...(isFreetextOption(o.label) ? { text: true as const } : {}) }));
    const dlg: Dialog = { question: typeof m.question === "string" ? m.question : "", options, multi: m.multi === true };
    const same = (a: Dialog | null) =>
      !!a && a.question === dlg.question && a.options.map((o) => o.label).join("\0") === options.map((o) => o.label).join("\0");
    // A re-broadcast of the question on screen (a toggle landed, a repaint).
    if (same(v.dialog)) return;
    clearTimeout(v.dialogTimer);
    const settle = () => {
      if (v.closed || !v.up) return;
      if (v.lastTool === "AskUserQuestion" && options.length) {
        // The marker vouches for ONE question. Left set until the turn ends,
        // it would also vouch for a permission prompt later in the same turn
        // whose `dialog` frame arrives before its own tool call — the very
        // race the grace timer exists for, in the other direction.
        v.lastTool = null;
        v.dialog = dlg;
        out(v, { type: "dialog", question: dlg.question, options: dlg.options, multi: dlg.multi });
        return;
      }
      if (v.linkKey) {
        // A Telegram guest answers their agent's prompts in their DM, and a
        // decline from here would take that from them: the question is left
        // where it is, and the page says where.
        log(`widget: ${short(v)} — a question that is not the agent's own was left to Telegram (${dlg.question.slice(0, 80)})`);
        out(v, { type: "notice", kind: "elsewhere", text: "A question is waiting for you in Telegram." });
        return;
      }
      const no = [...options].reverse().find((o) => refuses(o.label));
      log(`widget: ${short(v)} — a question that is not the agent's own was declined (${dlg.question.slice(0, 80)})`);
      if (no) toUp(v, { type: "choose", n: no.n });
      else toUp(v, { type: "key", key: "\u001b" });
    };
    if (v.lastTool === "AskUserQuestion") settle();
    else v.dialogTimer = setTimeout(settle, grace);
  };

  const attach = (v: Visitor, start: object, fresh: boolean) => {
    const up = d.connect();
    v.up = up;
    v.upReady = false;
    v.admitting = fresh;
    up.on("open", () => up.send(JSON.stringify(start)));
    up.on("message", (raw) => {
      if (v.up !== up) return;
      const m = parse(raw);
      if (!m) return;
      switch (m.type) {
        case "ready": {
          if (typeof m.sessionId !== "string") break;
          v.sessionId = m.sessionId;
          v.upReady = true;
          if (v.admitting && v.visitor && v.widgetId) {
            // The binding, written once at admission — `lastActiveAt` with it,
            // so retention always has a time to read.
            d.channels.upsert({
              sessionId: m.sessionId,
              web: { widget: v.widgetId, visitor: v.visitor, lastActiveAt: now(), ...(v.context ? { context: v.context } : {}) },
              name: v.context?.name ?? "Visitor",
            });
            out(v, { type: "token", token: signVisitorToken(d.secret(), v.widgetId, v.visitor) });
          }
          v.admitting = false;
          for (const f of v.queue.splice(0)) up.send(JSON.stringify(f));
          break;
        }
        case "working":
          // The last turn's final message goes first if its grace still ran.
          if (v.finalTimer) flushFinal(v);
          v.finalOn = finalOnlyFor(v);
          v.busy = true;
          out(v, { type: "working" });
          break;
        case "stream-tool":
          if (typeof m.name === "string") {
            v.lastTool = m.name;
            // Held: a command ends the segment; a question sends its context.
            if (v.finalOn) for (const t of v.final.tool(m.name)) out(v, { type: "text", markdown: t });
          }
          break;
        case "stream-text":
          if (typeof m.text !== "string" || !m.text.trim()) break;
          if (v.finalOn) v.final.text(m.text);
          else out(v, { type: "text", markdown: m.text });
          break;
        case "stream-silent":
          if (v.finalOn) v.final.silent();
          break;
        case "prompt-echo":
          // Someone else spoke in this conversation. The visitor's own message
          // from another tab is shown; an operator's prompt from the cockpit is
          // addressed to the AGENT and never reaches the visitor.
          // On a linked page the person's own Telegram messages are theirs too.
          // (Not the opening instruction a /start sends: the cockpit wrote it.)
          if ((m.origin === "widget" || (v.linkKey && m.origin === "telegram" && !isGuestOpeningPrompt(m.text))) && typeof m.text === "string")
            out(v, { type: "echo", text: m.text });
          break;
        case "dialog":
          onDialog(v, m);
          break;
        case "turn-done":
          clearTimeout(v.dialogTimer);
          v.dialog = null;
          v.lastTool = null;
          if (v.finalOn && m.interrupted !== true) {
            // The final message after a short grace (a last block may still
            // be on its way from the tail); `done` goes with it.
            clearTimeout(v.finalTimer);
            v.finalTimer = setTimeout(() => flushFinal(v), finalGraceMs);
            break;
          }
          dropFinal(v);
          v.busy = false;
          out(v, { type: "done" });
          break;
        case "pace-blocked":
          dropFinal(v);
          v.busy = false;
          notice(v, "pace-blocked");
          out(v, { type: "done" });
          break;
        case "exited":
          dropFinal(v);
          v.busy = false;
          out(v, { type: "done" });
          break;
        case "stopped":
          // The agent was CLOSED in the cockpit: the conversation is erased and
          // this visitor's token now matches nothing. Said once; their next
          // message is admitted as a stranger's.
          dropFinal(v);
          notice(v, "ended");
          forget(v);
          break;
        case "error": {
          if (!v.upReady) {
            // The spawn or the resume was refused. A fresh one created nothing.
            log(`widget: ${short(v)} — ${v.admitting ? "not admitted" : "resume refused"} (${m.code ?? "error"}): ${String(m.message ?? "").slice(0, 160)}`);
            const wasFresh = v.admitting;
            notice(v, m.code === GUEST_FULL_CODE ? "door-full" : "error");
            if (wasFresh) forget(v);
            else dropUp(v);
            out(v, { type: "done" });
            break;
          }
          if (m.code === "busy") {
            notice(v, "busy");
            break;
          }
          dropFinal(v);
          v.busy = false;
          notice(v, m.code === "unresponsive" ? "unresponsive" : "error");
          out(v, { type: "done" });
          break;
        }
      }
    });
    const gone = () => {
      if (v.up !== up) return;
      // A turn that FINISHED before the socket went still owes its answer.
      if (v.finalTimer) flushFinal(v);
      const waiting = v.busy || v.queue.length > 0;
      v.up = null;
      v.upReady = false;
      v.busy = false;
      v.admitting = false;
      v.queue.length = 0;
      // A socket that died under a message: say so rather than leave the box
      // showing "working" for ever.
      if (waiting) {
        notice(v, "error");
        out(v, { type: "done" });
      }
    };
    up.on("close", gone);
    up.on("error", gone);
  };

  /** A hosted page opened from a Telegram guest's `/web`. */
  const onLinkHello = (v: Visitor, m: any) => {
    const link = d.link!;
    let key: string | null = typeof m.link === "string" ? m.link : null;
    if (typeof m.code === "string") {
      // The code is spent HERE, by the page's own script — never by the GET
      // that served it, which a link previewer or a mail scanner would make.
      key = link.redeem(m.code);
      if (key) out(v, { type: "key", key });
    }
    const row = key ? link.honoured(key) : null;
    if (!key || !row) {
      out(v, { type: "expired" });
      return v.ws.close();
    }
    v.linkKey = key;
    v.sessionId = row.sessionId;
    const title = link.title();
    out(v, { type: "ready", ...(title ? { title } : {}) });
    out(v, { type: "history", turns: d.history(row.sessionId, "link") });
    if (d.isLive(row.sessionId)) attach(v, { type: "start", resume: row.sessionId, origin: "widget" }, false);
  };

  const onHello = (v: Visitor, m: any) => {
    if (v.widgetId || v.linkKey) return; // one hello per socket
    if (d.link && (m.link !== undefined || m.code !== undefined)) return onLinkHello(v, m);
    const w = typeof m.widget === "string" ? openWidget(m.widget) : null;
    if (!w) {
      out(v, { type: "closed" });
      return v.ws.close();
    }
    if (!ticketValid({ secret: d.secret(), ticket: m.ticket, widget: w.id, address: v.address, now: now() })) {
      // Expired, or issued to another address: the frame reloads itself and
      // comes back with a fresh one.
      // Logged, at most once a minute: after three reloads the visitor reads
      // "not available" and nothing else says why. A proxy that shows this
      // server a different address for the page and for the socket (a CDN's
      // relays) refuses EVERY visitor this way, with a widget that looks on.
      if (now() - lastTicketLog >= 60_000) {
        lastTicketLog = now();
        log(
          `widget: ${w.id.slice(0, 11)} — ticket refused for a socket from ${v.address}: expired, or its page was served to another address. ` +
            `If this repeats for every visitor, a proxy in front (a CDN) relays the page and the socket from different addresses: forward the visitor's own address (README, "Behind a CDN").`,
        );
      }
      out(v, { type: "reload" });
      return v.ws.close();
    }
    v.widgetId = w.id;
    out(v, {
      type: "ready",
      ...(w.title ? { title: w.title } : {}),
      ...(w.welcome ? { welcome: w.welcome } : {}),
      ...(w.placeholder ? { placeholder: w.placeholder } : {}),
      ...(w.accent ? { accent: w.accent } : {}),
    });
    const row = tokenHonoured({
      secret: d.secret(),
      token: m.token,
      widget: w.id,
      channels: d.channels.load(),
      isExternalGroup: d.isExternalGroup,
    });
    if (!row?.web) return;
    v.visitor = row.web.visitor;
    v.sessionId = row.sessionId;
    v.context = row.web.context;
    out(v, { type: "history", turns: d.history(row.sessionId, "widget") });
    // A running agent is followed live; a sleeping one is left asleep until
    // the visitor actually writes.
    if (d.isLive(row.sessionId)) attach(v, { type: "start", resume: row.sessionId, origin: "widget" }, false);
  };

  /** A message from a linked page: the same checks, and never a new
   *  conversation — the one the key names, or nothing. */
  const onLinkMessage = (v: Visitor, m: any) => {
    const row = linkRow(v);
    if (!row || row.sessionId !== v.sessionId) {
      // A newer /web, the switch turned off, or the conversation erased.
      out(v, { type: "expired" });
      return v.ws.close();
    }
    const refusal = webMessageRefusal(m.text, v.times, now());
    if (refusal === "empty") return;
    if (refusal) return notice(v, refusal);
    if (v.busy || v.dialog) return notice(v, "busy");
    v.times = [...v.times.filter((t) => t > now() - 60_000), now()];
    v.busy = true;
    out(v, { type: "working" });
    if (!v.up) attach(v, { type: "start", resume: row.sessionId, origin: "widget" }, false);
    // Signed with the name the conversation already carries (the person's
    // Telegram name), so the agent and the DM both see who wrote.
    toUp(v, { type: "prompt", text: neutralizeCommand(String(m.text)), ...(row.name ? { from: row.name } : {}) });
  };

  const onMessage = (v: Visitor, m: any) => {
    if (v.linkKey) return onLinkMessage(v, m);
    if (!v.widgetId) return;
    if (!openWidget(v.widgetId)) {
      out(v, { type: "closed" });
      return v.ws.close();
    }
    const refusal = webMessageRefusal(m.text, v.times, now());
    if (refusal === "empty") return;
    if (refusal) return notice(v, refusal);
    if (v.busy || v.admitting || v.dialog) return notice(v, "busy");
    v.times = [...v.times.filter((t) => t > now() - 60_000), now()];
    const ctx = cleanContext(m.context) ?? v.context;
    const changed = !sameContext(ctx, v.context);
    // A conversation erased since this socket said hello (closed in the
    // cockpit, retention): its row is gone, so this is a stranger again.
    if (v.sessionId && !d.channels.load().some((c) => c.sessionId === v.sessionId && c.web?.visitor === v.visitor)) forget(v);
    const fresh = !v.sessionId;
    // A leading command name is neutralised so it reaches the agent as text;
    // the server refuses a bare one from this origin anyway.
    const text = neutralizeCommand(String(m.text));
    v.context = ctx;
    v.busy = true;
    out(v, { type: "working" });
    if (fresh) {
      v.visitor = newVisitorId();
      attach(
        v,
        {
          type: "start",
          origin: "widget",
          worktree: false,
          guest: true,
          guestKey: v.visitor,
          guestWidget: v.widgetId,
          guestAddress: v.address,
          // What the site's page claimed, for the group's first-run script.
          ...(ctx?.name ? { guestName: ctx.name } : {}),
        },
        true,
      );
    } else {
      const row = d.channels.load().find((c) => c.sessionId === v.sessionId);
      if (row?.web)
        d.channels.upsert({ sessionId: row.sessionId, web: { ...row.web, lastActiveAt: now(), ...(ctx ? { context: ctx } : {}) } });
      if (!v.up) attach(v, { type: "start", resume: v.sessionId, origin: "widget" }, false);
    }
    // The context goes to the agent on a first message, and again only when
    // it changed. It travels BESIDE the text: the server places it, under its
    // own header, so the echo other clients see stays the visitor's words.
    toUp(v, {
      type: "prompt",
      text,
      ...(ctx?.name ? { from: ctx.name } : {}),
      ...(ctx && (fresh || changed) ? { context: ctx } : {}),
    });
  };

  /** The visitor answers the question on screen — and only that one. */
  const onAnswer = (v: Visitor, m: any) => {
    const dlg = v.dialog;
    if (!dlg || !v.up) return;
    const has = (n: unknown): n is number => typeof n === "number" && dlg.options.some((o) => o.n === n);
    // Typed text answers an own-answer option and no other: on a plain option
    // the terminal is not waiting for text.
    if (typeof m.text === "string") {
      if (!dlg.options.some((o) => o.n === m.n && o.text)) return;
      const text = m.text.trim().slice(0, 1000);
      if (!text) return;
      v.dialog = null;
      return toUp(v, { type: "freetext", n: m.n, text });
    }
    if (dlg.multi) {
      const picks = [...new Set((Array.isArray(m.ns) ? m.ns : []).filter(has))] as number[];
      v.dialog = null;
      for (const n of picks) toUp(v, { type: "toggle", n });
      return toUp(v, { type: "confirm" });
    }
    if (!has(m.n)) return;
    v.dialog = null;
    toUp(v, { type: "choose", n: m.n });
  };

  return {
    accept(ws, address) {
      const v: Visitor = {
        ws,
        address,
        widgetId: null,
        linkKey: null,
        visitor: null,
        sessionId: null,
        context: undefined,
        up: null,
        upReady: false,
        busy: false,
        admitting: false,
        queue: [],
        times: [],
        lastTool: null,
        dialog: null,
        closed: false,
        final: finalOnlyTurn(),
        finalOn: false,
      };
      visitors.add(v);
      ws.on("message", (raw) => {
        const m = parse(raw);
        if (!m) return;
        if (m.type === "hello") onHello(v, m);
        else if (m.type === "message") onMessage(v, m);
        else if (m.type === "answer") onAnswer(v, m);
      });
      const bye = () => {
        if (v.closed) return;
        v.closed = true;
        visitors.delete(v);
        // Leaving the page ends nothing: the session lives on server-side and
        // is reclaimed by the ordinary idle rule.
        dropUp(v);
      };
      ws.on("close", bye);
      ws.on("error", bye);
    },
    size: () => visitors.size,
    stop() {
      for (const v of [...visitors]) {
        try {
          v.ws.close();
        } catch {
          /* already closed */
        }
      }
    },
  };
}
