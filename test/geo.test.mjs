// Geometry and time helpers in src/geo.js against values known from elsewhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as sat from '../vendor/satellite.es.js';
import { R, RAD, DAY, gmst, subsolar, sunElevation, distanceKm, bearing, destination, compass, subpoint, geocentric, epochMs, unit } from '../src/geo.js';

const near = (got, want, tol, what) => assert.ok(Math.abs(got - want) <= tol, `${what}: got ${got}, want ${want} +/- ${tol}`);
// Smallest difference between two angles in degrees.
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

test('gmst at J2000.0 is 18h 41m 50.548s', () => {
  // Astronomical Almanac: GMST at 2000-01-01 12:00 UT is 280.46061837 degrees.
  near(gmst(Date.UTC(2000, 0, 1, 12)) / RAD, 280.46061837, 1e-8, 'gmst');
});

test('gmst advances one full turn per sidereal day', () => {
  const t = Date.UTC(2026, 11, 10, 18);
  const sidereal = 86164.0905 * 1000;
  near(wrap((gmst(t + sidereal) - gmst(t)) / RAD), 0, 1e-5, 'turn');
});

test('gmst agrees with the IAU-82 series in satellite.js across 2000-2040', () => {
  for (const t of [Date.UTC(2000, 0, 1, 12), Date.UTC(2013, 5, 3, 7, 11, 5), Date.UTC(2026, 11, 10, 18), Date.UTC(2040, 2, 9, 23, 59)]) {
    const d = new Date(t);
    const jd = sat.jday(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds());
    // 1e-4 degrees of Earth rotation is 11 m at the equator.
    near(wrap((gmst(t) - sat.gstime(jd)) / RAD), 0, 1e-4, `gmst at ${d.toISOString()}`);
  }
});

test('subsolar point at the March 2025 equinox', () => {
  // Equinox 2025-03-20 09:01 UTC. Declination zero. The sun is overhead where local
  // apparent time is noon: UT + lon/15 + EoT = 12, with the equation of time
  // about -7.4 min that day, so lon = 15 * (12 - 9.017) + 7.4/4 = 46.6 degrees east.
  const s = subsolar(Date.UTC(2025, 2, 20, 9, 1));
  near(s.lat, 0, 0.02, 'declination');
  near(s.lon, 46.6, 0.15, 'longitude');
});

test('subsolar point at the solstices', () => {
  // June 2025 solstice 02:42 UTC on the 21st; December 2024 solstice 09:21 UTC on the 21st.
  // Obliquity of date 23.436 degrees. Equation of time about -1.8 min and +2.0 min.
  const june = subsolar(Date.UTC(2025, 5, 21, 2, 42));
  near(june.lat, 23.436, 0.01, 'June declination');
  near(june.lon, 15 * (12 - (2 + 42 / 60)) + 1.8 / 4, 0.15, 'June longitude');
  const dec = subsolar(Date.UTC(2024, 11, 21, 9, 21));
  near(dec.lat, -23.436, 0.01, 'December declination');
  near(dec.lon, 15 * (12 - (9 + 21 / 60)) - 2.0 / 4, 0.15, 'December longitude');
});

test('sun elevation', () => {
  const t = Date.UTC(2025, 5, 21, 2, 42), s = subsolar(t);
  near(sunElevation(s.lat, s.lon, t), 90, 1e-4, 'under the sun');
  near(sunElevation(-s.lat, s.lon + 180, t), -90, 1e-4, 'opposite the sun');
  near(sunElevation(90, 0, t), 23.436, 0.01, 'north pole at the June solstice');
  near(sunElevation(-90, 0, t), -23.436, 0.01, 'south pole at the June solstice');
  // Lisbon at local solar noon on the June solstice: 90 - 38.7223 + 23.436.
  near(sunElevation(38.7223, s.lon, t), 74.714, 0.01, 'Lisbon latitude at solar noon');
  // Equinox: the sun sits on the horizon at both poles and 45 degrees up at 45 N at noon.
  const e = Date.UTC(2025, 2, 20, 9, 1), se = subsolar(e);
  near(sunElevation(90, 0, e), 0, 0.02, 'pole at equinox');
  near(sunElevation(45, se.lon, e), 45, 0.02, '45 N at equinox noon');
  // Six hours of longitude away from noon on the equator at equinox: on the horizon.
  near(sunElevation(0, se.lon + 90, e), 0, 0.02, 'terminator');
});

test('distance between known cities (great circle, R = 6371 km)', () => {
  near(distanceKm(51.5074, -0.1278, 48.8566, 2.3522), 343.6, 0.5, 'London-Paris');
  near(distanceKm(40.7128, -74.006, 51.5074, -0.1278), 5570, 2, 'New York-London');
  near(distanceKm(-33.8688, 151.2093, 35.6762, 139.6503), 7823, 3, 'Sydney-Tokyo');
  near(distanceKm(0, 0, 0, 90), (Math.PI / 2) * R, 1e-6, 'quarter of the equator');
  near(distanceKm(10, 20, -10, -160), Math.PI * R, 1e-3, 'antipodes');
  assert.equal(distanceKm(12.3, 45.6, 12.3, 45.6), 0);
});

