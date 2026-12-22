/**
 * Claim alerts: matching and the request handlers, with an in-memory store. The
 * SQL store is tested separately against a real local D1 in tests/alerts-store.test.mjs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_SEEN_PER_REQUEST, MAX_WATCHES_PER_PERSON, boxSquareMiles, changesForWatch, eventKey, isEventKey, newChangesForWatch, seenBatches, seenPruneDate, watchBoxProblem,
} from "../app/lib/alerts.ts";
import { handleCreateWatch, handleDeleteWatch, handleListWatches, handleMarkSeen, userEmail } from "../app/lib/alerts-api.ts";

const box = [-112.2, 46.4, -111.9, 46.6];
const watch = { id: 1, name: "Elkhorns", minLon: -112.2, minLat: 46.4, maxLon: -111.9, maxLat: 46.6, createdAt: "2026-11-20 08:00:00" };
const ev = (o) => ({ date: "2026-11-22", kind: "closed", id: "MT1", name: "Lucky", type: "placer", acres: 20, lon: -112.0, lat: 46.5, covered: false, ...o });

test("watch boxes: Montana only, not empty, not bigger than the limit", () => {
  assert.equal(watchBoxProblem(box), "");
  assert.match(watchBoxProblem([1, 2, 3]), /four numbers/);
  assert.match(watchBoxProblem([-112, 46.5, -112, 46.6]), /empty/);
  assert.match(watchBoxProblem([-100, 30, -99, 31]), /Montana only/);
  assert.match(watchBoxProblem([-114, 45, -110, 48]), /Zoom in/);
  assert.ok(Math.abs(boxSquareMiles([-112, 46, -111, 47]) - 3302) < 40, "1° × 1° at 46.5°N is about 3,300 sq mi");
});

test("a watch's alerts are in-box changes of the alert kinds, from the day it was saved", () => {
  const changes = { events: [
    ev({ id: "IN" }),
    ev({ id: "OUT", lon: -110 }),
    ev({ id: "NEW", kind: "new" }),
    ev({ id: "BACK", kind: "reopened" }),
    ev({ id: "DROP", kind: "removed" }),
    ev({ id: "REV", reversed: true }),
    ev({ id: "SAMEDAY", date: "2026-11-20" }),
    ev({ id: "BEFORE", date: "2026-11-19" }),
  ] };
  assert.deepEqual(changesForWatch(changes, watch).map(e => e.id).sort(), ["BACK", "IN", "NEW", "SAMEDAY"]);
});

test("seen changes drop out of the new list, which is newest first", () => {
  const changes = { events: [ev({ id: "A", date: "2026-11-21" }), ev({ id: "B", date: "2026-11-23" }), ev({ id: "C" })] };
  const seen = new Set([eventKey(ev({ id: "C" }))]);
  assert.deepEqual(newChangesForWatch(changes, watch, seen).map(e => e.id), ["B", "A"]);
});

test("change keys: only well-formed keys of alert kinds are accepted", () => {
  assert.ok(isEventKey("2026-12-20:closed:MT101234567"));
  assert.ok(isEventKey("2026-12-20:new:MMC 12345"), "older case numbers can contain a space");
  assert.ok(isEventKey(eventKey(ev({}))));
  for (const bad of ["", "2026-12-20:removed:MT1", "20261220:closed:MT1", "2026-12-20:closed:", "2026-12-20:closed:a:b", `2026-12-20:closed:${"x".repeat(61)}`, 7, null]) assert.equal(isEventKey(bad), false, String(bad));
  assert.equal(seenPruneDate(new Date("2026-12-22T00:00:00Z")), "2026-06-05");
});

/** In-memory store with the same behaviour as app/lib/alerts-store.ts. */
function memoryStore() {
  let next = 1;
  const rows = [], seen = new Map();
  return {
    rows, seen,
    listWatches: async email => rows.filter(r => r.email === email),
    countWatches: async email => rows.filter(r => r.email === email).length,
    createWatch: async w => { const r = { ...w, id: next++, createdAt: "2026-11-21 00:00:00" }; rows.push(r); return r; },
    deleteWatch: async (email, id) => { const i = rows.findIndex(r => r.id === id && r.email === email); if (i < 0) return false; rows.splice(i, 1); seen.delete(id); return true; },
    seenKeys: async ids => new Map(ids.map(id => [id, [...(seen.get(id) ?? [])]])),
    markSeen: async (id, keys, pruneBefore) => seen.set(id, [...new Set([...(seen.get(id) ?? []).filter(k => k >= pruneBefore), ...keys])]),
  };
}
const req = (method, path, { headers = {}, body } = {}) => new Request(`https://site.example${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const asUser = { "oai-authenticated-user-email": " A@Example.com " };
const asOther = { "oai-authenticated-user-email": "b@example.com" };

test("identity comes only from Sign in with ChatGPT's header", () => {
  assert.equal(userEmail(req("GET", "/", { headers: asUser })), "a@example.com");
  assert.equal(userEmail(req("GET", "/")), null);
  assert.equal(userEmail(req("GET", "/", { headers: { "oai-authenticated-user-email": "   " } })), null);
});

test("listing and saving watch areas requires sign-in and validates the box", async () => {
  const store = memoryStore();
  const deps = { store };
  const signedOut = await handleListWatches(req("GET", "/api/watches"), deps);
  assert.equal(signedOut.status, 200, "signed out is a normal answer, so the page doesn't log an error on every visit");
  assert.deepEqual(await signedOut.json(), { signedIn: false });
  assert.equal((await handleCreateWatch(req("POST", "/api/watches", { body: { box } }), deps)).status, 401);
  const created = await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box, name: "  My   creek  " } }), deps);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).watch.name, "My creek");
  assert.equal(store.rows[0].email, "a@example.com");
  assert.equal((await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box: [-100, 30, -99, 31] } }), deps)).status, 400);
  assert.equal((await handleCreateWatch(req("POST", "/api/watches", { headers: { ...asUser, "sec-fetch-site": "cross-site" }, body: { box } }), deps)).status, 403);
  const list = await (await handleListWatches(req("GET", "/api/watches", { headers: asUser }), deps)).json();
  assert.equal(list.signedIn, true);
  assert.deepEqual(list.watches.map(w => [w.box, w.seen]), [[box, []]]);
  assert.equal((await (await handleListWatches(req("GET", "/api/watches", { headers: asOther }), deps)).json()).watches.length, 0, "others can't see it");
  for (let i = 1; i < MAX_WATCHES_PER_PERSON; i++) await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box } }), deps);
  const over = await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box } }), deps);
  assert.equal(over.status, 400);
  assert.match((await over.json()).error, /up to 10 areas/);
});

test("people can only delete their own watch areas", async () => {
  const store = memoryStore();
  const deps = { store };
  await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box } }), deps);
  assert.equal((await handleDeleteWatch(req("DELETE", "/api/watches/1", { headers: asOther }), deps, "1")).status, 404);
  assert.equal(store.rows.length, 1);
  assert.equal((await handleDeleteWatch(req("DELETE", "/api/watches/1", { headers: { ...asUser, "sec-fetch-site": "cross-site" } }), deps, "1")).status, 403);
  assert.equal((await handleDeleteWatch(req("DELETE", "/api/watches/x", { headers: asUser }), deps, "x")).status, 400);
  assert.equal((await handleDeleteWatch(req("DELETE", "/api/watches/1", { headers: asUser }), deps, "1")).status, 200);
  assert.equal(store.rows.length, 0);
});

test("marking seen: own areas only, valid keys only, and it shows up in the list", async () => {
  const store = memoryStore();
  const deps = { store, now: () => new Date("2026-12-22T00:00:00Z") };
  await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box } }), deps);
  await handleCreateWatch(req("POST", "/api/watches", { headers: asOther, body: { box } }), deps);
  const keys = ["2026-12-20:closed:MT1", "2026-12-21:new:MT2"];
  const mark = (headers, body) => handleMarkSeen(req("POST", "/api/watches/seen", { headers, body }), deps);
  assert.equal((await mark({}, { items: [{ id: 1, keys }] })).status, 401);
  assert.equal((await mark({ ...asUser, "sec-fetch-site": "cross-site" }, { items: [{ id: 1, keys }] })).status, 403);
  for (const bad of [{}, { items: "x" }, { items: [{ id: "1", keys }] }, { items: [{ id: 1, keys: ["nope"] }] }, { items: [{ id: 1, keys: "x" }] }]) {
    assert.equal((await mark(asUser, bad)).status, 400, JSON.stringify(bad));
  }
  const tooMany = Array.from({ length: MAX_SEEN_PER_REQUEST + 1 }, (_, i) => `2026-12-20:closed:MT${i}`);
  assert.equal((await mark(asUser, { items: [{ id: 1, keys: tooMany }] })).status, 400);
  const ok = await mark(asUser, { items: [{ id: 1, keys: [...keys, keys[0]] }, { id: 2, keys }] });
  assert.deepEqual(await ok.json(), { marked: 1, skipped: 1 });
  assert.deepEqual(store.seen.get(1), keys);
  assert.equal(store.seen.get(2), undefined, "someone else's area is never written");
  const list = await (await handleListWatches(req("GET", "/api/watches", { headers: asUser }), deps)).json();
  assert.deepEqual(list.watches[0].seen, keys);
});

test("Mark all seen is split into requests the server accepts, even with overlapping areas", async () => {
  // Codex review on #16: ten overlapping areas sharing 201 changes = 2,010 keys, over the 2,000 limit.
  const keys = Array.from({ length: 201 }, (_, i) => `2026-12-20:closed:MT${i}`);
  const items = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, keys }));
  const batches = seenBatches(items);
  assert.equal(batches.length, 2);
  for (const b of batches) {
    assert.ok(b.reduce((n, it) => n + it.keys.length, 0) <= MAX_SEEN_PER_REQUEST);
    assert.ok(b.length <= MAX_WATCHES_PER_PERSON);
  }
  const flat = batches.flat().flatMap(it => it.keys.map(k => `${it.id}|${k}`));
  assert.equal(flat.length, 2010);
  assert.equal(new Set(flat).size, 2010, "every key of every area is sent exactly once");
  assert.deepEqual(seenBatches([{ id: 1, keys: ["a", "b", "c"] }, { id: 2, keys: ["d"] }], 2), [[{ id: 1, keys: ["a", "b"] }], [{ id: 1, keys: ["c"] }, { id: 2, keys: ["d"] }]]);
  assert.deepEqual(seenBatches([]), []);

  // And each batch is accepted by the real handler, so all 2,010 marks are saved.
  const store = memoryStore();
  const deps = { store, now: () => new Date("2026-12-22T00:00:00Z") };
  for (let i = 0; i < 10; i++) await handleCreateWatch(req("POST", "/api/watches", { headers: asUser, body: { box } }), deps);
  assert.equal((await handleMarkSeen(req("POST", "/api/watches/seen", { headers: asUser, body: { items } }), deps)).status, 400, "one big request is refused");
  for (const batch of batches) assert.equal((await handleMarkSeen(req("POST", "/api/watches/seen", { headers: asUser, body: { items: batch } }), deps)).status, 200);
  for (let id = 1; id <= 10; id++) assert.equal(store.seen.get(id).length, 201);
});
