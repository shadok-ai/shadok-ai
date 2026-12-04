import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { noteRefused, openRefusedLog, withoutListed, type RefusedSender } from "../src/wa-refused.js";
import { waRefusedModel } from "../public/wa-panel.js";

test("noteRefused: one row per sender, counted, most recent first", () => {
  let l: RefusedSender[] = [];
  l = noteRefused(l, { phone: "33622222222", name: "Bob", at: 1000 });
  l = noteRefused(l, { phone: null, address: "100000000000009@lid", at: 2000 });
  l = noteRefused(l, { phone: "33622222222", at: 3000 });
  assert.deepEqual(l, [
    { phone: "33622222222", name: "Bob", first: 1000, last: 3000, count: 2 },
    { phone: null, address: "100000000000009@lid", first: 2000, last: 2000, count: 1 },
  ]);
});

test("noteRefused: capped, the least recently seen dropped; a sender with no key is ignored", () => {
  let l: RefusedSender[] = [];
  for (let i = 0; i < 5; i++) l = noteRefused(l, { phone: `3360000000${i}`, at: i }, 3);
  assert.deepEqual(l.map((r) => r.phone), ["33600000004", "33600000003", "33600000002"]);
  assert.equal(noteRefused(l, { phone: null, at: 9 }, 3).length, 3);
});

test("noteRefused: a display name is cleaned and bounded", () => {
  const [r] = noteRefused([], { phone: "33622222222", name: "a\u0007b" + "x".repeat(100), at: 1 });
  assert.equal(r.name!.length, 64);
  assert.ok(!r.name!.includes("\u0007"));
});

test("withoutListed: a number let in leaves the list; a hidden number stays", () => {
  const l = noteRefused(noteRefused([], { phone: "33622222222", at: 1 }), { phone: null, address: "1@lid", at: 2 });
  assert.deepEqual(withoutListed(l, ["33622222222"]).map((r) => r.address), ["1@lid"]);
});

test("openRefusedLog: persisted 0600, survives a reopen, forgets and clears", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-refused-"));
  const file = path.join(dir, "state", "refused.json");
  const a = openRefusedLog(file, { log: () => {} });
  a.note({ phone: "33622222222", name: "Bob", at: 5 });
  a.note({ phone: "33633333333", at: 6 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, "utf8").includes("hello"), "never a message's words");
  const b = openRefusedLog(file, { log: () => {} });
  assert.deepEqual(b.list().map((r) => r.phone), ["33633333333", "33622222222"]);
  b.forgetListed(["33633333333"]);
  assert.deepEqual(openRefusedLog(file).list().map((r) => r.phone), ["33622222222"]);
  b.clear();
  assert.deepEqual(openRefusedLog(file).list(), []);
});

test("openRefusedLog: an unreadable file starts empty and says so", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-refused-"));
  const file = path.join(dir, "refused.json");
  fs.writeFileSync(file, "{not json");
  const lines: string[] = [];
  assert.deepEqual(openRefusedLog(file, { log: (l) => lines.push(l) }).list(), []);
  assert.equal(lines.length, 1);
});

test("waRefusedModel: numbers with their +, a hidden number offers no Allow", () => {
  assert.equal(waRefusedModel({}, 0).show, false);
  const now = 10 * 3_600_000;
  const m = waRefusedModel(
    { refused: [{ phone: "33622222222", name: "Bob", first: 0, last: now - 2 * 3_600_000, count: 3 }, { phone: null, address: "1@lid", first: 0, last: now, count: 1 }] },
    now,
  );
  assert.equal(m.show, true);
  assert.deepEqual(m.rows, [
    { phone: "33622222222", who: "+33622222222 · Bob", detail: "3 messages · last 2 h ago" },
    { phone: null, who: "number hidden by WhatsApp", detail: "1 message · last less than a minute ago" },
  ]);
});
