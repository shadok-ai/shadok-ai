import assert from "node:assert/strict";
import test from "node:test";
import { finalOnlyTurn } from "../src/final-only.js";

const NOTE = "Service available and linked: read the skill.";

test("note, command, answer: only the answer goes", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  assert.deepEqual(t.tool("Bash"), []);
  t.text("Hello! Here are the slots.");
  assert.deepEqual(t.finish(), { send: ["Hello! Here are the slots."], withheld: 1 });
});

test("note, command, note, command, answer: only the answer goes", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Skill");
  t.text("Now checking the calendar.");
  t.tool("Bash");
  t.text("Here are the slots.");
  assert.deepEqual(t.finish(), { send: ["Here are the slots."], withheld: 2 });
});

test("answer, then a command with no text after: the answer goes (never lose a reply)", () => {
  const t = finalOnlyTurn();
  t.text("Your booking is confirmed.");
  t.tool("Bash");
  assert.deepEqual(t.finish(), { send: ["Your booking is confirmed."], withheld: 0 });
});

test("the fallback is the LAST block, not every block before the last command", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.text("Your booking is confirmed.");
  t.tool("Bash");
  assert.deepEqual(t.finish(), { send: ["Your booking is confirmed."], withheld: 1 });
});

test("note, command, NOTHING TO SHOW: nothing goes, the fallback included", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.silent();
  assert.deepEqual(t.finish(), { send: [], withheld: 1 });
});

test("a sentinel followed by a command still silences the turn", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.silent();
  t.tool("Bash");
  assert.equal(t.finish().send.length, 0);
});

test("an answer in several blocks after the last command: all of them, in order", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.text("First part.");
  t.text("Second part.");
  assert.deepEqual(t.finish().send, ["First part.", "Second part."]);
});

test("the text before a question is its context: it goes at once", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.text("I found two slots.");
  assert.deepEqual(t.tool("AskUserQuestion"), ["I found two slots."]);
  // After the answer the turn goes on; the context is not sent twice.
  t.tool("Bash");
  assert.deepEqual(t.finish(), { send: [], withheld: 1 });
});

test("an interrupted or failed turn sends nothing it held", () => {
  const t = finalOnlyTurn();
  t.text(NOTE);
  t.tool("Bash");
  t.text("Half an answer");
  assert.equal(t.drop(), 2);
  assert.deepEqual(t.finish(), { send: [], withheld: 0 });
});

test("a turn with no text at all sends nothing, and each turn starts afresh", () => {
  const t = finalOnlyTurn();
  t.tool("Bash");
  assert.deepEqual(t.finish(), { send: [], withheld: 0 });
  t.text("Next turn's answer.");
  assert.deepEqual(t.finish().send, ["Next turn's answer."]);
});
