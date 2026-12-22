"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { type BBox } from "../lib/offline";
import { checkSample, coords, discover, findingFor, groupMineRecords, hasBlock, mineralNames, type Sample, type Scan, type ScanMode, type Target } from "../lib/prospecting";
import { Icon } from "./Icon";

const batchSize = 8;
export function useScan() {
  const [data, setData] = useState<Scan | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [matched, setMatched] = useState(true);
  const [named, setNamed] = useState(false);
  const [leads, setLeads] = useState(false);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(8);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  function stop() {
    controller.current?.abort(); setPending(false); setProgress("");
  }
  async function checkBatch(scan: Scan, signal: AbortSignal, candidates: Sample[]) {
    const queue = candidates.filter(p => !p.mappedActive && !p.check).slice(0, batchSize);
    const total = queue.length;
    let done = 0;
    if (total) setProgress("Checking " + total + " points…");
    async function worker() {
      while (!signal.aborted && queue.length) {
        const row = queue.shift()!;
        const checked = await checkSample(row, scan.archiveComplete, signal);
        if (signal.aborted) return;
        setData(prev => prev && prev.box === scan.box ? { ...prev, rows: prev.rows.map(r => r === row ? checked : r) } : prev);
        setProgress("Checked " + (++done) + " of " + total + " points");
      }
    }
    try { await Promise.all([worker(), worker()]); }
    finally {
      if (!signal.aborted) {
        setProgress("");
        if (scan.mode === "producers" && !scan.archiveComplete) setData(prev => {
          if (!prev || prev.box !== scan.box) return prev;
          const rows = groupMineRecords(prev.rows);
          const records = [...prev.cases, ...rows.flatMap(r => r.overlaps ?? [])];
          return { ...prev, rows, cases: [...new Map(records.map(c => [c.serial, c])).values()] };
        });
      }
    }
  }
  async function start(view: BBox | null, mode: ScanMode) {
    stop();
    const ctl = new AbortController();
    controller.current = ctl;
    setData(null); setError(""); setPending(true); setFilter(""); setNamed(false); setLeads(false); setLimit(8);
    try {
      if (!view) throw new Error("Map is starting. Try again in a moment.");
      if (!navigator.onLine) throw new Error("Scans require a connection. Tap a point in an offline area to check saved records.");
      const scan = await discover(view, mode, ctl.signal, setProgress);
      if (ctl.signal.aborted) return;
      setProgress(""); setMatched(mode === "producers" && scan.rows.some(r => !r.mappedActive && hasBlock(r)));
      setData(scan); setPending(false);
      await checkBatch(scan, ctl.signal, scan.rows);
    } catch (e) {
      if (!ctl.signal.aborted) {
        setError(e instanceof Error ? e.message : "Unable to check this view."); setPending(false);
      }
    }
  }
  const { pool, rows, total, leadCount } = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const pool = (data?.rows ?? []).filter(r => (!matched || hasBlock(r)) && (!named || r.sameName) &&
      (!q || [r.name, r.historical?.serial, r.historical?.legacy, r.historical?.name, r.producer?.codes, r.producer?.id, mineralNames(r.producer?.codes ?? "")]
        .some(v => v?.toLowerCase().includes(q)) || r.related?.some(p => p.id.toLowerCase().includes(q)) ||
        r.overlaps?.some(c => c.name.toLowerCase().includes(q) || c.serial.toLowerCase().includes(q) || c.legacy?.toLowerCase().includes(q))));
    const ranked = { lead: 0, review: 1, unknown: 2, conflict: 3 };
    const visible = pool.filter(r => !leads || findingFor(r).level === "lead")
      .sort((a, b) => ranked[findingFor(a).level] - ranked[findingFor(b).level]);
    return { pool, rows: visible.slice(0, limit), total: visible.length, leadCount: pool.filter(r => findingFor(r).level === "lead").length };
  }, [data, matched, named, leads, filter, limit]);
  const more = () => {
    if (!data || progress) return;
    const ctl = new AbortController();
    controller.current = ctl;
    void checkBatch(data, ctl.signal, pool);
  };
  return { start, stop, pending, data, error, progress, matched, setMatched, leads, setLeads, filter, setFilter,
    rows, total, leadCount, named, setNamed, showMore: () => setLimit(l => l + 8), more,
    remaining: pool.filter(r => !r.check && !r.mappedActive).length };
}

