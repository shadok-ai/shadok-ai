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
  var frame = null, panel = null, open = false, badge = null, button = null, icons = null;
  // Motion is a nicety: none for a visitor who asked their system for less.
  var still = false;
  try { still = window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { /* old browser: animate */ }
  var EASE = still ? "none" : "opacity .2s ease, transform .22s cubic-bezier(.2,.8,.2,1), visibility .2s";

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
    else css(panel, { right: "20px", bottom: "92px", width: "384px", height: "min(620px, calc(100% - 116px))", borderRadius: "18px" });
    // On a phone the panel covers the launcher: the frame's own button closes it.
    if (button) button.style.display = open && narrow() ? "none" : "block";
  }
  function build() {
    panel = css(document.createElement("div"), {
      position: "fixed", zIndex: "2147483000", background: "#fff", overflow: "hidden",
      boxShadow: "0 18px 50px rgba(16,24,40,.22), 0 2px 8px rgba(16,24,40,.10)",
      transformOrigin: "bottom right", transition: EASE,
    });
    reveal(false);
    frame = css(document.createElement("iframe"), { width: "100%", height: "100%", border: "0" });
    frame.title = TITLE;
    frame.src = BASE + "/widget/frame?w=" + encodeURIComponent(ID);
    panel.appendChild(frame);
    document.body.appendChild(panel);
    place();
  }
  // Hidden without `display: none`, so opening and closing can be animated;
  // `visibility` keeps a closed panel out of the tab order and off the page.
  function reveal(on) {
    css(panel, {
      opacity: on ? "1" : "0", visibility: on ? "visible" : "hidden", pointerEvents: on ? "auto" : "none",
      transform: on ? "none" : "translateY(14px) scale(.97)",
    });
  }
  function show(on) {
    open = on;
    if (on && !panel) {
      build();
      // One frame at the closed state, or there is nothing to animate from.
      void panel.offsetHeight;
    }
    if (panel) reveal(on);
    if (icons) {
      css(icons[0], { opacity: on ? "0" : "1", transform: on ? "rotate(60deg) scale(.6)" : "none" });
      css(icons[1], { opacity: on ? "1" : "0", transform: on ? "none" : "rotate(-60deg) scale(.6)" });
    }
    place();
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
    var REST = "0 8px 24px rgba(16,24,40,.24), 0 2px 6px rgba(16,24,40,.12)";
    button = css(document.createElement("button"), {
      position: "fixed", right: "20px", bottom: "20px", zIndex: "2147483001", width: "58px", height: "58px",
      borderRadius: "50%", border: "0", background: ACCENT, color: "#fff", cursor: "pointer",
      boxShadow: REST, padding: "0", transition: still ? "none" : "transform .15s ease, box-shadow .15s ease",
    });
    button.type = "button";
    button.setAttribute("aria-label", TITLE);
    function lift(on) {
      css(button, { transform: on ? "translateY(-2px) scale(1.05)" : "none", boxShadow: on ? "0 12px 30px rgba(16,24,40,.30), 0 3px 8px rgba(16,24,40,.14)" : REST });
    }
    button.addEventListener("mouseenter", function () { lift(true); });
    button.addEventListener("mouseleave", function () { lift(false); });
    // Two icons in the same spot, cross-faded: a speech bubble when closed, a
    // chevron when open.
    var ns = "http://www.w3.org/2000/svg";
    function icon(d, stroke) {
      var svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("width", "26");
      svg.setAttribute("height", "26");
      svg.setAttribute("aria-hidden", "true");
      css(svg, { position: "absolute", left: "16px", top: "16px", transition: still ? "none" : "opacity .18s ease, transform .22s ease" });
      var path = document.createElementNS(ns, "path");
      path.setAttribute("d", d);
      if (stroke) {
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "2.4");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
      } else path.setAttribute("fill", "currentColor");
      svg.appendChild(path);
      button.appendChild(svg);
      return svg;
    }
    icons = [
      icon("M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", false),
      icon("M6 9l6 6 6-6", true),
    ];
    css(icons[1], { opacity: "0", transform: "rotate(-60deg) scale(.6)" });
    badge = css(document.createElement("span"), {
      position: "absolute", top: "1px", right: "1px", width: "15px", height: "15px", borderRadius: "50%",
      background: "#ef4444", border: "2px solid #fff", display: "none",
    });
    button.appendChild(badge);
    button.addEventListener("click", function () { show(!open); });
    document.body.appendChild(button);
  }
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
