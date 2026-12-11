// The pass search in src/passes.js against a brute-force reference that steps
// every satellite one second at a time and shares none of the search's logic.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { twoline2satrec, sgp4 } from '../vendor/satellite.es.js';
import { classify, reachKm, meanAltitude } from '../src/catalog.js';
import { R, RAD, DAY, gmst, epochMs, geocentric } from '../src/geo.js';
import { findPasses, satPasses, makePlace, rateBound, rateAtRadius, reachAngle, W_EARTH, MIN_ALT_KM } from '../src/passes.js';

const cat = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const NOW = Date.parse(cat.fetchedAt);
const SATS = [];
cat.sats.forEach(([name, l1, l2]) => {
  const profile = classify(name, l2);
  if (profile && profile.kind !== 'geo') SATS.push({ i: SATS.length, name, l1, l2, profile });
});
const el = (s) => ({ e: parseFloat('0.' + s.l2.slice(26, 33)), inc: parseFloat(s.l2.slice(8, 16)), n: parseFloat(s.l2.slice(52, 63)) });
const most = (f) => SATS.slice().sort((a, b) => f(el(b)) - f(el(a)))[0];
const named = (re) => SATS.find((s) => re.test(s.name));

// A dozen real satellites chosen to differ: both crewed stations (wide reach, mid
// inclination), wide and narrow fixed swaths, the side-looking radar, pointable
// cameras, and the catalogue's extremes of eccentricity, height and inclination.
const PICKED = [...new Set([
  named(/^ISS \(ZARYA\)/), named(/^CSS \(TIANHE\)/), named(/^NOAA 20/), named(/^SENTINEL-2A/), named(/^SENTINEL-1A/),
  named(/^LANDSAT 9/), named(/^WORLDVIEW-3/), named(/^FLOCK/), named(/^ICEYE/), named(/^TERRA$/),
  most((x) => x.e), most((x) => x.n), most((x) => -x.n), most((x) => -x.inc), most((x) => x.inc),
].filter(Boolean))];

// Two made-up element sets the shipped catalogue has no like of: eccentric
// orbits with perigees near 200 km, where the angular rate at perigee is highest.
const ISS = named(/^ISS \(ZARYA\)/);
const synth = (name, inc, e, argp, n, profile, bstar) => ({
  i: 900, name, profile,
  l1: bstar ? ISS.l1.slice(0, 53) + bstar + ISS.l1.slice(61) : ISS.l1,
  l2: ISS.l2.slice(0, 8) + inc + ISS.l2.slice(16, 26) + e + ' ' + argp + ISS.l2.slice(42, 52) + n + ISS.l2.slice(63),
});
const ECCENTRIC = [
  synth('ECC-POLAR', ' 97.5000', '2000000', ' 90.0000', '11.60000000', { kind: 'swath', half: 300 }),
  synth('ECC-RETRO', '170.0000', '1500000', '  0.0000', '12.90000000', { kind: 'swath', half: 13 }),
];

const PLACES = [
  ['Lisbon', 38.7223, -9.1393],
  ['Longyearbyen', 78.2232, 15.6267],
  ['Alert', 82.5, -62.3],          // poleward of most sun-synchronous ground tracks
  ['Equator', 0, -78.5],
  ['South Pole', -90, 0],
  ['Sydney', -33.8688, 151.2093],
];

// ---- brute-force reference -------------------------------------------------

// Satellite direction once a second, inertial frame. NaN where SGP4 gives
// nothing or puts the satellite below the re-entry floor.
function track(sat, from, to) {
  const rec = twoline2satrec(sat.l1, sat.l2), ep = epochMs(rec);
  const n = Math.round((to - from) / 1000) + 1, u = new Float64Array(3 * n);
  for (let k = 0; k < n; k++) {
    const pv = sgp4(rec, (from + 1000 * k - ep) / 60000), p = pv && pv.position;
    const r = p ? Math.hypot(p.x, p.y, p.z) : NaN;
    if (!(r >= R + MIN_ALT_KM)) { u[3 * k] = NaN; continue; }
    u[3 * k] = p.x / r; u[3 * k + 1] = p.y / r; u[3 * k + 2] = p.z / r;
  }
  return { u, n, from };
}

