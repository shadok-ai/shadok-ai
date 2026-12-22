/**
 * Detection of the "Claude is working" state from the rendered TUI screen.
 *
 * Kept free of any dependency so it can be unit-tested directly
 * (debug/detect.test.mjs) against captured screen fixtures.
 */

/**
 * Marker displayed by Claude Code TUIs while working. The genuine one always
 * sits in the status group, right after a "·" separator or an opening "(",
 * e.g. "(… · esc to interrupt)". Requiring that prefix means prose that merely
 * *mentions* the phrase — Claude explaining shadok-ai's own turn detection,
 * quoted or not — never reads as "working".
 */
const ESC_TO_INTERRUPT = /[·(]\s*esc to interrupt/i;

/**
 * Newer TUIs drop the "esc to interrupt" hint; the live spinner line is then
 * the only working signal: a glyph at column 0 followed by a status and an
 * "(<elapsed> · …)" group with the elapsed FIRST, e.g.
 *   ✽ Jitterbugging… (4m 26s · ↓ 7.1k tokens · …)
 * A finished turn renders past tense without parens ("✻ Baked for 8m 20s"),
 * and completion lines put the elapsed LAST ("(… · 5m 40s)"): no match.
 */
const SPINNER_STATUS =
  /^[^\s\w].{0,80}?\(\s*(?:\d+h\s*)?(?:\d+m\s*)?\d+s\s*·/m;

/** True when the screen indicates that Claude is currently working. */
export function screenShowsWork(screen: string): boolean {
  return ESC_TO_INTERRUPT.test(screen) || SPINNER_STATUS.test(screen);
}

/**
 * One step of the "is this turn over?" loop, shared by both pilots.
 *
 * A turn ends on an ABSENCE of change: the screen must stop showing work AND
 * stay byte-identical for `stableMs`. That is a proxy, and a deliberately
 * conservative one — a TUI can look calm for an instant between two tool calls,
 * and calling the turn there would cut it in half.
 *
 * `stableMs` is a parameter and not a constant because the bar is not always
 * the same. When the user pressed the interrupt key, the end state is not being
 * guessed at: we asked for it. The caller may then lower the window, and the
 * turn is released in a fraction of the time. What it may NOT do is excuse a
 * screen that still shows work — that check is here, above the window, so no
 * caller can shorten its way past it.
 *
 * Pure on purpose: the loop it replaces lived twice (both pilots) and could
 * only be exercised by spawning a real process.
 */
export function idleStep(
  screen: string,
  lastScreen: string,
  stableSince: number,
  now: number,
  stableMs: number,
): { done: boolean; stableSince: number; lastScreen: string } {
  if (screenShowsWork(screen) || screen !== lastScreen) {
    return { done: false, stableSince: 0, lastScreen: screen };
  }
  // 0 means "not stable yet": start the clock, but never settle on the spot —
  // one poll proves nothing about the next.
  const since = stableSince === 0 ? now : stableSince;
  return { done: now - since >= stableMs, stableSince: since, lastScreen };
}

/**
 * How long the SAME dialog must stay on screen before {@link settleStep} ends
 * the wait on it. Short — a dialog is not inferred from silence, it is read off
 * the screen — but not one poll: a half-painted dialog (question up, options
 * still arriving) would otherwise be read and published as a different one.
 */
export const DIALOG_HOLD_MS = 400;

/**
 * The OTHER way a turn can end: a dialog is on screen. Runs beside
 * {@link idleStep}, never instead of it.
 *
 * `idleStep` alone cannot see a dialog that carries a clock. Claude Code
 * (≥ 2.1.284) renders some permission prompts with "⚠ Claude Code will
 * automatically deny this request in 1:43…" — a countdown that repaints EVERY
 * SECOND and auto-denies at 0:00. Measured on a real pane: longest
 * byte-identical window 678 ms, against the 2000 ms the production wait
 * requires. So the wait never ended, nothing ever read the dialog, and after
 * 120 s the request was denied without the cockpit ever being asked.
 *
 * So identity, not bytes: `key` is the caller's name for the dialog it sees
 * (`null` = none). The step settles once the same non-null key has held for
 * `holdMs`, however much the rest of the screen moves. The countdown is in
 * neither the question nor the labels, so it never resets the hold — and no
 * upstream wording is matched to get there, so a spinner or a progress line in
 * a future dialog is covered the same way.
 *
 * The work check stays above everything, exactly as in `idleStep`: a screen
 * showing work is never a dialog to settle on, whatever the caller thinks.
 */
export function settleStep(
  screen: string,
  key: string | null,
  lastKey: string | null,
  since: number,
  now: number,
  holdMs: number,
): { done: boolean; since: number; lastKey: string | null } {
  if (key === null || screenShowsWork(screen)) return { done: false, since: 0, lastKey: null };
  // A different dialog (or the first sighting) restarts the hold — and never
  // settles on the spot, whatever `holdMs` says.
  if (key !== lastKey) return { done: false, since: now, lastKey: key };
  return { done: now - since >= holdMs, since, lastKey: key };
}

/**
 * True while the text we just typed is still sitting in the input box (the
 * last "❯ …" line). Used to confirm a submit: before Enter the probe is in the
 * box; once Enter is accepted the box clears, so `!inputHasProbe` means "sent".
 * This is robust to a fast turn scrolling the echo out of the transcript —
 * unlike looking for the probe anywhere on screen, which false-negatived and
 * dumped the whole screen as an error.
 */
export function inputHasProbe(screen: string, probe: string): boolean {
  const promptLines = screen.split("\n").filter((l) => l.trimStart().startsWith("❯"));
  const inputLine = promptLines[promptLines.length - 1] ?? "";
  return inputLine.includes(probe);
}

/**
 * The current content of the input box (the last "❯ …" line), without the "❯".
 * Submit detection keys off this being non-empty (something is typed/pasted)
 * then empty again (sent) — content-agnostic, so it also works when the TUI
 * collapses a big paste into a "[Pasted text +N lines]" placeholder (the
 * literal text isn't on screen to look for).
 */
export function inputText(screen: string): string {
  // The input box is the "❯ …" line, or in shell mode the "! …" line at column
  // 0 — where the TUI pads the prompt with a NON-BREAKING space (U+00A0), not a
  // regular one, so match `\s` (which includes it), never a literal " ". (The
  // "  ! for shell mode" hint is indented, so requiring the bang at column 0
  // excludes it.)
  let inputLine = "";
  for (const l of screen.split("\n")) {
    if (l.trimStart().startsWith("❯") || /^!\s/.test(l)) inputLine = l;
  }
  return inputLine.replace(/^\s*[❯!]\s*/, "").trim();
}

/**
 * Where the input box ENDS: its bottom border, or — for a screen that carries
 * no frame (a narrow pane, an older render) — the status line under it. That
 * line moves on its own (`⏵⏵ auto mode on · 1 shell · ↓ to manage`), and read
 * as part of the box it would pass for a paste that landed.
 */
const BOX_END = /^\s*(?:[─━]{10,}|⏵⏵|⏸|\?\s+for shortcuts)/;

/**
 * The top border of a box that has scrolled: `─── ↑ 244 more ───────`. Anchored
 * on the rule characters on BOTH sides, so an "↑ 3 more" in ordinary output is
 * not mistaken for it. Captured from a live pane (2.1.326).
 */
const BOX_SCROLLED = /^\s*[─━]{2,}\s*↑\s*(\d+)\s+more\s*[─━]{2,}/;

/**
 * Is Claude Code's input box on screen — i.e. is the TUI up and at a prompt?
 *
 * The session start waits on this before it registers an agent. It used to be
 * `screen.includes("❯")`, which is false for a box that scrolled (see
 * `boxRaw`): an agent whose box was left full by a failed submit could then
 * not be opened at all — adopting its pane timed out after a minute, and
 * "Reload agent" goes through the same wait. The one state that most needed a
 * way back in was the one that locked the door.
 */
export function inputBoxVisible(screen: string): boolean {
  return screen.includes("❯") || screen.split("\n").some((l) => BOX_SCROLLED.test(l));
}

/**
 * Is the input box TALLER than the pane?
 *
 * The one unambiguous "there IS text in there" signal a screen offers. Every
 * other reading of the box has to tell text from the TUI's own furniture — the
 * resting example (`❯ Try "refactor <filepath>"`), the greyed previous message
 * — and both of those are ONE line. Nothing but text makes a box that tall: it
 * is ours, or a prompt Claude Code put back when a turn was interrupted.
 *
 * Which is why it is worth a predicate of its own rather than being left to
 * `survives`: that one compares the box's first VISIBLE line, and a box this
 * tall has already scrolled that line off the top. Same rule as `boxRaw` —
 * the scroll border counts only BELOW the last `❯`, or an older prompt line
 * further up the conversation would make a normal box read as a scrolled one.
 */
export function boxScrolled(screen: string): boolean {
  const lines = screen.split("\n");
  let prompt = -1;
  let scrolled = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith("❯") || /^!\s/.test(lines[i])) prompt = i;
    if (BOX_SCROLLED.test(lines[i])) scrolled = i;
  }
  return scrolled > prompt;
}

