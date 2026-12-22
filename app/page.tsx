"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Map from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import Geolocation from "ol/Geolocation";
import Point from "ol/geom/Point";
import LineString from "ol/geom/LineString";
import TileLayer from "ol/layer/Tile";
import ImageLayer from "ol/layer/Image";
import VectorLayer from "ol/layer/Vector";
import XYZ from "ol/source/XYZ";
import ImageArcGISRest from "ol/source/ImageArcGISRest";
import VectorSource from "ol/source/Vector";
import Cluster from "ol/source/Cluster";
import { boundingExtent, getHeight, getWidth } from "ol/extent";
import { fromLonLat, toLonLat, transformExtent } from "ol/proj";
import { Circle, Fill, Stroke, Style, Text } from "ol/style";
import "ol/ol.css";
import Attribution from "ol/control/Attribution";
import type BaseLayer from "ol/layer/Base";
import {
  CADASTRAL_URL as CAD, CLAIMS_CLOSED_URL as CLAIMS_CLOSED, CLAIMS_URL as CLAIMS, CLAIM_SHAPES, NHD_FLOWLINE_URL,
  aliquotHalves, arcgisFeatures, buildStakingPacket, distanceMiles, findBendSpots, landVerdict, offsetByFeet,
  ringAcres, stakeBoxCorners, surveyUnitAt,
  type Attributes, type BendSpot, type ClaimKind, type Half, type LandCheck, type SurveyUnit, type Verdict,
} from "./lib/land-status";
import { checkLandSmart, loadAllAreas, offlineFlowlines, type BBox } from "./lib/offline";
import OfflineAreas from "./components/OfflineAreas";
import ClaimAlerts, { useClaimAlerts, type ChangesState } from "./components/ClaimAlerts";
import RecentClosures from "./components/RecentClosures";
import { loadClaimChanges, recentClosureIds } from "./lib/claim-changes";
import { HOTSPOTS } from "./lib/hotspots";
import Polygon from "ol/geom/Polygon";
import cabinData from "./data/mt-cabins.json";
import { KIND_LABEL, RESERVATION_PHONE, cabinSubtitle, searchCabins, type Cabin, type CabinData } from "./lib/cabins";
import { MARKER_MIN_ZOOM, MONTANA_BBOX, clipToMontana, loadClaimMarkers, markerNote, type ClaimMarker } from "./lib/claim-markers";
import { Icon, Wordmark } from "./components/Icon";
import ProspectBook, { ReferenceLinks, useProspects } from "./components/ProspectBook";
import ScanResults, { useScan } from "./components/ScanResults";
import { researchNotes, download, type Prospect } from "./lib/prospects";
import { ARCHIVE, coords, findingFor, footprintConflicts, historyAt, mineralNames, MLRS, namesMatch, mrdsLink, usgsRecord, positionId, screen,
  type Target, type Sample, type ScanMode, type OldCase } from "./lib/prospecting";
import { MRDS_URL as MRDS } from "./lib/geologist";
import { claimClusterStyle, rentalStyle } from "./lib/map-styles";

const CABINS = (cabinData as unknown as CabinData).cabins;

const HALF_LABEL: Record<Half, string> = { N: "N½", S: "S½", E: "E½", W: "W½" };
type StakeSnap = { half: Half; description: string; acres: number };

type Parcel = {
  OwnerName?: string; AddressLine1?: string; CityStateZip?: string;
  GISAcres?: number; PropAccess?: string; PropType?: string;
  TotalValue?: number; PARCELID?: string; CountyName?: string;
  LegalDescriptionShort?: string;
};
type Place = {
  id: string; name: string; address: string; lat: number; lon: number; category: string; cabinId?: number;
};
type MiningClaim = {
  CSE_NAME?: string; CSE_DISP?: string; BLM_PROD?: string; CSE_NR?: string;
  LEG_CSE_NR?: string; RCRD_ACRS?: number; CSE_META?: string;
};
type MineralRecord = {
  id: string; name: string; status: string; url: string; grade: string;
  distanceMiles: number; lon?: number; lat?: number; commodities: string[];
  evidence: "reported-production" | "documented-lead" | "reference-record";
};
type MineralIntel = {
  radiusMiles: number; records: MineralRecord[]; commodities: string[];
  reportedProductionCount: number; leadCount: number; source: string; sourceUrl: string;
};
type Panel = "find" | "area" | "producers" | "recent" | "alerts" | "site" | "saved" | "sale" | "layers" | "tools" | "cabin";
const titles: Record<Panel, string> = {
  find: "Find mining claims", area: "Map scan", producers: "Past producers", recent: "Recent closures", alerts: "Claim alerts",
  site: "Land check", saved: "My prospects", sale: "Sale prep", layers: "Map layers", tools: "Field tools", cabin: "Field lodging",
};
const defaultLayers = { public: true, claims: true, closedClaims: false, symbols: false, parcels: false, easements: false,
  roads: false, mvum: false, water: false, peaks: false, places: false, cabins: false };
const layerNames: Record<keyof typeof defaultLayers, [string, string]> = {
  public: ["Public surface", "Yellow BLM, green National Forest, blue state"],
  claims: ["Active records", "Non-closed BLM cases, including pending filings"],
  closedClaims: ["Closed records", "Recently updated BLM cases in blue. Use Past producers for older history."],
  symbols: ["Claim symbols", "Circles for active records and squares for closed cases. Numbers group records."],
  parcels: ["Parcel lines", "Montana cadastral boundaries"],
  easements: ["Conservation easements", "Check individual restrictions"],
  roads: ["Roads & highways", "USGS route names and numbers"],
  mvum: ["Forest motor routes", "USFS vehicle use map. Check seasonal access."],
  water: ["Rivers, creeks & lakes", "USGS hydrography"],
  peaks: ["Peaks & gulches", "USGS geographic names"],
  places: ["Towns & counties", "Place labels"],
  cabins: ["Cabins & lookouts", "Forest Service and BLM rentals"],
};
type LayerKey = keyof typeof defaultLayers;
type Back = "find" | "area" | "producers" | "recent" | "alerts" | "saved";

/** Open turn-by-turn directions in Google Maps (Maps URLs need no API key). */
function openDirections(lat: number, lon: number) {
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, "_blank", "noopener");
}

const NUDGES: Array<[string, number, number]> = [["W", -100, 0], ["N", 0, 100], ["S", 0, -100], ["E", 100, 0]];
const GEONAMES = "https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer";

/** Map a BLM MLRS claim record to the fields the panel shows (names checked against the live layer). */
function normClaim(raw: Attributes): MiningClaim {
  const s = (key: string) => (raw[key] == null || raw[key] === "" ? "" : String(raw[key]));
  return {
    CSE_NAME: s("CSE_NAME") || "Unnamed claim",
    CSE_DISP: s("CSE_DISP") || "Not listed",
    BLM_PROD: s("BLM_PROD") || "Mining claim",
    CSE_NR: s("CSE_NR") || s("LEG_CSE_NR") || "N/A",
    LEG_CSE_NR: s("LEG_CSE_NR"),
    RCRD_ACRS: Number(raw.RCRD_ACRS) || undefined,
    CSE_META: s("CSE_META"),
  };
}

