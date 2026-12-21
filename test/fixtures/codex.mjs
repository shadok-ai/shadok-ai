#!/usr/bin/env node
// Offline app-server. The worker tests can exercise the entire stdio exchange
// without a Codex installation, user account, network or real project files.
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const send = msg => console.log(JSON.stringify(msg));
const home = process.env.CODEX_HOME;
const turnId = randomUUID();
let threadId;

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  fs.appendFileSync(path.join(home, "requests"), line + "\n");
  const reply = result => send({ id, result });
  const notify = (method, data) => send({ method, params: { threadId, turnId, ...data } });
  const complete = status => notify("turn/completed", { turn: { id: turnId, status } });
  switch (method) {
    case "initialize":
      if (process.env.SHADOK_SESSION_KEY || process.env.ANTHROPIC_API_KEY) process.exit(1);
      reply({});
      break;
    case "account/read":
      reply({ account: fs.existsSync(path.join(home, "signed-out")) ? null : { type: "chatgpt" } });
      break;
    case "thread/start":
    case "thread/resume":
      threadId = params.threadId || randomUUID();
      reply({ thread: { id: threadId }, model: "fixture-model" });
      break;
    case "turn/start": {
      reply({ turn: { id: turnId } });
      notify("turn/started", { turn: { id: turnId } });
      const text = params.input[0].text;
      if (text.endsWith("disconnect")) process.exit(1);
      if (text.endsWith("fail")) { complete("failed"); break; }
      if (text.endsWith("hold")) {
        notify("item/completed", { item: { type: "agentMessage", text: "waiting" } });
        break;
      }
      send({ id: 21, method: "item/commandExecution/requestApproval", params: {} });
      notify("item/completed", { item: { type: "commandExecution", status: "completed", aggregatedOutput: "private-output" } });
      notify("item/completed", { threadId: "unrelated", item: { type: "agentMessage", text: "wrong-thread" } });
      notify("item/completed", { item: { type: "agentMessage", text: "Received " + text.split("\n").pop() } });
      break;
    }
    case "turn/interrupt":
      reply({});
      complete("interrupted");
      break;
    default:
      if (id === 21) complete(result?.decision === "decline" ? "completed" : "failed");
  }
}
