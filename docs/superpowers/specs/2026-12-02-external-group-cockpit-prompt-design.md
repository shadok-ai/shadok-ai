# External groups: an option to leave the cockpit prompt out

Design, 2026-12-02, from a cockpit conversation with the operator. Status:
**built in the same change.** Points the operator settled are marked
**[OPERATOR]**; a call made here that the operator did not make is **[CALL]**;
points left for later are **[LATER]**.

## Intent

**[OPERATOR]** "For external groups, I would like an option so that the shadok
preprompt is not sent."

Every agent is spawned with the cockpit's own prompt (`context/pilot-prompt.md`).
It describes a human piloting from a browser or Telegram, sibling agents to
delegate to, worktree discipline, how to ask the human to run a command. An
external group's agent answers a stranger on WhatsApp, Telegram or a website
widget: most of that text is not its situation, it costs context on every
conversation, and an operator who writes a precise role for a door does not
want a second voice beside it.

## Decisions

1. **Per external group, off by default [CALL].** A checkbox in the group's
   settings. Not per door and not per profile: the group is where the first-run
   script and the widgets already live, and one profile can serve a door and
   an ordinary agent at once.
2. **External groups only [OPERATOR].** Elsewhere the agent works for the
   people of the cockpit, and that prompt is how it knows the cockpit exists.
3. **"The shadok preprompt" is the pilot prompt AND the ledger reflex [CALL].**
   Both are shadok's own generic instructions. What stays: the profile's role,
   the instance context (the operator's own words about the instance) and the
   note naming the injected variables (a fact the agent needs to use them).
4. **The message header stays [CALL].** `⟦platform · time · who⟧` and a
   widget's website context are prepended to each message whatever the option:
   they are data about the message. With the prompt off, nothing explains them
   but the role — the panel and the README say so.
5. **Every agent of the group [CALL]**, a member's own included: that is how
   the setting is tried without a phone.
6. **From the next spawn [CALL].** A running process cannot lose a system
   prompt. The option is part of the preprompt snapshot, so a running agent is
   marked for a reload rather than silently differing — and auto-reload, on by
   default, applies it once that agent is idle. A conversation in progress is
   therefore switched too, at a quiet moment, with its history kept.
7. **Admin, browser-only, and inside the group wall [CALL].** It changes what
   every stranger's agent is told; an admin who cannot see the group gets the
   same 404 as for a group that does not exist.

## Where it lives

- `src/groups.ts` — `cockpitPrompt?: false` on `Group`, `cockpitPromptOff`,
  `cockpitPromptWriteFlow`; pure.
- `src/server.ts` — `cockpitPromptsFor` (spawn and snapshot),
  `GET`/`PUT /groups/cockpit-prompt`.
- `public/index.html` — `renderGroupPrompt`, in the external group's settings.

## Left for later [LATER]

- A short door-only prompt shadok would send instead (what the header means,
  how to hand over a file), for an operator who wants neither the full text
  nor to rewrite those two points in every role.
- The same switch for the instance context.
