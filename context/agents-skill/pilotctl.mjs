#!/usr/bin/env node
// pilotctl — thin client for the shadok-ai web server. One-shot commands,
// JSON on stdout. See ./SKILL.md.
import { execFileSync, spawn as spawnChild } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// The WebSocket implementation, chosen at load: Node's BUILT-IN global first,
// the `ws` package only as a fallback.
//
// Why the built-in first: seeded into ~/.claude/skills so any agent can pilot,
// this file has no node_modules to resolve `ws` from, and the bare import broke
// every agent piloting outside the repo with ERR_MODULE_NOT_FOUND.
//
// Why `ws` is still needed: the global WebSocket is only unflagged from Node 22.
// This project supports Node >= 20 (README, and ci.yml runs the suite on 20),
// where `globalThis.WebSocket` is undefined — dropping the package outright
// traded a failure that hit agents outside the repo for one that hits EVERY
// Node 20 user, in-repo included. The `.catch` keeps the absent-package case
// (seeded copy) from throwing at import time, so the pure helpers this module
// exports stay usable; `makeWS` reports it instead, when someone actually
// connects.
const WS = globalThis.WebSocket ?? (await import("ws").catch(() => null))?.default;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Only used to auto-start a server when none is reachable (a dev running pilotctl
// inside the repo). When this skill is seeded into ~/.claude/skills so ANY agent
// can pilot, REPO_ROOT is meaningless — ensureServer guards on it below.
export const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");

export const port = () => Number(process.env.SHADOK_PORT ?? 3789);

// A REMOTE peer to target for this command, set from `--peer <alias>` (or
// `--peer-url`/`--peer-token`). When set, every call goes to the peer's URL and
// authenticates with `x-shadok-peer` instead of the local session key — an agent
// on THIS instance driving an agent on ANOTHER. Null = the local server, as ever.
let PEER = null; // { url, token }
export function setPeer(p) { PEER = p; }

export const httpBase = () => (PEER ? PEER.url : `http://localhost:${port()}`);
export const wsUrl = () =>
  PEER ? PEER.url.replace(/^http/, "ws") + "/ws" : `ws://localhost:${port()}/ws`;

// The per-instance outbound-peers file the server hands us as SHADOK_PEERS_FILE
// (a plain agent's cwd is a worktree, so it cannot derive its launch dir). A
// hand-run pilotctl with no such env falls back to a machine-global file.
export const peersFile = () =>
  (process.env.SHADOK_PEERS_FILE || "").trim() ||
  path.join(os.homedir(), ".shadok-ai", "peers-out.json");
export function loadPeersOut() {
  try {
    const j = JSON.parse(fs.readFileSync(peersFile(), "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}
export function savePeersOut(map) {
  fs.mkdirSync(path.dirname(peersFile()), { recursive: true });
  const tmp = peersFile() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, peersFile());
}
/** Pure: the {url, token} for an alias, or null. Trailing slashes trimmed so
 *  `${url}/ws` and `${url}/diff` never double up. */
export function resolvePeer(peersOut, alias) {
  const p = peersOut && peersOut[alias];
  if (!p || typeof p.url !== "string" || typeof p.token !== "string" || !p.url || !p.token) return null;
  return { url: p.url.replace(/\/+$/, ""), token: p.token };
}
// An agent authenticates with its own session key (SHADOK_SESSION_KEY) — its
// ONLY credential: the server no longer hands agents a cookie or the cockpit
// password. The key is derived from the session id, verifies for as long as the
// agent runs, and makes the caller THIS AGENT (its own group's agents, never an
// admin). A human running pilotctl by hand has no key; on a password-protected
// cockpit they can export SHADOK_AUTH (their own `sk_auth=…` cookie) instead.
export const authHeaders = () =>
  PEER
    ? // Targeting a remote peer: the ONLY credential it accepts is the peer token.
      // Never leak the local cookie/session key to another instance.
      { "x-shadok-peer": PEER.token }
    : {
        ...(process.env.SHADOK_AUTH ? { cookie: process.env.SHADOK_AUTH } : {}),
        ...(process.env.SHADOK_SESSION_KEY
          ? { "x-shadok-session-key": process.env.SHADOK_SESSION_KEY }
          : {}),
      };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The built-in WebSocket is WHATWG (addEventListener + event.data); the rest of
// this file uses the `ws` package's EventEmitter surface. Bridge them: `.on` /
// `.once`, handing a `message` listener the raw payload (event.data — a string
// for the JSON frames the server sends). Only these two methods are used here.
// `ws` already has them, so it is returned untouched.
//
// Both accept the non-standard `{ headers }` option, which is what carries the
// auth headers past the password gate — verified against a real upgrade
// handler on the built-in, not assumed.
function makeWS(url, opts) {
  if (!WS)
    throw new Error(
      "no WebSocket available: Node < 22 has no global one, and the `ws` package " +
        "is not resolvable from here (a globally-seeded skill has no node_modules). " +
        "Run pilotctl from the repo, or upgrade to Node 22+.",
    );
  const ws = new WS(url, opts);
  if (typeof ws.on === "function") return ws; // the `ws` package: already an emitter
  const add = (type, fn, once) =>
    ws.addEventListener(type, type === "message" ? (e) => fn(e.data) : fn, once ? { once: true } : undefined);
  ws.on = (type, fn) => (add(type, fn, false), ws);
  ws.once = (type, fn) => (add(type, fn, true), ws);
  return ws;
}

export function stateDir() {
  return process.env.SHADOK_STATE_DIR ?? path.join(os.homedir(), ".shadok-ai", "pilotctl");
}

export function readState(id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir(), id + ".json"), "utf8"));
  } catch {
    return null;
  }
}

