import assert from "node:assert/strict";
import test from "node:test";
import { cursorOnSubmitRow, freeTextLine, moveToOption, typeFreeText, type FreeTextPilot } from "../src/detect.js";
import { detectDialog } from "../src/extract.js";

const RULE = "─".repeat(100);

/**
 * A fake AskUserQuestion box that behaves like CLI 2.1.337, as measured against
 * the real binary: arrows move the ❯, the last option is a text FIELD once the
 * cursor is on it (typing replaces its "Type something" label and, in a
 * multi-select, checks its box), and a multi-select has an unnumbered "Submit"
 * row under the list that the cursor can also sit on.
 *
 * `dropWrites` swallows that many writes — the field that never received the
 * paste, which is the bug this file guards: the card was sent, the field stayed
 * empty, and the blind Enter that followed confirmed nothing.
 */
class FakeAsk implements FreeTextPilot {
  cursor = 1; // 1..labels.length, or labels.length + 1 for the Submit row (multi)
  typed = "";
  checked = new Set<number>();
  writes: string[] = [];
  constructor(
    readonly labels: string[],
    readonly multi = false,
    public dropWrites = 0,
  ) {}
  get free(): number {
    return this.labels.length + 1;
  }
  screen(): string {
    const rows = [RULE, " ☐ Pick", "", "Which one?", ""];
    const all = [...this.labels, this.typed || (this.multi ? "Type something" : "Type something.")];
    all.forEach((l, i) => {
      const n = i + 1;
      const box = this.multi ? `[${this.checked.has(n) ? "✔" : " "}] ` : "";
      rows.push(`${this.cursor === n ? "❯" : " "} ${n}. ${box}${l}`);
    });
    if (this.multi) rows.push(`${this.cursor === this.free + 1 ? "❯" : " "}    Submit`);
    rows.push(RULE, `  ${this.free + 1}. Chat about this`, "", "Enter to select · ↑/↓ to navigate · Esc to cancel");
    return rows.join("\n");
  }
  press(key: "up" | "down"): void {
    const last = this.multi ? this.free + 1 : this.free;
    this.cursor = key === "down" ? Math.min(last, this.cursor + 1) : Math.max(1, this.cursor - 1);
  }
  write(text: string): void {
    this.writes.push(text);
    if (this.dropWrites > 0) {
      this.dropWrites--;
      return;
    }
    if (/^\d$/.test(text) && this.cursor !== this.free) {
      this.cursor = Number(text);
      return;
    }
    if (this.cursor === this.free) {
      this.typed += text;
      if (this.multi) this.checked.add(this.free);
    }
  }
  async waitFor(predicate: (s: string) => boolean, opts?: { timeoutMs?: number }): Promise<string> {
    const deadline = Date.now() + (opts?.timeoutMs ?? 1000);
    while (Date.now() < deadline) {
      const s = this.screen();
      if (predicate(s)) return s;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("waitFor: timeout");
  }
}

test("typeFreeText reaches the field by arrows and confirms the text is on screen", async () => {
  const p = new FakeAsk(["Paris", "Rome"]);
  assert.equal(await typeFreeText(p, 3, "Berlin, Germany", detectDialog), "typed");
  assert.equal(p.typed, "Berlin, Germany");
  assert.equal(detectDialog(p.screen())?.options.find((o) => o.n === 3)?.label, "Berlin, Germany");
});

test("typeFreeText reports a field that never received the text instead of pretending", async () => {
  // The real failure: cursor on the option, field empty. The caller must NOT
  // press Enter on that — it confirms nothing and leaves the card greyed out.
  const p = new FakeAsk(["Paris", "Rome"], false, 99);
  assert.equal(await typeFreeText(p, 3, "Berlin", detectDialog), "not-typed");
  assert.equal(p.typed, "");
});

test("typeFreeText folds a multi-line answer into one line — a newline would be an Enter", async () => {
  assert.equal(freeTextLine("  first line\nsecond\t line  "), "first line second line");
  const p = new FakeAsk(["Yes", "No"]);
  assert.equal(await typeFreeText(p, 3, "a\nb", detectDialog), "typed");
  assert.equal(p.typed, "a b");
});

test("typeFreeText keeps non-ASCII text whole", async () => {
  const text = `ça veut dire quoi "devant ce hostname" ? — é 🙂`;
  const p = new FakeAsk(["Oui", "Non"]);
  assert.equal(await typeFreeText(p, 3, text, detectDialog), "typed");
  assert.equal(p.typed, text);
});

test("in a multi-select, typing checks the free-text box by itself", async () => {
  // Which is why the server no longer presses Enter after typing there: on this
  // CLI Enter TOGGLES the box, and unchecked the answer just typed.
  const p = new FakeAsk(["Go", "Rust"], true);
  assert.equal(await typeFreeText(p, 3, "Zig", detectDialog), "typed");
  const opt = detectDialog(p.screen())?.options.find((o) => o.n === 3);
  assert.equal(opt?.label, "Zig");
  assert.equal(opt?.checked, true);
});

// Captured from CLI 2.1.337: a multi-select with the cursor on its own Submit row.
const SUBMIT_ROW = [
  RULE,
  "←  ☒ Tools  ✔ Submit  →",
  "",
  "Which tools?",
  "",
  "  1. [ ] Vim",
  "         v",
  "  2. [ ] Emacs",
  "         e",
  "  3. [✔] Nano",
  "❯    Submit",
  RULE,
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");

test("a multi-select whose cursor sits on its Submit row is still an open question", () => {
  // Before: no numbered line carried the ❯, the group read as stale scrollback,
  // and the open question was announced as a finished turn — gone from the chat
  // while the terminal still showed it.
  const d = detectDialog(SUBMIT_ROW);
  assert.ok(d, "the dialog is detected");
  assert.equal(d.question, "Which tools?");
  assert.equal(d.multi, true);
  assert.deepEqual(
    d.options.map((o) => [o.n, o.label, o.checked]),
    [
      [1, "Vim", false],
      [2, "Emacs", false],
      [3, "Nano", true],
    ],
  );
  assert.equal(cursorOnSubmitRow(SUBMIT_ROW), true);
  assert.equal(cursorOnSubmitRow(SUBMIT_ROW.replace("❯    Submit", "     Submit")), false);
});

test("moveToOption climbs back from the Submit row onto the list", async () => {
  const p = new FakeAsk(["Vim", "Emacs"], true);
  p.cursor = p.free + 1; // on Submit
  assert.equal(await moveToOption(p, 1), true);
  assert.equal(p.cursor, 1);
});

test("a stale scrollback list with an unrelated Submit line stays ignored", () => {
  // The Submit rule only revives the group it belongs to: a bare "❯ Submit"
  // with no option group above it is not a dialog.
  assert.equal(detectDialog("some text\n❯    Submit\nmore"), null);
});
