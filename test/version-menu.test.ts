import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";

const HTML = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

test("the version menu is capped to the screen and scrolls inside", () => {
  // A fixed box is not scrolled by the page: once the list outgrew a laptop
  // screen, its last rows were out of reach.
  const rule = HTML.slice(HTML.indexOf("  #verMenu {"), HTML.indexOf("}", HTML.indexOf("  #verMenu {")));
  assert.match(rule, /max-height: calc\(100dvh - \d+px\)/);
  assert.match(rule, /overflow-y: auto/);
  assert.match(rule, /width: min\(\d+px, calc\(100vw - \d+px\)\)/);
});

test("the version menu is grouped into titled sections, every control id kept", () => {
  const menu = HTML.slice(HTML.indexOf('<div id="verMenu"'), HTML.indexOf('<div id="secretsOverlay"'));
  for (const t of ["Version", "Claude account", "New agents", "Notifications", "Voice notes", "Maintenance"])
    assert.match(menu, new RegExp(`<h3 class="vm-title"[^>]*>${t}</h3>`));
  for (const id of [
    "vmCurrent", "vmLatest", "autoUpdateChk", "updChannelSel", "vmAccount", "vmToken", "vmGaugeRow", "gaugeLoginBtn",
    "reloginBtn", "mtTokenReplaceBtn", "agentAuthBtn", "backendBtn", "instanceContextBtn", "permModeSel", "defModelSel",
    "ledgerChk", "muteInstanceChk", "pushChk", "pushTestBtn", "sttModelSel", "sttLangSel", "restartAllBtn", "reloadUpdatesBtn",
    "vmHint", "vmChannelHint", "vmModeHint", "vmModelHint", "vmLedgerHint", "vmMuteHint", "vmPushHint", "vmSttHint",
    "vmRestartHint", "vmReloadUpdatesHint",
  ])
    assert.match(menu, new RegExp(`id="${id}"`), id);
});