/**
 * The WHOLE input box, not just its first line.
 *
 * `inputText` reads the `❯` line alone, which is everything there is while a
 * prompt fits on one line — and nothing at all once it does not. A prompt that
 * wraps, or one pasted into a box that was ALREADY occupied, puts the rest on
 * continuation lines carrying no `❯`, so the line `inputText` watches stops
 * moving while the box fills up.
 *
 * That blind spot is what turned an ordinary interrupt into "the text never
 * appeared in the input box". Observed on a live pane, 300 ms apart: a prompt
 * submitted and running, then an Escape (the Telegram bridge preempting a turn
 * for the message typed right behind it) — and Claude Code **puts the
 * interrupted prompt back into the box**. The next paste therefore landed under
 * text that was already there, the `❯` line never changed, and six attempts
 * stacked six copies of the message's header in the box while every check
 * reported nothing had arrived.
 *
 * Reading the whole box fixes both halves at once: a paste that landed is
 * visible wherever it landed, and a Ctrl-U that removed ONE line (which is all
 * it removes) shows as progress instead of as a box that will not clear.
 */
export function boxText(screen: string): string {
  return boxRaw(screen).trim();
}

/**
 * The box as it is RENDERED, blank lines and all — what {@link boxText} reads
 * before it trims.
 *
 * The trim is right for everything that asks "is there anything in there?", and
 * wrong for the one caller that asks "did that keypress do anything?". Clearing
 * a two-line prompt takes three Ctrl-U, and the middle one removes the now-empty
 * second line: `"⟦header⟧\n"` becomes `"⟦header⟧"`, which trims to the same
 * string. So one press out of three is INVISIBLE to a trimmed comparison —
 * every time, on every multi-line prompt, not as a timing fluke.
 *
 * That is half of what put six copies of a message header in a live box:
 * `emptyBox` gives up after two presses that changed nothing, and this
 * guaranteed blind step hands it the first of the two for free. Measured on a
 * real pane (2.1.310), capturing between presses: `header`+`Test` → `header`+
 * blank → `header` → empty.
 */
