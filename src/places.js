// Place search that never leaves the browser: about 34,000 cities from GeoNames (data/places.json,
// built by scripts/build-places.mjs). Loaded on first use, not at page load. After load(), search() is
// synchronous and takes a millisecond or two.

// Lower case, accents off, punctuation to spaces: "Reykjavík" -> "reykjavik", "St. Louis" -> "st louis".
export const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ß/g, 'ss').replace(/[øö]/g, 'o').replace(/[đð]/g, 'd').replace(/ł/g, 'l').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ı/g, 'i').replace(/þ/g, 'th')
  .replace(/['’‘`ʻʼ.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
  .replace(/\bsaint\b/g, 'st').replace(/\bsainte\b/g, 'ste');

// Names people type that the country table does not carry.
const ALIASES = { usa: 'US', america: 'US', 'united states of america': 'US', uk: 'GB', britain: 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB', holland: 'NL', uae: 'AE', korea: 'KR', russia: 'RU', czechia: 'CZ', 'czech republic': 'CZ', turkey: 'TR', burma: 'MM', 'ivory coast': 'CI' };

// How well the text matched a name: 0 the whole name, 1 the start of it, 2 the start of a later word, 3 somewhere inside.
// The cost is in powers of ten of population: a city has to be ten times bigger to make up one point.
const COST = [0, 1, 2, 3.5];
export const NONE = 9;

let db = null, loading = null;

// Turns the parsed file into the search index. Exported so tests can build one without fetch.
export function build(doc) {
  const count = doc.n.length;
  const keys = new Array(count), pop = new Float64Array(count), weight = new Float64Array(count);
  let running = 0;
  for (let i = 0; i < count; i++) {
    // Every spelling of the city, folded, one per line, so one includes() answers "does any spelling match".
    const forms = new Set([fold(doc.n[i])]);
    if (doc.a[i]) forms.add(fold(doc.a[i]));
    if (doc.o[i]) for (const alt of doc.o[i].split('|')) forms.add(fold(alt));
    keys[i] = `\n${[...forms].join('\n')}\n`;
    running = i ? running - doc.p[i] : doc.p[i];
    pop[i] = running; weight[i] = Math.log10(running + 10);
  }
  const countryKey = doc.countries.map(([iso2, iso3, name]) => ({ name: fold(name), codes: [iso2.toLowerCase(), iso3.toLowerCase()].filter(Boolean) }));
  for (const [alias, iso2] of Object.entries(ALIASES)) countryKey[doc.countries.findIndex((c) => c[0] === iso2)]?.codes.push(alias);
  const regionKey = doc.regions.map(([, name, code]) => ({ name: fold(name), code: code ? code.toLowerCase() : '' }));
  return { doc, count, keys, pop, weight, countryKey, regionKey };
}

// Fetches and indexes the list once. Safe to call again; a failed load can be retried.
export function load() {
  if (db) return Promise.resolve(db);
  loading ??= fetch(new URL('../data/places.json', import.meta.url))
    .then((res) => { if (!res.ok) throw new Error(`Place list failed (HTTP ${res.status})`); return res.json(); })
    .then((doc) => (db = build(doc)))
    .catch((err) => { loading = null; throw err; });
  return loading;
}
export const ready = () => !!db;
export function use(index) { db = index; }

// Which regions a qualifier such as "il", "illinois", "fr" or "fran" picks out. Returns a mask over the
// region table and whether anything matched in full (a code or a whole name) rather than by its start.
function regionsFor(d, text, allowPrefix) {
  let mask = null, full = false;
  const mark = (pass) => {
    const countries = new Set();
    d.countryKey.forEach((c, i) => { if (pass(c.name, c.codes)) countries.add(i); });
    d.regionKey.forEach((r, i) => { if (countries.has(d.doc.regions[i][0]) || pass(r.name, r.code ? [r.code] : [])) (mask ??= new Uint8Array(d.regionKey.length))[i] = 1; });
  };
  mark((name, codes) => name === text || codes.includes(text));
  if (mask) full = true;
  else if (allowPrefix) mark((name) => name.startsWith(text));
  return mask && { mask, full };
}

// Scores every city whose name matches `text`, optionally only in the marked regions, into `best`.
function scan(d, text, mask, penalty, best) {
  const { keys, weight, doc } = d, head = `\n${text}`, whole = `${head}\n`, word = ` ${text}`, inside = text.length >= 3;
  for (let i = 0; i < d.count; i++) {
    if (mask && !mask[doc.r[i]]) continue;
    const key = keys[i];
    if (!key.includes(text)) continue;
    const tier = key.includes(whole) ? 0 : key.includes(head) ? 1 : key.includes(word) ? 2 : 3;
    if (tier === 3 && !inside) continue;
    const score = weight[i] - COST[tier] - penalty, had = best.get(i);
    if (!had || score > had.score) best.set(i, { i, score, tier });
  }
}

function place(d, i) {
  const { doc } = d, [country, region] = doc.regions[doc.r[i]], name = doc.n[i], land = doc.countries[country][2];
  return { lat: doc.y[i] / 1e4, lon: doc.x[i] / 1e4, name, where: [...new Set([region !== name && region, land !== name && land].filter(Boolean))].join(', ') };
}

// The best matches and how good the first one is (0 to 3 as above, NONE when there is nothing).
// Accepts "paris", "sao paulo", "springfield, il", "paris texas", "london uk".
export function match(text, limit = 6) {
  const d = db;
  if (!d) return { hits: [], best: NONE };
  const parts = String(text).split(',').map(fold).filter(Boolean);
  if (!parts.length || parts[0].length < 2) return { hits: [], best: NONE };
  const best = new Map();
  if (parts.length > 1) {
    // "city, region" or "city, region, country": every part after the first must fit. The last one may still be half typed.
    let mask = null;
    for (const q of parts.slice(1)) {
      const got = regionsFor(d, q, true);
      if (!got) { mask = null; break; }
      mask = mask ? mask.map((v, i) => v & got.mask[i]) : got.mask;
    }
    if (mask) scan(d, parts[0], mask, 0, best);
  } else {
    const q = parts[0], words = q.split(' ');
    scan(d, q, null, 0, best);
    // "paris texas", "san jose ca": try the last one to three words as the region or country.
    for (let tail = 1; tail <= Math.min(3, words.length - 1); tail++) {
      const city = words.slice(0, -tail).join(' '), where = words.slice(-tail).join(' ');
      if (city.length < 2) continue;
      const got = regionsFor(d, where, where.length >= 3);
      if (got) scan(d, city, got.mask, got.full ? 0.3 : 1.2, best);
    }
  }
  const top = [...best.values()].sort((a, b) => b.score - a.score || a.i - b.i).slice(0, limit);
  return { hits: top.map((m) => place(d, m.i)), best: top.length ? top[0].tier : NONE };
}

// Same shape as imagery.geocode(): [{ lat, lon, name, where }].
export const search = (text, limit = 6) => match(text, limit).hits;
