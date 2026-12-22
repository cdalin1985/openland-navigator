"use client";
import { useEffect, useState } from "react";
import { BOOK_KEY, briefReady, buyerBrief, download, prospectCsv, readBook, steps, validSerial, type Prospect, type Sale } from "../lib/prospects";
import { BLM_GUIDE, BLM_RECORDING, coords, MLRS, mrdsLink } from "../lib/prospecting";
import { Icon } from "./Icon";

export function useProspects() {
  const [items, setItems] = useState<Prospect[]>([]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    function read() {
      try { setItems(readBook(localStorage.getItem(BOOK_KEY))); setError(""); setReady(true); }
      catch { setError("Saved places could not be read. Your original data has been left intact."); setReady(false); }
    }
    const id = window.setTimeout(read, 0);
    const onChange = (e: StorageEvent) => { if (e.key === BOOK_KEY || e.key === null) read(); };
    window.addEventListener("storage", onChange);
    return () => { window.clearTimeout(id); window.removeEventListener("storage", onChange); };
  }, []);
  function write(next: Prospect[]) {
    if (!ready) return false;
    try {
      localStorage.setItem(BOOK_KEY, JSON.stringify(next));
      setItems(next); setError(""); return true;
    } catch { setError("Couldn’t save changes on this device. Check available storage and try again."); return false; }
  }
  function update(item: Prospect) {
    return write(items.some(p => p.id === item.id) ? items.map(p => p.id === item.id ? item : p) : [item, ...items]);
  }
  return { items, ready, error, update, remove: (id: string) => write(items.filter(p => p.id !== id)) };
}

export function ReferenceLinks() {
  return <div className="references">
    <a href={MLRS} target="_blank" rel="noreferrer">BLM case search</a>
    <a href={BLM_GUIDE} target="_blank" rel="noreferrer">Montana claim guide</a>
    <a href={BLM_RECORDING} target="_blank" rel="noreferrer">Recording &amp; transfers</a>
  </div>;
}

type Props = {
  book: ReturnType<typeof useProspects>; selectedId: string; select: (id: string) => void;
  sale: boolean; inspect: (p: Prospect) => void; prepare: (id: string) => void; find: () => void;
};

