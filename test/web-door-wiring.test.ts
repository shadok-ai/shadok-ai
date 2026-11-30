import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { promptAuthor } from "../src/accounts.js";
import { isMirrored, mergeChannels, type Channel } from "../src/channels.js";
import { guestConversationKey, liveGuestKeys } from "../src/guest-admit.js";
import { connectionOrigin } from "../src/promptmeta.js";
import { spawnActor } from "../src/secret-audit.js";

// The server learns a third door (web widgets): its binding, its origin, its
// admission. docs/superpowers/specs/2026-11-30-web-widget-door-design.md,
// decisions 4 and 6.

const V = "c".repeat(32);
const W = "wg_" + "a".repeat(24);
const web = { widget: W, visitor: V, lastActiveAt: 1 };
const facts = { systemDrive: false, telegramBridge: false, whatsappBridge: false, agent: false, peer: false, browser: false };

test("a widget conversation is named web-<visitor>, and counts towards its group's ceiling", () => {
  assert.equal(guestConversationKey({ web }), `web-${V}`);
  assert.equal(guestConversationKey({ web: { visitor: "../etc" } }), null);
  const keys = liveGuestKeys(
    [
      { group: "g1", web },
      { group: "g1", whatsapp: { id: "33600000000@s.whatsapp.net" } },
      { group: "g2", web: { visitor: "d".repeat(32) } },
    ],
    "g1",
  );
  assert.deepEqual([...keys].sort(), ["wa-33600000000", `web-${V}`]);
});

test("the widget origin comes from the bridge's proof, never from a frame", () => {
  assert.equal(connectionOrigin({ ...facts, widgetBridge: true }, "web"), "widget");
  assert.equal(connectionOrigin(facts, "widget"), "cli");
  assert.equal(connectionOrigin({ ...facts, browser: true }, "widget"), "web");
  // Precedence is unchanged for the callers that predate the fact.
  assert.equal(connectionOrigin({ ...facts, whatsappBridge: true }, undefined), "whatsapp");
});

test("the widget bridge names its speaker; the audit log credits the door", () => {
  assert.equal(promptAuthor("widget", "admin", "Ada"), "Ada");
  assert.equal(promptAuthor("widget", "admin", undefined), undefined);
  assert.deepEqual(spawnActor({ origin: "widget", from: "Ada", account: "admin" }), { actor: "widget Ada", via: "widget" });
});

test("a browser can neither plant, change nor drop a web binding, and the row is never mirrored", () => {
  const stored = [{ sessionId: "s1", name: "v", cwd: "/x", group: "g1", web } as Channel];
  // A PUT that omits the dormant row keeps it; one that rewrites the binding loses.
  assert.deepEqual(mergeChannels(stored, [], new Set())[0].web, web);
  const forged = { ...web, visitor: "e".repeat(32) };
  assert.deepEqual(mergeChannels(stored, [{ sessionId: "s1", name: "v", web: forged } as Channel], new Set())[0].web, web);
  assert.deepEqual(mergeChannels(stored, [{ sessionId: "s1", name: "v", web: null } as Channel], new Set())[0].web, web);
  // A brand-new row cannot be born with one, nor an existing row gain one.
  assert.equal(mergeChannels([], [{ sessionId: "n1", name: "n", web } as Channel], new Set())[0].web, undefined);
  const plain = [{ sessionId: "p1", name: "p", cwd: "/x" } as Channel];
  assert.equal(mergeChannels(plain, [{ sessionId: "p1", name: "p", web } as Channel], new Set())[0].web, undefined);
  assert.equal(isMirrored({ sessionId: "s1", name: "v", mirror: true, web } as Channel), false);
});

// Source shape: what only the running server can prove is at least pinned
// here, the way the other doors' wiring is. A `start` field nobody reads is
// dropped in silence (invariant 24), so each one is asserted to be consumed.
test("the start handler reads the widget, the visitor and the address, from the widget bridge only", () => {
  const src = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(src, /presentsSecret\(req, "x-shadok-widget-bridge", WIDGET_BRIDGE_SECRET\)/);
  assert.match(src, /widgetBridge: isWidgetBridge,/);
  assert.match(src, /msg\.guest === true && isWidgetBridge\s*\?\s*loadWidgets\(\)\.find\(\(w\) => w\.id === msg\.guestWidget && widgetOpen\(w\)\)/);
  assert.match(src, /fromBridge: isWhatsAppBridge \|\| isTelegramBridge \|\| isWidgetBridge/);
  assert.match(src, /isWidgetBridge\s*\?\s*webGuestWorkDirName\(msg\.guestKey\)/);
  assert.match(src, /msg\.guestAddress/);
  // The external-only rule is enforced where the spawn happens, not only where
  // the record is written.
  assert.match(src, /isWidgetBridge && loadGroups\(\)\.find\(\(g\) => g\.id === guestSetup\.group\)\?\.nature !== "external"/);
  // The address is checked before the group verdict and charged only on a
  // real admission.
  const addr = src.indexOf("addressAdmitted(widgetAdmissionsOf(widgetAddress)");
  const verdict = src.indexOf("const verdict = guestAdmitVerdict({");
  const charge = src.indexOf("if (!verdict.returning && widgetAddress) chargeWidgetAddress(widgetAddress)");
  assert.ok(addr > 0 && addr < verdict && verdict < charge);
});

test("every exact-match origin list knows the widget", () => {
  const src = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(src, /origin === "widget" && isSlashCommand\(text\)/);
  // The context header's gate: an origin missing here gets no header at all.
  assert.match(src, /origin === "agent" \|\| origin === "peer" \|\| origin === "widget"\)/);
  const prompt = fs.readFileSync(new URL("../context/pilot-prompt.md", import.meta.url), "utf8");
  assert.match(prompt, /A platform of `widget` is a visitor of a website/);
  assert.match(prompt, /CLAIMED about them: unverified/);
});
