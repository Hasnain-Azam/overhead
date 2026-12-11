// The pass search: for one satellite and one place, every time inside a window
// that the satellite came within its sensor's reach of the place. Pure maths, no
// DOM and no worker globals, so the worker and the tests share the same code.
//
// The quantity searched is the Earth-central angle between the satellite and the
// place, ang(t). The satellite is "in reach" while ang(t) <= thr, where
// thr = reachKm(profile, altitude) / R. A pass is a local minimum of ang(t) that
// is in reach. With f(t) = ang(t) - thr, the search finds every interval on which
// f <= 0 and the minimum (or minima) inside it.
//
// WHY IT CANNOT STEP OVER A PASS
//
// ang is the angle between two unit vectors, so it can change no faster than the
// two vectors turn:
//
//   |d ang/dt|  <=  w_sat + w_earth * cos(geocentric latitude)  =  L
//
// w_earth is the sidereal rotation rate. w_sat is the satellite's angular rate
// about Earth's centre, |r x v| / r^2 <= v / r. On an orbit of semi-major axis a
// the speed is v = sqrt(mu (2/r - 1/a)), and v/r only grows as r shrinks, so the
// rate is largest at perigee. `rateBound` evaluates it there, from the element
// set's own mean motion and eccentricity, with margin (see the function).
//
// The scan uses that bound in the plainest way possible. From a sample at time t
// with value f, the sign of f cannot change before t + |f| / L, so the next
// sample is taken exactly there. That step never lands on the far side of a
// threshold crossing; it only closes in on one. Because it would take for ever
// to arrive, the step has a floor, FLOOR. So:
//
//   - a step longer than FLOOR skips nothing, by the bound alone;
//   - a step of FLOOR is taken only when |f| < L * FLOOR, that is, within about
//     65 km of the reach limit. Two things can hide in a FLOOR-long gap:
//       a) a crossing: the samples either side differ in sign, and it is located
//          by bracketed root finding to TOL;
//       b) a graze: in and back out between two out-of-reach samples. Then ang
//          has a local minimum in the gap, and the samples around it form a V
//          (a sample no higher than both neighbours). Every such V this close to
//          the limit is refined by golden-section search and tested against thr.
//
// (b) is the one place the argument leans on more than the rate bound: it takes
// ang to have at most one local minimum within any 2 * FLOOR (16 s). Closest
// approaches of a satellite to a ground point within reach are an orbit apart,
// and in 16 s a satellite moves about one degree along a nearly straight ground
// track, so this holds with a very wide margin, including for near-polar orbits
// seen from near the pole (the test suite checks such places against a
// one-second brute-force reference). The mirror image, out and back in within
// FLOOR while in reach, would merge two passes that are under 8 s apart into one.
//
// Other cases, and what is done about them:
//
//   - Window edges. A pass belongs to the window when its closest approach is
//     inside [t0, t1]. If the place is already in reach at t0 the scan first backs
//     up to before the entry, and at t1 it carries on until the exit, so those
//     passes get their true minimum and true entry and exit times.
//   - Closest approach just outside reach. Nothing is decided from coarse
//     samples: a pass is reported only when the refined minimum is <= thr.
//   - Wide reach, long stays. All in-reach samples of a stay are kept and every V
//     among them becomes its own pass, so a place that stays in reach across
//     several closest approaches still reports each. They share t0/t1.
//   - Bad elements. SGP4 can fail part-way through a window (decayed orbit,
//     eccentricity out of range) and satellite.js then returns no position. Such
//     times, and any at which the model puts the satellite below MIN_ALT_KM (it
//     has re-entered; the numbers no longer mean anything), are treated as
//     "no data": the scan walks on in BAD_STEP steps until the model recovers
//     rather than abandoning the rest of the window. A stay in reach that runs
//     into such a gap is reported only if its closest approach was seen with
//     valid data on both sides; its t0/t1 are then clipped to the valid span.
//     A satellite with no valid data at all simply yields no passes.

import { twoline2satrec, sgp4 } from '../vendor/satellite.es.js';
import { reachKm, meanAltitude } from './catalog.js';
import { R, RAD, gmst, epochMs, geocentric, sunElevation, subpoint, bearing } from './geo.js';

export const MU = 398600.4418;          // Earth's GM, km^3/s^2
export const W_EARTH = 7.2921159e-5;    // sidereal rotation, rad/s (the rate gmst() advances at)
export const MIN_ALT_KM = 80;           // below this the object has re-entered
const R_FLOOR = R + MIN_ALT_KM;

const FLOOR = 8000;       // shortest scan step, ms
const TOL = 100;          // entry and exit times are found to this, ms
const TOL_MIN = 2;        // closest-approach times are found to this, ms
const BAD_STEP = 60000;   // step while SGP4 gives nothing usable, ms
const OVERRUN = 3 * 3600000; // how far outside the window a stay in reach is followed, ms
const GOLD = (Math.sqrt(5) - 1) / 2;

