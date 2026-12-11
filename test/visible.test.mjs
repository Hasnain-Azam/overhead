// Run: node --test test/visible.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { observer, frame, look, sunVector, sunAltitude, sunlit, phaseAngle, magnitude, findPasses, findAll, BRIGHT, MIN_EL, DARK_SUN } from '../src/features/visible-worker.js';
import { brightness, whereToLook, lasts, bestOf, whyNothing, magText } from '../src/features/visible.js';
import { subsolar, RAD, DAY } from '../src/geo.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} expected ${b} ± ${tol}, got ${a}`);
const T = Date.parse('2026-12-10T18:00:00Z');
const scale = (v, k) => v.map((x) => x * k);

test('look angles: a point straight above the watcher is at 90°', () => {
  const f = frame(observer(38.7, -9.1), T);
  const p = f.pos.map((x, i) => x + f.up[i] * 400);
  const l = look(f, p);
  near(l.el, 90, 1e-4);
  near(l.range, 400, 1e-6);
});

test('look angles: compass directions', () => {
  const f = frame(observer(-33, -71.6), T);
  const toward = (dir, upKm) => f.pos.map((x, i) => x + dir[i] * 1000 + f.up[i] * upKm);
  near(look(f, toward(f.north, 0)).az % 360, 0, 1e-6, 'north');
  near(look(f, toward(f.east, 0)).az, 90, 1e-6, 'east');
  near(look(f, toward(f.north.map((x) => -x), 0)).az, 180, 1e-6, 'south');
  near(look(f, toward(f.east.map((x) => -x), 0)).az, 270, 1e-6, 'west');
  near(look(f, toward(f.east, 1000)).el, 45, 1e-6, '45° up');
  near(look(f, toward(f.east, 0)).el, 0, 1e-6, 'on the horizon');
});

test('look angles: a geostationary satellite 30° east of a watcher on the equator', () => {
  const obs = observer(0, 0), f = frame(obs, T);
  const r = 42164, th = Math.atan2(f.pos[1], f.pos[0]) + 30 * RAD;
  const l = look(f, [r * Math.cos(th), r * Math.sin(th), 0]);
  near(l.az, 90, 1e-6);
  near(l.el, Math.atan((Math.cos(30 * RAD) - 6378.137 / r) / Math.sin(30 * RAD)) / RAD, 1e-6);
});

test('the watcher sits on the ellipsoid', () => {
  near(Math.hypot(...frame(observer(0, 10), T).pos), 6378.137, 1e-6);
  near(Math.hypot(...frame(observer(90, 0), T).pos), 6356.752, 1e-3);
});

test('sun: overhead at the subsolar point, below the horizon on the far side', () => {
  const s = subsolar(T), sun = sunVector(T);
  near(Math.hypot(...sun), 1, 1e-12);
  near(sunAltitude(frame(observer(s.lat, s.lon), T), sun), 90, 1e-3);
  near(sunAltitude(frame(observer(-s.lat, s.lon + 180), T), sun), -90, 1e-3);
  // Lisbon, 10 December: the sun set about 17:15 UTC and is well down by 18:00, up at noon.
  const lis = observer(38.7223, -9.1393);
  const alt = (iso) => { const t = Date.parse(iso); return sunAltitude(frame(lis, t), sunVector(t)); };
  assert.ok(alt('2026-12-10T18:00:00Z') < -6 && alt('2026-12-10T18:00:00Z') > -12);
  near(alt('2026-12-10T12:30:00Z'), 90 - 38.72 - 22.9, 0.5, 'noon height');
  near(alt('2026-12-10T17:15:00Z'), 0, 1.5, 'sunset');
});

test('shadow: lit on the day side, dark behind the Earth', () => {
  const sun = sunVector(T);
  assert.equal(sunlit(scale(sun, 6800), sun), 1, 'between Earth and sun');
  assert.equal(sunlit(scale(sun, -6800), sun), 0, 'directly behind Earth');
  assert.equal(sunlit(scale(sun, -42164), sun), 0, 'geostationary height, directly behind');
  // any direction at right angles to the sun is lit
  const side = [sun[1], -sun[0], 0], n = Math.hypot(...side);
  assert.equal(sunlit(scale(side, 6800 / n), sun), 1, 'over the terminator');
});