export function writeState(id, obj) {
  fs.mkdirSync(stateDir(), { recursive: true });
  fs.writeFileSync(path.join(stateDir(), id + ".json"), JSON.stringify(obj, null, 2));
}

export function deleteState(id) {
  fs.rmSync(path.join(stateDir(), id + ".json"), { force: true });
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const flags = {};
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--worktree" || a === "--continue" || a === "--readonly" || a === "--force" || a === "--dry-run" || a === "--turns" || a === "--stdin") flags[a.slice(2)] = true;
    else if (
      a === "--cwd" || a === "--resume" || a === "--timeout" || a === "--profile" || a === "--parent" ||
      a === "--name" || a === "--peer" || a === "--peer-url" || a === "--peer-token" || a === "--idle" || a === "--group" ||
      a === "--out" || a === "--to" || a === "--file"
    ) flags[a.slice(2)] = rest[++i];
    // Repeatable: a Skill Factory skill the new agent is born with, `name` or `name@N`.
    else if (a === "--skill") (flags.skill ||= []).push(rest[++i]);
    else pos.push(a);
  }
  return { cmd, pos, flags };
}

// Normalise the `set-parent` target: `none`/`null`/empty mean DETACH (report to
// nobody), anything else is the parent session id. Pure, so the rule is
// testable without a server.
export function parseParentArg(arg) {
  return arg && arg !== "none" && arg !== "null" ? arg : null;
}

function connect() {
  return new Promise((resolve, reject) => {
    const ws = makeWS(wsUrl(), { headers: authHeaders() });
    ws.once("open", () => resolve(ws));
    ws.once("error", reject);
  });
}

/**
 * WHERE this client speaks from, travelling with every prompt it sends.
 *
 * It is what lets the cockpit say who spoke: a prompt that declares no origin
 * and no name is read as the human's own — the label falls back to "you" and
 * the bubble sits on your side — so an agent driving another used to appear as
 * the person who owns the cockpit, in the chat AND in the receiving agent's
 * transcript. `SHADOK_SESSION_ID` is set by the server on every piloted
 * session, the same signal `buildStartMsg` links a parent with: inside one we
 * are an agent, in a human's shell we are the CLI.
 *
 * Pure, so the rule is testable without a server.
 */
export function callerOrigin(env = process.env) {
  return env.SHADOK_SESSION_ID ? "agent" : "cli";
}

// Attaches to (or starts) a session; resolves once the server says `ready`.
export async function openSession(startMsg) {
  const ws = await connect();
  const listeners = new Set();
  const state = { lastScreen: "", busy: false, ready: null };
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (msg.type === "screen") state.lastScreen = msg.text;
    if (msg.type === "working") state.busy = true;
    if (msg.type === "turn-done" || msg.type === "dialog") state.busy = false;
    for (const l of [...listeners]) l(msg);
  });
  ws.on("close", () => {
    for (const l of [...listeners]) l({ type: "socket-closed" });
  });
  const client = {
    ws,
    state,
    send: (m) => ws.send(JSON.stringify(m)),
    on: (l) => listeners.add(l),
    off: (l) => listeners.delete(l),
    waitFor: (types, timeoutMs) =>
      new Promise((resolve) => {
        const timer = timeoutMs
          ? setTimeout(() => {
              listeners.delete(l);
              resolve({ type: "timeout" });
            }, timeoutMs)
          : null;
        const l = (msg) => {
          if (!types.includes(msg.type)) return;
          if (timer) clearTimeout(timer);
          listeners.delete(l);
          resolve(msg);
        };
        listeners.add(l);
      }),
  };
  // The caller may override it (nothing does today); otherwise we introduce
  // ourselves. Spread last so an explicit origin wins.
  client.send({ type: "start", origin: callerOrigin(), ...startMsg });
  const ready = await client.waitFor(["ready", "error"], 90_000);
  if (ready.type !== "ready") {
    ws.close();
    throw new Error(ready.message ?? "timeout waiting for ready");
  }
  state.ready = ready;
  return client;
}

// Accumulates streamed content until the turn ends (or a dialog suspends it).
export async function collectTurn(client, timeoutMs) {
  const texts = [];
  const tools = [];
  const collector = (msg) => {
    if (msg.type === "stream-text") texts.push(msg.text);
    else if (msg.type === "stream-tool") tools.push({ name: msg.name, summary: msg.summary });
  };
  client.on(collector);
  const end = await client.waitFor(
    // "pace-blocked" is a refusal, not a turn: the server sent nothing to the
    // TUI, so no turn-done will ever follow. Without it here the call would sit
    // out the whole timeout and report an indistinguishable {status:"timeout"}.
    ["dialog", "turn-done", "exited", "stopped", "error", "pace-blocked", "socket-closed"],
    timeoutMs,
  );
  client.off(collector);
  const text = texts.join("\n\n");
  if (end.type === "turn-done") return { status: "answer", text, tools };
  if (end.type === "dialog")
    return { status: "dialog", question: end.question, options: end.options, multi: end.multi, text };
  if (end.type === "pace-blocked")
    return { status: "pace-blocked", reason: end.reason ?? null, text };
  if (end.type === "timeout") return { status: "timeout", screen: client.state.lastScreen, text };
  if (end.type === "error") return { status: "error", error: end.message };
  return { status: "exited", code: end.code ?? null, text };
}

