import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
// @ts-ignore — plain ESM shared with the browser
import { buildConversationLink, buildMessageLink, buildRoomMessageLink, conversationPath, parseConversationPath, parseMessageLink, samePrompt } from "../public/deep-link.js";

const S = "113f3745-0b5e-4c1a-9d2f-0123456789ab";
const M = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const R = "r_0123456789abcdef";

test("link: the agent rides in the path, the message in the hash", () => {
  const url = buildMessageLink("https://cockpit.example/#agent=old", S, M);
  assert.equal(url, `https://cockpit.example/a/${S}#msg=${M}`);
  // Whatever path the page was on, the link starts from the origin.
  assert.equal(buildMessageLink("https://cockpit.example:8443/a/x", S, M), `https://cockpit.example:8443/a/${S}#msg=${M}`);
});

test("link: the page's head script turns /a/<id>#msg= back into the parsed hash form", () => {
  // The rewrite lives inline in index.html (it must run before any parsing);
  // replay its two regexes here on a built link.
  const url = new URL(buildMessageLink("https://cockpit.example/", S, M)!);
  const m = /^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i.exec(url.pathname);
  const msg = /(?:^#|&)msg=([0-9a-f-]{36})(?:&|$)/i.exec(url.hash);
  assert.ok(m && msg);
  assert.deepEqual(parseMessageLink(`#agent=${m![1]}&msg=${msg![1]}`), { agent: S, msg: M });
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(html.includes(String(/^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i)), "index.html carries the same path pattern");
  assert.ok(html.includes(String(/(?:^#|&)msg=([0-9a-f-]{36})(?:&|$)/i)), "index.html carries the same msg pattern");
});

test("link: a short or malformed id builds nothing", () => {
  assert.equal(buildMessageLink("http://x/", S.slice(0, 8), M), null);
  assert.equal(buildMessageLink("http://x/", S, ""), null);
  assert.equal(buildMessageLink("http://x/", S, undefined), null);
});

test("link: anything else in the hash is refused, never thrown on", () => {
  for (const h of ["", "#", "#agent=" + S, `#msg=${M}`, `#agent=${S.slice(0, 8)}&msg=${M}`, `#agent=${S}&msg="]`, "#%E0%A4%A", null, undefined])
    assert.equal(parseMessageLink(h as any), null, String(h));
  assert.deepEqual(parseMessageLink(`agent=${S.toUpperCase()}&msg=${M}`), { agent: S, msg: M });
});

test("room link: build → parse round trip, distinct from an agent link", () => {
  const url = buildRoomMessageLink("https://cockpit.example/#room=old", R, M);
  assert.equal(url, `https://cockpit.example/#room=${R}&msg=${M}`);
  assert.deepEqual(parseMessageLink(new URL(url!).hash), { room: R, msg: M });
});

test("room link: a non-room id or bad msg builds nothing", () => {
  assert.equal(buildRoomMessageLink("http://x/", S, M), null); // a session uuid is not a room id
  assert.equal(buildRoomMessageLink("http://x/", R, ""), null);
  assert.equal(buildRoomMessageLink("http://x/", "r_nothex", M), null);
  assert.equal(buildMessageLink("http://x/", R, M), null); // a room id is not a session id
});

test("room link: an agent= wins over a stray room=, a lone room= needs a valid msg", () => {
  assert.deepEqual(parseMessageLink(`#agent=${S}&room=${R}&msg=${M}`), { agent: S, msg: M });
  assert.equal(parseMessageLink(`#room=${R}`), null);
  assert.equal(parseMessageLink(`#room=r_short&msg=${M}`), null);
});

test("samePrompt: whitespace does not count, emptiness never matches", () => {
  assert.equal(samePrompt("hello\n world ", "hello world"), true);
  assert.equal(samePrompt("hello", "hello!"), false);
  assert.equal(samePrompt("", ""), false);
});

test("conversation address: an agent's and a room's path, `/` for neither", () => {
  assert.equal(conversationPath({ sessionId: S.toUpperCase() }), `/a/${S}`);
  assert.equal(conversationPath({ roomId: R }), `/r/${R}`);
  // A room tab has no session; if both were ever set the room is what is open.
  assert.equal(conversationPath({ sessionId: S, roomId: R }), `/r/${R}`);
  // An agent still in its creation box has no address yet.
  for (const c of [{}, { sessionId: null }, { sessionId: "abc" }, null, undefined])
    assert.equal(conversationPath(c as any), "/", JSON.stringify(c));
});

test("conversation address: path → conversation round trip, anything else null", () => {
  assert.deepEqual(parseConversationPath(conversationPath({ sessionId: S })), { agent: S });
  assert.deepEqual(parseConversationPath(conversationPath({ roomId: R })), { room: R });
  assert.deepEqual(parseConversationPath(`/a/${S}/`), { agent: S });
  for (const p of ["/", "", `/a/${R}`, `/r/${S}`, `/a/${S}/x`, `/x/${S}`, "/a/", null, undefined])
    assert.equal(parseConversationPath(p as any), null, String(p));
});

test("conversation link: absolute on this origin, whatever page it is built from", () => {
  // Built while the page itself sits on another conversation's address.
  assert.equal(buildConversationLink(`https://cockpit.example/a/${S}?x=1#msg=${M}`, { roomId: R }), `https://cockpit.example/r/${R}`);
  assert.equal(buildConversationLink("http://localhost:3789", { sessionId: S }), `http://localhost:3789/a/${S}`);
  assert.equal(buildConversationLink("http://localhost:3789/", {}), null);
});

test("a link waiting for a replayed message is followed AFTER the replay restores the scroll", () => {
  // The replay ends by putting the reader back at the bottom; a jump made from
  // inside it (stampMsgIds → followDeepLink) was undone at once — the message
  // flashed off screen, and "the link does not go to the message".
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const stamp = html.slice(html.indexOf("function stampMsgIds("), html.indexOf("function awaitPromptId("));
  assert.match(stamp, /if \(tab\.replaying\) return;\s*if \(pendingDeepLink/, "no jump from inside a replay");
  const hist = html.slice(html.indexOf('case "history": {'), html.indexOf('case "starting":'));
  const on = hist.indexOf("t.replaying = true;");
  const off = hist.indexOf("t.replaying = false;");
  const restore = hist.indexOf("el.scrollTop = wasStick");
  const follow = hist.indexOf("if (pendingDeepLink && pendingDeepLink.tab === t) followDeepLink();");
  assert.ok(on > 0 && on < hist.indexOf("for (const h of msg.turns)"), "flag raised before the loop");
  assert.ok(off > on && off < restore, "flag lowered before the restore");
  assert.ok(follow > restore, "the waiting link is followed after the restore");
});
