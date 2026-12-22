import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { detectDialog } from "../src/extract.js";
import { cursorOnSubmitRow } from "../src/detect.js";

/**
 * Screens captured from a live Claude Code 2.1.355 agent (100 columns), each
 * cut at the dialog box's top rule with one neutral transcript line above it.
 *
 * 2.1.355 draws a MULTI-LINE AskUserQuestion behind an indented "  │" gutter,
 * and its header chip as words ("Ask · Deploy", or "Ask  Language ✔  Tests
 * Submit" for a form). `detectDialog` skipped the gutter as a frame, blanked it
 * outright as a preview column, and returned the chip as the question: the
 * context the agent wrote and the question itself never reached the card.
 */
const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "dialogs");
const parse = (name: string) => {
  const d = detectDialog(fs.readFileSync(path.join(DIR, name), "utf8"));
  assert.ok(d, `${name} must parse as a dialog`);
  return d;
};

test("2.1.355: a multi-paragraph question keeps its context, its paragraphs and the question", () => {
  const d = parse("askuserquestion-gutter-paragraphs-355.txt");
  assert.equal(
    d.question,
    [
      "We need a deployment target for a small web app. The budget is tight, around ten dollars a month, and traffic should stay low for the first months. The team is two developers with no dedicated ops person.",
      "One constraint: the app keeps a small database on disk, so the host must offer persistent storage.",
      "Where should we deploy?",
    ].join("\n\n"),
  );
  // The "Ask · Deploy" chip is furniture: neither the question nor a body.
  assert.equal(d.body, undefined);
  assert.equal(d.multi, false);
  assert.deepEqual(
    d.options.map((o) => o.label),
    ["Fly.io", "A VPS", "Vercel", "Type something else"],
  );
  assert.equal(d.options[0].hint, "Containers close to users, with persistent volumes and a small free allowance.");
});

test("2.1.355: a one-line question is unchanged, and the 'Ask · <header>' chip is not a body", () => {
  const d = parse("askuserquestion-single-line-355.txt");
  assert.equal(d.question, "Which database do you prefer for the small side project?");
  assert.equal(d.body, undefined);
  assert.equal(d.options.length, 4);
});

test("2.1.355: in a form, the word tab bar is neither the question nor a body", () => {
  const d = parse("askuserquestion-form-gutter-355.txt");
  assert.equal(
    d.question,
    "We are starting a small command-line tool and need to pick its implementation language.\n\nWhich language?",
  );
  assert.equal(d.body, undefined);
  assert.deepEqual(d.options.map((o) => o.label), ["Go", "Rust", "Type something else"]);
});

test("2.1.355: a form's multi-select — the 'Next' row is not the last option's hint", () => {
  const d = parse("askuserquestion-form-multi-355.txt");
  assert.equal(d.question, "Which test style?");
  assert.equal(d.multi, true);
  assert.equal(d.body, undefined);
  assert.deepEqual(
    d.options.map((o) => [o.label, o.hint, o.checked]),
    [
      ["Unit", "Small, fast tests of individual functions in isolation.", true],
      ["Integration", "Tests that exercise several components working together.", false],
      ["Type something else", "", false],
    ],
  );
});

test("2.1.355: the cursor on a form's 'Next' row keeps the question open", () => {
  // Same row as the standalone multi-select's "Submit", worded for a form.
  const screen = fs
    .readFileSync(path.join(DIR, "askuserquestion-form-multi-355.txt"), "utf8")
    .replace("  ❯ 1. [✔] Unit", "    1. [✔] Unit")
    .replace("       Next", "  ❯    Next");
  assert.ok(cursorOnSubmitRow(screen));
  const d = detectDialog(screen);
  assert.ok(d, "the question must stay detected with the cursor on Next");
  assert.equal(d.question, "Which test style?");
});

test("2.1.355: the recap page still parses (finishTurn auto-submits it on SUBMIT_PAGE)", () => {
  const d = parse("askuserquestion-form-recap-355.txt");
  assert.deepEqual(d.options.map((o) => o.label), ["Submit answers", "Cancel"]);
});

test("a question that merely starts with 'Ask' is still a question", () => {
  const screen = [
    "─".repeat(100),
    "  Ask the reviewer before merging?",
    "  ❯ 1. Yes",
    "    2. No",
    "",
    "  ↑/↓ to navigate · enter to select · esc to cancel",
  ].join("\n");
  assert.equal(detectDialog(screen)?.question, "Ask the reviewer before merging?");
});