async function serverUp() {
  try {
    const r = await fetch(`${httpBase()}/sessions?cwd=${encodeURIComponent(os.homedir())}`, {
      signal: AbortSignal.timeout(1500),
      headers: authHeaders(),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export async function ensureServer() {
  // Targeting a remote peer (`--peer`): it is someone else's server — never probe
  // or auto-start a local one. If the peer is unreachable the connection fails
  // with a clear error, which is the honest outcome.
  if (PEER) return;
  if (await serverUp()) return;
  if (process.env.SHADOK_NO_AUTOSTART)
    throw new Error(`shadok-ai server unreachable on :${port()}`);
  // Auto-start only works from a real repo checkout. Globally seeded, REPO_ROOT
  // is not a repo — but a piloted agent always has a running server, so this
  // path is only a standalone dev's. Fail clearly rather than `npm build`-ing $HOME.
  const dist = path.join(REPO_ROOT, "dist", "server.js");
  if (!fs.existsSync(dist)) {
    if (!fs.existsSync(path.join(REPO_ROOT, "package.json")))
      throw new Error(`shadok-ai server unreachable on :${port()} (and no repo to auto-start one — start the server first)`);
    execFileSync("npm", ["run", "build"], { cwd: REPO_ROOT, stdio: "ignore" });
  }
  fs.mkdirSync(stateDir(), { recursive: true });
  const logPath = path.join(stateDir(), "server.log");
  const log = fs.openSync(logPath, "a");
  const child = spawnChild(process.execPath, [dist], {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, PORT: String(port()) },
  });
  child.unref();
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await serverUp()) return;
    await sleep(300);
  }
  throw new Error(`shadok-ai server did not come up on :${port()} (log: ${logPath})`);
}

// The server kills the claude process when its last WS client detaches, so a
// detached "hold" process keeps one attachment open per piloted agent.
export async function ensureHolder(id, cwd) {
  if (process.env.SHADOK_NO_HOLDER) return;
  const st = readState(id);
  if (st?.holderPid && pidAlive(st.holderPid)) return;
  const self = fileURLToPath(import.meta.url);
  const args = [self, "hold", id];
  if (cwd) args.push(cwd);
  const child = spawnChild(process.execPath, args, {
    detached: true,
    stdio: ["ignore", "pipe", "ignore"],
    // A holder for a REMOTE agent must connect to the peer, not the local server.
    // The detached child gets no `--peer` flag, so carry it in the ENV (never
    // argv — a token in argv is world-readable via `ps`); `run()` reads it back.
    env: PEER ? { ...process.env, SHADOK_PEER_URL: PEER.url, SHADOK_PEER_TOKEN: PEER.token } : process.env,
  });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("holder failed to attach within 90s")), 90_000);
      child.stdout.on("data", (d) => {
        if (String(d).includes("attached")) {
          clearTimeout(t);
          resolve();
        }
      });
      child.once("exit", () => {
        clearTimeout(t);
        reject(new Error("holder exited before attaching"));
      });
    });
  } finally {
    child.unref();
  }
  writeState(id, { ...(readState(id) ?? { sessionId: id }), cwd: cwd ?? null, holderPid: child.pid });
}

/**
 * The `start` payload for a spawn. Pure, so the parent-linking rule is testable
 * without a server.
 *
 * `SHADOK_SESSION_ID` is set by the server on every piloted session, so an agent
 * that spawns another is identified with no extra plumbing and nothing to
 * configure — and it is then the only channel told when that child finishes,
 * blocks or dies. A human shell has no such variable and therefore creates a
 * root.
 */
export function buildStartMsg(flags, env = process.env) {
  const startMsg = {};
  if (flags.cwd) startMsg.cwd = flags.cwd;
  if (flags.worktree) startMsg.worktree = true;
  if (flags.resume) startMsg.resume = flags.resume;
  if (flags.continue) startMsg.continue = true;
  // With no profile the delegated agent starts as bare Claude: no role, no
  // guardrail, no secrets. The server only applies it to new sessions (not on a
  // resume).
  if (flags.profile) startMsg.profile = flags.profile;
  // The tab name for the new agent. Applied by the server only on a spawn, so a
  // later resume never overwrites a rename made in the cockpit. Omitted → the
  // cockpit derives a default from the profile/directory.
  if (flags.name) startMsg.name = flags.name;
  // The group (its id) to be born in. The server honours it only when the
  // caller can see that group, and otherwise files the agent in the caller's
  // own — `list` says where each agent landed. In an EXTERNAL group the agent
  // gets a conversation of its own, walled off like a guest's.
  if (flags.group) startMsg.group = flags.group;
  // A factory skill is not given to an agent: every agent its sharing covers
  // runs it. The flag is still parsed so an old command line does not fail.
  if (flags.skill?.length)
    process.stderr.write("pilotctl: --skill is ignored — a factory skill runs on every agent it is shared with (set that in the Skills panel)\n");
  // "none" is the escape hatch: spawn something deliberately unlinked.
  if (flags.parent === "none") startMsg.parent = null;
  else if (flags.parent) startMsg.parent = flags.parent;
  else if (env.SHADOK_SESSION_ID) startMsg.parent = env.SHADOK_SESSION_ID;
  return startMsg;
}

