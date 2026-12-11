// Public image archives: Microsoft Planetary Computer (Sentinel-2, Landsat,
// Sentinel-1) and NASA GIBS (daily weather-satellite mosaics, Blue Marble).
const PC = 'https://planetarycomputer.microsoft.com/api';
const GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
const COLL = { s2: 'sentinel-2-l2a', landsat: 'landsat-c2-l2', s1: 'sentinel-1-grd' };
const KIND = Object.fromEntries(Object.entries(COLL).map(([k, v]) => [v, k]));

export const norm = (s) => s.replace(/\(.*?\)/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const iso = (ms) => new Date(ms).toISOString();

async function stac(body, signal) {
  const res = await fetch(`${PC}/stac/v1/search`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`Archive search failed (HTTP ${res.status})`);
  return (await res.json()).features.map((f) => ({
    id: f.id, kind: KIND[f.collection], coll: f.collection,
    t: Date.parse(f.properties.datetime), platform: norm(f.properties.platform ?? ''),
    cloud: f.properties['eo:cloud_cover'],
  }));
}

// Everything the three archives hold over a point between two times.
export const searchArchive = (lat, lon, t0, t1, signal) =>
  stac({ collections: Object.values(COLL), intersects: { type: 'Point', coordinates: [lon, lat] }, datetime: `${iso(t0)}/${iso(t1)}`, limit: 200 }, signal);

// A north-up box `halfKm` either side of the point: [west, south, east, north].
function box(lat, lon, halfKm) {
  const dLat = halfKm / 111.32, dLon = dLat / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map((n) => n.toFixed(5));
}

const RENDER = {
  s2: { half: 5, q: [['assets', 'visual'], ['asset_bidx', 'visual|1,2,3'], ['nodata', '0']], about: 'True colour, 10 m a pixel' },
  landsat: { half: 12, q: [['assets', 'red'], ['assets', 'green'], ['assets', 'blue'], ['color_formula', 'gamma RGB 2.7, saturation 1.5, sigmoidal RGB 15 0.55'], ['nodata', '0']], about: 'True colour, 30 m a pixel' },
  s1: { half: 12, q: [['assets', 'vv'], ['assets', 'vh'], ['expression', 'vv;vh;vv/vh'], ['rescale', '0,600'], ['rescale', '0,270'], ['rescale', '0,9'], ['asset_as_band', 'true']], about: 'Radar echo strength shown as colour, 10 m a pixel' },
};

// URL of a picture cropped from an archive item, centred on the point.
export function archiveImage(item, lat, lon, px = 720) {
  const r = RENDER[item.kind];
  const q = new URLSearchParams([['collection', item.coll], ['item', item.id], ...r.q]);
  return {
    src: `${PC}/data/v1/item/bbox/${box(lat, lon, r.half).join(',')}/${px}x${px}.png?${q}`,
    km: r.half * 2, about: r.about,
    credit: item.kind === 'landsat' ? 'Landsat, NASA/USGS, via Microsoft Planetary Computer' : 'Contains modified Copernicus Sentinel data, via Microsoft Planetary Computer',
  };
}

function gibsUrl(layer, bbox, px, date) {
  const q = new URLSearchParams({ SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.3.0', LAYERS: layer, FORMAT: 'image/jpeg', WIDTH: px, HEIGHT: px, CRS: 'EPSG:4326', BBOX: bbox.join(',') });
  if (date) q.set('TIME', date);
  return `${GIBS}?${q}`;
}

// A weather satellite's daytime mosaic for one UTC day, about 330 km across.
export function gibsImage(layer, lat, lon, date, px = 720) {
  const [w, s, e, n] = box(lat, lon, 165);
  return { src: gibsUrl(layer, [s, w, n, e], px, date), km: 330, about: 'True colour, from this satellite’s daytime mosaic for the day', credit: 'NASA Global Imagery Browse Services' };
}

// Weather satellites parked over the equator, and where their pictures are published.
const EUM = 'https://view.eumetsat.int/geoserver/ows';
export const GEO = [
  { name: 'Meteosat-12', lon: 0, host: EUM, layer: 'mtg_fd:rgb_geocolour', step: 10, about: 'True colour by day, infrared over city lights by night', credit: 'EUMETSAT' },
  { name: 'Meteosat-9', lon: 45.5, host: EUM, layer: 'msg_iodc:rgb_naturalenhncd', step: 15, about: 'Natural colour, daylight only', credit: 'EUMETSAT' },
  { name: 'GOES East', lon: -75.2, host: GIBS, layer: 'GOES-East_ABI_GeoColor', step: 10, about: 'True colour by day, infrared over city lights by night', credit: 'NOAA, via NASA Global Imagery Browse Services' },
  { name: 'GOES West', lon: -137, host: GIBS, layer: 'GOES-West_ABI_GeoColor', step: 10, about: 'True colour by day, infrared over city lights by night', credit: 'NOAA, via NASA Global Imagery Browse Services' },
  { name: 'Himawari-9', lon: 140.7, host: GIBS, layer: 'Himawari_AHI_Band13_Clean_Infrared', step: 10, about: 'Infrared, so it works at night; cold cloud tops show bright', credit: 'JMA, via NASA Global Imagery Browse Services' },
];
const geoUrl = (g, lat, lon, t, half, px) => {
  const [w, s, e, n] = box(lat, lon, half);
  const q = new URLSearchParams({ SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.3.0', LAYERS: g.layer, STYLES: '', FORMAT: 'image/jpeg', WIDTH: px, HEIGHT: px, CRS: 'EPSG:4326', BBOX: [s, w, n, e].join(','), TIME: new Date(t).toISOString().slice(0, 19) + 'Z' });
  return `${g.host}?${q}`;
};
// One frame from a parked satellite, 800 km across, at a time already rounded to its schedule.
export const geoImage = (g, lat, lon, t, px = 720) => ({ src: geoUrl(g, lat, lon, t, 400, px), km: 800, about: g.about, credit: g.credit });
export const geoHasData = (g, lat, lon, t) => lit(geoUrl(g, lat, lon, t, 300, 24));

const loadImage = (src) => new Promise((ok, fail) => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => ok(im); im.onerror = () => fail(new Error('image failed')); im.src = src; });

// Did the mosaic actually cover this spot that day? (Gaps are black.)
export function gibsHasData(layer, lat, lon, date) {
  const [w, s, e, n] = box(lat, lon, 40);
  return lit(gibsUrl(layer, [s, w, n, e], 24, date));
}
async function lit(src) {
  const im = await loadImage(src);
  const c = new OffscreenCanvas(24, 24).getContext('2d'); c.drawImage(im, 0, 0);
  const d = c.getImageData(0, 0, 24, 24).data; let n = 0;
  let lo = 765, hi = 0;
  for (let i = 0; i < d.length; i += 4) { const v = d[i] + d[i + 1] + d[i + 2]; if (v > 30) n++; lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (hi - lo < 12) return false; // a flat fill, black or white, is how a server says "nothing here"
  return n > 24 * 24 * 0.6;
}

const SCL = { 1: 'bad pixels', 2: 'deep shadow', 3: 'cloud shadow', 4: 'vegetation', 5: 'bare ground or buildings', 6: 'water', 7: 'haze', 8: 'cloud', 9: 'cloud', 10: 'thin cirrus', 11: 'snow or ice' };
// Sentinel-2's own pixel classification at the point: was it under cloud?
export async function cloudAt(item, lat, lon) {
  const q = new URLSearchParams({ collection: item.coll, item: item.id, assets: 'SCL' });
  const res = await fetch(`${PC}/data/v1/item/point/${lon},${lat}?${q}`);
  if (!res.ok) throw new Error('no classification');
  const v = (await res.json()).values?.[0];
  if (!v) return null;
  return { clear: ![3, 8, 9, 10].includes(v), label: SCL[v] ?? 'unclassified' };
}

// One clear Sentinel-2 look a year, each from the same season as today.
export async function yearlyFrames(lat, lon, onFrame, signal) {
  const now = new Date(), years = [];
  for (let y = 2016; y <= now.getUTCFullYear(); y++) years.push(y);
  await Promise.all(years.map(async (y) => {
    const mid = Date.UTC(y, now.getUTCMonth(), now.getUTCDate());
    const t0 = mid - 45 * 864e5, t1 = Math.min(mid + 45 * 864e5, Date.now());
    if (t1 <= t0) return;
    try {
      const [best] = await stac({ collections: [COLL.s2], intersects: { type: 'Point', coordinates: [lon, lat] }, datetime: `${iso(t0)}/${iso(t1)}`, query: { 'eo:cloud_cover': { lt: 20 } }, sortby: [{ field: 'eo:cloud_cover', direction: 'asc' }], limit: 1 }, signal);
      if (best) onFrame({ year: y, item: best, ...archiveImage(best, lat, lon, 640) });
    } catch (err) { if (err.name === 'AbortError') throw err; }
  }));
}

// A sharper Blue Marble patch around the place, for the zoomed-in lens.
export function regionImage(lat, lon) {
  const halfLat = 13, halfLon = Math.min(50, halfLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const cLat = Math.max(-90 + halfLat, Math.min(90 - halfLat, lat));
  const cLon = Math.max(-180 + halfLon, Math.min(180 - halfLon, lon));
  const src = gibsUrl('BlueMarble_ShadedRelief_Bathymetry', [cLat - halfLat, cLon - halfLon, cLat + halfLat, cLon + halfLon], 2048);
  return loadImage(src).then((img) => ({ img, box: { lat: cLat, lon: cLon, halfLat, halfLon } }));
}

export async function geocode(text, signal) {
  const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(text)}&limit=6&lang=en`, { signal });
  if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status})`);
  return (await res.json()).features.map((f) => {
    const p = f.properties, [lon, lat] = f.geometry.coordinates;
    const name = p.name ?? p.city ?? p.country ?? 'Unnamed place';
    const where = [p.city !== name && p.city, p.state !== name && p.state, p.country !== name && p.country].filter(Boolean);
    return { lat, lon, name, where: [...new Set(where)].join(', ') };
  });
}

// The nearest named place to a point, for pins dropped on the globe.
export async function nameAt(lat, lon, signal) {
  const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&lang=en`, { signal });
  if (!res.ok) return null;
  const p = (await res.json()).features[0]?.properties;
  if (!p) return null;
  const name = p.city ?? p.name ?? p.county ?? p.state ?? p.country;
  return name ? { name, where: [p.state !== name && p.state, p.country !== name && p.country].filter(Boolean).join(', ') } : null;
}
