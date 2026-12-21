import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startTurn } from "./app-server.js";
import { readMessages, UUID, type CodexEvent } from "./protocol.js";

// Run separately from the cockpit. Only the operator chooses workspace roots
// and the worker account. No HTTP, arbitrary RPC, model or config overrides.
process.umask(0o077);
const [socket, ...directories] = process.argv.slice(2);
if (!socket || !path.isAbsolute(socket) || !directories.length || directories.some(d => !path.isAbsolute(d)))
  throw new Error("Usage: node dist/codex/worker.js /path/to/worker.sock /workspace [other roots...]");
const roots = directories.map(d => fs.realpathSync(d));
if (roots.some(d => d === path.parse(d).root || !fs.statSync(d).isDirectory()))
  throw new Error("Specify a workspace directory below the filesystem root.");
const state = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "shadok-ai");
fs.mkdirSync(state, { recursive: true, mode: 0o700 });
const busy = new Set<string>();

function workspace(value: unknown): string | null {
  if (typeof value !== "string" || !path.isAbsolute(value)) return null;
  try {
    const cwd = fs.realpathSync(value);
    return roots.some(root => cwd === root || cwd.startsWith(root + path.sep)) && fs.statSync(cwd).isDirectory()
      ? cwd : null;
  } catch {
    return null;
  }
}

const server = net.createServer(client => {
  const controller = new AbortController();
  client.setTimeout(15_000, () => client.destroy());
  client.on("error", () => client.destroy());
  client.once("close", () => controller.abort());
  let channel: string | undefined;
  function emit(event: CodexEvent) {
    if (!client.destroyed && !client.writableEnded) client.write(JSON.stringify(event) + "\n");
    if (event.type === "done") {
      if (channel) busy.delete(channel);
      client.end();
    }
  }
  function refuse(error: string) { emit({ type: "done", error }); }

  readMessages(client, message => {
    if (client.writableEnded) return;
    if (channel) {
      if (message?.type === "interrupt") controller.abort();
      return;
    }
    const { id, text, cwd, resume } = message;
    if (typeof id !== "string" || !UUID.test(id) || typeof text !== "string" || !text.trim())
      return refuse("Invalid Codex turn.");
    if (busy.has(id)) return refuse("This Codex thread is already busy.");
    const dir = workspace(cwd);
    if (!dir) return refuse("The worker cannot open this workspace. Check the shared paths and allowed roots.");
    const file = path.join(state, id);
    try {
      const threadId = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
      if ((threadId !== undefined || resume) && (!threadId || !UUID.test(threadId)))
        return refuse("Missing or invalid Codex thread. Restore the worker state or create a new agent.");
      client.setTimeout(0);
      channel = id;
      busy.add(id);
      startTurn({
        cwd: dir, text, threadId, emit,
        saveThread: value => fs.writeFileSync(file, value, { mode: 0o600, flag: "wx" }),
      }, controller.signal);
    } catch {
      refuse("Cannot open the Codex thread. Check the worker's saved sessions.");
    }
  });
});
server.maxConnections = 16;
server.listen(socket, () => console.log("Codex worker ready"));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close());
}
