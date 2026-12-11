import { twoline2satrec, sgp4 } from '../vendor/satellite.es.js';
import { classify, displayName, reachKm, meanAltitude } from './catalog.js';
import { CELESTRAK, QUERIES, parseTle, dedupe } from './sources.js';
import { R, RAD, DAY, unit, subsolar, subpoint, epochMs, bearing, destination, compass, distanceKm } from './geo.js';
import { Globe } from './map.js';
import { Strip } from './strip.js';
import * as img from './imagery.js';
import { loadClouds } from './clouds.js';
import { saveLapseVideo } from './lapse-video.js';
import live from './features/live.js';
import visible from './features/visible.js';
import compare from './features/compare.js';
import alerts from './features/alerts.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const TIERS = [
  { key: 'photo', label: 'Photographed', def: 'A picture of this place, taken on this pass, is in a public archive. You can look at it.' },
  { key: 'probable', label: 'Probably photographed', def: 'A camera that never switches off had the place in view. No public picture of it has appeared.' },
  { key: 'range', label: 'In range', def: 'A camera or radar that its operator aims was close enough to look. Only the operator knows whether it did.' },
  { key: 'over', label: 'Flew over', def: 'It crossed the sky here and recorded nothing we know of: a space station, or a camera passing in the dark.' },
].map((t) => ({ ...t, color: css(`--${t.key}`), map: css(`--${t.key}`) }));
const TIER = Object.fromEntries(TIERS.map((t) => [t.key, t]));

const SAMPLES = [
  { name: 'Lisbon', where: 'Portugal', lat: 38.7223, lon: -9.1393 },
  { name: 'Nairobi', where: 'Kenya', lat: -1.2864, lon: 36.8172 },
  { name: 'Kyoto', where: 'Japan', lat: 35.0116, lon: 135.7681 },
  { name: 'Reykjavík', where: 'Iceland', lat: 64.1466, lon: -21.9426 },
  { name: 'Valparaíso', where: 'Chile', lat: -33.0472, lon: -71.6127 },
];

const S = { sats: [], place: null, passes: [], byId: new Map(), on: { photo: true, probable: true, range: true, over: true }, view: 'list', job: 0, progress: 0 };
const HOME_KM = 2200;
const NEAR = 90 * 60000;

const globe = new Globe($('stage'));
const small = matchMedia('(max-width: 899px)');
const mode = () => document.body.dataset.mode;
const strip = new Strip($('strip'), $('tip'), TIERS);
strip.on = S.on;
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

// ---------- time ----------
const tf = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const tfs = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const df = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
function dayName(t) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const n = Math.round((new Date(t).setHours(0, 0, 0, 0) - today) / DAY);
  return n === 0 ? 'Today' : n === -1 ? 'Yesterday' : n === 1 ? 'Tomorrow' : df.format(t);
}
const when = (t) => `${dayName(t).replace(/^(Today|Tomorrow|Yesterday)$/, (w) => w.toLowerCase())} at ${tf.format(t)}`;
strip.fmt = (t) => `${df.format(t)}, ${tf.format(t)}`;
const utc = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });
const deg = (v, pos, neg) => `${Math.abs(v).toFixed(1)}°${v >= 0 ? pos : neg}`;
const zone = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? 'your time zone';

// ---------- catalogue ----------
const CACHE = 'overhead.catalog.v1';
async function loadCatalog() {
  let cat = await (await fetch('data/catalog.json')).json();
  try { const c = JSON.parse(localStorage.getItem(CACHE)); if (c?.fetchedAt > cat.fetchedAt) cat = c; } catch { /* no cache */ }
  useCatalog(cat);
  if (Date.now() - Date.parse(cat.fetchedAt) > 36 * 3600e3) refreshCatalog().catch(() => {});
}
async function refreshCatalog() {
  const signal = AbortSignal.timeout(12000);
  const parts = await Promise.all(QUERIES.map(async ({ q, keep }) => {
    const res = await fetch(`${CELESTRAK}?${q}&FORMAT=tle`, { signal });
    if (!res.ok) throw new Error(`CelesTrak ${res.status}`);
    return parseTle(await res.text(), keep);
  }));
  const sats = dedupe(parts.flat());
  if (sats.length < 100) throw new Error('short catalogue');
  const cat = { fetchedAt: new Date().toISOString(), source: 'CelesTrak GP', sats };
  try { localStorage.setItem(CACHE, JSON.stringify(cat)); } catch { /* storage full or blocked */ }
  useCatalog(cat);
  if (S.place) selectPlace(S.place, { keepView: true });
}
function useCatalog(cat) {
  S.sats = [];
  for (const [name, l1, l2] of cat.sats) {
    const profile = classify(name, l2);
    if (!profile) continue;
    const rec = twoline2satrec(l1, l2);
    if (rec.error) continue;
    S.sats.push({ i: S.sats.length, name, display: displayName(name, profile), l1, l2, profile, rec, ep: epochMs(rec), alt: meanAltitude(l2) });
  }
  const age = (Date.now() - Date.parse(cat.fetchedAt)) / DAY;
  S.catNote = `Orbits from CelesTrak, ${df.format(Date.parse(cat.fetchedAt))}${age > 10 ? ' (getting stale: pass times may be minutes off)' : ''}.`;
  hud();
  paint();
}

const posAt = (sat, t) => { const pv = sgp4(sat.rec, (t - sat.ep) / 60000); return pv?.position && !Number.isNaN(pv.position.x) ? subpoint(pv.position, t) : null; };

function hud() {
  $('orbits').textContent = `${swarm.n ? `${swarm.n.toLocaleString()} satellites in low orbit, where they are right now. ` : ''}${S.sats.length} carry a camera or radar this page can follow. ${S.catNote ?? ''}`;
  const sun = subsolar(Date.now());
  $('sun').textContent = `The sun is overhead at ${deg(sun.lat, 'N', 'S')}, ${deg(sun.lon, 'E', 'W')}`;
}

