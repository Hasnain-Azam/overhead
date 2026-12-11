// Small spherical-geometry and time helpers shared by the page and the worker.
export const R = 6371; // mean Earth radius, km
export const RAD = Math.PI / 180;
export const DAY = 86400000;
const J2000 = 946728000000; // 2000-01-01T12:00:00Z

// Greenwich mean sidereal time, radians.
export function gmst(ms) {
  const d = (ms - J2000) / DAY;
  const deg = 280.46061837 + 360.98564736629 * d;
  return (((deg % 360) + 360) % 360) * RAD;
}

// Point on Earth directly under the sun: {lat, lon} in degrees.
export function subsolar(ms) {
  const n = (ms - J2000) / DAY;
  const L = (280.46 + 0.9856474 * n) * RAD;
  const g = (357.528 + 0.9856003 * n) * RAD;
  const lam = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const eps = (23.439 - 4e-7 * n) * RAD;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  let lon = (ra - gmst(ms)) / RAD;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: dec / RAD, lon };
}

export function unit(lat, lon) {
  const a = lat * RAD, o = lon * RAD, c = Math.cos(a);
  return [c * Math.cos(o), c * Math.sin(o), Math.sin(a)];
}

// Sun height above the horizon at a place, degrees.
export function sunElevation(lat, lon, ms) {
  const s = subsolar(ms);
  const a = unit(lat, lon), b = unit(s.lat, s.lon);
  return Math.asin(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / RAD;
}

export function distanceKm(lat1, lon1, lat2, lon2) {
  const a = unit(lat1, lon1), b = unit(lat2, lon2);
  return R * Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
}

// Compass bearing from point 1 to point 2, degrees clockwise from north.
export function bearing(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * RAD, p2 = lat2 * RAD, dl = (lon2 - lon1) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

// Point `km` away from (lat, lon) along bearing `brg`.
export function destination(lat, lon, brg, km) {
  const d = km / R, p = lat * RAD, b = brg * RAD;
  const lat2 = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(b));
  const lon2 = lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(lat2));
  return [lat2 / RAD, ((((lon2 / RAD + 180) % 360) + 360) % 360) - 180];
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compass = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

// Satellite epoch (ms since 1970) from a satrec.
export const epochMs = (satrec) => (satrec.jdsatepoch - 2440587.5) * DAY;

// Sub-satellite point from a TEME position (km) at time ms: {lat, lon, alt}.
export function subpoint(pos, ms) {
  const r = Math.hypot(pos.x, pos.y, pos.z);
  let lon = (Math.atan2(pos.y, pos.x) - gmst(ms)) / RAD;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  // geocentric -> geodetic latitude, so tracks sit correctly on the map.
  // tan(geocentric) = (1 - E2 * N/(N+h)) * tan(geodetic) for a point at height h;
  // N/(N+h) is taken as A/r. (Using the surface factor 1 - E2 at orbital height
  // put the sub-point up to 0.02 degrees, about 2 km, too far from the equator.)
  const lat = Math.atan(Math.tan(Math.asin(pos.z / r)) / (1 - E2 * A / r)) / RAD;
  return { lat, lon, alt: r - R };
}

const E2 = 0.00669437999; // WGS84 eccentricity squared
const A = 6378.137;       // WGS84 equatorial radius, km
// Geodetic latitude (degrees) -> geocentric latitude (radians).
export const geocentric = (lat) => Math.atan((1 - E2) * Math.tan(lat * RAD));