async function cmdSpawn(flags) {
  await ensureServer();
  const startMsg = buildStartMsg(flags);
  const client = await openSession(startMsg);
  const { sessionId, cwd, branch } = client.state.ready;
  let baseSha = null;
  if (branch) {
    try {
      baseSha = execFileSync("git", ["-C", cwd, "rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
  }
  const prev = readState(sessionId) ?? {};
  writeState(sessionId, {
    ...prev,
    sessionId,
    cwd,
    branch: branch ?? prev.branch ?? null,
    baseSha: baseSha ?? prev.baseSha ?? null,
    holderPid: prev.holderPid ?? null,
  });
  await ensureHolder(sessionId, cwd);
  client.ws.close();
  return { sessionId, cwd, branch: branch ?? null };
}

// Internal command: stays attached until the session ends.
async function cmdHold(id, cwd) {
  await openSession({ resume: id, cwd }).then((client) => {
    process.stdout.write("attached\n");
    client.on((msg) => {
      if (msg.type === "stopped") deleteState(id);
      if (["stopped", "exited", "socket-closed"].includes(msg.type)) process.exit(0);
    });
  });
  return new Promise(() => {}); // never resolves; the WS keeps the loop alive
}

// Attaches to a piloted session and sends one protocol message, then waits
// for the outcome of the turn (answer, dialog, timeout…).
async function cmdTurn(id, msg, flags) {
  await ensureServer();
  const st = readState(id);
  const cwd = flags.cwd ?? st?.cwd ?? undefined;
  await ensureHolder(id, cwd);
  const client = await openSession({ resume: id, cwd });
  client.send(msg);
  const result = await collectTurn(client, Number(flags.timeout ?? 600) * 1000);
  client.ws.close();
  if (result.status === "error") throw new Error(result.error);
  return { ...result, sessionId: id };
}

async function cmdDialog(id, flags) {
  // `settle` is silently ignored server-side while a turn is in flight, and
  // triggers a dialog/turn-done broadcast when idle — safe to always send.
  const r = await cmdTurn(id, { type: "settle" }, flags);
  if (r.status === "answer") return { status: "idle", sessionId: id, text: r.text };
  return r;
}

/**
 * `list` against a REMOTE peer. The local half of a plain `list` — pilotctl's
 * own state files, a `holderPid` and a local `pidAlive` — describes THIS
 * machine, so over a peer link it is not "less precise", it is another
 * machine's answer to the question (issue #423: a full, plausible list of the
 * caller's own sessions came back with nothing to say so). Ask the peer for
 * the agents running on IT (`GET /live`, which it scopes to what we may see),
 * and say WHICH machine answered. `resumable` is keyed by a directory: the
 * caller's cwd generally does not exist over there, and an empty answer would
 * read as "nothing resumable" — so it is queried only for a `--cwd` the caller
 * named, and otherwise left out rather than filled with a meaningless `[]`.
 */
async function cmdListPeer(flags) {
  const live = await fetch(`${httpBase()}/live`, { headers: authHeaders() });
  if (live.status === 401 || live.status === 403)
    throw Object.assign(
      new Error(
        `peer-scope: ${httpBase()} refused to list its agents (HTTP ${live.status}) — ` +
          "a restricted peer may only drive the agents it spawned; track their ids from `spawn`",
      ),
      { code: "peer-scope" },
    );
  if (!live.ok) throw new Error(`peer ${httpBase()} answered HTTP ${live.status} to /live`);
  const agents = (await live.json()).map((a) => ({ sessionId: a.id, ...a }));
  const out = { peer: httpBase(), agents };
  if (flags.cwd) {
    const r = await fetch(`${httpBase()}/sessions?cwd=${encodeURIComponent(flags.cwd)}`, { headers: authHeaders() });
    if (r.ok) out.resumable = await r.json();
  }
  return out;
}

async function cmdList(flags) {
  if (PEER) return cmdListPeer(flags);
  await ensureServer();
  const cwd = flags.cwd ?? process.cwd();
  const r = await fetch(`${httpBase()}/sessions?cwd=${encodeURIComponent(cwd)}`, { headers: authHeaders() });
  const resumable = await r.json();
  const dir = stateDir();
  const agents = !fs.existsSync(dir)
    ? []
    : fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))
        .map((s) => ({ ...s, live: !!(s.holderPid && pidAlive(s.holderPid)) }));
  return { agents, resumable };
}

/**
 * The URL of one of an agent's creator routes (`/agents/<id>/…`). Pure, so the
 * encoding is tested without a server.
 */
export function agentRouteUrl(base, id, route, query = {}) {
  if (!id) throw new Error(`usage: pilotctl ${route === "transcript" ? "transcript <id>" : "files <ls|get|put> <id>"}`);
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  const qs = q.toString();
  return `${base}/agents/${encodeURIComponent(id)}/${route}${qs ? `?${qs}` : ""}`;
}

async function failOf(r) {
  let msg = `HTTP ${r.status}`;
  try {
    const j = await r.json();
    if (j?.error) msg = `${j.error} (HTTP ${r.status})`;
  } catch {}
  return new Error(msg);
}

/**
 * The full transcript of an agent YOU created (the server checks): every line
 * of its `.jsonl` — tool calls and results included — or, with `--turns`, the
 * chat as the cockpit replays it. `--out FILE` writes it there instead of
 * printing it.
 */
async function cmdTranscript(id, flags) {
  await ensureServer();
  const r = await fetch(agentRouteUrl(httpBase(), id, "transcript", { format: flags.turns ? "turns" : undefined }), {
    headers: authHeaders(),
  });
  if (!r.ok) throw await failOf(r);
  const text = await r.text();
  if (flags.out) {
    fs.writeFileSync(flags.out, text);
    return { sessionId: id, out: path.resolve(flags.out), bytes: Buffer.byteLength(text) };
  }
  if (flags.turns) return { sessionId: id, turns: JSON.parse(text) };
  const entries = text.split("\n").filter(Boolean).map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return { unparsed: l };
    }
  });
  return { sessionId: id, entries };
}

/**
 * The working folder of an agent YOU created:
 *   files ls  <id> [path]                 what is there (type, size, mtime)
 *   files get <id> [path] [--out DIR]     copy it here (a tar, extracted into DIR)
 *   files put <id> <local> [--to path]    seed it: <local> (a file or a folder)
 *                                         lands inside the agent's folder, dates kept
 * Paths on the agent's side are relative to its folder. Dates survive both ways,
 * so a seed made with `touch -d "10 days ago"` really is ten days old there.
 */
