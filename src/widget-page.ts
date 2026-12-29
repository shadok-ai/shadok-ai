import type { Widget } from "./widgets.js";

/**
 * What the instance serves to a website that embeds a widget: the frame page's
 * policy, and the two templates (`context/widget/`) with their markers filled.
 * Pure — the routes read the files and call these.
 *
 * See docs/superpowers/specs/2026-11-30-web-widget-door-design.md, decisions 2 and 9.
 */

/**
 * The chat frame's Content-Security-Policy.
 *
 * - `sandbox` WITHOUT `allow-same-origin` is the load-bearing token: the frame
 *   is served by the cockpit's own host, and this gives it an opaque origin
 *   whether it is embedded or opened directly — no cockpit cookie, no cockpit
 *   storage, and a socket that presents `Origin: null`. It is a response
 *   header because an iframe's `sandbox` attribute is the embedder's to omit.
 * - `frame-ancestors` is what makes the widget's site list real for a browser.
 *   It stops a copied snippet; it does not stop a program, which renders no
 *   frame (that is the ticket's and the ceiling's job).
 * - Sources are named by explicit host, never `'self'`: what `'self'` matches
 *   from an opaque origin differs between browsers.
 * - No `unsafe-inline` anywhere, styles included: the page carries one
 *   nonce'd stylesheet and sets the rest through the CSSOM.
 * - The two `allow-popups` tokens let a link in an answer open in a new tab,
 *   outside the sandbox; nothing else is granted.
 */
export function widgetFrameCsp(input: { nonce: string; origins: readonly string[]; socketOrigin: string }): string {
  return [
    "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
    `frame-ancestors ${input.origins.length ? input.origins.join(" ") : "'none'"}`,
    "default-src 'none'",
    `script-src 'nonce-${input.nonce}'`,
    `style-src 'nonce-${input.nonce}'`,
    `connect-src ${input.socketOrigin}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

/** A value as a JavaScript string's CONTENT (the template supplies the quotes).
 *  `<` is escaped too, so no value can close the script element it sits in. */
function jsText(v: string): string {
  return JSON.stringify(v).slice(1, -1).replace(/</g, "\\u003c");
}

function fill(template: string, values: Record<string, string>): string {
  // One pass over the template: a value containing another marker's name is
  // never expanded a second time.
  return template.replace(/__[A-Z_]+__/g, (m) => (m in values ? values[m] : m));
}

export function renderWidgetFrame(
  template: string,
  input: { nonce: string; widget: Pick<Widget, "id" | "origins">; ticket: string; socketUrl: string; version: string },
): string {
  return fill(template, {
    __CSP_NONCE__: input.nonce,
    __ASSET_V__: encodeURIComponent(input.version),
    __WIDGET_ID__: jsText(input.widget.id),
    __WIDGET_TICKET__: jsText(input.ticket),
    __WIDGET_WS__: jsText(input.socketUrl),
    __WIDGET_ORIGINS__: JSON.stringify(input.widget.origins).replace(/</g, "\\u003c"),
  });
}

/**
 * The same frame, opened at top level from a Telegram guest's `/web`
 * (src/web-link.ts). No widget, no ticket, no site: an empty widget id is what
 * tells the page it is a linked one, and it reads its code or key from its own
 * address. Served with `widgetFrameCsp` and NO origins, i.e.
 * `frame-ancestors 'none'` — the page is never embedded.
 */
export function renderLinkFrame(
  template: string,
  input: { nonce: string; socketUrl: string; version: string },
): string {
  return renderWidgetFrame(template, {
    nonce: input.nonce,
    widget: { id: "", origins: [] },
    ticket: "",
    socketUrl: input.socketUrl,
    version: input.version,
  });
}

export const WIDGET_DEFAULT_ACCENT = "#2b6cb0";

export function renderWidgetLoader(
  template: string,
  input: { widget: Pick<Widget, "id" | "title" | "accent">; base: string },
): string {
  return fill(template, {
    __WIDGET_ID__: jsText(input.widget.id),
    __WIDGET_BASE__: jsText(input.base),
    __WIDGET_ACCENT__: jsText(input.widget.accent ?? WIDGET_DEFAULT_ACCENT),
    __WIDGET_TITLE__: jsText(input.widget.title ?? "Chat"),
  });
}

/** Is this upgrade for the visitor socket (as opposed to the cockpit's `/ws`)? */
export function isWidgetSocketPath(url: string | undefined): boolean {
  return (url ?? "").split("?", 1)[0] === "/widget/ws";
}
