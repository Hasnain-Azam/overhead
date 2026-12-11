// Every entry in data/catalog.json: classification, reach, and the assumptions
// the pass search makes about its orbit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { twoline2satrec, sgp4 } from '../vendor/satellite.es.js';
import { classify, reachKm, meanAltitude, meanMotion, displayName } from '../src/catalog.js';
import { R, RAD, DAY, epochMs } from '../src/geo.js';
import { rateBound, rateAtRadius, reachAngle, W_EARTH, MIN_ALT_KM } from '../src/passes.js';

const cat = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const KINDS = ['swath', 'side', 'steer', 'crewed', 'geo'];
const entries = cat.sats.map(([name, l1, l2]) => {
  let profile, error = null;
  try { profile = classify(name, l2); } catch (e) { error = e; }
  return { name, l1, l2, profile, error };
});
const searched = entries.filter((e) => e.profile && e.profile.kind !== 'geo');

test('the catalogue file is what the page expects', () => {
  assert.ok(Number.isFinite(Date.parse(cat.fetchedAt)), 'fetchedAt is a date');
  assert.ok(cat.sats.length >= 100, `${cat.sats.length} entries`);
  for (const row of cat.sats) {
    assert.equal(row.length, 3);
    const [name, l1, l2] = row;
    assert.ok(typeof name === 'string' && name.length > 0);
    assert.ok(l1.startsWith('1 ') && l1.length === 69, `line 1 of ${name}`);
    assert.ok(l2.startsWith('2 ') && l2.length === 69, `line 2 of ${name}`);
    assert.equal(l1.slice(2, 7), l2.slice(2, 7), `catalogue number of ${name}`);
  }
});

test('every entry classifies without throwing', (t) => {
  const counts = {};
  for (const e of entries) {
    assert.equal(e.error, null, `${e.name}: ${e.error}`);
    assert.ok(e.profile === null || typeof e.profile === 'object', e.name);
    const k = e.profile ? e.profile.kind : 'left out';
    counts[k] = (counts[k] || 0) + 1;
    if (!e.profile) continue;
    assert.ok(KINDS.includes(e.profile.kind), `${e.name}: kind ${e.profile.kind}`);
    assert.equal(typeof e.profile.night, 'boolean', `${e.name}: night`);
    assert.equal(typeof e.profile.sensor, 'string', `${e.name}: sensor`);
    assert.equal(typeof e.profile.what, 'string', `${e.name}: what`);
    const shown = displayName(e.name, e.profile);
    assert.ok(typeof shown === 'string' && shown.length > 0, `${e.name}: display name`);
  }
  assert.ok(searched.length > 200, `${searched.length} satellites to search`);
  t.diagnostic(`${entries.length} entries: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}`);
});

test('every profile has the numbers its kind needs', () => {
  for (const { name, profile: p } of entries) {
    if (!p) continue;
    if (p.kind === 'swath') assert.ok(p.half > 0 && Number.isFinite(p.half), `${name}: half`);
    if (p.kind === 'side') assert.ok(p.min >= 0 && p.max > p.min && Number.isFinite(p.max), `${name}: min/max`);
    if (p.kind === 'steer') assert.ok(p.off > 0 && p.off < 90, `${name}: off`);
  }
});

test('every searched entry has a positive finite reach, short of its own horizon', (t) => {
  let lo = Infinity, hi = 0;
  for (const { name, l2, profile } of searched) {
    const alt = meanAltitude(l2);
    assert.ok(alt > 150 && alt < 2500, `${name}: altitude ${alt} km`);
    const km = reachKm(profile, alt);
    assert.ok(Number.isFinite(km) && km > 0, `${name}: reach ${km}`);
    // Nothing can be seen beyond the horizon: central angle acos(R / (R + alt)).
    const horizon = R * Math.acos(R / (R + alt));
    assert.ok(km < horizon, `${name}: reach ${km.toFixed(0)} km is beyond its horizon at ${horizon.toFixed(0)} km`);
    const thr = reachAngle(profile, l2);
    assert.ok(Math.abs(thr - km / R) < 1e-12 && thr < Math.PI / 2);
    lo = Math.min(lo, km); hi = Math.max(hi, km);
  }
  t.diagnostic(`reach from ${lo.toFixed(0)} km to ${hi.toFixed(0)} km`);
});

