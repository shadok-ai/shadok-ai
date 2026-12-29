import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import {
  loadChannels,
  upsertChannel,
  removeChannel,
  channelForTelegram,
  homeChannelForGeneral,
  loadTgGroup,
  saveTgGroup,
  loadTgOwner,
  saveTgOwner,
  loadTgOperators,
  saveTgOperators,
  isMirrored,
  loadTgTopics,
  saveTgTopics,
  addTgTopic,
  tgToolsEnabled,
  setTgTools,
  isHomeChannel,
  loadTgDelivered,
  saveTgDelivered,
} from "./channels.js";
import { replayPlan, replayHeader, advanceMark, isMirrorable, type DeliveredMark } from "./tg-replay.js";
import { triggerSummary } from "./channel-triggers.js";
import { secretNames, setSecret, deleteSecret, secretWriteVerdict, secretNameRefusal, MT_CLAUDE_OAUTH_TOKEN_NAME } from "./secrets.js";
import { MAIN_GROUP_ID } from "./groups.js";
import { roomForTopic, telegramLine, type Room } from "./rooms.js";
import type { TgBinding } from "./channels.js";
import { startSetupToken, submitSetupTokenCode } from "./setup-token.js";
import { recordSecretAudit } from "./secret-audit.js";
import { telegramPhotoable } from "./download.js";
import { transcribe, heardNotice } from "./whisper.js";
import { expectedLanguage } from "./speech-lang.js";
import { clock, lookAtVideo, MAX_FRAMES, ALBUM_FRAMES } from "./video.js";
import { authStatus, startLogin, submitLoginCode } from "./claude-auth.js";
import { getProfile, profileNames } from "./profiles.js";
import { tmuxHasSession } from "./tmux.js";
import { randomUUID } from "node:crypto";
import {
  loadCrons,
  upsertCron,
  removeCron,
  resolveCronId,
  nextRunFor,
  onceAt,
  cronTimeZone,
  normalizeSchedule,
  parseDays,
  scheduleLabel,
  type Cron,
  type CronSchedule,
} from "./crons.js";
import { SHADOK_DIR, guestSetupForCwd, loadConfig, telegramConfig } from "./config.js";
import { GUEST_FULL_CODE, GUEST_INIT_CODE } from "./guest-admit.js";
import {
  dmOnly,
  groupChatRefusal,
  guestCallbackAllowed,
  guestCommandCarriesSecret,
  guestCommandRefusal,
  guestNotice,
  guestOpeningPrompt,
  guestsOpen,
  ownerAdoptionCandidate,
  type GuestNotice,
} from "./tg-guests.js";
import { UNRESPONSIVE_CODE } from "./submit-recovery.js";
import { readAndClearUpdateResult } from "./update-flag.js";
import { UPDATE_EXIT_CODE } from "./supervisor.js";
import { type WebLinkAnswer, webLinkReply } from "./web-link.js";
import { pairingRefusal, redeemPairingCode } from "./tg-pairing.js";
import {
  callbackChatAllowed,
  commandRequiresOperator,
  cronsInScope,
  isOperator,
  operatorRefusal,
  parseSecretArg,
  spawnArgs,
  withOperator,
} from "./tg-operators.js";

/**
 * Telegram control bridge. Runs inside the server process (only when
 * TELEGRAM_BOT_TOKEN is set) and connects to the server's own /ws as a plain
 * client — so a Telegram-driven session is the same Live session the web UI
 * sees. See docs/superpowers/specs/2026-07-23-telegram-design.md.
 *
 * Increment 1: DMs (1 chat = 1 session), text prompt → streamed reply,
 * /new /end /list, binding persistence. Topics + dialogs come next.
 */

/** Combien de temps on laisse à l'échap pour faire retomber le tour avant de
 *  dire que le message n'est pas parti. Un tour ordinaire s'arrête en une ou
 *  deux secondes ; au-delà, l'agent est coincé et le silence serait pire. */
const PREEMPT_TIMEOUT_MS = 20_000;

const MSG_LIMIT = 4000; // Telegram hard limit is 4096; leave headroom.

// Downloaded Telegram attachments live OUTSIDE any repo/worktree (never in a
// diff, never committed by accident). Claude reads them by absolute path.
// The web cockpit drops pasted images there too, so both surfaces share a
// single folder (and a single purge).
//
// It is a FUNCTION, not a const, because the directory is RESOLVED at runtime:
// a multi-tenant server points `SHADOK_MEDIA_DIR` at a group-readable location
// under the shared pot (`/var/lib/shadok-ai/shared/media`) so a privilege-
// dropped agent can actually open the file — `~/.shadok-ai/media` is `/root/…`,
// which `/root` (mode 700) makes un-reachable by the `main`/`sk-*` drop users
// (invariant 54's family). Mono-tenant leaves the env unset and keeps
// `~/.shadok-ai/media`, byte-for-byte unchanged.
export function mediaDir(): string {
  return process.env.SHADOK_MEDIA_DIR?.trim() || path.join(SHADOK_DIR, "media");
}
/**
 * Delete attachments older than `cutoff`, in the media root and one level of
 * group subdirectories (`g-*`, invariant 60). `lstat` throughout: a symlink is
 * removed as a link, never followed, and a directory is never unlinked.
 */
export function purgeMedia(root: string, cutoff: number): void {
  const sweep = (dir: string, depth: number) => {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        const st = fs.lstatSync(p);
        if (st.isDirectory()) {
          if (depth === 0 && /^g-/.test(name)) sweep(p, 1);
        } else if (st.mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {
        /* one odd entry must not stop the purge */
      }
    }
  };
  sweep(root, 0);
}
const TG_FILE_LIMIT = 20 * 1024 * 1024; // Bot API getFile hard limit
const MEDIA_MAX_AGE_MS = 30 * 24 * 3600 * 1000; // purge after 30 days

// ── Pure helpers (unit-tested) ───────────────────────────────────────────

/** The binding key for a chat + optional forum topic thread. */
export function bindKey(chat: { id: number; type: string }, threadId?: number): string {
  if (chat.type === "private") return `private:${chat.id}`;
  return threadId ? `topic:${chat.id}:${threadId}` : `group:${chat.id}`;
}

/** Split text into Telegram-sized chunks, preferring line boundaries. */
export function chunk(text: string, max = MSG_LIMIT): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max * 0.5) cut = max; // no nearby newline: hard cut
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, "");
  }
  if (rest) out.push(rest);
  return out;
}

/** Parse a leading bot command: "/spawn foo" → {cmd:"spawn", arg:"foo"}. */
export function parseCommand(text: string): { cmd: string; arg: string } | null {
  const m = text.match(/^\/([a-z]+)(?:@\w+)?\s*(.*)$/is);
  return m ? { cmd: m[1].toLowerCase(), arg: m[2].trim() } : null;
}

/**
 * The state `/tools [on|off]` aims at: `on`/`off` force it, anything else —
 * including no argument at all — toggles. A convenience command must not turn
 * into a syntax puzzle: `/tools yes` toggles rather than failing.
 * Pure — unit tested.
 */
/**
 * May we (re)open a Telegram bridge for this channel right now?
 *
 * The whole rule, in one place, because two reconcilers ask it: the boot pass
 * and the 5s loop. They used to answer it separately, and only the boot one knew
 * how to rebuild a bridge that had died — so a session restarted afterwards
 * stayed deaf towards Telegram until something unrelated restarted the server.
 *
 * `sessionAlive` is the load-bearing term. Without it a dormant channel would
 * get a `claude` respawned under it just to fill a topic: mirroring an idle
 * channel is the topic's job, not a live process's.
 */
export function shouldReattachBridge(o: {
  /** The bound chat: a topic's group, the board's General, or a DM. Absent =
   *  the channel has no Telegram binding at all. */
  chatId?: number | null;
  threadId?: number | null;
  hasBridge: boolean;
  sessionAlive: boolean;
}): boolean {
  // What disqualifies a channel is having NO binding — not having no topic.
  // Keying this on `threadId` silently excluded the board's General, which by
  // construction has none (`mergeChannels` recognises the main channel exactly
  // that way). Its bridge was therefore never rebuilt once it died: the web
  // channel kept working while Telegram went quiet, with nothing in the log.
  if (o.chatId == null) return false;
  if (o.hasBridge) return false;        // already connected
  return o.sessionAlive;
}

/** What a probe of a forum topic can say. `unknown` is a check that FAILED
 *  (rate limit, network, bot momentarily not admin) — never evidence of anything. */
export type TopicProbe = "exists" | "gone" | "unknown";

/**
 * What the boot reconcile does with the topics it knows about. Pure — unit tested.
 *
 * Two rules, each the fix for one link of the same chain. A boot pass once
 * probed a live agent's topic, got `unknown`, and the orphan sweep — which asked
 * "did a probe CONFIRM this topic" instead of "does a channel CLAIM it" — deleted
 * that topic as channel-less. The next boot found the topic gone and deleted the
 * AGENT: its row vanished from every interface while its process kept running.
 *
 *  - **A topic a channel claims is never an orphan**, whatever its probe said.
 *    `claimed` must be read from the registry AT SWEEP TIME, not from the
 *    snapshot the probes were made from: the pass takes a minute on a busy
 *    board, and a topic created meanwhile would otherwise be swept too.
 *  - **A topic that is gone unbinds its channel; it never deletes it.** Bot API
 *    has no "topic deleted" update, so a missing topic is only ever INFERRED
 *    here, late — and ending an agent (its schedules, its webhooks, its tab) is
 *    not something to do on an inference. The agent stays, as a web agent.
 */
export function topicReconcilePlan(o: {
  /** One entry per channel bound to a topic, with what its probe answered. */
  probed: { sessionId: string; threadId: number; status: TopicProbe }[];
  /** Thread ids a channel row claims right now (a fresh registry read). */
  claimed: number[];
  /** The tracked-topic list: the topics shadok believes it created. */
  tracked: number[];
  /** Topics that belong to rooms — never orphans, never tracked here. */
  roomThreads: number[];
}): { unbind: string[]; reattachable: number[]; sweep: number[]; keep: number[] } {
  const gone = new Set(o.probed.filter((p) => p.status === "gone").map((p) => p.threadId));
  const rooms = new Set(o.roomThreads);
  // Claimed and not known gone: `exists` and `unknown` alike stay tracked.
  const keep = [...new Set(o.claimed)].filter((th) => !gone.has(th) && !rooms.has(th));
  const kept = new Set(keep);
  return {
    unbind: o.probed.filter((p) => p.status === "gone").map((p) => p.sessionId),
    reattachable: o.probed.filter((p) => p.status === "exists").map((p) => p.threadId),
    sweep: [...new Set(o.tracked)].filter((th) => !kept.has(th) && !gone.has(th) && !rooms.has(th)),
    keep,
  };
}

/**
 * The display name of whoever sent a Telegram message, for the web cockpit's
 * author label. Telegram guarantees none of these fields, so the caller must be
 * able to fall back: an empty string would print a blank author above a bubble,
 * which reads as a bug rather than as "unknown". Pure — unit tested.
 */
export function senderName(from?: { first_name?: string; last_name?: string; username?: string }): string | undefined {
  const full = [from?.first_name, from?.last_name].map((p) => (p ?? "").trim()).filter(Boolean).join(" ");
  if (full) return full;
  const handle = (from?.username ?? "").trim();
  return handle ? "@" + handle : undefined;
}

/**
 * Should a refused prompt take the hand from the running turn?
 *
 * Writing in a topic while the agent is mid-turn used to answer "a response is
 * already in progress" and DROP what was typed — the message had to be sent
 * again by hand once the agent went quiet. Telegram has no "interrupt" button,
 * so the refusal was a dead end.
 *
 * Only `busy` qualifies: it is the one refusal an interrupt actually resolves.
 * And only for a message we still hold — killing a turn for a prompt we cannot
 * resend would destroy work and replace it with nothing.
 *
 * `lastRetried` bounds it to ONE attempt per message: the resend can itself be
 * refused (another client claimed the session in between), and retrying then
 * would interrupt again, be refused again — a loop that burns the quota and
 * never delivers. Pure — unit tested.
 */
export function shouldPreempt(o: { code?: string; text?: string; lastRetried?: string }): boolean {
  if (o.code !== "busy") return false;
  const text = (o.text ?? "").trim();
  if (!text) return false;
  return text !== o.lastRetried;
}

export function nextToolsState(arg: string, current: boolean): boolean {
  const a = arg.trim().toLowerCase();
  if (a === "on") return true;
  if (a === "off") return false;
  return !current;
}

/**
 * Who may write to the bot in private?
 *
 * With no allowlist configured, anyone who found the bot would get a Claude
 * session on the machine. DMs therefore belong to ONE owner, and with no owner
 * yet the sender must `pair` — present the code the web cockpit shows
 * (`src/tg-pairing.ts`). It used to be "the first to write claims DMs", which
 * handed the machine to whichever stranger got there first.
 *
 * `guestsOn` opens a SECOND door, deliberately (`src/tg-guests.ts`): a sender
 * who is not the owner becomes a `guest` and gets a dedicated agent instead of
 * a refusal. Two orderings inside are load-bearing. `pair` keeps priority, so
 * while the bot is unowned a code is still the only way in and no stranger can
 * become the owner by walking through the open door. And a sender with no id is
 * refused before anything else: there is nothing to store as owner, and nothing
 * stable to key a guest's own agent on either.
 *
 * `dmOnly` removes the owner from the question altogether (`TgMode`): nobody
 * pairs, so a stored owner from before the switch is IGNORED rather than
 * privileged — a mode's guarantee must not depend on the instance's history.
 * With no door to put them through it still answers `deny`, fail-closed, even
 * though the config cannot be saved in that state.
 *
 * Pure — unit tested.
 */
export function dmGate(
  owner: number | null,
  from: number | undefined,
  guestsOn = false,
  // Named like the bridge's own flag rather than the `dmOnly()` predicate it
  // comes from: this file imports that function, and shadowing it here would
  // make the next reader look twice.
  dmOnlyMode = false,
): "pair" | "allow" | "guest" | "deny" {
  if (typeof from !== "number") return "deny";
  if (dmOnlyMode) return guestsOn ? "guest" : "deny";
  if (owner === null) return "pair";
  if (owner === from) return "allow";
  return guestsOn ? "guest" : "deny";
}

/**
 * The code a message presents to pair the bot, or null. `/setup <code>` is the
 * typed form; `/start <code>` is what Telegram sends by itself when the bot is
 * reached through a `?start=` / `?startgroup=` deep link. Pure — unit tested.
 */
export function pairingCodeOf(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const cmd = parseCommand(text);
  if (!cmd || (cmd.cmd !== "setup" && cmd.cmd !== "start") || !cmd.arg) return null;
  return cmd.arg;
}

/** How much of a quoted message rides along. It is prepended to EVERY reply, so
 *  unbounded it would crowd out the message it exists to contextualise. */
const QUOTE_MAX = 300;

/**
 * The line that tells the agent WHICH message a Telegram reply answers.
 *
 * Replying to something from ten minutes ago is ordinary in a chat, and until
 * now the agent received "fix that" with no trace of the thing being fixed —
 * `reply_to_message` was read only to recover a topic's name.
 *
 * Three decisions worth keeping:
 *
 * The forum trap. In a topic EVERY message carries `reply_to_message`, pointing
 * at the topic's own creation service message. Quoting that would staple a
 * useless line onto every message in every topic, so it is explicitly not a
 * reply.
 *
 * A highlighted fragment wins. Telegram lets the user select part of a message
 * when replying (`quote`, Bot API 7.0). That selection IS them pointing at
 * something; honouring the whole message instead would discard the aim.
 *
 * A bot is "the agent". A bot has a `first_name` too, and quoting the agent's
 * own words under that name reads as a third participant in the conversation.
 *
 * Pure — unit tested.
 */
export function replyContext(msg: {
  quote?: { text?: string };
  reply_to_message?: Record<string, unknown> & { from?: { is_bot?: boolean; first_name?: string; last_name?: string; username?: string } };
}): string | undefined {
  const r = msg.reply_to_message;
  if (!r) return undefined;
  // The topic's own creation message: carried by every message in the topic.
  if (r.forum_topic_created) return undefined;

  const who = r.from?.is_bot ? "the agent" : (senderName(r.from) ?? "someone");
  const picked = (msg.quote?.text ?? (r.text as string | undefined) ?? (r.caption as string | undefined) ?? "").trim();
  if (picked) {
    // One line: the quote sits above the message, and a multi-line one would
    // read as part of what the human wrote.
    const flat = picked.replace(/\s+/g, " ");
    const cut = flat.length > QUOTE_MAX ? flat.slice(0, QUOTE_MAX) + "…" : flat;
    return `⟦replying to ${who}⟧ "${cut}"`;
  }
  // Nothing quotable: name the medium rather than print an empty quote, which
  // reads as a rendering bug.
  const medium = r.photo ? "a photo" : r.document ? "a file" : r.voice ? "a voice message" : r.video ? "a video" : r.sticker ? "a sticker" : "a message";
  return `⟦replying to ${who}⟧ [${medium}]`;
}

/** The known origins: the icon that stands for them, and the word they print.
 *  An unknown origin keeps its own name: better "someone spoke" than a message
 *  that looks like it came from the agent. */
const ORIGIN_MARKS: Record<string, { icon: string; word: string }> = {
  web: { icon: "👤", word: "web" },
  cron: { icon: "⏰", word: "cron" },
  cli: { icon: "⌨️", word: "cli" },
  telegram: { icon: "👤", word: "telegram" },
  // A website's chat box, or a Telegram guest's own linked page
  // (src/web-link.ts) — where "widget" would be jargon in a stranger's DM.
  widget: { icon: "👤", word: "web page" },
};

/**
 * The header of a prompt coming from ELSEWHERE — the web, a cron, the CLI.
 * Without it a Telegram channel only saw the answers: the agent looked like it
 * was talking to itself, and a cron firing was indistinguishable from a human
 * message.
 *
 * `from` is the sender's name when the server knows it — for the web that is the
 * account behind the session (`promptAuthor`), and it was already riding on the
 * echo; this label simply dropped it, so a colleague writing from the cockpit
 * arrived in Telegram as a bare "web". The web side names its authors the same
 * way (`echoAuthor`), and the shape is deliberately identical: name first,
 * because who spoke matters more than which surface they used.
 *
 * Pure — unit tested.
 */
export function promptEchoLabel(origin: string | undefined, auto = false, from?: string): string {
  // The pace guard's resume is not someone: it comes from the server — whatever
  // name happened to ride along on the prompt it is resuming.
  if (auto) return "⚙️ auto-resumed";
  const name = (from ?? "").trim();
  const mark = origin ? ORIGIN_MARKS[origin] : undefined;
  const icon = mark?.icon ?? "👤";
  const word = mark?.word ?? origin ?? "";
  // A blank name must never leave a dangling separator ("👤  · web" reads as a
  // rendering bug), and a name with nowhere to attach stands on its own.
  if (!name) return word ? `${icon} ${word}` : icon;
  return word ? `${icon} ${name} · ${word}` : `${icon} ${name}`;
}

/**
 * When a group is upgraded to a supergroup (enabling Topics), Telegram sends a
 * `migrate_to_chat_id` service message in the OLD group and changes its chat id.
 * Returns the new supergroup id iff this message migrates the currently-bound
 * board group (so we can follow the binding), else null. Pure — unit tested.
 */
