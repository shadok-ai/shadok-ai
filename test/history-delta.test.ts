import { test } from "node:test";
import assert from "node:assert/strict";
import { historyDelta, sinceIds, MAX_SINCE_IDS } from "../src/history-delta.js";
import type { HistoryTurn } from "../src/extract.js";

const turns: HistoryTurn[] = [
  { role: "user", text: "q1", ids: ["u1"] },
  { role: "claude", text: "a1", ids: ["a1", "a2"] },
  { role: "file", text: "" },
  { role: "user", text: "q2", ids: ["u2"] },
  { role: "claude", text: "a3 a4", ids: ["a3", "a4"] },
];

test("historyDelta: from the turn holding the tab's last message, inclusive — it may have grown", () => {
  // The tab saw only the first block of the last answer: that whole turn comes back.
  assert.deepEqual(historyDelta(turns, ["a3"])?.map((t) => t.text), ["a3 a4"]);
  // Further back: everything from there on, id-less turns (a file card) included.
  assert.deepEqual(historyDelta(turns, ["a2"])?.map((t) => t.text), ["a1", "", "q2", "a3 a4"]);
  assert.deepEqual(historyDelta(turns, ["nope", "u2"])?.map((t) => t.text), ["q2", "a3 a4"]);
});

test("historyDelta: no usable anchor means a full replay, never a guess", () => {
  assert.equal(historyDelta(turns, null), null);
  assert.equal(historyDelta(turns, []), null);
  // The transcript no longer holds it (compacted, another session).
  assert.equal(historyDelta(turns, ["gone"]), null);
});

test("sinceIds keeps only a short list of plain ids", () => {
  assert.deepEqual(sinceIds(["a", "b"]), ["a", "b"]);
  for (const bad of [undefined, null, "a", [], [1], [""], ["x".repeat(101)], Array(MAX_SINCE_IDS + 1).fill("a")]) {
    assert.equal(sinceIds(bad), null, JSON.stringify(bad)?.slice(0, 40));
  }
});