export function boxRaw(screen: string): string {
  const lines = screen.split("\n");
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trimStart().startsWith("❯") || /^!\s/.test(lines[i])) start = i;
  }
  // A box taller than the pane SCROLLS: its `❯` line leaves the screen and the
  // top border becomes `─── ↑ 244 more ───`. Keyed on the `❯` alone, that box
  // read as EMPTY — so a long prompt (a ledger backlog pasted ahead of a
  // message is enough) "never appeared", was pasted again on top of itself six
  // times, and Enter was never pressed. A respawn changes nothing: the same
  // prompt is delivered again and scrolls the box again, so the agent stayed
  // deaf for good while looking idle. Read from the scroll border instead when
  // it is the lower of the two — a `❯` further up is then an older line of the
  // conversation, not the box. The count is kept in the text read: the visible
  // rows can be identical before and after a paste or a Ctrl-U, the count never.
  let scrolled = -1;
  for (let i = 0; i < lines.length; i++) if (BOX_SCROLLED.test(lines[i])) scrolled = i;
  if (scrolled > start) {
    const rows = [`↑ ${lines[scrolled].match(BOX_SCROLLED)![1]} more`];
    for (let i = scrolled + 1; i < lines.length && !BOX_END.test(lines[i]); i++) rows.push(lines[i]);
    return rows.map((l) => l.trimEnd()).join("\n");
  }
  if (start === -1) return "";
  const out = [lines[start].replace(/^\s*[❯!]\s*/, "")];
  // Everything up to the box's bottom border belongs to the box.
  for (let i = start + 1; i < lines.length && !BOX_END.test(lines[i]); i++) out.push(lines[i]);
  // Per-line, never globally: the trailing blank line IS the thing to keep.
  return out.map((l) => l.trimEnd()).join("\n").replace(/^\s+/, "");
}

/**
 * Claude Code's bypass-permissions disclaimer, by its own heading.
 *
 * Anchored on the title and not on the body: the three body sentences are
 * wrapped by the terminal's width, so any of them can be split across lines on
 * a narrow pane, while the heading is one short line. Taken verbatim from the
 * CLI bundle (2.1.x, the `BypassPermissionsModeDialog` strings).
 */
const BYPASS_CONSENT = /Claude Code running in Bypass Permissions mode/i;

/**
 * Why a screen refused a prompt — named, when the shape is recognisable.
 *
 * `submit` reports "the text never appeared in the input box", which describes
 * the SYMPTOM and points at the input box, where there is nothing to find. Three
 * agents were once wedged on Claude Code's first-run screen — no input box at
 * all, every prompt echoed into a masked field — and that message sent the
 * investigation towards session startup, twice, before anyone looked at the
 * pane. Naming what is actually on screen turns hours into seconds.
 *
 * Returns null when nothing is recognised: a vague message beats a confident
 * wrong one.
 */
export function describeStuckScreen(screen: string): string | null {
  switch (stuckScreenKind(screen)) {
    case "bypass-consent":
      return "the agent is sitting on Claude Code's bypass-permissions disclaimer, so it never reached a prompt — this instance spawns with `--permission-mode bypassPermissions` and that HOME has not recorded the acceptance (`skipDangerousModePermissionPrompt` in its ~/.claude/settings.json)";
    case "first-run":
      return "the agent is sitting on Claude Code's first-run screen, so it never reached a prompt — its onboarding state (~/.claude.json) was missing when it started";
    case "masked":
      return "the screen is a masked input field (long runs of asterisks), so the pasted text is never readable back";
    case "question":
      return "the agent is waiting on a question, not on a prompt — answer it first";
    case "box-full": {
      const box = boxText(screen);
      return `the input box was not empty — it still held ${box.split("\n").length} lines beginning ${JSON.stringify(box.split("\n")[0].slice(0, 50))}, which is what Claude Code puts back there when a turn is interrupted`;
    }
    default:
      return null;
  }
}

/** The recognisable blocking states, as a value rather than a sentence. */
export type StuckKind = "bypass-consent" | "first-run" | "masked" | "question" | "box-full";

/**
 * WHICH recognisable state a screen that refused a prompt is in, or null.
 *
 * The same recognition as `describeStuckScreen`, kept apart from its wording
 * because a decision is taken on it (`src/submit-recovery.ts`): whether a
 * respawn can help depends on the state, and deciding by matching our own prose
 * would break the day someone rewords a message.
 */
export function stuckScreenKind(screen: string): StuckKind | null {
  // FIRST, because it is the most specific and because the two tests below
  // would both miss it: its options carry no numbers (so the `question` rule
  // does not fire) and it is not the welcome screen. An agent sat on it with
  // the cockpit reporting "the text never appeared in the input box".
  if (BYPASS_CONSENT.test(screen)) return "bypass-consent";
  if (/Welcome to Claude Code/i.test(screen)) return "first-run";
  // A masked field echoes every pasted character as an asterisk, so the text is
  // physically on screen yet unreadable — and unreadable is what breaks submit.
  if (/\*{20,}/.test(screen)) return "masked";
  if (/^\s*❯\s*\d+\.\s+\S/m.test(screen)) return "question";
  // Last, because the three above are more specific and a full box is often
  // their consequence rather than their cause. MULTI-LINE only: at rest the box
  // shows the previous message as a one-line suggestion, and blaming that ghost
  // would be the confident wrong answer this function exists to avoid. Text
  // Claude Code put back after an interrupt keeps its ⟦header⟧ line, so it is
  // the multi-line one.
  if (boxText(screen).includes("\n")) return "box-full";
  return null;
}