// ---------- the swarm ----------
// A worker propagates every satellite in low orbit to two moments; the globe blends between them.
const swarm = { w: new Worker(new URL('./swarm.js', import.meta.url), { type: 'module' }), n: 0, cur: null, next: null, busy: false, id: 0 };
swarm.w.onmessage = ({ data }) => {
  if (data.type === 'ready') { swarm.n = data.kind.length; globe.setSwarmKind(data.kind); hud(); return; }
  swarm.busy = false;
  if (data.id === swarm.id) swarm.next = data;
};
function askSwarm(t0, t1) { swarm.busy = true; swarm.w.postMessage({ type: 'seg', id: ++swarm.id, t0, t1 }); }
// The moment on show, and how fast it is moving against the wall clock.
function clock() {
  if (S.replay) return [S.scrub ?? Date.now(), S.replay.rate];
  const T = S.scrub ?? S.selected?.t;
  return T != null ? [T, 0] : [Date.now(), 1];
}
globe.onframe = () => {
  if (!swarm.n) return;
  const [time, rate] = clock(), span = rate * (rate > 1 ? 1500 : 4000);
  let c = swarm.cur;
  const inside = (g) => g && time >= g.t0 && time <= g.t1;
  if (!inside(c) && swarm.next) { c = swarm.cur = swarm.next; swarm.next = null; globe.setSwarm(c.a, c.b); }
  if (c) globe.swarmMix = c.t1 > c.t0 ? (time - c.t0) / (c.t1 - c.t0) : 0;
  if (swarm.busy || swarm.next) return;
  if (!inside(c)) askSwarm(time, time + span);
  else if (rate && time - c.t0 > 0.5 * (c.t1 - c.t0)) askSwarm(c.t1, c.t1 + span);
};

// ---------- tracks ----------
function sample(sat, a, b, n) {
  const v = new Float32Array(n * 3), ll = [];
  for (let i = 0; i < n; i++) { const p = posAt(sat, a + ((b - a) * i) / (n - 1)) ?? ll[i - 1] ?? { lat: 0, lon: 0 }; ll.push(p); v.set(unit(p.lat, p.lon), i * 3); }
  return { v, ll };
}
const thinTrack = (p) => (p.thin ??= sample(p.sat, p.t - 330000, p.t + 330000, 23).v);
const replaySpan = (p) => Math.max((p.t1 - p.t0) / 2 + 45000, 170000);
function fullTrack(p) {
  if (p.full) return p.full;
  const W = replaySpan(p), n = 72, { v, ll } = sample(p.sat, p.t - W, p.t + W, n), pr = p.sat.profile;
  const edge = (km, side) => {
    const out = new Float32Array(n * 3);
    ll.forEach((pt, i) => { const j = Math.min(i, n - 2), h = bearing(ll[j].lat, ll[j].lon, ll[j + 1].lat, ll[j + 1].lon); const [la, lo] = destination(pt.lat, pt.lon, h + 90 * side, km); out.set(unit(la, lo), i * 3); });
    return out;
  };
  let bands = [];
  if (pr.kind === 'swath') bands = [{ a: edge(pr.half, -1), b: edge(pr.half, 1) }];
  else if (pr.kind === 'side') bands = [{ a: edge(pr.min, 1), b: edge(pr.max, 1) }];
  else if (pr.kind === 'steer') { const k = reachKm(pr, p.alt); bands = [{ a: edge(k, -1), b: edge(k, 1), dashed: true }]; }
  return (p.full = { v, bands, a: p.t - W, b: p.t + W });
}

// ---------- the lens ----------
const layers = []; // features may add functions that adjust the scene before it is drawn
function paint() {
  const active = S.selected ?? S.hover ?? null;
  const T = S.scrub ?? S.selected?.t ?? null, time = T ?? Date.now();
  const sc = { time, ping: S.ping };
  if (S.drawn?.p !== active) S.drawn = active ? { p: active, t: performance.now() } : null;
  if (S.place) {
    sc.place = unit(S.place.lat, S.place.lon);
    if (!S.selected && S.view === 'list') {
      // The lens shows one moment: only passes within 90 minutes of it, fading with distance in time.
      const base = { photo: 1, probable: 0.8, range: 0.6, over: 0.5 };
      sc.tracks = S.passes.filter((p) => S.on[p.tier] && p !== active && Math.abs(p.t - time) < NEAR).sort((a, b) => (a.tier === 'photo') - (b.tier === 'photo'))
        .map((p) => ({ v: thinTrack(p), color: TIER[p.tier].map, alpha: base[p.tier] * (0.25 + 0.75 * (1 - Math.abs(p.t - time) / NEAR)), width: p.tier === 'photo' ? 2 : 1.2 }));
    }
    if (active) {
      const f = fullTrack(active);
      sc.active = { v: f.v, bands: f.bands, color: TIER[active.tier].map, upto: S.replay ? (time - f.a) / (f.b - f.a) : null, born: S.drawn.t, quick: !S.selected };
      if (time >= f.a && time <= f.b) { const pos = posAt(active.sat, time); if (pos) sc.marker = { v: unit(pos.lat, pos.lon), label: active.sat.display, color: TIER[active.tier].map }; }
    }
    const moment = T == null ? 'Now' : when(T).replace(/^./, (c) => c.toUpperCase());
    $('moment').textContent = S.selected ? `${moment}: ${S.selected.sat.display}` : S.view === 'lapse' ? S.place.name : small.matches ? `${moment}, give or take 90 min` : `${moment}, and every pass within 90 minutes`;
  } else $('moment').textContent = `${utc.format(time)} UTC`;
  for (const f of layers) f(sc);
  globe.scene = sc;
}
setInterval(() => { if (S.scrub == null && !S.selected) paint(); if (!S.place) hud(); }, 1000);

// ---------- camera ----------
const rFor = (half, km) => half / Math.sin(Math.min(1.5, km / R));
const fitKm = (p) => Math.max(450, Math.min(2600, reachKm(p.sat.profile, p.alt) * 1.7));
// The room the globe has: beside the headline at first, then whatever the panels leave free.
function room() {
  const W = innerWidth, H = innerHeight;
  if (mode() === 'landing') return small.matches ? { cx: W / 2, cy: H * 0.25, half: Math.min(H * 0.17, W * 0.4) } : { cx: W * 0.715, cy: H * 0.53, half: Math.min(H * 0.42, W * 0.29) };
  if (small.matches) return { cx: W / 2, cy: (50 + H * 0.42) / 2, half: Math.min(W, H * 0.42 - 50) / 2 };
  const panel = $('panel'), left = panel.offsetLeft + panel.offsetWidth + 16, bottom = $('week-dock').offsetTop - 12;
  return { cx: (left + W - 16) / 2, cy: (56 + bottom) / 2, half: Math.min(W - 16 - left, bottom - 56) / 2 };
}
function aim(km = S.view === 'lapse' ? 450 : S.selected ? fitKm(S.selected) : HOME_KM) {
  const { cx, cy, half } = room();
  globe.zoomable = mode() === 'results'; globe.limits = [half * 0.9, rFor(half, 40)];
  return mode() === 'landing' ? { cx, cy, r: half } : { lat: S.place.lat, lon: S.place.lon, cx, cy, r: rFor(half, km) };
}
const placeWeek = () => { $(small.matches ? 'week-panel' : 'week-dock').append($('week')); strip.resize(); };
small.addEventListener('change', placeWeek);
globe.onresize = () => globe.flyTo(aim(), 0);

