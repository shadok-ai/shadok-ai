// The pane owns the turn so a cockpit restart does not interrupt the worker.
// Only a fixed status screen goes to tmux. Chat content lives in the tail.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createServer, createConnection, type Socket } from "node:net";
import { sessionFilePath } from "../tail.js";
import { codexBinding, codexHome, controlSocket } from "./pilot.js";
import { privateSocket, readMessages, type CodexEvent } from "./protocol.js";

process.umask(0o077);
const id = process.argv[2];
const endpoint = controlSocket(id);
const cwd = process.cwd();
const transcript = sessionFilePath(cwd, id, codexHome);
const binding = codexBinding(id);
fs.mkdirSync(path.dirname(transcript), { recursive: true });
let current: Socket | null = null;
let model = "Codex";

function record(role: "user" | "assistant", content: string | unknown[]) {
  const uuid = randomUUID();
  const message = { role, content, ...(role === "assistant" ? { model, id: uuid } : {}) };
  fs.appendFileSync(transcript, JSON.stringify({
    uuid, sessionId: id, cwd, timestamp: new Date().toISOString(), type: role, message,
  }) + "\n", { mode: 0o600 });
}
function answer(text: string) {
  record("assistant", [{ type: "text", text }]);
}
function paint() {
  const status = current ? "Working (esc to interrupt)" : "❯ Ready · Use the Shadok chat";
  process.stdout.write("\x1b[2J\x1b[HCodex\r\n" + status + "\r\n");
}
function stop() {
  current?.destroy();
  server.close();
  process.exit(0);
}

function startTurn(worker: string, text: string) {
  record("user", text);
  const socket = createConnection(worker);
  current = socket;
  paint();
  let completed = false;
  socket.on("error", () => socket.destroy());
  // Queue the turn before a fast Escape can enqueue an interrupt.
  socket.write(JSON.stringify({ id, cwd, text, resume: fs.existsSync(binding) }) + "\n");
  readMessages(socket, (event: CodexEvent) => {
    if (completed) return;
    switch (event.type) {
      case "model":
        model = event.model;
        // A missing worker volume must never silently start a fresh thread.
        fs.writeFileSync(binding, "");
        break;
      case "text":
        answer(event.text);
        break;
      case "tool": {
        const tool = randomUUID();
        record("assistant", [{ type: "tool_use", id: tool, name: "Codex · " + event.name, input: {} }]);
        record("user", [{ type: "tool_result", tool_use_id: tool, content: event.status, is_error: event.status === "failed" }]);
        break;
      }
      case "done":
        if (event.cancelled) answer("Codex · Interrupted.");
        else if (event.error) answer("Codex · " + event.error);
        completed = true;
        socket.end();
    }
  });
  socket.once("close", () => {
    if (!completed) answer("Codex · Worker disconnected. Check the agent before retrying.");
    current = null;
    paint();
  });
}

if (privateSocket(endpoint)) fs.unlinkSync(endpoint);
const server = createServer(client => {
  client.setTimeout(8000, () => client.destroy());
  client.on("error", () => client.destroy());
  readMessages(client, ({ text, worker }) => {
    if (client.writableEnded) return;
    if (text === "/exit") { client.end("ok", stop); return; }
    if (current || typeof text !== "string" || !text.trim() || !privateSocket(worker)) {
      client.end("refused");
      return;
    }
    startTurn(worker, text);
    client.end("ok");
  });
});
server.listen(endpoint, paint);
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.on("data", data => {
  if (current?.writable && /[\x1b\x03]/.test(data.toString()))
    current.write('{"type":"interrupt"}\n');
});
process.stdout.on("resize", paint);
for (const signal of ["SIGHUP", "SIGTERM", "SIGINT"] as const) process.on(signal, stop);