async function cmdFiles(sub, id, arg, flags) {
  await ensureServer();
  if (sub === "ls") {
    const r = await fetch(agentRouteUrl(httpBase(), id, "files", { path: arg, list: "1" }), { headers: authHeaders() });
    if (!r.ok) throw await failOf(r);
    return r.json();
  }
  if (sub === "get") {
    const r = await fetch(agentRouteUrl(httpBase(), id, "files", { path: arg }), { headers: authHeaders() });
    if (!r.ok) throw await failOf(r);
    const out = path.resolve(flags.out || ".");
    fs.mkdirSync(out, { recursive: true });
    const tarball = Buffer.from(await r.arrayBuffer());
    execFileSync("tar", ["-x", "-f", "-", "--no-same-owner", "-C", out], { input: tarball, stdio: ["pipe", "ignore", "pipe"] });
    return { sessionId: id, out, bytes: tarball.length };
  }
  if (sub === "put") {
    if (!arg) throw new Error("usage: pilotctl files put <id> <local file or folder> [--to path]");
    const local = path.resolve(arg);
    const st = fs.statSync(local);
    // A folder's CONTENTS land in the target; a file lands as itself.
    const tarArgs = st.isDirectory() ? ["-c", "-f", "-", "-C", local, "."] : ["-c", "-f", "-", "-C", path.dirname(local), "--", path.basename(local)];
    const tarball = execFileSync("tar", tarArgs, { maxBuffer: 200 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    const r = await fetch(agentRouteUrl(httpBase(), id, "files", { path: flags.to }), {
      method: "PUT",
      headers: { ...authHeaders(), "content-type": "application/x-tar" },
      body: tarball,
    });
    if (!r.ok) throw await failOf(r);
    return r.json();
  }
  throw new Error("usage: pilotctl files <ls|get|put> <id> …");
}

async function cmdDiff(id) {
  await ensureServer();
  const r = await fetch(`${httpBase()}/diff?session=${encodeURIComponent(id)}`, { headers: authHeaders() });
  const body = await r.json();
  if (!body.error) return body;
  // Session no longer live server-side: diff the worktree locally against
  // the baseSha recorded at spawn time.
  const st = readState(id);
  if (!st?.cwd) throw new Error(`no live session and no local state for ${id}`);
  const git = (args) =>
    execFileSync("git", ["-C", st.cwd, ...args], { encoding: "utf8" }).trimEnd();
  let diff = git(["diff", st.baseSha ?? "HEAD"]);
  // Include untracked files (diff doesn't show them) — mirrors gitDiff in src/worktree.ts.
  const untracked = git(["ls-files", "--others", "--exclude-standard"])
    .split("\n")
    .filter(Boolean);
  if (untracked.length) {
    const shown = untracked.map((f) => {
      try {
        return git(["diff", "--no-index", "/dev/null", f]);
      } catch (e) {
        // --no-index exits non-zero when files differ; its stdout has the diff.
        return e?.stdout ? String(e.stdout).trimEnd() : `+++ ${f} (untracked)`;
      }
    });
    diff = [diff, ...shown].filter(Boolean).join("\n");
  }
  return {
    status: git(["status", "--short"]),
    diff,
    branch: st.branch ?? null,
    fallback: true,
  };
}

// Attach an agent under another, or detach it with `none`. The link is what
// makes the parent hear when this agent finishes, blocks or dies — set
// automatically at spawn, flipped by hand here (e.g. to stop reporting to a
// lead once a side task is done). `parent` is SERVER_OWNED on the channel, so
// this WS message is the only legitimate path, exactly like the web menu's
// "Detach from…". The server validates the link (cycle/depth/fan-out) and
// refuses out loud; detaching (`none`) is always allowed.
async function cmdSetParent(id, parentArg, flags) {
  if (!id) throw new Error("usage: pilotctl set-parent <id> <parent-id|none>");
  await ensureServer();
  const st = readState(id);
  // cwd may be unknown for a session we did not spawn; the server resolves the
  // target from its own registry (it is the authority on where a session lives).
  const cwd = flags.cwd ?? st?.cwd ?? undefined;
  const parent = parseParentArg(parentArg);
  const client = await openSession({ resume: id, cwd });
  client.send({ type: "set-parent", parent });
  // The server echoes the new link with a `parent` broadcast; a refused link
  // comes back as `error` (code "link-refused").
  const r = await client.waitFor(["parent", "error"], 15_000);
  client.ws.close();
  if (r.type === "error") throw new Error(r.message || "set-parent refused");
  if (r.type === "timeout") throw new Error("set-parent not confirmed within 15s");
  return { sessionId: id, parent: r.parent ?? null };
}

/**
 * Send `stop` for `id` on a BARE socket — no `start`, so nothing is resumed —
 * and wait for the server's `stop-result`. The old path went through the local
 * holder: with the holder gone (it is, once a `prompt` over a peer link returns
 * and its socket drops) it sent NOTHING and only cleared local state, so the
 * agent stayed open on the other instance for ever. Whether the caller may stop
 * it is the server's call (a restricted peer: only its own), not the holder's.
 */
async function stopById(id) {
  const ws = await connect();
  try {
    return await new Promise((resolve) => {
      const t = setTimeout(() => resolve({ type: "timeout" }), 30_000);
      ws.on("message", (raw) => {
        let m;
        try {
          m = JSON.parse(String(raw));
        } catch {
          return;
        }
        if ((m.type === "stop-result" && m.sessionId === id) || m.type === "error") {
          clearTimeout(t);
          resolve(m);
        }
      });
      ws.on("close", () => {
        clearTimeout(t);
        resolve({ type: "socket-closed" });
      });
      ws.send(JSON.stringify({ type: "stop", sessionId: id }));
    });
  } finally {
    ws.close();
  }
}

/** Pure: what a `stop-result` / refusal means for the caller. */
export function stopOutcome(id, reply) {
  if (reply.type === "stop-result" && reply.ok) return { stopped: true, sessionId: id };
  if (reply.type === "stop-result") return { stopped: false, sessionId: id, note: "the server kept it (the home agent is never closed)" };
  if (reply.type === "error") return { stopped: false, sessionId: id, error: reply.message, ...(reply.code ? { code: reply.code } : {}) };
  return {
    stopped: false,
    sessionId: id,
    note: "the server did not confirm the stop within 30s (an older shadok-ai answers nothing) — check with `list`",
  };
}

async function cmdStop(id, flags = {}) {
  await ensureServer();
  const st = readState(id);
  // A LOCAL agent this pilotctl never drove may be someone's in the web UI: ask
  // for --force. Over a peer link the peer's own scope already decides (a
  // restricted peer can only close what it spawned).
  if (!st && !PEER && !flags.force)
    return { stopped: false, sessionId: id, note: "not an agent this pilotctl drove — pass --force to stop it anyway" };
  const out = stopOutcome(id, await stopById(id));
  if (out.stopped) {
    if (st?.holderPid && st.holderPid !== process.pid && pidAlive(st.holderPid)) {
      try {
        process.kill(st.holderPid);
      } catch {}
    }
    deleteState(id);
  }
  return out;
}

/**
 * Pure: which agents `reap` closes. Never a busy one, never one with someone
 * watching it, never one active more recently than `idleSec` (a non-running
 * row, idleSec -1, is idle by definition). Over a RESTRICTED peer link the list
 * is already narrowed to what this peer spawned, so every row is ours; anywhere
 * else the list holds other people's agents too, so only the ids this pilotctl
 * spawned (its state files) are eligible.
 */
export function reapCandidates(rows, { restricted, ownIds, idleSec }) {
  return rows
    .filter((r) => restricted || ownIds.has(r.id))
    .filter((r) => !r.busy && !(r.clients > 0) && (r.idleSec < 0 || r.idleSec >= idleSec))
    .map((r) => r.id);
}

/** Parse `30m` / `2h` / `90s` / a bare number of minutes → seconds. */
export function parseIdle(v, dflt = 1800) {
  if (v === undefined || v === true) return dflt;
  const m = /^(\d+)\s*([smh]?)$/.exec(String(v).trim());
  if (!m) throw new Error(`--idle: expected e.g. 30m, 2h, 90s — got "${v}"`);
  return Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[m[2] || "m"]);
}

/** Close every finished agent this caller spawned — the backlog `stop` left behind. */
async function cmdReap(flags) {
  await ensureServer();
  const r = await fetch(`${httpBase()}/live`, { headers: authHeaders() });
  if (!r.ok) throw new Error(`${httpBase()} answered HTTP ${r.status} to /live`);
  const rows = await r.json();
  const dir = stateDir();
  const ownIds = new Set(
    fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)) : [],
  );
  const restricted = r.headers.get("x-shadok-peer-scope") === "restricted";
  const ids = reapCandidates(rows, { restricted, ownIds, idleSec: parseIdle(flags.idle) });
  if (flags["dry-run"]) return { wouldStop: ids };
  const results = [];
  for (const id of ids) results.push(await cmdStop(id, { force: true }));
  return { stopped: results.filter((x) => x.stopped).map((x) => x.sessionId), failed: results.filter((x) => !x.stopped) };
}