test('shadow: the edge is where the cylinder says, with a soft penumbra', () => {
  const sun = sunVector(T);
  const side = [sun[1], -sun[0], 0].map((x, _, a) => x / Math.hypot(...a));
  const behind = (back, off) => sun.map((x, i) => -x * back + side[i] * off);
  assert.equal(sunlit(behind(3000, 6300), sun), 0, '6300 km off the axis is inside');
  assert.equal(sunlit(behind(3000, 6450), sun), 1, '6450 km off the axis is outside');
  const mid = sunlit(behind(3000, 6378.137), sun);
  assert.ok(mid > 0.2 && mid < 0.8, `the edge is partly lit, got ${mid}`);
  let last = -1;
  for (let off = 6300; off <= 6450; off += 5) { const v = sunlit(behind(3000, off), sun); assert.ok(v >= last, 'never darkens moving outwards'); last = v; }
});

test('phase angle and magnitude', () => {
  const f = frame(observer(10, 20), T), sun = sunVector(T);
  // satellite between the watcher and the sun: the watcher sees its dark side
  near(phaseAngle(f.pos.map((x, i) => x + sun[i] * 500), f, sun), Math.PI, 1e-6);
  near(phaseAngle(f.pos.map((x, i) => x - sun[i] * 500), f, sun), 0, 1e-6);
  near(magnitude(-1.8, 1000, Math.PI / 2), -1.8, 1e-9, 'standard conditions');
  near(magnitude(-1.8, 420, Math.PI / 2), -3.68, 0.01, 'ISS overhead');
  assert.ok(magnitude(0, 1000, 0.3) < magnitude(0, 1000, 1.5), 'fuller phase is brighter');
  assert.ok(magnitude(0, 500, 1) < magnitude(0, 1500, 1), 'closer is brighter');
  near(magnitude(0, 2000, 1) - magnitude(0, 1000, 1), 5 * Math.log10(2), 1e-9, 'inverse square');
});

// ----- end to end, with the bundled elements -----
const cat = JSON.parse(readFileSync(new URL('../data/catalog.json', import.meta.url), 'utf8'));
const row = (id) => cat.sats.find((s) => s[1].slice(2, 7) === id);
const sats = BRIGHT.filter((b) => row(b.id)).map((b) => ({ ...b, l1: row(b.id)[1], l2: row(b.id)[2] }));
const start = Date.parse(cat.fetchedAt);

test('the bundled catalogue has the ISS and Tiangong', () => {
  assert.deepEqual(sats.map((s) => s.id), ['25544', '48274']);
});

for (const [name, lat, lon] of [['Lisbon', 38.7223, -9.1393], ['Valparaíso', -33.0472, -71.6127], ['Kyoto', 35.0116, 135.7681], ['Nairobi', -1.2864, 36.8172]]) {
  test(`passes over ${name} obey the physics`, () => {
    const { passes, stats } = findAll(sats, lat, lon, start, start + 5 * DAY);
    assert.ok(stats['25544'].above >= 10, 'the ISS comes over several times a day');
    assert.ok(stats['25544'].seen < stats['25544'].above, 'most passes cannot be seen');
    const obs = observer(lat, lon);
    let prev = -Infinity;
    for (const p of passes) {
      const tag = `${p.name} ${new Date(p.t0).toISOString()}`;
      assert.ok(p.t0 >= prev, 'sorted by time'); prev = p.t0;
      const secs = (p.t1 - p.t0) / 1000;
      assert.ok(secs >= 30 && secs <= 7.5 * 60, `${tag} lasts ${secs}s`);
      assert.ok(p.p.el < 90 && p.p.el >= MIN_EL - 0.2 && p.p.el <= p.top + 1e-9, `${tag} peak ${p.p.el}`);
      assert.ok(p.a.t <= p.p.t && p.p.t <= p.b.t, `${tag} order`);
      for (const x of [p.a, p.p, p.b]) {
        assert.ok(x.el >= MIN_EL - 0.2, `${tag} above the floor`);
        const sun = sunVector(x.t), f = frame(obs, x.t), alt = sunAltitude(f, sun);
        assert.ok(alt < DARK_SUN + 0.05, `${tag} sky is dark (sun ${alt})`);
        // dusk or dawn, never the dead of night: the sun is not far below the horizon
        assert.ok(alt > -45, `${tag} sun at ${alt}`);
        // local solar time: within about three hours of sunset or sunrise, never around midnight or midday
        const solar = (((x.t / 3600000 + lon / 15) % 24) + 24) % 24;
        assert.ok(solar > 2.5 && solar < 21.5 && !(solar > 8 && solar < 16), `${tag} solar time ${solar.toFixed(2)}h`);
      }
      if (p.begin === 'rise') near(p.a.el, MIN_EL, 0.2, `${tag} rises at the floor`); else assert.ok(p.a.el > MIN_EL, `${tag} appears mid-sky`);
      if (p.end === 'set') near(p.b.el, MIN_EL, 0.2, `${tag} sets at the floor`); else assert.ok(p.b.el > MIN_EL, `${tag} fades mid-sky`);
      assert.ok(p.mag > -6 && p.mag <= 3.5, `${tag} magnitude ${p.mag}`);
      assert.equal(p.track.length % 2, 0);
    }
  });
}

