"use client";
/**
 * "Claim alerts" for the More tab: save the current map view as a watch area and
 * see, right here, when BLM records a claim closing, a new claim filed, or a
 * closure reversed inside it. Uses Sign in with ChatGPT (Sites'
 * /signin-with-chatgpt) and /api/watches; the changes come from the nightly
 * claim-change list the page already loads. `useClaimAlerts` runs on the page
 * (for the count on the More button); the card shows its state.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { MAX_WATCHES_PER_PERSON, eventKey, newChangesForWatch, seenBatches, type WatchArea } from "../lib/alerts";
import { STALE_AFTER_DAYS, daysSinceUpdate, type ClaimChange, type ClaimChanges } from "../lib/claim-changes";
import type { BBox } from "../lib/offline";

type WatchRow = { id: number; name: string; box: BBox; createdAt: string; seen: string[] };
type State =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "unavailable"; message: string }
  | { kind: "error" }
  | { kind: "ready"; email: string; watches: WatchRow[]; maxWatches: number };
/** The nightly change list: null while loading, "error" when it couldn't load. */
export type ChangesState = ClaimChanges | null | "error";

async function loadState(): Promise<State> {
  try {
    const res = await fetch("/api/watches", { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (res.status === 503) return { kind: "unavailable", message: body.error ?? "Claim alerts aren't set up on this site yet." };
    if (!res.ok) return { kind: "error" };
    if (!body.signedIn) return { kind: "signedOut" };
    return { kind: "ready", email: body.email, watches: body.watches ?? [], maxWatches: body.limits?.maxWatches ?? MAX_WATCHES_PER_PERSON };
  } catch {
    return { kind: "error" };
  }
}

const toArea = (w: WatchRow): WatchArea => ({ id: w.id, name: w.name, minLon: w.box[0], minLat: w.box[1], maxLon: w.box[2], maxLat: w.box[3], createdAt: w.createdAt });

/** Saved areas plus their unseen changes. `newCount` counts each change once, even if two areas overlap. */
export function useClaimAlerts(changes: ChangesState) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const reload = useCallback(async () => setState(await loadState()), []);
  useEffect(() => {
    let cancelled = false;
    void loadState().then(s => { if (!cancelled) setState(s); });
    return () => { cancelled = true; };
  }, []);
  const fresh = useMemo(() => {
    const byWatch = new Map<number, ClaimChange[]>();
    if (state.kind !== "ready" || !changes || changes === "error") return byWatch;
    for (const w of state.watches) byWatch.set(w.id, newChangesForWatch(changes, toArea(w), new Set(w.seen)));
    return byWatch;
  }, [state, changes]);
  const newCount = useMemo(() => new Set([...fresh.values()].flat().map(eventKey)).size, [fresh]);
  return { state, reload, changes, fresh, newCount };
}
export type ClaimAlertsData = ReturnType<typeof useClaimAlerts>;

type Props = {
  alerts: ClaimAlertsData;
  getViewBBox: () => BBox | null;
  onGoTo: (bbox: BBox) => void;
  /** Open the map at a change and run the land check there. */
  onOpenChange: (lon: number, lat: number) => void;
};

const KIND_LABEL: Record<string, string> = { closed: "Closed", new: "New claim", reopened: "Closure reversed" };
const TYPE_LABEL: Record<string, string> = { placer: "Placer", lode: "Lode", millsite: "Mill site", tunnel: "Tunnel site", other: "Claim" };
/** Changes listed per area before "and N more". */
const SHOW_PER_AREA = 15;

export default function ClaimAlerts({ alerts, getViewBBox, onGoTo, onOpenChange }: Props) {
  const { state, reload, changes, fresh, newCount } = alerts;
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function watchView() {
    const box = getViewBBox();
    if (!box || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/watches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ box, name }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) setMessage(body.error ?? "Couldn't save this area. Try again.");
      else { setName(""); setMessage(`Watching "${body.watch.name}". Changes from today on will show here.`); await reload(); }
    } catch {
      setMessage("Couldn't reach OpenLand. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number) {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch(`/api/watches/${id}`, { method: "DELETE" });
      if (!res.ok) setMessage("Couldn't remove that area. Try again.");
      await reload();
    } catch {
      setMessage("Couldn't reach OpenLand. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function markAllSeen() {
    const items = [...fresh].filter(([, list]) => list.length).map(([id, list]) => ({ id, keys: list.map(eventKey) }));
    if (!items.length || busy) return;
    setBusy(true);
    setMessage("");
    try {
      // One request per batch: the server takes at most MAX_SEEN_PER_REQUEST keys at a time.
      for (const batch of seenBatches(items)) {
        const res = await fetch("/api/watches/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: batch }) });
        if (!res.ok) { setMessage("Couldn't mark all of those as seen. Try again."); break; }
      }
      await reload();
    } catch {
      setMessage("Couldn't reach OpenLand. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  const stale = changes && changes !== "error" && daysSinceUpdate(changes) > STALE_AFTER_DAYS ? daysSinceUpdate(changes) : 0;

  return (
    <div className="about-card claim-alerts">
      <small>CLAIM ALERTS</small>
      <p>Watch map areas and see here when BLM records a claim closing, a new claim filed, or a closure reversed inside them. Checked nightly, Montana only. Areas are saved to your ChatGPT sign-in, so they follow you to other devices.</p>
      {state.kind === "loading" && <p>Checking your alerts…</p>}
      {state.kind === "error" && <p role="alert">Couldn&apos;t load your alerts. Check your connection and try again.</p>}
      {state.kind === "unavailable" && <p role="alert">{state.message}</p>}
      {state.kind === "signedOut" && <>
        <p>Sign in to save areas to watch.</p>
        <a className="save-current alerts-signin" href="/signin-with-chatgpt">Sign in with ChatGPT</a>
      </>}
      {state.kind === "ready" && <>
        <p>Signed in as <b>{state.email}</b> · <a href="/signout-with-chatgpt">Sign out</a></p>
        {state.watches.length > 0 && changes === null && <p>Loading the nightly claim changes…</p>}
        {state.watches.length > 0 && changes === "error" && <p role="alert" className="alerts-warn">Couldn&apos;t load the nightly claim changes, so new alerts can&apos;t be checked right now. That doesn&apos;t mean nothing changed.</p>}
        {stale > 0 && <p role="alert" className="alerts-warn">The nightly claim check last ran {stale} days ago, so recent changes may be missing.</p>}
        {newCount > 0 && <div className="alerts-new">
          <b>{newCount} new {newCount === 1 ? "change" : "changes"} in your areas</b>
          <button disabled={busy} onClick={markAllSeen}>Mark all seen</button>
        </div>}
        {state.watches.length > 0 && <div className="saved-list">
          {state.watches.map(w => {
            const list = fresh.get(w.id) ?? [];
            return (
              <Fragment key={w.id}>
                <div>
                  <button onClick={() => onGoTo(w.box)}><span><b>{w.name}</b><small>{list.length ? `${list.length} new` : changes && changes !== "error" ? "No new changes" : "Watching"} · since {String(w.createdAt).slice(0, 10)}</small></span><em>›</em></button>
                  <button aria-label={`Stop watching ${w.name}`} className="remove-saved" disabled={busy} onClick={() => remove(w.id)}>×</button>
                </div>
                {list.length > 0 && <ul className="alerts-changes" aria-label={`New changes in ${w.name}`}>
                  {list.slice(0, SHOW_PER_AREA).map(c => (
                    <li key={eventKey(c)}>
                      <button onClick={() => onOpenChange(c.lon, c.lat)}>
                        <i className={`alerts-kind ${c.kind}`}>{KIND_LABEL[c.kind] ?? c.kind}</i>
                        <span><b>{c.name}</b><small>{[TYPE_LABEL[c.type] ?? "Claim", c.acres ? `${c.acres.toFixed(1)} ac` : "", c.id, c.date].filter(Boolean).join(" · ")}</small></span>
                      </button>
                    </li>
                  ))}
                  {list.length > SHOW_PER_AREA && <li className="alerts-more">and {list.length - SHOW_PER_AREA} more. Open the area to see them on the map.</li>}
                </ul>}
              </Fragment>
            );
          })}
        </div>}
        {state.watches.length < state.maxWatches ? <>
          <input className="alerts-name" aria-label="Name for this area (optional)" placeholder="Name this area (optional)" maxLength={80} value={name} onChange={e => setName(e.target.value)} />
          <button className="save-current" disabled={busy} onClick={watchView}>{busy ? "Working…" : "🔔 Watch this map view"}</button>
        </> : <p>You&apos;re watching the most areas allowed ({state.maxWatches}). Remove one to add another.</p>}
      </>}
      {message && <p role="status">{message}</p>}
      <p>Tap a change to open it on the map and run the land check. Closed is not the same as open to stake: check withdrawals, wilderness, private land and newer claims, and confirm in BLM&apos;s MLRS before you stake.</p>
    </div>
  );
}
