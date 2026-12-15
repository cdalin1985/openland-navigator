import {
  arcgisPage, CADASTRAL_URL, CLAIMS_CLOSED_URL, CLAIMS_URL, classifyLand, closuresFrom,
  distanceMiles, pointQuery, WILDERNESS_URL, WITHDRAWALS_URL,
  type ArcgisFeature, type LandCheck, checkLandAt,
} from "./land-status.ts";
import { MRDS_URL } from "./geologist.ts";
import { clipToMontana, markerPoint, MONTANA_BBOX } from "./claim-markers.ts";
import { inBBox, pointInRings, type BBox } from "./offline.ts";

export const ARCHIVE = "https://nlsdbpubgis.blm.gov/arcgis/rest/services/Mining_Claims/MiningClaims/MapServer/2";
export const BLM_GUIDE = "https://www.blm.gov/sites/default/files/docs/2026-02/20260209_MiningClaimsPacket_MT.pdf";
export const BLM_RECORDING = "https://www.blm.gov/programs/energy-and-minerals/mining-and-minerals/locatable-minerals/mining-claims/recording";
export const MLRS = "https://mlrs.blm.gov/";
export const positionId = (lon: number, lat: number) => lon.toFixed(5) + "," + lat.toFixed(5);
export const coords = (p: Position) => p.lat.toFixed(5) + ", " + p.lon.toFixed(5);
export const usgsRecord = (id: string) => MRDS_URL + "/0/query?" + new URLSearchParams({
  f: "html", where: "DEP_ID = '" + id.replaceAll("'", "''") + "'", outFields: "DEP_ID,SITE_NAME,DEV_STAT,CODE_LIST", returnGeometry: "false",
});
export const mrdsLink = (id: string) => "https://mrdata.usgs.gov/mrds/show-mrds.php?dep_id=" + encodeURIComponent(id);
export type Position = { lon: number; lat: number };
export type Finding = { level: "lead" | "review" | "conflict" | "unknown"; title: string; reason: string };

/** The claim decision is independent of recreational activity, mineral reports and map visibility. */
export function screen(c: LandCheck): Finding {
  if (c.activeClaims && c.activeClaims > 0) return { level: "conflict", title: "Active record", reason: "BLM maps a non-closed case within 25 m. Check the case map and county filings for the actual boundaries." };
  if (c.closures?.length) return { level: "conflict", title: "Closure mapped", reason: c.closures.join(" · ") };
  if (c.offlineSavedAt) return { level: "unknown", title: "Offline record", reason: "Recheck online. This copy was saved " + c.offlineSavedAt.slice(0, 10) + "." };
  if (c.failed.length || c.activeClaims === null || c.closures === null || c.closedClaims === null)
    return { level: "unknown", title: "Check incomplete", reason: "Could not verify " + (c.failed.join(", ") || "all land records") + ". Recheck before relying on this point." };
  if (c.category === "stateTrust" || c.category === "noCollecting")
    return { level: "conflict", title: "Restricted land", reason: "State trust, park or refuge records rule this point out of the federal claim search." };
  if (c.category === "private") return { level: "review", title: "Private surface", reason: "Check mineral title, access and any split estate with BLM and the owner." };
  if (c.category !== "blm" && c.category !== "usfs") return { level: "review", title: "Ownership unclear", reason: "Verify who controls the surface and minerals before pursuing this point." };
  if (c.cautions.length) return { level: "review", title: "Restriction to verify", reason: c.cautions.join(" · ") };
  return { level: "lead", title: "Research lead", reason: "Federal surface. No active case mapped within 25 m or closure found at this point. Verify mineral ownership, access and entry before staking." };
}

export type OldCase = Position & {
  serial: string; legacy?: string; name: string; year?: number; product: string; flag?: string;
};
export type Producer = Position & { name: string; id: string; codes: string };
export type Target = Position & { name: string; producer?: Producer; related?: Producer[]; historical?: OldCase; sameName?: boolean; overlaps?: OldCase[]; mappedActive?: boolean };
export type Sample = Target & { check?: LandCheck };
export type ScanMode = "area" | "producers";
export type Scan = { mode: ScanMode; box: BBox; rows: Sample[]; cases: OldCase[]; messages: string[]; archiveComplete: boolean };

