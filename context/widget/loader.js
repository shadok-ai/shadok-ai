/* shadok-ai web widget loader. Served by the instance as /widget.js?id=<widget>.
 * Draws a launcher button and, on first open, the chat frame. Keeps the
 * visitor's token in THIS page's storage (the frame has no storage of its own)
 * and hands it to the frame once, in answer to its hello. */
(function () {
  "use strict";
  var ID = "__WIDGET_ID__";
  var BASE = "__WIDGET_BASE__";
  var ACCENT = "__WIDGET_ACCENT__";
  var TITLE = "__WIDGET_TITLE__";
  if (window.__shadokWidgetLoaded) return;
  window.__shadokWidgetLoaded = true;
  var KEY = "shadok-widget:" + ID;
  var api = (window.shadokWidget = window.shadokWidget || {});
  var context = clean(api.context);
  var frame = null, panel = null, open = false, badge = null;

  function clean(c) {
    var out = {}, n = 0;
    if (!c || typeof c !== "object") return null;
    for (var k in c) if (typeof c[k] === "string" && /^[a-zA-Z0-9_]{1,32}$/.test(k) && n++ < 10) out[k] = c[k].slice(0, 200);
    return n ? out : null;
  }
  function stored() { try { return window.localStorage.getItem(KEY); } catch (e) { return null; } }
  function store(t) { try { window.localStorage.setItem(KEY, t); } catch (e) { /* private mode: this visit only */ } }
  function post(msg) {
    if (!frame || !frame.contentWindow) return;
    msg.shadokWidget = 1;
    // The frame's origin is opaque by design and cannot be named.
    frame.contentWindow.postMessage(msg, "*");
  }
  function css(el, rules) { for (var k in rules) el.style[k] = rules[k]; return el; }
  function narrow() { return window.innerWidth < 480; }
  function place() {
    if (!panel) return;
    if (narrow()) css(panel, { right: "0", bottom: "0", width: "100%", height: "100%", borderRadius: "0" });
    else css(panel, { right: "20px", bottom: "88px", width: "380px", height: "min(600px, calc(100% - 110px))", borderRadius: "14px" });
  }
  function build() {
    panel = css(document.createElement("div"), {
      position: "fixed", zIndex: "2147483000", background: "#fff", overflow: "hidden",
      boxShadow: "0 12px 40px rgba(0,0,0,.25)", display: "none",
    });
    frame = css(document.createElement("iframe"), { width: "100%", height: "100%", border: "0" });
    frame.title = TITLE;
    frame.src = BASE + "/widget/frame?w=" + encodeURIComponent(ID);
    panel.appendChild(frame);
    document.body.appendChild(panel);
    place();
  }
  function show(on) {
    open = on;
    if (on && !panel) build();
    if (panel) panel.style.display = on ? "block" : "none";
    if (on) { badge.style.display = "none"; post({ type: "shown" }); }
  }
  api.open = function () { show(true); };
  api.close = function () { show(false); };
  api.setContext = function (c) { context = clean(c); post({ type: "context", context: context || {} }); };

  window.addEventListener("message", function (e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var m = e.data;
    if (!m || m.shadokWidget !== 1) return;
    if (m.type === "hello") post({ type: "init", token: stored(), context: context, page: location.href.slice(0, 200) });
    else if (m.type === "token" && typeof m.token === "string") store(m.token);
    else if (m.type === "close") show(false);
    else if (m.type === "unread" && !open) badge.style.display = "block";
  });
  window.addEventListener("resize", place);

  function start() {
    var button = css(document.createElement("button"), {
      position: "fixed", right: "20px", bottom: "20px", zIndex: "2147483000", width: "56px", height: "56px",
      borderRadius: "50%", border: "0", background: ACCENT, color: "#fff", cursor: "pointer",
      boxShadow: "0 6px 20px rgba(0,0,0,.25)", padding: "0",
    });
    button.type = "button";
    button.setAttribute("aria-label", TITLE);
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "26");
    svg.setAttribute("height", "26");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("fill", "currentColor");
    path.setAttribute("d", "M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z");
    svg.appendChild(path);
    button.appendChild(svg);
    badge = css(document.createElement("span"), {
      position: "absolute", top: "2px", right: "2px", width: "14px", height: "14px", borderRadius: "50%",
      background: "#e53e3e", border: "2px solid #fff", display: "none",
    });
    button.appendChild(badge);
    button.addEventListener("click", function () { show(!open); });
    document.body.appendChild(button);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
