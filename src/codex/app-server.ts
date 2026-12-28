import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { CodexEvent } from "./protocol.js";
import { UUID } from "./protocol.js";

type Turn = {
  cwd: string;
  text: string;
  threadId?: string;
  saveThread: (id: string) => void;
  emit: (event: CodexEvent) => void;
};

const signIn = "Sign in with codex login in the worker environment.";
const failed = "Codex could not finish this turn. Check the worker and its login.";

// One stdio client per turn. Fixed RPC ids are unique within this process.
// Only this module sees raw responses, including account data and command output.
export function startTurn(turn: Turn, signal: AbortSignal): void {
  const child = spawn("codex", ["app-server", "--stdio"], {
    cwd: turn.cwd,
    stdio: ["pipe", "pipe", "ignore"],
    env: { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME, PATH: process.env.PATH, LANG: "C.UTF-8" },
  });
  let threadId: string | undefined;
  let turnId: string | undefined;
  let ended = false;
  const startup = setTimeout(() => finish("Codex did not start in time."), 90_000);
  const deadline = setTimeout(() => finish("Codex turn timed out."), 2 * 60 * 60_000);
  let grace: NodeJS.Timeout | undefined;

  function finish(error?: string, cancelled = false) {
    if (ended) return;
    ended = true;
    clearTimeout(startup);
    clearTimeout(deadline);
    clearTimeout(grace);
    signal.removeEventListener("abort", interrupt);
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
      kill.unref();
      child.once("exit", () => clearTimeout(kill));
    }
    turn.emit({ type: "done", error, cancelled: cancelled || signal.aborted });
  }
  function send(message: object) {
    if (!ended) child.stdin.write(JSON.stringify(message) + "\n");
  }
  function interrupt() {
    if (!threadId) return finish(undefined, true);
    // The request may already be running while turn/start is in flight.
    // Once we have its id we can ask Codex to cancel the right turn.
    grace ??= setTimeout(() => finish(undefined, true), 10_000);
    if (turnId) send({ id: "stop", method: "turn/interrupt", params: { threadId, turnId } });
  }

  function receive({ id, method, params, result, error }: any) {
    if (ended) return;
    if (id != null && method) {
      // No UI for approval requests. Never silently grant a capability.
      if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval")
        send({ id, result: { decision: "decline" } });
      else send({ id, error: { code: -32601, message: "Unsupported request" } });
      return;
    }
    if (error) {
      if (id === "thread" && turn.threadId) return finish("Codex could not resume this thread. Check the worker's saved sessions.");
      return finish(id === "account" ? signIn : failed);
    }
    switch (id) {
      case "init":
        send({ method: "initialized", params: {} });
        return send({ id: "account", method: "account/read", params: {} });
      case "account":
        if (!result.account) return finish(signIn);
        return send({
          id: "thread", method: turn.threadId ? "thread/resume" : "thread/start",
          params: {
            cwd: turn.cwd, sandbox: "workspace-write", approvalPolicy: "never",
            ...(turn.threadId ? { threadId: turn.threadId, excludeTurns: true } : {}),
          },
        });
      case "thread": {
        const value = result.thread.id;
        if (typeof value !== "string" || !UUID.test(value) || (turn.threadId && value !== turn.threadId))
          return finish("Unexpected Codex thread.");
        threadId = value;
        if (!turn.threadId) turn.saveThread(value);
        turn.emit({ type: "model", model: result.model });
        return send({
          id: "turn", method: "turn/start",
          params: {
            threadId, cwd: turn.cwd, approvalPolicy: "never",
            sandboxPolicy: {
              type: "workspaceWrite", writableRoots: [], networkAccess: false,
              excludeTmpdirEnvVar: true, excludeSlashTmp: true,
            },
            input: [{ type: "text", text: turn.text, text_elements: [] }],
          },
        });
      }
      case "turn":
        if (!turnId) {
          turnId = result.turn.id;
          if (signal.aborted) interrupt();
        }
        clearTimeout(startup);
        return;
    }
    if (!threadId || params?.threadId !== threadId) return;
    if (method === "turn/started" && !turnId) {
      turnId = params.turn.id;
      if (signal.aborted) interrupt();
    }
    if (!turnId) return;
    if (method === "turn/completed" && params.turn.id === turnId) {
      const status = params.turn.status;
      return finish(status === "failed" ? failed : undefined, status === "interrupted");
    }
    if (method !== "item/completed" || params.turnId !== turnId) return;
    const item = params.item;
    if (item.type === "agentMessage" && item.text?.trim()) turn.emit({ type: "text", text: item.text });
    if (item.type === "commandExecution" || item.type === "fileChange") {
      const name = item.type === "commandExecution" ? "Shell" : "Files";
      turn.emit({ type: "tool", name, status: item.status });
    }
  }

  signal.addEventListener("abort", interrupt, { once: true });
  child.once("error", () => finish("Cannot start codex. Check the worker's PATH."));
  child.stdin.on("error", () => finish(failed));
  child.once("close", () => finish(failed));
  const output = createInterface({ input: child.stdout });
  output.on("error", () => finish(failed));
  output.on("line", (line) => {
    try { receive(JSON.parse(line)); } catch { finish(failed); }
  });
  send({ id: "init", method: "initialize", params: { clientInfo: { name: "shadok_ai", version: "1.0.0" } } });
}