const legacyFields = "CSE_NR,LEG_CSE_NR,CSE_NAME,BLM_PROD,CSE_DISP";
const historyFields = legacyFields + ",LOC_DT,MC_PATENTED,MC_EXCLUDED,MC_CONVEYED,QLTY";
type Block = { record: OldCase; rings: number[][][]; bounds: BBox };

export function closedBlocks(features: ArcgisFeature[]): Block[] {
  const blocks: Block[] = [];
  for (const f of features) {
    const a = f.attributes ?? {};
    const rings = f.geometry?.rings;
    const center = markerPoint(rings);
    const serial = String(a.CSE_NR || a.LEG_CSE_NR || "").trim();
    if (!rings || !center || !serial || !/^closed$/i.test(String(a.CSE_DISP).trim())) continue;
    const [lon, lat] = center;
    if (!inBBox(lon, lat, MONTANA_BBOX)) continue;
    const bounds: BBox = [180, 90, -180, -90];
    for (const ring of rings) for (const [x, y] of ring) {
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
    }
    const year = typeof a.LOC_DT === "number" ? new Date(a.LOC_DT).getUTCFullYear() : undefined;
    const flag = [a.MC_PATENTED, a.MC_CONVEYED, a.MC_EXCLUDED].some(v => /^(Y|YES|1|TRUE)$/i.test(String(v)))
      ? "Patent, conveyance or exclusion flag. Verify title with BLM."
      : [5, 10, 11, 12, 20, 21, 22, 25].includes(Number(a.QLTY)) ? "Imprecise BLM location. Verify the case map." : undefined;
    const record = { lon, lat, serial, legacy: String(a.LEG_CSE_NR || "").trim(), name: String(a.CSE_NAME || "Unnamed claim"), product: String(a.BLM_PROD || "Claim"), year, flag };
    blocks.push({ record, rings, bounds });
  }
  return blocks;
}

export function producersFrom(features: ArcgisFeature[]): Producer[] {
  const records = new Map<string, Producer>();
  for (const f of features) {
    const a = f.attributes ?? {};
    const id = String(a.DEP_ID || "").trim();
    const { x: lon, y: lat } = f.geometry ?? {};
    if (!id || !/^past producer$/i.test(String(a.DEV_STAT).trim()) || !Number.isFinite(lon) || !Number.isFinite(lat) ||
      lon == null || lat == null || !inBBox(lon, lat, MONTANA_BBOX)) continue;
    records.set(id, { id, name: String(a.SITE_NAME || "Unnamed mine"), lon, lat, codes: String(a.CODE_LIST || "") });
  }
  return [...records.values()];
}

const minerals: Record<string, string> = {
  REE: "Rare earths", AU: "Gold", AG: "Silver", CU: "Copper", PB: "Lead", ZN: "Zinc", MN: "Manganese", SN: "Tin",
  BI: "Bismuth", W: "Tungsten", PT: "Platinum", MO: "Molybdenum", HG: "Mercury", AS: "Arsenic",
  FE: "Iron", SB: "Antimony", CR: "Chromium", NI: "Nickel", CO: "Cobalt", U: "Uranium", TI: "Titanium",
};
export function mineralNames(codes: string) {
  return codes.toUpperCase().split(/[\s,;]+/).filter(Boolean).map(c => minerals[c] || c).join(", ");
}

function nameKey(s: string) {
  return s.toLowerCase().replace(/\b(mines?|placer|lode|claims?|group)\b/g, "").replace(/[^a-z0-9]/g, "");
}

export function namesMatch(a: string, b: string) {
  const key = nameKey(a);
  return key.length >= 3 && !/^(unknown|unnamed|unidentified|none)$/.test(key) && key === nameKey(b);
}

