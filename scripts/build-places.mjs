// Rebuilds data/places.json, the bundled list of cities the place search uses before it asks the network.
// Source: GeoNames "cities15000" (every city over 15,000 people, plus capitals), licence CC BY 4.0.
// Run: node scripts/build-places.mjs   (no dependencies; Node 24, and the system `unzip`)
//
// The download is treated as data only. It goes into its own fresh temp directory, nothing in it is
// run, and the zip is never unpacked to disk: the one member we want is read from unzip's stdout.
import { execFileSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE = 'https://download.geonames.org/export/dump/';
const out = fileURLToPath(new URL('../data/places.json', import.meta.url));
// Other spellings people really type. The dump lists dozens per city in every language with nothing to
// say which matter, so this list picks: a spelling is kept only where the dump itself gives it for a city
// of 100,000 people or more.
const ALT_MIN_POP = 100000;
const SPELLINGS = `Cologne Bombay Calcutta Madras Bangalore Peking Canton Nanking Saigon Rangoon Kiev Wien Roma Milano Napoli Torino
Firenze Venezia Genova Lisboa Praha Warszawa Moskva Muenchen Munchen Kobenhavn Bruxelles Brussel Antwerpen Anvers Geneve Genf
Zuerich Sevilla Athina Athens Beograd Bucuresti Lisbonne Londres Den Haag Krung Thep Al Qahirah Dilli Kolkata Bengaluru Chennai
Nueva York NYC Ciudad de Mexico Mexico DF Leningrad Constantinople Tokio Seul Pekin Kairo Nurnberg Nuremberg
Hannover Braunschweig Brunswick Turin Florence Venice Naples Milan Genoa Seville Prague Warsaw Copenhagen Brussels Antwerp
Vienna Munich Lisbon Moscow Belgrade Bucharest Cairo Geneva Zurich Kyoto Osaka Macau Macao Goteborg Gothenburg Lyons Marseilles
Saloniki Salonica Thessalonica Danzig Breslau Konigsberg Pressburg Lemberg Tiflis Batavia Edo Dacca Cawnpore Poona Benares
Tel Aviv-Yafo Jaffa Mecca Makkah Medina Jeddah Jiddah Alger Algiers Tripoli Tunis Casablanca Marrakech Marrakesh Fes Fez`
  .split(/\n/).flatMap((line) => line.split(/ (?=[A-Z])/)).map((s) => s.trim()).filter(Boolean);

async function get(file) {
  const res = await fetch(BASE + file, { headers: { 'User-Agent': 'node' }, redirect: 'error' });
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return { bytes: Buffer.from(await res.arrayBuffer()), modified: res.headers.get('last-modified') };
}

// Same folding the browser uses (src/places.js), so "other spellings" are compared the way they will be searched.
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[øö]/g, 'o').replace(/[đð]/g, 'd').replace(/ł/g, 'l').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ı/g, 'i').replace(/þ/g, 'th')
  .replace(/['’‘`ʻʼ.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const dir = await mkdtemp(join(tmpdir(), 'overhead-places-'));
try {
  const zip = await get('cities15000.zip');
  const zipPath = join(dir, 'cities15000.zip');
  await writeFile(zipPath, zip.bytes);
  const citiesTxt = execFileSync('unzip', ['-p', zipPath, 'cities15000.txt'], { maxBuffer: 256 << 20, encoding: 'utf8' });
  const countryTxt = (await get('countryInfo.txt')).bytes.toString('utf8');
  const adminTxt = (await get('admin1CodesASCII.txt')).bytes.toString('utf8');

  // Countries: ISO2, ISO3, name.
  const countryName = new Map();
  for (const line of countryTxt.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const c = line.split('\t');
    if (/^[A-Z]{2}$/.test(c[0]) && c[4]) countryName.set(c[0], { iso3: /^[A-Z]{3}$/.test(c[1]) ? c[1] : '', name: c[4] });
  }
  // Regions: "US.IL" -> Illinois.
  const adminName = new Map();
  for (const line of adminTxt.split('\n')) { const c = line.split('\t'); if (c[0] && c[1]) adminName.set(c[0], c[1]); }

  const rows = [];
  let newest = '';
  for (const line of citiesTxt.split('\n')) {
    const c = line.split('\t');
    if (c.length < 19) continue;
    const lat = Number(c[4]), lon = Number(c[5]), pop = Number(c[14]);
    if (!c[1] || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !countryName.has(c[8])) continue;
    if (/^\d{4}-\d\d-\d\d$/.test(c[18]) && c[18] > newest) newest = c[18];
    rows.push({ name: c[1], ascii: c[2], alts: c[3], lat, lon, cc: c[8], a1: c[10], pop: Number.isFinite(pop) && pop > 0 ? Math.round(pop) : 0 });
  }
  if (rows.length < 20000) throw new Error(`only ${rows.length} cities parsed; the dump looks wrong`);
  rows.sort((a, b) => b.pop - a.pop || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) || a.lat - b.lat);

  // Lookup tables, so no row repeats a country or region string.
  // Regions are numbered busiest first, so the most common ones have the shortest numbers.
  const regionId = (row) => (adminName.has(`${row.cc}.${row.a1}`) ? `${row.cc}.${row.a1}` : row.cc);
  const busy = new Map(); for (const row of rows) busy.set(regionId(row), (busy.get(regionId(row)) ?? 0) + 1);
  const wanted = new Set(SPELLINGS.map(fold));
  const countries = [], countryAt = new Map(), regions = [], regionAt = new Map();
  const regionIndex = (cc, a1) => {
    const key = `${cc}.${a1}`, name = adminName.get(key) ?? '', id = name ? key : cc;
    if (regionAt.has(id)) return regionAt.get(id);
    if (!countryAt.has(cc)) { const k = countryName.get(cc); countryAt.set(cc, countries.push([cc, k.iso3, k.name]) - 1); }
    // The region code is kept only when it is letters (US states, Swiss cantons), which people type: "springfield, il".
    const row = [countryAt.get(cc), name]; if (name && /^[A-Z]{2,3}$/.test(a1)) row.push(a1);
    regionAt.set(id, regions.push(row) - 1);
    return regionAt.get(id);
  };

  for (const [id] of [...busy].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) { const [cc, a1 = ''] = id.split('.'); regionIndex(cc, a1); }
  const n = [], a = {}, o = {}, r = [], y = [], x = [], p = [];
  rows.forEach((row, i) => {
    n.push(row.name);
    const base = fold(row.name), asc = fold(row.ascii);
    if (row.ascii && asc && asc !== base) a[i] = row.ascii;
    if (row.pop >= ALT_MIN_POP) {
      // Kept only when not already found by typing the start of the name (Cologne for Köln, Bombay for Mumbai).
      const seen = [base, asc].filter(Boolean), keep = [];
      for (const alt of row.alts.split(',')) {
        const f = fold(alt);
        if (!wanted.has(f) || seen.some((s) => s === f || s.startsWith(f))) continue;
        seen.push(f); keep.push(alt);
      }
      if (keep.length) o[i] = keep.join('|');
    }
    r.push(regionIndex(row.cc, row.a1));
    // Whole numbers are shorter than decimals: coordinates in ten-thousandths of a degree,
    // population as the drop from the row before (rows run largest first).
    y.push(Math.round(row.lat * 1e4)); x.push(Math.round(row.lon * 1e4));
    p.push(i ? rows[i - 1].pop - row.pop : row.pop);
  });

  const date = zip.modified && !Number.isNaN(Date.parse(zip.modified)) ? new Date(zip.modified).toISOString().slice(0, 10) : newest;
  const doc = {
    source: 'GeoNames cities15000 (https://www.geonames.org/)', licence: 'CC BY 4.0', date, newestRow: newest, count: n.length,
    // countries: [ISO2, ISO3, name]. regions: [country index, name, code when it is letters].
    // Cities are columns in step, largest population first: n name, a ASCII name where it differs (by row),
    // o other spellings (by row, "|" between), r region index, y latitude and x longitude in ten-thousandths
    // of a degree, p population as the drop from the row before (the first row holds its own).
    countries, regions, n, a, o, r, y, x, p,
  };
  const json = JSON.stringify(doc);
  await writeFile(out, json);
  console.log(`wrote ${n.length} cities, ${regions.length} regions, ${countries.length} countries to data/places.json (${(json.length / 1024).toFixed(0)} KB as text, ${(Buffer.byteLength(json) / 1024).toFixed(0)} KB on disk); dump dated ${date}`);
  console.log(`ASCII names kept: ${Object.keys(a).length}; rows with other spellings: ${Object.keys(o).length}`);
} finally {
  await rm(dir, { recursive: true, force: true });
}