/**
 * `waitForIdle` ran out of time, with the last screen as DATA.
 *
 * A bare `Error` carried the screen inside its message, and the server's catch
 * forwarded that message to the chat — so a person got a raw terminal dump
 * ("waitForIdle: timed out after 900000 ms. Last screen: …") for what was, most
 * of the time, simply a long turn. The message keeps its old wording (the CLI
 * prints it, and there the screen is useful); the server decides on the type.
 */
export class IdleTimeoutError extends Error {
  constructor(
    readonly timeoutMs: number,
    readonly screen: string,
  ) {
    super(`waitForIdle: timed out after ${timeoutMs} ms. Last screen:\n${screen}`);
    this.name = "IdleTimeoutError";
  }
}

/**
 * After a turn's wait timed out: wait again, or give up?
 *
 * A turn longer than the wait's cap is not a fault — "fix everything" on a real
 * codebase runs well past fifteen minutes. Giving up on it lied twice: `busy`
 * dropped while the agent was plainly still working (so a new prompt could be
 * typed into a running turn), and the person was shown an error for a turn that
 * then finished fine. So a timeout is retried for as long as the screen still
 * shows WORK — the same marker the idle check itself waits on, so this never
 * outlasts what the agent is visibly doing. A screen that keeps changing
 * WITHOUT that marker is a real hang and still gives up.
 */
export function keepWaitingAfterTimeout(err: unknown, stillWorking: boolean): boolean {
  return err instanceof IdleTimeoutError && stillWorking;
}

/**
 * What the chat says when a wait really gives up — a screen that kept changing
 * with no work marker. A sentence for a person, pointing at where to look; the
 * screen itself goes to the server log.
 */
export function idleTimeoutMessage(timeoutMs: number): string {
  const min = Math.round(timeoutMs / 60_000);
  return `This turn never settled: after ${min} min the agent shows no sign of working, but its screen keeps changing. Open the terminal view to see where it is.`;
}

/**
 * Which half of `submit` gave up: the text never showed in the box, or it did
 * and Enter never sent it.
 */
export type SubmitFailure = "not-typed" | "not-sent";

/**
 * A `submit` that failed, with WHAT failed as data.
 *
 * Both pilots used to throw a bare `Error`, so the only thing a caller could do
 * with it was show its message. The server now decides on it — a respawn and a
 * re-delivery (`src/submit-recovery.ts`) — and that decision must not hang on
 * the wording of a sentence written for a human.
 */
export class SubmitError extends Error {
  constructor(
    message: string,
    readonly failure: SubmitFailure,
    readonly stuck: StuckKind | null,
  ) {
    super(message);
    this.name = "SubmitError";
  }
}

/** Shared by both pilots, which built the very same sentence twice. */
export function submitFailure(failure: SubmitFailure, screen: string): SubmitError {
  const reason =
    failure === "not-typed"
      ? "the text never appeared in the input box"
      : "the prompt does not seem to have been sent";
  // Name the blocking state when we recognise it: the bare symptom points at
  // the input box, which is exactly where the answer is NOT.
  const because = describeStuckScreen(screen);
  return new SubmitError(
    because ? `submit: ${reason} — ${because}.` : `submit: ${reason}.`,
    failure,
    stuckScreenKind(screen),
  );
}

/**
 * How long to wait before reading a session's screen again.
 *
 * The screen watcher used to run at a flat 300 ms for EVERY session, which put
 * the cadence one consumer needs — a human watching the engine room — on all of
 * them at once, forever. Since `screen()` is a synchronous `tmux capture-pane`,
 * the cost lands on the server's event loop and grows with the number of agents
 * that EXIST rather than with what anyone is looking at: measured at 6 ms a
 * capture, twenty-one idle agents blocked 42% of the loop and every HTTP
 * request queued behind it for a second or more.
 *
 * An idle agent's screen is byte-identical for hours (measured: ten out of ten
 * unchanged over 1.2 s), so the watcher can back off and lose nothing. Anything
 * that could move the screen resets the streak to zero.
 */
export interface BackgroundTasks {
  /** Shells the agent left running (a build, a watcher, a forgotten `sleep`). */
  shells: number;
  /** Monitors it armed. A `persistent` one never ends on its own. */
  monitors: number;
}

/**
 * What the pane says is still running, from the TUI's own footer.
 *
 * Claude Code lists both in one segment of its persistent hint line, and the
 * two share it, comma-separated — captured live:
 *
 *   ⏵⏵ auto mode on · 1 shell, 1 monitor · esc to interrupt · ← for agents
 *
 * That shape is why the rule is not "find a number before `shell`": the monitor
 * sits after a COMMA, so anchoring on a leading `·` sees the shell and misses
 * the monitor. The segment is matched WHOLE instead — split the footer on `·`
 * and accept a part only if it is entirely a comma-separated list of counts.
 * Being exact is also what keeps prose out, which is invariant 2's family: a
 * *quoted* "esc to interrupt" once wedged a session as busy, and an agent
 * describing its own work must never move an indicator.
 *
 * Only the footer REGION is read (the last few non-empty lines), never the
 * scrollback, where an older footer may still sit.
 *
 * Unlike the context gauge before invariant 24, this string is Claude Code's
 * own: verified with no `statusLine` configured, on 61 of 64 live panes.
 */
