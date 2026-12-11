// Naked-eye visibility: the maths, and the worker that runs it.
// A satellite can be seen when it is well above the horizon, the watcher is in
// the dark, and the satellite itself is still in sunlight. This file is both a
// plain module (the functions are imported by the page and by the tests) and a
// module worker (it answers one message with the passes for one place).
import { twoline2satrec, sgp4 } from '../../vendor/satellite.es.js';
import { RAD, gmst, subsolar, subpoint, epochMs } from '../geo.js';

export const MIN_EL = 10;        // degrees: lower than this is lost in haze and rooftops
export const DARK_SUN = -6;      // degrees: sun at least this far below the horizon (end of civil twilight)
export const FAINTEST = 3.5;      // passes that never get brighter than this magnitude are left out
const MIN_SECONDS = 30;          // a glimpse shorter than this is not worth going outside for
const COARSE = 20000;            // ms between coarse samples
const FINE = 1000;               // ms between samples inside a pass

const A = 6378.137;              // WGS84 equatorial radius, km
const E2 = 0.00669437999;        // WGS84 eccentricity squared
const R_EARTH = 6378.137;        // shadow-casting radius, km
const R_SUN = 695700;            // km
const AU = 149597870.7;          // km

// Satellites that are reliably bright enough to see without help. `std` is the
// standard magnitude: brightness at 1000 km when half lit (90° phase angle).
// Values are the widely used visual-observer figures (ISS -1.8, Hubble +2.2);
// Tiangong is set from its reported peak of about -2 when overhead.
export const BRIGHT = [
  { id: '25544', name: 'ISS', long: 'the International Space Station', std: -1.8 },
  { id: '48274', name: 'Tiangong', long: 'the Chinese space station', std: 0.0 },
  { id: '20580', name: 'Hubble', long: 'the Hubble Space Telescope', std: 2.2 },
];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// The watcher: geodetic latitude and longitude in degrees, height in km.
export function observer(lat, lon, h = 0) {
  const phi = lat * RAD, s = Math.sin(phi), c = Math.cos(phi);
  const N = A / Math.sqrt(1 - E2 * s * s);
  return { lat, lon, s, c, lonR: lon * RAD, rxy: (N + h) * c, rz: (N * (1 - E2) + h) * s };
}

// Where the watcher is at time t (ms) in the inertial frame the orbit model
// uses, with the local up, east and north directions.
export function frame(obs, t) {
  const th = gmst(t) + obs.lonR, ct = Math.cos(th), st = Math.sin(th);
  return {
    pos: [obs.rxy * ct, obs.rxy * st, obs.rz],
    up: [obs.c * ct, obs.c * st, obs.s],
    east: [-st, ct, 0],
    north: [-obs.s * ct, -obs.s * st, obs.c],
  };
}

// Compass direction (degrees clockwise from north), height above the horizon
// (degrees) and distance (km) of a point `p` [x, y, z] seen from a frame.
export function look(f, p) {
  const d = [p[0] - f.pos[0], p[1] - f.pos[1], p[2] - f.pos[2]];
  const range = Math.hypot(d[0], d[1], d[2]);
  const el = Math.asin(Math.max(-1, Math.min(1, dot(d, f.up) / range))) / RAD;
  const az = (Math.atan2(dot(d, f.east), dot(d, f.north)) / RAD + 360) % 360;
  return { az, el, range };
}

// Unit vector from Earth's centre to the sun, same inertial frame.
export function sunVector(t) {
  const s = subsolar(t), dec = s.lat * RAD, ra = s.lon * RAD + gmst(t), c = Math.cos(dec);
  return [c * Math.cos(ra), c * Math.sin(ra), Math.sin(dec)];
}

// Sun height above the watcher's horizon, degrees.
export const sunAltitude = (f, sun) => Math.asin(Math.max(-1, Math.min(1, dot(f.up, sun)))) / RAD;

// How much of the sun a satellite at `p` (km) can see: 1 in full sunlight,
// 0 inside Earth's shadow, in between while crossing the soft edge. Conical
// shadow: compare the sizes of Earth and sun as seen from the satellite with
// the angle between them.
export function sunlit(p, sun) {
  const r = Math.hypot(p[0], p[1], p[2]);
  if (r <= R_EARTH) return 0;
  const s = [sun[0] * AU - p[0], sun[1] * AU - p[1], sun[2] * AU - p[2]];
  const sd = Math.hypot(s[0], s[1], s[2]);
  const earth = Math.asin(R_EARTH / r), disc = Math.asin(R_SUN / sd);
  const apart = Math.acos(Math.max(-1, Math.min(1, -dot(p, s) / (r * sd))));
  if (apart >= earth + disc) return 1;
  if (apart <= earth - disc) return 0;
  return (apart - (earth - disc)) / (2 * disc);
}

// Angle at the satellite between the sun and the watcher, radians.
// 0 means the watcher sees the fully lit side, pi the unlit side.
export function phaseAngle(p, f, sun) {
  const o = [f.pos[0] - p[0], f.pos[1] - p[1], f.pos[2] - p[2]];
  return Math.acos(Math.max(-1, Math.min(1, dot(o, sun) / Math.hypot(o[0], o[1], o[2]))));
}

// Estimated visual magnitude: the standard magnitude, dimmed with distance and
// scaled by how much of the lit side faces the watcher (a matt sphere).
export function magnitude(std, range, phase) {
  const lit = Math.sin(phase) + (Math.PI - phase) * Math.cos(phase); // 1 at 90°, pi when fully lit
  return std + 5 * Math.log10(range / 1000) - 2.5 * Math.log10(Math.max(lit, 1e-4));
}