export default function Home() {
  const target = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const vectors = useRef(new VectorSource());
  const offlineSource = useRef(new VectorSource());
  const [isOffline, setIsOffline] = useState(false);
  const overlays = useRef<Record<string, BaseLayer>>({});
  const inspectRef = useRef<((point: Target, origin?: Back) => void) | null>(null);
  const book = useProspects();
  const scan = useScan();
  const [panel, setPanel] = useState<Panel>("find");
  const [back, setBack] = useState<Back>("find");
  const [folded, setFolded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [notice, setNotice] = useState("");
  const [archived, setArchived] = useState<OldCase[] | null>(null);
  const [selectedSerial, setSelectedSerial] = useState("");
  const [historyError, setHistoryError] = useState(false);
  const [footprint, setFootprint] = useState<string[] | null>(null);
  const [surveyOpen, setSurveyOpen] = useState(false);
  const [bendsStatus, setBendsStatus] = useState("");
  const [mapIssues, setMapIssues] = useState<string[]>([]);
  const stakeAbort = useRef<AbortController | null>(null);
  const searchAbort = useRef<AbortController | null>(null);
  const scanSource = useRef(new VectorSource());
  const returnPanel = useRef<Panel>("find");
  const drawer = useRef<HTMLElement>(null);
  const touch = useRef<number | null>(null);
  const cabinSource = useRef(new VectorSource());
  // Claim icons: one point per BLM claim in view, clustered on the map.
  const activeClaimSource = useRef(new VectorSource());
  const closedClaimSource = useRef(new VectorSource());
  const claimIconLayers = useRef<Record<string, BaseLayer>>({});
  /** Which claim icon layers are switched on (read by the map's move handler). */
  const claimIconsWanted = useRef({ claims: false, closedClaims: false });
  const refreshClaimIcons = useRef<(() => void) | null>(null);
  /** Claims the nightly watch saw close in the last 30 days (yellow ring on the map). */
  const recentClosedIds = useRef<Set<string>>(new Set());
  const selectCabinRef = useRef<((cabin: Cabin) => void) | null>(null);
  const selectedCabinId = useRef<number | null>(null);
  const baseLayers = useRef<Record<string, BaseLayer>>({});
  const googleCopyright = useRef<(() => void) | null>(null);
  const inspectSeq = useRef(0);
  const inspectAbort = useRef<AbortController | null>(null);
  const stakeSeq = useRef(0);
  const stakeTimer = useRef<number | undefined>(undefined);
  const [base, setBase] = useState<"usgs" | "topo" | "google">("topo");
  const [active, setActive] = useState(defaultLayers);
  const [parcel, setParcel] = useState<Parcel | null>(null);
  const [selectedCabin, setSelectedCabin] = useState<Cabin | null>(null);
  const [claimIconNote, setClaimIconNote] = useState("");
  // The nightly claim-change list, shared by the recent-closure rings and claim alerts.
  const [claimChanges, setClaimChanges] = useState<ChangesState>(null);
  const alerts = useClaimAlerts(claimChanges);
  const [parcelMessage, setParcelMessage] = useState("");
  const [activeClaimsList, setActiveClaimsList] = useState<MiningClaim[]>([]);
  const [lapsedClaimsList, setLapsedClaimsList] = useState<MiningClaim[]>([]);
  const [copiedDossier, setCopiedDossier] = useState(false);
  const [stakeCorners, setStakeCorners] = useState<Array<[number, number]>>([]);
  const [stakeCenter, setStakeCenter] = useState<{ lon: number; lat: number } | null>(null);
  const [claimKind, setClaimKind] = useState<ClaimKind>("placer");
  const [stakeChecks, setStakeChecks] = useState<Array<{ label: string; verdict: Verdict }> | null>(null);
  const [stakeCopied, setStakeCopied] = useState(false);
  const [stakeSnap, setStakeSnap] = useState<StakeSnap | null>(null);
  const [surveyUnit, setSurveyUnit] = useState<SurveyUnit | null>(null);
  const [surveyStatus, setSurveyStatus] = useState<"idle" | "loading" | "found" | "none" | "error">("idle");
  const [landCheck, setLandCheck] = useState<LandCheck | null>(null);
  const [stakeAngle, setStakeAngle] = useState(0);
  const [aiReport, setAiReport] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [geminiKey, setGeminiKey] = useState(() => {
    try { return typeof window === "undefined" ? "" : localStorage.getItem("openland-gemini-key") ?? ""; }
    catch { return ""; }
  });
  const [keyBoxOpen, setKeyBoxOpen] = useState(false);
  const [digSpots, setDigSpots] = useState<Array<BendSpot & { verdict?: Verdict }>>([]);
  const [minerals, setMinerals] = useState<MineralIntel | null>(null);
  const [mineralsLoading, setMineralsLoading] = useState(false);
  const [mineralsError, setMineralsError] = useState("");
  const [clickedLocation, setClickedLocation] = useState<Target | null>(null);
  const [query, setQuery] = useState("");
  const [placeResults, setPlaceResults] = useState<Place[]>([]);
  const [searchMessage, setSearchMessage] = useState("");
  const [googleMaps, setGoogleMaps] = useState(false);
  const [busy, setBusy] = useState(false);
  /** Find up to 3 named-stream bends near the tap, then check land status at each spot. */
  async function findDigSpots(lon: number, lat: number, signal: AbortSignal, isCurrent: () => boolean) {
    setDigSpots([]); setBendsStatus("Checking stream lines…");
    vectors.current.getFeatures().filter(f => f.get("kind") === "digSpot").forEach(f => vectors.current.removeFeature(f));
    try {
      const q = new URLSearchParams({ f: "json", geometry: `${lon},${lat}`, geometryType: "esriGeometryPoint", inSR: "4326", outSR: "4326", spatialRel: "esriSpatialRelIntersects", distance: "500", units: "esriSRUnit_Meter", outFields: "gnis_name,ftype", returnGeometry: "true" });
      // Online stream lines first; with no signal, the stream lines saved with an offline area.
      const flowlines = await arcgisFeatures(`${NHD_FLOWLINE_URL}/query?${q}`, signal).catch(async error => {
        const saved = await offlineFlowlines(lon, lat);
        if (!saved) throw error;
        return saved;
      });
      const spots = findBendSpots(flowlines, lon, lat);
      if (!isCurrent()) return;
      spots.forEach(s => { const p = new Feature(new Point(fromLonLat([s.lon, s.lat]))); p.set("kind", "digSpot"); vectors.current.addFeature(p); });
      setDigSpots(spots); setBendsStatus(spots.length ? "Checking bend locations…" : "No qualifying stream bend nearby.");
      const verdicts: Verdict[] = [];
      // One spot at a time to stay gentle on BLM's server.
      for (const s of spots) {
        if (!isCurrent()) return;
        const check = (await checkLandSmart(s.lon, s.lat, signal)).check;
        verdicts.push({ ...landVerdict(check), short: screen(check).title });
      }
      if (!isCurrent()) return;
      setBendsStatus(""); setDigSpots(spots.map((s, i) => ({ ...s, verdict: verdicts[i] })));
    } catch {
      if (isCurrent()) setBendsStatus("Stream records unavailable.");
    }
  }
  /**
   * Upstream gold check for the tapped point. The server works out the
   * evidence from USGS records itself (no key needed); a Gemini key, if set,
   * adds an AI read of the aerial photo.
   */
  async function runAiGeologist() {
    if (!clickedLocation) return;
    const seq = inspectSeq.current;
    setAiLoading(true); setAiReport(""); setKeyBoxOpen(false);
    try {
      const res = await fetch("/api/ai/prospect", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lon: clickedLocation.lon, lat: clickedLocation.lat, apiKey: geminiKey.trim() || undefined }),
      });
      const d = await res.json() as { report?: string; error?: string };
      if (seq === inspectSeq.current) setAiReport(d.report || d.error || "No response");
    } catch { if (seq === inspectSeq.current) setAiReport("Upstream check failed. Try again."); } finally { if (seq === inspectSeq.current) setAiLoading(false); }
  }
  /** Load USGS MRDS records within 10 miles, nearest first, with their commodities. */
  async function loadMinerals(lon: number, lat: number, signal: AbortSignal, isCurrent: () => boolean) {
    try {
      const siteQuery = new URLSearchParams({
        f: "json", geometry: `${lon},${lat}`, geometryType: "esriGeometryPoint",
        inSR: "4326", spatialRel: "esriSpatialRelIntersects", distance: "10",
        units: "esriSRUnit_StatuteMile", outFields: "DEP_ID,SITE_NAME,DEV_STAT,URL,Grade",
        // Fetch everything in range (busy districts exceed 100 records) so "nearest" really is nearest.
        returnGeometry: "true", outSR: "4326", resultRecordCount: "2000",
      });
      const nearby = (await arcgisFeatures(`${MRDS}/0/query?${siteQuery}`, signal)).flatMap(feature => {
        const a = feature.attributes ?? {};
        const id = a.DEP_ID ? String(a.DEP_ID) : "";
        const x = feature.geometry?.x; const y = feature.geometry?.y;
        if (!id || typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return [];
        return [{
          id, name: String(a.SITE_NAME || "Unnamed mineral record"),
          status: String(a.DEV_STAT || "Unknown"),
          url: mrdsLink(id),
          grade: String(a.Grade || "—"),
          distanceMiles: distanceMiles(lat, lon, y, x), lon: x, lat: y }];
      }).sort((a, b) => a.distanceMiles - b.distanceMiles).slice(0, 20);

      const commodityMap = new globalThis.Map<string, string[]>();
      if (nearby.length) {
        const ids = nearby.map(record => `'${record.id.replace(/'/g, "''")}'`).join(",");
        const commodityQuery = new URLSearchParams({
          f: "json", where: `Record_ID IN (${ids})`,
          outFields: "Record_ID,Commodity_name,Importance", returnGeometry: "false", resultRecordCount: "500",
        });
        try {
          for (const feature of await arcgisFeatures(`${MRDS}/10/query?${commodityQuery}`, signal)) {
            const id = feature.attributes?.Record_ID; const name = feature.attributes?.Commodity_name;
            if (typeof id !== "string" || typeof name !== "string") continue;
            const list = commodityMap.get(id) || [];
            if (!list.includes(name)) list.push(name);
            commodityMap.set(id, list);
          }
        } catch { /* commodities are optional detail */ }
      }
      if (!isCurrent()) return;
      const records: MineralRecord[] = nearby.slice(0, 8).map(record => ({
        ...record,
        distanceMiles: Number(record.distanceMiles.toFixed(2)),
        commodities: commodityMap.get(record.id) || [],
        evidence: /^(Producer|Past Producer)$/i.test(record.status)
          ? "reported-production"
          : /^(Occurrence|Prospect)$/i.test(record.status) ? "documented-lead" : "reference-record",
      }));
      setMinerals({
        radiusMiles: 10, records,
        commodities: [...new Set(records.flatMap(record => record.commodities))].slice(0, 8),
        reportedProductionCount: records.filter(record => record.evidence === "reported-production").length,
        leadCount: records.filter(record => record.evidence === "documented-lead").length,
        source: "USGS Mineral Resources Data System (MRDS)",
        sourceUrl: "https://mrdata.usgs.gov/mrds/",
      });
    } catch {
      if (isCurrent()) setMineralsError("Public mineral records are temporarily unavailable");
    } finally {
      if (isCurrent()) setMineralsLoading(false);
    }
  }

  /**
   * Draw a claim polygon, then (debounced) re-check land status at its centre and
   * corners and, for a free placer box, look up the BLM survey unit under its centre.
   */
  function showStakeBox(center: { lon: number; lat: number }, corners: Array<[number, number]>, angleDeg: number, kind: ClaimKind, snap: StakeSnap | null) {
    vectors.current.getFeatures().filter(f => f.get("kind") === "stakeBox").forEach(f => vectors.current.removeFeature(f));
    const box = new Feature(new LineString([...corners, corners[0]].map(c => fromLonLat(c))));
    box.set("kind", "stakeBox");
    vectors.current.addFeature(box);
    corners.forEach(c => { const pt = new Feature(new Point(fromLonLat(c))); pt.set("kind", "stakeBox"); vectors.current.addFeature(pt); });
    setStakeCenter(center); setStakeAngle(angleDeg); setClaimKind(kind); setStakeCorners(corners); setStakeSnap(snap);
    setStakeChecks(null); setStakeCopied(false);
    if (kind === "placer" && !snap) setSurveyStatus("loading");
    const seq = ++stakeSeq.current;
    setFootprint(null);
    stakeAbort.current?.abort();
    const controller = new AbortController();
    stakeAbort.current = controller;
    const { signal } = controller;
    window.clearTimeout(stakeTimer.current);
    stakeTimer.current = window.setTimeout(async () => {
      void footprintConflicts(corners, signal).then(issues => {
        if (seq === stakeSeq.current) setFootprint(issues);
      }).catch(() => { if (seq === stakeSeq.current) setFootprint(["Full outline check unavailable. Verify the entire area with BLM."]); });
      if (kind === "placer" && !snap) {
        try {
          const unit = await surveyUnitAt(center.lon, center.lat, signal);
          if (seq !== stakeSeq.current) return;
          setSurveyUnit(unit); setSurveyStatus(unit ? "found" : "none");
        } catch {
          if (seq === stakeSeq.current) { setSurveyUnit(null); setSurveyStatus("error"); }
        }
      }
      const labels = snap || angleDeg === 0 ? ["Corner NW", "Corner NE", "Corner SE", "Corner SW"] : ["Corner 1", "Corner 2", "Corner 3", "Corner 4"];
      const points: Array<[string, [number, number]]> = [["Centre", [center.lon, center.lat]], ...corners.map((c, i): [string, [number, number]] => [labels[i], c])];
      const results: Array<{ label: string; verdict: Verdict }> = [];
      for (const [label, [lon, lat]] of points) {
        if (seq !== stakeSeq.current) return;
        const check = (await checkLandSmart(lon, lat, signal)).check;
        const verdict = landVerdict(check);
        const result = screen(check);
        results.push({ label, verdict: { ...verdict, short: result.title + " — " + result.reason,
          staking: result.level === "lead" ? "likely" : result.level === "conflict" ? "no" : "unknown" } });
      }
      if (seq === stakeSeq.current) setStakeChecks(results);
    }, 700);
  }

  /** Free rectangle: centred on `center`, rotated clockwise by `angleDeg`. */
  function redrawStakeBox(center: { lon: number; lat: number }, angleDeg: number, kind: ClaimKind) {
    showStakeBox(center, stakeBoxCorners(center, angleDeg, kind), angleDeg, kind, null);
  }

  /** Snap a 20-acre placer to one half of the BLM quarter-quarter under the box. */
  function snapToHalf(half: Half) {
    if (!surveyUnit || surveyUnit.kind !== "aliquot") return;
    const corners = aliquotHalves(surveyUnit.ring)[half];
    const center = { lon: corners.reduce((s, c) => s + c[0], 0) / 4, lat: corners.reduce((s, c) => s + c[1], 0) / 4 };
    const acres = (surveyUnit.acres ?? ringAcres(surveyUnit.ring)) / 2;
    showStakeBox(center, corners, 0, "placer", { half, description: `${HALF_LABEL[half]} ${surveyUnit.label}`, acres });
  }

  /** Copy the checklist for the box exactly as drawn now (corners, rotation or survey unit, land checks). */
  function copyStakePacket() {
    if (!stakeCenter || !footprint || !stakeChecks) return;
    const packet = buildStakingPacket({
      kind: claimKind, center: stakeCenter, angleDeg: stakeAngle, corners: stakeCorners,
      county: stakeCenter === clickedLocation ? parcel?.CountyName : undefined,
      legal: stakeCenter === clickedLocation ? parcel?.LegalDescriptionShort : undefined, pointChecks: stakeChecks,
      surveyDescription: stakeSnap?.description, acres: stakeSnap?.acres,
    });
    const text = (footprint.length ? "STOP · " + footprint.join("\n") : "Outline · No additional mapped conflicts found. Verify full mineral title.") + "\n\n" + packet;
    if (!navigator.clipboard) { download("staking-checklist.txt", text); return; }
    void navigator.clipboard.writeText(text)
      .then(() => { setStakeCopied(true); window.setTimeout(() => setStakeCopied(false), 3000); })
      .catch(() => download("staking-checklist.txt", text));
  }

  function clearCabinSelection() {
    setSelectedCabin(null);
    selectedCabinId.current = null;
    cabinSource.current.getFeatures().forEach(f => f.set("selected", false));
    cabinSource.current.changed();
  }

  useEffect(() => {
    if (!target.current) return;
    const usgsImagery = new TileLayer({
      source: new XYZ({
        url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}",
        maxZoom: 16,
        crossOrigin: "anonymous",
        attributions: "USGS The National Map: Orthoimagery",
      }),
    });
    const naip = new ImageLayer({
      source: new ImageArcGISRest({
        url: "https://gisservice.mt.gov/arcgis/rest/services/MSDI_Framework/msdi_naip2025_provisional_image_v1/ImageServer",
        params: { FORMAT: "jpgpng" },
        attributions: "USDA NAIP 2025 (provisional) via Montana State Library",
      }),
      minZoom: 14,
    });
    const topo = new TileLayer({
      source: new XYZ({
        url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}",
        maxZoom: 16,
        crossOrigin: "anonymous",
        attributions: "USGS The National Map",
      }),
      visible: true,
    });
    baseLayers.current = { usgsImagery, naip, topo };
    const cadastralCredit = "Montana State Library (MSDI Cadastral)";
    const blmCredit = "BLM Mineral & Land Records System";
    const publicLand = new ImageLayer({ source: new ImageArcGISRest({ url: CAD, params: { LAYERS: "show:2", FORMAT: "png32" }, attributions: cadastralCredit }), opacity: .42 });
    const easements = new ImageLayer({ source: new ImageArcGISRest({ url: CAD, params: { LAYERS: "show:0", FORMAT: "png32" }, attributions: cadastralCredit }), opacity: .55, visible: false });
    const closedClaims = new ImageLayer({
      className: "ol-layer ol-lapsed-claims",
      source: new ImageArcGISRest({
        url: CLAIMS_CLOSED,
        params: { LAYERS: "show:0", FORMAT: "png32" },
        attributions: blmCredit,
      }),
      opacity: 0.68,
      visible: false,
    });
    const claims = new ImageLayer({
      className: "ol-layer ol-active-claims", source: new ImageArcGISRest({ url: CLAIMS, params: { LAYERS: "show:0", FORMAT: "png32" }, attributions: blmCredit }), opacity: .47 });
    const parcels = new ImageLayer({ source: new ImageArcGISRest({ url: CAD, params: { LAYERS: "show:1", FORMAT: "png32" }, attributions: cadastralCredit }), opacity: .9, minZoom: 9, visible: false });
    const lowZoomReference = new ImageLayer({
      source: new ImageArcGISRest({
        url: GEONAMES,
        params: { LAYERS: "show:1,2,3", FORMAT: "png32", TRANSPARENT: true, DPI: 144 },
        attributions: "USGS Geographic Names Information System",
      }),
      minZoom: 6,
    });
    const hydroLabels = new TileLayer({
      source: new XYZ({
        url: "https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}",
        maxZoom: 16,
        crossOrigin: "anonymous",
        attributions: "USGS The National Map: National Hydrography Dataset",
      }),
      opacity: .9,
      minZoom: 8,
    });
    const roadLabels = new ImageLayer({
      source: new ImageArcGISRest({
        url: "https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer",
        params: { FORMAT: "png32", TRANSPARENT: true, DPI: 144 },
        attributions: "USGS The National Map: National Transportation Dataset",
      }),
      minZoom: 6,
    });
    const mvum = new ImageLayer({
      source: new ImageArcGISRest({
        url: "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MVUM_01/MapServer",
        params: { LAYERS: "show:1,2", FORMAT: "png32", TRANSPARENT: true },
        attributions: "USFS Motor Vehicle Use Map",
      }),
      minZoom: 11,
    });
    const geographicNames = new ImageLayer({
      source: new ImageArcGISRest({
        url: GEONAMES,
        params: {
          LAYERS: "show:5,6,7,10",
          FORMAT: "png32",
          TRANSPARENT: true,
          DPI: 144,
        },
        attributions: "USGS Geographic Names Information System",
      }),
      minZoom: 11,
    });
    const cabinLayer = new VectorLayer({
      source: cabinSource.current,
      zIndex: 20,
      style: f => rentalStyle((f.get("cabin") as Cabin).kind, f.get("selected") ? "selected" : (map.current?.getView().getZoom() ?? 11) < 8 ? "small" : "normal"),
    });
    // Claim icons sit under the rental icons; closed claims above active ones because they're rarer.
    // Closed claims show at every zoom (a few thousand statewide); active ones from zoom 11 in.
    const activeClaimIcons = new VectorLayer({
      source: new Cluster({ distance: 34, source: activeClaimSource.current }),
      style: claimClusterStyle("active"), minZoom: MARKER_MIN_ZOOM, zIndex: 18,
    });
    const closedClaimIcons = new VectorLayer({
      source: new Cluster({ distance: 34, source: closedClaimSource.current }),
      style: claimClusterStyle("closed"), zIndex: 19,
    });
    claimIconLayers.current = { claims: activeClaimIcons, closedClaims: closedClaimIcons };
    overlays.current = { closedClaims, parcels, public: publicLand, easements, claims, places: lowZoomReference, water: hydroLabels, roads: roadLabels, mvum, peaks: geographicNames, cabins: cabinLayer };
    for (const [key, layer] of Object.entries(overlays.current)) layer.setVisible(defaultLayers[key as LayerKey]);
    activeClaimIcons.setVisible(false); closedClaimIcons.setVisible(false);
    usgsImagery.setVisible(false); naip.setVisible(false);
    const markIssue = (name: string, failed: boolean) => setMapIssues(list => {
      if (list.includes(name) === failed) return list;
      return failed ? [...list, name] : list.filter(x => x !== name);
    });
    for (const [name, layer] of [["Active records", claims], ["Closed records", closedClaims], ["Public surface", publicLand]] as const) {
      layer.getSource()?.on("imageloaderror", () => markIssue(name, true));
      layer.getSource()?.on("imageloadend", () => markIssue(name, false));
    }
    let topoLoads = 0;
    topo.getSource()?.on("tileloadend", () => { topoLoads++; markIssue("Topo", false); });
    topo.getSource()?.on("tileloaderror", () => { if (!topoLoads) markIssue("Topo", true); });
    const pins = new VectorLayer({
      source: scanSource.current, zIndex: 40, declutter: true,
      style: f => new Style({
        image: new Circle({ radius: 13, fill: new Fill({ color: "#ffca61" }), stroke: new Stroke({ color: "#102423", width: 2 }) }),
        text: new Text({ text: String(f.get("number")), font: "bold 13px Arial", fill: new Fill({ color: "#0c2020" }) }),
        zIndex: 1000 - Number(f.get("number")),
      }),
    });
    const vector = new VectorLayer({
      source: vectors.current, zIndex: 42,
      style: f => f.get("kind") === "digSpot" ? new Style({ image: new Circle({ radius: 9, fill: new Fill({ color: "#22c55e" }), stroke: new Stroke({ color: "#ffffff", width: 3 }) }), zIndex: 38 }) : f.get("kind") === "mine" ? new Style({ image: new Circle({ radius: 8, fill: new Fill({ color: "#f97316" }), stroke: new Stroke({ color: "#fef08a", width: 3 }) }), zIndex: 34 }) : f.get("kind") === "stakeBox"
        ? new Style({
            stroke: new Stroke({ color: "#facc15", width: 3.5, lineDash: [8, 6] }),
            image: new Circle({ radius: 6, fill: new Fill({ color: "#facc15" }), stroke: new Stroke({ color: "#000", width: 2 }) }),
            zIndex: 35,
          })
        : new Style({ image: new Circle({ radius: 9, fill: new Fill({ color: "#ffca61" }), stroke: new Stroke({ color: "#0d2121", width: 4 }) }) }),
    });
    // Saved claims and closures, drawn only while offline (the live map layers can't load then).
    const offlineLayer = new VectorLayer({
      source: offlineSource.current,
      style: f => f.get("kind") === "offlineClaim"
        ? new Style({ stroke: new Stroke({ color: "#ff00b7", width: 2 }), fill: new Fill({ color: "rgba(255,0,183,0.10)" }) })
        : new Style({ stroke: new Stroke({ color: "#ef4444", width: 2, lineDash: [6, 4] }), fill: new Fill({ color: "rgba(239,68,68,0.08)" }) }),
    });
    cabinSource.current.clear();
    cabinSource.current.addFeatures(CABINS.map(c => {
      const f = new Feature(new Point(fromLonLat([c.lon, c.lat])));
      f.set("kind", "cabin"); f.set("cabin", c);
      return f;
    }));
    const instance = new Map({
      target: target.current,
      controls: [new Attribution({ collapsible: false })],
      layers: [usgsImagery, naip, topo, publicLand, easements, claims, closedClaims, parcels, lowZoomReference, hydroLabels, roadLabels, mvum, geographicNames, offlineLayer, activeClaimIcons, closedClaimIcons, cabinLayer, vector, pins],
      view: new View({ center: fromLonLat([-112.109, 46.642]), zoom: 11.75, minZoom: 5, maxZoom: 20 }),
    });
    const runInspect = async (point: Target, origin: Back = "find") => {
      const { lon, lat } = point;
      searchAbort.current?.abort(); setBusy(false); setSearchMessage("");
      stakeAbort.current?.abort(); setSurveyOpen(false); setFootprint(null);
      setBack(origin); setPanel("site"); setFolded(false); setExpanded(false); setNotice("");
      setAiLoading(false); setKeyBoxOpen(false); setBendsStatus(""); setDigSpots([]);
      // Cancel the previous tap's lookups and ignore any of its late answers.
      inspectAbort.current?.abort();
      const controller = new AbortController();
      inspectAbort.current = controller;
      const seq = ++inspectSeq.current;
      const isCurrent = () => seq === inspectSeq.current;
      stakeSeq.current++;
      window.clearTimeout(stakeTimer.current);

      setClickedLocation(point); setSelectedSerial(point.historical?.serial || "");
      setCopiedDossier(false);
      setAiReport("");
      setStakeCorners([]); setStakeCenter(null); setStakeChecks(null); setStakeAngle(0);
      setStakeSnap(null); setSurveyUnit(null); setSurveyStatus("idle");

      vectors.current.getFeatures().filter(f => f.get("kind") !== "me").forEach(f => vectors.current.removeFeature(f));
      const tapPin = new Feature(new Point(fromLonLat([lon, lat])));
      tapPin.set("kind", "tap");
      vectors.current.addFeature(tapPin);

      setParcel(null); setActiveClaimsList([]); setLapsedClaimsList([]); setLandCheck(null);
      clearCabinSelection();
      setPlaceResults([]); setArchived(null); setHistoryError(false);
      setParcelMessage("Checking BLM claims and land ownership…");
      setMinerals(null); setMineralsError(""); setMineralsLoading(true);
      void loadMinerals(lon, lat, controller.signal, isCurrent);
      void historyAt(point, controller.signal).then(blocks => {
        if (isCurrent()) setArchived(Array.from(new globalThis.Map(blocks.map(b => [b.record.serial, b.record])).values()));
      }).catch(() => { if (isCurrent()) setHistoryError(true); });

      const { check, parcel: parcelAttrs, publicOwner, active, closed } = await checkLandSmart(lon, lat, controller.signal);
      if (!isCurrent()) return;
      const activeList = active.map(normClaim);
      setActiveClaimsList(activeList);
      setLapsedClaimsList(closed.map(normClaim));
      setParcel(parcelAttrs
        ? (parcelAttrs as Parcel)
        : { OwnerName: publicOwner || undefined, PropType: publicOwner ? "Public land (no county parcel record)" : "No county parcel record found" });
      setLandCheck(check);
      const checkedAt = new Date(check.checkedAt).toLocaleTimeString();
      setParcelMessage(check.failed.length ? `Some records couldn't be checked · ${checkedAt}` : `BLM + Montana cadastral records · checked ${checkedAt}`);
    };
    inspectRef.current = runInspect;

    const selectCabin = (cabin: Cabin) => {
      setPanel("cabin"); setSelectedCabin(cabin); setPlaceResults([]); setSearchMessage(""); setFolded(false);
      selectedCabinId.current = cabin.id;
      cabinSource.current.getFeatures().forEach(f => f.set("selected", (f.get("cabin") as Cabin).id === cabin.id));
      cabinSource.current.changed();
      const view = instance.getView();
      view.animate({ center: fromLonLat([cabin.lon, cabin.lat]), zoom: Math.max(view.getZoom() ?? 0, 11), duration: 600 });
    };
    selectCabinRef.current = selectCabin;
    const iconLayers: BaseLayer[] = [pins, cabinLayer, activeClaimIcons, closedClaimIcons];
    const iconHit = { layerFilter: (l: BaseLayer) => iconLayers.includes(l) };
    instance.on("pointermove", e => {
      if (e.dragging) return;
      const el = instance.getTargetElement();
      if (el) el.style.cursor = instance.hasFeatureAtPixel(e.pixel, { ...iconHit, hitTolerance: 6 }) ? "pointer" : "";
    });
    instance.on("singleclick", async e => {
      const hit = instance.forEachFeatureAtPixel(e.pixel, f => f, { ...iconHit, hitTolerance: 10 });
      const result = hit?.get("result") as { row: Sample; origin: Back } | undefined;
      if (result) {
        const { row, origin } = result;
        instance.getView().animate({ center: fromLonLat([row.lon, row.lat]), zoom: 15, duration: 420 });
        void runInspect(row, origin); return;
      }
      const hitCabin = hit?.get("cabin") as Cabin | undefined;
      if (hitCabin) { selectCabin(hitCabin); return; }
      const members = hit?.get("features") as Feature[] | undefined;
      if (members?.length) {
        // A claim icon or a count. Spread-out counts zoom in; a single claim, or claims BLM
        // mapped to the same survey square, get the full land check at the claim.
        const points = members.map(m => (m.getGeometry() as Point).getCoordinates());
        const spread = boundingExtent(points);
        const view = instance.getView();
        if (members.length > 1 && Math.max(getWidth(spread), getHeight(spread)) > 5 && (view.getZoom() ?? 0) < 16) {
          view.fit(spread, { padding: [120, 80, 200, 80], maxZoom: 16, duration: 500 });
          return;
        }
        const nearest = members.reduce((best, m) => {
          const [x, y] = (m.getGeometry() as Point).getCoordinates();
          const d = (x - e.coordinate[0]) ** 2 + (y - e.coordinate[1]) ** 2;
          return d < best.d ? { m, d } : best;
        }, { m: members[0], d: Infinity }).m;
        const marker = nearest.get("marker") as ClaimMarker;
        clearCabinSelection();
        await runInspect({ lon: marker.lon, lat: marker.lat, name: marker.name, mappedActive: marker.status === "active" || !!marker.covered,
          historical: marker.status === "closed" ? { lon: marker.lon, lat: marker.lat, serial: marker.id, name: marker.name, product: marker.type } : undefined });
        return;
      }
      clearCabinSelection();
      const [lon, lat] = toLonLat(e.coordinate);
      if (!clipToMontana([lon - 0.000001, lat - 0.000001, lon + 0.000001, lat + 0.000001])) {
        setNotice("This land check covers Montana. Select a point in Montana."); setFolded(false); return;
      }
      await runInspect({ lon, lat, name: "Map point" });
    });
    map.current = instance;

    // Load claim icons for the view after each pan/zoom (debounced; a newer move cancels an older load).
    // Zoomed out, the whole state's closed claims load once; zoomed in, this view (plus a margin) loads
    // with active claims too, so each closed claim can be checked for an active claim on it.
    let iconTimer: number | undefined;
    let iconAbort: AbortController | null = null;
    let loaded: { bbox: BBox; want: string } | null = null;
    /** What zoomed-in checks found per closed claim, so zoomed-out icons keep the answer. */
    const knownCover = new globalThis.Map<string, boolean>();
    const loadIcons = () => {
      window.clearTimeout(iconTimer);
      iconTimer = window.setTimeout(async () => {
        const zoom = instance.getView().getZoom() ?? 0;
        const zoomedIn = zoom >= MARKER_MIN_ZOOM;
        const want = { active: claimIconsWanted.current.claims, closed: claimIconsWanted.current.closedClaims };
        const view = clipToMontana(transformExtent(instance.getView().calculateExtent(instance.getSize()), "EPSG:3857", "EPSG:4326") as BBox);
        if (!view || (!want.closed && !(want.active && zoomedIn)) || !navigator.onLine) {
          iconAbort?.abort(); setClaimIconNote(""); return;
        }
        const wantKey = `${want.active && zoomedIn}/${want.closed}`;
        // Skip when the last load already covers this view.
        if (loaded && loaded.want === wantKey && view[0] >= loaded.bbox[0] && view[1] >= loaded.bbox[1] && view[2] <= loaded.bbox[2] && view[3] <= loaded.bbox[3]) return;
        const padX = (view[2] - view[0]) * 0.25, padY = (view[3] - view[1]) * 0.25;
        const bbox = zoomedIn ? clipToMontana([view[0] - padX, view[1] - padY, view[2] + padX, view[3] + padY]) ?? view : MONTANA_BBOX;
        iconAbort?.abort();
        const controller = new AbortController();
        iconAbort = controller;
        const r = await loadClaimMarkers(bbox, zoom, want, controller.signal);
        if (controller.signal.aborted) return;
        if (r.coverChecked) r.closed.forEach(m => knownCover.set(m.id, m.covered === true));
        const closed = r.closed.map(m => (m.covered === null && knownCover.has(m.id) ? { ...m, covered: knownCover.get(m.id) ?? null } : m));
        const toFeature = (m: ClaimMarker) => {
          const f = new Feature(new Point(fromLonLat([m.lon, m.lat])));
          f.set("marker", m.status === "closed" ? { ...m, recent: recentClosedIds.current.has(m.id) } : m);
          return f;
        };
        // Replace a layer's icons only when its lookup worked, so a failed load never wipes icons to "none".
        if (!r.failed.includes("active")) { activeClaimSource.current.clear(); activeClaimSource.current.addFeatures(r.active.map(toFeature)); }
        if (!r.failed.includes("closed")) { closedClaimSource.current.clear(); closedClaimSource.current.addFeatures(closed.map(toFeature)); }
        // Retry on the next move after a failure, or when the view held more claims than one load returns.
        loaded = r.failed.length || r.truncated ? null : { bbox, want: wantKey };
        setClaimIconNote(markerNote(r));
      }, 300);
    };
    instance.on("moveend", loadIcons);
    refreshClaimIcons.current = loadIcons;
    // Ring claims the nightly watch saw close recently. Only a highlight: if the list can't load, icons show as usual.
    void loadClaimChanges().then(changes => {
      setClaimChanges(changes);
      recentClosedIds.current = recentClosureIds(changes);
      closedClaimSource.current.getFeatures().forEach(f => {
        const m = f.get("marker") as ClaimMarker;
        f.set("marker", { ...m, recent: recentClosedIds.current.has(m.id) });
      });
      closedClaimSource.current.changed();
    }).catch(() => setClaimChanges("error"));
    void (async () => {
      try {
        const config = await (await fetch("/api/google/config")).json() as { enabled?: boolean; key?: string };
        if (!config.enabled || !config.key) return;
        const key = config.key;
        const satelliteSession = await createGoogleTileSession(key);
        const googleSatellite = new TileLayer({
          source: new XYZ({
            url: `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${satelliteSession}&key=${key}`,
            crossOrigin: "anonymous",
            maxZoom: 22,
            attributions: "Google Maps",
          }),
          visible: false,
        });
        baseLayers.current = { ...baseLayers.current, google: googleSatellite };
        instance.getLayers().insertAt(3, googleSatellite);
        // Map Tiles API policy: show the copyright string the viewport endpoint returns for this view.
        const updateCopyright = async () => {
          if (!googleSatellite.getVisible()) return;
          const [west, south, east, north] = transformExtent(instance.getView().calculateExtent(instance.getSize()), "EPSG:3857", "EPSG:4326");
          const params = new URLSearchParams({
            session: satelliteSession, key,
            zoom: String(Math.round(instance.getView().getZoom() ?? 0)),
            north: String(Math.min(north, 89.9)), south: String(Math.max(south, -89.9)), east: String(east), west: String(west),
          });
          const res = await fetch(`https://tile.googleapis.com/tile/v1/viewport?${params}`);
          if (!res.ok) return;
          const data = await res.json() as { copyright?: string };
          googleSatellite.getSource()?.setAttributions(data.copyright ? `Google Maps · ${data.copyright}` : "Google Maps");
        };
        googleCopyright.current = () => { void updateCopyright().catch(() => undefined); };
        instance.on("moveend", googleCopyright.current);
        googleCopyright.current();
        setGoogleMaps(true);
      } catch {
        setGoogleMaps(false);
      }
    })();
    return () => { searchAbort.current?.abort(); stakeAbort.current?.abort(); inspectAbort.current?.abort(); iconAbort?.abort(); window.clearTimeout(iconTimer); window.clearTimeout(stakeTimer.current); instance.setTarget(undefined); map.current = null; };
  }, []);

  useEffect(() => {
    baseLayers.current.usgsImagery?.setVisible(base === "usgs");
    baseLayers.current.naip?.setVisible(base === "usgs");
    baseLayers.current.topo?.setVisible(base === "topo");
    baseLayers.current.google?.setVisible(base === "google");
    googleCopyright.current?.();
  }, [base, googleMaps]);

  // Offline support: register the service worker (caches the app and saved USGS tiles) and track connectivity.
  useEffect(() => {
    if ("serviceWorker" in navigator) void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    const update = () => setIsOffline(!navigator.onLine);
    const timer = window.setTimeout(update, 0);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  // While offline, draw the saved claims and closures from every saved area.
  useEffect(() => {
    const source = offlineSource.current;
    source.clear();
    if (!isOffline) return;
    let cancelled = false;
    void loadAllAreas().then(areas => {
      if (cancelled) return;
      const add = (rings: number[][][], kind: string) => {
        const feature = new Feature(new Polygon(rings.map(ring => ring.map(([x, y]) => fromLonLat([x, y])))));
        feature.set("kind", kind);
        source.addFeature(feature);
      };
      for (const area of areas) {
        area.layers.active.forEach(f => add(f.g, "offlineClaim"));
        area.layers.wilderness.forEach(f => add(f.g, "offlineClosure"));
        area.layers.withdrawals.filter(f => /\bLOCATABLE\b|\bALL\b/i.test(String(f.a.SEG_MIN ?? ""))).forEach(f => add(f.g, "offlineClosure"));
      }
    });
    return () => { cancelled = true; };
  }, [isOffline]);

  /** The current map view as [minLon, minLat, maxLon, maxLat]. */
  function viewBBox(): BBox | null {
    if (!map.current) return null;
    const [minLon, minLat, maxLon, maxLat] = transformExtent(map.current.getView().calculateExtent(map.current.getSize()), "EPSG:3857", "EPSG:4326");
    return [minLon, minLat, maxLon, maxLat];
  }

  
  const scanPanel = panel === "area" || panel === "producers";
  const displayRows = scan.rows;
  useEffect(() => {
    scanSource.current.clear();
    if (!scanPanel) return;
    scanSource.current.addFeatures(displayRows.map((row, i) => {
      const f = new Feature(new Point(fromLonLat([row.lon, row.lat])));
      f.set("result", { row, origin: panel }); f.set("number", i + 1);
      return f;
    }));
  }, [panel, scanPanel, displayRows]);

  useEffect(() => {
    drawer.current?.scrollTo(0, 0);
  }, [panel, selectedId, clickedLocation]);

  useEffect(() => {
    const survey = vectors.current.getFeatures().filter(f => f.get("kind") === "stakeBox");
    if (!surveyOpen) survey.forEach(f => vectors.current.removeFeature(f));
  }, [surveyOpen]);

  function toggle(key: LayerKey) {
    const next = { ...active, [key]: !active[key] };
    setActive(next);
    overlays.current[key]?.setVisible(next[key]);
    if (key === "claims" || key === "closedClaims" || key === "symbols") {
      for (const kind of ["claims", "closedClaims"] as const) {
        const on = next.symbols && next[kind];
        claimIconLayers.current[kind]?.setVisible(on);
        claimIconsWanted.current[kind] = on;
      }
      refreshClaimIcons.current?.();
    }
  }

  function locate() {
    if (!map.current) return;
    setNotice("Finding your position…");
    const geo = new Geolocation({ tracking: true, trackingOptions: { enableHighAccuracy: true, timeout: 12000 }, projection: map.current.getView().getProjection() });
    geo.once("change:position", () => {
      const pos = geo.getPosition();
      geo.setTracking(false); setNotice("");
      if (!pos || !map.current) return;
      vectors.current.getFeatures().filter(f => f.get("kind") === "me").forEach(f => vectors.current.removeFeature(f));
      const me = new Feature(new Point(pos)); me.set("kind", "me"); vectors.current.addFeature(me);
      map.current.getView().animate({ center: pos, zoom: 15.5, duration: 550 });
    });
    geo.once("error", () => { geo.setTracking(false); setNotice("Location unavailable. Allow location access or search by coordinates."); });
  }

  function open(next: Panel, id = "") {
    searchAbort.current?.abort(); setBusy(false);
    if (next === "layers" || next === "tools") {
      if (panel !== "layers" && panel !== "tools") returnPanel.current = panel;
      if (panel === next) next = returnPanel.current;
    }
    if (panel === "site" && (next === "producers" || next === "area") && scan.data) {
      const view = map.current?.getView();
      view?.cancelAnimations();
      view?.fit(transformExtent(scan.data.box, "EPSG:4326", "EPSG:3857"), { duration: 350 });
    }
    if (!["layers", "tools", "site", "cabin"].includes(next)) {
      if (next !== "area" && next !== "producers") scan.stop();
      inspectAbort.current?.abort(); inspectSeq.current++; stakeSeq.current++; stakeAbort.current?.abort();
      window.clearTimeout(stakeTimer.current);
      vectors.current.getFeatures().filter(f => f.get("kind") !== "me").forEach(f => vectors.current.removeFeature(f));
      clearCabinSelection(); setSurveyOpen(false); setClickedLocation(null);
      if (next === "saved" || next === "sale") setSelectedId(id);
    }
    setPanel(next); setFolded(false); setExpanded(false); setNotice("");
    setPlaceResults([]); setSearchMessage("");
  }

  function fly(p: Target, origin: Back = "find", zoom = 15) {
    scan.stop();
    map.current?.getView().animate({ center: fromLonLat([p.lon, p.lat]), zoom, duration: 480 });
    inspectRef.current?.(p, origin);
  }
  function start(mode: ScanMode) {
    const box = viewBBox();
    open(mode);
    void scan.start(box, mode);
  }

  async function search(e: FormEvent) {
    e.preventDefault();
    const term = query.trim();
    if (!term || !map.current) return;
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setSearchMessage(""); setPlaceResults([]);
    const coordsMatch = term.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
    if (coordsMatch) {
      const lat = Number(coordsMatch[1]); const lon = Number(coordsMatch[2]);
      if (lat >= 44.36 && lat <= 49 && lon >= -116.05 && lon <= -104.04) fly({ lon, lat, name: "Map point" });
      else setSearchMessage("Enter Montana coordinates in latitude, longitude order.");
      return;
    }
    const local: Place[] = HOTSPOTS.filter(h => h.label.toLowerCase().includes(term.toLowerCase())).map(h =>
      ({ ...h, id: h.label, name: h.label, address: h.note, category: "Starting point" }));
    if (active.cabins) local.push(...searchCabins(CABINS, term, 5).map(c => ({
      id: "cabin-" + c.id, name: c.name, address: cabinSubtitle(c), lat: c.lat, lon: c.lon, category: "Rental", cabinId: c.id,
    })));
    setBusy(true);
    const params = new URLSearchParams({ q: term, format: "jsonv2", limit: "6", countrycodes: "us", viewbox: "-116.05,49.0,-104.04,44.36", bounded: "1" });
    const timer = window.setTimeout(() => controller.abort("timeout"), 12000);
    try {
      const res = await fetch("https://nominatim.openstreetmap.org/search?" + params, { signal: controller.signal });
      if (!res.ok) throw new Error();
      const data = await res.json() as Array<{ place_id: string; name?: string; display_name: string; lat: string; lon: string; type?: string }>;
      if (controller.signal.aborted) return;
      const results = [...local, ...data.map(r => ({
        id: String(r.place_id), name: r.name || r.display_name.split(",")[0], address: r.display_name,
        lat: Number(r.lat), lon: Number(r.lon), category: r.type || "Place",
      }))];
      setPlaceResults(results);
      if (!results.length) setSearchMessage("No match. Try a town, creek or latitude, longitude.");
    } catch {
      if (!controller.signal.aborted || controller.signal.reason === "timeout") {
        setPlaceResults(local); setSearchMessage("Place search unavailable. Try coordinates or a starting point.");
      }
    } finally { window.clearTimeout(timer); if (controller === searchAbort.current) setBusy(false); }
  }

  function choosePlace(place: Place) {
    if (place.cabinId != null) {
      const cabin = CABINS.find(c => c.id === place.cabinId);
      if (cabin) { selectCabinRef.current?.(cabin); return; }
    }
    fly({ name: place.name, lon: place.lon, lat: place.lat }, "find", ["city", "town", "village"].includes(place.category) ? 12 : 15);
  }

  const point = clickedLocation;
  const existing = point && book.items.find(p => p.id === positionId(point.lon, point.lat));
  const history = archived ?? point?.overlaps ?? (point?.historical ? [point.historical] : []);
  const missingCase = archived && point?.historical && !archived.some(c => c.serial === point.historical?.serial);
  const byName = point?.producer ? history.filter(c => namesMatch(point.producer!.name, c.name)) : [];
  const oldCase = history.find(c => c.serial === selectedSerial) ??
    (byName.length === 1 ? byName[0] : history.length === 1 ? history[0] : undefined);
  const sameName = Boolean(oldCase && point?.producer && namesMatch(point.producer.name, oldCase.name));
  const sample: Sample | null = point ? {
    name: point.name, lon: point.lon, lat: point.lat, producer: point.producer,
    historical: oldCase, sameName, overlaps: history, mappedActive: point.mappedActive, check: landCheck ?? undefined,
  } : null;
  const waitingHistory = Boolean(point?.producer || point?.historical) && !archived && !historyError;
  const result = sample && landCheck ? findingFor(sample) : null;
  const verdict = result?.level === "lead" && (missingCase || waitingHistory || (historyError && point?.historical))
    ? { level: "review", title: waitingHistory ? "Checking history…" : "Verify case history", reason: "Confirm the closed record and current status in MLRS before proceeding." }
    : result;
  function savePoint() {
    if (!point || !sample || !verdict || !landCheck) return;
    const id = positionId(point.lon, point.lat);
    const label = point.name === "Map point" ? oldCase?.name || (parcel?.CountyName ? parcel.CountyName + " · " : "") + coords(point) : point.name;
    const item: Prospect = { id, label, type: "map point", lon: point.lon, lat: point.lat, ...existing,
      lastCheck: landCheck.offlineSavedAt || landCheck.checkedAt, result: verdict.title,
      source: { name: label, lon: point.lon, lat: point.lat, producer: point.producer ?? existing?.source?.producer, related: point.related ?? existing?.source?.related,
        historical: oldCase ?? existing?.source?.historical, sameName, overlaps: history } };
    if (book.update(item)) open("saved", id);
  }
  function copyResearch() {
    if (!sample) return;
    const report = researchNotes(sample, parcel?.CountyName, parcel?.LegalDescriptionShort,
      [...activeClaimsList, ...lapsedClaimsList].map(c => [c.CSE_DISP, c.CSE_NAME, c.CSE_NR].join(" · ")),
      minerals?.records.map(m => m.name + " · " + m.distanceMiles + " mi · " + m.status + " · " + m.url).join("\n"));
    if (!navigator.clipboard) { download("research-notes.txt", report); return; }
    const seq = inspectSeq.current;
    void navigator.clipboard.writeText(report).then(() => {
      if (seq !== inspectSeq.current) return;
      setCopiedDossier(true); window.setTimeout(() => setCopiedDossier(false), 2400);
    }).catch(() => download("research-notes.txt", report));
  }
  const closing = panel === "site" ? back : panel === "tools" || panel === "layers" ? returnPanel.current : "find";
  const mapErrors = mapIssues.filter(v => v === "Topo" ? base === "topo" : v === "Active records" ? active.claims : v === "Closed records" ? active.closedClaims : active.public);
  const mainTab = panel === "saved" || panel === "sale" ? panel : "find";
  const mobileFull = expanded || panel === "sale" || panel === "saved";
  const mapAlert = notice || (isOffline ? "Offline · Saved records only" : mapErrors.length ? "Layer unavailable · " + mapErrors.join(", ") : active.symbols ? claimIconNote : "");
  const zoom = (by: number) => map.current?.getView().adjustZoom(by);
  const isBusy = !landCheck;
  const hasIssue = Boolean(landCheck?.failed.length || landCheck?.offlineSavedAt || historyError);
  return <main className={"shell" + (folded ? " folded" : mobileFull ? " full-sheet" : "")}>
    <header>
      <Wordmark/>
      <nav aria-label="Primary">{(["find", "saved", "sale"] as const).map(tab =>
        <button key={tab} aria-current={mainTab === tab ? "page" : undefined} onClick={() => open(tab, tab === "sale" ? selectedId : "")}>
          <Icon name={tab}/>{tab === "find" ? "Find land" : titles[tab]}
        </button>)}</nav>
      <div className="extras">{(["layers", "tools"] as const).map(tab =>
        <button key={tab} aria-label={tab === "layers" ? "Layers" : "Tools"} aria-pressed={panel === tab} onClick={() => open(tab)}>
          <Icon name={tab}/><span>{tab === "layers" ? "Layers" : "Tools"}</span>
        </button>)}</div>
    </header>
    <section className="map-frame" aria-label="Montana claim research map">
      <div ref={target} className="map" tabIndex={0} aria-label="Pan and zoom the map, or use search to check a location" />
      <style>{".ol-active-claims canvas{filter:url(#active-tint)!important}.ol-lapsed-claims canvas{filter:url(#closed-tint)!important}"}</style>
      <svg width="0" height="0" aria-hidden="true" className="filters"><defs>
        <filter id="active-tint" colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 .85  0 0 0 0 .20  0 0 0 0 .29  0 0 0 1 0"/></filter>
        <filter id="closed-tint" colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values="0 0 0 0 .02  0 0 0 0 .61  0 0 0 0 .88  0 0 0 1 0"/></filter>
      </defs></svg>
      {mapAlert && <div className="map-notice" role="status">{mapAlert}</div>}
      <div className="controls"><div>
        <button aria-label="Zoom in" onClick={() => zoom(1)}><Icon name="plus"/></button>
        <button aria-label="Zoom out" onClick={() => zoom(-1)}><Icon name="minus"/></button>
      </div><button aria-label="My location" onClick={locate}><Icon name="locate"/></button></div>
      {(active.claims || active.public || active.closedClaims) && <button className="map-key" aria-label="Map key and layers" onClick={() => open("layers")}>
        {active.claims && <span><i className="pink"/>Active records</span>}
        {active.closedClaims && <span><i className="blue"/>Closed records</span>}
        {active.public && <><span><i className="gold"/>BLM</span><span><i className="green"/>National forest</span></>}
      </button>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {base === "google" && <img className="google-logo" src="https://www.gstatic.com/images/branding/productlogos/maps_2025/v1/192px.svg" alt="Google Maps"/>}
    </section>
    <div className="rail">
      <button className="grip" aria-label={folded ? "Show panel" : mobileFull ? "Show map" : "Expand panel"} onClick={() => {
        if (folded) setFolded(false);
        else if (panel === "saved" || panel === "sale") setFolded(true);
        else setExpanded(!expanded);
      }} onTouchStart={e => { touch.current = e.touches[0].clientY; }} onTouchEnd={e => {
        const dy = e.changedTouches[0].clientY - (touch.current ?? e.changedTouches[0].clientY);
        if (dy > 24) { if (expanded) setExpanded(false); else setFolded(true); }
        if (dy < -24) { setExpanded(!folded); setFolded(false); }
        touch.current = null;
      }}><span/>{folded && titles[panel]}</button>
      <aside ref={drawer} aria-label={titles[panel]}>
        <div className="heading">
          <h1>{titles[panel]}</h1>
          {panel !== "find" && <button className="close" aria-label="Close panel" onClick={() => open(closing, closing === "saved" ? selectedId : "")}><Icon name="close"/></button>}
          {panel === "find" && <button className="hide-panel" aria-label="Show full map" onClick={() => setFolded(true)}><Icon name="minus" size={18}/></button>}
        </div>
        {book.error && <p className="warn" role="alert">{book.error}</p>}
        {panel === "find" && <>
          <p className="intro">Find potential mining sites in Montana, check old claims and prepare your claim for sale.</p>
          <form className="search" onSubmit={search}>
            <Icon name="find"/><input type="search" aria-label="Place or coordinates" placeholder="Place or coordinates" value={query} onChange={e => setQuery(e.target.value)}/>
            <button disabled={busy} aria-label="Search" type="submit">{busy ? "…" : query.trim() ? "Go" : <Icon name="next" size={19}/>}</button>
          </form>
          {(searchMessage || placeResults.length > 0) && <div className="search-results">
            {searchMessage && <p role="status">{searchMessage}</p>}
            {placeResults.map(place => <button key={place.id} className="row" onClick={() => choosePlace(place)}><span><b>{place.name}</b><small>{place.address}</small></span><Icon name="next" size={17}/></button>)}
            <p className="fine">© OpenStreetMap contributors · Nominatim</p>
            <button className="text-link" onClick={() => { setPlaceResults([]); setSearchMessage(""); }}>Clear results</button>
          </div>}
          <button className="primary hero-action" onClick={() => start("area")}><Icon name="scan" size={28}/>Scan map area</button>
          <p className="hint">Or tap a point on the map to check it.</p>
          <div className="quick-links">
            <button className="row" onClick={() => start("producers")}><Icon name="pick" size={24}/><span>Past producers</span><Icon name="next" size={17}/></button>
            <button className="row" onClick={() => open("recent")}><Icon name="recent"/><span>Recent closures</span><Icon name="next" size={17}/></button>
            <button className="row" aria-label={alerts.newCount ? `Claim alerts, ${alerts.newCount} new` : undefined} onClick={() => open("alerts")}>
              <Icon name="bell"/><span>Claim alerts</span>{alerts.newCount > 0 && <i className="count-badge" aria-hidden="true">{alerts.newCount > 99 ? "99+" : alerts.newCount}</i>}<Icon name="next" size={17}/>
            </button>
            <button className="row" onClick={() => open("saved")}><Icon name="saved"/><span>Saved prospects</span><Icon name="next" size={17}/></button>
          </div>
          <h2>Starting points</h2>
          {HOTSPOTS.map((spot, i) => <button key={spot.label} title={spot.note} className="row spot" onClick={() => fly({ ...spot, name: spot.label }, "find", spot.zoom)}>
            <Icon name="pin"/><span><b>{spot.label.split(" (")[0]}</b><small>{["Boulder Creek", "Near Virginia City", "Near Elliston", "Near Hauser Lake"][i]}</small></span><Icon name="next" size={17}/>
          </button>)}
          <p className="fine footer-note">Closed records are leads only. Verify mineral rights and land status before staking.</p>
          <svg className="contours" viewBox="0 0 400 88" fill="none" aria-hidden="true">
            {Array.from({ length: 11 }, (_, i) => <path key={i} transform={"translate(0 " + i * 7 + ")"} d="M-7 47C30 49 29 19 65 24S114 -7 150 34 200 51 230 42 283 42 306 19 339 27 374 7 407 17 422 10"/>)}
          </svg>
        </>}
        {scanPanel && <ScanResults scan={scan} repeat={() => start(panel)} onPick={row => fly(row, panel)}/>}
        {panel === "recent" && <RecentClosures onGoTo={e => fly({ name: e.name, lon: e.lon, lat: e.lat, mappedActive: e.covered || e.reversed,
          historical: e.reversed ? undefined : { name: e.name, serial: e.id, product: e.type, lon: e.lon, lat: e.lat } }, "recent")}/>}
        {/* A new or reversed-closure claim is an active record; only a closure gets the archive cross-check. */}
        {panel === "alerts" && <ClaimAlerts alerts={alerts} getViewBBox={viewBBox}
          onGoTo={bbox => map.current?.getView().fit(transformExtent(bbox, "EPSG:4326", "EPSG:3857"), { duration: 500, padding: [30, 30, 30, 30] })}
          onOpenChange={c => fly({ name: c.name, lon: c.lon, lat: c.lat, mappedActive: c.kind !== "closed" || !!c.covered,
            historical: c.kind === "closed" ? { name: c.name, serial: c.id, product: c.type, lon: c.lon, lat: c.lat } : undefined }, "alerts")}/>}
        {(panel === "saved" || panel === "sale") && <ProspectBook book={book} sale={panel === "sale"} selectedId={selectedId} select={setSelectedId}
          prepare={id => open("sale", id)} find={() => open("find")} inspect={p => fly(p.source ?? { lon: p.lon, lat: p.lat, name: p.label }, "saved")}/>}

        {panel === "layers" && <div className="stack">
          <div className="segments">
            <button aria-pressed={base === "topo"} onClick={() => setBase("topo")}>Topo</button>
            <button aria-pressed={base === "usgs"} onClick={() => setBase("usgs")}>Satellite</button>
            {googleMaps && <button aria-pressed={base === "google"} onClick={() => setBase("google")}>Google</button>}
          </div>
          <p className="fine">Layers affect display only. Every land check still looks for current cases, ownership and restrictions.</p>
          <div>{(Object.keys(defaultLayers) as LayerKey[]).map(key => <div key={key}>
            {key === "roads" && <h3>Field reference</h3>}
            <button className="row switch-row" role="switch" aria-checked={active[key]} onClick={() => toggle(key)}>
              <span><b>{layerNames[key][0]}</b><small>{layerNames[key][1]}</small></span>
              <i className="switch"/>
            </button>
          </div>)}</div>
          {active.symbols && <p>Active symbols appear from zoom 11. Blue squares show a closed case, gray indicates overlap, outlines indicate an incomplete check. Yellow rings mark recent closures.</p>}
          <p className="fine">BLM blocks approximate claim locations. Use the recorded location certificate to confirm boundaries.</p>
        </div>}
        {panel === "tools" && <div className="stack">
          <button className="secondary" onClick={() => { open("find"); locate(); }}><Icon name="locate"/>My location</button>
          <button className="secondary" onClick={() => { open("find"); map.current?.getView().animate({ center: fromLonLat([-112.109, 46.642]), zoom: 11.75, duration: 500 }); }}>Return to Helena</button>
          {point && <button className="secondary" onClick={() => openDirections(point.lat, point.lon)}>Directions to selected point</button>}
          <OfflineAreas getViewBBox={viewBBox} onGoTo={bbox => {
            open("find"); map.current?.getView().fit(transformExtent(bbox, "EPSG:4326", "EPSG:3857"), { duration: 500, padding: [30, 30, 30, 30] });
          }}/>
          <details><summary>Data sources &amp; limits</summary>
            <p>USGS topography, imagery, hydrography and MRDS mineral reports. Montana State Library cadastral and NAIP imagery. BLM MLRS cases, cadastral survey units and withdrawals. USFS wilderness and motor routes.</p>
            <p>Historical mine locations and claim blocks are approximate. Some cases have no mapped geometry. Recent filings, temporary closures and access restrictions may be missing.</p>
            <a href={ARCHIVE} target="_blank" rel="noreferrer">BLM closed case layer</a>
          </details>
          <ReferenceLinks/>
        </div>}
        {panel === "cabin" && selectedCabin && <div className="stack">
          <h2>{selectedCabin.name}</h2><p>{KIND_LABEL[selectedCabin.kind]} · {cabinSubtitle(selectedCabin)}</p>
          {selectedCabin.status && <p>{selectedCabin.status}</p>}
          {selectedCabin.bookUrl ? <a href={selectedCabin.bookUrl} target="_blank" rel="noreferrer">Reserve on Recreation.gov</a> :
            <p>{selectedCabin.note} <a href={"tel:" + RESERVATION_PHONE.replace(/\D/g, "")}>{RESERVATION_PHONE}</a></p>}
          <button className="secondary" onClick={() => openDirections(selectedCabin.lat, selectedCabin.lon)}>Directions</button>
          <button className="secondary" onClick={() => {
            const { lon, lat, name } = selectedCabin; const id = positionId(lon, lat);
            if (book.items.some(p => p.id === id) || book.update({ lon, lat, id, type: "place", label: name })) open("saved", id);
          }}>Save place</button>
        </div>}
        {panel === "site" && point && <div className="stack" key={positionId(point.lon, point.lat)}>
          {back !== "find" && <button className="text-link" onClick={() => open(back, selectedId)}><Icon name="back" size={17}/>{titles[back]}</button>}
          <div><h2>{point.name}</h2><p className="coordinates">{coords(point)} {parcel?.CountyName && " · " + parcel.CountyName}</p></div>
          {verdict && landCheck ? <>
            <section className={"verdict " + verdict.level} role="status">
              <h2>{verdict.title}</h2><p>{verdict.reason}</p>
              {landCheck.offlineSavedAt && <p>Offline copy · {landCheck.offlineSavedAt.slice(0, 10)}</p>}
              <small>{parcelMessage}</small>
            </section>
            <div className="actions">
              <button className="primary" disabled={!book.ready || waitingHistory} onClick={savePoint}><Icon name="saved"/>{existing ? "Update prospect" : "Save prospect"}</button>
              <button className="secondary" onClick={() => fly(point, back, map.current?.getView().getZoom() ?? 15)}>{hasIssue ? "Retry" : "Recheck"}</button>
            </div>
          </> : <p className="pending" role="status">{parcelMessage}</p>}
          {point.producer && <section className="evidence">
            <h3>Past production</h3>
            <p>{point.producer.name}{point.producer.codes && " · " + mineralNames(point.producer.codes)}</p>
            <a href={mrdsLink(point.producer.id)} target="_blank" rel="noreferrer">USGS past producer · {point.producer.id}</a>
            <p><a href={usgsRecord(point.producer.id)} target="_blank" rel="noreferrer">View USGS database entry</a></p>
            {history.length > 0 && <p>{history.length} closed {history.length === 1 ? "record shares" : "records share"} this mapped block. Check the original production report against the location certificate.</p>}
            {sameName && <p>Mine and claim names match.</p>}
            {point.related?.map(q => <button className="row" key={q.id} onClick={() => fly({
              name: q.name, lon: q.lon, lat: q.lat, producer: q,
              related: [point.producer!, ...point.related!.filter(r => r.id !== q.id)],
            }, back)}><span>Check another USGS point<small>{q.id} · {coords(q)}</small></span><Icon name="next" size={16}/></button>)}
          </section>}
          {waitingHistory && <p className="pending">Cross-checking closed records…</p>}
          {missingCase && <p className="warn">The archive did not confirm {point.historical?.serial} at this exact point. Check MLRS for the latest case status.</p>}
          {history.length > 1 && <label>Closed claim to research
            <select value={oldCase?.serial || ""} onChange={e => setSelectedSerial(e.target.value)}>
              <option value="" disabled>Select a historical record</option>
              {history.map(c => <option key={c.serial} value={c.serial}>{c.name} · {c.serial}</option>)}
            </select>
          </label>}
          {history.length === 1 && oldCase && <p>Closed record · {oldCase.name} · {oldCase.serial}</p>}
          {historyError && <p className="warn">Historical lookup unavailable. Recheck archived cases in MLRS.</p>}
          {landCheck && <>
            <dl className="facts">
              <div><dt>Surface</dt><dd>{landCheck.ownerName}</dd></div>
              <div><dt>Active records · 25 m</dt><dd>{landCheck.activeClaims ?? "Unknown"}</dd></div>
              <div><dt>Mapped closures</dt><dd>{landCheck.closures?.length ?? "Unknown"}</dd></div>
              <div><dt>Restrictions to verify</dt><dd>{landCheck.cautions.length || (landCheck.closures ? "0" : "Unknown")}</dd></div>
            </dl>
            {landCheck.cautions.map(c => <p key={c} className="warn">{c}</p>)}
            {landCheck.closures?.map(c => <p key={c} className="danger">{c}</p>)}
            {landCheck.failed.length > 0 && <p className="fine warn">Missing · {landCheck.failed.join(", ")}</p>}
            {activeClaimsList.length > 0 && <details open><summary>Active and pending records ({activeClaimsList.length})</summary>
              {activeClaimsList.map((c,i) => <div className="record" key={i}><b>{c.CSE_NAME}</b><small>{c.CSE_NR} · {c.CSE_DISP} · {c.BLM_PROD}{c.RCRD_ACRS ? " · " + c.RCRD_ACRS + " ac" : ""}</small></div>)}
            </details>}
            <details><summary>Closed claim history {archived && "(" + history.length + ")"}</summary>
              {!archived && !historyError && <p>Checking the BLM archive…</p>}
              {history.map((c,i) => <div className="record" key={i}><b>{c.name}</b><small>{c.serial} · {c.product}{c.year && " · located " + c.year}</small>{c.flag && <p className="warn">{c.flag}</p>}</div>)}
              {lapsedClaimsList.filter(c => !history.some(h => h.serial === c.CSE_NR)).map((c,i) => <div className="record" key={i}><b>{c.CSE_NAME}</b><small>{c.CSE_NR} · within 25 m</small></div>)}
              {archived && !history.length && !lapsedClaimsList.length && <p>No closed case in the returned records.</p>}
              <p className="fine">A closed case can overlap newer rights. Search older unmapped filings in <a href={MLRS} target="_blank" rel="noreferrer">MLRS</a> and county records.</p>
            </details>
            <p className="fine">BLM often maps whole survey blocks. New claims can take up to 90 days to reach BLM. Check mineral title, the official plat, county records and ground markers.</p>
            <button className="secondary" onClick={() => start("producers")}><Icon name="pick"/>Past producers in this view</button>
            <details><summary>Parcel &amp; access</summary>
              <p>{parcel?.OwnerName || "Owner not listed"}<br/>{parcel?.AddressLine1} {parcel?.CityStateZip}</p>
              <p>{parcel?.PropType} · {parcel?.GISAcres?.toFixed(2) || "Unknown"} acres</p>
              <p>{parcel?.PropAccess || "Access unverified"} · Parcel {parcel?.PARCELID || "unknown"}</p>
              <p>{parcel?.LegalDescriptionShort}</p>
              <button className="secondary" onClick={() => openDirections(point.lat, point.lon)}>Directions in Google Maps</button>
            </details>
          </>}
          <details><summary>Nearby mineral reports {minerals && "(" + minerals.records.length + ")"}</summary>
            {mineralsLoading && <p>Loading mineral reports…</p>}
            {mineralsError && <p>{mineralsError}</p>}
            {minerals && <><p>Up to eight nearby USGS reports within 10 miles. Nearby production alone cannot establish a discovery here.</p>
              {minerals.records.length === 0 && <p>No nearby reports returned.</p>}
              {minerals.records.map(r => <a className="record" key={r.id} href={r.url} target="_blank" rel="noreferrer"><b>{r.name}</b>
                <small>{r.distanceMiles} mi · {r.status} · {r.commodities.join(", ")}</small></a>)}</>}
            <button className="secondary" disabled={aiLoading} onClick={runAiGeologist}>{aiLoading ? "Checking upstream…" : "Check upstream gold evidence"}</button>
            <button className="text-link" onClick={() => setKeyBoxOpen(v => !v)}>Optional AI analysis</button>
            {keyBoxOpen && <label>Gemini key for this session<input type="password" autoComplete="off" value={geminiKey} onChange={e => setGeminiKey(e.target.value)}/></label>}
            {aiReport && <p className="report">{aiReport}</p>}
            <button className="secondary" onClick={() => {
              const seq = inspectSeq.current, signal = inspectAbort.current?.signal;
              if (signal) void findDigSpots(point.lon, point.lat, signal, () => seq === inspectSeq.current);
            }}>Find nearby stream bends</button>
            {bendsStatus && <p>{bendsStatus}</p>}
            {digSpots.map(p => <button key={coords(p)} className="row" onClick={() => fly(p, back, 17)}><span><b>{p.name} · {Math.round(p.turnDeg)}°</b>
              <small>Inside bend {p.insideSide} · {p.verdict?.short || "Checking"}</small></span><Icon name="next"/></button>)}
          </details>
          {!isBusy && <button className="secondary" onClick={copyResearch}><Icon name="copy"/>{copiedDossier ? "Research notes copied" : "Copy research notes"}</button>}
          <button className="secondary" disabled={isBusy} onClick={() => {
            if (surveyOpen) { setSurveyOpen(false); stakeSeq.current++; stakeAbort.current?.abort(); return; }
            setSurveyOpen(true); setExpanded(false);
            const center = stakeCenter ?? point;
            redrawStakeBox(center, stakeAngle, claimKind);
            map.current?.getView().animate({ center: fromLonLat([center.lon, center.lat]), zoom: 15.8, duration: 500 });
          }}><Icon name="box"/>{surveyOpen ? "Hide claim outline" : "Plan a claim outline"}</button>
          {surveyOpen && stakeCenter && <div className="stack planner">
            <h3>Draft outline</h3>
            <div className="segments">{(["placer", "lode"] as const).map(k => <button key={k} aria-pressed={claimKind === k} onClick={() => redrawStakeBox(stakeCenter, stakeAngle, k)}>{k === "placer" ? "Placer" : "Lode"}</button>)}</div>
            <p>{stakeSnap ? stakeSnap.description + " · " + stakeSnap.acres.toFixed(2) + " acres" : CLAIM_SHAPES[claimKind].label}</p>
            {stakeSnap && <button className="secondary" onClick={() => redrawStakeBox(stakeCenter, 0, "placer")}>Unsnap from survey grid</button>}
            {!stakeSnap && <>
              <label>Rotation · {stakeAngle}°<input type="range" min={0} max={180} step={1} value={stakeAngle} onChange={e => redrawStakeBox(stakeCenter, +e.target.value, claimKind)}/></label>
              <p>Move 100 feet</p>
              <div className="segments">{NUDGES.map(([label, x, y]) => <button key={label} onClick={() => redrawStakeBox(offsetByFeet(stakeCenter, x, y), stakeAngle, claimKind)}>{label}</button>)}</div>
              {claimKind === "placer" && (surveyStatus === "found" && surveyUnit ? <>
                <p>BLM survey unit · {surveyUnit.label}</p>
                {surveyUnit.kind === "aliquot" && surveyUnit.ring.length >= 4 && <><p>Snap to a half</p><div className="segments">
                  {(["N", "S", "E", "W"] as const).map(h => <button key={h} onClick={() => snapToHalf(h)}>{HALF_LABEL[h]}</button>)}
                </div></>}
              </> : <p>{surveyStatus === "loading" ? "Checking the BLM survey grid…" : "No verified survey unit. Confirm the official plat."}</p>)}
            </>}
            {stakeSnap && stakeSnap.acres > 20 && <p className="warn">This unit exceeds 20 acres. Review individual placer limits.</p>}
            <p className="fine">Approximate planning geometry. The outline checks mapped cases, withdrawals and wilderness. Surface ownership is sampled at five points.</p>
            {footprint === null ? <p>Checking the full outline…</p> : footprint.length ? footprint.map(m => <p className="warn" key={m}>{m}</p>) : <p>No conflict found in the three outline layers.</p>}
            {stakeChecks ? stakeChecks.map(p => <p key={p.label} className={p.verdict.staking === "likely" ? "fine" : "fine warn"}>{p.label} · {p.verdict.short.split(" — ")[0]}</p>) : <p>Checking center and corners…</p>}
            <details><summary>Draft coordinates</summary>{stakeCorners.map(([x,y], i) => <p key={i}>Corner {i + 1} · {y.toFixed(6)}, {x.toFixed(6)}</p>)}</details>
            <button className="primary" disabled={!stakeChecks || !footprint} onClick={copyStakePacket}>{stakeCopied ? "Copied" : "Copy staking checklist"}</button>
          </div>}
          <ReferenceLinks/>
        </div>}
      </aside>
    </div>
  </main>;
}

async function createGoogleTileSession(key: string) {
  const response = await fetch(`https://tile.googleapis.com/v1/createSession?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapType: "satellite", language: "en-US", region: "US" }),
  });
  if (!response.ok) throw new Error("Google tile session failed");
  const data = await response.json() as { session?: string };
  if (!data.session) throw new Error("Google tile session missing");
  return data.session;
}