const FOOTER_LINES = 6;
const COUNT = /^(\d+)\s+(shell|monitor)s?$/;
export function backgroundTasks(screen: string): BackgroundTasks {
  const lines = screen.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const out: BackgroundTasks = { shells: 0, monitors: 0 };
  for (const line of lines.slice(-FOOTER_LINES)) {
    for (const part of line.split("·")) {
      const items = part.trim().split(",").map((x) => x.trim());
      if (!items.length || !items.every((x) => COUNT.test(x))) continue;
      for (const item of items) {
        const m = COUNT.exec(item)!;
        if (m[2] === "shell") out.shells = Number(m[1]);
        else out.monitors = Number(m[1]);
      }
    }
  }
  return out;
}

export const SCREEN_FAST_MS = 300;
export const SCREEN_SLOW_MS = 2000;
/** Unchanged polls tolerated before backing off at all — a short burst of
 *  stillness is normal mid-turn and must not slow the mirror down. */
export const SCREEN_CALM_AFTER = 3;

export function nextScreenDelay(unchangedStreak: number, busy: boolean): number {
  // A running turn is watched closely: this is when the screen moves most, and
  // there is only ever a handful of busy sessions at once.
  if (busy) return SCREEN_FAST_MS;
  if (unchangedStreak < SCREEN_CALM_AFTER) return SCREEN_FAST_MS;
  const grown = SCREEN_FAST_MS * 2 ** (unchangedStreak - SCREEN_CALM_AFTER + 1);
  return Math.min(grown, SCREEN_SLOW_MS);
}