test('reach formulas at known geometry', () => {
  assert.equal(reachKm({ kind: 'swath', half: 150 }, 786), 150);
  assert.equal(reachKm({ kind: 'side', min: 220, max: 680 }, 700), 680);
  // Pointing 30 degrees off nadir from 500 km: flat-Earth 500 * tan(30) = 289 km; the curve adds a little.
  const steer = reachKm({ kind: 'steer', off: 30 }, 500);
  assert.ok(steer > 289 && steer < 300, `steer ${steer}`);
  // More tilt and more height both reach further; past the horizon the reach stops growing.
  assert.ok(reachKm({ kind: 'steer', off: 45 }, 500) > steer && reachKm({ kind: 'steer', off: 30 }, 700) > steer);
  const limb = reachKm({ kind: 'steer', off: 80 }, 500);
  assert.ok(Number.isFinite(limb) && limb > 0 && limb < R * Math.acos(R / (R + 500)) + 1e-9);
  // Crewed: 10 degrees above the horizon from 420 km is about 1,400 km away along the ground.
  const crew = reachKm({ kind: 'crewed' }, 420);
  assert.ok(crew > 1350 && crew < 1450, `crewed ${crew}`);
  const c = crew / R, el = Math.atan2((R + 420) * Math.cos(c) - R, (R + 420) * Math.sin(c)) / RAD;
  assert.ok(Math.abs(el - 10) < 1e-6, `elevation at the edge of crewed reach is ${el}`);
});

test('mean motion and altitude are read from the right columns', () => {
  const iss = entries.find((e) => /^ISS \(ZARYA\)/.test(e.name));
  assert.ok(iss, 'the ISS is in the catalogue');
  assert.ok(meanMotion(iss.l2) > 15.3 && meanMotion(iss.l2) < 15.8);
  assert.ok(meanAltitude(iss.l2) > 370 && meanAltitude(iss.l2) < 440);
  assert.equal(iss.profile.kind, 'crewed');
});

test('the rate bound holds for every searched entry, and SGP4 runs across the window', (t) => {
  // Sample each orbit every 30 s for the 8 days the page looks at, around the fetch time.
  const now = Date.parse(cat.fetchedAt);
  let tightest = 0, fastest = 0, lowest = Infinity, failed = [];
  for (const { name, l1, l2 } of searched) {
    const rec = twoline2satrec(l1, l2), ep = epochMs(rec);
    assert.ok(!rec.error, `${name}: element set rejected`);
    assert.ok(Math.abs(now - ep) < 30 * DAY, `${name}: epoch ${((now - ep) / DAY).toFixed(1)} days from fetch`);
    const bound = rateBound(rec.no / 60, rec.ecco);
    assert.ok(bound > 0 && bound <= rateAtRadius(R + MIN_ALT_KM));
    let top = 0, bad = 0;
    for (let ms = now - 7 * DAY; ms <= now + DAY; ms += 30000) {
      const pv = sgp4(rec, (ms - ep) / 60000), p = pv && pv.position, v = pv && pv.velocity;
      if (!p || !v) { bad++; continue; }
      const r = Math.hypot(p.x, p.y, p.z);
      lowest = Math.min(lowest, r - R);
      // v/r is what the search checks; the true angular rate |r x v| / r^2 is no larger.
      top = Math.max(top, Math.hypot(v.x, v.y, v.z) / r);
    }
    if (bad) failed.push(name);
    assert.ok(top <= bound, `${name}: v/r reached ${top}, bound ${bound}`);
    tightest = Math.max(tightest, top / bound);
    fastest = Math.max(fastest, top);
  }
  assert.deepEqual(failed, [], 'SGP4 failed somewhere in the window for these');
  assert.ok(lowest > MIN_ALT_KM, `lowest altitude seen ${lowest}`);
  t.diagnostic(`${searched.length} satellites: fastest v/r ${fastest.toFixed(6)} rad/s (${(fastest + W_EARTH).toFixed(6)} with Earth's rotation), at most ${(tightest * 100).toFixed(1)}% of its own bound; lowest altitude ${lowest.toFixed(0)} km`);
});
