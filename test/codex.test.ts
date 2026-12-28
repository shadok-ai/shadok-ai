import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mergeChannels, type Channel } from "../src/channels.js";
import { codexRefusal, codexWorker } from "../src/codex/pilot.js";
import { privateSocket, type CodexEvent } from "../src/codex/protocol.js";
import { loadHistory, transcriptFilePath } from "../src/extract.js";

test("the server owns the engine, including a new row and a Claude profile named Codex", () => {
  const ordinary: Channel = { sessionId: randomUUID(), cwd: "/p", profile: "Codex" };
  const codex: Channel = { sessionId: randomUUID(), cwd: "/p", engine: "codex" };
  const merged = mergeChannels([ordinary, codex], [
    { ...ordinary, engine: "codex" },
    { sessionId: codex.sessionId, cwd: "/p" },
    { ...codex, sessionId: randomUUID() },
  ], new Set());
  assert.deepEqual(merged.map(c => c.engine), [undefined, "codex", undefined]);
  assert.equal(merged[0].profile, "Codex");
});

test("Codex needs an explicit new session or a matching registry row and fails closed on resume", () => {
  const start = { requested: "codex", resumed: false, continuing: false, enabled: true, allowed: true, guest: false };
  const resume = { ...start, requested: undefined, stored: "codex" as const, resumed: true };
  assert.equal(codexRefusal(start), null);
  assert.equal(codexRefusal(resume), null);
  assert.equal(codexRefusal({ ...resume, requested: "codex" }), null);
  assert.equal(codexRefusal({ ...start, requested: undefined, enabled: false, allowed: false }), null);
  for (const change of [{ allowed: false }, { guest: true }, { enabled: false }, { continuing: true }, { requested: "unknown" }]) {
    assert.ok(codexRefusal({ ...start, ...change }));
    assert.ok(codexRefusal({ ...resume, ...change }));
  }
  assert.ok(codexRefusal({ ...start, resumed: true }));
});

async function until(ready: () => boolean): Promise<void> {
  const limit = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > limit) assert.fail("Timed out waiting for the Codex fixture");
    await delay(25);
  }
}

async function exchange(socket: string, value: object): Promise<string> {
  const client = net.createConnection(socket);
  client.setTimeout(10_000, () => client.destroy(new Error("Codex test timed out")));
  try {
    client.write(JSON.stringify(value) + "\n");
    let out = "";
    client.setEncoding("utf8");
    for await (const chunk of client) out += chunk;
    return out;
  } finally {
    client.destroy();
  }
}