strip.onscrub = (t) => { if (S.replay) return; S.scrub = t; S.hover = strip.hover; paint(); };
strip.onpick = (p) => pick(p);
$('zoom-in').onclick = () => globe.zoomBy(1.6);
$('zoom-out').onclick = () => globe.zoomBy(1 / 1.6);
$('recentre').onclick = () => S.place && globe.flyTo(aim(), 700);

// ---------- choosing a place ----------
function setMode(m) {
  if (mode() === m) return;
  document.body.dataset.mode = m;
  $(m === 'results' ? 'search-panel' : 'search-home').append($('search'), $('search-status'));
  $('hero').inert = m === 'results'; $('panel').inert = m !== 'results';
  placeWeek();
}

const coordName = (lat, lon) => `${deg(lat, 'N', 'S')}, ${deg(lon, 'E', 'W')}`;
// The address of what is on screen: the place, and the open pass if there is one.
const passKey = (p) => `${p.sat.l1.slice(2, 7).trim()}.${Math.round(p.t / 60000)}`;
function address(place = S.place) {
  const q = new URLSearchParams({ at: `${place.lat.toFixed(4)},${place.lon.toFixed(4)}`, name: place.name });
  if (S.selected && S.view === 'detail') q.set('pass', passKey(S.selected));
  return `?${q}`;
}
async function copyLink(b) {
  const url = new URL(address(), location.href).href, was = b.textContent;
  try { await navigator.clipboard.writeText(url); b.textContent = 'Link copied'; }
  catch { b.textContent = 'Copy it from the address bar'; }
  setTimeout(() => { b.textContent = was; }, 2200);
}
function showName(place, push) {
  history[push ? 'pushState' : 'replaceState'](null, '', address(place));
  document.title = `Overhead: ${place.name}`;
  $('title').textContent = place.name;
  $('place').value = place.where ? `${place.name}, ${place.where}` : place.name;
  $('strip-note').textContent = `Dark bands are night at ${place.name}. Times are in ${zone}. Point at the strip to wind the globe to that moment${small.matches ? '' : '; double-click the globe to move the pin'}.`;
}
// A pin dropped on the globe starts as coordinates and takes the name of the nearest place when it arrives.
function dropPin({ lat, lon }) {
  const place = { lat, lon, name: coordName(lat, lon) };
  selectPlace(place);
  img.nameAt(lat, lon).then((n) => { if (n && S.place === place) { Object.assign(place, n); showName(place, false); render(); } }).catch(() => {});
}

function selectPlace(place, { keepView = false, push = true } = {}) {
  const job = ++S.job;
  S.lapse?.stop();
  Object.assign(S, { place, passes: [], byId: new Map(), selected: null, hover: null, scrub: null, replay: null, view: 'list', progress: 0, archiveState: 'pending', lapse: null, shotKind: 'all', shotAt: 0, far: [] });
  S.startedAt = keepView ? -1e9 : performance.now();
  S.now = Date.now(); S.t0 = S.now - 7 * DAY; S.t1 = S.now + DAY;
  $('search-status').textContent = '';
  setMode('results');
  showName(place, push);
  renderChips();
  $('passes').dataset.sig = ''; $('panel').scrollTop = 0;
  strip.passes = S.passes; strip.selected = null; strip.setWindow(place, S.t0, S.now, S.t1);
  if (!calm.matches) strip.sweep(1500, keepView ? 0 : 900);

  globe.spin = 0;
  if (!keepView) { globe.clearRegion(); S.ping = performance.now() + 1500; globe.flyTo(aim(HOME_KM), 2400); }
  img.regionImage(place.lat, place.lon).then(({ img: im, box }) => { if (job === S.job) globe.setRegion(im, box); }).catch(() => {});

  S.archive = img.searchArchive(place.lat, place.lon, S.t0 - 20 * 60000, S.now).catch(() => { if (job === S.job) S.archiveState = 'failed'; return []; });
  worker.postMessage({ job, lat: place.lat, lon: place.lon, t0: S.t0, t1: S.t1, sats: S.sats.filter((s) => s.profile.kind !== 'geo').map(({ i, l1, l2, profile }) => ({ i, l1, l2, profile })) });
  emit('place', place);
  render();
}

worker.onmessage = ({ data }) => {
  if (data.job !== S.job) return;
  for (const raw of data.passes) {
    const sat = S.sats[raw.s], pr = sat.profile;
    if (pr.kind === 'side' && !raw.inSwath) continue;
    const dark = pr.kind !== 'crewed' && !pr.night && raw.sun < 0;
    const tier = pr.kind === 'crewed' || dark ? 'over' : pr.kind === 'steer' ? 'range' : 'probable';
    const p = { ...raw, sat, id: `${sat.i}.${raw.t}`, future: raw.t > S.now, dark, tier };
    S.passes.push(p); S.byId.set(p.id, p);
  }
  S.progress = data.done / data.total;
  if (data.done === data.total && S.wantPass) {
    const [id, min] = S.wantPass.split('.'); S.wantPass = null;
    const hit = S.passes.filter((p) => p.sat.l1.slice(2, 7).trim() === id && Math.abs(p.t - min * 60000) < 6 * 60000).sort((a, b) => Math.abs(a.t - min * 60000) - Math.abs(b.t - min * 60000))[0];
    if (hit) setTimeout(() => pick(hit), 0);
  }
  if (data.done === data.total) { S.doneAt = Math.max(performance.now(), S.startedAt + 900); confirmPictures(data.job); farFrames(data.job); S.passes.sort((a, b) => a.t - b.t); emit('done', S.passes); }
  render();
};

// The parked weather satellites never pass; they stare. Their newest frame, and one from the middle of each day this week.
async function farFrames(job) {
  const { lat, lon } = S.place, queue = [];
  for (const g of img.GEO) {
    const c = distanceKm(lat, lon, 0, g.lon) / R, el = Math.atan((Math.cos(c) - R / (R + 35786)) / Math.sin(c)) / RAD;
    if (el < 10) continue;
    const step = g.step * 60000, round = (t) => Math.floor(t / step) * step, newest = round(S.now - 45 * 60000);
    queue.push({ g, t: newest });
    for (let d = 0; d < 7; d++) { const t = round(Math.floor(S.now / DAY) * DAY - d * DAY + (12 - lon / 15) * 3600000); if (t < newest - 2 * 3600000 && t > S.t0) queue.push({ g, t }); }
  }
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.shift());) {
      const ok = await img.geoHasData(c.g, lat, lon, c.t).catch(() => false);
      if (job !== S.job) return;
      if (ok) { const { g, t } = c; S.far.push({ id: `far.${g.name}.${t}`, name: g.name, t, kind: 'far', rank: 4, shot: (px) => img.geoImage(g, lat, lon, t, px) }); render(); }
    }
  }));
}