// Upper bound on the satellite's angular rate about Earth's centre, rad/s, for
// any orbit that stays above radius `rMin` with semi-major axis `a`:
// v/r at rMin with v from vis-viva. With a = Infinity it is the escape-speed
// bound sqrt(2 mu / rMin^3), true of every closed orbit above rMin.
// The 1.02 covers what two-body energy leaves out: J2 changes the potential by
// about one part in a thousand.
export function rateAtRadius(rMin, a = Infinity) {
  return 1.02 * Math.sqrt(MU * (2 / rMin - 1 / a)) / rMin;
}

// Per-satellite bound from its own elements: mean motion n (rad/s) and
// eccentricity e give a = (mu/n^2)^(1/3) and perigee a(1-e). The perigee is
// lowered by 25 km before use, to cover the short-period wobble of the real
// (osculating) radius about the mean elements and a few days of drag decay.
// The scan checks v/r against this at every sample it takes (cheap: no extra
// propagation) and, if one ever exceeds it, redoes that satellite with the
// escape-speed bound at MIN_ALT_KM, which needs no assumption about the orbit.
export function rateBound(n, e) {
  const a = Math.cbrt(MU / (n * n));
  const rp = Math.max(R_FLOOR, a * (1 - e) - 25);
  return Math.min(rateAtRadius(rp, a), rateAtRadius(R_FLOOR));
}

// Sensor reach as an Earth-central angle, radians.
export const reachAngle = (profile, l2) => reachKm(profile, meanAltitude(l2)) / R;

// A place, prepared once for many satellites.
export function makePlace(lat, lon) {
  const phi = geocentric(lat);
  return { lat, lon, cphi: Math.cos(phi), sphi: Math.sin(phi), lonR: lon * RAD };
}

// Result of the last probe(). Module-level so the hot loop allocates nothing of its own.
// pD is d(cos ang)/dt, per second: positive while closing, zero at closest approach.
let pAng = 0, pR = 0, pTh = 0, pV2 = 0, pD = 0, pPos = null, pVel = null;
let probeCount = 0;
export const probesSoFar = () => probeCount;

// Earth-central angle between satellite and place at time t (ms). False when
// SGP4 has nothing usable for that time.
function probe(rec, ep, place, t) {
  probeCount++;
  let pv;
  try { pv = sgp4(rec, (t - ep) / 60000); } catch { return false; }
  const p = pv && pv.position, v = pv && pv.velocity;
  if (!p || !v) return false;
  const r = Math.sqrt(p.x * p.x + p.y * p.y + p.z * p.z);
  if (!(r >= R_FLOOR) || !Number.isFinite(r)) return false; // also catches NaN
  const th = gmst(t) + place.lonR;
  const ux = place.cphi * Math.cos(th), uy = place.cphi * Math.sin(th), uz = place.sphi;
  const cos = (p.x * ux + p.y * uy + p.z * uz) / r;
  pAng = Math.acos(cos > 1 ? 1 : cos < -1 ? -1 : cos);
  pR = r; pTh = th; pPos = p; pVel = v;
  pV2 = v.x * v.x + v.y * v.y + v.z * v.z;
  // d/dt of (p/r).u: the satellite's motion, minus the radial part, plus the place's own turn.
  pD = (v.x * ux + v.y * uy + v.z * uz) / r - cos * (p.x * v.x + p.y * v.y + p.z * v.z) / (r * r)
    + W_EARTH * (p.y * ux - p.x * uy) / r;
  return Number.isFinite(pAng) && Number.isFinite(pV2);
}

// Root of g on [a, b] by Illinois false position, where g is f = ang - thr
// (useD false) or d(cos ang)/dt (useD true). ga and gb must differ in sign; the
// root stays bracketed throughout. Both are close to straight lines over the
// short brackets used here, so two or three probes usually suffice.
function root(rec, ep, place, thr, useD, a, ga, b, gb) {
  const tol = useD ? TOL_MIN : TOL;
  let side = 0, m = (a + b) / 2, last = NaN;
  for (let k = 0; k < 40; k++) {
    m = ga === gb ? (a + b) / 2 : a - ga * (b - a) / (ga - gb);
    if (!(m > a && m < b)) m = (a + b) / 2;
    if (Math.abs(m - last) < tol / 2 || b - a < tol) break;
    last = m;
    if (!probe(rec, ep, place, m)) break;
    const gm = useD ? pD : pAng - thr;
    if (gm === 0) break;
    if ((gm > 0) === (ga > 0)) { a = m; ga = gm; if (side === -1) gb /= 2; side = -1; }
    else { b = m; gb = gm; if (side === 1) ga /= 2; side = 1; }
  }
  return m;
}