/** Keep all overlapping serials. Never assign an arbitrary case to a mine in a crowded survey block. */
export function pairHistory(mine: Producer, blocks: Block[]): Target {
  const { lon, lat, name } = mine;
  const records = new Map<string, OldCase>();
  for (const { record, rings, bounds } of blocks) {
    if (inBBox(lon, lat, bounds) && pointInRings(lon, lat, rings)) records.set(record.serial, record);
  }
  const overlaps = [...records.values()].sort((a, b) =>
    Number(namesMatch(name, b.name)) - Number(namesMatch(name, a.name)) || a.name.localeCompare(b.name));
  const sameName = !!overlaps.length && namesMatch(name, overlaps[0].name);
  const unique = overlaps.length === 1 || (sameName && !namesMatch(name, overlaps[1].name));
  return { lon, lat, name, producer: mine, overlaps, historical: unique ? overlaps[0] : undefined, sameName };
}

export const hasBlock = (row: Target) => Boolean(row.historical || row.overlaps?.length);

/** Group duplicate mine references only when the closed serial agrees. Each point still needs its own check. */
export function groupMineRecords(rows: Sample[]) {
  const results: Sample[] = [];
  const byClaim = new Map<string, Sample[]>();
  for (const row of rows) {
    if (!row.sameName || !row.historical || !row.producer) {
      results.push(row);
      continue;
    }
    const key = row.historical.serial;
    const group = byClaim.get(key) ?? [];
    const match = group.find(p => p.mappedActive === row.mappedActive && findingFor(p).level === findingFor(row).level &&
      distanceMiles(p.lat, p.lon, row.lat, row.lon) <= 0.2);
    if (match) {
      match.related = [...(match.related ?? []), row.producer, ...(row.related ?? [])];
    } else {
      const first = { ...row };
      results.push(first);
      byClaim.set(key, [...group, first]);
    }
  }
  return results;
}

export function findingFor(row: Sample): Finding {
  if (row.mappedActive) return { level: "conflict", title: "Active record", reason: "A non-closed BLM case overlaps the mapped point. Verify the actual boundaries." };
  if (!row.check) return { level: "unknown", title: "Needs check", reason: "Select this point to check current land records." };
  const result = screen(row.check);
  const flag = row.historical?.flag || row.overlaps?.find(c => c.flag)?.flag;
  if (result.level === "lead" && flag) return { level: "review", title: "Title needs review", reason: flag };
  return result;
}

function queryLayer(layer: string, box: BBox, fields: string, signal: AbortSignal, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({
    f: "json", where: "1=1", geometry: box.map(v => v.toFixed(6)).join(","),
    geometryType: "esriGeometryEnvelope", spatialRel: "esriSpatialRelIntersects",
    inSR: "4326", outSR: "4326", outFields: fields, returnGeometry: "true", ...extra,
  });
  return arcgisPage(layer + "/query?" + params, signal);
}

async function historyPages(box: BBox, signal: AbortSignal, report?: (text: string) => void) {
  const features: ArcgisFeature[] = [];
  try {
    for (let page = 0; page < 3; page++) {
      const batch = await queryLayer(ARCHIVE, box, historyFields, signal, {
        orderByFields: "OBJECTID", resultOffset: String(features.length), resultRecordCount: "2000", geometryPrecision: "6",
      });
      features.push(...batch.features);
      if (!batch.truncated && batch.features.length < 2000) return { features, truncated: false, recentOnly: false };
      if (!batch.features.length) break;
      if (!signal.aborted) report?.("Read " + features.length.toLocaleString("en-US") + " closed records. Comparing survey blocks…");
    }
    return { features, truncated: true, recentOnly: false };
  } catch (e) {
    if (signal.aborted) throw e;
    if (features.length) return { features, truncated: true, recentOnly: false };
    const batch = await queryLayer(CLAIMS_CLOSED_URL + "/0", box, legacyFields, signal);
    return { ...batch, recentOnly: true };
  }
}