// Upgrade passes to "photographed" where an archive holds the picture.
async function confirmPictures(job) {
  S.passes.sort((a, b) => a.t - b.t);
  const { lat, lon } = S.place;
  const items = await S.archive;
  if (job !== S.job) return;
  for (const p of S.passes) {
    const kind = p.sat.profile.archive;
    if (p.future || p.tier !== 'probable' || !['s2', 'landsat', 's1'].includes(kind)) continue;
    const key = img.norm(p.sat.name);
    const item = items.find((it) => it.kind === kind && it.platform === key && Math.abs(it.t - p.t) < 12 * 60000);
    if (item) { p.item = item; p.tier = 'photo'; }
  }
  if (S.archiveState === 'pending') S.archiveState = 'done';
  render();

  // Weather mosaics: one daytime pass per satellite per UTC day, the one nearest overhead.
  const best = new Map();
  for (const p of S.passes) {
    const layer = p.sat.profile.archive?.startsWith('gibs:') && p.sat.profile.archive.slice(5);
    if (!layer || p.future || p.sun < 8) continue;
    const date = new Date(p.t).toISOString().slice(0, 10), k = `${layer} ${date}`;
    if (!best.has(k) || best.get(k).p.km > p.km) best.set(k, { p, layer, date });
  }
  const queue = [...best.values()];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let c; (c = queue.pop());) {
      const ok = await img.gibsHasData(c.layer, lat, lon, c.date).catch(() => false);
      if (job !== S.job) return;
      if (ok) { c.p.tier = 'photo'; c.p.gibs = { layer: c.layer, date: c.date }; render(); }
    }
  }));
}

// ---------- rendering ----------
let queued = false;
function render() {
  if (queued) return; queued = true;
  requestAnimationFrame(() => { queued = false; renderSummary(); renderGallery(); renderChips(); strip.draw(); renderPanel(); paint(); });
}

function renderSummary() {
  const name = esc(S.place.name), past = S.passes.filter((p) => !p.future), soon = S.passes.length - past.length;
  let html;
  if (S.progress < 1) {
    html = `Replaying eight days of orbits for ${S.sats.length} satellites over ${name}…<span class="bar"><i style="width:${(S.progress * 100).toFixed(0)}%"></i></span>`;
  } else {
    const sats = new Set(past.map((p) => p.sat.i)).size, photos = past.filter((p) => p.tier === 'photo').length;
    const tail = S.archiveState === 'pending' ? 'Checking the archives for pictures…'
      : S.archiveState === 'failed' ? 'The image archives didn’t answer, so no pass could be confirmed as photographed. <button class="back" id="retry">Check again</button>'
      : photos ? `<span class="n-photo">${photos} ${photos === 1 ? 'pass' : 'passes'} left a picture you can look at.</span>` : 'None has left a public picture yet.';
    const k = calm.matches ? 1 : Math.max(0, Math.min(1, (performance.now() - S.doneAt) / 1200)), up = (n) => Math.round(n * (1 - Math.pow(1 - k, 3))).toLocaleString();
    if (k < 1) render();
    html = `<b>${up(sats)}</b> satellites had ${name} in view <b>${up(past.length)}</b> times in the last 7 days. ${tail} ${soon ? `Another ${soon} ${soon === 1 ? 'pass is' : 'passes are'} due in the next 24 hours.` : ''}`;
  }
  if (S.countHtml !== html) $('count').innerHTML = S.countHtml = html;
  const retry = $('retry'); if (retry) retry.onclick = () => selectPlace(S.place, { keepView: true, push: false });

  const { lat, lon } = S.place, up = [];
  for (const s of S.sats) {
    if (s.profile.kind !== 'geo') continue;
    const p = posAt(s, S.now); if (!p) continue;
    const g = distanceKm(lat, lon, p.lat, p.lon) / R, el = Math.atan((Math.cos(g) - R / (R + p.alt)) / Math.sin(g)) / RAD;
    if (el > 5) up.push({ name: s.display, el });
  }
  up.sort((a, b) => b.el - a.el);
  const geo = (up.length ? `Never out of view: ${up.slice(0, 6).map((u) => esc(u.name)).join(', ')}${up.length > 6 ? ` and ${up.length - 6} more` : ''}, weather satellites parked over the equator that photograph this whole side of the planet every few minutes. ` : '')
    + '<span class="more"><button class="back" id="lapse">See this place change year by year</button><button class="back" id="share">Copy a link to this place</button></span>';
  if (S.geoHtml !== geo) { $('geo').innerHTML = S.geoHtml = geo; $('lapse').onclick = openLapse; $('share').onclick = (ev) => copyLink(ev.currentTarget); }
}

// ---------- the pictures ----------
// Every picture the week left behind, sharpest first: the point of the whole exercise, so it leads the panel.
const KINDS = [['all', 'All'], ['detail', 'Detailed'], ['weather', 'Weather'], ['radar', 'Radar'], ['far', 'From afar']];
const photoKind = (p) => (p.gibs ? 'weather' : p.item.kind === 's1' ? 'radar' : 'detail');
const sharp = { s2: 0, landsat: 1, s1: 2 };
const shotOf = (p, px) => (p.item ? img.archiveImage(p.item, S.place.lat, S.place.lon, px) : img.gibsImage(p.gibs.layer, S.place.lat, S.place.lon, p.gibs.date, px));
const tabsHtml = (counts) => KINDS.filter(([k]) => counts[k]).map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${S.shotKind === k}">${l} <b>${counts[k]}</b></button>`).join('');
function shots() {
  const all = S.progress < 1 ? [] : S.passes.filter((p) => p.tier === 'photo' && !p.future)
    .map((p) => ({ id: p.id, name: p.sat.display, t: p.t, kind: photoKind(p), rank: sharp[p.item?.kind] ?? 3, pass: p, shot: (px) => shotOf(p, px) }));
  if (S.progress === 1) all.push(...S.far);
  const counts = { all: all.length }; for (const x of all) counts[x.kind] = (counts[x.kind] ?? 0) + 1;
  if (!counts[S.shotKind]) S.shotKind = 'all';
  const list = all.filter((x) => S.shotKind === 'all' || x.kind === S.shotKind).sort((a, b) => a.rank - b.rank || b.t - a.t);
  if (list.length) S.shotAt = ((S.shotAt % list.length) + list.length) % list.length;
  return { all, counts, list, p: list[S.shotAt] };
}
function renderGallery() {
  const el = $('gallery'), { all, counts, list, p } = shots();
  el.hidden = !all.length;
  renderViewer();
  if (el.hidden) { el.dataset.sig = ''; return; }
  const sig = [S.job, all.length, S.shotKind, p.id].join();
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  const shot = p.shot();
  el.innerHTML = `<div class="tabs" role="group" aria-label="Kinds of picture">${tabsHtml(counts)}</div>
    <button type="button" class="cover" data-id="${p.id}" aria-label="See this picture full screen"><img alt="Satellite picture of ${esc(S.place.name)} from ${esc(p.name)}, ${when(p.t)}" src="${esc(shot.src)}"><span class="here"></span></button>
    <div class="cap"><p><b>${esc(p.name)}</b>, ${dayName(p.t)} ${tf.format(p.t)}<br><span>${shot.km} km across${S.shotKind === 'all' && S.shotAt === 0 && p.rank < 3 ? ', the sharpest look this week' : ''}</span></p>
    ${list.length > 1 ? `<div class="nav"><button type="button" data-step="-1" aria-label="Previous picture">‹</button><span>${S.shotAt + 1} of ${list.length}</span><button type="button" data-step="1" aria-label="Next picture">›</button></div>` : ''}</div>`;
  const im = el.querySelector('img'); im.onload = () => im.classList.add('in'); if (im.complete) im.classList.add('in');
}
$('gallery').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.dataset.kind) { S.shotKind = b.dataset.kind; S.shotAt = 0; }
  else if (b.dataset.step) S.shotAt += +b.dataset.step;
  else { $('viewer').showModal(); return renderViewer(); }
  renderGallery();
  $('gallery').querySelector(b.dataset.kind ? `[data-kind="${b.dataset.kind}"]` : `[data-step="${b.dataset.step}"]`)?.focus();
});