// Time of the minimum of ang on [a, b], assumed to hold exactly one. da and db
// are d(cos ang)/dt at the ends if already known (NaN if not). The minimum is
// where that derivative passes from positive to negative; if the ends do not
// show that sign pattern, fall back to golden-section search on ang itself.
// Returns NaN if SGP4 fails inside the bracket.
function minimum(rec, ep, place, a, b, da = NaN, db = NaN) {
  if (da !== da) { if (!probe(rec, ep, place, a)) return NaN; da = pD; }
  if (db !== db) { if (!probe(rec, ep, place, b)) return NaN; db = pD; }
  if (da > 0 && db < 0) return root(rec, ep, place, 0, true, a, da, b, db);
  let c = b - GOLD * (b - a), d = a + GOLD * (b - a);
  if (!probe(rec, ep, place, c)) return NaN;
  let fc = pAng;
  if (!probe(rec, ep, place, d)) return NaN;
  let fd = pAng;
  while (b - a > TOL_MIN) {
    if (fc < fd) {
      b = d; d = c; fd = fc; c = b - GOLD * (b - a);
      if (!probe(rec, ep, place, c)) return NaN;
      fc = pAng;
    } else {
      a = c; c = d; fc = fd; d = a + GOLD * (b - a);
      if (!probe(rec, ep, place, d)) return NaN;
      fd = pAng;
    }
  }
  return (a + b) / 2;
}

