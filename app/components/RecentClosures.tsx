"use client";

import { useEffect, useState } from "react";
import { STALE_AFTER_DAYS, daysSinceUpdate, loadClaimChanges, summarize, type ClaimChanges, type ClaimChange } from "../lib/claim-changes";
import { Icon } from "./Icon";

export default function RecentClosures({ onGoTo }: { onGoTo: (c: ClaimChange) => void }) {
  const [changes, setChanges] = useState<ClaimChanges | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    loadClaimChanges(controller.signal).then(setChanges).catch(e => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Couldn’t load the list");
    });
    return () => controller.abort();
  }, []);
  if (error) return <p role="alert" className="warn">Closure feed unavailable. {error}. Try the map scan instead.</p>;
  if (!changes) return <p role="status" className="pending">Loading Montana’s nightly claim check…</p>;
  const s = summarize(changes);
  const stale = daysSinceUpdate(changes);
  return <div className="stack">
    <p>Montana cases seen closing since {changes.trackingSince.slice(0, 10)}. Select a case to recheck its location.</p>
    <p className="fine">Last comparison {changes.generatedAt.slice(0, 10)} · {s.newLast30.toLocaleString()} new filings in 30 days.</p>
    {stale > STALE_AFTER_DAYS && <p className="warn">Feed is {stale} days old. Closures may be missing.</p>}
    {!s.closures.length && <p>No closures observed in this feed yet.</p>}
    <div>{s.closures.map(e => <button className="row" key={e.id + e.date} onClick={() => onGoTo(e)}>
      <span><b>{e.name}</b><small>{e.id} · {e.type} · {e.date}</small>
        <small>{e.reversed ? "Reopened by BLM" : e.covered ? "Active record overlaps" : "Check current records"}</small>
      </span><Icon name="next" size={17}/>
    </button>)}</div>
    <p className="fine">Closure is a change to a case. Verify newer filings and other rights before considering the ground.</p>
  </div>;
}