// The same pictures, as large as the window allows.
function renderViewer() {
  const v = $('viewer'); if (!v.open) return;
  const { all, counts, list, p } = shots();
  if (!p) return v.close();
  const frame = [S.job, S.shotKind, list.map((x) => x.id).join('|'), all.length].join();
  if (v.dataset.frame !== frame) {
    v.dataset.frame = frame; v.dataset.sig = '';
    $('v-tabs').innerHTML = tabsHtml(counts);
    $('v-thumbs').innerHTML = list.map((x, i) => `<button type="button" data-at="${i}" aria-label="${esc(x.name)}, ${when(x.t)}"><img loading="lazy" alt="" src="${esc(x.shot(128).src)}"></button>`).join('');
  }
  if (v.dataset.sig === p.id) return;
  v.dataset.sig = p.id;
  const shot = p.shot(1280), im = $('v-img'), wait = $('v-wait');
  im.classList.remove('in'); wait.hidden = false; wait.textContent = 'Fetching the picture…';
  im.onload = () => { wait.hidden = true; im.classList.add('in'); };
  im.onerror = () => { wait.textContent = 'The archive didn’t send this picture. Step to another and come back to retry.'; };
  im.alt = `Satellite picture of ${S.place.name} from ${p.name}, ${when(p.t)}`; im.src = shot.src;
  $('v-pass').hidden = !p.pass;
  $('v-text').innerHTML = `<b>${esc(p.name)}</b>, ${dayName(p.t)} ${tf.format(p.t)}, picture ${S.shotAt + 1} of ${list.length}<br><span>${shot.km} km across, north up. ${shot.about}. The ring marks ${esc(S.place.name)}. ${shot.credit}.</span>`;
  $('v-thumbs').querySelectorAll('button').forEach((b, i) => { b.setAttribute('aria-current', i === S.shotAt); if (i === S.shotAt) b.scrollIntoView({ block: 'nearest', inline: 'center' }); });
}
$('viewer').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.id === 'v-close') return $('viewer').close();
  if (b.id === 'v-pass') { const p = shots().p; $('viewer').close(); return pick(p.pass); }
  if (b.dataset.kind) { S.shotKind = b.dataset.kind; S.shotAt = 0; }
  else if (b.dataset.step) S.shotAt += +b.dataset.step;
  else if (b.dataset.at) S.shotAt = +b.dataset.at;
  renderGallery();
  if (b.dataset.kind) $('v-tabs').querySelector(`[data-kind="${b.dataset.kind}"]`)?.focus();
});
$('viewer').addEventListener('keydown', (ev) => {
  const d = { ArrowLeft: -1, ArrowRight: 1 }[ev.key]; if (!d) return;
  ev.preventDefault(); S.shotAt += d; renderGallery();
});

function renderChips() {
  const counts = {}; for (const p of S.passes) counts[p.tier] = (counts[p.tier] ?? 0) + 1;
  const sig = TIERS.map((t) => `${counts[t.key] ?? 0}${S.on[t.key]}`).join();
  if ($('chips').dataset.sig === sig) return;
  $('chips').dataset.sig = sig;
  $('chips').innerHTML = TIERS.map((t) => `<button type="button" class="chip" data-tier="${t.key}" aria-pressed="${S.on[t.key]}" style="--c:${t.color}"><i></i>${t.label} <b>${(counts[t.key] ?? 0).toLocaleString()}</b></button>`).join('');
}
$('chips').addEventListener('click', (ev) => { const b = ev.target.closest('.chip'); if (!b) return; S.on[b.dataset.tier] = !S.on[b.dataset.tier]; render(); });

const sensorWord = (p) => p.tier === 'photo' ? 'picture' : { optical: p.dark ? 'camera, in the dark' : 'camera', radar: 'radar', weather: 'weather imager', crew: 'crewed' }[p.sat.profile.sensor];

function renderPanel() {
  const el = $('passes');
  $('panel').dataset.view = S.view;
  if (S.view === 'detail') { el.dataset.sig = ''; if (el.dataset.showing !== S.selected.id + S.selected.tier) renderDetail(el); return; }
  if (S.view === 'lapse') { el.dataset.sig = ''; return; }
  // The list is long; rebuild it only when what it shows has changed.
  const sig = [S.job, S.passes.length, S.progress < 1, S.passes.filter((p) => p.tier === 'photo').length, ...TIERS.map((t) => S.on[t.key])].join();
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig; el.dataset.showing = '';
  const shown = S.progress < 1 ? [] : S.passes.filter((p) => S.on[p.tier]);
  el.classList.toggle('fresh', shown.length > 0 && S.listed !== S.job);
  if (shown.length) S.listed = S.job;
  if (!shown.length) { el.innerHTML = `<p class="empty">${S.progress < 1 ? 'Working through the orbits…' : S.passes.length ? 'Every kind of pass is switched off. Switch one back on above the strip.' : 'Nothing in the catalogue came within reach of this place this week. That is rare; check the coordinates.'}</p>`; return; }
  const row = (p, i) => `<button type="button" class="row" data-id="${p.id}" data-tier="${p.tier}" style="--c:${TIER[p.tier].color};--i:${Math.min(i, 20)}"><i></i><span>${tf.format(p.t)}</span><span class="nm">${esc(p.sat.display)}</span><span class="ty">${sensorWord(p)}</span></button>`;
  const group = (title, note, list) => `<div class="group"><h3 class="day">${title} <span>${note}</span></h3>${list.map(row).join('')}</div>`;
  const soon = shown.filter((p) => p.future), past = shown.filter((p) => !p.future).reverse();
  const days = new Map(); for (const p of past) { const k = dayKey(p.t); if (!days.has(k)) days.set(k, []); days.get(k).push(p); }
  const n = (list) => `${list.length} ${list.length === 1 ? 'pass' : 'passes'}`;
  el.innerHTML = (soon.length ? group('Coming up', `next 24 hours, ${n(soon)}`, soon) : '') + [...days.values()].map((list) => group(dayName(list[0].t), n(list), list)).join('');
}
$('passes').addEventListener('click', (ev) => {
  const row = ev.target.closest('.row'); if (row) return pick(S.byId.get(row.dataset.id));
  if (ev.target.closest('.to-list')) backToList();
});