// Everything reported about one pass, from the state at closest approach.
function describe(sat, rec, ep, place, thr, tc, tIn, tOut) {
  const t = Math.round(tc);
  if (!probe(rec, ep, place, t)) return null;
  if (pAng > thr) return null;
  const ang = pAng, r = pR, p = pPos, v = pVel, th = pTh;
  const u = [place.cphi * Math.cos(th), place.cphi * Math.sin(th), place.sphi]; // place direction
  // Which side of the flight path the place is on: +1 left, -1 right.
  const h = [p.y * v.z - p.z * v.y, p.z * v.x - p.x * v.z, p.x * v.y - p.y * v.x];
  const side = Math.sign(h[0] * u[0] + h[1] * u[1] + h[2] * u[2]) || 1;
  // Height in the place's sky.
  const d = [p.x - R * u[0], p.y - R * u[1], p.z - R * u[2]];
  const el = Math.asin((d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / Math.hypot(d[0], d[1], d[2])) / RAD;
  // Heading of the ground track, from the sub-point now and 10 s later
  // (or 10 s earlier, if the model has nothing for later).
  const here = subpoint(p, t);
  let hdg = 0;
  if (probe(rec, ep, place, t + 10000)) {
    const next = subpoint(pPos, t + 10000);
    hdg = bearing(here.lat, here.lon, next.lat, next.lon);
  } else if (probe(rec, ep, place, t - 10000)) {
    const prev = subpoint(pPos, t - 10000);
    hdg = bearing(prev.lat, prev.lon, here.lat, here.lon);
  }
  const km = ang * R;
  const pass = {
    s: sat.i, t, km, side, el, hdg, alt: r - R,
    t0: Math.round(tIn), t1: Math.round(tOut),
    sun: sunElevation(place.lat, place.lon, t),
  };
  // A side-looking radar only covers its own side, between two ranges.
  const profile = sat.profile;
  if (profile.kind === 'side') pass.inSwath = side < 0 && km >= profile.min && km <= profile.max;
  return pass;
}

// One scan of the window with rate bound `wSat`. Returns null if a sample moved
// faster than wSat allows, which means the bound's assumptions were wrong.
function scan(sat, rec, ep, place, thr, t0, t1, wSat, out) {
  const L = wSat + W_EARTH * place.cphi;        // rad/s
  const perMs = 1000 / L;                        // ms of safe travel per radian of |f|
  const near = L * FLOOR / 1000;                 // |f| below which the step is FLOOR
  const tooFast = (wSat * wSat);
  const first = out.length;

  // If the place is in reach at t0, back up to a time when it was not.
  let t = t0;
  if (probe(rec, ep, place, t) && pAng <= thr) {
    while (t > t0 - OVERRUN) {
      t -= Math.max(FLOOR, (thr - pAng) * perMs);
      if (!probe(rec, ep, place, t)) { t += FLOOR; break; } // start just after the gap
      if (pAng > thr) break;
    }
  }

  // Two most recent out-of-reach samples, for spotting a graze.
  let t2 = NaN, f2 = Infinity, t1s = NaN, f1 = Infinity;
  // Samples of the current stay in reach: times and angles. An entry or exit
  // crossing is stored with angle Infinity so that it can bound a V but never be one.
  // ds holds d(cos ang)/dt for real samples, NaN for crossings.
  let inside = false, ts = [], as = [], ds = [];

  const close = () => {
    // Every V among the samples of this stay is a closest approach.
    const tIn = ts[0], tOut = ts[ts.length - 1];
    for (let j = 1; j < ts.length - 1; j++) {
      if (!(as[j] < as[j - 1] && as[j] <= as[j + 1])) continue;
      const tc = minimum(rec, ep, place, ts[j - 1], ts[j + 1], ds[j - 1], ds[j + 1]);
      if (!(tc >= t0 && tc <= t1)) continue;
      const pass = describe(sat, rec, ep, place, thr, tc, tIn, tOut);
      if (pass) out.push(pass);
    }
    inside = false; ts = []; as = []; ds = [];
  };

  for (;;) {
    if (!inside && t > t1 + 2 * FLOOR) break;
    if (inside && t > t1 + OVERRUN) { close(); break; }
    if (!probe(rec, ep, place, t)) {
      // No usable data here. Close what is open, forget the history, walk on.
      if (inside) close();
      t2 = t1s = NaN; f2 = f1 = Infinity;
      t += BAD_STEP;
      continue;
    }
    if (pV2 > tooFast * pR * pR) { out.length = first; return null; }
    const f = pAng - thr;

    if (!inside) {
      if (f <= 0) {
        // Entered between the previous sample and this one.
        inside = true;
        const ang = pAng, d = pD;
        if (f1 !== Infinity) { ts.push(root(rec, ep, place, thr, false, t1s, f1, t, f)); as.push(Infinity); ds.push(NaN); }
        ts.push(t); as.push(ang); ds.push(d);
      } else {
        if (f1 < near && f1 < f2 && f1 <= f) {
          // A V within reach of the limit: it may have dipped in between samples.
          const lo = f2 === Infinity ? t1s : t2;
          const tc = minimum(rec, ep, place, lo, t);
          if (tc >= t0 && tc <= t1 && probe(rec, ep, place, tc) && pAng <= thr) {
            const fc = pAng - thr;
            let a = lo, b = t;
            if (probe(rec, ep, place, lo) && pAng > thr) a = root(rec, ep, place, thr, false, lo, pAng - thr, tc, fc);
            if (probe(rec, ep, place, t) && pAng > thr) b = root(rec, ep, place, thr, false, tc, fc, t, pAng - thr);
            const pass = describe(sat, rec, ep, place, thr, tc, Math.min(a, tc), Math.max(b, tc));
            if (pass) out.push(pass);
          }
        }
        t2 = t1s; f2 = f1; t1s = t; f1 = f;
      }
    } else if (f > 0) {
      // Left between the last in-reach sample and this one.
      const n = ts.length - 1;
      ts.push(root(rec, ep, place, thr, false, ts[n], as[n] - thr, t, f)); as.push(Infinity); ds.push(NaN);
      close();
      // This sample is the far side of a stay, not a candidate graze: f2 = -Infinity keeps it from reading as a V.
      t2 = NaN; f2 = -Infinity; t1s = t; f1 = f;
    } else {
      ts.push(t); as.push(pAng); ds.push(pD);
    }

    t += Math.max(FLOOR, Math.abs(f) * perMs);
  }
  return out;
}

// Every pass of one satellite ({ i, l1, l2, profile }) over `place` (from
// makePlace) with closest approach in [t0, t1] (ms). Appends to and returns `out`.
// `wSat` overrides the satellite's rate bound; only the tests pass it, to force
// the fallback below.
export function satPasses(sat, place, t0, t1, out = [], wSat = NaN) {
  let rec;
  try { rec = twoline2satrec(sat.l1, sat.l2); } catch { rec = null; }
  if (!rec || rec.error || !(rec.no > 0) || !(rec.ecco >= 0 && rec.ecco < 1)) return out;
  const ep = epochMs(rec);
  const thr = reachAngle(sat.profile, sat.l2);
  if (!(thr > 0) || !Number.isFinite(thr) || !Number.isFinite(ep)) return out;
  if (scan(sat, rec, ep, place, thr, t0, t1, wSat > 0 ? wSat : rateBound(rec.no / 60, rec.ecco), out)) return out;
  // The per-satellite bound was broken by a sample: fall back to the bound that
  // holds for any closed orbit above MIN_ALT_KM. If even that is exceeded the
  // elements describe nothing in orbit and the satellite is left out.
  scan(sat, rec, ep, place, thr, t0, t1, rateAtRadius(R_FLOOR), out);
  return out;
}

// All passes for a list of satellites. `onSat(n, passes)` is called after each
// satellite with the passes found for it.
export function findPasses({ sats, lat, lon, t0, t1 }, onSat) {
  const place = makePlace(lat, lon);
  const all = [];
  sats.forEach((sat, n) => {
    const from = all.length;
    satPasses(sat, place, t0, t1, all);
    if (onSat) onSat(n, all.slice(from));
  });
  return all;
}
