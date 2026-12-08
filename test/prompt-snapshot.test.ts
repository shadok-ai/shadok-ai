import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  appendedPromptOf,
  claudeSupportsSnapshotFlag,
  lastRecordedPrompt,
  readRecordedPrompt,
  snapshotArgs,
  SNAPSHOT_FLAG,
} from "../src/prompt-snapshot.js";

const snap = (sections: string[]) =>
  JSON.stringify({ type: "attachment", attachment: { type: "prompt_snapshot", systemPrompt: sections } });
const msg = (text: string) => JSON.stringify({ type: "user", message: { content: text } });

test("the appended prompt is the value of the one --append-system-prompt", () => {
  assert.equal(appendedPromptOf(["--resume", "x", "--append-system-prompt", "ROLE"]), "ROLE");
  assert.equal(appendedPromptOf(["--resume", "x"]), null);
  assert.equal(appendedPromptOf(["--append-system-prompt"]), null);
});

test("the LAST prompt_snapshot wins, and a half-written line is skipped", () => {
  const lines = [snap(["base", "OLD"]), msg("hi"), snap(["base", "NEWER"]), '{"type":"attachment","attachment":{"type":"prompt_snap'];
  assert.deepEqual(lastRecordedPrompt(lines), ["base", "NEWER"]);
  assert.equal(lastRecordedPrompt([msg("a prompt_snapshot mentioned in text")]), null);
});

test("a resume whose record lacks our text asks for a fresh render — and only then", () => {
  const off = [SNAPSHOT_FLAG, "off"];
  // The reported case: role A recorded, role B passed.
  assert.deepEqual(snapshotArgs({ resuming: true, appended: "role B", recorded: ["base", "role A"] }), off);
  // Unchanged: keep the record (and its byte-stable cache prefix).
  assert.deepEqual(snapshotArgs({ resuming: true, appended: "role A", recorded: ["base", "role A"] }), []);
  // A fresh conversation records the current text by itself.
  assert.deepEqual(snapshotArgs({ resuming: false, appended: "role B", recorded: ["base", "role A"] }), []);
  // Nothing recorded yet: the first request records the current text.
  assert.deepEqual(snapshotArgs({ resuming: true, appended: "role B", recorded: null }), []);
  // No text of ours to compare.
  assert.deepEqual(snapshotArgs({ resuming: true, appended: null, recorded: ["base"] }), []);
  // A section that merely CONTAINS ours is not ours: an exact section match.
  assert.deepEqual(snapshotArgs({ resuming: true, appended: "role", recorded: ["base", "role A"] }), off);
});

test("the record is read backwards across chunks, byte-safe, from a real file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snap-"));
  try {
    const f = path.join(dir, "t.jsonl");
    // A multi-byte role, then more than one read chunk (1 MiB) of later lines,
    // so the record line is reached only after several backwards reads and the
    // chunk boundaries fall inside lines full of multi-byte characters.
    const role = "Rôle — répondre à l’équipe ✓";
    const filler = Array.from({ length: 3000 }, (_, i) => msg(`ligne ${i} ` + "é".repeat(400))).join("\n");
    fs.writeFileSync(f, [snap(["old"]), snap(["base", role]), filler, ""].join("\n"));
    assert.ok(fs.statSync(f).size > 2 << 20);
    assert.deepEqual(readRecordedPrompt(f), ["base", role]);
    // No record at all.
    fs.writeFileSync(f, msg("hello") + "\n");
    assert.equal(readRecordedPrompt(f), null);
    // Absent file.
    assert.equal(readRecordedPrompt(path.join(dir, "missing.jsonl")), null);
    // A transcript turned into a symlink to a device is never read.
    const link = path.join(dir, "dev.jsonl");
    fs.symlinkSync("/dev/zero", link);
    assert.equal(readRecordedPrompt(link), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the flag is passed only to a claude that knows it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snapbin-"));
  try {
    const yes = path.join(dir, "new");
    const no = path.join(dir, "old");
    // The name straddles the 4 MiB read boundary in the first binary.
    const pad = Buffer.alloc((4 << 20) - 10, 0);
    fs.writeFileSync(yes, Buffer.concat([pad, Buffer.from(`x ${SNAPSHOT_FLAG} <on|off>`)]));
    fs.writeFileSync(no, Buffer.concat([pad, Buffer.from("--system-prompt-file")]));
    assert.equal(claudeSupportsSnapshotFlag(yes), true);
    assert.equal(claudeSupportsSnapshotFlag(no), false);
    assert.equal(claudeSupportsSnapshotFlag(path.join(dir, "absent")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the spawn derives the flag from the transcript, after merging, and checks the binary", () => {
  const src = fs.readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("function makePilot("), src.indexOf("new PtyPilot({", src.indexOf("function makePilot(")));
  assert.match(fn, /appendedPromptOf\(mergedArgs\)/, "compare against the MERGED prompt, the one Claude Code records");
  assert.match(fn, /readRecordedPrompt\(sessionFilePath\(cwd, id, agentStateHome\(/, "read the transcript where the agent writes it");
  assert.match(fn, /claudeSupportsSnapshotFlag\(claudePath\)/);
  assert.match(fn, /const fullArgs = \[\.\.\.mergedArgs, \.\.\.snapArgs\]/);
  assert.match(fn, /args: fullArgs/);
});
