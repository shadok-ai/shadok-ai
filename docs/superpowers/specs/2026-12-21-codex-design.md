# Opt-in Codex agents

A self-hosted operator wants to run a Codex coding agent next to Claude Code
agents, keep its thread across reloads, and read and interrupt it from the
same chat. The operator owns both environments and trusts the people who
can drive the cockpit. This first version targets mono-tenant tmux installs.

## Boundaries

* A new agent can select `engine: "codex"` explicitly. The channel registry
  owns that decision for every resume. Existing profiles, including one
  named "Codex", keep their meaning. No environment setting changes the
  default engine.
* The cockpit needs only the path to a private Unix socket. A separate
  worker owns Codex login, configuration and the channel-to-thread mapping.
  It accepts a turn in an operator-approved workspace and an interrupt.
  It exposes no general app-server RPC or account endpoint.
* The tmux pane survives a cockpit restart. It records visible messages and
  short tool receipts in a separate transcript tree for the existing tail
  and replay readers. Prompts stay out of terminal input and command lines.
* The worker starts one stdio app-server per active turn, resumes the exact
  thread and closes the child when the turn ends. It requests workspace
  writes with network access off and refuses interactive approvals.
* The initial scope excludes Claude profiles, vault injection, agent
  credentials, the shared ledger, raw command mode, Claude quota controls,
  multi-tenant deployments and guest agents. A missing worker must fail
  closed. A new chat is the way to change engines.

## Acceptance

Check the classic path with the feature off, a profile called Codex, an
attempted engine switch via registry writes and resume, forbidden callers,
a multi-turn conversation, restart and history replay, cancellation, a
worker disconnect and invalid or out-of-root requests. Exercise the
browser against an isolated server as well as running the Node suite.
