// The WhatsApp panel's whole decision: what ONE link state shows.
//
// Loaded as is by the browser (ESM, bridged on `window`) and imported by the
// node/tsx tests, like public/notify.js. It knows nothing of the DOM: it is
// handed the server's view (`GET /whatsapp`, shaped by `linkView` in
// src/wa-link.ts) and returns a tone, a status line, the blocks to show and
// the buttons to offer. index.html only toggles elements by those names.
//
// The panel shows exactly one state at a time, and every state must be the
// truth: an unknown or missing view is UNAVAILABLE, never "Not linked" — a
// Link button over a state we do not understand would be a door that 409s.

/** "6 min ago", from `now` — the panel re-renders on every poll, so this stays live. */
export function agoText(at, now) {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "less than a minute ago";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

function inText(ms) {
  const m = Math.max(0, Math.ceil(ms / 60_000));
  return m <= 1 ? "less than a minute" : `${m} min`;
}

function who(account) {
  if (!account) return "an unknown account";
  const name = account.name ? String(account.name) : "";
  const phone = account.phone ? `+${String(account.phone).replace(/^\+/, "")}` : "";
  if (name && phone) return `${name} · ${phone}`;
  return name || phone || "an unknown account";
}

/**
 * @param {Record<string, any> | null | undefined} view
 * @param {number} now
 * @returns {{ tone: "off"|"wait"|"ok"|"err", status: string, blocks: string[], actions: string[], text: Record<string, string> }}
 */
export function waPanelModel(view, now) {
  const v = view && typeof view === "object" ? view : {};
  const m = phaseModel(v, now);
  // A stored session is the account's credential: whatever the phase says —
  // unavailable included, where agents may run as the server's own user — the
  // admin must be able to delete it. Linking is the one exception (Cancel
  // already removes what it made).
  if (v.stored === true && v.phase !== "linking" && !m.actions.includes("unlink")) m.actions.push("unlink");
  return m;
}

/** Measured: a cold `npm ci` of the pinned tree, on disk. Said before the
 *  first Link, so a person knows what that click fetches. */
const LIB_SIZE = "about 35 MB";

function phaseModel(v, now) {
  switch (v.phase) {
    case "unlinked": {
      // The library is installed on demand: the first Link fetches it first.
      if (v.library === "absent" || v.library === "stale")
        return {
          tone: "off",
          status: "Not linked",
          blocks: ["intro", "download", "warning"],
          actions: ["link"],
          text: {
            download:
              v.library === "stale"
                ? `This release pins another version of the WhatsApp library: Link downloads it first (${LIB_SIZE}) — it can take a minute.`
                : `The first Link downloads the WhatsApp library (${LIB_SIZE}, pinned by this release) — it can take a minute.`,
          },
        };
      return { tone: "off", status: "Not linked", blocks: ["intro", "warning"], actions: ["link"], text: {} };
    }

    case "installing":
      // No action: a click here could only start the same install again.
      return {
        tone: "wait",
        status: "Installing the WhatsApp library…",
        blocks: v.account ? ["identity", "installing"] : ["installing"],
        actions: [],
        text: {
          ...(v.account ? { identity: who(v.account) } : {}),
          installing: `Downloading the pinned WhatsApp library with npm (started ${agoText(v.startedAt, now)}) — it can take a minute. ${
            v.then === "resume" ? "The stored session reconnects once it is done." : "The QR code follows once it is done."
          }`,
        },
      };

    case "linking": {
      const left = typeof v.expiresAt === "number" ? ` · expires in ${inText(v.expiresAt - now)}` : "";
      if (typeof v.qrError === "string" && v.qrError)
        // A code exists but cannot be drawn: say so now, not after three minutes.
        return { tone: "err", status: "A code is ready but cannot be shown" + left, blocks: ["reason"], actions: ["cancel"], text: { reason: v.qrError } };
      const hasQr = typeof v.qrSvg === "string" && v.qrSvg !== "";
      return {
        tone: "wait",
        status: (hasQr ? "Scan this code with WhatsApp" : "Linking — waiting for a code…") + left,
        blocks: hasQr ? ["qr", "steps"] : ["steps"],
        actions: ["cancel"],
        text: {},
      };
    }

    case "connected":
      return {
        tone: "ok",
        status: "Connected",
        blocks: ["identity", "since", "warning"],
        actions: ["unlink"],
        text: {
          identity: who(v.account),
          since: `linked ${agoText(v.linkedAt, now)} · connected ${agoText(v.connectedAt, now)}`,
        },
      };

    case "reconnecting":
      return {
        tone: "wait",
        status: "Reconnecting",
        blocks: ["identity", "lost", "warning"],
        actions: ["unlink"],
        text: {
          identity: who(v.account),
          // Attempt 0 is a boot resuming the stored session: nothing was lost.
          lost: v.attempt > 0 ? `connection lost ${agoText(v.lostAt, now)}, retrying` : "connecting with the stored session…",
        },
      };

    case "logged-out":
      return {
        tone: "err",
        status: "Unlinked remotely",
        blocks: v.account ? ["identity", "removed"] : ["removed"],
        actions: ["relink", "unlink"],
        text: {
          ...(v.account ? { identity: who(v.account) } : {}),
          removed: `${v.detail ? String(v.detail) : "the session was closed by WhatsApp"} (${agoText(v.at, now)}). Nothing is received any more.`,
        },
      };

    case "halted":
      if (v.cause === "library")
        return {
          tone: "err",
          status: "WhatsApp library needed",
          blocks: v.account ? ["identity", "reason"] : ["reason"],
          actions: v.account ? ["install", "relink"] : ["install"],
          text: {
            ...(v.account ? { identity: who(v.account) } : {}),
            reason: `${typeof v.reason === "string" && v.reason ? v.reason : "the WhatsApp library is not available"} (${agoText(v.at, now)}).`,
          },
        };
      return {
        tone: "err",
        status: v.cause === "crash" ? "Stopped after a crash" : v.cause === "error" ? "Stopped — something failed" : "Stopped",
        blocks: v.account ? ["identity", "reason"] : ["reason"],
        actions: ["retry", "relink"],
        text: {
          ...(v.account ? { identity: who(v.account) } : {}),
          reason: `${typeof v.reason === "string" && v.reason ? v.reason : "the link stopped"} (${agoText(v.at, now)}). Nothing is retried on its own.`,
        },
      };

    case "unavailable":
    default:
      return {
        tone: "err",
        status: "Unavailable",
        blocks: ["reason"],
        actions: [],
        text: { reason: typeof v.reason === "string" && v.reason ? v.reason : "the WhatsApp state could not be read" },
      };
  }
}

/**
 * The guest door block: shown once a number is linked, below the state. Same
 * model as Telegram's open DMs — a restricted group and a profile, both or
 * nothing — with one switch, because WhatsApp has no board and no owner: the
 * door is open (`dm-only`) or shut. The group list is the server's, per
 * caller: a group this admin is not a member of is never in it.
 *
 * @param {Record<string, any> | null | undefined} view `GET /whatsapp`
 * @returns {{ show: boolean, on: boolean, group: string, profile: string, canOpen: boolean, note: string }}
 */
export function waGuestsModel(view) {
  const v = view && typeof view === "object" ? view : {};
  const linked = ["connected", "reconnecting", "halted", "logged-out"].includes(v.phase) && !!v.account;
  const g = v.guests && typeof v.guests === "object" ? v.guests : {};
  const groups = Array.isArray(v.guestGroups) ? v.guestGroups : [];
  const on = g.mode === "dm-only";
  const group = typeof g.group === "string" ? g.group : "";
  const profile = typeof g.profile === "string" ? g.profile : "";
  const groupName = groups.find((x) => x && x.id === group)?.name || "that group";
  const canOpen = groups.length > 0;
  const note = !canOpen
    ? "You need a restricted group first (Groups panel) — and that needs the privileged deployment. Only its members will ever see these conversations."
    : on
      ? `Anyone who writes to this number gets an agent of their own on “${profile}”, in “${groupName}”. It runs under that group's own Unix user, and only its members read those conversations — you included, from this cockpit. Nothing a guest types runs as a command.`
      : "Shut: a message to this number gets no reply and starts nothing — for new and known senders alike. Existing agents are kept and answer again once it is open.";
  return { show: linked, on, group, profile, canOpen, note };
}

/**
 * The allowlist form (`PUT /whatsapp/allow`, src/wa-allow.ts): what the two
 * fields hold and what the line under them says. Shown with the guest door;
 * the server sends `allow` to a person's browser only.
 *
 * @param {Record<string, any> | null | undefined} view `GET /whatsapp`
 * @returns {{ show: boolean, numbers: string, message: string, note: string }}
 */
export function waAllowModel(view) {
  const v = view && typeof view === "object" ? view : {};
  const a = v.allow && typeof v.allow === "object" ? v.allow : null;
  const list = a && Array.isArray(a.numbers) ? a.numbers.filter((n) => typeof n === "string" && n) : [];
  const message = a && typeof a.message === "string" ? a.message : "";
  const note = !list.length
    ? "No list: every number that writes gets an agent (within the door's limits). Add numbers to admit only those."
    : `Only ${list.length === 1 ? "this number" : `these ${list.length} numbers`} reach an agent. Any other number gets nothing started, ${
        message ? "and the message below — once a day at most." : "and no answer (no message set)."
      } A sender whose number WhatsApp hides is treated as not listed.`;
  return { show: !!a, numbers: list.map((n) => `+${n}`).join("\n"), message, note };
}

/**
 * The senders the allowlist turned away (`refused` in `GET /whatsapp`, from
 * src/wa-refused.ts), as the panel lists them: most recent first, a number
 * shown with its `+` and offered to the list, a hidden number said as such
 * (nothing to add — the list holds numbers).
 *
 * @param {Record<string, any> | null | undefined} view `GET /whatsapp`
 * @param {number} now
 * @returns {{ show: boolean, rows: { phone: string | null, who: string, detail: string }[] }}
 */
export function waRefusedModel(view, now) {
  const v = view && typeof view === "object" ? view : {};
  const list = Array.isArray(v.refused) ? v.refused.filter((r) => r && typeof r === "object") : [];
  const rows = list.map((r) => {
    const phone = typeof r.phone === "string" && r.phone ? r.phone : null;
    const name = typeof r.name === "string" && r.name ? r.name : "";
    const num = phone ? `+${phone}` : "number hidden by WhatsApp";
    const n = Number(r.count) || 1;
    return {
      phone,
      who: name ? `${num} · ${name}` : num,
      detail: `${n} message${n === 1 ? "" : "s"} · last ${agoText(Number(r.last) || now, now)}`,
    };
  });
  return { show: rows.length > 0, rows };
}

/**
 * A reconnect shorter than this is the link working as designed — WhatsApp
 * drops idle sockets and the link takes them back on its own — so it earns no
 * banner. Past it, the number is not receiving and someone should know.
 */
export const WA_BANNER_GRACE_MS = 2 * 60_000;

/**
 * The top-of-page strip that tells an admin the WhatsApp link is down while
 * the panel is CLOSED — the panel only says it to someone who opens it, and a
 * dead link is silent by nature: strangers write and nobody answers.
 *
 * Only a number that WAS linked can be down: unlinked, linking, installing and
 * unavailable (no WhatsApp on this instance at all) are not an outage. `key`
 * names THIS outage (phase + its instant), so a dismissal lasts until the next
 * one rather than for good.
 *
 * @param {Record<string, any> | null | undefined} view `GET /whatsapp`
 * @param {number} now the server's clock (`view.now`)
 * @returns {{ key: string, tone: "wait"|"err", text: string } | null}
 */
export function waBanner(view, now) {
  const v = view && typeof view === "object" ? view : {};
  const acct = v.account ? ` (${who(v.account)})` : "";
  switch (v.phase) {
    case "reconnecting": {
      if (typeof v.lostAt !== "number" || now - v.lostAt < WA_BANNER_GRACE_MS) return null;
      return {
        key: `reconnecting:${v.lostAt}`,
        tone: "wait",
        text: `WhatsApp${acct} lost its connection ${agoText(v.lostAt, now)} and is still retrying — messages are not received meanwhile.`,
      };
    }
    case "logged-out":
      return {
        key: `logged-out:${v.at}`,
        tone: "err",
        text: `WhatsApp${acct} was unlinked ${agoText(v.at, now)} — nothing is received any more. Link it again from the WhatsApp panel.`,
      };
    case "halted":
      // A halt before any number was ever linked (the library missing at the
      // first Link) is a setup step, not an outage.
      if (!v.account && v.stored !== true) return null;
      return {
        key: `halted:${v.at}`,
        tone: "err",
        text: `WhatsApp${acct} stopped ${agoText(v.at, now)} and will not retry on its own — nothing is received. Open the WhatsApp panel to retry.`,
      };
    default:
      return null;
  }
}
