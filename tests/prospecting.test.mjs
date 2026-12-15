import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { arcgisFeatures, CADASTRAL_URL, CLAIMS_URL, WITHDRAWALS_URL, checkLandAt } from "../app/lib/land-status.ts";
import { ARCHIVE, checkSample, closedBlocks, discover, findingFor, footprintConflicts, groupMineRecords, hasBlock, mineralNames, pairHistory, producersFrom, screen } from "../app/lib/prospecting.ts";
import { briefReady, buyerBrief, prospectCsv, readBook } from "../app/lib/prospects.ts";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const response = (features, exceededTransferLimit = false) => Response.json({ features, exceededTransferLimit });
const signal = () => new AbortController().signal;
const mine = { name: "Blue Bell Mine", id: "123", lon: -112, lat: 46.5, codes: "AU AG" };
const feature = (status) => ({ attributes: { DEP_ID: mine.id, SITE_NAME: mine.name, DEV_STAT: status, CODE_LIST: mine.codes },
  geometry: { x: mine.lon, y: mine.lat } });
const square = s => [[-112-s,46.5-s],[-112-s,46.5+s],[-112+s,46.5+s],[-112+s,46.5-s],[-112-s,46.5-s]];
const block = (name, serial, fields = {}, rings = [square(.01)]) => ({
  attributes: { CSE_NAME: name, CSE_NR: serial, CSE_DISP: "Closed", BLM_PROD: "Lode Claim", ...fields }, geometry: { rings },
});
const clean = { category: "blm", activeClaims: 0, closedClaims: 0, closures: [], cautions: [], failed: [] };
const a = block("Blue Bell Lode", "MT123456789", { LOC_DT: Date.UTC(1983, 1, 1) });
const b = block("Other", "MT567891234");
const c = block("Adjacent", "MT567891235");

test("only geolocated USGS past producers qualify, deduplicated by record", () => {
  const rows = producersFrom([feature("Past Producer"), feature("Past Producer"),
    ...["Producer","Occurrence","Prospect","Unknown"].map((s,i) => ({ ...feature(s), attributes: { DEP_ID: i + 10, DEV_STAT: s } })),
    { attributes: { DEV_STAT:"Past Producer", DEP_ID:"unlocated" } }]);
  assert.deepEqual(rows, [mine]);
  assert.equal(mineralNames("AU AG,PB zn"), "Gold, Silver, Lead, Zinc");
});

test("closed case matching respects polygons, holes, disposition and missing serials", () => {
  const blocks = closedBlocks([block("Blue Bell", "MT1", { CSE_DISP: "Active" }), block("Blank", ""),
    block("Unknown", "MT2", { CSE_DISP: null }), block("Excluded", "MT3", {}, [square(.1),square(.01)])]);
  assert.equal(blocks.length, 1);
  assert.equal(hasBlock(pairHistory(mine, blocks)), false);
  assert.equal(hasBlock(pairHistory({ ...mine, lon: -111.95 }, blocks)), true);
  assert.equal(hasBlock(pairHistory({ ...mine, lon: -111.899 }, blocks)), false);
});

test("name and location can suggest a record, while ambiguous blocks keep every distinct serial", () => {
  const best = pairHistory(mine, closedBlocks([b, a, a, c]));
  assert.equal(best.overlaps.length, 3);
  assert.equal(best.historical.serial, "MT123456789");
  assert.equal(best.historical.year, 1983);
  assert.equal(best.sameName, true);
  for (const records of [[b,c], [a, block("Blue Bell", "MT102223344")]]) {
    const ambiguous = pairHistory(mine, closedBlocks(records));
    assert.equal(hasBlock(ambiguous), true);
    assert.equal(ambiguous.historical, undefined);
  }
});

test("history and panning evidence cannot overrule current conflicts, uncertainty, or offline data", () => {
  assert.equal(screen(clean).level, "lead");
  assert.equal(screen({ ...clean, category: "usfs", closedClaims: 30 }).level, "lead");
  for (const extra of [{ category:"private" }, { category:"otherPublic" }, { category:"stateTrust" }, { category:"unknown" },
    { activeClaims: 1 }, { activeClaims: null }, { closedClaims: null }, { closures: ["Wilderness"] }, { closures: null },
    { cautions:["Restriction"] }, { failed:["BLM active claims"] }, { offlineSavedAt:"2026-12-01" }]) {
    assert.notEqual(findingFor({ ...pairHistory(mine, closedBlocks([a])), check:{ ...clean, ...extra } }).level, "lead");
  }
  assert.equal(findingFor({ ...mine, mappedActive: true, check:clean }).level, "conflict");
  const flagged = pairHistory(mine, closedBlocks([a,block("Patent","MT567890123",{MC_PATENTED:"Y"})]));
  assert.equal(findingFor({ ...flagged, check: clean }).level, "review");
});