// ---------- one pass ----------
function pick(p) {
  if (!p) return;
  if (S.view === 'list') S.listScroll = $('panel').scrollTop;
  S.selected = p; S.view = 'detail'; S.scrub = null; S.hover = null; S.replay = null; strip.selected = p;
  globe.flyTo(aim(), 1000);
  history.replaceState(null, '', address());
  renderPanel(); render();
  $('panel').scrollTop = 0;
}
function backToList() {
  S.lapse?.stop(); S.lapse = null;
  S.selected = null; S.view = 'list'; S.replay = null; S.scrub = null; strip.selected = null;
  history.replaceState(null, '', address());
  globe.flyTo(aim(), 800);
  $('passes').dataset.sig = ''; renderPanel(); render();
  $('panel').scrollTop = S.listScroll ?? 0;
}

function verdict(p) {
  const pr = p.sat.profile, place = esc(S.place.name), f = p.future;
  const noun = { radar: 'radar', weather: 'imager', optical: 'camera' }[pr.sensor];
  if (p.tier === 'photo') return `<b>Photographed.</b> A picture of ${place} from this pass is in a public archive. It’s below.`;
  if (p.tier === 'probable') {
    const why = f ? '' : pr.archive ? ' No public picture has turned up yet; archives publish hours to days after a pass.' : /Planet/.test(pr.who ?? '') ? ' Planet sells its pictures rather than publishing them.' : ' Its pictures aren’t in the archives searched here.';
    return `<b>${f ? 'Will probably photograph' : 'Probably photographed'} ${place}.</b> Its ${noun} never switches off, and the place ${f ? 'will be' : 'was'} inside its view.${why}`;
  }
  if (p.tier === 'range') return `<b>In range.</b> ${place} ${f ? 'will be' : 'was'} close enough for its ${noun} to be aimed here. Only ${esc(pr.who ?? 'its operator')} ${f ? 'will know whether it is' : 'knows whether it was'}.`;
  if (p.dark) return `<b>${f ? 'Will fly' : 'Flew'} over in the dark.</b> Its camera needs daylight, so it ${f ? 'will see' : 'saw'} nothing.`;
  return `<b>${f ? 'Will fly' : 'Flew'} over.</b> It ${f ? 'will cross' : 'crossed'} your sky ${Math.round(p.el)}° above the horizon. Nothing on board is known to survey the ground.`;
}

function renderDetail(el) {
  const p = S.selected, pr = p.sat.profile, { lat, lon } = S.place;
  el.dataset.showing = p.id + p.tier;
  const sub = posAt(p.sat, p.t), secs = Math.round((p.t1 - p.t0) / 1000);
  const facts = [
    ['When', `${dayName(p.t)}, ${tfs.format(p.t)}`],
    ['Closest point', p.km < 15 ? 'Directly overhead' : `${Math.round(p.km).toLocaleString()} km to the ${compass(bearing(lat, lon, sub.lat, sub.lon))}`],
    ['Height', `${Math.round(p.alt).toLocaleString()} km`],
    ['In your sky', `${Math.round(p.el)}° above the horizon`],
    ['Heading', compass(p.hdg)],
    ['Light', p.sun > 0 ? 'Daylight' : p.sun > -6 ? 'Twilight' : 'Night'],
    [pr.kind === 'crewed' ? 'Above your horizon for' : 'Had you in reach for', secs >= 90 ? `${Math.floor(secs / 60)} min ${secs % 60} s` : `${secs} s`],
  ];
  const shot = p.item ? img.archiveImage(p.item, lat, lon) : p.gibs ? img.gibsImage(p.gibs.layer, lat, lon, p.gibs.date) : null;
  el.innerHTML = `<article class="detail">
    <button type="button" class="back to-list">All passes</button>
    <h2>${esc(p.sat.display)}</h2>
    ${pr.who ? `<p class="who">${esc(pr.who)}</p>` : ''}
    <p class="verdict" style="--c:${TIER[p.tier].color}">${verdict(p)}</p>
    <p class="what">${esc(pr.what)}</p>
    <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    <div class="actions"><button type="button" class="btn solid" id="replay">Replay the pass</button><button type="button" class="btn" id="share-pass">Copy a link to this pass</button></div>
    ${shot ? `<figure class="shot"><div class="frame" style="--hdg:${p.hdg.toFixed(0)}deg"><p class="wait">Fetching the picture…</p><img alt="Satellite picture of ${esc(S.place.name)} from ${esc(p.sat.display)}, ${when(p.t)}"><span class="here"></span></div>
      <figcaption><b>${shot.km} km across, north up.</b> ${shot.about}. The ring marks ${esc(S.place.name)}. <span id="cloud"></span><br>${shot.credit}${p.item ? `. Scene ${esc(p.item.id)}` : ''}.</figcaption></figure>` : ''}
  </article>`;
  $('replay').onclick = () => replay(p);
  $('share-pass').onclick = (ev) => copyLink(ev.currentTarget);
  if (shot) {
    const im = el.querySelector('.frame img'), wait = el.querySelector('.wait');
    im.onload = () => { wait.hidden = true; im.classList.add('developing'); };
    im.onerror = () => { wait.textContent = 'The archive didn’t send the picture. Go back and open the pass again to retry.'; };
    im.src = shot.src;
    if (p.item?.kind === 's2') img.cloudAt(p.item, lat, lon).then((c) => { const out = $('cloud'); if (c && out && S.selected === p) out.textContent = c.clear ? `Sentinel-2’s own classifier marks your spot as clear (${c.label}).` : `Sentinel-2’s own classifier marks your spot as under ${c.label}.`; }).catch(() => {});
  }
}