export function migratedGroupId(msg: any, currentBound: number | null): number | null {
  const newId = msg?.migrate_to_chat_id;
  if (typeof newId !== "number") return null;
  return msg?.chat?.id === currentBound ? newId : null;
}

/** A downloadable attachment found in a Telegram message. */
export interface TgAttachment {
  fileId: string;
  fileUniqueId: string;
  /** `voice` is spoken input, not a file to hand the agent: it is transcribed
   *  and the TEXT becomes the prompt. Keeping it a separate kind is what stops
   *  an .ogg being dropped on an agent that cannot read audio. `video` is the
   *  same idea one step further: an mp4 is unreadable too, so the bridge turns
   *  it into stills (and, when there is speech, a transcript). */
  kind: "image" | "file" | "voice" | "video";
  fileName?: string; // original name (documents, audio)
  fileSize?: number; // bytes, when Telegram provides it
  mimeType?: string; // Telegram's own, when it sends one
  durationSec?: number; // video/audio length, straight from Telegram
}

/**
 * Extract the attachment of a message — and the list of fields this looks at IS
 * the list of messages the bot can receive at all: `handleMessage` drops
 * anything with neither text nor attachment, so a shape missing here is a
 * message swallowed in silence.
 *
 * That is exactly how a shared VIDEO disappeared: it carries `msg.video`, its
 * caption in `msg.caption`, and no `msg.text` whatsoever. The voice note had
 * been the same bug one shape earlier. So the order below is: spoken input, the
 * moving pictures, then the still ones, then anything else as a file.
 *
 * A `sticker` is deliberately NOT here. It is a reaction, not content, and
 * waking a whole agent turn for an emoji-equivalent costs more than it tells
 * anyone — a decision, not an oversight.
 */
export function attachmentOf(msg: any): TgAttachment | null {
  // Voice FIRST: a voice note also carries no photo and no document, and used
  // to fall through to `null` — so the message was dropped in silence, which is
  // exactly the failure this codebase keeps paying for.
  const v = msg.voice;
  if (v?.file_id) {
    return {
      fileId: v.file_id,
      fileUniqueId: v.file_unique_id,
      kind: "voice",
      ...(v.file_size != null ? { fileSize: v.file_size } : {}),
      ...(v.duration != null ? { durationSec: v.duration } : {}),
    };
  }
  // A video, a GIF (`animation` — Telegram stores it as a soundless mp4) or a
  // round "telescope" clip (`video_note`). `animation` comes BEFORE `document`
  // on purpose: Telegram sends both fields for a GIF, and as a document it
  // would lose its duration and its stills.
  const mov = msg.video ?? msg.animation ?? msg.video_note;
  if (mov?.file_id) {
    return {
      fileId: mov.file_id,
      fileUniqueId: mov.file_unique_id,
      kind: "video",
      ...(mov.file_name ? { fileName: mov.file_name } : {}),
      ...(mov.file_size != null ? { fileSize: mov.file_size } : {}),
      ...(mov.mime_type ? { mimeType: mov.mime_type } : {}),
      ...(mov.duration != null ? { durationSec: mov.duration } : {}),
    };
  }
  if (Array.isArray(msg.photo) && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    return { fileId: p.file_id, fileUniqueId: p.file_unique_id, kind: "image", fileSize: p.file_size };
  }
  // An audio FILE (a music track, a forwarded memo) — handed over as a file
  // rather than transcribed: a 40-minute track would hold a turn hostage for
  // the best part of an hour, and nobody shares an album for its lyrics. The
  // point here is that it stops vanishing.
  const a = msg.audio;
  if (a?.file_id) {
    return {
      fileId: a.file_id,
      fileUniqueId: a.file_unique_id,
      kind: "file",
      ...(a.file_name ? { fileName: a.file_name } : {}),
      ...(a.file_size != null ? { fileSize: a.file_size } : {}),
      ...(a.mime_type ? { mimeType: a.mime_type } : {}),
      ...(a.duration != null ? { durationSec: a.duration } : {}),
    };
  }
  const d = msg.document;
  if (d?.file_id) {
    return {
      fileId: d.file_id,
      fileUniqueId: d.file_unique_id,
      kind: typeof d.mime_type === "string" && d.mime_type.startsWith("video/")
        ? "video"
        : typeof d.mime_type === "string" && d.mime_type.startsWith("image/")
          ? "image"
          : "file",
      ...(d.file_name ? { fileName: d.file_name } : {}),
      ...(d.file_size != null ? { fileSize: d.file_size } : {}),
      ...(d.mime_type ? { mimeType: d.mime_type } : {}),
    };
  }
  return null;
}

/**
 * The file extension for an image pasted into the cockpit, from its
 * `content-type`.
 *
 * A WHITELIST, not a split on "/": the header is attacker-controlled and the
 * result ends up in a filename — `image/../../etc/passwd` must not become a
 * path. Anything unrecognised gets a neutral `bin`; the agent reads the file by
 * content anyway, so a wrong-but-harmless extension beats a clever one.
 */
export function pasteExtension(contentType: string): string {
  const type = contentType.split(";")[0].trim().toLowerCase();
  const known: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    // Non-image types now that any file can be pasted. The extension is what
    // lets an agent's Read tool treat a PDF as a PDF, so it must be truthful.
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "text/csv": "csv",
    "application/json": "json",
    "application/zip": "zip",
  };
  return known[type] ?? "bin";
}

/**
 * The on-disk name for a file pasted into the composer. Keeps the ORIGINAL name
 * (and extension) when the browser supplied one — Claude reads by extension, so
 * a real `.pdf`/`.csv` matters — prefixed with a uuid to avoid collisions and
 * stripped of anything path-ish or shell-hostile. Falls back to the content
 * type, then a neutral `bin`; the agent reads by content anyway. Pure/testable.
 */
export function pasteFileName(id: string, name: string, contentType: string): string {
  const base = name
    ? path.basename(name).replace(/[^\w.\- ]+/g, "_").replace(/^[.\s]+/, "").trim()
    : "";
  if (base && /\.[A-Za-z0-9]{1,8}$/.test(base)) return `paste-${id}-${base}`; // real ext kept
  const ext = pasteExtension(contentType);
  return base ? `paste-${id}-${base}.${ext}` : `paste-${id}.${ext}`;
}

/**
 * A WHITELIST from Telegram's mime type to an extension, for the media that
 * arrives without a file name — a camera video has none.
 *
 * Same rule as `pasteExtension`: never split on "/", since the result lands in
 * a filename. Unknown → null, and the caller decides what is honest.
 */
const MEDIA_EXT: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-matroska": "mkv",
  "video/mpeg": "mpeg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/x-wav": "wav",
  "audio/wav": "wav",
};

/** The extension a downloaded attachment should carry, or null when unknown.
 *  ffmpeg sniffs the container anyway, so this is for the humans and for the
 *  agent reading the path — being truthful matters more than being clever. */
export function mediaExtension(att: TgAttachment): string | null {
  const fromMime = att.mimeType ? MEDIA_EXT[att.mimeType.split(";")[0].trim().toLowerCase()] : undefined;
  if (fromMime) return fromMime;
  if (att.kind === "image") return "jpg";
  // A video Telegram transcoded itself is always mp4; saying nothing would
  // leave the file extension-less, which reads as "unknown binary".
  if (att.kind === "video") return "mp4";
  return null;
}

/** Storage name under ~/.shadok-ai/media: keep the original name so Claude
 *  has context, prefix with file_unique_id to avoid collisions, and strip
 *  anything path-ish or shell-hostile. */
export function mediaFileName(att: TgAttachment): string {
  const base = att.fileName ? path.basename(att.fileName).replace(/[^\w.\- ]+/g, "_") : "";
  if (base) return `${att.fileUniqueId}-${base}`;
  const ext = mediaExtension(att);
  return ext ? `${att.fileUniqueId}.${ext}` : att.fileUniqueId;
}

/** One downloaded attachment, as the prompt describes it. */
export interface PromptItem {
  path: string;
  kind: "image" | "file" | "video";
  /** Video only: its length, and the stills pulled out of it. */
  durationSec?: number;
  frames?: { path: string; atSec: number }[];
  /** Video only: the speech heard in the audio track. */
  transcript?: string;
  /** Video only: why there is no transcript, when that is worth saying — an
   *  agent that is told nothing about the audio assumes there was none. */
  audioNote?: string;
}

/**
 * The prompt sent to the session for downloaded attachments: one absolute path
 * per line (Claude reads them itself — Read for images/PDF/text, Bash for the
 * rest), then the user's caption if any.
 *
 * A video is the one that needs words around it. The path alone is a dead end
 * (nothing in `Read` opens an mp4), so it comes with its stills — and with the
 * sentence that says to READ them: a model told about a video and handed images
 * next to it still answers "I can't watch videos" unless the link between the
 * two is spelled out. Verified on exactly that failure.
 */
export function attachmentPrompt(items: PromptItem[], caption?: string): string {
  const lines: string[] = [];
  for (const i of items) {
    if (i.kind === "video") {
      const len = i.durationSec ? ` (${clock(i.durationSec)})` : "";
      lines.push(`[Attached video: ${i.path}${len}]`);
      if (i.frames?.length) {
        lines.push("Stills from it — read these images to see the video:");
        i.frames.forEach((f, n) =>
          lines.push(`[Attached image: ${f.path}] frame ${n + 1}/${i.frames!.length} at ${clock(f.atSec)}`),
        );
      }
      if (i.transcript?.trim()) lines.push(`⟦heard in the video⟧ "${i.transcript.trim()}"`);
      else if (i.audioNote) lines.push(`⟦video audio⟧ ${i.audioNote}`);
      continue;
    }
    lines.push(i.kind === "image" ? `[Attached image: ${i.path}]` : `[Attached file: ${i.path}]`);
  }
  return caption?.trim() ? lines.join("\n") + "\n" + caption : lines.join("\n");
}

/** One file an echoed prompt points at, ready for `sendUserFile`. */
export interface EchoedFile {
  path: string;
  name: string;
  kind: "image" | "file" | "video";
}

/** How many files one echoed prompt may upload. A paste carries one or two;
 *  this only ever bounds a crafted message, and the excess is REPORTED rather
 *  than dropped in silence. */
export const ECHO_FILE_CAP = 10;

const ATTACHMENT_MARKER = /\[Attached (image|file|video): ([^\]]+)\]/g;
/** What follows a still's marker — `[Attached image: …] frame 1/2 at 0:02`. */
const FRAME_TAIL = /^\s*frame \d+\/\d+ at \d+:\d{2}/;
/** The lines `attachmentPrompt` writes AROUND a video, for the agent's benefit. */
const VIDEO_SCAFFOLD = /^(Stills from it|⟦heard in the video⟧|⟦video audio⟧)/;

/**
 * The reader for what `attachmentPrompt` writes — the other half of the pair.
 *
 * A file pasted into the WEB composer goes through `/paste`, which deliberately
 * describes it with this very marker ("the very wording Telegram already uses,
 * so an agent sees one format"). The web renders those markers as thumbnails;
 * Telegram printed the absolute path instead, so a file posted from the cockpit
 * reached the agent but was invisible to the person reading the topic.
 *
 * Three decisions worth keeping.
 *
 * **The path is never trusted.** Anyone can type `[Attached file: /etc/shadow]`
 * into the composer, and the echo arrives here as ordinary text — so a marker
 * counts only when it names a file DIRECTLY inside `mediaDir`, which is the same
 * rule (and the same reason) as the `/media/:name` route's basename scoping. A
 * refused marker is left in the prose rather than removed: Telegram then shows
 * exactly what it shows today, and nothing is silently swallowed.
 *
 * **A video's stills stay behind.** They exist so a model can SEE a clip it
 * cannot open; a human on Telegram is about to watch the clip itself, and eight
 * frames would bury it. Same for the sentence introducing them and the
 * transcript line.
 *
 * **Pure, and the directory is a parameter**, so the rule is testable without a
 * filesystem — like `spawnHelperPaths` and `classifyBin`.
 */
export function attachmentsInPrompt(
  text: string,
  mediaDir: string,
): { files: EchoedFile[]; prose: string; dropped: number } {
  const files: EchoedFile[] = [];
  const kept: string[] = [];
  let dropped = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (VIDEO_SCAFFOLD.test(line.trim())) continue;
    let rest = "";
    let last = 0;
    let still = false;
    let m: RegExpExecArray | null;
    ATTACHMENT_MARKER.lastIndex = 0;
    while ((m = ATTACHMENT_MARKER.exec(line))) {
      if (m[1] === "image" && FRAME_TAIL.test(line.slice(m.index + m[0].length))) {
        still = true;
        break;
      }
      rest += line.slice(last, m.index);
      last = m.index + m[0].length;
      const f = echoedFile(m[1] as EchoedFile["kind"], m[2], mediaDir);
      if (!f) {
        rest += m[0]; // not ours: keep the marker as text, upload nothing
        continue;
      }
      if (files.length >= ECHO_FILE_CAP) {
        dropped++;
        continue;
      }
      files.push(f);
    }
    if (still) continue;
    kept.push(rest + line.slice(last));
  }
  // Same collapse the web client applies once its markers are lifted out: a
  // line that was ONLY a marker must not leave a blank behind.
  const prose = kept.join("\n").replace(/\n{2,}/g, "\n").trim();
  return { files, prose, dropped };
}

/** A marker's path → the file to upload, or null when it is not ours to send. */
function echoedFile(kind: EchoedFile["kind"], raw: string, mediaDir: string): EchoedFile | null {
  // A video carries its length INSIDE the bracket: `/m/v.mp4 (0:07)`.
  const p = raw.trim().replace(/\s+\(\d+:\d{2}\)$/, "");
  const name = path.basename(p);
  // Equality, not a prefix test: `<mediaDir>/../../.ssh/id_ed25519` has the
  // right prefix and is not in the directory.
  if (!name || path.join(mediaDir, name) !== p) return null;
  return { path: p, name, kind };
}

/** What a bot simply cannot fetch: the Bot API caps `getFile` at 20 MB, and no
 *  code on our side lifts it — so the notice names both sizes and the two
 *  things that do work. */
export function tooLargeNotice(att: TgAttachment): string {
  const mb = att.fileSize ? `${(att.fileSize / 1_000_000).toFixed(1)} MB` : "this file";
  const what = att.kind === "video" ? "video" : att.kind === "image" ? "image" : "file";
  return `⚠️ Telegram only lets a bot download up to 20 MB, and this ${what} is ${mb}. Send a shorter clip, or compress it — a link to the file works too.`;
}

/** Was this download refused by the 20 MB ceiling rather than broken? The size
 *  we were told is the honest signal; Telegram's own wording is the fallback
 *  for a file it never sized. */
export function tooBigFor(att: TgAttachment, err: any): boolean {
  if (att.fileSize && att.fileSize > TG_FILE_LIMIT) return true;
  return /too (big|large)/i.test(String(err?.message ?? err ?? ""));
}

const htmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Render an agent's Markdown into the small HTML subset Telegram accepts
 * (`parse_mode: "HTML"`): code fences → <pre>, inline `code`, **bold**, *italic*,
 * headings → bold, [links](url), and `- ` bullets → •. Code is extracted first
 * so its contents aren't reformatted; everything is HTML-escaped so the output
 * is always well-formed (unmatched markers stay literal — the caller can safely
 * fall back to plain text if Telegram ever rejects it).
 */
