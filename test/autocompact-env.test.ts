import { test } from "node:test";
import assert from "node:assert/strict";
import { autoCompactEnv, forcedEnv, spawnEnv, DEFAULT_AUTOCOMPACT_WINDOW } from "../src/session.js";
import { launcherScript } from "../src/tmux.js";

// Claude Code only offers its blocking "Autocompact now defaults to 400k"
// screen while CLAUDE_CODE_AUTO_COMPACT_WINDOW is unset, and the variable
// outranks every settings file — so setting it keeps agents at 1M AND keeps
// the screen off every agent.

test("by default every agent runs with a 1M auto-compact window", () => {
  assert.equal(DEFAULT_AUTOCOMPACT_WINDOW, "1000000");
  assert.deepEqual(autoCompactEnv({}), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000" });
});

test("the operator can pick another size, or hand the choice back to Claude Code", () => {
  assert.deepEqual(autoCompactEnv({ SHADOK_AUTOCOMPACT_WINDOW: "400000" }), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "400000" });
  assert.deepEqual(autoCompactEnv({ SHADOK_AUTOCOMPACT_WINDOW: "auto" }), {});
  assert.deepEqual(autoCompactEnv({ SHADOK_AUTOCOMPACT_WINDOW: " AUTO " }), {});
});

test("a value Claude Code would refuse keeps the default instead of being passed on", () => {
  for (const bad of ["", "abc", "50000", "-1", "1e6", "400k"]) {
    assert.deepEqual(autoCompactEnv({ SHADOK_AUTOCOMPACT_WINDOW: bad }), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "1000000" }, bad);
  }
});

test("it rides the forced layer, so it survives the CLAUDE* strip on both transports", () => {
  // PtyPilot: an inherited value from the server's own env is stripped, then re-asserted.
  const env = spawnEnv({ user: null }, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "200000" });
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, "1000000");
  // TmuxPilot: the launcher exports the forced layer after unsetting inherited vars.
  const { script } = launcherScript({ unset: ["CLAUDE_CODE_AUTO_COMPACT_WINDOW"], env: {}, forced: forcedEnv({}), bin: "claude", args: [] });
  assert.ok(script.indexOf("unset CLAUDE_CODE_AUTO_COMPACT_WINDOW") < script.indexOf("export CLAUDE_CODE_AUTO_COMPACT_WINDOW='1000000'"), script);
});
