// AskUserQuestion bench against a REAL claude, driven through a shadok server.
//
// Unit tests run the dialog code against screens; this runs it against the CLI
// itself, which is the only way to find out what its keys actually do in a
// given release (the free-text field, the multi-select "Submit" row and the
// Enter-toggles-a-box behaviour were all found here, not in a unit test).
//
// Every scenario prompts the agent to call AskUserQuestion with an exact input,
// answers it with the same WebSocket messages the web client sends (`choose`,
// `toggle`, `confirm`, `freetext`), then compares the answer the CLI wrote in
// its tool result with the one intended.
//
// Usage — spawn a throwaway agent, then point the bench at it:
//   node ~/.claude/skills/shadok-ai-agents/pilotctl.mjs spawn --cwd /tmp/askbench --name ask-bench
//   SHADOK_PORT=3789 node debug/ask-bench.mjs <sessionId> /tmp/askbench
// Env: ONLY=<regex> runs matching scenarios, REPS=<n> repeats them (flakiness),
// SHADOK_SESSION_KEY authenticates as an agent (the scripts' usual header).
// Each scenario costs a short model turn. Close the agent when done.
import WebSocket from "ws";
const [sid, cwd] = process.argv.slice(2);
const only = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
const REPS = parseInt(process.env.REPS || "1", 10);
const PORT = process.env.BPORT || process.env.SHADOK_PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { "x-shadok-session-key": process.env.SHADOK_SESSION_KEY } });
let screen = ""; const q = []; let waiters = [];
ws.on("message", (d) => {
  const m = JSON.parse(d);
  if (m.type === "screen") { screen = m.text ?? m.screen ?? screen; return; }
  if (["tokens", "context", "history", "version", "profile", "working", "stream-tool", "prompt-echo"].includes(m.type)) return;
  q.push({ ...m, at: Date.now() }); waiters.forEach((w) => w()); });
