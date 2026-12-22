/**
 * Claim-alert logic with no database or network access (unit-tested in tests/alerts.test.mjs).
 *
 * A watch is a map box someone saved while signed in with ChatGPT. The app
 * already loads the nightly Montana claim-change list (app/lib/claim-changes.ts);
 * the changes inside a watch's box that the person hasn't marked as seen show as
 * new in More > Claim alerts, with a count on the More button. Only claims
 * closing, new filings and BLM reversing a closure count; claims BLM silently
 * drops are left out (they're usually data clean-up, not news).
 */
import type { ClaimChange, ClaimChanges } from "./claim-changes.ts";
import { MONTANA_BBOX } from "./claim-markers.ts";
import type { BBox } from "./offline.ts";

/** Most watch areas one person can keep. */
export const MAX_WATCHES_PER_PERSON = 10;
/** Largest watch area, in square miles (a large Montana county is about 5,000). */
export const MAX_WATCH_SQ_MI = 5_000;
/** Seen-marks older than this are deleted; the change list itself only covers about 120 days. */
export const SEEN_KEEP_DAYS = 200;
/** Most seen-marks accepted in one request. */
export const MAX_SEEN_PER_REQUEST = 2_000;
const SQ_MI_PER_SQ_DEG_AT_EQUATOR = 69.17 * 69.17;
const ALERT_KINDS = new Set(["closed", "new", "reopened"]);

export type WatchArea = { id: number; name: string; minLon: number; minLat: number; maxLon: number; maxLat: number; createdAt: string };
export type Watch = WatchArea & { email: string };

/** Square miles covered by a lon/lat box (flat approximation, fine at this scale). */
export function boxSquareMiles([minLon, minLat, maxLon, maxLat]: BBox): number {
  const midLat = ((minLat + maxLat) / 2) * (Math.PI / 180);
  return (maxLon - minLon) * (maxLat - minLat) * SQ_MI_PER_SQ_DEG_AT_EQUATOR * Math.cos(midLat);
}

/** Why a box can't be watched, or "" when it can. */
export function watchBoxProblem(box: unknown): string {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(v => typeof v === "number" && Number.isFinite(v))) return "The area must be four numbers: west, south, east, north.";
  const [minLon, minLat, maxLon, maxLat] = box as BBox;
  if (!(minLon < maxLon && minLat < maxLat)) return "The area is empty.";
  if (maxLon < MONTANA_BBOX[0] || minLon > MONTANA_BBOX[2] || maxLat < MONTANA_BBOX[1] || minLat > MONTANA_BBOX[3]) return "Alerts cover Montana only; this area is outside it.";
  const sqMi = boxSquareMiles(box as BBox);
  if (sqMi > MAX_WATCH_SQ_MI) return `This area is about ${Math.round(sqMi).toLocaleString("en-US")} sq mi. Zoom in until it's ${MAX_WATCH_SQ_MI.toLocaleString("en-US")} sq mi or less.`;
  return "";
}

/** A short default name for a box, from its centre. */
export function defaultWatchName([minLon, minLat, maxLon, maxLat]: BBox): string {
  return `Area near ${((minLat + maxLat) / 2).toFixed(3)}, ${((minLon + maxLon) / 2).toFixed(3)}`;
}

/** Unique key for one change, used to remember that it was seen. */
export const eventKey = (e: Pick<ClaimChange, "date" | "kind" | "id">) => `${e.date}:${e.kind}:${e.id}`;

const EVENT_KEY = /^\d{4}-\d{2}-\d{2}:(closed|new|reopened):[^:\n]{1,60}$/;
/** True for a well-formed key of a change kind that alerts cover. */
export const isEventKey = (v: unknown): v is string => typeof v === "string" && EVENT_KEY.test(v);

/**
 * A watch's alerts: changes inside its box, of an alert kind, not a closure BLM
 * has since reversed, dated no earlier than the day the watch was saved.
 */
export function changesForWatch(changes: Pick<ClaimChanges, "events">, watch: WatchArea): ClaimChange[] {
  const createdDay = String(watch.createdAt).slice(0, 10);
  return changes.events.filter(e =>
    ALERT_KINDS.has(e.kind)
    && !(e.kind === "closed" && e.reversed)
    && e.lon >= watch.minLon && e.lon <= watch.maxLon && e.lat >= watch.minLat && e.lat <= watch.maxLat
    && e.date >= createdDay);
}

/** The watch's alerts the person hasn't marked as seen, newest first. */
export function newChangesForWatch(changes: Pick<ClaimChanges, "events">, watch: WatchArea, seen: Set<string>): ClaimChange[] {
  return changesForWatch(changes, watch).filter(e => !seen.has(eventKey(e))).sort((a, b) => b.date.localeCompare(a.date));
}

/** The YYYY-MM-DD before which seen-marks are deleted. */
export function seenPruneDate(now: Date = new Date()): string {
  return new Date(now.getTime() - SEEN_KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
}

export type SeenItem = { id: number; keys: string[] };

/**
 * Split seen-marks into requests the server accepts: at most `max` keys each
 * (one area's keys may be split across requests). Overlapping areas repeat the
 * same changes, so "Mark all seen" can easily pass the limit in one go.
 */
export function seenBatches(items: SeenItem[], max: number = MAX_SEEN_PER_REQUEST): SeenItem[][] {
  const batches: SeenItem[][] = [];
  let current: SeenItem[] = [];
  let size = 0;
  for (const { id, keys } of items) {
    for (let i = 0; i < keys.length;) {
      if (size === max) { batches.push(current); current = []; size = 0; }
      const take = keys.slice(i, i + max - size);
      current.push({ id, keys: take });
      size += take.length;
      i += take.length;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}