/**
 * Rewrite a profile's SYSTEM PROMPT — your own by default, any one if you run
 * under the lead profile (which may also mint a new role with --name/--readonly).
 *
 * Guardrails (deny/allow/secrets/model) are NOT touchable here by design: they
 * are the human's, edited from the web UI. Authorization is SHADOK_SESSION_KEY,
 * injected into your env at spawn — the session id would not do, it is public.
 *
 * The prompt is passed to claude at spawn, so a change lands at the agent's
 * next restart, not mid-session.
 *
 * Over `--peer` it is the REMOTE instance's profile that is written, under your
 * peer token — which that instance accepts only from an admin-scope peer — and
 * `--name` is required, since you have no profile there. Your local session key
 * is NOT sent: it is a credential for this machine and none of theirs.
 */
async function cmdProfilePrompt(text, flags) {
  if (!text || !text.trim()) throw new Error("a system prompt is required");
  const body = { systemPrompt: text };
  if (PEER) {
    if (!flags.name) throw new Error("--name <profile> is required with --peer: you have no profile of your own on that instance");
  } else {
    const key = process.env.SHADOK_SESSION_KEY;
    if (!key) throw new Error("no SHADOK_SESSION_KEY in env — not running as a piloted agent");
    body.key = key;
  }
  if (flags.name) body.name = flags.name;
  if (flags.readonly) body.readOnly = true;
  const r = await fetch(`${httpBase()}/profiles/prompt`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
  return out;
}

/**
 * The FIRST-RUN SCRIPT of an external group: what is stored, how its latest
 * runs ended, and — for the one caller allowed — a new text.
 *
 * The server accepts this from an ADMIN-scope peer only, for a group that peer
 * can see: run it with `--peer <alias>`. Your own session key is refused (an
 * agent is a member), and so is a member or restricted peer.
 *
 *   get <group>                  the text, who wrote it and when, the last run
 *   runs <group>                 the latest runs: date, exit code, duration, end of stderr
 *   history <group>              the earlier texts, newest first (index 1 = the previous one)
 *   set <group> --file F|--stdin a new text (an empty one removes the script)
 *   restore <group> [n]          put earlier text n back (default 1)
 *
 * The text never travels in argv: `ps` shows argv machine-wide, and a script
 * is long. Every write keeps the text it replaces, so `restore` undoes it.
 */
async function cmdGroupScript(action, group, extra, flags) {
  if (!["get", "runs", "history", "set", "restore"].includes(action) || !group)
    throw new Error("usage: pilotctl group-script <get|runs|history|set|restore> <groupId> [--file F|--stdin] [n] [--out FILE]");
  const read = async (history) => {
    const r = await fetch(`${httpBase()}/groups/init?group=${encodeURIComponent(group)}${history ? "&history=1" : ""}`, { headers: authHeaders() });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
    return out;
  };
  const write = async (script) => {
    const r = await fetch(`${httpBase()}/groups/init`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ group, script }),
    });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
    return { ok: true, updatedAt: out.updatedAt, by: out.by, bytes: Buffer.byteLength(out.script ?? ""), versions: out.versions };
  };
  if (action === "get") {
    const d = await read(false);
    const meta = { updatedAt: d.updatedAt, by: d.by, via: d.via, last: d.last, versions: d.versions };
    if (flags.out) {
      fs.writeFileSync(flags.out, d.script);
      return { ...meta, out: flags.out, bytes: Buffer.byteLength(d.script) };
    }
    return { ...meta, script: d.script };
  }
  if (action === "runs") return { runs: (await read(false)).runs };
  if (action === "history") return { history: (await read(true)).history };
  if (action === "restore") {
    const n = extra === undefined ? 1 : Number(extra);
    const versions = (await read(true)).history ?? [];
    if (!Number.isInteger(n) || n < 1 || n > versions.length)
      throw new Error(`no earlier version ${extra ?? 1}: this group keeps ${versions.length}`);
    return { restored: n, ...(await write(versions[n - 1].script)) };
  }
  if (!flags.file === !flags.stdin) throw new Error("give the new text with --file <path> or --stdin (one of them)");
  return write(flags.file ? fs.readFileSync(flags.file, "utf8") : fs.readFileSync(0, "utf8"));
}