function at(rec, ep, obs, t) {
  const pv = sgp4(rec, (t - ep) / 60000), q = pv && pv.position;
  if (!q || Number.isNaN(q.x)) return null;
  const f = frame(obs, t), p = [q.x, q.y, q.z];
  return { t, p, f, q, ...look(f, p) };
}

// Every stretch in [t0, t1] when the satellite is above MIN_EL, split into the
// parts that can actually be seen. `sat` is { id, name, l1, l2, std }.
// Returns { passes, stats } where stats counts why the others could not be seen.
export function findPasses(sat, lat, lon, t0, t1) {
  const stats = { above: 0, seen: 0, brightSky: 0, shadow: 0, faint: 0 };
  let rec;
  try { rec = twoline2satrec(sat.l1, sat.l2); } catch { rec = null; }
  if (!rec || rec.error) return { passes: [], stats };
  const ep = epochMs(rec), obs = observer(lat, lon), passes = [];
  const el = (t) => { const s = at(rec, ep, obs, t); return s ? s.el : NaN; };
  const cross = (lo, hi) => { // elevation passes MIN_EL between lo and hi
    const rising = el(lo) < MIN_EL;
    while (hi - lo > 250) { const m = (lo + hi) / 2; if ((el(m) < MIN_EL) === rising) lo = m; else hi = m; }
    return Math.round((lo + hi) / 2);
  };
  let rise = null, prev = NaN;
  for (let t = t0; t <= t1 + COARSE; t += COARSE) {
    const e = el(t);
    if (Number.isNaN(e)) break;
    if (e >= MIN_EL && rise == null) {
      // Already up when the window opens: step back to where it really rose.
      let back = t - COARSE;
      if (Number.isNaN(prev)) while (el(back) >= MIN_EL && t - back < 30 * 60000) back -= COARSE;
      rise = el(back) < MIN_EL ? cross(back, back + COARSE) : t;
    }
    else if (e < MIN_EL && rise != null) {
      const set = cross(t - COARSE, t);
      if (rise <= t1) { stats.above++; study(rise, set); }
      rise = null;
    }
    prev = e;
  }
  return { passes, stats };

  function study(rise, set) {
    const n = Math.max(2, Math.round((set - rise) / FINE) + 1), row = [];
    for (let i = 0; i < n; i++) {
      const t = Math.round(rise + ((set - rise) * i) / (n - 1)), s = at(rec, ep, obs, t);
      if (!s) return;
      const sun = sunVector(t);
      s.sun = sunAltitude(s.f, sun);
      s.lit = sunlit(s.p, sun);
      s.mag = magnitude(sat.std, s.range, phaseAngle(s.p, s.f, sun));
      s.ok = s.sun < DARK_SUN && s.lit >= 0.5;
      row.push(s);
    }
    const top = row.reduce((a, b) => (b.el > a.el ? b : a));
    let found = false, tooFaint = false;
    for (let i = 0; i < n; i++) {
      if (!row[i].ok) continue;
      let j = i;
      while (j + 1 < n && row[j + 1].ok) j++;
      const a = row[i], b = row[j];
      if (b.t - a.t >= MIN_SECONDS * 1000) {
        let peak = a, best = a;
        for (let k = i; k <= j; k++) { if (row[k].el > peak.el) peak = row[k]; if (row[k].mag < best.mag) best = row[k]; }
        if (best.mag <= FAINTEST) {
          found = true;
          const why = (s) => (s.lit < 0.5 ? 'shadow' : 'twilight');
          const pt = ({ t, az, el, range }) => ({ t, az, el, range });
          const path = (from, to, every) => { const out = []; for (let k = from; k <= to; k += every) { const g = subpoint(row[k].q, row[k].t); out.push(g.lat, g.lon); } const g = subpoint(row[to].q, row[to].t); out.push(g.lat, g.lon); return out; };
          const g = subpoint(peak.q, peak.t);
          passes.push({
            key: `${sat.id}.${Math.round(a.t / 1000)}`, id: sat.id, name: sat.name,
            t0: a.t, t1: b.t, a: pt(a), p: pt(peak), b: pt(b),
            begin: i === 0 ? 'rise' : why(row[i - 1]), end: j === n - 1 ? 'set' : why(row[j + 1]),
            mag: best.mag, sun: peak.sun, top: top.el, mark: [g.lat, g.lon],
            track: path(i, j, 5), lead: path(0, n - 1, 10),
          });
        } else tooFaint = true;
      }
      i = j;
    }
    if (found) stats.seen++;
    else if (tooFaint) stats.faint++;
    else if (!row.some((s) => s.sun < DARK_SUN)) stats.brightSky++;
    else stats.shadow++;
  }
}

// All the bright satellites for one place, soonest first.
export function findAll(sats, lat, lon, t0, t1) {
  const passes = [], stats = {};
  for (const sat of sats) {
    const r = findPasses(sat, lat, lon, t0, t1);
    passes.push(...r.passes);
    stats[sat.id] = r.stats;
  }
  passes.sort((a, b) => a.t0 - b.t0);
  return { passes, stats };
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    const { job, sats, lat, lon, t0, t1 } = data;
    self.postMessage({ job, ...findAll(sats, lat, lon, t0, t1) });
  };
}