test('bearing between known points', () => {
  near(bearing(0, 0, 0, 90), 90, 1e-9, 'east along the equator');
  near(bearing(0, 0, 0, -90), 270, 1e-9, 'west along the equator');
  near(bearing(10, 20, 80, 20), 0, 1e-9, 'north along a meridian');
  near(bearing(10, 20, -80, 20), 180, 1e-9, 'south along a meridian');
  near(bearing(51.5074, -0.1278, 48.8566, 2.3522), 148.1, 0.2, 'London to Paris');
  near(bearing(40.7128, -74.006, 51.5074, -0.1278), 51.2, 0.2, 'New York to London');
  const b = bearing(50, 179.5, 50, -179.5);
  assert.ok(b > 89 && b < 90, `across the date line heads just north of east, got ${b}`);
});

test('destination undoes distance and bearing', () => {
  for (const [lat, lon, brg, km] of [[38.7, -9.1, 37, 1234], [78.2, 15.6, 200, 800], [0, 179, 90, 500], [-45, -170, 271, 3000], [10, 10, 0, 1]]) {
    const [la, lo] = destination(lat, lon, brg, km);
    near(distanceKm(lat, lon, la, lo), km, 1e-6, 'distance');
    near(wrap(bearing(lat, lon, la, lo) - brg), 0, 1e-6, 'bearing');
    assert.ok(lo >= -180 && lo < 180, 'longitude wrapped');
  }
});

test('compass names', () => {
  assert.equal(compass(0), 'north');
  assert.equal(compass(359), 'north');
  assert.equal(compass(-90), 'west');
  assert.equal(compass(135), 'south-east');
  assert.equal(compass(202.4), 'south');
  assert.equal(compass(202.6), 'south-west');
});

test('subpoint round-trips a geodetic position through an inertial one', () => {
  const t = Date.UTC(2026, 11, 10, 18, 3, 7), g = gmst(t);
  let worstLat = 0;
  for (const h of [0, 250, 420, 700, 830, 1400]) {
    for (const lat of [-89, -75, -45, -20, 0, 0.5, 33, 45, 60, 82, 89.5]) {
      for (const lon of [-179.9, -90, -9.14, 0, 15.63, 151.2, 179.9]) {
        const ecf = sat.geodeticToEcf({ latitude: lat * RAD, longitude: lon * RAD, height: h });
        const got = subpoint(sat.ecfToEci(ecf, g), t);
        worstLat = Math.max(worstLat, Math.abs(got.lat - lat));
        near(wrap(got.lon - lon), 0, 1e-9, `longitude at ${lat},${lon},${h}`);
        // Height is above the mean sphere, not the ellipsoid: up to 7 km high at the equator, 15 km low at the poles.
        assert.ok(got.alt - h < 7.2 && got.alt - h > -14.4, `altitude ${got.alt} for ${h} at ${lat}`);
      }
    }
  }
  // 0.002 degrees is 200 m on the ground.
  assert.ok(worstLat < 0.002, `worst latitude error ${worstLat} degrees`);
});

test('subpoint matches satellite.js for real orbital states', () => {
  const rec = sat.twoline2satrec(
    '1 25544U 98067A   26343.51874141  .00007364  00000+0  13775-3 0  9994',
    '2 25544  51.6298 152.3604 0007263 111.8003 248.3759 15.49805124598937');
  const ep = epochMs(rec);
  for (let k = 0; k < 200; k++) {
    const t = ep + k * 137000, pos = sat.sgp4(rec, (t - ep) / 60000).position;
    const want = sat.eciToGeodetic(pos, gmst(t)), got = subpoint(pos, t);
    near(got.lat, want.latitude / RAD, 0.002, 'latitude');
    near(wrap(got.lon - want.longitude / RAD), 0, 1e-6, 'longitude');
  }
});

test('epochMs reads the element-set epoch', () => {
  // Day 343.51874141 of 2026 is 9 December, 12:26:59.26 UTC.
  const rec = sat.twoline2satrec(
    '1 25544U 98067A   26343.51874141  .00007364  00000+0  13775-3 0  9994',
    '2 25544  51.6298 152.3604 0007263 111.8003 248.3759 15.49805124598937');
  near(epochMs(rec), Date.UTC(2026, 0, 1) + (343.51874141 - 1) * DAY, 50, 'epoch ms');
});

test('geocentric latitude', () => {
  assert.equal(geocentric(0), 0);
  near(geocentric(90) / RAD, 90, 1e-9, 'pole');
  // Largest difference from geodetic is 0.1924 degrees, at 45 degrees.
  near(45 - geocentric(45) / RAD, 0.1924, 0.0005, 'at 45 degrees');
  near(geocentric(-45) / RAD, -geocentric(45) / RAD, 1e-12, 'odd');
});

test('unit vectors', () => {
  assert.deepEqual(unit(0, 0), [1, 0, 0]);
  const u = unit(38.7, -9.1);
  near(Math.hypot(...u), 1, 1e-12, 'length');
  near(unit(90, 123)[2], 1, 1e-12, 'pole');
});
