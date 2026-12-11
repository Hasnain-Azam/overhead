// live: who has the chosen place within reach at this moment, and who arrives next.
// Receives the app handle built at the bottom of src/app.js.
import { R, RAD, unit, distanceKm, bearing, compass, sunElevation } from '../geo.js';

const NEXT = 4; // how many arrivals to list

// "42 s", "4 min 05 s", "38 min", "2 h 10 min"
function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

export default function live(app) {
  const { S, $, esc, TIER, tf, posAt, pick, layers, on } = app;
  const host = $('x-live');
  if (!host) return;

  host.innerHTML = `<details class="sec live">
    <summary><b>Who is looking right now</b><span class="live-head"></span></summary>
    <div>
      <p class="live-say"></p>
      <div class="live-list live-now"></div>
      <h3 class="live-h">Next up</h3>
      <div class="live-list live-next"></div>
      <p class="live-geo"></p>
    </div>
  </details>`;
  const box = host.firstElementChild, q = (c) => box.querySelector(c);
  const head = q('.live-head'), say = q('.live-say'), nowEl = q('.live-now'), nextH = q('.live-h'), nextEl = q('.live-next'), geoEl = q('.live-geo');

  let ready = false; // all passes for the place are in
  let ahead = [];    // passes not yet over, soonest first
  let inNow = [];    // passes whose window holds this moment
  let timer = 0;

  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const show = (el, yes) => { if (el.hidden === yes) el.hidden = !yes; };

  function sensor(p, t) {
    const pr = p.sat.profile;
    if (pr.sensor === 'optical') return !pr.night && sunElevation(S.place.lat, S.place.lon, t) < 0 ? 'camera, too dark to see' : 'camera';
    return { radar: 'radar', weather: 'weather imager', crew: 'crewed, no survey camera' }[pr.sensor] ?? 'imager';
  }
  function where(p, t) {
    const pos = posAt(p.sat, t);
    if (!pos) return '';
    const km = distanceKm(S.place.lat, S.place.lon, pos.lat, pos.lon);
    return km < 15 ? 'directly overhead' : `${Math.round(km).toLocaleString()} km to the ${compass(bearing(S.place.lat, S.place.lon, pos.lat, pos.lon))}`;
  }

  // Rows are rebuilt only when the satellites in a list change; otherwise only their text is touched.
  function rows(el, list, a, b) {
    const sig = list.map((p) => p.id).join();
    if (el.dataset.sig !== sig) {
      const held = el.contains(document.activeElement) ? document.activeElement.dataset.id : null;
      el.dataset.sig = sig;
      el.innerHTML = list.map((p) => `<button type="button" class="live-row" data-id="${esc(p.id)}" style="--c:${TIER[p.tier].color}"><i></i><span class="nm">${esc(p.sat.display)}</span><span class="cd"></span><span class="ty"></span></button>`).join('');
      if (held) [...el.children].find((r) => r.dataset.id === held)?.focus();
    }
    list.forEach((p, i) => { const r = el.children[i]; put(r.children[2], a(p)); put(r.children[3], b(p)); });
  }

  function tick() {
    if (!S.place) { clearInterval(timer); timer = 0; inNow = []; return; }
    if (document.hidden) return;
    if (!ready) {
      inNow = [];
      put(head, 'Working it out');
      put(say, 'Working through the orbits…');
      for (const el of [nowEl, nextH, nextEl, geoEl]) show(el, false);
      return;
    }
    const t = Date.now();
    if (ahead.length && ahead.some((p) => p.t1 < t)) ahead = ahead.filter((p) => p.t1 >= t);
    inNow = ahead.filter((p) => p.t0 <= t).sort((a, b) => a.t1 - b.t1);
    const next = [];
    for (const p of ahead) { if (p.t0 > t) { next.push(p); if (next.length === NEXT) break; } }

    const n = inNow.length, first = next[0];
    put(head, n ? `${n} in reach now` : first ? `Next: ${first.sat.display} in ${span(first.t0 - t)}` : 'Nothing coming up');
    if (!box.open) return;

    put(say, n ? `${n === 1 ? 'One satellite has' : `${n} satellites have`} this place within reach of a camera or radar at this moment.`
      : first ? 'Nothing has this place within reach at this moment.'
      : 'Nothing has this place within reach, and the passes worked out for the next 24 hours have run out. Choose the place again to refresh them.');
    show(nowEl, n > 0); show(nextH, next.length > 0); show(nextEl, next.length > 0);
    rows(nowEl, inNow, (p) => `leaves in ${span(p.t1 - t)}`, (p) => [sensor(p, t), where(p, t)].filter(Boolean).join(', '));
    rows(nextEl, next, (p) => `in ${span(p.t0 - t)}`, (p) => `${sensor(p, p.t0)}, from ${tf.format(p.t0)}`);
  }

  // The parked weather satellites never arrive or leave: one line, worked out once.
  function parked() {
    const { lat, lon } = S.place, up = [];
    for (const s of S.sats) {
      if (s.profile.kind !== 'geo') continue;
      const p = posAt(s, Date.now()); if (!p) continue;
      const g = distanceKm(lat, lon, p.lat, p.lon) / R;
      const el = Math.atan((Math.cos(g) - R / (R + p.alt)) / Math.sin(g)) / RAD;
      if (el > 5) up.push({ name: s.display, el });
    }
    up.sort((a, b) => b.el - a.el);
    show(geoEl, up.length > 0);
    if (!up.length) return;
    const names = up.slice(0, 2).map((s) => s.name), more = up.length - names.length;
    put(geoEl, `Not counted here: ${up.length === 1 ? `${names[0]}, a weather satellite parked far above the equator, which keeps` : `${up.length} weather satellites parked far above the equator (${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}), which keep`} this place in view all the time.`);
  }

  on('place', () => {
    ready = false; ahead = []; inNow = [];
    nowEl.dataset.sig = nextEl.dataset.sig = '';
    if (!timer) timer = setInterval(tick, 1000);
    tick();
  });
  on('done', () => {
    const t = Date.now();
    // Only sensors that can actually see: a camera in the dark or a crewed station is overhead, not looking.
    ahead = S.passes.filter((p) => p.t1 >= t && p.tier !== 'over').sort((a, b) => a.t0 - b.t0);
    ready = true;
    parked();
    tick();
  });
  box.addEventListener('toggle', () => { if (box.open) tick(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && timer) tick(); });
  box.addEventListener('click', (ev) => {
    const row = ev.target.closest('.live-row');
    if (row) pick(S.byId.get(row.dataset.id));
  });

  // On the globe: a marker for each satellite in reach, when the globe is showing this moment and no single pass.
  layers.push((scene) => {
    if (!S.place || !ready || S.selected || S.scrub != null || S.view !== 'list' || !inNow.length) return;
    const t = scene.time, lone = S.hover ?? null, out = [];
    for (const p of inNow) {
      if (p === lone || t < p.t0 || t > p.t1) continue;
      const pos = posAt(p.sat, t);
      if (pos) out.push({ v: unit(pos.lat, pos.lon), label: p.sat.display, color: TIER[p.tier].map ?? TIER[p.tier].color });
    }
    if (out.length) scene.markers = (scene.markers ?? []).concat(out);
  });
}
