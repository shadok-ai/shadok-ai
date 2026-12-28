/**
 * "Send only the final message" — what a guest door (WhatsApp, the web widget)
 * passes on from ONE turn when its external group asks for it
 * (`Group.finalOnly`, `finalOnlyOn` in `src/groups.ts`).
 *
 * An agent often writes a short note before a command ("Service available and
 * linked: read the skill."). Every text block streams to the person as it is
 * written, so they read a technical line, often in the wrong language, before
 * the answer. The prompt forbids those notes and a model still writes them
 * about once in eight conversations where they can happen: no wording reaches
 * 100 %, so the filter sits on the way out instead.
 *
 * The rule, per turn:
 * - the text written AFTER the turn's last tool call is the answer: all of it
 *   goes, in order;
 * - no text after the last tool call → the turn's last text block goes, so an
 *   answer written before a closing command is never lost;
 * - the final word is the `NOTHING TO SHOW` sentinel → nothing goes, the
 *   fallback included (the tail drops that block and reports it as `silent`);
 * - the text before an `AskUserQuestion` is the question's own context: it
 *   goes at once, with the question, instead of being held as a note;
 * - an interrupted or failed turn sends nothing it held: a working note must
 *   never stand in for an answer (the bridge says what it always said on an
 *   error).
 *
 * Pure: the bridges feed it the frames they already receive and send what it
 * returns. Files, questions and typing are untouched — they never were text.
 */

/** The sentinel's place in the turn: it ends a segment like a text does. */
const SILENT = Symbol("silent");
type Item = string | typeof SILENT;

/** A tool call whose preceding text belongs to the person, not to the work. */
const ADDRESSED_TO_PERSON = new Set(["AskUserQuestion"]);

export interface FinalOnlyTurn {
  /** A text block streamed. */
  text(t: string): void;
  /** A tool call streamed. Returns what must go NOW (a question's context). */
  tool(name: string): string[];
  /** The tail dropped a `NOTHING TO SHOW` block. */
  silent(): void;
  /** The turn ended normally: what goes to the person, in order, and how many
   *  blocks were held back for good (for the log line). Resets. */
  finish(): { send: string[]; withheld: number };
  /** The turn was interrupted or failed: drop everything held. Returns how
   *  many blocks were dropped. Resets. */
  drop(): number;
}

export function finalOnlyTurn(): FinalOnlyTurn {
  // Texts since the last tool call (the candidate answer).
  let segment: Item[] = [];
  // The turn's last text item, wherever it sits (the fallback).
  let last: Item | null = null;
  // Blocks that ended up before a tool call: counted, never sent.
  let skipped = 0;
  const reset = () => {
    segment = [];
    last = null;
    skipped = 0;
  };
  return {
    text(t) {
      segment.push(t);
      last = t;
    },
    tool(name) {
      if (ADDRESSED_TO_PERSON.has(name)) {
        const now = segment.filter((x): x is string => x !== SILENT);
        segment = [];
        // Sent, so it is no longer a fallback candidate either.
        last = null;
        return now;
      }
      skipped += segment.filter((x) => x !== SILENT).length;
      segment = [];
      return [];
    },
    silent() {
      segment.push(SILENT);
      last = SILENT;
    },
    finish() {
      const texts = segment.filter((x): x is string => x !== SILENT);
      let send: string[];
      let withheld = skipped;
      if (segment.length) {
        // The sentinel as the final word silences the whole answer.
        send = segment.at(-1) === SILENT ? [] : texts;
        withheld += texts.length - send.length;
      } else if (typeof last === "string") {
        // The fallback: the last block was before a tool call, so it was
        // counted as skipped — it goes after all.
        send = [last];
        withheld -= 1;
      } else send = [];
      reset();
      return { send, withheld };
    },
    drop() {
      const n = skipped + segment.filter((x) => x !== SILENT).length;
      reset();
      return n;
    },
  };
}