// Cross-group TALK: send another agent a one-way LETTER, the sanctioned
// server-mediated channel (there is no native SendMessage). This is NOT a drive:
// the recipient reads the message in its OWN context under its own guardrails,
// and you never receive its transcript/stream back — the call returns only that
// the letter was accepted and dispatched.
//
// ACL (enforced server-side): a PUBLIC-group agent is messageable freely; an
// agent in another RESTRICTED group only if you hold its HANDLE (an opaque token
// it shared — there is no roster to browse); a PRIVATE group is SEALED inbound.
// A private-group agent may still send OUTWARD.
//
// `handle` identifies the recipient. Get your OWN handle to share with
// `pilotctl talk-handle`; obtaining someone else's is out of band (a human or a
// prompt relays it) — pilotctl deliberately offers no way to enumerate handles.
async function cmdTalk(handle, message) {
  const key = process.env.SHADOK_SESSION_KEY;
  if (!key) throw new Error("no SHADOK_SESSION_KEY in env — not running as a piloted agent");
  if (!handle) throw new Error("usage: pilotctl talk <handle> <message>");
  if (!message || !message.trim()) throw new Error("a message is required");
  const r = await fetch(`${httpBase()}/talk`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ key, handle, message }),
  });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
  return out;
}

// Your OWN talk handle — the "here is a handle to me" an agent shares so another
// agent can send it a letter. Scoped to yourself by the session key: there is no
// way to mint or look up someone else's.
async function cmdTalkHandle() {
  const key = process.env.SHADOK_SESSION_KEY;
  if (!key) throw new Error("no SHADOK_SESSION_KEY in env — not running as a piloted agent");
  const r = await fetch(`${httpBase()}/talk/handle`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const out = await r.json();
  if (!r.ok) throw new Error(out.error ?? `HTTP ${r.status}`);
  return out;
}

async function cmdScreen(id, flags) {
  await ensureServer();
  const st = readState(id);
  const cwd = flags.cwd ?? st?.cwd ?? undefined;
  await ensureHolder(id, cwd);
  const client = await openSession({ resume: id, cwd });
  if (!client.state.lastScreen) await client.waitFor(["screen"], 5000);
  client.ws.close();
  return { sessionId: id, screen: client.state.lastScreen };
}

const HELP =
  "usage: pilotctl <spawn|prompt|dialog|choose|toggle|confirm|freetext|list|diff|transcript|files|stop|reap|set-parent|screen|profile-prompt|group-script|talk|talk-handle|peer> …\n" +
  "       pilotctl transcript <id> [--turns] [--out FILE]   # an agent you created: its full transcript\n" +
  "       pilotctl files <ls|get|put> <id> [path|local] [--out DIR] [--to path]   # …and its folder\n" +
  "       pilotctl set-parent <id> <parent-id|none>   # re-link or detach an agent from its parent\n" +
  "       pilotctl group-script <get|runs|history|set|restore> <groupId> [--file F|--stdin] [n] --peer <alias>   # an external group's first-run script (admin-scope peer)\n" +
  "       add --peer <alias> to any command to run it against another instance's agents\n" +
  "       pilotctl peer <add <alias> <url> <ticket> [--token]|list|rm <alias>>";

/**
 * Manage the outbound-peers file: aliases → { url, token }.
 *
 * `add` takes the single-use TICKET from the invitation and ENROLS with it: it
 * posts the ticket to the remote `POST /peers/enrol`, which consumes it and
 * returns the durable token stored here. So the credential we keep is one this
 * side obtained itself — the invitation, which gets pasted into a session and
 * lives on in a transcript, only ever held something that dies on first use.
 *
 * A ticket that has already been redeemed, expired or never existed is refused
 * by the remote with one indistinguishable message, and we store NOTHING: a
 * saved credential that does not authenticate is worse than a clear error.
 *
 * `--token` skips the exchange and stores the value as a durable token, for a
 * credential issued some other way. `list` never prints either.
 */
export async function cmdPeer(pos, flags = {}) {
  const [sub, alias, url, secret] = pos;
  const map = loadPeersOut();
  if (sub === "add") {
    if (!alias || !url || !secret)
      throw new Error("usage: pilotctl peer add <alias> <url> <ticket> [--token]");
    const base = String(url).replace(/\/+$/, "");
    let token = secret;
    if (!flags.token) {
      const r = await fetch(`${base}/peers/enrol`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket: secret }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.token) throw new Error(j?.error || `enrolment refused (HTTP ${r.status})`);
      token = j.token;
    }
    map[alias] = { url: base, token };
    savePeersOut(map);
    return { ok: true, alias, url: base, enrolled: !flags.token };
  }
  if (sub === "rm") {
    if (!alias) throw new Error("usage: pilotctl peer rm <alias>");
    delete map[alias];
    savePeersOut(map);
    return { ok: true, alias };
  }
  if (sub === "list" || sub === undefined)
    return { peers: Object.entries(map).map(([a, p]) => ({ alias: a, url: p?.url })) };
  throw new Error("usage: pilotctl peer <add|rm|list> …");
}