// Central angle to the place at each of those seconds.
function angles(tr, lat, lon) {
  const phi = geocentric(lat), c = Math.cos(phi), s = Math.sin(phi), a = new Float64Array(tr.n);
  for (let k = 0; k < tr.n; k++) {
    const th = gmst(tr.from + 1000 * k) + lon * RAD;
    a[k] = Math.acos(Math.max(-1, Math.min(1, tr.u[3 * k] * c * Math.cos(th) + tr.u[3 * k + 1] * c * Math.sin(th) + tr.u[3 * k + 2] * s)));
  }
  return a;
}

// Every local minimum of the samples, refined by a parabola through three
// points. For those in reach, the entry and exit by walking outward a second at
// a time and interpolating the last step. `edge` is how far the minimum is from
// the reach limit; a minimum within 6 m of it can fairly go either way.
function reference(a, from, thr) {
  const out = [];
  for (let k = 1; k < a.length - 1; k++) {
    if (!(a[k] < a[k - 1] && a[k] <= a[k + 1])) continue;
    const den = a[k - 1] - 2 * a[k] + a[k + 1], off = den > 0 ? 0.5 * (a[k - 1] - a[k + 1]) / den : 0;
    const min = a[k] - 0.25 * (a[k - 1] - a[k + 1]) * off;
    const p = { t: from + 1000 * (k + off), ang: min, edge: Math.abs(min - thr), in: min <= thr, t0: NaN, t1: NaN };
    if (p.in && a[k] <= thr) {
      let i = k; while (i > 0 && a[i] <= thr) i--;
      if (a[i] > thr) p.t0 = from + 1000 * (i + (a[i] - thr) / (a[i] - a[i + 1]));
      let j = k; while (j < a.length - 1 && a[j] <= thr) j++;
      if (a[j] > thr) p.t1 = from + 1000 * (j - (a[j] - thr) / (a[j] - a[j - 1]));
    }
    out.push(p);
  }
  return out;
}

const FUZZ = 1e-6;   // radians: 6 m on the ground
const PAD = 3600000; // the reference looks an hour either side of the window
const T0 = NOW - 1.25 * DAY, T1 = NOW + 0.75 * DAY;

// Compare the search with the reference for one satellite and place. Returns
// the worst timing differences seen; throws on a missing or invented pass.
function compare(sat, tr, [name, lat, lon], t0, t1) {
  const thr = reachAngle(sat.profile, sat.l2);
  const all = reference(angles(tr, lat, lon), tr.from, thr);
  const want = all.filter((p) => p.in && p.t >= t0 && p.t <= t1);
  const got = satPasses(sat, makePlace(lat, lon), t0, t1);
  const where = `${sat.name} over ${name}`;
  const used = new Set();
  const worst = { n: 0, tc: 0, edge: 0, km: 0 };
  for (const r of want) {
    const g = got.find((p) => !used.has(p) && Math.abs(p.t - r.t) < 5000);
    const certain = r.edge > FUZZ && r.t > t0 + 1000 && r.t < t1 - 1000;
    if (!g) { assert.ok(!certain, `missed a pass: ${where} at ${new Date(r.t).toISOString()}, ${(r.ang * R).toFixed(2)} km`); continue; }
    used.add(g); worst.n++;
    worst.tc = Math.max(worst.tc, Math.abs(g.t - r.t));
    // Straight overhead the angle has a kink that three one-second samples cannot fit; compare distance elsewhere.
    if (r.ang * R > 50) worst.km = Math.max(worst.km, Math.abs(g.km - r.ang * R));
    if (r.t0 === r.t0) worst.edge = Math.max(worst.edge, Math.abs(g.t0 - r.t0));
    if (r.t1 === r.t1) worst.edge = Math.max(worst.edge, Math.abs(g.t1 - r.t1));
    assert.ok(Math.abs(g.t - r.t) <= 1000, `closest approach off by ${g.t - r.t} ms: ${where}`);
    if (r.t0 === r.t0) assert.ok(Math.abs(g.t0 - r.t0) <= 2000, `entry off by ${g.t0 - r.t0} ms: ${where}`);
    if (r.t1 === r.t1) assert.ok(Math.abs(g.t1 - r.t1) <= 2000, `exit off by ${g.t1 - r.t1} ms: ${where}`);
  }
  for (const g of got) {
    if (used.has(g)) continue;
    const r = all.find((p) => Math.abs(p.t - g.t) < 5000);
    const excusable = r && (r.edge <= FUZZ || r.t <= t0 + 1000 || r.t >= t1 - 1000);
    assert.ok(excusable, `invented a pass: ${where} at ${new Date(g.t).toISOString()}, ${g.km.toFixed(2)} km`);
  }
  return worst;
}

