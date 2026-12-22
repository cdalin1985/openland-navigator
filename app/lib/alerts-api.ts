/**
 * Request handlers for claim alerts. Kept apart from the route files so tests can
 * pass in a store (the routes use the Site's D1 database; see app/lib/alerts-deps.ts).
 *
 * Identity: Sign in with ChatGPT. Sites signs people in at /signin-with-chatgpt
 * and passes their verified email to the server in the
 * `oai-authenticated-user-email` header (OpenAI Sites docs, "Data and
 * connections"). Local tests send that header themselves.
 */
import { MAX_SEEN_PER_REQUEST, MAX_WATCHES_PER_PERSON, MAX_WATCH_SQ_MI, defaultWatchName, isEventKey, seenPruneDate, watchBoxProblem, type Watch } from "./alerts.ts";
import type { AlertsStore } from "./alerts-store.ts";
import type { BBox } from "./offline.ts";
import { rejectCrossSite } from "./same-origin.ts";

export type AlertsDeps = { store: AlertsStore; now?: () => Date };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** The signed-in person's email (from Sign in with ChatGPT), lower-cased, or null. */
export function userEmail(request: Request): string | null {
  return request.headers.get("oai-authenticated-user-email")?.trim().toLowerCase() || null;
}

const publicWatch = (w: Watch, seen: string[] = []) => ({ id: w.id, name: w.name, box: [w.minLon, w.minLat, w.maxLon, w.maxLat], createdAt: w.createdAt, seen });

/**
 * GET /api/watches: the signed-in person's watch areas, each with the changes
 * they've marked seen. Signed out is a normal answer ({ signedIn: false }), not an error.
 */
export async function handleListWatches(request: Request, deps: AlertsDeps): Promise<Response> {
  const email = userEmail(request);
  if (!email) return json({ signedIn: false });
  const watches = await deps.store.listWatches(email);
  const seen = await deps.store.seenKeys(watches.map(w => w.id));
  return json({ signedIn: true, email, watches: watches.map(w => publicWatch(w, seen.get(w.id))), limits: { maxWatches: MAX_WATCHES_PER_PERSON, maxSqMi: MAX_WATCH_SQ_MI } });
}

/** POST /api/watches { box: [w, s, e, n], name? }: save a watch area. */
export async function handleCreateWatch(request: Request, deps: AlertsDeps): Promise<Response> {
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  const email = userEmail(request);
  if (!email) return json({ error: "Sign in with ChatGPT to save alert areas" }, 401);
  const body = (await request.json().catch(() => null)) as { box?: unknown; name?: unknown } | null;
  const problem = watchBoxProblem(body?.box);
  if (problem) return json({ error: problem }, 400);
  if ((await deps.store.countWatches(email)) >= MAX_WATCHES_PER_PERSON) return json({ error: `You can watch up to ${MAX_WATCHES_PER_PERSON} areas. Remove one first.` }, 400);
  const box = (body!.box as number[]).map(v => Math.round(v * 1e5) / 1e5) as BBox;
  const name = (typeof body?.name === "string" ? body.name : "").replace(/\s+/g, " ").trim().slice(0, 80) || defaultWatchName(box);
  const watch = await deps.store.createWatch({ email, name, minLon: box[0], minLat: box[1], maxLon: box[2], maxLat: box[3] });
  return json({ watch: publicWatch(watch) }, 201);
}

/** DELETE /api/watches/:id: remove one of the signed-in person's watch areas. */
export async function handleDeleteWatch(request: Request, deps: AlertsDeps, id: string): Promise<Response> {
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  const email = userEmail(request);
  if (!email) return json({ error: "Sign in with ChatGPT first" }, 401);
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return json({ error: "Bad watch id" }, 400);
  return (await deps.store.deleteWatch(email, n)) ? json({ deleted: n }) : json({ error: "No such watch area" }, 404);
}

/**
 * POST /api/watches/seen { items: [{ id, keys: ["<date>:<kind>:<case number>", ...] }] }:
 * mark changes seen. Areas that aren't the person's own are skipped, never written.
 */
export async function handleMarkSeen(request: Request, deps: AlertsDeps): Promise<Response> {
  const crossSite = rejectCrossSite(request);
  if (crossSite) return crossSite;
  const email = userEmail(request);
  if (!email) return json({ error: "Sign in with ChatGPT first" }, 401);
  const body = (await request.json().catch(() => null)) as { items?: unknown } | null;
  const items = body?.items;
  const valid = Array.isArray(items) && items.length <= MAX_WATCHES_PER_PERSON && items.every(it =>
    it && typeof it === "object" && Number.isInteger((it as { id?: unknown }).id) && (it as { id: number }).id > 0
    && Array.isArray((it as { keys?: unknown }).keys) && (it as { keys: unknown[] }).keys.every(isEventKey));
  if (!valid) return json({ error: "Expected { items: [{ id, keys }] } with change keys like 2026-12-20:closed:MT101234567" }, 400);
  const list = items as Array<{ id: number; keys: string[] }>;
  if (list.reduce((n, it) => n + it.keys.length, 0) > MAX_SEEN_PER_REQUEST) return json({ error: `At most ${MAX_SEEN_PER_REQUEST} changes at a time` }, 400);
  const own = new Set((await deps.store.listWatches(email)).map(w => w.id));
  const pruneBefore = seenPruneDate(deps.now?.() ?? new Date());
  let marked = 0, skipped = 0;
  for (const it of list) {
    if (!own.has(it.id)) { skipped++; continue; }
    await deps.store.markSeen(it.id, [...new Set(it.keys)], pruneBefore);
    marked++;
  }
  return json({ marked, skipped });
}
