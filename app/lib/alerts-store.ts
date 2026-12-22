/**
 * Claim-alert storage on the Site's D1 database (Drizzle). Tested against a real
 * local D1 (Miniflare) in tests/alerts-store.test.mjs.
 */
import { and, count, eq, inArray, lt } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "../../db/schema.ts";
import type { Watch } from "./alerts.ts";

type Db = DrizzleD1Database<typeof schema>;
const { seenChanges, watches } = schema;
/** D1 allows 100 bound values per query; each seen-row uses 2. */
const SEEN_ROWS_PER_INSERT = 40;

export type NewWatch = { email: string; name: string; minLon: number; minLat: number; maxLon: number; maxLat: number };

export type AlertsStore = {
  listWatches(email: string): Promise<Watch[]>;
  countWatches(email: string): Promise<number>;
  createWatch(watch: NewWatch): Promise<Watch>;
  /** Delete a watch if it belongs to `email`; false when there's no such watch. */
  deleteWatch(email: string, id: number): Promise<boolean>;
  /** Seen-marks for each of these watches (every id present, possibly empty). */
  seenKeys(watchIds: number[]): Promise<Map<number, string[]>>;
  /** Mark changes seen, and delete this watch's marks for changes dated before `pruneBefore` (YYYY-MM-DD). */
  markSeen(watchId: number, keys: string[], pruneBefore: string): Promise<void>;
};

export function alertsStore(db: Db): AlertsStore {
  return {
    listWatches: email => db.select().from(watches).where(eq(watches.email, email)).orderBy(watches.id),
    countWatches: async email => (await db.select({ n: count() }).from(watches).where(eq(watches.email, email)))[0]?.n ?? 0,
    createWatch: async watch => (await db.insert(watches).values(watch).returning())[0],
    deleteWatch: async (email, id) => {
      const [found] = await db.select({ id: watches.id }).from(watches).where(and(eq(watches.id, id), eq(watches.email, email)));
      if (!found) return false;
      // Delete the seen-marks explicitly rather than relying on D1 cascading the foreign key.
      await db.delete(seenChanges).where(eq(seenChanges.watchId, found.id));
      await db.delete(watches).where(eq(watches.id, found.id));
      return true;
    },
    seenKeys: async watchIds => {
      const result = new Map<number, string[]>(watchIds.map(id => [id, []]));
      if (!watchIds.length) return result;
      const rows = await db.select({ watchId: seenChanges.watchId, key: seenChanges.eventKey }).from(seenChanges).where(inArray(seenChanges.watchId, watchIds));
      for (const r of rows) result.get(r.watchId)?.push(r.key);
      return result;
    },
    markSeen: async (watchId, keys, pruneBefore) => {
      // Keys start with the change's date, so a plain string comparison finds the old ones.
      await db.delete(seenChanges).where(and(eq(seenChanges.watchId, watchId), lt(seenChanges.eventKey, pruneBefore)));
      for (let i = 0; i < keys.length; i += SEEN_ROWS_PER_INSERT) {
        await db.insert(seenChanges).values(keys.slice(i, i + SEEN_ROWS_PER_INSERT).map(eventKey => ({ watchId, eventKey }))).onConflictDoNothing();
      }
    },
  };
}