test('the selection really is varied', () => {
  assert.ok(PICKED.length >= 12, `only ${PICKED.length} satellites picked`);
  const kinds = new Set(PICKED.map((s) => s.profile.kind));
  for (const k of ['swath', 'side', 'steer', 'crewed']) assert.ok(kinds.has(k), `no ${k} satellite picked`);
  const reach = PICKED.map((s) => reachKm(s.profile, meanAltitude(s.l2)));
  assert.ok(Math.min(...reach) < 20 && Math.max(...reach) > 1300, 'reach spans narrow to wide');
  assert.ok(PLACES.some((p) => Math.abs(p[1]) > 70) && PLACES.some((p) => p[1] === 0));
});

test('agrees with one-second brute force: real satellites, two days, six places', (t) => {
  const total = { n: 0, tc: 0, edge: 0, km: 0 };
  let fastest = 0;
  for (const sat of PICKED) {
    const tr = track(sat, T0 - PAD, T1 + PAD);
    for (const place of PLACES) {
      const w = compare(sat, tr, place, T0, T1);
      total.n += w.n; total.tc = Math.max(total.tc, w.tc); total.edge = Math.max(total.edge, w.edge); total.km = Math.max(total.km, w.km);
    }
    // While here: the central angle never moved faster than the bound the search relies on.
    const rec = twoline2satrec(sat.l1, sat.l2), bound = rateBound(rec.no / 60, rec.ecco);
    for (const [, lat, lon] of PLACES) {
      const a = angles(tr, lat, lon), L = bound + W_EARTH * Math.cos(geocentric(lat));
      let top = 0;
      for (let k = 1; k < a.length; k++) top = Math.max(top, Math.abs(a[k] - a[k - 1]));
      assert.ok(top <= L, `${sat.name}: central angle moved ${top} rad/s, bound ${L}`);
      fastest = Math.max(fastest, top / L);
    }
  }
  assert.ok(total.n > 300, `only ${total.n} passes compared`);
  t.diagnostic(`${PICKED.length} satellites x ${PLACES.length} places x 2 days: ${total.n} passes, none missed, none invented`);
  t.diagnostic(`worst differences: closest approach ${total.tc.toFixed(0)} ms, entry/exit ${total.edge.toFixed(0)} ms, distance ${(total.km * 1000).toFixed(1)} m`);
  t.diagnostic(`fastest central-angle rate seen was ${(fastest * 100).toFixed(1)}% of the bound`);
});

test('agrees with brute force on eccentric low-perigee orbits, where the rate is highest', (t) => {
  let n = 0, fastest = 0, raw = 0;
  for (const sat of ECCENTRIC) {
    const tr = track(sat, T0 - PAD, T1 + PAD);
    const rec = twoline2satrec(sat.l1, sat.l2), bound = rateBound(rec.no / 60, rec.ecco);
    for (const profile of [{ kind: 'swath', half: 13 }, { kind: 'swath', half: 300 }, { kind: 'swath', half: 1500 }]) {
      for (const place of PLACES) n += compare({ ...sat, profile }, tr, place, T0, T1).n;
    }
    for (const [, lat, lon] of PLACES) {
      const a = angles(tr, lat, lon), L = bound + W_EARTH * Math.cos(geocentric(lat));
      for (let k = 1; k < a.length; k++) { const d = Math.abs(a[k] - a[k - 1]); raw = Math.max(raw, d); fastest = Math.max(fastest, d / L); }
    }
  }
  assert.ok(n > 100, `only ${n} passes compared`);
  assert.ok(fastest <= 1, `central angle outran the bound: ${fastest}`);
  // The fixed 0.0013 rad/s the search used to assume is not a bound for such orbits.
  assert.ok(raw > 0.0013, `expected these orbits to exceed 0.0013 rad/s, saw ${raw}`);
  t.diagnostic(`${n} passes; fastest rate ${raw.toFixed(6)} rad/s, ${(fastest * 100).toFixed(1)}% of the per-satellite bound`);
});

