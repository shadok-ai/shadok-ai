import fs from "node:fs";
import path from "node:path";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import type { DeploymentMode } from "../capability.js";
import { SHADOK_DIR } from "../config.js";
import { TmuxPilot } from "../tmux.js";
import { privateSocket, UUID } from "./protocol.js";

// The existing tail and history readers take a home. Keep their Codex data
// out of Claude's projects, including its "continue latest" search.
export const codexHome = path.join(SHADOK_DIR, "codex");

export function controlSocket(id: string): string {
  if (!UUID.test(id)) throw new Error("Invalid Codex session id.");
  return path.join(codexHome, id + ".sock");
}

export function codexBinding(id: string): string {
  if (!UUID.test(id)) throw new Error("Invalid Codex session id.");
  return path.join(codexHome, id + ".bound");
}

// Full ids can be recovered without a registry row. Never let a Claude
// pilot adopt an orphaned Codex pane or recreate a bound id under Claude.
export function hasCodexState(id: string): boolean {
  return UUID.test(id) && (fs.existsSync(codexBinding(id)) || fs.existsSync(controlSocket(id)));
}

export function codexWorker(mode: DeploymentMode, tmux: boolean, file = process.env.SHADOK_CODEX_SOCKET): string | null {
  return mode === "mono-tenant" && tmux && privateSocket(file) ? file : null;
}

// A Codex channel is bound at creation. Reconnects may repeat the original
// start payload, but a client cannot use a resume to convert another agent.
export function codexRefusal(input: {
  requested: unknown; stored?: "codex"; resumed: boolean; continuing: boolean;
  enabled: boolean; allowed: boolean; guest: boolean;
}): string | null {
  const { requested, stored, resumed, continuing, enabled, allowed, guest } = input;
  if (requested === undefined && stored === undefined) return null;
  if (stored !== undefined && stored !== "codex") return "Unrecognized agent engine.";
  if ((requested !== undefined && requested !== "codex") || continuing || (resumed && !stored))
    return "Start a new agent to select an engine.";
  if (!allowed || guest) return "This connection cannot drive Codex.";
  if (!enabled) return "Codex requires a mono-tenant cockpit with tmux and a private worker socket.";
  return null;
}

export class CodexPilot extends TmuxPilot {
  private readonly endpoint: string;

  constructor(id: string, cwd: string, private readonly worker: string) {
    const entry = fileURLToPath(new URL("./pane.js", import.meta.url));
    super({ cwd, tmuxName: "sk-" + id, claudePath: process.execPath, args: [entry, id] });
    this.endpoint = controlSocket(id);
    fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
  }

  // Bypass terminal paste, input-box recovery and scrollback. Like a Claude
  // submit, the acknowledgement means "accepted", not "turn completed".
  override async submit(text: string): Promise<void> {
    if (!privateSocket(this.endpoint)) throw new Error("Codex pane is unavailable.");
    await new Promise<void>((resolve, reject) => {
      const client = createConnection(this.endpoint);
      let reply = "";
      client.setTimeout(8000, () => client.destroy(new Error("Codex pane timed out.")));
      client.once("connect", () => client.write(JSON.stringify({ text, worker: this.worker }) + "\n"));
      client.on("data", data => { reply += data; });
      client.once("error", reject);
      client.once("close", () => {
        if (reply === "ok") resolve();
        else reject(new Error("Codex is busy or unavailable."));
      });
    });
    this.wake();
  }
}