await new Promise((r) => ws.on("open", r));
ws.send(JSON.stringify({ type: "start", origin: "web", resume: sid, cwd }));
const send = (m) => ws.send(JSON.stringify(m));
async function next(types, ms = 90000) {
  const end = Date.now() + ms;
  for (;;) {
    const i = q.findIndex((m) => types.includes(m.type));
    if (i >= 0) return q.splice(0, i + 1).pop();
    if (Date.now() > end) return { type: "TIMEOUT" };
    await new Promise((r) => { waiters.push(r); setTimeout(r, 500); }); waiters = [];
  }
}
await next(["ready"], 15000); await sleep(800); q.length = 0;
const tail = (n = 14) => screen.split("\n").filter((l) => l.trim()).slice(-n).join("\n");
function answersOf(events) {
  return events.filter((m) => m.type === "stream-result" && /answered|declined|clarif|rejected|chat/i.test(m.text)).map((m) => m.text);
}
async function ask(input) {
  q.length = 0;
  send({ type: "prompt", text: `UI test bench. Call the AskUserQuestion tool exactly once with this exact input (JSON): ${JSON.stringify(input)}\nAfter the tool returns, reply with exactly one line: DONE. Do not ask anything else, do not call any other tool.` });
  return next(["dialog", "turn-done", "error"], 120000);
}
/** Drain until turn-done (or a dialog), keeping everything seen. */
async function settle(ms = 60000) {
  const seen = []; const end = Date.now() + ms;
  for (;;) {
    const m = await next(["dialog", "turn-done", "error", "stream-result", "stream-text"], Math.max(1000, end - Date.now()));
    seen.push(m);
    if (["dialog", "turn-done", "error", "TIMEOUT"].includes(m.type)) return seen;
  }
}
const results = [];
function record(name, ok, detail) { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "\n      " + detail.replace(/\n/g, "\n      ")}`); }
async function cleanup() {
  // Leave no question pending for the next scenario: Escape until the box is idle.
  for (let i = 0; i < 4 && /Esc to cancel|Enter to select|Submit answers/.test(tail(6)); i++) { send({ type: "key", key: "escape" }); await sleep(1200); }
  await settle(15000).catch(() => {}); q.length = 0;
}
const fmt = (d) => d && d.type === "dialog" ? `dialog q=${JSON.stringify(d.question)} opts=${JSON.stringify(d.options.map((o) => o.n + "." + o.label + (o.checked ? "[x]" : "")))} multi=${d.multi}` : JSON.stringify(d).slice(0, 300);

const Q = (question, header, labels, multiSelect = false, extra = {}) => ({ question, header, multiSelect, options: labels.map((l) => (typeof l === "string" ? { label: l, description: l + " desc" } : l)), ...extra });
const SC = [];
const sc = (name, fn) => SC.push({ name, fn });

// ---- single question, single select
for (const n of [1, 2]) sc(`single-choose-${n}`, async () => {
  const d = await ask({ questions: [Q("Pick a fruit?", "Fruit", ["Apple", "Banana"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  send({ type: "choose", n });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [a.includes(`="${["Apple", "Banana"][n - 1]}"`) && ev.at(-1).type === "turn-done", a + "\nlast=" + fmt(ev.at(-1))];
});
sc("single-4-options-choose-4", async () => {
  const d = await ask({ questions: [Q("Pick a planet?", "Planet", ["Mercury", "Venus", "Earth", "Mars"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  send({ type: "choose", n: 4 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [a.includes('="Mars"'), a + "\nlast=" + fmt(ev.at(-1))];
});
sc("single-freetext", async () => {
  const d = await ask({ questions: [Q("Pick a city?", "City", ["Paris", "Rome"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const ft = d.options.find((o) => /^type something/i.test(o.label));
  if (!ft) return [false, "no Type something option: " + fmt(d)];
  send({ type: "freetext", n: ft.n, text: "Berlin, Germany" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [a.includes('="Berlin, Germany"'), a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(8)];
});
sc("single-freetext-unicode", async () => {
  const d = await ask({ questions: [Q("Ton avis ?", "Avis", ["Oui", "Non"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const ft = d.options.find((o) => /^type something/i.test(o.label));
  if (!ft) return [false, "no Type something option: " + fmt(d)];
  const text = `ça veut dire quoi "devant ce hostname" ? — é à ü 🙂`;
  send({ type: "freetext", n: ft.n, text });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [a.includes(text), a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(8)];
});
sc("single-chat-about-this", async () => {
  const d = await ask({ questions: [Q("Deploy now?", "Deploy", ["Yes", "No"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const ch = d.options.find((o) => /chat about this/i.test(o.label));
  if (!ch) return [false, "no Chat about this: " + fmt(d)];
  send({ type: "choose", n: ch.n });
  const ev = await settle();
  const last = ev.at(-1);
  // Expected: the dialog goes away and the turn ends (the agent gets a "wants to chat" result).
  return [last.type === "turn-done", answersOf(ev).join(" | ") + "\nlast=" + fmt(last) + "\n" + tail(8)];
});
// ---- multi-select, single question
sc("multi-toggle-1-3-confirm", async () => {
  let d = await ask({ questions: [Q("Which toppings?", "Toppings", ["Cheese", "Ham", "Olives"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  if (!d.multi) return [false, "not multi: " + fmt(d)];
  for (const n of [1, 3]) { send({ type: "toggle", n }); d = await next(["dialog", "turn-done", "error"], 15000); if (d.type !== "dialog") return [false, `after toggle ${n}: ` + fmt(d)]; }
  const checked = d.options.filter((o) => o.checked).map((o) => o.n).join(",");
  send({ type: "confirm" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [checked === "1,3" && /Cheese, Olives|Cheese,Olives/.test(a) && ev.at(-1).type === "turn-done", `checked=${checked} ` + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(8)];
});
sc("multi-toggle-untoggle", async () => {
  let d = await ask({ questions: [Q("Which days?", "Days", ["Mon", "Tue", "Wed"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  for (const n of [2, 3, 2]) { send({ type: "toggle", n }); d = await next(["dialog", "turn-done", "error"], 15000); if (d.type !== "dialog") return [false, `after toggle ${n}: ` + fmt(d)]; }
  send({ type: "confirm" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="Wed"/.test(a), a + "\nlast=" + fmt(ev.at(-1))];
});
sc("multi-freetext", async () => {
  let d = await ask({ questions: [Q("Which languages?", "Langs", ["Go", "Rust"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const ft = d.options.find((o) => /^type something/i.test(o.label));
  if (!ft) return [false, "no Type something in multi: " + fmt(d)];
  send({ type: "toggle", n: 1 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "freetext", n: ft.n, text: "Zig" }); d = await next(["dialog", "turn-done", "error", "stream-result"], 30000);
  if (d.type === "dialog") { send({ type: "confirm" }); }
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/Go/.test(a) && /Zig/.test(a), "after freetext=" + fmt(d) + "\n" + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
// ---- multi-question forms
sc("form-2-single", async () => {
  let d = await ask({ questions: [Q("First pick?", "First", ["A1", "A2"]), Q("Second pick?", "Second", ["B1", "B2"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  send({ type: "choose", n: 2 }); d = await next(["dialog", "turn-done", "error"], 30000);
  if (d.type !== "dialog" || !/Second/.test(d.question)) return [false, "after Q1: " + fmt(d) + "\n" + tail(10)];
  send({ type: "choose", n: 1 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="A2"/.test(a) && /="B1"/.test(a) && ev.at(-1).type === "turn-done", a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("form-single-then-multi", async () => {
  let d = await ask({ questions: [Q("Size?", "Size", ["Small", "Large"]), Q("Extras?", "Extras", ["Sugar", "Milk", "Ice"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  send({ type: "choose", n: 1 }); d = await next(["dialog", "turn-done", "error"], 30000);
  if (d.type !== "dialog" || !d.multi) return [false, "after Q1: " + fmt(d) + "\n" + tail(10)];
  send({ type: "toggle", n: 2 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "toggle", n: 3 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "confirm" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="Small"/.test(a) && /Milk/.test(a) && /Ice/.test(a) && !/Sugar/.test(a) && ev.at(-1).type === "turn-done", a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("form-multi-then-single", async () => {
  let d = await ask({ questions: [Q("Extras?", "Extras", ["Sugar", "Milk"], true), Q("Size?", "Size", ["Small", "Large"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  send({ type: "toggle", n: 1 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "confirm" }); d = await next(["dialog", "turn-done", "error"], 30000);
  if (d.type !== "dialog" || !/Size/.test(d.question)) return [false, "after Q1 confirm: " + fmt(d) + "\n" + tail(10)];
  send({ type: "choose", n: 2 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/Sugar/.test(a) && /="Large"/.test(a) && ev.at(-1).type === "turn-done", a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("form-freetext-then-single", async () => {
  let d = await ask({ questions: [Q("Name?", "Name", ["Alice", "Bob"]), Q("Role?", "Role", ["Dev", "Ops"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const ft = d.options.find((o) => /^type something/i.test(o.label));
  send({ type: "freetext", n: ft.n, text: "Carol" }); d = await next(["dialog", "turn-done", "error"], 30000);
  if (d.type !== "dialog" || !/Role/.test(d.question)) return [false, "after Q1 freetext: " + fmt(d) + "\n" + tail(10)];
  send({ type: "choose", n: 2 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="Carol"/.test(a) && /="Ops"/.test(a) && ev.at(-1).type === "turn-done", a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("form-3-questions", async () => {
  let d = await ask({ questions: [Q("One?", "One", ["x1", "y1"]), Q("Two?", "Two", ["x2", "y2"]), Q("Three?", "Three", ["x3", "y3"])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  for (const [n, want] of [[1, "Two"], [2, "Three"]]) { send({ type: "choose", n }); d = await next(["dialog", "turn-done", "error"], 30000); if (d.type !== "dialog" || !d.question.includes(want)) return [false, `expected ${want}: ` + fmt(d) + "\n" + tail(10)]; }
  send({ type: "choose", n: 1 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="x1"/.test(a) && /="y2"/.test(a) && /="x3"/.test(a), a + "\nlast=" + fmt(ev.at(-1))];
});
// ---- previews
sc("single-preview", async () => {
  const d = await ask({ questions: [Q("Which layout?", "Layout", [{ label: "Grid", description: "cards", preview: "+----+----+\n| a  | b  |\n+----+----+" }, { label: "List", description: "rows", preview: "- a\n- b\n- c" }])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const labels = d.options.map((o) => o.label).join("|");
  send({ type: "choose", n: 2 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="List"/.test(a) && !/\+---|\| a/.test(labels), "labels=" + labels + "\n" + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("preview-no-freetext", async () => {
  // A preview dialog has no "Type something" (it offers notes instead): the card
  // must not invent one, and the labels must not absorb the preview column.
  const d = await ask({ questions: [Q("Which theme?", "Theme", [{ label: "Dark", description: "d", preview: "#000 on #fff" }, { label: "Light", description: "l", preview: "#fff on #000" }])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const labels = d.options.map((o) => o.label).join("|");
  send({ type: "choose", n: 1 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [labels === "Dark|Light" && /="Dark"/.test(a), "labels=" + labels + "\n" + a + "\nlast=" + fmt(ev.at(-1))];
});
sc("long-descriptions", async () => {
  const long = "This description is deliberately long so that it wraps over several lines of the terminal, which is where option parsing tends to go wrong when hints are glued together or split.";
  const d = await ask({ questions: [Q("A question whose text is also rather long, to check that the wrapped question still comes out whole in the card?", "Long", [{ label: "First long one", description: long }, { label: "Second long one", description: long }])] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const okParse = d.options.length >= 2 && d.options[0].label === "First long one" && d.options[1].label === "Second long one" && /whole in the card\?$/.test(d.question);
  send({ type: "choose", n: 2 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [okParse && /="Second long one"/.test(a), fmt(d) + "\n" + a];
});

sc("preview-4-options-choose-3", async () => {
  const mk = (l, i) => ({ label: l, description: l + " option", preview: `## ${l}\n\n| col | val |\n|-----|-----|\n| a   | ${i} |\n\nSome prose for ${l} that is long enough to wrap inside the preview column.` });
  const d = await ask({ questions: [Q("Which plan?", "Plan", ["Basic", "Plus", "Pro", "Max"].map(mk))] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const labels = d.options.map((o) => o.n + "." + o.label + " ~ " + o.hint).join(" | ");
  const clean = ["Basic", "Plus", "Pro", "Max"].every((l, i) => d.options[i]?.label === l);
  send({ type: "choose", n: 3 });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [clean && /="Pro"/.test(a), "parsed=" + labels + "\n" + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(16)];
});
sc("form-preview-then-multi", async () => {
  let d = await ask({ questions: [Q("Which chart?", "Chart", [{ label: "Bars", description: "b", preview: "███\n██\n█" }, { label: "Lines", description: "l", preview: "/\\/\\" }]), Q("Which axes?", "Axes", ["X", "Y", "Z"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  const l1 = d.options.map((o) => o.label).join("|");
  send({ type: "choose", n: 1 }); d = await next(["dialog", "turn-done", "error"], 30000);
  if (d.type !== "dialog" || !d.multi) return [false, "after Q1 (labels " + l1 + "): " + fmt(d) + "\n" + tail(12)];
  send({ type: "toggle", n: 1 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "toggle", n: 2 }); d = await next(["dialog", "turn-done", "error"], 15000);
  send({ type: "confirm" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [/="Bars"/.test(a) && /X/.test(a) && /Y/.test(a), "q1labels=" + l1 + "\n" + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});
sc("multi-4-options-all", async () => {
  let d = await ask({ questions: [Q("Which envs?", "Envs", ["dev", "staging", "prod", "test"], true)] });
  if (d.type !== "dialog") return [false, "no dialog: " + fmt(d)];
  for (const n of [1, 2, 3, 4]) { send({ type: "toggle", n }); d = await next(["dialog", "turn-done", "error"], 15000); if (d.type !== "dialog") return [false, `after toggle ${n}: ` + fmt(d)]; }
  const checked = d.options.filter((o) => o.checked).map((o) => o.n).join(",");
  send({ type: "confirm" });
  const ev = await settle(); const a = answersOf(ev).join(" | ");
  return [checked === "1,2,3,4" && ["dev", "staging", "prod", "test"].every((x) => a.includes(x)), "checked=" + checked + " " + a + "\nlast=" + fmt(ev.at(-1)) + "\n" + tail(10)];
});

for (let rep = 0; rep < REPS; rep++) for (const s of SC) {
  if (only && !only.test(s.name)) continue;
  const name = REPS > 1 ? `${s.name}#${rep + 1}` : s.name;
  try { const [ok, detail] = await s.fn(); record(name, ok, detail); }
  catch (e) { record(name, false, "threw " + e.stack); }
  await cleanup();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
ws.close(); process.exit(0);