test('a pass that fades in mid-sky ends in shadow, and one that appears mid-sky starts in it', () => {
  const all = [[38.7223, -9.1393], [35.0116, 135.7681], [-1.2864, 36.8172], [-33.0472, -71.6127], [51.5, -0.1], [28.6, 77.2]]
    .flatMap(([lat, lon]) => sats.flatMap((s) => { const rec = findPasses(s, lat, lon, start, start + 5 * DAY); return rec.passes.map((p) => ({ p, s, lat, lon })); }));
  const fades = all.filter(({ p }) => p.end === 'shadow'), appears = all.filter(({ p }) => p.begin === 'shadow');
  assert.ok(fades.length > 0 && appears.length > 0, 'both kinds occur in the sample');
  for (const { p, lon } of fades) { const solar = (((p.b.t / 3600000 + lon / 15) % 24) + 24) % 24; assert.ok(solar > 12, 'fading into shadow is an evening thing'); }
  for (const { p, lon } of appears) { const solar = (((p.a.t / 3600000 + lon / 15) % 24) + 24) % 24; assert.ok(solar < 12, 'coming out of shadow is a morning thing'); }
});

test('far north, nothing clears the horizon', () => {
  const { passes, stats } = findAll(sats, 78.2, 15.6, start, start + 5 * DAY);
  assert.equal(passes.length, 0);
  assert.equal(stats['25544'].above, 0);
  assert.match(whyNothing(stats, 78.2), /never climb/);
});

test('wording', () => {
  assert.equal(brightness(-3.5).word, 'very bright');
  assert.equal(brightness(-1.5).word, 'bright');
  assert.equal(brightness(0.5).word, 'fairly bright');
  assert.equal(brightness(3).word, 'faint');
  assert.equal(magText(-3.44), 'magnitude −3.4');
  assert.equal(magText(2.2), 'magnitude 2.2');
  assert.equal(whereToLook(225, 12), 'low in the south-west');
  assert.equal(whereToLook(225, 30), 'in the south-west, about a third of the way up');
  assert.equal(whereToLook(0, 60), 'in the north, about two thirds of the way up');
  assert.equal(whereToLook(10, 85), 'almost straight overhead');
  assert.equal(lasts(45000), '45 seconds');
  assert.equal(lasts(260000), '4 min 20 s');
  assert.equal(lasts(358000), '6 min');
  assert.equal(bestOf([{ mag: -1, p: { el: 30 } }, { mag: -3, p: { el: 50 } }, { mag: 2, p: { el: 80 } }]).mag, -3);
  assert.equal(bestOf([]), null);
  assert.match(whyNothing({ 25544: { above: 20, seen: 0, brightSky: 12, shadow: 8, faint: 0 } }, 40), /20 times.*12 times in daylight.*8 times in the middle of the night.*normal/);
});