export function mdToTelegramHtml(md: string): string {
  // Stash code (block + inline) behind sentinels that never collide with real
  // content, so it is not reformatted or double-escaped.
  const parts: string[] = [];
  const stash = (html: string) => {
    parts.push(html);
    return `⟦${parts.length - 1}⟧`;
  };
  let s = md.replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, code: string) =>
    stash(`<pre>${htmlEscape(code.replace(/\n$/, ""))}</pre>`),
  );
  s = s.replace(/`([^`\n]+)`/g, (_m, c: string) => stash(`<code>${htmlEscape(c)}</code>`));
  s = htmlEscape(s); // sentinels + markers survive (only &<> are touched)
  s = s.replace(/^\s{0,3}#{1,6}\s+(.+?)\s*#*$/gm, "<b>$1</b>"); // headings -> bold
  s = s.replace(/\*\*([^\n]+?)\*\*/g, "<b>$1</b>").replace(/__([^\n]+?)__/g, "<b>$1</b>");
  s = s.replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\w)/g, "$1<i>$2</i>"); // *italic*
  s = s.replace(/(^|[^_\w])_([^_\n]+?)_(?!\w)/g, "$1<i>$2</i>"); // _italic_
  s = s.replace(/\[([^\]]+?)\]\((https?:\/\/[^)\s]+?)\)/g, '<a href="$2">$1</a>');
  s = s.replace(/^(\s*)[-*+]\s+/gm, "$1• "); // bullets
  s = s.replace(/⟦(\d+)⟧/g, (_m, i: string) => parts[+i]);
  return s;
}

/** Telegram's "typing…" indicator lives ~5 s per sendChatAction and dies on
 *  every sendMessage — a single beat can't cover a turn that runs for minutes.
 *  This keeps it alive: an immediate beat, then one every `intervalMs` until
 *  stop(). start() while beating is a no-op; stop() is idempotent. */
export function makeTyping(beat: () => void, intervalMs = 4000): { start: () => void; stop: () => void } {
  let timer: NodeJS.Timeout | null = null;
  return {
    start() {
      if (timer) return;
      beat();
      timer = setInterval(beat, intervalMs);
      timer.unref?.(); // never keep the process alive for an indicator
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/** Telegram delivers an album (media_group_id) as separate messages, the
 *  caption often on only one of them. Buffer them per group: each add
 *  re-arms a short timer; when it fires, the whole group is flushed at once
 *  so a 3-photo album costs one turn, not three. */
export function makeAlbumBuffer<T>(
  flush: (groupId: string, items: T[]) => void,
  delayMs = 1500,
): { add: (groupId: string, item: T) => void } {
  const groups = new Map<string, { items: T[]; timer: NodeJS.Timeout }>();
  return {
    add(groupId, item) {
      const g = groups.get(groupId);
      if (g) {
        g.items.push(item);
        g.timer.refresh();
        return;
      }
      const items = [item];
      const timer = setTimeout(() => {
        groups.delete(groupId);
        flush(groupId, items);
      }, delayMs);
      timer.unref?.(); // never hold the process open for a buffer
      groups.set(groupId, { items, timer });
    },
  };
}

/** The `prompt` frame a Telegram message becomes on the wire to our own server. */
export type PromptFrame = { type: "prompt"; text: string; from?: string; voice?: true };

/**
 * Built ONCE, so the queued path and the live path cannot drift apart.
 *
 * They had: `pending` held the bare text, so a message that arrived before the
 * WS was ready — the FIRST message of any new DM or topic, by construction —
 * reached the server without `from` and without `voice`. Those two are not
 * decoration: the server turns them into the `⟦telegram · <date> · <who>⟧`
 * header the agent actually reads (`promptAuthor`, and `telegram vocal` for a
 * transcription). So the one message where identity matters most, "hello" from
 * someone the agent has never heard from, was the one delivered anonymous — and
 * a first voice note looked like typed text.
 */
export function promptFrame(text: string, from?: string, voice = false): PromptFrame {
  return { type: "prompt", text, ...(from ? { from } : {}), ...(voice ? { voice: true as const } : {}) };
}

/** How long any one Bot API call may take. Generous — the point is not speed,
 *  it is that no call may wait for ever. */
const API_TIMEOUT_MS = 60_000;

/** The same, for a file transfer either way: megabytes over someone else's link. */
const TRANSFER_TIMEOUT_MS = 5 * 60_000;

/**
 * How long the long-poll may go unanswered before we abandon that request and
 * open a new one. It asks Telegram for `timeout: 30`, so a healthy call comes
 * back inside 30 s and this only ever fires on a request that is not coming
 * back at all.
 */
const POLL_DEADLINE_MS = 45_000;

/**
 * The long-poll's signal: the loop's own abort OR a deadline, whichever comes
 * first. Both halves are load-bearing. The abort is what `stop()` pulls to free
 * an in-flight request, without which a restart meets Telegram's 409 (two
 * getUpdates on one bot); the deadline is what stops a request that never
 * settles from wedging the loop for ever. There is no watchdog behind it: the
 * loop reschedules itself from the END of each call, so one unanswered request
 * made a bridge permanently DEAF — incoming messages stop, nothing is logged,
 * and only a server restart brings it back. That is the exact mirror of the
 * send-side failure that bounded every write, and it was left unbounded.
 */
export function pollSignal(abort: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([abort, AbortSignal.timeout(ms)]);
}

/**
 * Why a Bot API answer is not a delivery, in one phrase fit for a log line.
 *
 * `null` (what `tg` returns when the call itself failed) is a DIFFERENT fact
 * from Telegram answering "no", and the two have to read differently: one says
 * we could not reach it, the other says it refused and why.
 */
export function refusalReason(res: unknown): string {
  const r = res as { ok?: boolean; error_code?: number; description?: unknown } | null | undefined;
  if (!r) return "no answer from the Bot API (timed out, or unreachable)";
  if (r.ok) return "no refusal";
  const why = typeof r.description === "string" && r.description ? r.description : "refused with no reason given";
  return r.error_code ? `${r.error_code} ${why}` : why;
}

/** Grace added to the delay Telegram asks for: `retry_after` is a floor, and
 *  coming back one millisecond early buys a second refusal. */
const FLOOD_MARGIN_MS = 250;

/** Total time ONE message may spend waiting out flood control. Past it we give
 *  up and say so: an answer held for ten minutes is no longer an answer. */
export const FLOOD_BUDGET_MS = 3 * 60_000;

/**
 * Telegram's "you are going too fast", as the delay it asked for in ms — or
 * null when the answer is anything else.
 *
 * This is the one refusal that must never be read as a failure: it says the
 * message is fine and the moment is wrong. A bot trips it on its own, by
 * sending a burst (a handful of videos is enough), so the busiest moment in a
 * channel is exactly the moment its answers would disappear.
 *
 * A network failure (`null` here) is NOT flood control: retrying it in place
 * would hold the queue on something that has no stated delay to wait for.
 */
export function floodWaitMs(res: unknown): number | null {
  const r = res as { ok?: boolean; error_code?: number; parameters?: { retry_after?: unknown } } | null | undefined;
  if (!r || r.ok || r.error_code !== 429) return null;
  const asked = r.parameters?.retry_after;
  // In practice a 429 always carries `retry_after`; if one ever does not, a
  // short wait is still the right answer. What must not happen is reading
  // "too fast" as "undeliverable".
  const sec = typeof asked === "number" && Number.isFinite(asked) && asked > 0 ? asked : 1;
  return Math.ceil(sec * 1000) + FLOOD_MARGIN_MS;
}

/**
 * Run a Bot API call, waiting out flood control within a budget.
 *
 * Waiting in place is right BECAUSE the queue is serial: the message keeps its
 * turn, so nothing arrives out of order. Pure over `sleep`, so the budget is
 * tested without spending it.
 */
export async function withFloodControl<T>(
  call: () => Promise<T>,
  opts: { sleep: (ms: number) => Promise<void>; budgetMs?: number; onWait?: (ms: number) => void },
): Promise<T> {
  let left = opts.budgetMs ?? FLOOD_BUDGET_MS;
  for (;;) {
    const res = await call();
    const wait = floodWaitMs(res);
    // Past the budget the LAST answer is returned, refusal and all, so the
    // caller reports a refused send rather than an unexplained silence.
    if (wait === null || wait > left) return res;
    left -= wait;
    opts.onWait?.(wait);
    await opts.sleep(wait);
  }
}

/**
 * Serial send queue. Each `send`/`edit` of a bridge fired its own `fetch`
 * unawaited, so two calls close together did not necessarily arrive in the
 * order they were issued (that is what could put the keyboard ahead of the
 * preface). Here operations chain FIFO, and a rejection does not break the
 * queue — the caller still gets its error.
 */
export function makeSendQueue(): <T>(op: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(op: () => Promise<T>): Promise<T> => {
    // `then(op, op)`: the next one goes whether the previous succeeded or not.
    const next = tail.then(op, op) as Promise<T>;
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  };
}

/** Below this many letters/digits a preface cannot match: too short a fragment
 *  would wrongly match anything. */
const PREFACE_MIN = 24;

/**
 * Reduce a text to its letters and digits, lowercased.
 *
 * Both sides describe the same block but in two different forms: the screen
 * shows **rendered** Markdown (bold is ANSI, the `**` are gone, a dash becomes
 * a bullet) while the transcript keeps the **source**. Comparing punctuation
 * would therefore fail on any paragraph containing bold, a backtick or a link —
 * which is exactly what produced a duplicate in v0.1.144. Only the
 * alphanumeric skeleton is common to both.
 */
function skeleton(s: string): string {
  return (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Length of the compared fingerprint. Long enough to identify a block
 *  unambiguously, short enough that a later divergence has no effect. */
const PREFACE_FINGERPRINT = 60;

/**
 * Are the preface read off the screen and the transcript's authoritative text
 * the same block?
 *
 * We do not require the whole block to coincide: some constructs cannot. A
 * Markdown link keeps its URL in the source while the screen shows only the
 * label — depending on the rendering, it is one side or the other that carries
 * extra text, so no strict inclusion holds both ways. So we compare the
 * **opening fingerprint**: the preface's first alphanumeric characters must be
 * found in the authoritative text. A divergence further into the paragraph
 * becomes inconsequential.
 *
 * Inclusion (rather than prefix) covers the case where the block's start has
 * scrolled off the screen: the preface is then only an inner fragment of it.
 *
 * Deliberately tolerant; what bounds false positives is that only one preface
 * is armed at a time, consumed by the first `stream-text` following its
 * question and disarmed at the end of the turn.
 */
export function prefaceMatches(preface: string, authoritative: string): boolean {
  const a = skeleton(preface);
  const b = skeleton(authoritative);
  if (a.length < PREFACE_MIN || b.length < PREFACE_MIN) return false;
  return b.includes(a.slice(0, PREFACE_FINGERPRINT));
}

/**
 * Does the preface describe a block that was **already broadcast**?
 *
 * A preface is read off the screen, and the screen keeps the previous turn's
 * answer until the new turn writes anything. Without this guard, every question
 * was preceded by a copy of the previous answer — and the duplicate never
 * repaired itself: `prefaceMatches` waits for an authoritative twin which, in
 * that case, arrived on the previous turn and will not come back.
 *
 * Same comparator as `prefaceMatches`: one definition of "this is the same
 * block" across the project, safety rails included (too short a fragment
 * matches nothing).
 */
export function isStalePreface(preface: string, recent: string[]): boolean {
  const a = skeleton(preface);
  if (!a) return false;
  // Deliberately BROADER than `prefaceMatches`, whose floor (PREFACE_MIN) let
  // short answers through — an "OK" was re-posted at every question. The two
  // functions do not carry the same cost of error:
  //   · a false positive here → the preface is not shown early, but the block
  //     still arrives through the tail. Almost nothing.
  //   · a false positive in `prefaceMatches` → we EDIT the wrong message.
  // Hence the bare inclusion, with no minimum length: it also covers a preface
  // truncated by scrolling, which is only an inner fragment of the block.
  return recent.some((t) => {
    const b = skeleton(t);
    return b.length > 0 && b.includes(a);
  });
}

interface DialogOption {
  n: number;
  label: string;
  hint?: string;
  checked?: boolean;
}
interface Dialog {
  question: string;
  options: DialogOption[];
  multi: boolean;
  /** The dialog box's own text (`TuiDialog.body`): what a permission prompt
   *  will do and to what — e.g. Claude Code's "(outside working directory) via
   *  a symlink" disclosure. */
  body?: string;
}

/**
 * The text of the message that carries a dialog's keyboard: the box's body,
 * then the question — the order the TUI draws them in. Without the body a
 * permission prompt read "Do you want to proceed?" about nothing, while the
 * same person at the terminal could see the read escaped the working directory.
 *
 * Bounded because this message does not go through `chunk()` (the keyboard
 * cannot be cut in two) and past Telegram's limit the send fails — no keyboard
 * at all. When something must go it is the BODY's tail: the question is what
 * the buttons answer.
 */
export function dialogText(d: Pick<Dialog, "question" | "body">, limit = MSG_LIMIT): string {
  const q = (d.question || "Choose:").slice(0, limit);
  const body = d.body?.trim();
  if (!body) return q;
  const room = limit - q.length - 2;
  if (room < 20) return q;
  const b = body.length > room ? body.slice(0, room - 1) + "…" : body;
  return b + "\n\n" + q;
}

/** Inline keyboard for a TUI dialog. Single-select → one button per option
 *  (choose); multi-select → toggle buttons (with ☑/☐) + a Submit row. */
/**
 * AskUserQuestion's "free text" option. **Exactly the web's rule**
 * (`public/index.html`, the `freetext-row`): both clients must agree on what a
 * free-text option is, otherwise the same dialog behaves differently depending
 * on the screen.
 */
export function isFreetextOption(label: string): boolean {
  return /^type something/i.test(label.trim());
}

export function dialogKeyboard(d: Dialog): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows = d.options.map((o) => [
    {
      text: (d.multi ? (o.checked ? "☑ " : "☐ ") : "") + `${o.n}. ${o.label}`.slice(0, 60),
      // `f:` = free answer: the button opens an input instead of committing a
      // choice. Without it the option went out as `choose` → empty Enter in the
      // TUI → tool rejected and turn dead, without a word in the channel.
      callback_data: (isFreetextOption(o.label) ? "f:" : d.multi ? "t:" : "d:") + o.n,
    },
  ]);
  if (d.multi) rows.push([{ text: "✅ Submit", callback_data: "s" }]);
  return { inline_keyboard: rows };
}

/** Parse a dialog callback_data → an action for the WS. */
export function parseCallback(
  data: string,
): { kind: "choose" | "toggle" | "confirm" | "freetext"; n?: number } | null {
  if (data === "s") return { kind: "confirm" };
  const m = data.match(/^([dtf]):(\d+)$/);
  if (!m) return null;
  const kind = m[1] === "d" ? "choose" : m[1] === "t" ? "toggle" : "freetext";
  return { kind, n: Number(m[2]) };
}

// ── Runtime ──────────────────────────────────────────────────────────────

interface Bridge {
  key: string;
  chatId: number;
  threadId?: number;
  /** This DM belongs to a GUEST — someone who is not the bot's owner, on an
   *  instance whose DMs are open (`isGuestChat`). Two things hang off it: the
   *  spawn asks the server for a guest's agent, and the bridge stops saying its
   *  own cockpit vocabulary into the chat (`sendOps`). Derived at every
   *  `openBridge`, so a spawn, a resume and a boot reattach all agree. */
  guest?: boolean;
  ws: WebSocket;
  sessionId: string | null;
  ready: boolean;
  pending: PromptFrame[]; // prompts queued until the WS is ready, whole (see promptFrame)
  pendingActions: object[]; // dialog actions (choose/toggle/confirm) queued until ready
  dialogMsgId?: number; // Telegram message showing the current dialog keyboard
  // A "free text" option was chosen: we wait for the channel's next message to
  // send it back as `freetext` rather than as a new prompt. Disarmed at the end
  // of the turn — an orphan wait would hijack an ordinary prompt.
  awaitingFreetext?: { n: number };
  // Préemption d'un tour en cours (cf. `shouldPreempt`) : le dernier prompt
  // qu'on a soumis, celui qu'on rejouera après l'échap, et celui pour lequel on
  // a DÉJÀ interrompu une fois — la borne qui empêche la boucle.
  lastSent?: string;
  /** Who wrote `lastSent`. Kept because a preempted message is RESENT, and
   *  resending it without its author made it arrive anonymous — the cockpit
   *  showed a nameless sender for a message whose author we knew all along. */
  lastSentFrom?: string;
  preempting?: string;
  lastRetried?: string;
  preemptTimer?: ReturnType<typeof setTimeout>;
  // A dialog's preface waiting for its authoritative twin (see the 2026-07-28
  // spec): the text read off the screen, and the message carrying it — edited
  // in place when the tail finally delivers the real block, instead of a
  // duplicate.
  prefaceText?: string;
  prefaceMsgId?: number;
  worktree?: boolean; // spawn the session in an isolated worktree
  // Replay the last N turns into the topic on connect — set ONLY when a topic
  // is freshly created for an existing channel, so a fresh mirror isn't empty.
  // Cleared after the first `history` so a reconnect/reboot never re-spams.
  backfill?: boolean;
  /** How far this binding has delivered (`src/tg-replay.ts`). Held here so a
   *  delivery costs ONE small write and no read — the bridge is the only writer
   *  of its own key. */
  delivered?: DeliveredMark | null;
  /** The resume point this binding had when the bridge OPENED, consumed by the
   *  first `history` frame so it posts the gap and only the gap. Separate from
   *  `delivered`, which has already moved on by then. Null on a first-ever
   *  attach — a new mirror has no backlog — and on a fresh topic, which replays
   *  through `backfill` instead. */
  replayFrom?: DeliveredMark | null;
  // Whether to post tool calls in this channel — a topic setting, read once
  // when the bridge opens so we do not touch the disk on every event of a turn.
  // Toggled by /tools.
  showTools: boolean;
  name?: string; // channel name (a /spawn topic name), stored in the registry
  typing: { start: () => void; stop: () => void }; // "typing…" heartbeat for the running turn
  send: <T>(op: () => Promise<T>) => Promise<T>; // serial queue of Telegram writes
}

/**
 * Rename a Telegram forum topic to match a channel renamed elsewhere (the web
 * UI). Wired up by startTelegram; a no-op when Telegram is off. Lets the server
 * push a web-side rename to Telegram without importing its token/closure.
 */
let renameTopicImpl: ((chatId: number, threadId: number, name: string) => void) | null = null;
export function renameTelegramTopic(chatId: number, threadId: number, name: string): void {
  renameTopicImpl?.(chatId, threadId, name);
}

/** Close (archive) a Telegram forum topic when its session ends elsewhere. */
let closeTopicImpl: ((chatId: number, threadId: number) => void) | null = null;
export function closeTelegramTopic(chatId: number, threadId: number): void {
  closeTopicImpl?.(chatId, threadId);
}

/**
 * Have we already told the user this instance is signed out?
 *
 * Deduplicated until the state flips back: a cron on a 5-minute slot would
 * otherwise turn one sign-out into a flood, and a channel that cries wolf gets
 * muted long before the day it is right.
 */
let loggedOutAnnounced = false;
/** Returns whether anything was actually sent (false = nowhere to speak). */
let announceLoggedOutImpl: (() => boolean) | null = null;

/**
 * Tell the board group, ONCE, that the instance needs signing in again.
 *
 * Called from the server's spawn refusal, so it covers every door at once: the
 * web, a cron that could not fire, `pilotctl`. Silent when Telegram is off or
 * no board group is bound.
 *
 * The flag latches only when a message really went out — otherwise a refusal
 * that happened while Telegram was down would burn the one announcement the
 * user was ever going to get.
 */
export function announceLoggedOut(): void {
  if (!shouldAnnounceLoggedOut(loggedOutAnnounced, announceLoggedOutImpl !== null)) return;
  if (announceLoggedOutImpl?.()) loggedOutAnnounced = true;
}

/**
 * Pure: may we announce a sign-out right now?
 *
 * Two conditions, and the second is the one that is easy to get wrong. We must
 * NOT latch the flag when there is nobody to speak to (Telegram off, no board
 * group) — otherwise a refusal that happened while the bridge was down would
 * burn the single announcement the user was ever going to get, and the real
 * sign-out would then be silent forever.
 */
export function shouldAnnounceLoggedOut(alreadyAnnounced: boolean, canSpeak: boolean): boolean {
  return !alreadyAnnounced && canSpeak;
}

/** Called when a sign-in succeeds, so the NEXT sign-out is announced again. */
export function resetLoggedOutNotice(): void {
  loggedOutAnnounced = false;
}

export interface TelegramHandle {
  stop(): void;
  running(): boolean;
  status(): { username: string | null; tokenError: string | null };
  /** DM the paired owner, plain text. False when there is no bot, no owner or the send failed; never throws. */
  notifyOwner(text: string): Promise<boolean>;
  /** Mirror a message written in a ROOM (on the web) into its topic. Fire and
   *  forget; a no-op when the room has no topic or there is no bot. */
  sendRoomMessage(room: Room, author: string, text: string): void;
}

/**
 * What the bridge needs from the server to mirror ROOMS (src/rooms.ts) — the
 * channels with no agent. Passed in rather than imported so the bridge never
 * writes the room store on its own, and so a room can never reach the code
 * that opens a bridge: a bridge IS a session, and a room has none.
 */
export interface RoomHooks {
  /** Every room, archived ones included (an archived room's topic is closed). */
  list(): Room[];
  /** Record (or clear) the topic a room is mirrored into. */
  bind(roomId: string, binding: TgBinding | null, mirror?: boolean): void;
  /** Store a message that arrived in the room's topic, and fan it out. */
  post(roomId: string, m: { author: string; text: string; tgMessageId?: number }): void;
  /** Where an attachment for this room lands (its group's media dir). */
  mediaDir(roomId: string): string;
}

const NOOP_HANDLE: TelegramHandle = {
  stop() {},
  running: () => false,
  status: () => ({ username: null, tokenError: null }),
  notifyOwner: async () => false,
  sendRoomMessage() {},
};

// Whether this instance runs multi-tenant, so `/mttoken` (which provisions the
// group-agents' subscription token) is inert on a single-tenant box — mirroring
// the web /mt-token/start "not applicable" gate. Set by startTelegram.
let tgMultiTenant = false;

export function startTelegram(
  port: number,
  authCookie?: string,
  multiTenant = false,
  opts: {
    /** Where an attachment for this session is written (invariant 60): the
     *  agent's GROUP media directory in multi-tenant, created and locked down by
     *  the server. Throws while the agent is not known yet. Default: the one
     *  flat `mediaDir()`, as before. */
    mediaDirFor?: (sessionId: string | null) => string;
    /** Read a file an AGENT sent (SendUserFile / ShadokFile) — with that
     *  agent's rights in multi-tenant, never root's (invariant 60): the path
     *  comes from the agent, and its transcript is in a HOME it can write.
     *  Default: a plain read, as before. */
    readAgentFile?: (sessionId: string | null, p: string) => Promise<Buffer<ArrayBuffer>>;
    /** The server's per-process proof that a connection IS this bridge, sent
     *  as `x-shadok-bridge`. It is what makes the server read the bridge's
     *  prompts as `telegram` and believe their `from` / `voice` — the `start`
     *  frame's own `origin` is no longer trusted (`connectionOrigin`). */
    bridgeSecret?: string;
    /** Rooms mirrored into topics. Absent → rooms simply never reach Telegram. */
    rooms?: RoomHooks;
    /** A channel was CLOSED from Telegram by a path that drops it from the
     *  registry itself rather than through the server's `stop` — delete what
     *  targeted it (its schedules and webhooks). Passed in, like `rooms`, so
     *  the bridge never writes those stores on its own. Returns the counts so
     *  the person who typed `/end` is told what else went. */
    onChannelClosed?: (sessionId: string) => { schedules: number; webhooks: number };
    /** A guest sent `/web` (src/web-link.ts): the server rotates their
     *  conversation's link and returns the single-use URL. Absent, or answering
     *  null, means the door hands out no link — `/web` is then refused like any
     *  other command. Asked at each `/web`, so the switch applies at once. */
    webLink?: (chatId: number) => WebLinkAnswer | null;
  } = {},
): TelegramHandle {
  tgMultiTenant = multiTenant;
  const bridgeSecret = opts.bridgeSecret;
  // Config is the source of truth (env still overrides, resolved by telegramConfig).
  const cfg = telegramConfig(loadConfig(), process.cwd());
  if (!cfg.enabled || !cfg.token) return NOOP_HANDLE; // off or no token → nothing polling
  const token = cfg.token;
  const api = `https://api.telegram.org/bot${token}`;
  const allowed = cfg.allowedChats;
  // Where this bot works (`TgMode`, src/tg-guests.ts). Read at start like the
  // rest of the config: the panel restarts the bridge when it changes, so this
  // cannot go stale. Only the MODE is read here — which group and which profile
  // a guest's agent gets is resolved server-side at spawn, never carried from
  // here.
  const tgSetup = guestSetupForCwd(loadConfig(), process.cwd());
  const guestsOn = guestsOpen(tgSetup);
  // DM-only: no board group, no `/setup`, and no owner at all (see `TgMode`).
  const dmOnlyMode = dmOnly(tgSetup);
  /**
   * Is this chat a GUEST's DM? One definition, derived rather than stored, so a
   * bridge opened by a spawn, a resume or a boot reattach all agree — and so
   * nothing has to carry a flag through those three paths.
   *
   * A DM's chat id IS the sender's user id and is always positive; a group's is
   * negative. So "a private chat that is not the owner's" is the whole rule —
   * and in DM-only mode there is no owner to except, the operator's own DM
   * included.
   */
  const isGuestChat = (chatId: number, threadId?: number) =>
    guestsOn && threadId == null && chatId > 0 && (dmOnlyMode || chatId !== loadTgOwner());
  // Mutable bridge state, closed over by the returned handle (see stop()/status()).
  let stopped = false;
  let polling = false;
  let botUsername: string | null = null;
  let tokenError: string | null = null;
  let reconcileTimer: ReturnType<typeof setInterval> | null = null;
  let pollAbort: AbortController | null = null;
  const bridges = new Map<string, Bridge>();
  // Names of topics we've seen created/renamed (chatId:threadId → name), so a
  // manually-created topic keeps its name instead of the GUI defaulting it.
  const topicNames = new Map<string, string>();

  const tg = async (method: string, params: object, signal?: AbortSignal): Promise<any> => {
    try {
      const r = await fetch(`${api}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(params),
        // A call with no deadline is how a bridge goes permanently mute. The
        // writes are SERIAL (`makeSendQueue`), so a single request that never
        // settles holds every later message behind it — for ever, with nothing
        // logged, while the channel keeps RECEIVING perfectly: measured on a
        // live instance, a topic whose last send was a burst of uploads 50
        // minutes earlier, its agent still answering into a void.
        // The long-poll brings its own signal and keeps it: it waits on purpose.
        signal: signal ?? AbortSignal.timeout(API_TIMEOUT_MS),
      });
      return await r.json();
    } catch {
      return null;
    }
  };

  /** A bridge's address, for a log line that says WHICH topic went quiet. */
  const chatLabel = (b: Bridge): string => `${b.chatId}${b.threadId ? `/${b.threadId}` : ""}`;

  /** `tg`, but a flood-control refusal is waited out rather than dropped. */
  const noFlood = <T>(b: Bridge, call: () => Promise<T>): Promise<T> =>
    withFloodControl(call, {
      sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
      onWait: (ms) =>
        console.log(`telegram: ${chatLabel(b)} rate-limited by Telegram, holding ${Math.round(ms / 1000)}s`),
    });

  // Purge old attachments at startup — media/ only grows otherwise.
  purgeMedia(mediaDir(), Date.now() - MEDIA_MAX_AGE_MS);

  const mediaDirFor =
    opts.mediaDirFor ??
    (() => {
      const d = mediaDir();
      fs.mkdirSync(d, { recursive: true });
      return d;
    });
  /** The bridge's media directory. In multi-tenant it is its agent's GROUP
   *  directory, so the first message of a new topic — which by construction
   *  finds no session yet — waits for the agent rather than landing anywhere
   *  shared. Bounded: past it the attachment is refused, said, never misfiled. */
  const mediaDirForBridge = async (b: Bridge): Promise<string> => {
    const deadline = Date.now() + (multiTenant ? 60_000 : 0);
    for (;;) {
      try {
        return mediaDirFor(b.sessionId);
      } catch (e) {
        if (Date.now() >= deadline) throw e;
        await new Promise<void>((r) => setTimeout(r, 300));
      }
    }
  };

  /** Download one attachment to MEDIA_DIR; returns the absolute path.
   *  Throws with a user-facing reason on any failure. */
  const downloadAttachment = async (att: TgAttachment, b: Bridge): Promise<string> =>
    fetchAttachmentInto(att, await mediaDirForBridge(b));
  /** The download itself, into a directory the caller resolved (an agent's
   *  media dir, or a room's). */
  const fetchAttachmentInto = async (att: TgAttachment, dir: string): Promise<string> => {
    if (att.fileSize && att.fileSize > TG_FILE_LIMIT)
      throw new Error("file too large (Telegram bot limit: 20 MB)");
    const f = await tg("getFile", { file_id: att.fileId });
    if (!f?.ok) throw new Error(f?.description ?? "getFile failed");
    // Bounded for the same reason as the upload: this is the other direction of
    // the same transfer, and a download that never settles leaves the user's
    // attachment in limbo with no reason given. It does not hold the poll (the
    // loop never awaits `handleUpdate`), so the loss is one message, not the
    // channel — still a loss, and still silent until now.
    const r = await fetch(`https://api.telegram.org/file/bot${token}/${f.result.file_path}`, {
      signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`download HTTP ${r.status}`);
    const dest = path.join(dir, mediaFileName(att));
    const data = Buffer.from(await r.arrayBuffer());
    try {
      // `wx`: never through an existing name or a symlink; never world-readable.
      fs.writeFileSync(dest, data, { flag: "wx", mode: multiTenant ? 0o640 : 0o600 });
    } catch (e) {
      // The name is Telegram's file_unique_id: the same file sent again. Reuse
      // it — but only if it is a plain file, never something planted there.
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const st = fs.lstatSync(dest);
      if (!st.isFile() || st.isSymbolicLink()) throw new Error("an unexpected entry sits where the attachment goes");
    }
    return dest;
  };

  // Web-side rename → rename the matching Telegram topic (best effort).
  renameTopicImpl = (chatId, threadId, name) => {
    tg("editForumTopic", { chat_id: chatId, message_thread_id: threadId, name: name.slice(0, 128) });
  };
  // Session ended elsewhere → delete its topic so it disappears from the group
  // (the bot created it, so it can). Irreversible; ignore errors.
  closeTopicImpl = (chatId, threadId) => {
    tg("deleteForumTopic", { chat_id: chatId, message_thread_id: threadId });
  };

  /** One already-split part → one Telegram message; returns its id, or null. */
  const sendPart = async (b: Bridge, part: string): Promise<number | null> => {
    const to = { chat_id: b.chatId, ...(b.threadId ? { message_thread_id: b.threadId } : {}) };
    // Render the agent's Markdown as Telegram HTML; if Telegram rejects it
    // (malformed after a mid-chunk split), resend the raw text as-is.
    const r = await noFlood(b, () =>
      tg("sendMessage", {
        ...to,
        text: mdToTelegramHtml(part),
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    );
    if (r?.ok) return r.result.message_id;
    const raw = await noFlood(b, () => tg("sendMessage", { ...to, text: part, disable_web_page_preview: true }));
    if (raw?.ok) return raw.result.message_id;
    // SAY it. This returned null in silence, which made a refused send
    // indistinguishable from a delivered one — for the user, who is simply
    // never answered, and for anyone reading the log afterwards, where the
    // whole incident leaves no trace at all.
    console.log(`telegram: ${chatLabel(b)} — message NOT delivered: ${refusalReason(raw ?? r)}`);
    return null;
  };

  /** Send a text (split if needed). Goes through the bridge's queue: two
   *  concurrent `fetch` calls would not necessarily arrive in the order they
   *  were issued. Returns the FIRST message's id — the one a preface edits. */
  const send = (b: Bridge, text: string): Promise<number | null> =>
    b.send(async () => {
      let first: number | null = null;
      for (const part of chunk(text)) {
        const id = await sendPart(b, part);
        if (first === null) first = id;
      }
      return first;
    });

  /**
   * A line the BRIDGE authors about ITSELF — the cockpit's own voice, as
   * opposed to anything the agent said.
   *
   * In a GUEST's DM the cockpit's wording is replaced by `guestNotice`'s, or
   * dropped when there is nothing for that person to act on. The distinction
   * only exists because of open DMs: before them, everyone reading a topic was
   * the operator, so "⏸️ pace guard" and "— session ended —" were addressed to
   * someone who knew what they meant.
   */
  const sendOps = (b: Bridge, text: string, kind: GuestNotice): Promise<number | null> | void => {
    if (!b.guest) return send(b, text);
    const line = guestNotice(kind);
    if (line) return send(b, line);
    console.log(`telegram: ${b.key} — ${kind} not shown to a guest`);
  };

  /** Deliver a file the AGENT sent (SendUserFile) into the topic: a PHOTO when
   *  Telegram previews it inline, a DOCUMENT otherwise. A multipart upload of the
   *  bytes — no public URL needed, so it works for a loopback / proxied instance.
   *  Serialised through b.send like every other post so it keeps ordering. */
  const readAgentFile = opts.readAgentFile ?? ((_sid: string | null, p: string) => fs.promises.readFile(p));
  const sendUserFile = (b: Bridge, f: { path: string; name: string }, fromAgent = false): Promise<unknown> =>
    b.send(async () => {
      try {
        // An echoed attachment is the server's own media file; a file the agent
        // sent is read with the agent's rights.
        const buf = fromAgent ? await readAgentFile(b.sessionId, f.path) : await fs.promises.readFile(f.path);
        const photo = telegramPhotoable(f.name);
        const form = new FormData();
        form.append("chat_id", String(b.chatId));
        if (b.threadId) form.append("message_thread_id", String(b.threadId));
        form.append(photo ? "photo" : "document", new Blob([buf]), f.name);
        // This upload used to be fire-and-forget: the response was never read,
        // so a refusal looked exactly like a delivery, and it had no deadline
        // at all — on a queue that is serial, the one call most likely to stall
        // (megabytes, uploaded) was also the only one able to stall for ever.
        const r = await noFlood(b, () =>
          fetch(`${api}/${photo ? "sendPhoto" : "sendDocument"}`, {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
          }).then((x) => x.json() as Promise<{ ok?: boolean; description?: string } | null>),
        );
        if (!r?.ok) throw new Error(refusalReason(r));
      } catch (e: any) {
        console.log(`telegram: ${chatLabel(b)} — upload of ${f.name} failed: ${e?.message ?? e}`);
        sendOps(b, "⚠️ couldn't send " + f.name + " (" + (e?.message ?? e) + ")", "upload-failed");
      }
    });

  /** Replace the content of an already sent message (the preface → the real
   *  block). Text too long for one message: the 1st part replaces, the rest
   *  follows. A failed edit → the preface stays in place, still accurate. */
  const editText = (b: Bridge, msgId: number, text: string): Promise<void> =>
    b.send(async () => {
      const parts = chunk(text);
      const r = await tg("editMessageText", {
        chat_id: b.chatId,
        message_id: msgId,
        text: mdToTelegramHtml(parts[0]),
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      if (!r?.ok)
        await tg("editMessageText", {
          chat_id: b.chatId,
          message_id: msgId,
          text: parts[0],
          disable_web_page_preview: true,
        });
      for (const part of parts.slice(1)) await sendPart(b, part);
    });

  // Fold each bridge into the ONE registry: its session becomes a channel
  // carrying the Telegram binding, so it shows up (and is pilotable) in the web
  // UI too. The server fills cwd/branch on ready; here we own the binding.
  const persist = () => {
    for (const b of bridges.values()) {
      if (!b.sessionId) continue;
      const existing = channelForTelegram(b.chatId, b.threadId);
      // The General (no threadId) is the environment's main channel — always
      // named "general". Topics seed their name from the topic once, and a
      // GUEST's DM from the person writing: without that exception every guest
      // would be upserted as "general", and the group would read as a column of
      // identical rows instead of a list of people.
      const name = b.guest || b.threadId ? (b.name && !existing?.name ? b.name : undefined) : "general";
      upsertChannel({
        sessionId: b.sessionId,
        ...(name ? { name } : {}),
        // Born in Telegram = mirrored by definition, written ONCE. Never
        // re-assert it: `persist` runs on every `ready`, and overwriting a
        // `mirror: false` chosen from the web would make the topic come back in
        // a loop, right after it was deleted.
        ...(existing?.mirror === undefined ? { mirror: true } : {}),
        telegram: { chatId: b.chatId, ...(b.threadId ? { threadId: b.threadId } : {}) },
      });
    }
  };

  /**
   * Remember what this binding has delivered, so a later reattach replays the
   * gap instead of losing it (`src/tg-replay.ts`). One small synchronous write
   * per delivered message — the same cost, and the same reason, as the tail's
   * `writePos`: a resume point written only AFTER the content was consumed.
   */
  const markDelivered = (b: Bridge, next: DeliveredMark): void => {
    b.delivered = advanceMark(b.delivered, next);
    saveTgDelivered(b.key, b.delivered);
  };

  /** Open (or resume) a session for a chat/topic and wire its events to Telegram. */
  const openBridge = (
    key: string,
    chatId: number,
    threadId: number | undefined,
    opts: { resumeId?: string; worktree?: boolean; name?: string; profile?: string; backfill?: boolean } = {},
  ): Bridge => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: {
        ...(authCookie ? { cookie: authCookie } : {}),
        ...(bridgeSecret ? { "x-shadok-bridge": bridgeSecret } : {}),
      },
    });
    const b: Bridge = {
      key,
      chatId,
      threadId,
      ws,
      sessionId: opts.resumeId ?? null,
      ready: false,
      pending: [],
      pendingActions: [],
      worktree: opts.worktree,
      backfill: opts.backfill,
      // A reattach resumes a binding that already has a history in its chat, so
      // it gets a resume point. A fresh topic does not: `backfill` is its own
      // replay, and handing it a mark as well would post the gap twice.
      ...(opts.resumeId && !opts.backfill
        ? (() => {
            const mark = loadTgDelivered()[key] ?? null;
            return { delivered: mark, replayFrom: mark };
          })()
        : { delivered: null }),
      guest: isGuestChat(chatId, threadId),
      showTools: tgToolsEnabled(key),
      name: opts.name,
      send: makeSendQueue(),
      typing: makeTyping(() =>
        tg("sendChatAction", {
          chat_id: chatId,
          ...(threadId ? { message_thread_id: threadId } : {}),
          action: "typing",
        }),
      ),
    };
    bridges.set(key, b);

    ws.on("open", () => {
      ws.send(
        JSON.stringify(
          opts.resumeId
            ? { type: "start", resume: opts.resumeId, cwd: process.cwd(), origin: "telegram", ...(opts.profile ? { profile: opts.profile } : {}) }
            : {
                type: "start",
                cwd: process.cwd(),
                origin: "telegram",
                worktree: !!opts.worktree,
                ...(opts.profile ? { profile: opts.profile } : {}),
                // A GUEST's spawn. The marker says only "this is a guest" — the
                // group and the profile are resolved server-side from the
                // configuration (invariant 49), so this frame cannot choose
                // where a stranger's agent lands nor what role it carries. A
                // resume needs none of it: the channel's stored group decides.
                // `guestKey` is the one thing the server cannot work out on its
                // own: the channel's Telegram binding is written at `ready`,
                // after the spawn that needs it. It names a DIRECTORY inside
                // the group's home and nothing else — no group, no profile, no
                // rights — and it is believed only on the bridge's own socket.
                ...(b.guest ? { guest: true, guestKey: chatId } : {}),
                // Who wrote, for the group's first-run script.
                ...(b.guest && b.name ? { guestName: b.name } : {}),
              },
        ),
      );
    });
    ws.on("message", (raw) => {
      let m: any;
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      switch (m.type) {
        case "history": {
          const all: any[] = Array.isArray(m.turns) ? m.turns : [];
          // A freshly-created topic replays recent history so the mirror is not
          // born empty (the flag arrives before `ready`, so it gates exactly
          // once). It also SEEDS the resume point: without that, the gap after
          // this bridge's first death would be measured from nothing and
          // replayed as "no mark" — i.e. not at all.
          if (b.backfill) {
            b.backfill = false;
            b.replayFrom = null;
            // Filtered BEFORE the slice, so a compaction summary (or a web-only
            // card) does not take one of the fifteen places — same rule as the
            // reconnect's replay (`isMirrorable`).
            const turns = all.filter(isMirrorable).slice(-15);
            if (!turns.length) break;
            send(b, `— history resumed (last ${turns.length} exchanges) —`);
            for (const t of turns) {
              const txt = String(t?.text ?? "").trim();
              if (txt) send(b, t.role === "user" ? "👤 " + txt : txt);
            }
            const last = turns[turns.length - 1];
            markDelivered(b, { at: typeof last?.at === "number" ? last.at : Date.now() });
            break;
          }
          // A RECONNECT posts the gap and only the gap: everything written
          // while no bridge was attached to carry it. The mark is consumed here
          // whatever the plan says, so a second `history` (a later resume on the
          // same bridge) can never replay the same window twice.
          const mark = b.replayFrom;
          b.replayFrom = null;
          if (!mark) break;
          const plan = replayPlan(all, mark);
          if (!plan.post.length) break;
          console.log(
            `telegram: ${b.key} — replaying ${plan.post.length} message(s) missed while no bridge was attached` +
              (plan.dropped ? ` (+${plan.dropped} older dropped)` : ""),
          );
          send(b, replayHeader(plan.post.length, plan.dropped));
          for (const t of plan.post) {
            const txt = t.text.trim();
            // A replayed prompt keeps its author: the history carries the
            // `⟦platform · time · who⟧` header's fields, so the same label the
            // live echo would have printed is available here (see `loadHistory`).
            send(b, t.role === "user" ? promptEchoLabel(t.origin, false, t.from) + "\n" + txt : txt);
          }
          const last = plan.post[plan.post.length - 1];
          markDelivered(b, { at: typeof last.at === "number" ? last.at : Date.now() });
          break;
        }
        case "ready":
          b.sessionId = m.sessionId;
          b.ready = true;
          // A `ready` is a turn boundary: a restart (a reload, the auto-reload
          // of an IDLE agent, a Claude Code update) broadcasts `working` and
          // then `ready`, never `turn-done` — so "typing…" kept beating in the
          // topic while nothing ran. When a turn IS running, the server sends
          // `working` again after `ready` (attach, recovery).
          b.typing.stop();
          persist();
          for (const p of b.pending.splice(0)) ws.send(JSON.stringify(p));
          for (const a of b.pendingActions.splice(0)) ws.send(JSON.stringify(a));
          break;
        case "working":
          // Heartbeat, not a one-shot: Telegram's indicator dies after ~5 s
          // (and on every message we send) while a turn runs for minutes.
          b.typing.start();
          break;
        case "stream-text": {
          if (!m.text?.trim()) break;
          // Marked here rather than after each branch: both of them deliver
          // THIS block (one posts it, the other replaces the preface that
          // already carried it), so the resume point moves either way. The
          // transcript's own `at` is used where present — it is the clock a
          // replayed turn is compared in.
          markDelivered(b, { at: typeof m.at === "number" ? m.at : Date.now() });
          // Is this block the authoritative twin of a preface already shown?
          // (the tail only delivers it once the question is answered). If so we
          // EDIT the existing message — clean Markdown replaces the screen's
          // unwrapped text — instead of posting a duplicate.
          if (b.prefaceText && prefaceMatches(b.prefaceText, m.text)) {
            const id = b.prefaceMsgId;
            b.prefaceText = undefined;
            b.prefaceMsgId = undefined;
            if (id !== undefined) editText(b, id, m.text);
            break;
          }
          send(b, m.text);
          break;
        }
        case "prompt-echo": {
          // The server already excludes the sender: what arrives here
          // necessarily comes from ANOTHER client. We show it, marked — a bot
          // cannot post under the user's name.
          if (!m.text?.trim()) break;
          // The echo has no transcript time — it is broadcast at submit, before
          // Claude Code writes the prompt down — so the resume point takes our
          // own delivery instant, and the TEXT comes with it: that is what lets
          // a replay recognise this prompt instead of posting it twice (see
          // `DeliveredMark.text`).
          markDelivered(b, { at: Date.now(), text: String(m.text) });
          const label = promptEchoLabel(m.origin, m.auto, m.from);
          // A file pasted into the web composer is a MEDIA, not a path. The web
          // renders its marker as a thumbnail; printing the marker here left the
          // person reading the topic with an absolute path and nothing to look
          // at. Upload it instead, so both surfaces show the same thing.
          // Only the bridge's OWN media directory counts (invariant 60): a
          // marker naming another group's file is left as text, never uploaded.
          let ownDir = mediaDir();
          try { ownDir = mediaDirFor(b.sessionId); } catch { /* not known yet: the flat dir, which holds no group's file */ }
          const att = attachmentsInPrompt(m.text, ownDir);
          if (!att.files.length) {
            send(b, label + "\n" + m.text);
            break;
          }
          const extra = att.dropped ? `\n(+${att.dropped} more not sent)` : "";
          // The caption first, then its files: the bridge's queue is serial, so
          // this order is the order they arrive in.
          send(b, att.prose ? `${label}\n${att.prose}${extra}` : label + extra);
          for (const f of att.files) sendUserFile(b, f);
          break;
        }
        case "stream-tool":
          // A SendUserFile is a delivered file, not tool noise: upload it (photo
          // or document) regardless of /tools.
          if ((m.name === "SendUserFile" || m.name === "ShadokFile") && Array.isArray(m.files) && m.files.length) {
            for (const f of m.files) sendUserFile(b, f, true);
            break;
          }
          // Hidden by default: on a slightly long turn the agent's answer
          // drowns under "→ Read …" lines. /tools turns them back on per
          // channel.
          if (b.showTools) sendOps(b, "→ " + m.name + (m.summary ? "  " + m.summary : ""), "tool-activity");
          break;
        case "dialog":
          // The turn is suspended on a question — Claude isn't "typing",
          // it's waiting for the user. Stop the heartbeat.
          b.typing.stop();
          // A TUI question → inline keyboard. On multi-select toggles the
          // server re-sends the dialog; edit the existing keyboard in place.
          if (b.dialogMsgId) {
            b.send(() =>
              tg("editMessageReplyMarkup", {
                chat_id: b.chatId,
                message_id: b.dialogMsgId,
                reply_markup: dialogKeyboard(m),
              }),
            );
          } else {
            // The text written just before the question: the server read it
            // off the screen, because the transcript only delivers it AFTER the
            // answer. Without it the user chooses blind. The queue guarantees
            // it really precedes the keyboard.
            if (m.preface?.trim()) {
              b.prefaceText = m.preface;
              b.prefaceMsgId = undefined;
              send(b, m.preface).then((id) => {
                if (id !== null) b.prefaceMsgId = id;
              });
            }
            b.awaitingFreetext = undefined; // new question: the previous wait is void
            b.send(() =>
              tg("sendMessage", {
                chat_id: b.chatId,
                ...(b.threadId ? { message_thread_id: b.threadId } : {}),
                // Body + question, bounded: this message does not go through
                // `chunk()` (it carries the keyboard, which cannot be cut in
                // two). Past Telegram's limit the send failed — so NO keyboard
                // at all, and the turn stayed suspended on an unreachable
                // question. See `dialogText`.
                text: dialogText(m),
                reply_markup: dialogKeyboard(m),
              }).then((r) => {
                if (r?.ok) b.dialogMsgId = r.result.message_id;
                // Say it rather than leaving the channel silent: with no
                // keyboard, the only way out is the web UI or /stop.
                else sendOps(b, `⚠️ Telegram refused the question's keyboard (${r?.description ?? "unknown reason"}). Answer from the web UI, or /stop.`, "no-keyboard");
              }),
            );
          }
          break;
        case "turn-done":
          b.dialogMsgId = undefined; // any dialog is resolved once the turn ends
          b.awaitingFreetext = undefined; // no question waiting for text any more
          // A preface's authoritative twin arrives WITHIN the turn that follows
          // the answer; past the end of the turn it will not come. So disarm,
          // otherwise a later text could match it and edit an old message.
          b.prefaceText = undefined;
          b.prefaceMsgId = undefined;
          // The interrupted turn has just settled: NOW send the message that was
          // refused. These resets run first — the turn really did end, and
          // skipping them would leave a stale keyboard or preface behind. But
          // `typing` keeps running: a new turn starts in the same breath, and
          // stopping it would only make the indicator blink.
          if (b.preempting) {
            const text = b.preempting;
            b.preempting = undefined;
            clearTimeout(b.preemptTimer);
            promptTo(b, text, b.lastSentFrom, true);
            break;
          }
          b.typing.stop();
          break;
        case "pace-blocked":
          // The prompt was refused by the pace guard (there is no "force"
          // button here) — say so instead of staying silent, and drop the
          // optimistic typing started at message receipt.
          b.typing.stop();
          sendOps(b, "⏸️ pace guard: " + (m.reason ?? "over the ideal pace") + "\nYour message was not sent — retry later.", "pace-blocked");
          break;
        case "error":
          // The door is at its CEILING (`guestAdmitVerdict`): no agent was
          // created, so this bridge will never be ready. Asked first, before
          // the preempt check — which only ever fires on `busy` — because
          // everything below it assumes a session that exists.
          //
          // Said in guest words, then CLOSED: closing drops the bridge from
          // `bridges`, so the person's NEXT message asks the server again. Kept
          // open, it would queue every later message in `pending` for ever —
          // and "try again later" has to be an instruction that works.
          if (m.code === GUEST_FULL_CODE) {
            b.typing.stop();
            console.log(`telegram: ${b.key} — not admitted: ${String(m.message ?? "").slice(0, 160)}`);
            sendOps(b, "⚠️ " + m.message, "door-full");
            try { ws.close(); } catch { /* already closing */ }
            break;
          }
          // The group's first-run script failed: no agent either, so the same
          // close — but here "send that again" is the truth, the next message
          // starts the conversation over.
          if (m.code === GUEST_INIT_CODE) {
            b.typing.stop();
            console.log(`telegram: ${b.key} — not prepared: ${String(m.message ?? "").slice(0, 160)}`);
            sendOps(b, "⚠️ " + m.message, "error");
            try { ws.close(); } catch { /* already closing */ }
            break;
          }
          // Écrire pendant un tour en cours : plutôt que de refuser et de PERDRE
          // le message, on rend la main à l'utilisateur — échap, puis on rejoue
          // son texte dès que le tour se termine. Telegram n'a pas de bouton
          // « interrompre » : sans ça, le refus est un cul-de-sac.
          if (shouldPreempt({ code: m.code, text: b.lastSent, lastRetried: b.lastRetried })) {
            const text = b.lastSent!;
            b.lastRetried = text;
            b.preempting = text;
            b.ws.send(JSON.stringify({ type: "key", key: "escape" }));
            // Nothing to announce when it works: the answer to the new message
            // IS the confirmation, and one more line on every send is just
            // noise. What stays spoken is the FAILURE, just below — there,
            // silence would let someone believe their message went out.
            // Filet : si l'échap ne fait pas retomber le tour (agent coincé),
            // le message resterait en attente pour toujours, sans un mot.
            clearTimeout(b.preemptTimer);
            b.preemptTimer = setTimeout(() => {
              if (b.preempting !== text) return;
              b.preempting = undefined;
              b.typing.stop();
              sendOps(b, "⚠️ Couldn't take the hand back — your message was not sent. Try /stop, then send it again.", "preempt-failed");
            }, PREEMPT_TIMEOUT_MS);
            break;
          }
          // The agent's terminal stopped taking input and the server's own
          // restart did not bring it back (`src/submit-recovery.ts`). Unlike the
          // refusals below, this one DOES end what the person is waiting on —
          // no turn-done will ever come for a prompt that never went in — and
          // it gets its own wording, because the generic "send that again" is
          // the one thing that cannot work here.
          if (m.code === UNRESPONSIVE_CODE) {
            b.typing.stop();
            sendOps(b, "⚠️ " + m.message, "unresponsive");
            break;
          }
          // No typing.stop() here: fail() errors ("a response is already in
          // progress") don't end the running turn — turn-done/exited will.
          sendOps(b, "⚠️ " + m.message, "error");
          break;
        case "exited":
          b.typing.stop();
          b.awaitingFreetext = undefined;
          sendOps(b, "— session ended —", "exited");
          break;
        case "stopped":
          // The agent was DELETED — the cockpit's ✕, "End session", /end, or a
          // closed topic. Its channel row is gone with it, so this bridge now
          // points at nothing: keeping it would send every later message into a
          // dead session, and the person on the other side would get "something
          // went wrong" for ever with no way out. Closing it drops it from
          // `bridges` (see `ws.on("close")`), so the NEXT message opens a fresh
          // agent — `bridgeFor` finds no channel to resume, which is exactly
          // what a deleted agent should mean.
          b.typing.stop();
          b.awaitingFreetext = undefined;
          console.log(`telegram: ${b.key} — its agent was ended, the next message starts a new one`);
          try { ws.close(); } catch { /* already closing */ }
          break;
      }
    });
    ws.on("close", () => {
      b.typing.stop();
      if (bridges.get(key) !== b) return;
      bridges.delete(key);
      // SAY it. A bridge dying is what opens the mirror's gap, and it used to
      // leave no trace at all — so an operator whose web messages stopped
      // reaching the topic had nothing to read, on either side. The reconcilers
      // reattach it within ~5s when its agent is still alive.
      console.log(`telegram: ${key} — bridge closed; nothing reaches this chat until it is reattached`);
    });
    ws.on("error", () => {});
    return b;
  };

  const bridgeFor = (key: string, chatId: number, threadId?: number, name?: string): Bridge => {
    const existing = bridges.get(key);
    // A live socket is not proof that the agent behind it still exists: a
    // deleted channel leaves a bridge pointing at a dead session (the `stopped`
    // frame closes it, but a removal that never broadcast one — a reconcile, a
    // crashed server — would not). The registry is the authority on where a
    // session lives (invariant 1), so it is asked here too, and a bridge it no
    // longer knows is dropped rather than reused.
    if (existing && existing.ws.readyState <= WebSocket.OPEN) {
      if (!existing.sessionId || loadChannels().some((c) => c.sessionId === existing.sessionId)) return existing;
      console.log(`telegram: ${key} — its agent is gone from the registry, starting a new one`);
      bridges.delete(key);
      try { existing.ws.close(); } catch { /* already closing */ }
    }
    const saved = channelForTelegram(chatId, threadId);
    // The board's General (no threadId, a group) is the environment's home base.
    // The web home channel has `home: true` but NO Telegram binding until now, so
    // `channelForTelegram` misses it and we would spawn a SECOND "general" beside
    // it. Adopt the home session instead so the one channel gains the binding.
    const chans = loadChannels();
    const adoptId =
      !saved && threadId == null && chatId < 0 ? homeChannelForGeneral(chans) : null;
    const adopted = adoptId ? chans.find((c) => c.sessionId === adoptId) : undefined;
    const resumeId = saved?.sessionId ?? adoptId ?? undefined;
    // Carry the topic's profile so a re-created session keeps its role/secrets
    // (else its cron scripts lose their env). saved?.profile is a name or null.
    const profile = saved?.profile ?? adopted?.profile ?? undefined;
    return openBridge(key, chatId, threadId, { resumeId, name, profile });
  };

  // `from`: who typed it, carried so the OTHER clients (the web cockpit) can
  // name the author instead of showing an anonymous "pilot (elsewhere)".
  const promptTo = (b: Bridge, text: string, from?: string, resend = false, voice = false) => {
    b.lastSent = text;
    // A resend must keep the original author; only a NEW message sets one.
    if (!resend) b.lastSentFrom = from;
    // Un message NEUF rouvre le droit d'interrompre ; un renvoi, non — sinon
    // deux clients qui se disputent la session se relancent indéfiniment.
    if (!resend) b.lastRetried = undefined;
    const frame = promptFrame(text, from, voice);
    if (b.ready && b.ws.readyState === WebSocket.OPEN) b.ws.send(JSON.stringify(frame));
    else b.pending.push(frame);
  };

  const reply = (chatId: number, threadId: number | undefined, text: string, extra: object = {}) =>
    tg("sendMessage", {
      chat_id: chatId,
      ...(threadId ? { message_thread_id: threadId } : {}),
      text,
      disable_web_page_preview: true,
      ...extra,
    });

  // Signed-out announcement: wired here rather than next to renameTopicImpl
  // because it needs `reply`, which is defined just above.
  announceLoggedOutImpl = () => {
    const group = loadTgGroup();
    if (group === null) return false; // nowhere to speak — don't burn the notice
    reply(
      group,
      undefined,
      "🔐 This shadok-ai instance is signed out of Claude — agents can't start.\nSend /login here to fix it.",
    );
    return true;
  };

  // A flushed album: download everything, then ONE prompt with all the paths.
  // One failed file doesn't sink the album — it's reported, the rest is sent.
  const albums = makeAlbumBuffer<{ b: Bridge; att: TgAttachment; caption?: string; from?: string }>(async (_gid, items) => {
    const b = items[0].b;
    const caption = items.find((i) => i.caption)?.caption;
    const ok: PromptItem[] = [];
    const failed: string[] = [];
    for (const i of items) {
      try {
        // Telegram does not put a voice note in a media group, so this cannot
        // happen — but the album prompt hands PATHS to an agent that cannot
        // read audio, and a defensive skip is cheaper than finding out.
        if (i.att.kind === "voice") continue;
        const p = await downloadAttachment(i.att, b);
        const item: PromptItem = { path: p, kind: i.att.kind };
        if (i.att.kind === "video") {
          // Two stills per clip and no transcription: ten videos in one album
          // would otherwise mean sixty images and several minutes of whisper
          // before the agent is even woken.
          const look = await lookAtVideo(p, {
            durationSec: i.att.durationSec,
            maxFrames: ALBUM_FRAMES,
            transcribe: false,
            notify: (line) => void reply(b.chatId, b.threadId, line),
          });
          Object.assign(item, {
            ...(look.durationSec ? { durationSec: look.durationSec } : {}),
            ...(look.frames ? { frames: look.frames } : {}),
            ...(look.audioNote ? { audioNote: look.audioNote } : {}),
          });
        }
        ok.push(item);
      } catch (e: any) {
        failed.push(
          tooBigFor(i.att, e)
            ? `${i.att.fileName ?? i.att.fileUniqueId} (over the 20 MB Telegram ceiling)`
            : `${i.att.fileName ?? i.att.fileUniqueId} (${e?.message ?? e})`,
        );
      }
    }
    if (failed.length) reply(b.chatId, b.threadId, "⚠️ download failed: " + failed.join(", "));
    if (ok.length) promptTo(b, attachmentPrompt(ok, caption), items.find((i) => i.from)?.from);
    else b.typing.stop(); // nothing to send: do not leave "typing" running
  });

  /** `closing` — the agent is being ended for good (`/end`), as opposed to
   *  reset (`/new`); only then does what targeted it go too. */
  const endBinding = (key: string, chatId: number, threadId: number | undefined, closing: boolean) => {
    const b = bridges.get(key);
    if (b) {
      b.ws.send(JSON.stringify({ type: "stop" }));
      b.ws.close();
      bridges.delete(key);
    }
    // The session is stopped → drop it from the one registry (removes it from
    // the web UI too).
    const ch = channelForTelegram(chatId, threadId);
    if (!ch) return undefined;
    removeChannel(ch.sessionId);
    // The row is dropped HERE, before the server ever handles the `stop` above,
    // so its `endChannel` finds no channel and cannot tell a closed agent from
    // the home base — it deletes nothing in that case, and the decision is ours.
    // `/new` is a reset, not a close, and the home base is never closed: both
    // keep their schedules, exactly as before.
    if (!closing || isHomeChannel(ch)) return undefined;
    return opts.onChannelClosed?.(ch.sessionId);
  };

  /**
   * Apply `dmGate` to a private message. Returns the verdict the caller must
   * act on: `allow` (the owner), `guest` (a stranger, with open DMs on) or
   * `false` when the message must go no further.
   */
  const guardDm = async (msg: any): Promise<"allow" | "guest" | false> => {
    const from = msg.from?.id as number | undefined;
    const verdict = dmGate(loadTgOwner(), from, guestsOn, dmOnlyMode);
    if (verdict === "allow") return "allow";
    if (verdict === "guest") return "guest";
    if (verdict === "pair") {
      // No owner yet: the only message that gets anywhere is a valid code, and
      // it is consumed — it is a pairing, not a prompt for an agent.
      const code = pairingCodeOf(msg.text);
      const v = code ? redeemPairingCode(code) : "none";
      if (v === "ok") {
        saveTgOwner(from!);
        console.log(`telegram: DM paired with user ${from} — others will be refused`);
        await reply(msg.chat.id, undefined, "✅ Paired — this bot's DMs are now yours. Send a message to talk to your agent.");
      } else {
        if (code) console.log(`telegram: DM pairing refused for user ${from} (${v})`);
        await reply(msg.chat.id, undefined, pairingRefusal(v));
      }
      return false;
    }
    console.log(`telegram: refused DM from user ${from ?? "?"} (not the owner)`);
    await reply(msg.chat.id, undefined, "⛔ This bot is private.");
    return false;
  };

  /**
   * A message in a ROOM's topic: stored as a room message, and that is all.
   * Called BEFORE anything that resolves a bridge — `bridgeFor` opens a
   * session, so a room topic that fell through to it would get an agent, the
   * one thing a room must never have. Commands get a plain answer for the same
   * reason: `/spawn` here must not quietly put an agent into the topic.
   */
  const handleRoomMessage = async (room: Room, msg: any, cmd: { cmd: string } | null, att: TgAttachment | null) => {
    const chatId = msg.chat.id as number;
    const threadId = msg.message_thread_id as number | undefined;
    if (cmd) {
      await reply(chatId, threadId, "💬 This topic is a room: people talk here, there is no agent. Start an agent from the General topic with /spawn.");
      return;
    }
    let text = typeof msg.text === "string" ? msg.text : typeof msg.caption === "string" ? msg.caption : "";
    if (att) {
      try {
        const p = await fetchAttachmentInto(att, opts.rooms!.mediaDir(room.id));
        const line = attachmentPrompt([{ path: p, kind: att.kind === "image" ? "image" : "file" }]);
        text = text ? line + "\n" + text : line;
      } catch (e: any) {
        await reply(chatId, threadId, tooBigFor(att, e) ? tooLargeNotice(att) : `⚠️ couldn't save that file (${e?.message ?? e})`);
        if (!text) return;
      }
    }
    if (!text.trim()) return;
    opts.rooms!.post(room.id, {
      author: senderName(msg.from) ?? "telegram",
      text,
      tgMessageId: typeof msg.message_id === "number" ? msg.message_id : undefined,
    });
  };

  /** One serial queue per room topic, so a burst keeps its order. */
  const roomQueues = new Map<string, ReturnType<typeof makeSendQueue>>();
  const roomLabel = (t: TgBinding) => `room ${t.chatId}/${t.threadId}`;
  const sendRoomMessage = (room: Room, author: string, text: string) => {
    const to = room.telegram;
    if (stopped || !to || to.threadId == null || !opts.rooms) return;
    let q = roomQueues.get(room.id);
    if (!q) roomQueues.set(room.id, (q = makeSendQueue()));
    const dest = { chat_id: to.chatId, message_thread_id: to.threadId };
    const flood = <T>(call: () => Promise<T>) =>
      withFloodControl(call, {
        sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
        onWait: (ms) => console.log(`telegram: ${roomLabel(to)} rate-limited by Telegram, holding ${Math.round(ms / 1000)}s`),
      });
    let dir: string;
    try { dir = opts.rooms.mediaDir(room.id); } catch { dir = mediaDir(); }
    const { files, prose } = attachmentsInPrompt(text, dir);
    void q(async () => {
      for (const part of chunk(telegramLine({ author, text: prose.trim() || (files.length ? "📎" : "") }))) {
        const r = await flood(() => tg("sendMessage", { ...dest, text: mdToTelegramHtml(part), parse_mode: "HTML", disable_web_page_preview: true }));
        if (r?.ok) continue;
        const raw = await flood(() => tg("sendMessage", { ...dest, text: part, disable_web_page_preview: true }));
        if (!raw?.ok) console.log(`telegram: ${roomLabel(to)} — message NOT delivered: ${refusalReason(raw ?? r)}`);
      }
      for (const f of files) {
        try {
          const buf = await fs.promises.readFile(f.path);
          const photo = telegramPhotoable(f.name);
          const form = new FormData();
          form.append("chat_id", String(to.chatId));
          form.append("message_thread_id", String(to.threadId));
          form.append(photo ? "photo" : "document", new Blob([buf]), f.name);
          const r = await flood(() =>
            fetch(`${api}/${photo ? "sendPhoto" : "sendDocument"}`, { method: "POST", body: form, signal: AbortSignal.timeout(TRANSFER_TIMEOUT_MS) })
              .then((x) => x.json() as Promise<{ ok?: boolean; description?: string } | null>),
          );
          if (!r?.ok) throw new Error(refusalReason(r));
        } catch (e: any) {
          console.log(`telegram: ${roomLabel(to)} — upload of ${f.name} failed: ${e?.message ?? e}`);
        }
      }
    });
  };

  const handleMessage = async (msg: any) => {
    const att = attachmentOf(msg);
    if (typeof msg.text !== "string" && !att) return;
    const chat = msg.chat;
    if (allowed.length && !allowed.includes(String(chat.id))) {
      await reply(chat.id, msg.message_thread_id, "⛔ this bot is restricted.");
      return;
    }
    // DMs belong to ONE owner, paired with the cockpit's code. An explicit
    // allowlist still wins (it has already filtered above): this is the
    // default guard, for an install that configures none.
    // `guest` = a stranger on an instance whose DMs are open: they get their
    // own agent instead of a refusal, and may do nothing but talk (below).
    let guest = false;
    if (chat.type === "private") {
      const verdict = await guardDm(msg);
      if (!verdict) return;
      guest = verdict === "guest";
    }
    const threadId = msg.message_thread_id as number | undefined;
    const isGroup = chat.type === "group" || chat.type === "supergroup";
    // Commands only exist in text messages — a caption is never a command.
    // Not `const`: a guest's `/start` is taken out of the dispatcher's hands
    // below, and becomes the opening prompt of their own agent instead.
    let cmd = typeof msg.text === "string" ? parseCommand(msg.text) : null;
    // Is this message Telegram's own `/start`, from someone who has not written
    // anything yet (`guestOpeningPrompt`)?
    let guestOpening = false;

    // DM-only mode: a group chat reaches nothing at all, and that refusal sits
    // ABOVE the board logic on purpose — a group bound before the switch must
    // stop working too, or the mode's guarantee would depend on when the
    // instance was set up. It is also what prevents `/setup` here: binding a
    // board, and becoming an operator of one, both live below this line.
    const groupClosed = groupChatRefusal(tgSetup);
    if (isGroup && groupClosed) {
      await reply(chat.id, threadId, groupClosed);
      return;
    }

    // One board per instance: a group must be the bound group.
    if (isGroup) {
      const bound = loadTgGroup();
      if (bound === null) {
        // Binding the board needs the pairing code from the web cockpit: a
        // bare /setup used to bind ANY group that sent it, so anyone who found
        // the bot could add it to their own group and drive agents.
        const code = pairingCodeOf(msg.text);
        if (code) {
          const v = redeemPairingCode(code);
          if (v === "ok") {
            saveTgGroup(chat.id);
            // Whoever typed a code only the cockpit's admin can see is the
            // legitimate owner; DMs follow them unless someone already owns them.
            const from = msg.from?.id;
            if (loadTgOwner() === null && typeof from === "number" && !msg.from?.is_bot) saveTgOwner(from);
            // …and they are this board's first operator (src/tg-operators.ts).
            if (typeof from === "number" && !msg.from?.is_bot) saveTgOperators(withOperator(loadTgOperators(), from));
            console.log(`telegram: board group ${chat.id} paired by user ${from ?? "?"}`);
            await reply(chat.id, threadId, "✅ This group is now shadok-ai's board. Use /spawn <name> to create an agent (a forum topic). Enable Topics + make me admin if /spawn fails.");
          } else {
            console.log(`telegram: board pairing refused in chat ${chat.id} (${v})`);
            await reply(chat.id, threadId, pairingRefusal(v));
          }
        } else {
          await reply(chat.id, threadId, "To bind this group as shadok-ai's board, send /setup <code> here. Get the code from the cockpit's Telegram panel (“Pair Telegram”).");
        }
        return;
      }
      if (bound !== chat.id) {
        await reply(chat.id, threadId, "⛔ This shadok-ai instance is bound to another group.");
        return;
      }
    }

    const key = bindKey(chat, threadId);

    // A code in an ALREADY-bound board makes the sender an operator. This is
    // how a group bound before operators existed (or a second person) gets
    // one: pair again from the cockpit's panel, type the code here.
    if (isGroup && cmd && (cmd.cmd === "setup" || cmd.cmd === "start")) {
      const code = pairingCodeOf(msg.text);
      if (code) {
        const from = msg.from?.id as number | undefined;
        // Never leave a live code lying in the group history.
        await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
        if (typeof from !== "number" || msg.from?.is_bot) {
          await reply(chat.id, threadId, "⛔ Only a person can become an operator.");
          return;
        }
        const v = redeemPairingCode(code);
        if (v === "ok") {
          saveTgOperators(withOperator(loadTgOperators(), from));
          console.log(`telegram: user ${from} is now an operator of board ${chat.id}`);
          await reply(chat.id, threadId, `✅ ${senderName(msg.from) ?? "You"} can now run the operator commands (/secret, /login, /update, /spawn <profile>…).`);
        } else {
          console.log(`telegram: operator pairing refused for user ${from} in ${chat.id} (${v})`);
          await reply(chat.id, threadId, pairingRefusal(v));
        }
        return;
      }
    }

    // A ROOM's topic never reaches a bridge (see handleRoomMessage).
    const room = isGroup && opts.rooms ? roomForTopic(opts.rooms.list(), chat.id, threadId) : undefined;
    if (room) {
      await handleRoomMessage(room, msg, cmd, att);
      return;
    }

    // A GUEST talks, and nothing else — the refusal sits ABOVE
    // `commandRequiresOperator`, which only gates the privileged commands and
    // would leave the rest of the cockpit's machinery open (`guestCommandRefusal`).
    if (guest && cmd) {
      // `/web`: the one command a guest may send besides `/start`, when the
      // door hands out web links. Answered here, never forwarded to the agent,
      // and the URL goes back to THIS chat only — that is the whole proof.
      if (cmd.cmd === "web") {
        const answer = opts.webLink?.(chat.id) ?? null;
        if (answer) {
          console.log(`telegram: /web for guest ${chat.id} — ${answer.ok ? "link sent" : answer.reason}`);
          await reply(chat.id, undefined, webLinkReply(answer));
          return;
        }
      }
      const refusal = guestCommandRefusal(cmd.cmd);
      if (refusal) {
        // A refused /secret still carried its value: do not leave it lying in a
        // chat history we do not control.
        if (guestCommandCarriesSecret(cmd.cmd))
          await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
        console.log(`telegram: /${cmd.cmd} refused for guest ${msg.from?.id ?? "?"}`);
        await reply(chat.id, undefined, refusal);
        return;
      }
      // `/start` is the only command that survives that refusal, and it must
      // never reach the dispatcher below: `case "start"` prints the COCKPIT's
      // help page — /spawn, /secret, /login — which is exactly the operator's
      // vocabulary landing in a stranger's chat (invariant 65). It becomes the
      // opening prompt of their own agent instead, so the welcome is written by
      // the profile rather than by this file.
      guestOpening = true;
      cmd = null;
    }

    if (cmd && commandRequiresOperator(cmd.cmd, cmd.arg, (n) => !!getProfile(n))) {
      if (!isOperator(msg.from?.id, loadTgOperators(), loadTgOwner(), !!msg.from?.is_bot)) {
        // A refused /secret or /code still carried its value: don't leave it.
        if (cmd.cmd === "secret" || cmd.cmd === "code" || cmd.cmd === "mtcode") {
          await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
        }
        console.log(`telegram: /${cmd.cmd} refused for user ${msg.from?.id ?? "?"} in ${chat.id} (not an operator)`);
        await reply(chat.id, threadId, operatorRefusal(cmd.cmd));
        return;
      }
    }

    if (cmd) {
      switch (cmd.cmd) {
        case "start":
        case "help":
          await reply(chat.id, threadId, "shadok-ai — talk to your agent by sending a message.\n/spawn <name> — new agent in a topic (groups)\n/stop — interrupt the current turn (esc)\n/new — reset · /end — kill the session · /list — bindings\n/tools [on|off] — show or hide tool calls in this agent\n/secrets — list · /secret KEY value [--overwrite] — set · /unsecret KEY\n/cron — schedule prompts (monitoring/reporting)\n/login — sign this instance in to Claude · /code <code> — finish the sign-in\n/mttoken — provision the group-agent subscription token · /mtcode <code> — finish it\n/setup <code> — pair the bot, or become an operator (code from the cockpit's Telegram panel)\nOperator-only: /secret /unsecret /login /code /mttoken /mtcode /update, and /spawn <profile>");
          return;
        case "setup":
          if (isGroup) await reply(chat.id, threadId, "✅ already this instance's board. To become an operator, send /setup <code> with a code from the cockpit's Telegram panel.");
          return;
        case "spawn": {
          if (!isGroup) {
            await reply(chat.id, threadId, "/spawn works in the board group. In a DM just send a message.");
            return;
          }
          // `/spawn <profile> <name>`: if the first word is a known profile,
          // apply it; otherwise the whole arg is the agent name (no profile).
          // Choosing a profile is operator-only (checked above, same parser).
          const { profile, name } = spawnArgs(cmd.arg, (n) => !!getProfile(n));
          const t = await tg("createForumTopic", { chat_id: chat.id, name: name.slice(0, 128) });
          if (!t?.ok) {
            const why = t?.description ? ` (Telegram: ${t.description})` : "";
            console.log(`telegram: createForumTopic failed for ${chat.id}:`, t?.description ?? t);
            await reply(chat.id, threadId, `⚠️ Couldn't create a topic${why}.\nMake sure this is a supergroup with Topics enabled, and that I'm an admin with 'Manage topics'.`);
            return;
          }
          const newThread = t.result.message_thread_id;
          addTgTopic(newThread);
          // A group agent is isolated in its own worktree (a board of agents).
          openBridge(bindKey(chat, newThread), chat.id, newThread, { worktree: true, name, profile });
          await reply(chat.id, newThread, `🤖 Agent « ${name} »${profile ? ` [${profile}]` : ""} ready (isolated worktree). Send it a task.`);
          return;
        }
        case "profiles": {
          const names = profileNames();
          await reply(chat.id, threadId, names.length ? "Profiles:\n" + names.map((n) => "• " + n).join("\n") + "\n\nUse: /spawn <profile> <name>" : "No profiles yet — create them in the web UI (Profiles panel).");
          return;
        }
        case "new":
        case "end": {
          // `/end` deletes what targeted the agent, and says so: a schedule
          // that vanished without a word is what a person notices days later.
          const gone = triggerSummary(endBinding(key, chat.id, threadId, cmd.cmd === "end") ?? { schedules: 0, webhooks: 0 });
          const also = gone ? ` Also deleted: ${gone}.` : "";
          await reply(chat.id, threadId, (cmd.cmd === "new" ? "🔄 fresh session — send a message." : "🛑 session ended.") + also);
          return;
        }
        case "stop":
        case "esc": {
          // Interrupting the running turn = the web's Escape key (the engine
          // room's Esc button). It does NOT kill the session: /end does that.
          // `bridges.get` and not `bridgeFor`: /stop must never bring a session
          // into being just because the command was typed.
          const sb = bridges.get(key);
          if (!sb || sb.ws.readyState !== WebSocket.OPEN) {
            await reply(chat.id, threadId, "no session here.");
            return;
          }
          sb.ws.send(JSON.stringify({ type: "key", key: "escape" }));
          // Stop "typing…" right away: if the agent was already idle, no
          // terminal event will come to turn it off.
          sb.typing.stop();
          await reply(chat.id, threadId, "⏹ interrupted.");
          return;
        }
        case "tools": {
          // `bridges.get` and not `bridgeFor`: changing a display setting must
          // not bring a session into being (same precaution as /stop). The
          // store is the source of truth — a bridge opened later re-reads it.
          const next = nextToolsState(cmd.arg, tgToolsEnabled(key));
          setTgTools(key, next);
          const tb = bridges.get(key);
          if (tb) tb.showTools = next;
          await reply(chat.id, threadId, next ? "🔧 tool calls shown in this agent." : "🔧 tool calls hidden in this agent.");
          return;
        }
        case "list": {
          const lines = loadChannels()
            .filter((c) => c.telegram)
            .map((c) => {
              const where = c.telegram!.threadId ? `topic ${c.telegram!.threadId}` : "here";
              return `• ${c.name ?? c.sessionId.slice(0, 8)} (${where})`;
            });
          await reply(chat.id, threadId, lines.length ? lines.join("\n") : "no sessions bound yet.");
          return;
        }
        case "cron": {
          const CRON_USAGE =
            "⏰ Scheduled prompts for this agent:\n" +
            "• /cron every 30m <prompt>  (or 2h)\n" +
            "• /cron daily 09:00 <prompt>  (in the server's time zone)\n" +
            "• /cron daily 09:00 mon-fri <prompt>  (only some days: mon,wed,fri · sat-sun · weekdays)\n" +
            "• /cron once 2026-08-25T08:42 <prompt>  (one shot)\n" +
            "• /cron list · /cron off <id> · /cron on <id> · /cron del <id>";
          const ch = channelForTelegram(chat.id, threadId);
          const parts = cmd.arg.trim().split(/\s+/);
          const sub = (parts.shift() || "list").toLowerCase();
          const mineOf = (sid: string) => cronsInScope(loadCrons(), sid);
          // Resolution shared with the HTTP API: an empty prefix no longer
          // matches "the first one" (a bare `/cron del` deleted a cron at
          // random), and an ambiguous prefix is refused rather than guessed.
          // Scoped to THIS topic's channel, like `list`: a prefix used to be
          // resolved against every cron of the instance, so any topic could
          // pause or delete another agent's schedule.
          const findById = (pfx: string): Cron | { miss: string } => {
            const list = cronsInScope(loadCrons(), ch?.sessionId);
            const r = resolveCronId(list, pfx);
            if (r.ok) return list.find((c) => c.id === r.id)!;
            if (r.error === "ambiguous") return { miss: `'${pfx}' matches ${r.matches} crons — use more characters.` };
            return { miss: "cron not found (use /cron list)." };
          };

          if (sub === "list") {
            const mine = ch ? mineOf(ch.sessionId) : [];
            const body = mine.length
              ? mine
                  .map(
                    (c) =>
                      `• [${c.id.slice(0, 8)}] ${scheduleLabel(c.schedule, cronTimeZone(c))}${c.enabled ? "" : " (paused)"}\n  ${c.prompt}`,
                  )
                  .join("\n")
              : "no schedule here yet.";
            await reply(chat.id, threadId, body + "\n\n" + CRON_USAGE);
            return;
          }
          if (sub === "del" || sub === "rm" || sub === "on" || sub === "off") {
            const found = findById(parts[0] || "");
            if ("miss" in found) { await reply(chat.id, threadId, found.miss); return; }
            const t = found;
            if (sub === "del" || sub === "rm") {
              removeCron(t.id);
              await reply(chat.id, threadId, `🗑 cron ${t.id.slice(0, 8)} deleted.`);
            } else {
              t.enabled = sub === "on";
              t.nextRun = t.enabled ? nextRunFor(t.schedule, Date.now(), cronTimeZone(t)) : undefined;
              upsertCron(t);
              await reply(chat.id, threadId, `${t.enabled ? "▶️ resumed" : "⏸ paused"} cron ${t.id.slice(0, 8)}.`);
            }
            return;
          }
          // add: "every 30m <prompt>" | "daily 09:00 <prompt>" | "once <date> <prompt>"
          if (!ch) {
            await reply(chat.id, threadId, "Send a message here first to create the agent, then schedule.\n\n" + CRON_USAGE);
            return;
          }
          let sched: CronSchedule | null = null;
          const spec = parts.shift() || "";
          if (sub === "every") {
            const m = /^(\d+)([mh])$/i.exec(spec);
            if (m) sched = normalizeSchedule({ kind: "interval", everyMin: m[2].toLowerCase() === "h" ? +m[1] * 60 : +m[1] });
          } else if (sub === "daily") {
            const m = /^(\d{1,2}):(\d{2})$/.exec(spec);
            // An optional day list right after the time ("mon-fri", "lun,mer"):
            // taken only when the WHOLE word reads as days, otherwise it is the
            // prompt's first word and stays there.
            const days = parts.length > 1 ? parseDays(parts[0]) : null;
            if (days) parts.shift();
            if (m) sched = normalizeSchedule({ kind: "daily", hour: +m[1], minute: +m[2], ...(days ? { days } : {}) });
          } else if (sub === "once") {
            const at = onceAt(cronTimeZone({}), spec);
            if (at != null) sched = normalizeSchedule({ kind: "once", at });
          }
          const prompt = parts.join(" ").trim();
          if (!sched || !prompt) { await reply(chat.id, threadId, CRON_USAGE); return; }
          // A past instant is not "invalid": the date was perfectly readable,
          // it is the time that is behind us. Say so, rather than returning the
          // usage text and letting them hunt for a typo.
          if (sched.kind === "once" && sched.at <= Date.now()) {
            await reply(chat.id, threadId, `⏰ ${scheduleLabel(sched, cronTimeZone({}))} is already past — pick a future date.`);
            return;
          }
          const cron = {
            id: randomUUID(),
            sessionId: ch.sessionId,
            prompt,
            schedule: sched,
            enabled: true,
            // No `tz` of its own: the cron follows the global default (config
            // `timezone`), so setting it also fixes the ones created here.
            nextRun: nextRunFor(sched, Date.now(), cronTimeZone({})),
          };
          upsertCron(cron);
          await reply(chat.id, threadId, `⏰ scheduled (${scheduleLabel(sched, cronTimeZone({}))}) — id ${cron.id.slice(0, 8)}`);
          return;
        }
        case "update": {
          // Powerful (npm install + respawn) and repeatable: operator-only
          // (checked above), from a DM or the board group.
          await reply(chat.id, threadId, "🔄 updating… I'll be back in a moment.");
          // Ask the supervisor to fetch @latest and respawn us.
          process.exit(UPDATE_EXIT_CODE);
        }
        case "secrets": {
          const names = secretNames();
          await reply(
            chat.id,
            threadId,
            `🔐 vault:\n${names.length ? names.map((k) => "• " + k).join("\n") : "(none)"}\n\nSet: /secret NAME value  ·  remove: /unsecret NAME\nProfiles pick which secrets they inject (web Profiles panel).`,
          );
          return;
        }
        case "login": {
          // An OAuth code grants access to the account: operator-only, like
          // /secret (checked above, after guardDm and the bound-board check).
          const r = await startLogin();
          if ("error" in r) {
            await reply(chat.id, threadId, `⚠️ Couldn't start the sign-in: ${r.error}`);
            return;
          }
          if ("alreadySignedIn" in r) {
            // Answer the question that was actually asked instead of handing
            // out a link nobody needs.
            const s = await authStatus(true);
            await reply(
              chat.id,
              threadId,
              `✅ This instance is already signed in${s.email ? ` as ${s.email}` : ""}.`,
            );
            return;
          }
          await reply(
            chat.id,
            threadId,
            `🔐 Open this link, authorise, then send me the code with /code <the-code>:\n\n${r.url}`,
          );
          return;
        }
        case "code": {
          const r = await submitLoginCode(cmd.arg);
          if (r.ok) {
            const s = await authStatus(true);
            resetLoggedOutNotice(); // the next sign-out gets announced again
            // Delete the message: an OAuth code has no business lingering in
            // the chat history, same reasoning as /secret.
            await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
            await reply(chat.id, threadId, `✅ Signed in${s.email ? ` as ${s.email}` : ""}.`);
          } else {
            await reply(chat.id, threadId, `⚠️ ${r.error}`);
          }
          return;
        }
        case "mttoken": {
          // Provision/rotate the long-lived subscription token group agents use
          // on a multi-tenant instance. Same gate as /login (reaching here IS
          // the gate); same two-step URL→code shape. Inert on a single-tenant
          // instance (it needs no token), mirroring the web /mt-token gate.
          if (!tgMultiTenant) {
            await reply(chat.id, threadId, "ℹ️ Not applicable: this instance is single-tenant and needs no subscription token.");
            return;
          }
          const r = await startSetupToken();
          if ("error" in r) {
            await reply(chat.id, threadId, `⚠️ Couldn't start: ${r.error}`);
            return;
          }
          await reply(
            chat.id,
            threadId,
            `🔑 Open this link, authorise on your Claude subscription, then send the code with /mtcode <the-code>:\n\n${r.url}`,
          );
          return;
        }
        case "mtcode": {
          const r = await submitSetupTokenCode(cmd.arg, (token) =>
            setSecret(MT_CLAUDE_OAUTH_TOKEN_NAME, token, MAIN_GROUP_ID, "operator:setup-token"),
          );
          if (r.ok) {
            // The code has no business lingering in the chat, same as /code.
            await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
            await reply(chat.id, threadId, "✅ Subscription token stored. Group agents can start now.");
          } else {
            await reply(chat.id, threadId, `⚠️ ${r.error}`);
          }
          return;
        }
        case "secret": {
          // /secret NAME value [--overwrite] — store in the vault, then DELETE
          // the message so the value doesn't linger in the chat history.
          const parsed = parseSecretArg(cmd.arg);
          if (!parsed) {
            await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
            await reply(chat.id, threadId, "Usage: /secret NAME value  (add --overwrite to replace an existing one)");
            return;
          }
          const skey = parsed.name;
          // No silent overwrite, the rule `PUT /secrets` already follows.
          const verdict = secretWriteVerdict(secretNames().includes(skey), parsed.overwrite);
          if (verdict === "refused") {
            const d = await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
            await reply(
              chat.id,
              threadId,
              `🔐 ${skey} already exists — nothing changed. To replace it: /secret ${skey} <value> --overwrite${d?.ok ? "" : "\n⚠️ I couldn't delete your message — remove it manually."}`,
            );
            return;
          }
          const badName = verdict === "created" ? secretNameRefusal(skey) : null;
          if (badName) {
            const d = await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
            await reply(chat.id, threadId, `🔐 ${badName}${d?.ok ? "" : "\n⚠️ I couldn't delete your message — remove it manually."}`);
            return;
          }
          setSecret(skey, parsed.value);
          recordSecretAudit({
            action: verdict,
            secrets: [skey],
            actor: `telegram ${senderName(msg.from) ?? "?"}`,
            via: "telegram",
            instance: process.cwd(),
          });
          const del = await tg("deleteMessage", { chat_id: chat.id, message_id: msg.message_id });
          await reply(
            chat.id,
            threadId,
            `🔐 ${skey} saved to the vault.${del?.ok ? " (your message was deleted)" : "\n⚠️ I couldn't delete your message — remove it manually; the value is exposed in history."} Add it to a profile to inject it.`,
          );
          return;
        }
        case "unsecret": {
          const skey = cmd.arg.trim();
          if (!skey) {
            await reply(chat.id, threadId, "Usage: /unsecret NAME");
            return;
          }
          if (secretNames().includes(skey)) {
            deleteSecret(skey);
            recordSecretAudit({
              action: "deleted",
              secrets: [skey],
              actor: `telegram ${senderName(msg.from) ?? "?"}`,
              via: "telegram",
              instance: process.cwd(),
            });
          }
          await reply(chat.id, threadId, `🔐 ${skey} removed from the vault.`);
          return;
        }
        case "restart": {
          // Re-spawn this topic's agent so it picks up freshly-added secrets.
          const rb = bridgeFor(key, chat.id, threadId);
          const rmsg = { type: "restart" };
          if (rb.ready && rb.ws.readyState === WebSocket.OPEN) rb.ws.send(JSON.stringify(rmsg));
          else rb.pendingActions.push(rmsg);
          await reply(chat.id, threadId, "♻️ restarting the agent to apply secrets…");
          return;
        }
      }
    }

    // A manually-created topic keeps its own name: take it from the cache
    // (forum_topic_created) or the topic's root message, so the channel isn't
    // named after the cwd. Only used to seed a nameless channel (see persist).
    const topicName =
      threadId != null
        ? topicNames.get(key) ?? msg.reply_to_message?.forum_topic_created?.name
        : undefined;

    // Optimistic typing: start the heartbeat now, before the server confirms
    // anything — spawning/resuming a session can take tens of seconds and the
    // first "working" only arrives after it. Every terminal outcome stops it
    // (turn-done, dialog, pace-blocked, exited, ws close).
    // A guest's channel is named after the person writing: the group reads as a
    // list of people rather than a column of identical rows (see `persist`).
    const b = bridgeFor(key, chat.id, threadId, guest ? senderName(msg.from) ?? topicName : topicName);
    b.typing.start();

    if (att) {
      const caption = typeof msg.caption === "string" ? msg.caption : undefined;
      if (msg.media_group_id) {
        // Album: buffer, flushed as ONE prompt once the group settles.
        albums.add(`${key}:${msg.media_group_id}`, { b, att, caption, from: senderName(msg.from) });
        return;
      }
      try {
        const p = await downloadAttachment(att, b);
        if (att.kind === "voice") {
          // Transcribe, ECHO WHAT WAS UNDERSTOOD, then act on it. The echo is
          // load-bearing: a transcription can be wrong, and an instruction that
          // was misheard and then acted on in silence is far worse than a voice
          // message that was ignored. The user sees what the agent received
          // while there is still time to correct it.
          const out = await transcribe(p, (line) => { void reply(chat.id, threadId, line); },
            { expect: expectedLanguage(b.sessionId, msg.from?.language_code) });
          if (!out.ok) {
            b.typing.stop();
            await reply(chat.id, threadId, out.notice);
            return;
          }
          await reply(chat.id, threadId, heardNotice(out.text));
          // `voice` travels with the prompt so the agent's context header says
          // the words were SPOKEN. A transcription can mishear a homophone, a
          // proper noun or a command, and an agent that knows it is reading
          // speech asks about an odd word instead of executing it.
          promptTo(b, caption ? `${out.text}\n\n${caption}` : out.text, senderName(msg.from), false, true);
          return;
        }
        const attQuote = replyContext(msg);
        // A video is not readable as a file: it is looked AT (stills) and
        // listened to (its audio track), both over the ffmpeg the voice
        // pipeline already provisions. Without this the agent received a path
        // to an mp4 and answered that it cannot watch videos.
        const item: PromptItem = { path: p, kind: att.kind };
        if (att.kind === "video") {
          const look = await lookAtVideo(p, {
            durationSec: att.durationSec,
            maxFrames: MAX_FRAMES,
            notify: (line) => void reply(chat.id, threadId, line),
          });
          if (look.trouble) await reply(chat.id, threadId, look.trouble);
          Object.assign(item, {
            ...(look.durationSec ? { durationSec: look.durationSec } : {}),
            ...(look.frames ? { frames: look.frames } : {}),
            ...(look.transcript ? { transcript: look.transcript } : {}),
            ...(look.audioNote ? { audioNote: look.audioNote } : {}),
          });
        }
        const attText = attachmentPrompt([item], caption);
        promptTo(b, attQuote ? attQuote + "\n" + attText : attText, senderName(msg.from));
      } catch (e: any) {
        b.typing.stop();
        // The 20 MB ceiling is the common case for a phone video, and it is not
        // an error on anyone's side — so it gets its own actionable wording
        // instead of a raw message the user can do nothing with.
        await reply(
          chat.id,
          threadId,
          tooBigFor(att, e)
            ? tooLargeNotice(att)
            : `⚠️ could not download ${att.fileName ?? "the attachment"} (${e?.message ?? e})`,
        );
      }
      return;
    }
    // Answer to a "free text" option: this message goes to the pending
    // question, not to the prompt. Disarmed before sending, whatever happens: a
    // wait that survives would hijack the next message.
    if (b.awaitingFreetext) {
      const { n } = b.awaitingFreetext;
      b.awaitingFreetext = undefined;
      const wsMsg = { type: "freetext", n, text: msg.text };
      if (b.ready && b.ws.readyState === WebSocket.OPEN) b.ws.send(JSON.stringify(wsMsg));
      else b.pendingActions.push(wsMsg);
      return;
    }
    // Telegram's own `/start`, before this person has written a word: the agent
    // is asked to greet them, and the raw "/start" is never forwarded — a
    // leading slash is a command to the TUI, not a sentence.
    if (guestOpening) {
      promptTo(b, guestOpeningPrompt(msg.from?.language_code), senderName(msg.from));
      return;
    }
    // A reply carries the message it answers: without it the agent reads
    // "fix that" with no trace of what "that" is.
    const quoted = replyContext(msg);
    promptTo(b, quoted ? quoted + "\n" + msg.text : msg.text, senderName(msg.from));
  };

  const handleCallback = async (cq: any) => {
    const action = parseCallback(cq.data ?? "");
    const msg = cq.message;
    if (!action || !msg) return;
    // A keyboard can only appear after an accepted message, so in principle a
    // stranger cannot reach this path — we close it anyway rather than depend
    // on that assumption. Never a pairing here: DMs are paired by a typed code,
    // not by clicking.
    if (
      msg.chat?.type === "private" &&
      !guestCallbackAllowed(dmGate(loadTgOwner(), cq.from?.id, guestsOn, dmOnlyMode), msg.chat?.id, cq.from?.id)
    ) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "⛔ This bot is private." });
      return;
    }
    // Same chat gate as a message: the allowlist, and in a group only the bound
    // board. Without it a click in any group reached `bridgeFor` and opened a
    // bridge there. Answering dialogs stays open to every board member — it
    // is driving the conversation, like sending a message.
    // In DM-only mode there is no board, so a group has nothing to click in:
    // the gate is asked about a null board rather than a stale binding.
    if (!msg.chat || !callbackChatAllowed(msg.chat, allowed, dmOnlyMode ? null : loadTgGroup())) {
      await tg("answerCallbackQuery", { callback_query_id: cq.id, text: "⛔ this bot is restricted." });
      return;
    }
    await tg("answerCallbackQuery", { callback_query_id: cq.id }); // stop the client spinner
    // Resume the bridge if the server was restarted since the dialog was shown
    // (otherwise a click on an orphaned keyboard would silently do nothing).
    const b = bridgeFor(bindKey(msg.chat, msg.message_thread_id), msg.chat.id, msg.message_thread_id);
    // Free answer: nothing to send to the server yet — we ask for the text.
    // `force_reply` opens the phone's keyboard on its own.
    if (action.kind === "freetext") {
      b.awaitingFreetext = { n: action.n! };
      await tg("sendMessage", {
        chat_id: b.chatId,
        ...(b.threadId ? { message_thread_id: b.threadId } : {}),
        text: "✍️ Type your answer — your next message goes to the question.",
        reply_markup: { force_reply: true, input_field_placeholder: "Your answer…" },
      });
      return;
    }
    const wsMsg =
      action.kind === "confirm" ? { type: "confirm" } : { type: action.kind, n: action.n };
    if (b.ready && b.ws.readyState === WebSocket.OPEN) b.ws.send(JSON.stringify(wsMsg));
    else b.pendingActions.push(wsMsg);
  };

  // A topic created in Telegram → spawn its agent right away, so the channel
  // shows up in the GUI before anyone writes. Creating a topic = creating an
  // agent (the board model). Skips topics already bound (e.g. the bot's own
  // /spawn, which opened the bridge before this event arrived).
  const handleTopicCreated = (msg: any) => {
    const name = msg.forum_topic_created?.name;
    const threadId = msg.message_thread_id;
    const key = bindKey(msg.chat, threadId);
    if (typeof name === "string" && name) topicNames.set(key, name);
    if (msg.chat.id !== loadTgGroup()) return; // only the bound board group
    addTgTopic(threadId);
    const ch = channelForTelegram(msg.chat.id, threadId);
    if (bridges.has(key) || ch) {
      if (ch && !ch.name && name) upsertChannel({ sessionId: ch.sessionId, name });
      return;
    }
    openBridge(key, msg.chat.id, threadId, { worktree: true, name });
    reply(msg.chat.id, threadId, `🤖 Agent « ${name ?? "agent"} » ready (isolated worktree). Send it a task.`);
  };

  // A topic renamed in Telegram → update the one registry so the web tab follows.
  const handleTopicEdited = (msg: any) => {
    const name = msg.forum_topic_edited?.name;
    if (typeof name !== "string" || !name) return;
    topicNames.set(bindKey(msg.chat, msg.message_thread_id), name);
    const ch = channelForTelegram(msg.chat.id, msg.message_thread_id);
    if (ch) upsertChannel({ sessionId: ch.sessionId, name });
  };

  // A topic closed/deleted in Telegram → end its session everywhere. Sending
  // `stop` lets the server tear down + drop it from the registry (which removes
  // the web tab via the sync poll). No bridge → just unbind.
  const handleTopicClosed = (msg: any) => {
    const ch = channelForTelegram(msg.chat.id, msg.message_thread_id);
    if (!ch) return;
    const key = bindKey(msg.chat, msg.message_thread_id);
    const b = bridges.get(key);
    if (b?.ws.readyState === WebSocket.OPEN) b.ws.send(JSON.stringify({ type: "stop" }));
    else {
      removeChannel(ch.sessionId);
      // No bridge to carry a `stop`: the server's `endChannel` never runs for
      // this close, so its cleanup has to be asked for here.
      if (!isHomeChannel(ch)) opts.onChannelClosed?.(ch.sessionId);
    }
    bridges.delete(key);
  };

  /** Follow the board binding when its group becomes a supergroup (Topics on).
   *  Handled before handleMessage — the service message carries no text and
   *  would otherwise be dropped, leaving the binding on a dead chat id. */
  const handleMigrate = (msg: any) => {
    const newId = migratedGroupId(msg, loadTgGroup());
    if (newId === null) return;
    saveTgGroup(newId);
    console.log(`telegram: board group migrated to supergroup ${newId} — binding updated`);
  };

  const handleUpdate = async (u: any) => {
    if (u.callback_query) return handleCallback(u.callback_query);
    if (u.message?.migrate_to_chat_id) return handleMigrate(u.message);
    if (u.message?.forum_topic_created) return handleTopicCreated(u.message);
    if (u.message?.forum_topic_edited) return handleTopicEdited(u.message);
    if (u.message?.forum_topic_closed || u.message?.forum_topic_deleted)
      return handleTopicClosed(u.message);
    if (u.message) return handleMessage(u.message);
  };

  // Long-poll loop — no webhook / public URL needed.
  let offset = 0;
  const poll = async () => {
    if (stopped) return;
    pollAbort = new AbortController();
    const startedAt = Date.now();
    const res = await tg(
      "getUpdates",
      { offset, timeout: 30, allowed_updates: ["message", "callback_query"] },
      pollSignal(pollAbort.signal, POLL_DEADLINE_MS),
    );
    if (stopped) return; // aborted mid-flight during stop(); do not reschedule
    // SAY it. A request that never came back used to end the loop in silence,
    // which is indistinguishable from a quiet chat — so the bridge looked
    // healthy while being deaf. A plain network error settles in milliseconds
    // and is already handled by the back-off below; only the hang gets a line.
    if (!res && Date.now() - startedAt >= POLL_DEADLINE_MS)
      console.log(
        `telegram: the long-poll went unanswered for ${Math.round(POLL_DEADLINE_MS / 1000)}s — opening a new one`,
      );
    if (res?.ok && Array.isArray(res.result)) {
      for (const u of res.result) {
        offset = u.update_id + 1;
        handleUpdate(u).catch(() => {});
      }
    }
    setTimeout(poll, res ? 0 : 3000); // back off on network error
  };

  // Full mirror: every LIVE web-created channel (one with no Telegram binding)
  // gets its own topic in the board group, bound to the same session — so the
  // web and Telegram show one list both ways. Only live sessions are mirrored
  // (a stale channel from a past run isn't), and a session already handled by a
  // bridge (a /spawn) is skipped so we never double-create.
  const mirroring = new Set<string>();
  /**
   * Reattach a still-running agent to the topic it is already bound to, when its
   * bridge is gone. Returns true if it opened one.
   *
   * A bridge dies with its WebSocket (`ws.on("close")` drops it from `bridges`),
   * which is what ending a session does — a restart, a killed pane, a crash.
   * Both reconcilers need this exact rule, so it lives in one place: the boot
   * pass and the 5s loop must not drift apart on WHEN an agent may be revived.
   *
   * The `tmuxHasSession` guard is the load-bearing half. Without it, a dormant
   * channel would get a `claude` respawned under it merely to fill a topic —
   * mirroring an idle channel is the topic's job, not a live process's.
   */
  const reattachLiveBridge = (c: { sessionId: string; telegram?: { chatId: number; threadId?: number } | null; profile?: string | null }): boolean => {
    const chatId = c.telegram?.chatId;
    if (chatId == null) return false;
    const th = c.telegram?.threadId; // undefined = the board group's General
    // A DM keys as `private:<id>`, never `group:<id>` — forcing "supergroup"
    // here would open a SECOND bridge under a key no message ever resolves to.
    const key = bindKey({ id: chatId, type: chatId < 0 ? "supergroup" : "private" }, th);
    const ok = shouldReattachBridge({
      chatId,
      threadId: th,
      hasBridge: bridges.has(key),
      sessionAlive: tmuxHasSession("sk-" + c.sessionId),
    });
    if (!ok) return false;
    const where = th == null ? (chatId < 0 ? "General" : "DM") : `topic ${th}`;
    console.log(`telegram: reattaching live agent ${c.sessionId.slice(0, 8)} (${where})`);
    openBridge(key, chatId, th, { resumeId: c.sessionId, profile: c.profile ?? undefined });
    return true;
  };

  /**
   * Reattach the DM-bound agents — the owner's, and with open DMs every guest's.
   *
   * Deliberately ABOVE the board-group gate in both reconcilers. They return
   * early when no group is bound, and an instance that opened its DMs for
   * support may well never bind one; the boot pass also only ever reattached
   * channels that have a TOPIC, which a DM by construction has not. Without
   * this, after a restart — hence on every auto-update — an agent speaking
   * UNPROMPTED reached nobody, while inbound traffic recovered by itself
   * (`bridgeFor` resumes from the registry). Same silent loss as invariant 7.
   */
  const reattachDmBridges = () => {
    for (const c of loadChannels()) {
      const t = c.telegram;
      if (!t || t.threadId != null || t.chatId < 0) continue;
      // Check for the bridge HERE, before `reattachLiveBridge`: its
      // `sessionAlive` argument is a tmux probe evaluated eagerly at the call
      // site, and this runs on the 5s loop over every DM. With open DMs the
      // number of DMs is the number of guests, which nothing caps — so the
      // steady state (every bridge already up) must cost no process spawns at
      // all (invariant 38).
      if (bridges.has(bindKey({ id: t.chatId, type: "private" }))) continue;
      reattachLiveBridge(c);
    }
  };

  const reconcileWebChannels = async () => {
    reattachDmBridges();
    const group = loadTgGroup();
    if (group === null) return;
    const bridged = new Set([...bridges.values()].map((b) => b.sessionId).filter(Boolean));
    for (const c of loadChannels()) {
      // A binding to a GROUP that isn't our board (a stray /setup on a second
      // group, or a leftover from before this instance re-bound) is what shows
      // up as a DUPLICATE "general". Drop it. Negative id = group/supergroup;
      // DMs (positive id) are never dropped.
      if (c.telegram && c.telegram.chatId < 0 && c.telegram.chatId !== group) {
        removeChannel(c.sessionId);
        continue;
      }
      // Mirroring is a CHOICE (see the 2026-07-30 spec). Both directions, and
      // the loop converges: the web only flips `mirror`, we catch up here.
      // Declarative on purpose — a lost POST would leave a ghost topic.
      const wanted = isMirrored(c);
      // Un-mirroring DELETES a topic, so we demand an EXPLICIT `mirror ===
      // false`, never `isMirrored`'s fallback. A client that ignores the field —
      // an old tab, a script — must not be able to destroy a conversation by
      // omitting a key. It happened in repro: the web's boot restore path didn't
      // restore `mirror`, its first push overwrote the registry, and the loop
      // deleted the topic of a Telegram-born agent. Creating is reversible;
      // deleting is not.
      if (c.mirror === false && c.telegram && c.telegram.threadId != null && c.telegram.chatId === group) {
        // Un-mirror: close the bridge, delete the topic, forget the binding.
        // The CHANNEL survives — it's a web channel, it never depended on
        // Telegram; only its presence in the board group goes away.
        const th = c.telegram.threadId;
        const key = bindKey({ id: group, type: "supergroup" }, th);
        const b = bridges.get(key);
        if (b) {
          try { b.ws.close(); } catch { /* already closed */ }
          bridges.delete(key);
        }
        console.log(`telegram: unmirroring channel ${c.sessionId.slice(0, 8)} — deleting topic ${th}`);
        await tg("deleteForumTopic", { chat_id: group, message_thread_id: th });
        saveTgTopics(loadTgTopics().filter((t) => t !== th));
        mirroring.delete(c.sessionId);
        upsertChannel({ sessionId: c.sessionId, telegram: null });
        continue;
      }
      if (!wanted) continue;
      // A channel that HAS a binding but LOST its bridge — a restarted session,
      // a killed pane, a crash. Rebuilding it used to happen only in
      // `reconcileOnBoot`, i.e. at server boot, so such a channel stayed deaf in
      // the agent → Telegram direction until something unrelated restarted the
      // server. The mirroring loop below could never save it either: it only
      // ever considers channels with NO binding at all.
      if (!bridged.has(c.sessionId)) reattachLiveBridge(c);
      // Mirror every un-bound web channel into the board as a topic — LIVE OR
      // NOT (an idle channel like a monitoring digest must still appear in
      // Telegram). openBridge resumes the existing session; no respawn.
      if (c.telegram || bridged.has(c.sessionId) || mirroring.has(c.sessionId)) continue;
      mirroring.add(c.sessionId);
      const name = (c.name || c.sessionId.slice(0, 8)).slice(0, 128);
      const t = await tg("createForumTopic", { chat_id: group, name });
      if (t?.ok) {
        const threadId = t.result.message_thread_id;
        addTgTopic(threadId);
        // Bind the new topic to the existing web session (shared, not a respawn).
        openBridge(bindKey({ id: group, type: "supergroup" }, threadId), group, threadId, {
          resumeId: c.sessionId,
          name,
          profile: c.profile ?? undefined, // keep the channel's role/secrets on mirror
          backfill: true, // fresh topic → replay recent history so it isn't empty
        });
      } else {
        mirroring.delete(c.sessionId); // couldn't create (perms/Topics off) — retry later
      }
    }
    await reconcileRooms(group);
  };

  /**
   * The rooms' half of the mirror loop: same declarative rule, and the one
   * difference that matters — it NEVER opens a bridge. A room topic is created,
   * closed or deleted; nothing behind it is ever spawned. Topics are not added
   * to the tracked-topic list either (`addTgTopic`): that list feeds the boot
   * pass that deletes "orphan" topics with no channel, and a room has none.
   */
  const roomsMirroring = new Set<string>();
  const reconcileRooms = async (group: number) => {
    if (!opts.rooms) return;
    for (const r of opts.rooms.list()) {
      const bound = r.telegram && r.telegram.threadId != null && r.telegram.chatId === group ? r.telegram : null;
      if (r.archivedAt) {
        // Closing a room closes its topic — never deletes it: the conversation
        // stays readable in Telegram, as it does on disk.
        if (bound) {
          await tg("closeForumTopic", { chat_id: group, message_thread_id: bound.threadId });
          opts.rooms.bind(r.id, null);
        }
        continue;
      }
      // Only an EXPLICIT false un-mirrors (deleting a topic is irreversible).
      if (r.mirror === false && bound) {
        console.log(`telegram: unmirroring room ${r.id} — deleting topic ${bound.threadId}`);
        await tg("deleteForumTopic", { chat_id: group, message_thread_id: bound.threadId });
        opts.rooms.bind(r.id, null);
        continue;
      }
      if (!r.mirror || bound || roomsMirroring.has(r.id)) continue;
      roomsMirroring.add(r.id);
      try {
        const t = await tg("createForumTopic", { chat_id: group, name: ("💬 " + r.name).slice(0, 128) });
        if (t?.ok) opts.rooms.bind(r.id, { chatId: group, threadId: t.result.message_thread_id });
        else console.log(`telegram: createForumTopic failed for room ${r.id}: ${t?.description ?? t}`);
      } finally {
        roomsMirroring.delete(r.id);
      }
    }
  };

  // Connect, retrying transient failures with backoff. A single network hiccup
  // on getMe used to leave Telegram dead for the whole run; only a real 401
  // (bad token) stops us now.
  /** Does a forum topic still exist? (No list API; probe with a no-op edit.) */
  // Whether a forum topic still exists — a no-op edit is the probe. THREE
  // outcomes, not two: it exists, it's DEFINITIVELY gone, or the check failed
  // for a transient/ambiguous reason (rate limit, network, bot not admin, chat
  // momentarily unreachable). Callers must never treat "unknown" as gone: a
  // single API hiccup once deleted a whole batch of channels whose agents were
  // still running (the board group id had been corrupted).
  const topicStatus = async (chatId: number, threadId: number): Promise<"exists" | "gone" | "unknown"> => {
    const r = await tg("editForumTopic", { chat_id: chatId, message_thread_id: threadId, icon_custom_emoji_id: "" });
    if (r?.ok || /NOT_MODIFIED/i.test(r?.description ?? "")) return "exists";
    const d = (r?.description ?? "").toLowerCase();
    if (/thread not found|topic_?id_?invalid|topic not found|message to edit not found/.test(d)) return "gone";
    return "unknown"; // 429 / network / not-admin / chat not found → keep the channel
  };
  const topicExists = async (chatId: number, threadId: number): Promise<boolean> =>
    (await topicStatus(chatId, threadId)) === "exists";

  /**
   * Adopt the owner of an installation ALREADY in service. Without this, the
   * update would open a window: the first to write after the deployment claims
   * DMs — a stranger could lock the legitimate user out. A private chat has a
   * positive id (groups are negative) and no topic: the existing binding is
   * enough to name it.
   */
  const adoptOwnerFromBindings = async () => {
    // DM-only: the bot has no owner by design (`TgMode`), so there is nothing
    // to adopt — and writing one would leave a file that contradicts the mode.
    if (dmOnlyMode || loadTgOwner() !== null) return;
    // A GUEST's DM has exactly the shape this looks for, so it is excluded by
    // its channel's group (`ownerAdoptionCandidate`): adopting one would hand
    // the bot to a stranger — the very window adoption exists to close.
    const guestGroup = guestSetupForCwd(loadConfig(), process.cwd()).group;
    for (const c of loadChannels()) {
      const who = ownerAdoptionCandidate(c, guestGroup);
      if (who !== null) {
        saveTgOwner(who);
        console.log(`telegram: DM owner adopted from an existing binding (user ${who})`);
        return;
      }
    }
    // No DM binding: DMs stay unowned until someone pairs with the cockpit's
    // code. Adopting the bound group's CREATOR used to fill this gap, but
    // nothing proved who had bound that group — with a bare /setup it could be
    // a stranger, who was then handed the DMs on top.
  };

  /**
   * Self-heal after a restart: (1) a channel bound to a topic that no longer
   * exists loses its BINDING — never its row, see `topicReconcilePlan`; (2) a
   * tracked topic no channel claims is an orphan we delete. Keeps web ⟷
   * Telegram from drifting across reboots. Runs once at connect.
   */
  const reconcileOnBoot = async () => {
    await adoptOwnerFromBindings();
    reattachDmBridges();
    const group = loadTgGroup();
    if (group === null) return;
    const probed: { sessionId: string; threadId: number; status: TopicProbe }[] = [];
    for (const c of loadChannels()) {
      const th = c.telegram?.threadId;
      if (!th) continue;
      probed.push({ sessionId: c.sessionId, threadId: th, status: await topicStatus(c.telegram!.chatId, th) });
    }
    for (const p of probed) {
      if (p.status !== "gone") continue; // "unknown" (a failed check) → untouched
      // `mirror: false` with the binding, or the 5s loop would recreate a topic
      // someone just removed (same rule as a room's, below).
      console.log(`telegram: reconcile — channel ${p.sessionId.slice(0, 8)}'s topic ${p.threadId} is gone, unbinding it (the agent stays)`);
      upsertChannel({ sessionId: p.sessionId, telegram: null, mirror: false });
    }
    const bound = new Set(probed.filter((p) => p.status === "exists").map((p) => p.threadId));
    // A room's topic is not an orphan: keep it out of the sweep below, and
    // forget the binding of one deleted on Telegram's side (with `mirror`
    // dropped too, or the loop would recreate a topic someone just removed).
    // Kept OUT of `bound`, which is saved as the tracked-topic list: a room
    // topic in that list would be swept as an orphan once the room is closed.
    const roomThreads = new Set<number>();
    for (const r of opts.rooms?.list() ?? []) {
      const th = r.telegram?.threadId;
      if (!th || r.telegram!.chatId !== group) continue;
      const st = await topicStatus(group, th);
      if (st === "gone") {
        console.log(`telegram: reconcile — room ${r.id}'s topic ${th} is gone, unbinding it`);
        opts.rooms!.bind(r.id, null, false);
      } else roomThreads.add(th);
    }
    // Reattach the agents that are STILL ALIVE. Until now a bridge was only
    // born at the channel's next message: after a restart — hence on every
    // auto-update — nobody was listening, and everything the agent wrote in the
    // meantime never reached Telegram (the web, for its part, reloads its
    // history). We limit this to sessions whose tmux is still running:
    // reopening a dormant channel would respawn a `claude` for nothing.
    for (const c of loadChannels()) {
      // `bound` = the topic still exists on Telegram's side, checked just above.
      // The rest of the rule (live session, no bridge yet) is shared with the 5s
      // loop through `reattachLiveBridge`, so the two can't drift apart.
      if (c.telegram?.threadId && bound.has(c.telegram.threadId)) reattachLiveBridge(c);
    }

    // The registry is read AGAIN here: the probes above take a while, and what
    // decides "orphan" is whether a channel claims the topic NOW.
    const claimedNow = () =>
      loadChannels().map((c) => c.telegram?.threadId).filter((th): th is number => typeof th === "number");
    const plan = topicReconcilePlan({ probed, claimed: claimedNow(), tracked: loadTgTopics(), roomThreads: [...roomThreads] });
    for (const th of plan.sweep) {
      if (await topicExists(group, th)) {
        // Deleting is irreversible, and the existence probe just awaited: ask
        // once more whether a channel took the topic in the meantime.
        if (claimedNow().includes(th)) continue;
        console.log(`telegram: reconcile — deleting orphan topic ${th} (no channel)`);
        await tg("deleteForumTopic", { chat_id: group, message_thread_id: th });
      }
      // either way it's no longer a live tracked topic
    }
    // Topics tracked DURING the sweep (an agent born meanwhile) are kept too.
    const done = new Set([...plan.sweep, ...probed.filter((p) => p.status === "gone").map((p) => p.threadId)]);
    saveTgTopics([...new Set([...plan.keep, ...loadTgTopics().filter((th) => !done.has(th))])]);
  };

  const connect = async (attempt = 0): Promise<void> => {
    if (stopped) return;
    const me = await tg("getMe", {});
    if (me?.ok) {
      botUsername = `@${me.result.username}`;
      tokenError = null;
      polling = true;
      console.log(`telegram: bot ${botUsername} connected (long-polling)`);
      poll();
      announceUpdateResult();
      reconcileOnBoot().catch(() => {});
      reconcileTimer = setInterval(() => reconcileWebChannels().catch(() => {}), 5000);
      return;
    }
    if (me && me.error_code === 401) {
      tokenError = "401 Unauthorized — check the bot token";
      console.log("telegram: unauthorized — check the bot token");
      return;
    }
    const delay = Math.min(30_000, 2_000 * 2 ** attempt);
    console.log(`telegram: getMe failed (transient), retrying in ${delay / 1000}s`);
    setTimeout(() => connect(attempt + 1), delay);
  };
  connect();

  /** After a supervisor-driven /update, tell the board group how it went. */
  function announceUpdateResult(): void {
    const r = readAndClearUpdateResult();
    const group = loadTgGroup();
    if (!r || group === null) return;
    const text = r.ok ? `✅ updated to v${r.version}` : `⚠️ update failed: ${r.error}`;
    tg("sendMessage", { chat_id: group, text });
  }

  return {
    stop() {
      stopped = true;
      polling = false;
      pollAbort?.abort(); // free the in-flight 30s long-poll → no 409 on restart
      if (reconcileTimer) clearInterval(reconcileTimer);
      // Detach Telegram from its live sessions WITHOUT ending them: close the WS
      // client only, never send `stop` (that would kill the session).
      for (const b of bridges.values()) {
        try {
          b.ws.close();
        } catch {
          /* already closing */
        }
      }
      bridges.clear();
    },
    running: () => polling,
    status: () => ({ username: botUsername, tokenError }),
    sendRoomMessage,
    async notifyOwner(text: string) {
      try {
        const owner = loadTgOwner();
        if (stopped || owner === null) return false;
        const r = await tg("sendMessage", { chat_id: owner, text, disable_web_page_preview: true });
        return r?.ok === true;
      } catch {
        return false;
      }
    },
  };
}

/** One-shot getMe against a candidate token — for the /telegram status view. */
export async function probeToken(token: string | null): Promise<{ username: string | null; error: string | null }> {
  if (!token) return { username: null, error: null };
  try {
    // The GUI waits on this answer, so it needs one: unbounded, a token typed
    // against an unreachable Telegram left the status view spinning for ever.
    const r = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const j = await r.json();
    if (j?.ok) return { username: `@${j.result.username}`, error: null };
    return { username: null, error: j?.description ?? `HTTP ${r.status}` };
  } catch (e: any) {
    return { username: null, error: e?.message ?? "network error" };
  }
}