export async function run(argv) {
  const { cmd, pos, flags } = parseArgs(argv);
  // Manage the outbound-peers file (local, no server).
  if (cmd === "peer") return cmdPeer(pos, flags);
  // Target a REMOTE peer for this command — every call then goes to its URL with
  // the peer token instead of the local session key. `--peer <alias>` resolves
  // the outbound file; `--peer-url/--peer-token` is a one-off; SHADOK_PEER_URL/
  // _TOKEN in the env is how a detached holder child inherits the peer.
  if (flags.peer || flags["peer-url"] || process.env.SHADOK_PEER_URL) {
    const target = flags["peer-url"]
      ? flags["peer-token"]
        ? { url: flags["peer-url"].replace(/\/+$/, ""), token: flags["peer-token"] }
        : null
      : flags.peer
        ? resolvePeer(loadPeersOut(), flags.peer)
        : process.env.SHADOK_PEER_URL && process.env.SHADOK_PEER_TOKEN
          ? { url: process.env.SHADOK_PEER_URL.replace(/\/+$/, ""), token: process.env.SHADOK_PEER_TOKEN }
          : null;
    if (!target)
      throw new Error(
        flags["peer-url"]
          ? "--peer-url needs a --peer-token"
          : `unknown peer "${flags.peer}" — add it with: pilotctl peer add <alias> <url> <token>`,
      );
    setPeer(target);
  } else {
    // No peer asked for THIS call: target the local server. `PEER` is module
    // state, so without this a peer chosen by an earlier `run()` in the same
    // process (an importer, the tests) would silently retarget this one.
    setPeer(null);
  }
  switch (cmd) {
    case "spawn":
      return cmdSpawn(flags);
    case "hold":
      return cmdHold(pos[0], pos[1]);
    case "prompt":
      return cmdTurn(pos[0], { type: "prompt", text: pos[1] }, flags);
    case "dialog":
      return cmdDialog(pos[0], flags);
    case "choose":
      return cmdTurn(pos[0], { type: "choose", n: Number(pos[1]) }, flags);
    case "toggle":
      return cmdTurn(pos[0], { type: "toggle", n: Number(pos[1]) }, flags);
    case "confirm":
      return cmdTurn(pos[0], { type: "confirm" }, flags);
    case "freetext":
      return cmdTurn(pos[0], { type: "freetext", n: Number(pos[1]), text: pos[2] }, flags);
    case "list":
      return cmdList(flags);
    case "diff":
      return cmdDiff(pos[0]);
    case "transcript":
      return cmdTranscript(pos[0], flags);
    case "files":
      return cmdFiles(pos[0], pos[1], pos[2], flags);
    case "stop":
      return cmdStop(pos[0], flags);
    case "reap":
      return cmdReap(flags);
    case "set-parent":
      return cmdSetParent(pos[0], pos[1], flags);
    case "screen":
      return cmdScreen(pos[0], flags);
    case "profile-prompt":
      return cmdProfilePrompt(pos[0], flags);
    case "group-script":
      return cmdGroupScript(pos[0], pos[1], pos[2], flags);
    case "talk":
      return cmdTalk(pos[0], pos[1]);
    case "talk-handle":
      return cmdTalkHandle();
    default:
      throw new Error(HELP);
  }
}

// Run only as a script (the test imports the pure helpers above). Compared
// through realpath: in a group HOME `~/.claude/skills/shadok-ai-agents` is a SYMLINK to
// the machine-wide copy, and Node resolves links in import.meta.url but not in
// argv[1]. A plain comparison then reads "imported", and the script exits 0
// having done NOTHING — a silent no-op the calling agent takes for success.
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};
const invoked = !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (invoked) {
  run(process.argv.slice(2))
    .then((r) => {
      console.log(JSON.stringify(r));
      process.exit(r?.error || r?.status === "error" ? 1 : 0);
    })
    .catch((e) => {
      console.log(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      process.exit(1);
    });
}