export async function historyAt(point: Position, signal: AbortSignal) {
  const q = pointQuery(point.lon, point.lat, { outFields: historyFields, returnGeometry: "true", outSR: "4326" });
  const page = await arcgisPage(ARCHIVE + "/query?" + q, signal);
  if (page.truncated) throw new Error("Incomplete case history");
  return closedBlocks(page.features);
}

/** Retry a small, precise archive query when a large area response was cut short. */
export async function checkSample(row: Sample, complete: boolean, signal: AbortSignal): Promise<Sample> {
  const [land, history] = await Promise.all([
    checkLandAt(row.lon, row.lat, signal),
    !complete && row.producer ? historyAt(row, signal).catch(() => null) : null,
  ]);
  const exact = history && row.producer ? pairHistory(row.producer, history) : undefined;
  const checked = { ...row, ...exact, check: land.check };
  if (!complete && row.producer && (!history || (hasBlock(row) && !hasBlock(checked)))) {
    checked.check = { ...land.check, failed: [...land.check.failed, "archived claim history"] };
    return { ...row, check: checked.check };
  }
  return checked;
}

/** Generate samples spread across the search area, preferring BLM and Forest Service surface. */
function areaPoints(box: BBox, federal: number[][][][], occupied: (p: Position) => boolean) {
  const [w, s, e, n] = box;
  const options: Target[] = [];
  for (const [dx, dy] of [[0, 0], [-1, 1], [1, -1], [-1, -1], [1, 1], [0, 1], [0, -1], [-1, 0], [1, 0]]) {
    const center = { lon: (w + e) / 2 + dx * (e - w) * 0.31, lat: (s + n) / 2 + dy * (n - s) * 0.31 };
    let chosen = center;
    for (const [u, v] of [[0, 0], [1, 1], [-1, -1], [-1, 1], [1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const p = { lon: center.lon + u * (e - w) * 0.1, lat: center.lat + v * (n - s) * 0.1 };
      if (!occupied(p) && federal.some(rings => pointInRings(p.lon, p.lat, rings))) { chosen = p; break; }
    }
    options.push({ ...chosen, name: "Map sample " + (options.length + 1) });
  }
  return options;
}

export async function discover(view: BBox, mode: ScanMode, signal: AbortSignal, report?: (text: string) => void): Promise<Scan> {
  const box = clipToMontana(view);
  if (!box) throw new Error("Move the map to Montana to run a search.");
  if (box[2] - box[0] > 1.6 || box[3] - box[1] > 1.2) throw new Error("Zoom in to a mining district to compare records, then scan again.");
  const [producers, history, active, surface] = await Promise.allSettled([
    queryLayer(MRDS_URL + "/0", box, "DEP_ID,SITE_NAME,DEV_STAT,CODE_LIST", signal, { where: "DEV_STAT = 'Past Producer'" }),
    historyPages(box, signal, report),
    queryLayer(CLAIMS_URL + "/0", box, "CSE_NR", signal, { geometryPrecision: "6" }),
    queryLayer(CADASTRAL_URL + "/2", box, "OWNER", signal, { maxAllowableOffset: "0.00035" }),
  ]);
  if (signal.aborted) throw signal.reason;
  const messages: string[] = [];
  if (producers.status === "rejected") {
    if (mode === "producers") throw new Error("USGS production history is unavailable. Retry this view or scan other land records.");
    messages.push("USGS production history is unavailable.");
  } else if (producers.value.truncated) messages.push("Partial USGS list. Zoom in for more results.");
  if (history.status === "rejected") messages.push("Area history unavailable. Individual mine lookups will retry the archive.");
  else {
    if (history.value.truncated) messages.push("Partial BLM history. Zoom in to narrow the search.");
    if (history.value.recentOnly) messages.push("Area archive unavailable. Showing recently updated closures and individual checks.");
  }
  if (active.status === "rejected" || active.value.truncated) messages.push("Active map coverage is incomplete. Only individual point checks can qualify as leads.");
  if (surface.status === "rejected" || surface.value.truncated) messages.push("Public surface map incomplete. Samples will use individual ownership checks.");
  const shapes = (result: typeof active) => result.status === "fulfilled" ? result.value.features : [];
  const activeRings = shapes(active).flatMap(f => f.geometry?.rings ? [f.geometry.rings] : []);
  const occupied = (p: Position) => activeRings.some(rings => pointInRings(p.lon, p.lat, rings));
  const federal = shapes(surface).flatMap(f => ["blm", "usfs"].includes(classifyLand(String(f.attributes?.OWNER || ""), "")) && f.geometry?.rings ? [f.geometry.rings] : []);
  const blocks = closedBlocks(history.status === "fulfilled" ? history.value.features : []);
  const cases = [...new Map(blocks.map(b => [b.record.serial, b.record])).values()];
  const [w, s, e, n] = box;
  const dist = (p: Position) => distanceMiles(p.lat, p.lon, (s + n) / 2, (w + e) / 2);
  const mines = producersFrom(shapes(producers)).map(m => pairHistory(m, blocks));
  const rank = (p: Target) => (p.sameName ? 0 : hasBlock(p) ? 1 : 2);
  const onFederal = (p: Target) => federal.some(rings => pointInRings(p.lon, p.lat, rings));
  const federalMines = new Set(mines.filter(onFederal).map(m => m.producer?.id));
  const sorted = (rows: Target[]): Sample[] => rows.map(t => ({ ...t, mappedActive: occupied(t) }))
    .sort((a, b) => Number(a.mappedActive) - Number(b.mappedActive) || rank(a) - rank(b) ||
      Number(federalMines.has(b.producer?.id)) - Number(federalMines.has(a.producer?.id)) || dist(a) - dist(b));
  const producerRows = groupMineRecords(sorted(mines));
  let rows = producerRows;
  if (mode === "area") {
    const grid = areaPoints(box, federal, occupied);
    const old = sorted(cases.filter(c => inBBox(c.lon, c.lat, box)).map(c => ({ name: c.name, lon: c.lon, lat: c.lat, historical: c })));
    const candidates = [...producerRows.filter(m => !m.mappedActive).slice(0, 3), ...old.filter(c => !c.mappedActive).slice(0, 3), ...grid];
    const seen = new Set<string>();
    rows = candidates.filter(p => {
      const key = positionId(p.lon, p.lat);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(p => ({ ...p, mappedActive: occupied(p) })).sort((a, b) => Number(a.mappedActive) - Number(b.mappedActive));
  }
  return { mode, box, rows, cases, messages, archiveComplete: history.status === "fulfilled" && !history.value.truncated && !history.value.recentOnly };
}

/** Check intersections across the footprint, in addition to center/corner samples. */
export async function footprintConflicts(corners: [number, number][], signal: AbortSignal): Promise<string[]> {
  const polygon = JSON.stringify({ rings: [[...corners, corners[0]]], spatialReference: { wkid: 4326 } });
  const query = async (layer: string, fields: string) => {
    const params = new URLSearchParams({ f: "json", geometry: polygon, geometryType: "esriGeometryPolygon", inSR: "4326",
      spatialRel: "esriSpatialRelIntersects", returnGeometry: "false", outFields: fields });
    const page = await arcgisPage(layer + "/query?" + params, signal);
    if (page.truncated) throw new Error("Partial footprint check");
    return page.features.map(f => f.attributes ?? {});
  };
  const [claims, withdrawals, wilderness] = await Promise.all([
    query(CLAIMS_URL + "/0", "CSE_NR"), query(WITHDRAWALS_URL, "BLM_PROD,CSE_DISP,SEG_MIN,CSE_NAME"), query(WILDERNESS_URL, "wildernessname"),
  ]);
  const { closed, cautions } = closuresFrom(withdrawals, wilderness);
  return [...(claims.length ? [claims.length + " active or pending BLM record(s) touch the outline."] : []), ...closed, ...cautions];
}
