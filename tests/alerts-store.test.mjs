/**
 * Claim-alert storage against a real local D1 database (Miniflare, the same
 * engine Cloudflare's tools use), with the generated migration in ./drizzle applied.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/d1";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import * as schema from "../db/schema.ts";
import { alertsStore } from "../app/lib/alerts-store.ts";
import { handleListWatches, handleMarkSeen } from "../app/lib/alerts-api.ts";

let mf, store;
before(async () => {
  // Miniflare 5 (installed with wrangler) changed its options format; its converter accepts the simpler v4 form.
  mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: "export default { fetch() { return new Response('ok'); } }", d1Databases: ["DB"] }));
  const d1 = await mf.getD1Database("DB");
  const dir = new URL("../drizzle/", import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    for (const statement of readFileSync(new URL(file, dir), "utf8").split("--> statement-breakpoint")) {
      if (statement.trim()) await d1.prepare(statement).run();
    }
  }
  store = alertsStore(drizzle(d1, { schema }));
});
after(async () => { await mf?.dispose(); });

const area = (email) => ({ email, name: "Elkhorns", minLon: -112.2, minLat: 46.4, maxLon: -111.9, maxLat: 46.6 });

test("watches are stored per person and only the owner can delete one", async () => {
  const a = await store.createWatch(area("a@example.com"));
  const b = await store.createWatch(area("b@example.com"));
  assert.equal(a.email, "a@example.com");
  assert.match(a.createdAt, /^\d{4}-\d{2}-\d{2} /, "D1 fills created_at");
  assert.equal(await store.countWatches("a@example.com"), 1);
  assert.deepEqual((await store.listWatches("b@example.com")).map(w => w.id), [b.id]);
  assert.equal(await store.deleteWatch("b@example.com", a.id), false, "someone else's watch");
  assert.equal(await store.deleteWatch("a@example.com", a.id), true);
  assert.equal(await store.countWatches("a@example.com"), 0);
});

test("seen-marks: per watch, past D1's 100-value limit, duplicates ignored, deleted with the watch", async () => {
  const w = await store.createWatch(area("c@example.com"));
  const other = await store.createWatch(area("c@example.com"));
  const keys = Array.from({ length: 130 }, (_, i) => `2026-12-20:closed:MT${i}`);
  await store.markSeen(w.id, keys, "2026-06-01");
  await store.markSeen(w.id, keys.slice(0, 10), "2026-06-01");
  const seen = await store.seenKeys([w.id, other.id, 999999]);
  assert.equal(seen.get(w.id).length, 130);
  assert.deepEqual(seen.get(other.id), []);
  assert.deepEqual(seen.get(999999), []);
  assert.equal(await store.deleteWatch("c@example.com", w.id), true);
  assert.deepEqual((await store.seenKeys([w.id])).get(w.id), [], "a deleted watch leaves no seen-marks behind");
});

test("old seen-marks are pruned when new ones are written", async () => {
  const w = await store.createWatch(area("d@example.com"));
  await store.markSeen(w.id, ["2026-01-05:closed:OLD", "2026-11-30:new:KEEP"], "2025-01-01");
  await store.markSeen(w.id, ["2026-12-21:closed:NEW"], "2026-06-01");
  assert.deepEqual((await store.seenKeys([w.id])).get(w.id).sort(), ["2026-11-30:new:KEEP", "2026-12-21:closed:NEW"]);
});

test("the handlers work end to end against the real database", async () => {
  const deps = { store, now: () => new Date("2026-12-22T00:00:00Z") };
  const w = await store.createWatch(area("e@example.com"));
  const headers = { "content-type": "application/json", "oai-authenticated-user-email": "e@example.com" };
  const marked = await handleMarkSeen(new Request("https://site.example/api/watches/seen", { method: "POST", headers, body: JSON.stringify({ items: [{ id: w.id, keys: ["2026-12-21:closed:MT9"] }] }) }), deps);
  assert.deepEqual(await marked.json(), { marked: 1, skipped: 0 });
  const list = await (await handleListWatches(new Request("https://site.example/api/watches", { headers }), deps)).json();
  assert.deepEqual(list.watches.map(x => x.seen), [["2026-12-21:closed:MT9"]]);
});
