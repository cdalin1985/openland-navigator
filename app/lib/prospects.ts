import { BLM_RECORDING, coords, findingFor, MLRS, mrdsLink, type Sample, type Target } from "./prospecting.ts";

export const BOOK_KEY = "openland-saved-locations";
export type Sale = {
  name?: string; serial?: string; county?: string; legal?: string; price?: string; costs?: string;
  evidence?: string; interest?: string; owns?: boolean; current?: boolean; discovery?: boolean;
};
export const steps = {
  land: "Confirm mineral ownership, open entry and legal access with BLM.",
  records: "Check current filings, county records and markers on the ground.",
  discovery: "Document a valuable mineral discovery.",
  location: "Post the notice and mark the claim boundaries.",
  filing: "Record with the county and BLM. Keep receipts and the serial number.",
} as const;

export type Prospect = {
  id: string; label: string; type: "place" | "parcel" | "claim" | "map point";
  lon: number; lat: number; source?: Target; notes?: string; productionRef?: string;
  lastCheck?: string; result?: string; sale?: Sale; progress?: Partial<Record<keyof typeof steps, boolean>>;
};

export function readBook(value: string | null): Prospect[] {
  const rows: Prospect[] = JSON.parse(value ?? "[]");
  if (!Array.isArray(rows) || rows.some(r => !r || !Number.isFinite(r.lon) || !Number.isFinite(r.lat) || typeof r.id !== "string" || typeof r.label !== "string"))
    throw new Error("Unrecognized saved locations");
  return rows;
}

export function researchNotes(row: Sample, county?: string, legal?: string, cases: string[] = [], minerals?: string) {
  const c = row.check;
  const f = findingFor(row);
  return [
    "OPENLAND NAVIGATOR  /  MONTANA RESEARCH NOTES",
    row.name, coords(row), "https://www.google.com/maps?q=" + row.lat + "," + row.lon,
    f.title + " — " + f.reason,
    "Checked " + (c?.checkedAt || "unknown") + (c?.offlineSavedAt ? " · offline copy from " + c.offlineSavedAt : ""),
    "Surface · " + (c?.ownerName || "unknown"), "County · " + (county || "verify"), "Parcel description · " + (legal || "verify"),
    "Non-closed cases within 25 m · " + (c?.activeClaims ?? "unknown"),
    "Recently updated closed records within 25 m · " + (c?.closedClaims ?? "unknown"),
    ...(c?.closures ?? ["Closure check incomplete"]), ...(c?.cautions ?? []), ...(c?.failed.map(f => "Unavailable · " + f) ?? []),
    ...cases,
    ...(row.producer ? ["USGS past producer · " + row.producer.name + " · " + row.producer.id, mrdsLink(row.producer.id)] : []),
    ...(row.overlaps?.length ? [row.overlaps.length + " closed records in this survey block. Verify the production link independently."] : []),
    ...(row.historical ? ["BLM closed case · " + row.historical.name + " · " + row.historical.serial, row.historical.flag || ""] : []),
    minerals || "",
    "Verify the original production reports, case maps, mineral title, access, withdrawals, county filings and signs on the ground. A map overlap cannot prove a specific case produced or is open for location.",
    MLRS,
  ].filter(Boolean).join("\n");
}

export function validSerial(p: Prospect) {
  const s = p.sale;
  const serial = s?.serial?.trim().toUpperCase().replace(/\s/g, "");
  const closed = [p.source?.historical, ...(p.source?.overlaps ?? [])];
  return !!serial && /^(MT|MMC)\d{5,10}$/.test(serial) &&
    !closed.some(c => [c?.serial, c?.legacy].some(v => v?.toUpperCase().replace(/\s/g, "") === serial));
}

export function briefReady(p: Prospect) {
  const s = p.sale;
  return Boolean(s?.owns && s.current && s.discovery && s.name?.trim() && validSerial(p) && s.county?.trim() && s.legal?.trim() && s.interest?.trim() &&
    (!s.price || (Number.isFinite(Number(s.price)) && Number(s.price) > 0)));
}

/** Share only seller-selected fields. Never infer rights, sale price, or production from a saved pin. */
export function buyerBrief(p: Prospect) {
  if (!briefReady(p)) throw new Error("Complete the recorded claim details first.");
  const s = p.sale!;
  return [
    "MONTANA  /  UNPATENTED MINING CLAIM", s.name, "",
    "Seller-provided information for review", "BLM serial · " + s.serial,
    "County and recording reference · " + s.county, "Recorded legal description · " + s.legal,
    "Interest offered · " + s.interest, "Asking price · " + (s.price ? "$" + s.price + " USD" : "On request"),
    "", "Supporting records and disclosures", s.evidence?.trim() || "Request supporting records from the seller.",
    "", "The offer concerns a mining claim interest. Surface ownership is excluded. Verify title, discovery, access, maintenance, filings and boundaries independently. Historical production cannot establish remaining value.",
    "This summary does not convey rights or certify validity. Confirm deed and recording requirements with the county and BLM.", MLRS, BLM_RECORDING,
  ].join("\n");
}

export function prospectCsv(rows: Prospect[]) {
  const cell = (v: string | number) => {
    const value = typeof v === "string" && /^\s*[=+@-]/.test(v) ? "'" + v : String(v);
    return '"' + value.replaceAll('"', '""') + '"';
  };
  return [["Label", "Type", "Latitude", "Longitude", "Last check", "Screening", "USGS site", "USGS link", "Historical BLM case", "Production reference", "Notes", "Completed steps", "Google Maps"],
    ...rows.map(p => [p.label, p.type, p.lat, p.lon, p.lastCheck || "", p.result || "", p.source?.producer?.name || "",
      p.source?.producer ? mrdsLink(p.source.producer.id) : "", p.source?.historical?.serial || "", p.productionRef || "", p.notes || "",
      Object.entries(p.progress ?? {}).filter(([, done]) => done).map(([key]) => key).join(", "),
      "https://www.google.com/maps?q=" + p.lat + "," + p.lon])]
    .map(row => row.map(cell).join(",")).join("\r\n");
}

export function download(filename: string, contents: string, mime = "text/plain") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([contents], { type: mime + ";charset=utf-8" }));
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