export default function ProspectBook({ book, selectedId, select, sale, inspect, prepare, find }: Props) {
  const { items, update, remove } = book;
  const selected = items.find(p => p.id === selectedId) ?? (sale ? items[0] : undefined);
  if (!items.length) return <div className="stack">
    <p>{sale ? "Prepare a buyer brief for a claim you hold. Start by saving its location, then enter your own recorded claim details." :
      "Save a point from the map to track its land checks, production sources and field notes here."}</p>
    <button className="primary" onClick={find}><Icon name="find"/>Find land</button>
    {sale && <><h3>Before a transfer</h3><p>Confirm discovery, title and maintenance. Gather your location certificate, BLM serial and county filings. A transfer requires a valid deed and recording with the county and BLM.</p><ReferenceLinks/></>}
  </div>;
  if (!selected) return <div className="stack">
    <p>Saved on this device. Recheck before relying on earlier results.</p>
    <div>{items.map(p => <button key={p.id} className="row" onClick={() => select(p.id)}>
      <Icon name="saved"/><span><b>{p.label || coords(p)}</b>
      <small>{p.result || "Saved location"}{p.lastCheck ? " · " + p.lastCheck.slice(0, 10) : ""}</small>
      <small>{p.source?.producer ? "Past producer · " : ""}{coords(p)}</small></span><Icon name="next" size={17}/>
    </button>)}</div>
    <button className="secondary" onClick={() => download("openland-prospects.csv", prospectCsv(items), "text/csv")}><Icon name="download"/>Export prospects &amp; notes</button>
  </div>;
  const p = selected;
  const s = p.sale ?? {};
  const setSale = (change: Partial<Sale>) => {
    const reset = "serial" in change || "name" in change || "county" in change || "legal" in change || "interest" in change;
    update({ ...p, sale: { ...s, ...change, ...(reset ? { owns: false, current: false, discovery: false } : {}) } });
  };
  const pick = <label>Saved prospect<select value={p.id} onChange={e => select(e.target.value)}>{items.map(item =>
    <option key={item.id} value={item.id}>{item.label || coords(item)}</option>)}</select></label>;
  if (sale) return <div className="stack">
    {pick}
    <p>Use your recorded claim details. A saved point or closed case gives you no ownership rights.</p>
    <label>Recorded claim name<input value={s.name || ""} onChange={e => setSale({ name: e.target.value })} placeholder="Enter claim name"/></label>
    <label>BLM serial number<input value={s.serial || ""} onChange={e => setSale({ serial: e.target.value })} placeholder="MT or MMC followed by digits" autoCapitalize="characters"/></label>
    {s.serial && !validSerial(p) &&
      <p className="warn">Enter your own Montana serial from the recorded claim. A historical closed serial cannot be used.</p>}
    <label>County recording reference<input value={s.county || ""} onChange={e => setSale({ county: e.target.value })} placeholder="County and document number"/></label>
    <label>Recorded legal description<textarea rows={2} value={s.legal || ""} onChange={e => setSale({ legal: e.target.value })}/></label>
    <label>Claim type and interest offered<input value={s.interest || ""} onChange={e => setSale({ interest: e.target.value })} placeholder="Placer or lode, ownership share"/></label>
    <label>Asking price in USD (optional)<input type="number" min="0" inputMode="decimal" value={s.price || ""} onChange={e => setSale({ price: e.target.value })} placeholder="On request"/></label>
    <details><summary>Private cost calculation</summary>
      <label>Total costs in USD<input type="number" min="0" inputMode="decimal" value={s.costs || ""} onChange={e => setSale({ costs: e.target.value })}/></label>
      {s.price && s.costs && +s.price > 0 && +s.costs >= 0 && <p>Ask less entered costs · {(+s.price - +s.costs).toLocaleString("en-US", { style: "currency", currency: "USD" })}</p>}
    </details>
    <label>Buyer disclosures and evidence<textarea rows={3} value={s.evidence || ""} placeholder="Reports, access limits, title issues and sources" onChange={e => setSale({ evidence: e.target.value })}/></label>
    <h3>Your confirmations</h3>
    {([["owns", "I verified my ownership and authority to transfer this interest."], ["discovery", "I documented a valuable mineral discovery and checked the recorded boundaries."], ["current", "I confirmed current standing, county filings and maintenance."]] as const).map(([key, label]) =>
      <label className="check" key={key}><input type="checkbox" checked={s[key] ?? false} onChange={e => setSale({ [key]: e.target.checked })}/>{label}</label>)}
    <button className="primary" disabled={!briefReady(p)} onClick={() => download("openland-buyer-brief.txt", buyerBrief(p))}><Icon name="download"/>Download buyer brief</button>
    <p className="fine">Local draft only. Private costs, pins and field notes stay out of the brief. Confirm a valid deed and county and BLM recording requirements before transfer.</p>
    <ReferenceLinks/>
  </div>;
  return <div className="stack">
    <button className="text-link" onClick={() => select("")}><Icon name="back" size={16}/>All prospects</button>
    <label>Prospect name<input value={p.label} onChange={e => update({ ...p, label: e.target.value })}/></label>
    <p>{coords(p)}{p.result && <><br/>{p.result} · {p.lastCheck?.slice(0, 10)}</>}</p>
    {p.source?.producer && <a href={mrdsLink(p.source.producer.id)} target="_blank" rel="noreferrer">USGS past producer · {p.source.producer.name}</a>}
    {!!p.source?.overlaps?.length && <p>{p.source.overlaps.length} closed record(s) share this block. Verify the production link.</p>}
    {p.source?.historical && <p>Record to research · {p.source.historical.name} · {p.source.historical.serial}</p>}
    <button className="primary" onClick={() => inspect(p)}><Icon name="scan"/>Recheck on map</button>
    <details><summary>Claim checklist · {Object.values(p.progress ?? {}).filter(Boolean).length} of {Object.keys(steps).length}</summary>
      <p>Use the Montana guide for deadlines. These are your own notes.</p>
      {(Object.keys(steps) as (keyof typeof steps)[]).map(k =>
        <label key={k} className="check"><input type="checkbox" checked={!!p.progress?.[k]}
          onChange={e => update({ ...p, progress: { ...p.progress, [k]: e.target.checked } })}/>{steps[k]}</label>)}
      <ReferenceLinks/>
    </details>
    <label>Production source<textarea rows={2} value={p.productionRef || ""} onChange={e => update({ ...p, productionRef: e.target.value })} placeholder="Report, page and claim name linking the mine to this case"/></label>
    <label>Private field notes<textarea rows={4} value={p.notes || ""} onChange={e => update({ ...p, notes: e.target.value })} placeholder="Access, samples, records and next steps"/></label>
    <p className="fine">Edits save on this device. Check BLM records, the county and on-site markers before proceeding.</p>
    <button className="secondary" onClick={() => prepare(p.id)}><Icon name="sale"/>Prepare a recorded claim for sale</button>
    <button className="text-link danger" onClick={() => { if (window.confirm("Remove this prospect, its notes and its sale draft from this device?") && remove(p.id)) select(""); }}>Remove prospect</button>
  </div>;
}