/** The option number the ❯ cursor is currently on in a single-select dialog. */
export function selectedOptionN(screen: string): number | null {
  for (const l of screen.split("\n")) {
    const m = l.match(/^\s*❯\s*(\d+)\.\s/);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Is the ❯ cursor on a multi-select's "Submit" row — the unnumbered line the
 * CLI draws under the last option (`❯    Submit`)? The question is still open
 * there: Enter on it opens the recap page.
 */
export function cursorOnSubmitRow(screen: string): boolean {
  // "Next" is that row inside a 2.1.355 multi-question form.
  return /^\s*❯\s*(?:Submit|Next)\s*$/m.test(screen);
}

/** The slice of a pilot `moveToOption` needs: read the screen, press a key, and
 *  wait until the screen satisfies a predicate. Both PtyPilot and TmuxPilot match
 *  it; a fake one lets the overshoot regression be tested without a real TUI. */
export interface DialogPilot {
  screen(): string;
  press(key: "up" | "down"): void;
  waitFor(predicate: (screen: string) => boolean, opts?: { timeoutMs?: number }): Promise<string>;
}

/**
 * Moves the ❯ cursor onto option `n` — one press per step, WAITING for the
 * cursor to actually move before the next press. Returns whether it landed on n.
 *
 * The wait is the whole point. A fixed delay after each press overshot on the
 * tmux transport: its screen is a mirror refreshed on a ~300ms poll
 * (SCREEN_FAST_MS), so a 160ms read came back stale — the cursor still on the old
 * option — and the loop pressed down again and again, sailing past the target.
 * Single-select answers then landed on the LAST option, so the web form "did
 * nothing" and the question re-appeared. node-pty's screen is synchronous and hid
 * it entirely. `waitFor` polls until the move lands, which is correct on both.
 */
export async function moveToOption(pilot: DialogPilot, n: number): Promise<boolean> {
  let cur = selectedOptionN(pilot.screen());
  // The cursor parked on a multi-select's own "Submit" row (below the last
  // option) has no number to read. One step up brings it back onto the list.
  if (cur === null && cursorOnSubmitRow(pilot.screen())) {
    pilot.press("up");
    try {
      await pilot.waitFor((s) => selectedOptionN(s) !== null, { timeoutMs: 2000 });
    } catch {
      return false;
    }
    cur = selectedOptionN(pilot.screen());
  }
  if (cur === null) return false; // unreadable cursor: the caller deals with it
  for (let i = 0; i < 16 && cur !== n; i++) {
    const from = cur;
    pilot.press(from < n ? "down" : "up");
    try {
      await pilot.waitFor(
        (s) => {
          const c = selectedOptionN(s);
          return c !== null && c !== from;
        },
        { timeoutMs: 2000 },
      );
    } catch {
      return false; // the cursor never moved — let the caller try the digit
    }
    cur = selectedOptionN(pilot.screen());
    if (cur === null) return false;
  }
  return cur === n;
}

/** The slice of a pilot `typeIntoBox` needs: read the screen, put text in the
 *  box, clear the box, and wait until the screen satisfies a predicate. Both
 *  PtyPilot and TmuxPilot match it; a fake one lets the doubled-prompt
 *  regression be tested without a real TUI. */
export interface TypingPilot {
  /** The screen as it is NOW — read before each paste, as the baseline. */
  screen(): string;
  /** Bracketed-paste the text into the input box — never submits it. */
  paste(text: string): void;
  /** Ctrl-U: clear whatever is in the input box. */
  clearInput(): void;
  /** Ctrl-C: empty the box in ONE press. The last resort, never the first —
   *  see `hardClearIfLeftover` for why it is not simply used instead. */
  hardClear(): void;
  waitFor(predicate: (screen: string) => boolean, opts?: { timeoutMs?: number }): Promise<string>;
}

export interface TypeOptions {
  attempts?: number;
  /** How long to wait for a paste to show up in the box. */
  appearMs?: number;
  /** How long to let an in-flight paste land before clearing. */
  settleMs?: number;
  /** How long to wait for the box to actually read empty after Ctrl-U. */
  clearMs?: number;
  /**
   * Injected context to put in the box BEFORE the message, as its OWN paste(s)
   * — not concatenated into it. See `typeIntoBox` for why that distinction is a
   * correctness one, and why SEVERAL of them buy room a single one cannot.
   */
  prelude?: string | string[];
}

/**
 * Puts `text` in the input box, retrying until it is actually there. Returns
 * whether it landed; the caller decides what a failure means.
 *
 * The retry is what makes it robust — the TUI flushes stdin received before its
 * keyboard handler is ready — and the RECOVERY between attempts is where it used
 * to go wrong. A slow first paste (a freshly respawned pane, a loaded machine)
 * can still be in flight when the appearance check times out: the old code sent
 * Ctrl-U immediately, so it cleared an EMPTY box, the paste landed a moment
 * later, and the next attempt pasted on top of it — leaving the partial text
 * PLUS the full text in the box, which is how a prompt came through doubled.
 * Nothing about that is visible afterwards: the transcript just shows one
 * mangled message.
 *
 * So the recovery does the two things the fast path cannot: it WAITS for any
 * in-flight paste to land before clearing, and it CONFIRMS the box reads empty
 * before pasting again. A box that will not clear is left to the next attempt
 * rather than pasted into blindly.
 *
 * "Landed" means the box DIFFERS from what it showed just before the paste, not
 * that it is non-empty: an empty box is not always blank. Before the first
 * prompt of a session, Claude Code (seen on 2.1.285) fills it with an example —
 * `❯ Try "refactor <filepath>"` — which reads like typed text, so "non-empty"
 * was true before anything was pasted, and a paste the TUI dropped was followed
 * by Enter on a box holding nothing. The example also comes back after a
 * Ctrl-U, so "cleared" likewise means "back to that resting state". Comparing
 * with the state read just before is content-agnostic (a collapsed "[Pasted
 * text +N lines]" differs from it as well as the text would) and needs no list
 * of hint strings, which would rot with the next release. The baseline is
 * re-read on every attempt, after the recovery has run, so a retry that pastes
 * the same text again is compared with the box it pastes into.
 *
 * Every one of those reads is `boxText`, the WHOLE box, and that is the
 * difference between this working and the failure it was reported for. With
 * `inputText` — the `❯` line alone — a box that already held something was
 * invisible: the paste landed on a continuation line, the watched line never
 * moved, and the recovery's "is it clear?" compared that same unmoving line and
 * answered yes without clearing anything. Six attempts then stacked six copies
 * of the message's header into the box and the submit failed. Two Telegram
 * messages a second apart is all it takes to get there, because an interrupted
 * prompt is put BACK in the box (see `boxText`).
 *
 * It lives here, next to `idleStep` and `moveToOption`, for the reason those do:
 * it was written twice (node-pty and tmux), and could only be exercised by
 * spawning a real process.
 */
/** Upper bound on Ctrl-U presses for one recovery: a prompt is a handful of
 *  lines, and a box that still is not clear after this many is not going to be. */
const MAX_CLEARS = 40;
/** How long one press is given to show. Above the tmux mirror's fast poll
 *  (`SCREEN_FAST_MS`), or a press that worked would read as one that did not. */
const CLEAR_STEP_MS = 400;
/** How often the box is re-read while waiting for a press to show. */
const CLEAR_POLL_MS = 60;

/**
 * Wait for the box to stop showing `from`, reading the screen DIRECTLY.
 *
 * Not `pilot.waitFor`, and that is the point. On the tmux transport the two
 * read different things: `screen()` is a fresh `capture-pane`, while `waitFor`
 * polls the POLLER'S MIRROR, refreshed every `SCREEN_FAST_MS` (300 ms) at best.
 * Against the 400 ms this gets, a mirror that has just been read leaves ~100 ms
 * of margin — and the capture is synchronous, so on a host with twenty agents
 * the event loop eats that margin routinely. The press then worked and read as
 * if it had not, which is the second of the two strikes `emptyBox` needs to
 * give up on a box that is still full.
 *
 * `typeIntoBox` already takes its baseline from `screen()` for exactly this
 * reason; this makes the recovery read the same thing the baseline does.
 */
async function waitForBoxChange(pilot: TypingPilot, from: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // Read BEFORE sleeping: on tmux `screen()` is a capture of its own, so a
    // press is often already visible, and the first poll should not cost the
    // interval. It also means every call makes at least one real read, however
    // small the window.
    if (boxRaw(pilot.screen()) !== from) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    await delay(Math.min(CLEAR_POLL_MS, left));
  }
}

/**
 * Is what is left in the box OURS, rather than the TUI's own furniture?
 *
 * The question exists because "the box is empty" cannot be read off the screen:
 * at rest Claude Code fills it with an example (`❯ Try "edit <filepath> to…"`)
 * and, later in a session, with the previous message as a greyed suggestion.
 * Both render exactly like typed text. So a Ctrl-C fired on "non-empty" would
 * mostly be fired at a box that holds nothing — and a Ctrl-C the TUI does not
 * need is the one keystroke with a real cost, since the second in a row quits
 * Claude Code.
 *
 * Two shapes are ours and cannot be furniture: a box spanning more than one
 * line (an example is a single line), and one holding the head of the very text
 * we are trying to paste — which is what a leftover from a discarded attempt
 * is, and the reason those attempts stack instead of recovering.
 */
export function shouldHardClear(box: string, text: string): boolean {
  if (box.trim() === "") return false;
  if (box.includes("\n")) return true;
  const head = text.split("\n")[0].trim().slice(0, 40);
  return head.length > 0 && box.includes(head);
}

/**
 * The way out of a box that Ctrl-U could not empty: ONE Ctrl-C.
 *
 * Measured on a live pane (2.1.310): a two-line prompt takes three Ctrl-U and
 * goes in a single Ctrl-C. It is not used as the normal path because it is also
 * what interrupts a running turn — so it is gated on the screen showing no work
 * — and because a second Ctrl-C in a row exits Claude Code, which is why this
 * fires at most once and never loops.
 *
 * Without it a single missed observation is permanent. The leftover header is a
 * PREFIX of the text the next attempt pastes, so `survives` answers true for
 * every remaining attempt, each one is discarded, and each discards leaves one
 * more header behind: the box ends up holding exactly `attempts` copies of the
 * message header and none of the message. That is the state found on a live
 * instance, and it needed a human with a terminal to get out of.
 */
async function hardClearIfLeftover(pilot: TypingPilot, text: string, clearMs: number): Promise<void> {
  const screen = pilot.screen();
  // A turn is running: Ctrl-C would stop it, and a box full under a running
  // turn is not the state this rescues.
  if (screenShowsWork(screen)) return;
  const box = boxRaw(screen);
  if (!shouldHardClear(box, text)) return;
  pilot.hardClear();
  await waitForBoxChange(pilot, box, clearMs);
}

/**
 * Empty the input box, one Ctrl-U at a time.
 *
 * Ctrl-U clears ONE LINE, not the box (seen on 2.1.296): a two-line paste takes
 * three presses — the last line, the newline, the first line. Progress cannot be
 * read off `inputText`, which sees the first line only and therefore stays put
 * while everything under it goes; `boxRaw` is what makes each press visible —
 * `boxText` is not, because its trim hides the middle press (see `boxRaw`).
 * A run of presses that leaves the SCREEN untouched is a box with nothing left
 * to clear (or one that refuses to), and is given up on rather than hammered —
 * and a box that refuses gets one Ctrl-C before the attempt is abandoned.
 */
async function emptyBox(pilot: TypingPilot, clearMs: number, text: string): Promise<void> {
  // A box TALLER than the pane is the one Ctrl-U cannot win: the keypress
  // clears a VISUAL row and that box is dozens of them — measured on a live
  // pane (2.1.326), 120 presses did not empty an eight-chunk ledger prelude,
  // while ONE Ctrl-C does. So the rescue kept for a box that will not clear is
  // also the only one that scales to a box this size, and it is tried FIRST
  // rather than after `MAX_CLEARS` presses have spent sixteen seconds of the
  // message's own path getting nowhere.
  if (boxScrolled(pilot.screen())) await hardClearIfLeftover(pilot, text, clearMs);
  let stuck = 0;
  for (let press = 0; press < MAX_CLEARS && stuck < 2; press++) {
    const shown = boxRaw(pilot.screen());
    if (shown.trim() === "") return;
    pilot.clearInput();
    // Two presses that moved nothing: there is nothing left to clear. That is
    // also the resting state of a FRESH session, whose box shows an example
    // (`❯ Try "create a util logging.py that…"`) that Ctrl-U leaves exactly
    // as it is — verified on 2.1.301, where it neither clears nor rotates. So
    // the first prompt of a session pays two harmless presses, and every
    // later one pays nothing: an empty box is returned on the first read.
    if (await waitForBoxChange(pilot, shown, Math.min(clearMs, CLEAR_STEP_MS))) stuck = 0;
    else stuck++;
  }
  await hardClearIfLeftover(pilot, text, clearMs);
}

/**
 * Did what the box held before the paste survive it?
 *
 * Compares the FIRST line only, and a bounded slice of it: a long prompt makes
 * the box wrap and scroll, so the rest of `before` may no longer be on screen
 * even though nothing was replaced.
 *
 * The cost of this reading is one wasted attempt when you send the very same
 * message twice in a row ("ok", "oui") — the suggestion ghost then carries your
 * own words, so the paste looks like it joined them. The box is cleared, the
 * retry pastes into an empty one, and the message goes out. That beats the
 * alternative, which charges every single message a Ctrl-U and a 400 ms wait
 * to find out what is in a box that is almost always only a ghost.
 */
function survives(before: string, now: string): boolean {
  const head = before.split("\n")[0].trim().slice(0, 40);
  return head.length > 0 && now.includes(head);
}

export async function typeIntoBox(
  pilot: TypingPilot,
  text: string,
  { attempts = 6, appearMs = 2_000, settleMs = 400, clearMs = 1_000, prelude }: TypeOptions = {},
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    // A box the pane cannot hold is provably text, not furniture
    // (`boxScrolled`), and `survives` cannot be the one to catch it: it
    // compares the box's first VISIBLE line, which a box that tall has
    // scrolled off the top — so the leftover of a failed attempt reads as an
    // empty box. Measured on a live pane: pasting a prelude onto an
    // eight-chunk leftover reported "landed" and sent the message with the junk
    // glued above it (113 hidden rows where a clean box gives 50). Costs
    // nothing on the normal path, where a box at rest is one line.
    if (boxScrolled(pilot.screen())) await emptyBox(pilot, clearMs, text);

    // "Landed" means the box DIFFERS from what it showed just before, not that
    // it is non-empty: an empty box is not always blank. Before the first prompt
    // of a session, Claude Code (seen on 2.1.285) fills it with an example —
    // `❯ Try "refactor <filepath>"` — so "non-empty" was true before anything
    // was pasted, and a paste the TUI dropped was followed by Enter on a box
    // holding nothing. Comparing with the state read just before stays
    // content-agnostic (a collapsed "[Pasted text +N lines]" differs from it as
    // well as the text would) and needs no list of hint strings, which would rot
    // with the next release. Re-read on every attempt, after a recovery has run.
    const before = boxText(pilot.screen());
    // N+1 pastes, and the LAST must be the message. Claude Code decides whether
    // a paste stays inline when it is the CURRENT one and leaves every earlier
    // one as it then became, so pasting separately is what puts the injected
    // context inside the `<pasted_content>` wrapper and leaves the user's words
    // outside it. The threshold (800 chars, 2 newlines) is applied PER PASTE,
    // which is why the prelude may be a LIST: measured on a live agent, eight
    // chunks and a message carried 1272 characters over nine lines with nothing
    // wrapped at all — a ceiling a single paste cannot reach by any formatting.
    // Waiting for each to land is load-bearing: fired back to back they reach
    // the pane as ONE paste event, which is exactly the single blob this exists
    // to stop being.
    for (const chunk of prelude ? (Array.isArray(prelude) ? prelude : [prelude]) : []) {
      if (!chunk) continue;
      const seen = boxText(pilot.screen());
      pilot.paste(chunk);
      try {
        await pilot.waitFor((s) => boxText(s) !== seen, { timeoutMs: appearMs });
      } catch {
        // A chunk never showed. Fall through and paste the rest anyway: losing
        // the context is survivable, losing the message is not.
      }
    }
    const afterPrelude = boxText(pilot.screen());
    pilot.paste(text);
    try {
      // With no prelude the middle term is the same check as before, unchanged.
      await pilot.waitFor((s) => {
        const now = boxText(s);
        return now !== "" && now !== before && now !== afterPrelude;
      }, { timeoutMs: appearMs });
    } catch {
      await delay(settleMs); // let a paste that is still in flight land
      await emptyBox(pilot, clearMs, text);
      continue;
    }
    // It is in the box. On its own, or on top of what was already there?
    //
    // A box that reads non-empty is usually a GHOST: Claude Code offers the
    // previous message as a greyed-out suggestion, and any paste wipes it out
    // (verified on 2.1.301 — typing replaces it, while Ctrl-U, Ctrl-K and
    // Escape all leave it exactly where it is, and backspacing to empty brings
    // it back). After an interrupt, though, the box holds the real prompt the
    // TUI put back, and pasting there submits two messages glued into one.
    // A plain screen capture renders the two identically, so this does not
    // guess: it pastes, then asks whether what was there is still there.
    if (!survives(before, boxText(pilot.screen()))) return true;
    // It joined the leftovers. Throw the attempt away — no settle delay, the
    // paste has demonstrably landed — and start again on an empty box.
    await emptyBox(pilot, clearMs, text);
  }
  return false;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** What `typeFreeText` needs: `moveToOption`'s slice, plus typing. */
export interface FreeTextPilot extends DialogPilot {
  write(text: string): void;
}

/** One line of free text as the TUI's field takes it: no newline (Enter
 *  would submit mid-answer), runs of whitespace folded. */
export function freeTextLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Does option `n`'s label on this screen show the typed answer? Compared on a
 *  prefix, because a long answer wraps or is cut at the screen's edge. */
export function freeTextShows(screen: string, n: number, text: string, parse: (s: string) => { options: { n: number; label: string }[] } | null): boolean {
  const probe = text.slice(0, 16);
  const opt = parse(screen)?.options.find((o) => o.n === n);
  return !!opt && opt.label.startsWith(probe);
}

/**
 * Types an answer into a dialog's "Type something" option — and PROVES it
 * landed before anyone presses Enter.
 *
 * The old sequence was blind: the option's digit, a fixed 700ms, a bracketed
 * paste, 400ms, Enter. Measured against a real CLI (2.1.337), the paste
 * sometimes never reached the field: the cursor sat on the option, the field
 * stayed empty, and the Enter that followed confirmed nothing. The dialog
 * stayed exactly as it was, so nothing was re-published either — the web card
 * sat disabled after "Send" with no word. Arrow navigation (waited on) and
 * plain typing are what the CLI reliably takes, and the screen is checked
 * before returning, so the caller can tell the person instead of guessing.
 */
export async function typeFreeText(
  pilot: FreeTextPilot,
  n: number,
  text: string,
  parse: (s: string) => { options: { n: number; label: string }[] } | null,
): Promise<"typed" | "no-cursor" | "not-typed"> {
  const line = freeTextLine(text);
  if (!(await moveToOption(pilot, n))) {
    // Older dialogs select by digit; give it one chance, and check it.
    pilot.write(String(n));
    try {
      await pilot.waitFor((s) => selectedOptionN(s) === n, { timeoutMs: 2000 });
    } catch {
      return "no-cursor";
    }
  }
  pilot.write(line);
  try {
    await pilot.waitFor((s) => freeTextShows(s, n, line, parse), { timeoutMs: 4000 });
  } catch {
    return "not-typed";
  }
  return "typed";
}