function replay(p) {
  const f = fullTrack(p), im = document.querySelector('.frame img');
  const develop = () => { if (im?.complete) { im.classList.remove('developing'); void im.offsetWidth; im.classList.add('developing'); } };
  if (calm.matches) { develop(); return; }
  const start = performance.now(), dur = 6500, run = (S.replay = { rate: (f.b - f.a) / dur });
  im?.classList.remove('developing'); if (im) im.style.setProperty('--dev', '-3%');
  const step = (now) => {
    if (S.replay !== run || S.selected !== p) return;
    const k = Math.min(1, (now - start) / dur);
    S.scrub = f.a + (f.b - f.a) * k; paint();
    if (k < 1) return requestAnimationFrame(step);
    S.replay = null; S.scrub = null; paint();
    if (im) { im.style.removeProperty('--dev'); develop(); }
  };
  requestAnimationFrame(step);
}

// ---------- year by year ----------
function openLapse() {
  S.lapse?.stop();
  const { lat, lon, name } = S.place, el = $('passes'), ctl = new AbortController(), frames = [];
  if (S.view === 'list') S.listScroll = $('panel').scrollTop;
  S.view = 'lapse'; $('panel').dataset.view = 'lapse'; S.selected = null; strip.selected = null; el.dataset.showing = 'lapse'; el.dataset.sig = '';
  el.innerHTML = `<article class="detail">
    <button type="button" class="back to-list">All passes</button>
    <h2>${esc(name)}, year by year</h2>
    <p class="what">One clear Sentinel-2 picture a year, each taken around this time of year, always the same 10 km square.</p>
    <figure class="shot"><div class="frame"><p class="wait" id="lapse-wait">Looking for a clear picture from each year…</p><img id="lapse-img" alt="" hidden><span class="here"></span></div>
      <div class="lapse-ctl"><button type="button" class="btn" id="lapse-play" disabled>Pause</button><input type="range" id="lapse-range" min="0" max="0" value="0" aria-label="Year" disabled><span class="lapse-year" id="lapse-year"></span></div>
      <div class="lapse-save"><button type="button" class="btn" id="lapse-save">Save as video</button><span id="lapse-note" role="status"></span></div>
      <figcaption>Contains modified Copernicus Sentinel data, via Microsoft Planetary Computer.</figcaption></figure>
  </article>`;
  let at = 0, playing = !calm.matches, timer = null;
  const show = (i) => {
    at = i; const f = frames[i]; if (!f) return;
    const im = $('lapse-img'); im.src = f.src; im.hidden = false; im.alt = `${name} from Sentinel-2 in ${f.year}`;
    $('lapse-wait').hidden = true; $('lapse-year').textContent = f.year; $('lapse-range').value = i;
  };
  const tick = () => { const ready = frames.filter((f) => f.ready); if (playing && ready.length > 1) { let i = at; do { i = (i + 1) % frames.length; } while (!frames[i].ready); show(i); } };
  timer = setInterval(tick, 1100);
  S.lapse = { stop: () => { clearInterval(timer); ctl.abort(); } }; // aborting also ends a video being recorded
  $('lapse-save').onclick = () => saveLapseVideo({ button: $('lapse-save'), note: $('lapse-note'), frames, name, signal: ctl.signal });
  $('lapse-play').onclick = () => { playing = !playing; $('lapse-play').textContent = playing ? 'Pause' : 'Play'; };
  $('lapse-play').textContent = playing ? 'Pause' : 'Play';
  $('lapse-range').oninput = (ev) => { playing = false; $('lapse-play').textContent = 'Play'; show(+ev.target.value); };
  img.yearlyFrames(lat, lon, (f) => {
    const pre = new Image(); pre.crossOrigin = 'anonymous'; pre.onload = () => { f.ready = true; if (frames.filter((x) => x.ready).length === 1) show(frames.indexOf(f)); }; pre.src = f.src;
    frames.push(f); frames.sort((a, b) => a.year - b.year);
    const r = $('lapse-range'); if (!r) return;
    r.max = frames.length - 1; r.disabled = $('lapse-play').disabled = frames.length < 2;
    at = Math.max(0, frames.findIndex((x) => x.year === +$('lapse-year').textContent)); r.value = at;
  }, ctl.signal).then(() => { if (!frames.length && $('lapse-wait')) $('lapse-wait').textContent = 'No clear Sentinel-2 picture of this place turned up. Sentinel-2 photographs land and coasts, not open ocean.'; })
    .catch((err) => { if (err.name !== 'AbortError' && $('lapse-wait')) $('lapse-wait').textContent = 'The archive didn’t answer. Go back and try again.'; });
  globe.flyTo(aim(), 1000);
  $('panel').scrollTop = 0;
  paint();
}