export default function ScanResults({ scan, repeat, onPick }: {
  scan: ReturnType<typeof useScan>; repeat: () => void; onPick: (row: Target) => void;
}) {
  const { data, rows, pending, error, progress } = scan;
  if (pending) return <p className="pending" role="status">{progress || "Comparing USGS mine history and BLM records in this view…"}</p>;
  if (error || !data) return <div className="stack"><p className="warn" role="alert">{error || "Scan interrupted."}</p><button className="primary" onClick={repeat}>Scan this view</button></div>;
  const producers = data.mode === "producers";
  const count = data.rows.filter(hasBlock).length;
  const named = data.rows.filter(r => r.sameName).length;
  const query = scan.filter.trim().toLowerCase();
  const cases = data.cases.filter(c => [c.name, c.serial, c.legacy || ""].some(v => v.toLowerCase().includes(query)));
  return <div className="stack scan-results">
    {!producers && <p>Samples from this view. Each lead passed the current land checks at one point.</p>}
    {data.messages.map(m => <p className="warn fine" key={m}>{m}</p>)}
    {producers && <div className="segments">
      <button aria-pressed={scan.matched} onClick={() => scan.setMatched(true)}>Closed blocks ({count})</button>
      <button aria-pressed={!scan.matched} onClick={() => { scan.setMatched(false); scan.setNamed(false); }}>All producers ({data.rows.length})</button>
    </div>}
    {producers && <p className="fine">{scan.matched ? "USGS mines in blocks with closed cases. Verify which claim produced." : "USGS past producers. Select a point to check for closed records."}</p>}
    <input type="search" aria-label="Filter scanned records" placeholder={producers ? "Mine, mineral or case number" : "Filter by name or case number"} value={scan.filter} onChange={e => scan.setFilter(e.target.value)}/>
    <div className="scan-options">
    {producers && scan.matched && named > 0 && <label className="check"><input type="checkbox" checked={scan.named} onChange={e => scan.setNamed(e.target.checked)}/>Name match ({named})</label>}
    <label className="check"><input type="checkbox" checked={scan.leads} onChange={e => scan.setLeads(e.target.checked)}/>Leads only ({scan.leadCount})</label>
    </div>
    {scan.remaining > 0 && !progress && <button className="text-link" onClick={scan.more}>Check {Math.min(batchSize, scan.remaining)} more points</button>}
    {progress && <p role="status" className="fine pending">{progress}</p>}
    {rows.length === 0 && !progress && <p>{scan.leads ? "No qualifying points in the checked results. Clear the filter or check more points." :
      producers && scan.matched ? "No matching closed blocks in these results. Try All producers to see other historical sites." :
      "No results in this selection. Change your search or move the map and scan again."}</p>}
    <div>{rows.map((r, i) => {
      const f = findingFor(r);
      return <button className="row result" key={r.producer?.id || r.name + coords(r)} onClick={() => onPick(r)}>
        <span className="number">{i + 1}</span>
        <span><b>{r.name}</b>
          <small>{r.producer ? (mineralNames(r.producer.codes) || "USGS past producer") : coords(r)}</small>
          {!!r.related?.length && <small>{r.related.length + 1} USGS locations · check each separately</small>}
          {!!r.overlaps?.length && r.overlaps.length > 1 && <small>{r.overlaps.length} closed records in this block</small>}
          {r.historical && <small>{r.sameName ? "Name + block · " : ""}{r.historical.serial}{r.historical.year ? " · located " + r.historical.year : ""}</small>}
          <strong className={f.level}>{f.title}</strong>
        </span><Icon name="next" size={17}/>
      </button>;
    })}</div>
    {scan.total > rows.length && <button className="secondary" onClick={scan.showMore}>Show more results ({scan.total - rows.length})</button>}
    <button className="secondary" onClick={repeat}><Icon name="scan"/>Scan current view</button>
    <details><summary>Closed BLM records ({cases.length})</summary>
      {cases.length === 0 && <p>{data.archiveComplete ? "No mapped closed cases match this selection." : "The available records are incomplete."}</p>}
      {cases.slice(0, 100).map(c => <button key={c.serial} className="row" onClick={() => onPick({ ...c, historical: c })}><span>
        <b>{c.name}</b><small>{c.serial} · {c.product}{c.year ? " · located " + c.year : ""}</small></span><Icon name="next" size={16}/></button>)}
      {cases.length > 100 && <p>First 100 shown. Filter by name or case number to narrow the list.</p>}
    </details>
    <p className="fine">Historical records may be incomplete. Each check covers one point. No search establishes mineral title or permission to stake. Positions are approximate.</p>
  </div>;
}