test("a private worker and a pane serve real socket traffic using an offline stdio fixture", { skip: process.platform === "win32" }, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-cdx-"));
  const cwd = path.join(home, "project");
  const bin = path.join(home, "bin");
  const socket = path.join(home, "worker.sock");
  const cli = path.join(home, "account");
  const children: ChildProcess[] = [];
  const id = randomUUID();
  const turn = async (text: string, extra = {}) => {
    const raw = await exchange(socket, { id, cwd, text, ...extra });
    return raw.trim().split("\n").map(line => JSON.parse(line) as CodexEvent);
  };
  const requests = () => fs.readFileSync(path.join(cli, "requests"), "utf8").trim().split("\n").map(line => JSON.parse(line));
  const launch = (file: string, ...args: string[]) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), path.resolve("src/codex", file), ...args], {
      cwd, env: { HOME: home, CODEX_HOME: cli, PATH: bin, ANTHROPIC_API_KEY: "test", SHADOK_SESSION_KEY: "test" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    children.push(child);
    return child;
  };
  try {
    for (const dir of [cwd, bin, cli]) fs.mkdirSync(dir);
    // No fallback to a real CLI on the test runner.
    fs.symlinkSync(process.execPath, path.join(bin, "node"));
    fs.copyFileSync("test/fixtures/codex.mjs", path.join(bin, "codex.mjs"));
    fs.chmodSync(path.join(bin, "codex.mjs"), 0o700);
    fs.symlinkSync("codex.mjs", path.join(bin, "codex"));
    launch("worker.ts", socket, cwd);
    await until(() => privateSocket(socket));

    await t.test("only a private Unix socket on a mono-tenant tmux deployment enables Codex", () => {
      assert.equal(codexWorker("mono-tenant", true, socket), socket);
      assert.equal(codexWorker("multi-tenant", true, socket), null);
      assert.equal(codexWorker("mono-tenant", false, socket), null);
      assert.equal(codexWorker("mono-tenant", true, ""), null);
      assert.equal(codexWorker("mono-tenant", true, path.join(bin, "codex.mjs")), null);
      const link = path.join(home, "socket-link");
      fs.symlinkSync(socket, link);
      assert.equal(codexWorker("mono-tenant", true, link), null);
      fs.chmodSync(socket, 0o666);
      assert.equal(codexWorker("mono-tenant", true, socket), null);
      fs.chmodSync(socket, 0o600);
    });

    await t.test("refuses bad ids, path traversal and symlinks before running the CLI", async () => {
      const link = path.join(cwd, "outside");
      fs.symlinkSync(home, link);
      for (const extra of [{ cwd: link }, { cwd: cwd + "/.." }, { id: "../bad" }, { cwd: "relative" }]) {
        assert.match(JSON.stringify(await turn("hello", extra)), /error/);
      }
      assert.equal(fs.existsSync(path.join(cli, "requests")), false);
    });

    await t.test("signed out, then start and resume on the same thread, without a privilege grant", async () => {
      const out = path.join(cli, "signed-out");
      fs.writeFileSync(out, "");
      assert.match(JSON.stringify(await turn("hello")), /codex login/);
      fs.unlinkSync(out);
      const events = await turn("hello");
      assert.deepEqual(events, [
        { type: "model", model: "fixture-model" },
        { type: "tool", name: "Shell", status: "completed" },
        { type: "text", text: "Received hello" },
        { type: "done", cancelled: false },
      ]);
      await turn("again", { resume: true });
      const log = requests();
      const start = log.find(m => m.method === "turn/start").params;
      assert.equal(log.find(m => m.method === "thread/resume").params.threadId, start.threadId);
      assert.equal(start.approvalPolicy, "never");
      assert.equal(start.sandboxPolicy.type, "workspaceWrite");
      assert.equal(start.sandboxPolicy.networkAccess, false);
      assert.equal(log.find(m => m.id === 21)?.result?.decision, "decline");
    });

    await t.test("interrupt targets the running turn and a concurrent request cannot steal it", async () => {
      const client = net.connect(socket);
      client.setTimeout(10_000, () => client.destroy());
      try {
        let out = "";
        client.on("data", data => { out += data; });
        client.write(JSON.stringify({ id, cwd, text: "hold" }) + "\n");
        await until(() => out.includes("waiting"));
        assert.match(JSON.stringify(await turn("second")), /already busy/);
        const closed = once(client, "close");
        client.write('{"type":"interrupt"}\n');
        await closed;
        assert.match(out, /"cancelled":true/);
        assert.ok(requests().some(m => m.method === "turn/interrupt"));
      } finally {
        client.destroy();
      }
    });

    await t.test("unexpected exits, failed turns and lost bindings are explicit", async () => {
      for (const text of ["disconnect", "fail"]) assert.match(JSON.stringify(await turn(text)), /error/);
      assert.match(JSON.stringify(await turn("again", { id: randomUUID(), resume: true })), /Missing or invalid/);
    });

    await t.test("the pane writes replayable messages outside Claude's projects and keeps tool output private", async () => {
      const root = path.join(home, ".shadok-ai", "codex");
      const pane = path.join(root, id + ".sock");
      let screen = "";
      launch("pane.ts", id).stdout!.on("data", data => { screen += data; });
      await until(() => privateSocket(pane));
      assert.equal(await exchange(pane, { worker: socket, text: "a short prompt" }), "ok");
      await until(() => loadHistory(cwd, id, root).some(t => t.text === "Received a short prompt"));
      assert.deepEqual(loadHistory(cwd, id, home), []);
      assert.doesNotMatch(screen, /short prompt/);
      assert.doesNotMatch(fs.readFileSync(transcriptFilePath(cwd, id, root), "utf8"), /private-output|wrong-thread/);
      assert.equal(await exchange(pane, { text: "/exit" }), "ok");
    });
  } finally {
    for (const child of children.reverse()) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const done = once(child, "exit");
      child.kill("SIGKILL");
      await done;
    }
    fs.rmSync(home, { recursive: true, force: true });
  }
});
