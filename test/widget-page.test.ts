import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { isWidgetSocketPath, renderWidgetFrame, renderWidgetLoader, widgetFrameCsp } from "../src/widget-page.js";

// What a third-party site loads from the instance.
// docs/superpowers/specs/2026-11-30-web-widget-door-design.md, decisions 2 and 9.

const W = "wg_" + "a".repeat(24);
const FRAME = fs.readFileSync(new URL("../context/widget/frame.html", import.meta.url), "utf8");
const LOADER = fs.readFileSync(new URL("../context/widget/loader.js", import.meta.url), "utf8");
const SERVER = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");

test("the frame is sandboxed into an opaque origin, by header, and embeddable only on the widget's sites", () => {
  const csp = widgetFrameCsp({ nonce: "N", origins: ["https://example.org", "https://shop.example"], socketOrigin: "wss://cockpit.example" });
  const directives = Object.fromEntries(csp.split("; ").map((d) => [d.split(" ")[0], d.split(" ").slice(1)]));
  // The load-bearing token is the one that is ABSENT.
  assert.deepEqual(directives.sandbox, ["allow-scripts", "allow-popups", "allow-popups-to-escape-sandbox"]);
  assert.ok(!csp.includes("allow-same-origin"));
  assert.deepEqual(directives["frame-ancestors"], ["https://example.org", "https://shop.example"]);
  assert.deepEqual(directives["default-src"], ["'none'"]);
  assert.deepEqual(directives["script-src"], ["'nonce-N'"]);
  assert.deepEqual(directives["style-src"], ["'nonce-N'"]);
  assert.deepEqual(directives["connect-src"], ["wss://cockpit.example"]);
  assert.ok(!csp.includes("unsafe-inline") && !csp.includes("'self'"));
  // No site at all is no embedding at all, never "any".
  assert.match(widgetFrameCsp({ nonce: "N", origins: [], socketOrigin: "wss://x" }), /frame-ancestors 'none'/);
});

