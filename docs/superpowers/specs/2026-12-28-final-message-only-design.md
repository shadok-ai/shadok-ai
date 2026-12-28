# Final message only — an external group's doors send each turn's answer, not its working notes

## Problem

On a guest door (WhatsApp, the web widget) every text block an agent writes
during a turn reaches the person as it is written. A short note written before
a command ("Service available and linked: read the skill.") arrives before the
answer, technical and often in the wrong language.

Measured on 164 turns played by real agents against fictional people: 7 turns
had text before a command, 0 of those texts were useful to the person, and 0
turns ended without a message after their last command. The prompt already
forbade the notes in two places; reinforcing it left them in about one
conversation in eight where they could occur. The filter belongs on the way out.

## Decision

A per-group setting on EXTERNAL groups, **Send only the final message of each
turn** (`Group.finalOnly`, off by default):

1. The person gets only the text written after the turn's last tool call — all
   of it, in order.
2. No text after the last tool call → the turn's last text block, so an answer
   is never lost.
3. The final word is `NOTHING TO SHOW` → nothing, the fallback included.
4. Off → unchanged behaviour.

Cases kept:

- A structured question (`AskUserQuestion`) goes at once, and the text held
  since the last command goes just before it — it is the question's context.
- Files go as they are handed over.
- A turn woken by a webhook or a schedule follows the same rule.
- An interrupted turn (the person wrote again, or an interrupt from the
  cockpit) or a failed one sends none of its held text; a failure says the
  bridge's usual error line. A working note must never stand in for an answer.
- Typing (WhatsApp) and the widget's working state last until the final message.

## Mechanism

`src/final-only.ts` is a pure per-turn buffer used by `src/wa-bridge.ts` and
`src/widget-bridge.ts`. Two server frames were added because the bridges could
not tell the cases apart otherwise: `stream-silent` (the tail dropped the
sentinel) and `interrupted: true` on `turn-done`. After `turn-done` a bridge
waits 1 s before sending, for a last block still travelling from the tail.

## Not in this change

Marking, in the cockpit, the blocks that were not sent. The server log counts
them per turn; a visual marker would need the cockpit to replay the same rule
over the transcript, and is left for a follow-up.