// ---------- search ----------
const input = $('place'), list = $('suggest'), status = $('search-status');
let hits = [], cursor = -1, lookup = null, timer = null;
const coords = (text) => { const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/); if (!m) return null; const lat = +m[1], lon = +m[2]; return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` } : null; };
function showHits() {
  list.hidden = !hits.length; input.setAttribute('aria-expanded', String(!!hits.length));
  list.innerHTML = hits.map((h, i) => `<li role="option" id="hit-${i}" aria-selected="${i === cursor}" data-i="${i}">${esc(h.name)} <span>${esc(h.where)}</span></li>`).join('');
  if (cursor >= 0) input.setAttribute('aria-activedescendant', `hit-${cursor}`); else input.removeAttribute('aria-activedescendant');
}
const closeHits = () => { hits = []; cursor = -1; showHits(); };
// Cities come from a list bundled with the page (src/places.js), fetched the first time the box is used.
// The network place search (Photon) is asked only when the list has no good answer.
let atlas = null, atlasLoad = null, settled = '';
const cities = () => (atlasLoad ??= import('./places.js').then((m) => m.load().then(() => {
  atlas = m;
  if (document.activeElement === input && input.value.trim()) input.dispatchEvent(new Event('input')); // typed while it loaded
  return m;
})).catch(() => { atlasLoad = null; return null; }));
const addressLike = (text) => /\d/.test(text) || /\b(street|road|avenue|boulevard|lane|drive|square|plaza|airport|station|university|college|school|hospital|museum|park|bridge|tower|mount|mountain|lake|river|island|beach|stadium|castle|cathedral|church|temple|mosque|palace|harbou?r|national|forest|valley|canyon|volcano|glacier|desert|rue|calle|strasse|via|piazza)\b/i.test(text);
// What the bundled list says, and whether that is good enough to skip the network: the whole name of a
// city, or the start of one when the text does not read like an address or a landmark.
function nearby(text) {
  const { hits: near, best } = atlas ? atlas.match(text, 6) : { hits: [], best: 9 };
  return { near, good: near.length > 0 && (best === 0 || (best <= 2 && !addressLike(text))) };
}
const merge = (first, rest) => { const seen = new Set(); return [...first, ...rest].filter((h) => { const k = `${h.name}|${h.lat.toFixed(1)}|${h.lon.toFixed(1)}`; return !seen.has(k) && seen.add(k); }).slice(0, 6); };
async function find(text) {
  lookup?.abort(); lookup = new AbortController(); const { signal } = lookup;
  if (!atlas) await Promise.race([cities(), new Promise((r) => setTimeout(r, 2500))]);
  const { near, good } = nearby(text);
  if (good) return near;
  try { return merge(await img.geocode(text, signal), near); }
  catch (err) { if (near.length && err.name !== 'AbortError') return near; throw err; } // the list still has an answer
}
input.addEventListener('focus', cities);
input.addEventListener('input', () => {
  clearTimeout(timer); lookup?.abort(); status.textContent = ''; settled = '';
  const text = input.value.trim();
  if (text.length < 2 || coords(text)) return closeHits();
  const { near, good } = nearby(text);
  hits = near; cursor = -1; showHits();
  if (good) { settled = text; return; }
  if (text.length < 3) return;
  const ask = () => timer = setTimeout(async () => {
    try {
      lookup = new AbortController();
      const far = await img.geocode(text, lookup.signal);
      if (input.value.trim() !== text || cursor >= 0) return;
      hits = merge(far, nearby(text).near); settled = text; showHits();
    } catch { /* typing on; errors surface on submit */ }
  }, 300);
  // While the list is still arriving, wait for it (it asks again once loaded) rather than send every word out. Only if it can't load does typing go to the network.
  if (atlas) ask(); else cities().then((m) => { if (!m && input.value.trim() === text) ask(); });
});
input.addEventListener('keydown', (ev) => {
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { if (!hits.length) return; ev.preventDefault(); cursor += ev.key === 'ArrowDown' ? 1 : -1; if (cursor >= hits.length) cursor = -1; if (cursor < -1) cursor = hits.length - 1; showHits(); }
  else if (ev.key === 'Escape') closeHits();
});
list.addEventListener('pointerdown', (ev) => { const li = ev.target.closest('li'); if (!li) return; ev.preventDefault(); const h = hits[+li.dataset.i]; closeHits(); selectPlace(h); });
input.addEventListener('blur', () => setTimeout(closeHits, 120));
$('search').addEventListener('submit', async (ev) => {
  ev.preventDefault(); clearTimeout(timer);
  const text = input.value.trim(); if (!text) { status.textContent = 'Type a place first.'; return; }
  const direct = coords(text) ?? (cursor >= 0 ? hits[cursor] : null);
  if (direct) { closeHits(); return selectPlace(direct); }
  try {
    const found = hits.length && settled === text ? hits : await find(text);
    closeHits();
    if (found[0]) selectPlace(found[0]); else status.textContent = `No place found for “${text}”. Check the spelling, or enter coordinates like 38.72, -9.14.`;
  } catch (err) { if (err.name !== 'AbortError') status.textContent = 'The place search didn’t answer. Enter coordinates instead, like 38.72, -9.14.'; }
});
$('locate').onclick = () => {
  if (!navigator.geolocation) { status.textContent = 'This browser can’t share a location. Type a place instead.'; return; }
  status.textContent = 'Asking your browser where you are…';
  navigator.geolocation.getCurrentPosition(
    ({ coords: c }) => selectPlace({ lat: c.latitude, lon: c.longitude, name: 'Your location' }),
    () => { status.textContent = 'Your browser didn’t share a location. Type a place instead.'; },
    { maximumAge: 600000, timeout: 15000 });
};
for (const s of SAMPLES) { const b = document.createElement('button'); b.type = 'button'; b.textContent = s.name; b.onclick = () => selectPlace(s); $('samples').append(b); }

// ---------- boot ----------
$('terms').innerHTML = TIERS.map((t) => `<div><dt style="--c:${t.color}"><i></i>${t.label}</dt><dd>${t.def}</dd></div>`).join('');

function fromUrl() {
  const q = new URLSearchParams(location.search), at = coords(q.get('at') ?? '');
  if (at) { S.wantPass = /^\d{1,6}\.\d{6,9}$/.test(q.get('pass') ?? '') ? q.get('pass') : null; return selectPlace({ ...at, name: q.get('name')?.slice(0, 80) || at.name }, { push: false }); }
  if (S.place) location.reload();
}
addEventListener('popstate', fromUrl);

$('about-open').onclick = () => $('about').showModal();
$('about-close').onclick = () => $('about').close();
$('about').addEventListener('click', (ev) => { if (ev.target === $('about')) $('about').close(); });
addEventListener('keydown', (ev) => { if (ev.key === '/' && mode() === 'landing' && document.activeElement !== input) { ev.preventDefault(); input.focus(); } });

for (const [file, use] of [['data/earth-4k.jpg', (im) => globe.setEarth(im)], ['data/night-4k.jpg', (im) => globe.setNight(im)]]) {
  const im = new Image(); im.onload = () => use(im); im.src = file;
}
// A recent day's real clouds, laid over the day side once they arrive; without them the globe is simply clear.
loadClouds().then((m) => m && globe.setClouds(m.data, m.w, m.h));
// Open on the evening edge: daylight on one limb, city lights across the rest.
globe.view.lat = 24; globe.view.lon = subsolar(Date.now()).lon + 68;
globe.flyTo(aim(), 0);
globe.spin = calm.matches ? 0 : 1.6;
let tap = 0;
globe.onpin = (at) => { const now = performance.now(); if (mode() === 'landing' || now - tap < 400) dropPin(at); tap = now; };
$('panel').inert = true;

// ---------- features ----------
// Each lives in src/features and gets this handle on the app. Events: 'place' (a place was chosen), 'done' (its passes are all in), 'catalog'.
const listeners = {};
function emit(name, arg) { for (const f of listeners[name] ?? []) { try { f(arg); } catch (err) { console.error(err); } } }
const api = { S, $, esc, css, calm, small, mode, globe, strip, img, TIERS, TIER, tf, tfs, df, dayName, when, zone, posAt, layers,
  pick, render, paint, selectPlace, backToList, address, copyLink, aim, on: (name, f) => (listeners[name] ??= []).push(f) };
for (const f of [live, visible, compare, alerts]) f(api);

loadCatalog().then(() => {
  swarm.w.postMessage({ type: 'load', url: new URL('../data/swarm.tle', import.meta.url).href, tracked: S.sats.map((s) => s.l1.slice(2, 7)) });
  emit('catalog', S.sats);
  fromUrl();
}).catch(() => { $('orbits').textContent = 'The satellite catalogue didn’t load. Reload the page to try again.'; });
