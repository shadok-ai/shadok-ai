import assert from "node:assert/strict";
import test from "node:test";
import {
  DECIDED_TTL_MS,
  MAX_PENDING_PER_AGENT,
  decisionMessage,
  newRequest,
  pendingRefusal,
  pruneRequests,
  requestInput,
  requestReportBody,
  type SourceRequest,
} from "../src/trusted-source-requests.js";
// @ts-expect-error — plain ESM script, no types
import { parseArgs } from "../context/scheduler-skill/scripts/webhook.mjs";

const groups = [
  { id: "main", name: "Public" },
  { id: "g-1", name: "Nightly import" },
];
const ctx = (over: Partial<Parameters<typeof requestInput>[1]> = {}) => ({
  sources: [{ name: "existing-gw" }],
  pending: [] as SourceRequest[],
  groups,
  secretExists: (n: string) => n === "TAKEN_KEY",
  ...over,
});
const ok = { name: "relay", groups: ["g-1"], secret: "RELAY_HOOK_KEY", reason: "the relay signs its calls" };
const who = { sessionId: "s1", agent: "builder", unit: "main", profile: "Shadok-dev" };

test("a well-formed request is accepted, groups resolved by id or by name", () => {
  const v = requestInput({ ...ok, groups: ["nightly IMPORT", "main"] }, ctx());
  assert.deepEqual(v, { ok: true, input: { name: "relay", groups: ["g-1", "main"], secret: "RELAY_HOOK_KEY", reason: "the relay signs its calls" } });
});

test("an unknown group is refused, never dropped", () => {
  const v = requestInput({ ...ok, groups: ["g-1", "nope"] }, ctx());
  assert.equal(v.ok, false);
  assert.match((v as { error: string }).error, /unknown group\(s\): nope/);
});

test("no group, a bad or taken name, a bad or existing secret are refused", () => {
  assert.equal(requestInput({ ...ok, groups: [] }, ctx()).ok, false);
  assert.equal(requestInput({ ...ok, name: "Existing-GW" }, ctx()).ok, false);
  assert.equal(requestInput({ ...ok, name: "bad:name" }, ctx()).ok, false);
  assert.equal(requestInput({ ...ok, secret: "" }, ctx()).ok, false);
  assert.equal(requestInput({ ...ok, secret: "has space" }, ctx()).ok, false);
  assert.match((requestInput({ ...ok, secret: "TAKEN_KEY" }, ctx()) as { error: string }).error, /already exists/);
  assert.equal(requestInput({ ...ok, reason: "x".repeat(501) }, ctx()).ok, false);
});

test("a pending request holds its source name and its secret name", () => {
  const pending = [newRequest({ name: "Relay", groups: ["g-1"], secret: "OTHER" }, who, 1)];
  assert.match((requestInput(ok, ctx({ pending })) as { error: string }).error, /already waiting/);
  const sameSecret = [newRequest({ name: "other", groups: ["g-1"], secret: "RELAY_HOOK_KEY" }, who, 1)];
  assert.match((requestInput(ok, ctx({ pending: sameSecret })) as { error: string }).error, /pending request already uses/);
  // A decided one no longer holds anything.
  assert.equal(requestInput(ok, ctx({ pending: [{ ...pending[0], status: "declined" }] })).ok, true);
});

test("an agent may have only a few requests waiting", () => {
  const list = Array.from({ length: MAX_PENDING_PER_AGENT }, (_, i) => newRequest({ name: "r" + i, groups: [], secret: "S" + i }, who, 1));
  assert.match(pendingRefusal(list, "s1") ?? "", /already has 3/);
  assert.equal(pendingRefusal(list, "s2"), null);
  assert.equal(pendingRefusal(list.map((r) => ({ ...r, status: "approved" as const })), "s1"), null);
});

test("decided requests age out, pending ones never do", () => {
  const r = newRequest({ name: "a", groups: [], secret: "A" }, who, 0);
  const now = DECIDED_TTL_MS + 10;
  assert.equal(pruneRequests([r], now).length, 1);
  assert.equal(pruneRequests([{ ...r, status: "declined", decidedAt: 5 }], now).length, 0);
});

test("the admin notification names the secret and the profile and links to the panel", () => {
  const r = newRequest({ name: "relay", groups: ["g-1"], secret: "RELAY_HOOK_KEY" }, who, 0);
  const body = requestReportBody(r, (id) => groups.find((g) => g.id === id)!.name, "https://cockpit.example/#trusted-sources");
  assert.match(body, /Groups: Nightly import/);
  assert.match(body, /RELAY_HOOK_KEY, for the profile Shadok-dev/);
  assert.match(body, /https:\/\/cockpit\.example\/#trusted-sources/);
});

test("the agent is told to reload on approval, and to not work around a decline", () => {
  const r = newRequest({ name: "relay", groups: ["g-1"], secret: "RELAY_HOOK_KEY" }, who, 0);
  const yes = decisionMessage({ ...r, status: "approved", decidedBy: "ada" }, (id) => id);
  assert.match(yes, /approved by ada/);
  assert.match(yes, /shadok-reload/);
  assert.match(yes, /\$RELAY_HOOK_KEY/);
  const no = decisionMessage({ ...r, status: "declined", decidedBy: "ada" }, (id) => id);
  assert.match(no, /declined by ada/);
  assert.match(no, /Do not try another way around it/);
});

test("webhook.mjs request-source parses its options", () => {
  assert.deepEqual(parseArgs(["request-source", "--name", "relay", "--groups", "a, b", "--secret", "K", "--reason", "why"]), {
    cmd: "request-source",
    opts: { name: "relay", groups: ["a", "b"], secret: "K", reason: "why" },
  });
  assert.throws(() => parseArgs(["request-source", "--name", "relay", "--groups", "a"]), /needs --name, --groups and --secret/);
  assert.throws(() => parseArgs(["add", "--prompt", "p", "--secret", "K"]), /are for request-source/);
  assert.deepEqual(parseArgs(["requests"]), { cmd: "requests", id: undefined, opts: {} });
});