test('window edges: a pass belongs to the window that holds its closest approach', () => {
  const sat = named(/^NOAA 20/), [name, lat, lon] = PLACES[0], place = makePlace(lat, lon);
  const base = satPasses(sat, place, T0, T1);
  assert.ok(base.length >= 3);
  const p = base[1];
  assert.ok(p.t1 - p.t0 > 60000, 'a pass long enough to cut into');
  const has = (list) => list.some((q) => Math.abs(q.t - p.t) < 500);

  // Window opens while the place is already in reach, just before closest approach.
  const a = satPasses(sat, place, p.t - 5000, p.t + 3600000);
  assert.ok(has(a), 'found when the window opens 5 s before closest approach');
  const first = a.find((q) => Math.abs(q.t - p.t) < 500);
  assert.ok(Math.abs(first.t0 - p.t0) < 300 && first.t0 < p.t - 5000, 'entry time is the real one, before the window');
  assert.ok(Math.abs(first.t1 - p.t1) < 300);
  // Window opens just after closest approach: in reach, receding, not a pass of this window.
  const b = satPasses(sat, place, p.t + 5000, p.t + 3600000);
  assert.ok(!has(b), 'not reported when closest approach is before the window');
  assert.ok(b.every((q) => q.t >= p.t + 5000), 'nothing timed before the window');
  // Window closes just after closest approach, still in reach.
  const c = satPasses(sat, place, p.t - 3600000, p.t + 5000);
  assert.ok(has(c), 'found when the window closes 5 s after closest approach');
  const last = c.find((q) => Math.abs(q.t - p.t) < 500);
  assert.ok(Math.abs(last.t1 - p.t1) < 300 && last.t1 > p.t + 5000, 'exit time is the real one, after the window');
  // Window closes just before closest approach.
  const d = satPasses(sat, place, p.t - 3600000, p.t - 5000);
  assert.ok(!has(d), 'not reported when closest approach is after the window');
  // Window that is entirely inside one stay in reach.
  assert.equal(satPasses(sat, place, p.t - 2000, p.t + 2000).length, 1, `${name}: a 4 s window around closest approach`);
  assert.equal(satPasses(sat, place, p.t + 2000, p.t + 6000).length, 0);
});

test('cutting the window anywhere neither loses nor duplicates passes', () => {
  for (const sat of [named(/^ISS \(ZARYA\)/), named(/^NOAA 20/), named(/^SENTINEL-2A/), named(/^ICEYE/)]) {
    for (const [, lat, lon] of [PLACES[0], PLACES[1], PLACES[3]]) {
      const place = makePlace(lat, lon);
      const whole = satPasses(sat, place, T0, T1).map((p) => p.t);
      // Cut at arbitrary times and right beside closest approaches (the nastiest spot).
      const cuts = [T0 + 0.3371 * DAY, T0 + 1.0003 * DAY, ...whole.slice(0, 3).map((t) => t + 50), ...whole.slice(3, 5).map((t) => t - 50), ...whole.slice(5, 7).map((t) => t - 7000)].sort((x, y) => x - y);
      const parts = [];
      let from = T0;
      for (const cut of [...cuts, T1]) { parts.push(...satPasses(sat, place, from, cut).map((p) => p.t)); from = cut; }
      parts.sort((x, y) => x - y); whole.sort((x, y) => x - y);
      assert.equal(parts.length, whole.length, `${sat.name}: ${parts.length} passes in pieces, ${whole.length} whole`);
      // The same closest approach, found from different starting points, lands within a few ms.
      parts.forEach((t, k) => assert.ok(Math.abs(t - whole[k]) <= 5, `${sat.name}: ${t} vs ${whole[k]}`));
    }
  }
});

