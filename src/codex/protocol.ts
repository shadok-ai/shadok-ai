import fs from "node:fs";
import path from "node:path";
import type { Socket } from "node:net";

export const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// The only messages that cross from the Codex account to the cockpit.
export type CodexEvent =
  | { type: "model"; model: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; status: string }
  | { type: "done"; error?: string; cancelled?: boolean };

export function privateSocket(file: string | undefined): file is string {
  if (!file || !path.isAbsolute(file)) return false;
  try {
    const st = fs.lstatSync(file);
    return st.isSocket() && st.uid === process.getuid?.() && !(st.mode & 0o077);
  } catch {
    return false;
  }
}

// Bound an unfinished line too. A single write can contain several messages
// and a multibyte character can straddle two reads.
export function readMessages(socket: Socket, receive: (message: any) => void): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    while (!socket.destroyed) {
      const end = buffer.indexOf("\n");
      if ((end < 0 ? buffer.length : end) > 2_000_000) return void socket.destroy();
      if (end < 0) break;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        receive(JSON.parse(line));
      } catch {
        socket.destroy();
      }
    }
  });
}
