import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeWaNumber, parseWaAllow, refusalDue, waAllowOf, waAllowVerdict, WA_ALLOW_MAX_MESSAGE, WA_REFUSAL_EVERY_MS } from "../src/wa-allow.js";
import { waAllowModel } from "../public/wa-panel.js";
import { applyWaGuestSetup, type Config } from "../src/config.js";

test("normalizeWaNumber: every international spelling reduces to the same digits", () => {
  for (const s of ["+33 6 12 34 56 78", "0033612345678", "+33-612-345-678", "33612345678", "+33 (6) 12.34.56.78"])
    assert.deepEqual(normalizeWaNumber(s), { ok: true, number: "33612345678" }, s);
});

test("normalizeWaNumber: a national number is refused, not guessed", () => {
  const r = normalizeWaNumber("06 12 34 56 78");
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /country code/);
});

test("normalizeWaNumber: letters, too short, too long, +0 are refused", () => {
  for (const s of ["call me", "+33 6 abc", "+123", "+1234567890123456", "+0612345678"]) assert.equal(normalizeWaNumber(s).ok, false, s);
});

test("parseWaAllow: text or array, deduplicated, blank lines skipped", () => {
  assert.deepEqual(parseWaAllow({ numbers: "+33 6 12 34 56 78\n\n0033612345678, +1 415 555 0100", message: "  Hi  " }), {
    ok: true,
    allow: { numbers: ["33612345678", "14155550100"], message: "Hi" },
  });
  assert.deepEqual(parseWaAllow({ numbers: ["+33612345678"] }), { ok: true, allow: { numbers: ["33612345678"], message: "" } });
  assert.deepEqual(parseWaAllow({}), { ok: true, allow: { numbers: [], message: "" } });
});

test("parseWaAllow: all or nothing — one bad number refuses the whole list, naming it", () => {
  const r = parseWaAllow({ numbers: "+33612345678\n0612345678" });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /0612345678/);
  assert.equal(parseWaAllow({ numbers: 42 }).ok, false);
  assert.equal(parseWaAllow({ numbers: [], message: 5 }).ok, false);
  assert.equal(parseWaAllow({ numbers: [], message: "x".repeat(WA_ALLOW_MAX_MESSAGE + 1) }).ok, false);
});

test("waAllowOf: a hand-edited file drops a bad entry, never the whole list", () => {
  assert.deepEqual(waAllowOf({ numbers: ["33612345678", "garbage", "0612"], message: "m" }), { numbers: ["33612345678"], message: "m" });
  assert.deepEqual(waAllowOf(undefined), { numbers: [], message: "" });
  assert.deepEqual(waAllowOf({ numbers: "33612345678" }), { numbers: [], message: "" });
});

test("waAllowVerdict: no list is open; a list fails closed on an unknown number", () => {
  assert.equal(waAllowVerdict({ numbers: [], message: "" }, null), "open");
  const a = { numbers: ["33612345678"], message: "" };
  assert.equal(waAllowVerdict(a, "33612345678"), "listed");
  assert.equal(waAllowVerdict(a, "33622222222"), "refused");
  assert.equal(waAllowVerdict(a, null), "refused");
  assert.equal(waAllowVerdict(a, undefined), "refused");
});

test("refusalDue: once per window, and a clock that went back does not mute it for ever", () => {
  assert.equal(refusalDue(undefined, 1000), true);
  assert.equal(refusalDue(1000, 1000 + WA_REFUSAL_EVERY_MS - 1), false);
  assert.equal(refusalDue(1000, 1000 + WA_REFUSAL_EVERY_MS), true);
  assert.equal(refusalDue(5000, 1000), true);
});

test("waAllowModel: hidden without the server's allow (an agent's read), numbers shown with their +", () => {
  assert.equal(waAllowModel({}).show, false);
  const none = waAllowModel({ allow: { numbers: [], message: "" } });
  assert.equal(none.show, true);
  assert.match(none.note, /No list/);
  const m = waAllowModel({ allow: { numbers: ["33612345678", "14155550100"], message: "Bye" } });
  assert.equal(m.numbers, "+33612345678\n+14155550100");
  assert.equal(m.message, "Bye");
  assert.match(m.note, /these 2 numbers/);
  assert.match(waAllowModel({ allow: { numbers: ["33612345678"], message: "" } }).note, /no answer/);
});

test("the allowlist is its own config key: saving the guest door leaves it alone", () => {
  const cfg: Config = { whatsappAllow: { "/x": { numbers: ["33612345678"] } } } as Config;
  applyWaGuestSetup(cfg, "/x", { mode: "group", group: null, profile: null });
  assert.deepEqual(cfg.whatsappAllow, { "/x": { numbers: ["33612345678"] } });
});