test('a stay in reach that spans several closest approaches reports each one', () => {
  // Reach wider than the gap between successive orbits' approaches: from the pole a
  // polar orbiter with a 3,500 km reach never leaves, and comes closest once an orbit.
  const sat = { ...named(/^NOAA 20/), profile: { kind: 'swath', half: 3500 } };
  const tr = track(sat, T0 - PAD, T1 + PAD);
  const w = compare(sat, tr, ['North Pole', 90, 0], T0, T1);
  assert.ok(w.n >= 27, `expected a pass every orbit for two days, got ${w.n}`);
});

test('passes look as the page expects', () => {
  const [, lat, lon] = PLACES[1];
  const passes = findPasses({ sats: PICKED, lat, lon, t0: T0, t1: T1 });
  assert.ok(passes.length > 100);
  const byI = new Map(PICKED.map((s) => [s.i, s]));
  for (const p of passes) {
    const sat = byI.get(p.s);
    assert.ok(sat, 's is the satellite index it was given');
    const keys = Object.keys(p).sort().join();
    assert.equal(keys, sat.profile.kind === 'side' ? 'alt,el,hdg,inSwath,km,s,side,sun,t,t0,t1' : 'alt,el,hdg,km,s,side,sun,t,t0,t1');
    for (const k of ['t', 'km', 'el', 'hdg', 'alt', 't0', 't1', 'sun']) assert.ok(Number.isFinite(p[k]), `${k} is a number`);
    for (const k of ['t', 't0', 't1']) assert.ok(Number.isInteger(p[k]), `${k} is whole milliseconds`);
    assert.ok(p.t >= T0 && p.t <= T1, 'closest approach inside the window');
    assert.ok(p.t0 <= p.t && p.t <= p.t1, 'entry, closest approach, exit in order');
    assert.ok(p.side === 1 || p.side === -1);
    assert.ok(p.km >= 0 && p.km <= reachKm(sat.profile, meanAltitude(sat.l2)) + 1e-6, 'within reach');
    assert.ok(p.hdg >= 0 && p.hdg < 360 && p.el > 0 && p.el <= 90 && p.alt > 200 && p.alt < 2000);
    if (sat.profile.kind === 'side') assert.equal(p.inSwath, p.side < 0 && p.km >= sat.profile.min && p.km <= sat.profile.max);
    // Elevation follows from the distance and height by plane trigonometry.
    const c = p.km / R, rr = R + p.alt;
    const want = Math.atan2(rr * Math.cos(c) - R, rr * Math.sin(c)) / RAD;
    assert.ok(Math.abs(p.el - want) < 1e-6, `elevation ${p.el} vs ${want}`);
  }
  // onSat is called once per satellite, in order, with that satellite's passes.
  const seen = [];
  const again = findPasses({ sats: PICKED, lat, lon, t0: T0, t1: T1 }, (n, list) => { seen.push(n); assert.ok(list.every((p) => p.s === PICKED[n].i)); });
  assert.deepEqual(seen, PICKED.map((_, n) => n));
  assert.deepEqual(again, passes);
});

test('element sets that fail part-way: no crash, nothing dropped before the failure', (t) => {
  // Heavy drag: SGP4 runs for a while after the epoch, then reports an error for every later time.
  const sat = synth('DECAYING', ' 51.6298', '0007263', '111.8003', '16.30000000', { kind: 'swath', half: 1500 }, ' 20000-2');
  const rec = twoline2satrec(sat.l1, sat.l2), ep = epochMs(rec);
  const from = ep - 0.5 * DAY, to = ep + 3 * DAY;
  let dies = NaN;
  for (let ms = ep; ms <= to; ms += 60000) { const pv = sgp4(rec, (ms - ep) / 60000); if (!pv || !pv.position) { dies = ms; break; } }
  assert.ok(dies > ep + 3600000 && dies < to - 3600000, 'the element set fails inside the window');
  const tr = track(sat, from - PAD, to + PAD);
  let n = 0;
  for (const place of PLACES) n += compare(sat, tr, place, from, to).n;
  assert.ok(n > 10, `${n} passes before it failed`);
  t.diagnostic(`SGP4 fails ${((dies - ep) / DAY).toFixed(2)} days after epoch; ${n} passes before that all found`);
});

