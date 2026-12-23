# Signed webhooks: instructions from a trusted source

## Need

A relay server wakes agents by webhook and needs different instructions per
event. Today instructions can only live in the webhook's stored prompt, and
everything in a call is untrusted (the right default, which stays).

## Design

- An admin, in a browser, creates a **trusted source**: name, generated key
  shown once, stored encrypted; two keys during a rotation; disable; a list of
  allowed groups, empty by default. Agents can neither create one nor read a key.
- A webhook may name a source at creation (`trustedSource`). The name cannot be
  changed afterwards. Unknown, disabled or not allowed to the agent's group:
  clear error, nothing created.
- A call to it is signed: `X-Shadok-Timestamp`, `X-Shadok-Delivery`,
  `X-Shadok-Signature: v1=HMAC-SHA256(key, "v1:<ts>:<delivery>:<hook id>:<raw body>")`,
  on top of the bearer token. Body: `{ instructions, data? }`.
- `instructions` is presented as something to follow, `data` fenced as
  untrusted. A signature proves who sends, not that what is relayed is safe.
- Refusals: 401 signature/timestamp, 403 source, 400 body, 413 instructions over
  8000 characters. Never a fallback to the unsigned path. A repeated delivery id
  answers 202 and runs nothing.

## Choices made

- The first line of the turn stays `⚡ [webhook] "<name>" was called.`.
- Delivery ids are remembered 24 h on disk, per webhook, only once accepted (a
  429 can be retried with the same id).
- Queued signed calls are re-checked before delivery.
- Control characters are stripped from `instructions`: they are typed into a
  terminal.

## Out of scope

Raising the per-agent webhook cap; per-event prompt templates in shadok.