test("every script and style block of the frame carries the nonce, and nothing is inline otherwise", () => {
  const scripts = FRAME.match(/<script\b[^>]*>/g) ?? [];
  assert.ok(scripts.length >= 3);
  for (const s of scripts) assert.match(s, /nonce="__CSP_NONCE__"/);
  for (const s of FRAME.match(/<style\b[^>]*>/g) ?? []) assert.match(s, /nonce="__CSP_NONCE__"/);
  // The policy has no unsafe-inline: an inline handler or a style attribute
  // would be dead on arrival, silently.
  assert.doesNotMatch(FRAME, /\son[a-z]+\s*=\s*["']/);
  assert.doesNotMatch(FRAME, /<[^>]+\sstyle\s*=/);
  // No module script and no fetch: from an opaque origin both are cross-origin
  // requests the server's origin guard refuses.
  assert.doesNotMatch(FRAME, /type="module"/);
  assert.doesNotMatch(FRAME, /\bfetch\(/);
  assert.doesNotMatch(FRAME, /localStorage|sessionStorage|document\.cookie/);
  // No <form> either: the sandbox has no `allow-forms`, and a sandboxed frame
  // does not dispatch `submit` at all — found in a real browser, where the
  // first message silently never left.
  assert.doesNotMatch(FRAME, /<form\b|requestSubmit|addEventListener\("submit"/);
});

test("the frame sanitises the agent's Markdown and never trusts a message from anywhere but its own site", () => {
  assert.match(FRAME, /DOMPurify\.sanitize\(window\.marked\.parse\(markdown\)/);
  assert.match(FRAME, /else el\.textContent = markdown/);
  assert.match(FRAME, /e\.source !== window\.parent \|\| ORIGINS\.indexOf\(e\.origin\) < 0/);
  assert.match(FRAME, /rel = "noopener noreferrer"/);
});

test("each message carries its time, from the visitor's clock when live and the server's instant when replayed", () => {
  // One clock for a live exchange: the frame ignores any instant on `text`.
  assert.match(FRAME, /case "text": theirs\(m\.markdown \|\| ""\);/);
  assert.match(FRAME, /case "echo": mine\(m\.text \|\| ""\);/);
  // A replay has no other source than the transcript's.
  assert.match(FRAME, /mine\(t\.text, t\.at\); else theirs\(t\.text, t\.at\)/);
  assert.match(SERVER, /turns\.push\(\{ role: "agent", text: t\.text, \.\.\.at \}\)/);
  assert.match(SERVER, /turns\.push\(\{ role: "visitor", text: t\.text, \.\.\.at \}\)/);
  // Shown in the visitor's locale and zone, as a real <time>.
  assert.match(FRAME, /toLocaleTimeString\(undefined, \{ hour: "2-digit", minute: "2-digit" \}\)/);
  assert.match(FRAME, /time\.dateTime = d\.toISOString\(\)/);
  // The replay guard still finds a visitor's bubble by this selector.
  assert.match(FRAME, /bubble\.className = "msg " \+ side/);
  assert.match(FRAME, /log\.querySelector\("\.msg\.me"\)/);
});

test("the typing indicator is animated, and still says something with reduced motion", () => {
  assert.match(FRAME, /\.typing i \{[^}]*animation: bounce [^}]*infinite/);
  assert.match(FRAME, /@keyframes bounce/);
  assert.match(FRAME, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.typing i \{ animation: pulse/);
  assert.match(FRAME, /dots\.className = "typing"/);
  // Three dots, built as elements: no text for a screen reader to spell out.
  assert.match(FRAME, /for \(var i = 0; i < 3; i\+\+\) dots\.appendChild\(document\.createElement\("i"\)\)/);
  assert.doesNotMatch(FRAME, /•••/);
});

test("the launcher hides its panel without display:none, so it can animate and stays out of the tab order", () => {
  assert.match(LOADER, /visibility: on \? "visible" : "hidden"/);
  assert.match(LOADER, /pointerEvents: on \? "auto" : "none"/);
  assert.match(LOADER, /prefers-reduced-motion: reduce/);
  // Styled through the CSSOM only: the host page's policy is not ours.
  assert.doesNotMatch(LOADER, /createElement\("style"\)|setAttribute\("style"|cssText/);
});

test("rendering fills every marker, and no value can break out of its script", () => {
  const html = renderWidgetFrame(FRAME, {
    nonce: "abc123",
    widget: { id: W, origins: ["https://example.org"] },
    ticket: '1.x"</script><script>alert(1)//',
    socketUrl: "wss://cockpit.example/widget/ws",
    version: "1.2.3",
  });
  assert.doesNotMatch(html, /__[A-Z_]+__/);
  assert.equal(html.split("</script>").length, FRAME.split("</script>").length);
  assert.ok(html.includes('var ORIGINS = ["https://example.org"];'));
  assert.ok(html.includes(`var WIDGET = "${W}";`));
  assert.ok(html.includes("\\u003c/script>"));
  assert.ok(html.includes('nonce="abc123"'));
});

test("the loader is filled the same way, keeps the token in the host page and names no origin for the frame", () => {
  const js = renderWidgetLoader(LOADER, { widget: { id: W, title: 'Help "desk"</script>' }, base: "https://cockpit.example" });
  assert.doesNotMatch(js, /__[A-Z_]+__/);
  assert.ok(js.includes(`var ID = "${W}";`));
  assert.ok(js.includes('var BASE = "https://cockpit.example";'));
  assert.ok(js.includes('var ACCENT = "#2b6cb0";'));
  assert.ok(!js.includes("</script>"));
  // It parses as a script.
  new Function(js);
  assert.match(LOADER, /e\.source !== frame\.contentWindow/);
  assert.match(LOADER, /localStorage\.setItem\(KEY, t\)/);
  // The token goes out only in answer to the frame's hello.
  assert.equal(LOADER.split("token: stored()").length - 1, 1);
  assert.match(LOADER, /m\.type === "hello"\) post\(\{ type: "init", token: stored\(\)/);
});

test("only /widget/ws goes to the visitor socket", () => {
  assert.equal(isWidgetSocketPath("/widget/ws"), true);
  assert.equal(isWidgetSocketPath("/widget/ws?x=1"), true);
  for (const p of ["/ws", "/widget/ws/", "/widget/wsx", "/x/widget/ws", "", undefined]) assert.equal(isWidgetSocketPath(p), false, String(p));
});

test("the cockpit's socket keeps its guard, and the visitor socket has its own", () => {
  const i = SERVER.indexOf("const wss = new WebSocketServer({");
  const cockpit = SERVER.slice(i, SERVER.indexOf("});", i));
  assert.match(cockpit, /noServer: true,\s*\n\s*path: "\/ws",/);
  assert.match(cockpit, /cb\(requestHostOk\(info\.req\) && requestOriginOk\(info\.req\) && \(requestAuthed\(info\.req\) \|\| peerName\(info\.req\) !== null\)\)/);
  const j = SERVER.indexOf("const widgetWss = new WebSocketServer({");
  const widget = SERVER.slice(j, SERVER.indexOf("});", j));
  assert.match(widget, /path: "\/widget\/ws",/);
  assert.match(widget, /maxPayload: 64 \* 1024,/);
  // Exactly `Origin: null`, and none of the cockpit's credentials.
  assert.match(widget, /requestHostOk\(info\.req\) && info\.req\.headers\.origin === "null"/);
  assert.doesNotMatch(widget, /requestAuthed|requestOriginOk/);
  assert.match(SERVER, /const target = isWidgetSocketPath\(req\.url\) \? widgetWss : wss;/);
  assert.equal(SERVER.split("startHeartbeat(").length - 1, 2);
});

test("the widget's pages are public and come before the origin guard and the gate", () => {
  const frame = SERVER.indexOf('app.get("/widget/frame"');
  const loader = SERVER.indexOf('app.get("/widget.js"');
  const guard = SERVER.indexOf('res.status(403).json({ error: "cross-origin request refused" })');
  assert.ok(frame > 0 && loader > 0 && frame < guard && loader < guard);
  const body = SERVER.slice(frame, SERVER.indexOf("\n});", frame));
  assert.match(body, /widgetFrameCsp\(/);
  assert.match(body, /signTicket\(signingSecret\(\), w\.id, clientAddress\(req\.socket\.remoteAddress, req\.headers\), Date\.now\(\)\)/);
  assert.match(body, /"Cache-Control", "no-store"/);
  assert.match(body, /if \(!w\) return res\.status\(404\)/);
});

test("retention goes through the explicit close, in small batches, and keeps what is running or scheduled", () => {
  const i = SERVER.indexOf("async function widgetRetentionSweep()");
  const body = SERVER.slice(i, SERVER.indexOf("\n}\n", i));
  assert.match(body, /retentionDue\(\{/);
  assert.match(body, /await endChannel\(id\)/);
  assert.match(body, /due\.slice\(0, WIDGET_RETENTION_BATCH\)/);
  assert.match(body, /scheduled\.has\(id\) \|\| sessions\.get\(id\)\?\.busy === true/);
  // A tombstone still says how long to keep what its widget left behind.
  assert.match(body, /const w = widgets\.find\(\(x\) => x\.id === id\);/);
  assert.match(body, /console\.log\(`widget: \$\{id\.slice\(0, 8\)\} — no activity past its retention/);
});

test("saving a widget is what teaches the cockpit its public address, and the snippet reads it from memory", () => {
  const server = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  // A same-origin GET carries no Origin, so the page's polls never teach it:
  // the browser-only write does, and it is the request that returns the tag.
  assert.match(server, /app\.put\("\/widgets", \(req, res\) => \{\s+if \(!accountAdmin\(req, res, true,[^\n]+\n[\s\S]{0,900}?notePublicOrigin\(req\);/);
  assert.match(server, /snippet: widgetSnippet\(publicOrigin, w\.id\)/);
  const page = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  // A widget just created lands on its form, where the tag is; the list offers it too.
  assert.match(page, /if \(!w && saved\) await widgetForm\(saved\);/);
  assert.match(page, /textContent: "Copy snippet"/);
});