test('gaps in valid data: the search carries on after them', (t) => {
  // Two orbits whose perigee is underground-ish, with drag switched off so they persist.
  // The first dips below the re-entry floor for a few minutes every orbit and comes
  // back; the second goes low enough that SGP4 itself reports an error there, then
  // recovers. Those minutes are no-data; everything between them must still be searched.
  let gaps = 0, checked = 0, late = 0;
  for (const e of ['1650000', '1720000']) {
  const sat = synth('DIPPING', ' 51.6298', e, '111.8003', '12.90000000', { kind: 'swath', half: 1200 }, ' 00000-0');
  const from = T0, to = T1;
  const tr = track(sat, from - PAD, to + PAD);
  let these = 0;
  for (let k = 1; k < tr.n; k++) if (tr.u[3 * k] !== tr.u[3 * k] && tr.u[3 * k - 3] === tr.u[3 * k - 3]) these++;
  assert.ok(these >= 10, `expected a no-data gap every orbit, saw ${these}`);
  gaps += these;
  const thr = reachAngle(sat.profile, sat.l2);
  for (const [name, lat, lon] of PLACES) {
    const a = angles(tr, lat, lon);
    const got = satPasses(sat, makePlace(lat, lon), from, to);
    for (const g of got) for (const k of ['t', 'km', 'el', 'hdg', 'alt', 't0', 't1', 'sun']) assert.ok(Number.isFinite(g[k]));
    for (const r of reference(a, tr.from, thr)) {
      if (!r.in || r.edge <= FUZZ || r.t < from + 1000 || r.t > to - 1000) continue;
      // Only passes whose whole stay in reach, and a minute either side, had valid data.
      if (!(r.t0 === r.t0 && r.t1 === r.t1)) continue;
      let clean = true;
      for (let k = Math.floor((r.t0 - tr.from) / 1000) - 60; k <= Math.ceil((r.t1 - tr.from) / 1000) + 60; k++) if (a[k] !== a[k]) { clean = false; break; }
      if (!clean) continue;
      const g = got.find((p) => Math.abs(p.t - r.t) < 1000);
      assert.ok(g, `missed after a gap: ${name} at ${new Date(r.t).toISOString()}`);
      assert.ok(Math.abs(g.t0 - r.t0) < 2000 && Math.abs(g.t1 - r.t1) < 2000);
      checked++; if (r.t > from + DAY) late++;
    }
    // Nothing is reported from inside a gap.
    for (const g of got) assert.ok(a[Math.round((g.t - tr.from) / 1000)] === a[Math.round((g.t - tr.from) / 1000)], 'closest approach has valid data');
  }
  }
  assert.ok(checked > 20 && late > 6, `${checked} passes checked, ${late} in the second half of the window`);
  t.diagnostic(`${gaps} no-data gaps over two two-day runs; ${checked} passes between them all found`);
});

