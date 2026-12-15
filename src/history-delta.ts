// What a reconnecting tab is sent instead of its whole history.
//
// A tab that reconnects (a laptop wake, a phone coming back from another app)
// already shows the conversation. Replaying all of it meant shipping the whole
// transcript again — heavy on a phone network — and the page tearing its chat
// down to rebuild it, which is the "it looks broken when I come back" moment.
// The tab now says which messages it already has (`since`: the ids of its last
// stamped bubble) and gets only the turns from there on.

import type { HistoryTurn } from "./extract.js";

/** Most ids a client may send: one bubble's worth is a handful. */
export const MAX_SINCE_IDS = 50;

/** The ids a `start` frame names, kept only when they are a short list of
 *  plain strings; anything else means "no delta" — a full replay, never an error. */
export function sinceIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_SINCE_IDS) return null;
  if (!raw.every((x) => typeof x === "string" && x.length > 0 && x.length <= 100)) return null;
  return raw as string[];
}

/**
 * The turns a tab that already holds `since` is missing: from the LAST turn
 * carrying one of those ids, inclusive, to the end. Inclusive because that turn
 * may have grown since the tab saw it (an answer merges several blocks into one
 * turn), so the client replaces it rather than appending after it. Null when no
 * turn carries any of the ids — the transcript moved on (a compaction, another
 * session): the caller sends everything, as before.
 */
export function historyDelta(turns: readonly HistoryTurn[], since: readonly string[] | null): HistoryTurn[] | null {
  if (!since?.length) return null;
  const want = new Set(since);
  for (let i = turns.length - 1; i >= 0; i--) {
    if ((turns[i].ids ?? []).some((id) => want.has(id))) return turns.slice(i);
  }
  return null;
}