test("area scan accepts only checked points and reports when it falls back to recent records", async () => {
  globalThis.fetch = async url => {
    if (url.startsWith(ARCHIVE)) throw Error("offline archive");
    if (url.startsWith(CLAIMS_URL)) return response([b]);
    if (url.includes("Claims_Closed")) return response([a]);
    if (url.includes("MRDS")) return response([feature("Past Producer")]);
    return response([]);
  };
  const box = [-112.1,46.4,-111.9,46.6];
  const result = await discover(box,"producers",signal());
  assert.equal(result.archiveComplete, false);
  assert.ok(result.messages.some(t => t.includes("recently updated")));
  assert.equal(result.rows[0].mappedActive, true);
  assert.equal(findingFor(result.rows[0]).level, "conflict");
  const area = await discover(box,"area",signal());
  assert.ok(area.rows.length >= 9);
  assert.ok(area.rows.every(r => findingFor(r).level !== "lead"));
  await assert.rejects(discover([-122,45,-120,46],"area",signal()), /Montana/);
});

test("a truncated service or two competing ownership rows cannot clear a land check", async () => {
  globalThis.fetch = async url => {
    if (url.startsWith(CLAIMS_URL)) return response([],true);
    if (url.startsWith(CADASTRAL_URL + "/2")) return response([{attributes:{OWNER:"US Forest Service"}},{attributes:{OWNER:"Other"}}]);
    return response([]);
  };
  await assert.rejects(arcgisFeatures(CLAIMS_URL), /part/);
  const { check } = await checkLandAt(mine.lon,mine.lat);
  assert.equal(check.activeClaims, null);
  assert.ok(check.failed.includes("overlapping ownership records"));
  assert.equal(screen(check).level,"unknown");
});

test("a footprint checks the entire polygon and rejects incomplete results", async () => {
  const corners = square(.005).slice(0,4);
  globalThis.fetch = async url => {
    const p = new URL(url).searchParams;
    assert.equal(p.get("geometryType"), "esriGeometryPolygon");
    assert.deepEqual(JSON.parse(p.get("geometry")).rings, [[...corners,corners[0]]]);
    if (url.startsWith(CLAIMS_URL)) return response([b]);
    if (url.startsWith(WITHDRAWALS_URL)) return response([{attributes:{CSE_DISP:"Authorized",SEG_MIN:"LOCATABLE MINERALS"}}]);
    return response([]);
  };
  assert.equal((await footprintConflicts(corners,signal())).length, 2);
  globalThis.fetch = async () => response([],true);
  await assert.rejects(footprintConflicts(corners,signal()), /Partial/);
});

test("legacy saved places survive and sale export excludes coordinates, notes and costs", () => {
  const old = {id:"old",label:"=formula",type:"place",lon:-112,lat:46.5};
  assert.deepEqual(readBook(JSON.stringify([old])),[old]);
  assert.throws(() => readBook("{}"));
  const prospect = { ...old, notes:"Private location notes", source:pairHistory(mine,closedBlocks([a,b])),
    sale:{name:"Example",serial:"MT100009999",legal:"Survey reference",county:"County document",interest:"Lode, 50%",
      owns:true,current:true,discovery:true,costs:"1972",price:"2100"} };
  assert.equal(briefReady(prospect),true);
  const brief = buyerBrief(prospect);
  assert.match(brief, /MT100009999/);
  assert.doesNotMatch(brief, /Private location notes|1972|-112|Blue Bell|MT123456789/);
  assert.match(prospectCsv([prospect]), /'=formula/);
  for (const change of [{owns:false},{current:false},{discovery:false},{serial:"mt 123456789"},{serial:"MT567891234"},{price:"-1"},{legal:" "}]) {
    assert.throws(() => buyerBrief({ ...prospect, sale:{ ...prospect.sale,...change } }));
  }
});


test("two nearby USGS points with the same name and closed serial share a result but retain both locations", () => {
  const main = pairHistory(mine, closedBlocks([a]));
  const other = pairHistory({ ...mine, id: "456", lon: mine.lon + .001 }, closedBlocks([a]));
  const rows = groupMineRecords([main, other]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].related[0].id, "456");
  assert.equal(rows[0].related[0].lon, other.lon);
  assert.equal(groupMineRecords([main, { ...other, mappedActive: true }]).length, 2);
  assert.equal(groupMineRecords([main, { ...other, lat: mine.lat + 0.01 }]).length, 2);
  assert.equal(groupMineRecords([main, { ...other, sameName: false }]).length, 2);
});

test("incomplete regional history retries by individual mine and preserves uncertainty on failure", async () => {
  const row = { ...mine, producer: mine };
  globalThis.fetch = async url => {
    if (url.startsWith(ARCHIVE)) {
      assert.equal(new URL(url).searchParams.get("geometryType"), "esriGeometryPoint");
      return response([a,b]);
    }
    if (url.startsWith(CADASTRAL_URL + "/2")) return response([{ attributes: { OWNER: "US Forest Service" } }]);
    return response([]);
  };
  const checked = await checkSample(row,false,signal());
  assert.equal(checked.sameName, true);
  assert.equal(checked.overlaps.length, 2);
  assert.equal(findingFor(checked).level, "lead");
  globalThis.fetch = async url => {
    if (url.startsWith(ARCHIVE)) throw Error("unavailable");
    if (url.startsWith(CADASTRAL_URL + "/2")) return response([{ attributes: { OWNER: "US Forest Service" } }]);
    return response([]);
  };
  const retry = await checkSample(checked,false,signal());
  assert.equal(findingFor(retry).level, "unknown");
  assert.ok(retry.check.failed.includes("archived claim history"));
});