test('unusable element sets yield nothing and do not throw', () => {
  const place = makePlace(38.7, -9.1), profile = { kind: 'swath', half: 500 };
  const bad = [
    { i: 0, l1: '', l2: '', profile },
    { i: 0, l1: 'not a tle', l2: 'at all', profile },
    { i: 0, l1: ISS.l1, l2: ISS.l2.slice(0, 52) + ' 0.00000000' + ISS.l2.slice(63), profile },       // no mean motion
    { i: 0, l1: ISS.l1, l2: ISS.l2.slice(0, 26) + '9999999' + ISS.l2.slice(33), profile },            // perigee far underground
    { i: 0, l1: ISS.l1, l2: ISS.l2.slice(0, 52) + '17.50000000' + ISS.l2.slice(63), profile },        // orbit below the surface
    { i: 0, l1: ISS.l1, l2: ISS.l2, profile: { kind: 'swath', half: NaN } },
    { i: 0, l1: ISS.l1, l2: ISS.l2, profile: { kind: 'swath', half: 0 } },
  ];
  for (const sat of bad) {
    let got;
    assert.doesNotThrow(() => { got = satPasses(sat, place, T0, T0 + DAY); }, `threw on ${sat.l2}`);
    assert.deepEqual(got, [], `passes from ${sat.l2}`);
  }
  // And one bad entry does not disturb its neighbours.
  const good = satPasses(ISS, place, T0, T0 + DAY).length;
  assert.ok(good > 0);
  assert.equal(findPasses({ sats: [bad[1], ISS, bad[3]], lat: 38.7, lon: -9.1, t0: T0, t1: T0 + DAY }).length, good);
});

test('rate bounds', () => {
  // Circular orbit at 400 km: sqrt(mu / r^3) = 0.001131 rad/s. The bound sits a few percent above.
  const n = Math.sqrt(398600.4418 / (R + 400) ** 3), b = rateBound(n, 0);
  assert.ok(b > n * 1.02 && b < n * 1.05, `bound ${b} for rate ${n}`);
  // More eccentric means faster at perigee.
  assert.ok(rateBound(n, 0.02) > rateBound(n, 0.001));
  // Never above the bound that holds for any closed orbit over the re-entry floor.
  for (const e of [0, 0.05, 0.2, 0.5, 0.9]) assert.ok(rateBound(n, e) <= rateAtRadius(R + MIN_ALT_KM));
  assert.ok(Math.abs(rateAtRadius(7000) - 1.02 * Math.sqrt(2 * 398600.4418 / 7000 ** 3)) < 1e-15);
});

test('a broken rate bound is noticed and the search redone with the universal one', () => {
  for (const sat of [ISS, named(/^NOAA 20/), ECCENTRIC[0]]) {
    for (const [, lat, lon] of PLACES) {
      const place = makePlace(lat, lon);
      const normal = satPasses(sat, place, T0, T1);
      // Half the true rate: stepping on this would skip passes, were it not caught at the first sample.
      const forced = satPasses(sat, place, T0, T1, [], 0.0006);
      assert.equal(forced.length, normal.length, sat.name);
      forced.forEach((p, k) => {
        assert.ok(Math.abs(p.t - normal[k].t) <= 5 && Math.abs(p.t0 - normal[k].t0) <= 200 && Math.abs(p.t1 - normal[k].t1) <= 200);
        assert.ok(Math.abs(p.km - normal[k].km) < 0.01);
      });
      // Passes found before the bound was caught are discarded, not kept alongside the redone ones.
      const kept = satPasses(sat, place, T0, T1, [{ marker: true }], 0.0006);
      assert.equal(kept.length, normal.length + 1);
      assert.deepEqual(kept[0], { marker: true });
    }
  }
});

test('the worker speaks the same protocol', async () => {
  const posted = [];
  globalThis.self = { postMessage: (m) => posted.push(m) };
  await import('../src/worker.js');
  assert.equal(typeof globalThis.self.onmessage, 'function');
  const sats = SATS.slice(0, 60), [, lat, lon] = PLACES[0];
  globalThis.self.onmessage({ data: { sats, lat, lon, t0: T0, t1: T1, job: 7 } });
  delete globalThis.self;
  assert.ok(posted.length >= 2);
  let done = 0;
  for (const m of posted) {
    assert.deepEqual(Object.keys(m).sort(), ['done', 'job', 'passes', 'total']);
    assert.equal(m.job, 7); assert.equal(m.total, sats.length);
    assert.ok(m.done > done); done = m.done;
    assert.ok(Array.isArray(m.passes));
  }
  assert.equal(done, sats.length, 'the last message says the job is complete');
  const viaWorker = posted.flatMap((m) => m.passes);
  assert.deepEqual(viaWorker, findPasses({ sats, lat, lon, t0: T0, t1: T1 }));
});
