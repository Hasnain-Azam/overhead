// visible: when the ISS and other bright satellites can be seen with the naked
// eye from the chosen place over the next 5 days. The search runs in
// visible-worker.js; this file fetches what it needs, words the result and
// draws the chosen pass on the globe.
import { DAY, unit, compass } from '../geo.js';
import { BRIGHT, findAll, MIN_EL } from './visible-worker.js';

const DAYS = 5;
const CELESTRAK = 'https://celestrak.org/NORAD/elements/gp.php'; // same service as src/sources.js
const CACHE = 'overhead.visible.tle.v1';
const FRESH = 36 * 3600e3;

// ---------- wording (pure, tested in test/visible.test.mjs) ----------
export function brightness(mag) {
  if (mag <= -2.5) return { word: 'very bright', like: 'brighter than any star in the sky' };
  if (mag <= -1) return { word: 'bright', like: 'about as bright as the brightest stars' };
  if (mag <= 1) return { word: 'fairly bright', like: 'like one of the brighter stars' };
  if (mag <= 2.5) return { word: 'modest', like: 'like an ordinary star' };
  return { word: 'faint', like: 'you will need a dark sky away from street lights' };
}
export const magText = (mag) => `magnitude ${mag < -0.05 ? '−' : ''}${Math.abs(mag).toFixed(1)}`;

// "low in the west", "in the south-west, about a third of the way up"
export function whereToLook(az, el) {
  const dir = compass(az);
  if (el < 20) return `low in the ${dir}`;
  if (el >= 80) return 'almost straight overhead';
  const up = el < 38 ? 'about a third of the way up' : el < 53 ? 'about halfway up' : el < 68 ? 'about two thirds of the way up' : 'high up, most of the way to overhead';
  return `in the ${dir}, ${up}`;
}
export function lasts(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60), r = Math.round((s % 60) / 10) * 10;
  return r === 60 ? `${m + 1} min` : r ? `${m} min ${r} s` : `${m} min`;
}
// The pass worth going outside for: brightest first, then highest.
export function bestOf(passes) {
  return passes.reduce((a, b) => (!a || b.mag < a.mag - 0.05 || (Math.abs(b.mag - a.mag) <= 0.05 && b.p.el > a.p.el) ? b : a), null);
}
// Why there is nothing to see, from the counts the search kept.
export function whyNothing(stats, lat) {
  const iss = stats?.['25544'] ?? { above: 0, brightSky: 0, shadow: 0, faint: 0 };
  const all = Object.values(stats ?? {}).reduce((n, s) => n + s.above, 0);
  const times = (n) => (n === 1 ? 'once' : `${n} times`);
  let first;
  if (all === 0) first = `At this latitude the space stations and Hubble never climb more than ${MIN_EL}° above the horizon: their orbits stay closer to the equator.`;
  else if (iss.above === 0) first = `The ISS does not climb more than ${MIN_EL}° above the horizon here in the next ${DAYS} days, and the other bright satellites only cross in daylight or in Earth's shadow.`;
  else {
    const parts = [];
    if (iss.brightSky) parts.push(`${times(iss.brightSky)} in daylight or twilight`);
    if (iss.shadow) parts.push(`${times(iss.shadow)} in the middle of the night, when it is inside Earth's shadow and unlit`);
    if (iss.faint) parts.push(`${times(iss.faint)} too faintly to pick out`);
    const only = parts.length === 1 ? parts[0].replace(/^(once|\d+ times) /, iss.above === 1 ? '' : 'always ') : '';
    first = `The ISS crosses this sky ${times(iss.above)} in the next ${DAYS} days${only ? `, ${only}` : parts.length ? `: ${parts.join(', and ')}` : ''}.`;
  }
  return `${first} This is normal. A satellite only shows when you are in the dark and it is still catching sunlight, which happens for an hour or two after dusk or before dawn. Its orbit drifts, so good evening or morning passes come round every few weeks${Math.abs(lat) > 52 && all ? ', though less often this far from the equator' : ''}.`;
}

// ---------- the feature ----------
export default function visible(app) {
  const { S, esc, tf, tfs, dayName } = app;
  const mount = app.$('x-visible');
  if (!mount) return;
  const st = { job: 0, passes: null, stats: null, open: null, extra: {}, sig: '' };
  let worker = null;
  try {
    worker = new Worker(new URL('./visible-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => take(data);
    worker.onerror = (e) => { e.preventDefault?.(); worker = null; if (S.place) search(); };
  } catch { worker = null; }

  mount.innerHTML = '<details class="sec vis"><summary><b>Visible to the naked eye</b><span id="vis-head"></span></summary><div id="vis-body"></div></details>';
  const head = mount.querySelector('#vis-head'), body = mount.querySelector('#vis-body');

  // ----- orbital elements -----
  // The ISS and Tiangong are in the page's catalogue. Hubble is not, so its
  // elements come from the bundled swarm file, then from CelesTrak when stale.
  const inCatalogue = (id) => S.sats.find((s) => s.l1.slice(2, 7) === id);
  function elements() {
    return BRIGHT.map((b) => { const s = inCatalogue(b.id) ?? st.extra[b.id]; return s ? { id: b.id, name: b.name, std: b.std, l1: s.l1, l2: s.l2 } : null; }).filter(Boolean);
  }
  const tleEpoch = (l1) => { const y = +l1.slice(18, 20), d = +l1.slice(20, 32); return Date.UTC(y < 57 ? 2000 + y : 1900 + y, 0, 1) + (d - 1) * DAY; };
  function keep(id, l1, l2, at) {
    if (!l1?.startsWith('1 ') || !l2?.startsWith('2 ') || l1.slice(2, 7) !== id) return false;
    const old = st.extra[id];
    if (old && tleEpoch(old.l1) >= tleEpoch(l1)) return false;
    st.extra[id] = { l1, l2, at };
    return true;
  }
  async function loadExtras() {
    const missing = BRIGHT.filter((b) => !inCatalogue(b.id)).map((b) => b.id);
    if (!missing.length) return;
    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(CACHE)) ?? {}; } catch { /* no cache */ }
    for (const id of missing) if (cache[id]) keep(id, cache[id].l1, cache[id].l2, cache[id].at);
    const need = missing.filter((id) => !st.extra[id]);
    if (need.length) {
      try {
        const lines = (await (await fetch(new URL('../../data/swarm.tle', import.meta.url))).text()).split(/\r?\n/);
        for (const id of need) { const i = lines.findIndex((l) => l.startsWith(`1 ${id}`)); if (i >= 0) keep(id, lines[i].trimEnd(), lines[i + 1]?.trimEnd(), 0); }
      } catch { /* the bundled file is optional */ }
    }
    if (S.place) search();
    // Refresh in the background; the page works without it.
    for (const id of missing) {
      const have = st.extra[id];
      if (have && Date.now() - have.at < FRESH) continue;
      try {
        const res = await fetch(`${CELESTRAK}?CATNR=${id}&FORMAT=TLE`, { signal: AbortSignal.timeout(10000) });
        if (!res.ok) continue;
        const [l1, l2] = (await res.text()).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => /^[12] /.test(l));
        const newer = keep(id, l1, l2, Date.now());
        if (st.extra[id]?.l1 === l1) st.extra[id].at = Date.now();
        try { localStorage.setItem(CACHE, JSON.stringify(st.extra)); } catch { /* storage full or blocked */ }
        if (newer && S.place) search();
      } catch { /* offline: keep what we have */ }
    }
  }

  // ----- the search -----
  function search() {
    const sats = elements();
    if (!S.place || !sats.length) return;
    const job = ++st.job, now = Date.now();
    const msg = { job, sats, lat: S.place.lat, lon: S.place.lon, t0: now - 10 * 60000, t1: now + DAYS * DAY };
    if (worker) worker.postMessage(msg);
    else setTimeout(() => take({ job, ...findAll(sats, msg.lat, msg.lon, msg.t0, msg.t1) }), 0);
  }
  function take(data) {
    if (data.job !== st.job) return;
    const u = (ll) => { const v = new Float32Array((ll.length / 2) * 3); for (let i = 0; i < ll.length; i += 2) v.set(unit(ll[i], ll[i + 1]), (i / 2) * 3); return v; };
    st.passes = data.passes.map((p) => ({ ...p, track: u(p.track), lead: u(p.lead), mark: unit(p.mark[0], p.mark[1]) }));
    st.stats = data.stats;
    if (!st.passes.some((p) => p.key === st.open)) st.open = null;
    render(true);
    app.paint();
  }

  // ----- words -----
  const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
  const long = (p) => BRIGHT.find((b) => b.id === p.id)?.long ?? p.name;
  // Day words follow the reader's own clock, like every other time on the page.
  function dayPart(t) {
    const d = dayName(t), h = new Date(t).getHours();
    if (d === 'Today') return h < 4 || h >= 17 ? 'tonight' : h < 12 ? 'this morning' : 'today';
    if (d === 'Tomorrow') return h < 12 ? 'tomorrow morning' : h >= 17 ? 'tomorrow evening' : 'tomorrow';
    return `on ${d}`;
  }
  // True when the reader's clock is clearly not the place's clock (judged from its longitude).
  const farAway = () => S.place && Math.abs(((-new Date().getTimezoneOffset() / 60 - S.place.lon / 15 + 36) % 24) - 12) > 2.5;
  // Dusk or dawn at the place itself, from where the sun is there.
  const duskOrDawn = (t) => ((((t / 3600000 + S.place.lon / 15) % 24) + 24) % 24 >= 12 ? 'after dusk there' : 'before dawn there');
  const upcoming = (now) => (st.passes ?? []).filter((p) => p.t1 > now);
  function headline(list, now) {
    if (!st.passes) return 'Working it out';
    if (!list.length) return `Nothing to see for ${DAYS} days`;
    // Lead with the next one, unless it is dim and a clearly brighter one follows within a day.
    let p = list[0];
    if (p.mag > 1) p = list.find((q) => q.mag <= 1 && q.t0 - now < DAY) ?? p;
    const b = brightness(p.mag).word;
    return p.t0 <= now ? `${p.name} is in the sky now, ${b}` : `${p.name} ${dayPart(p.t0)} at ${tf.format(p.t0)}, ${b}`;
  }
  function steps(p) {
    const deg = (x) => `${Math.round(x.el)}° up`;
    const spot = (x) => `${whereToLook(x.az, x.el)} (${deg(x)})`;
    const begins = { rise: '', shadow: ", as it comes out of Earth's shadow", twilight: ', once the sky is dark enough' }[p.begin];
    const ends = { set: '', shadow: ", as it slips into Earth's shadow", twilight: ', as the sky gets too bright' }[p.end];
    const atStart = p.p.t - p.a.t < 3000, atEnd = p.b.t - p.p.t < 3000;
    const rows = [[p.begin === 'rise' ? 'Rises' : 'Appears', p.a.t, `${cap(spot(p.a))}${atStart ? ', already at its highest' : ''}${begins}`]];
    if (!atStart && !atEnd) rows.push(['Highest', p.p.t, cap(spot(p.p))]);
    rows.push([p.end === 'set' ? 'Sets' : 'Fades', p.b.t, `${cap(spot(p.b))}${atEnd && !atStart ? ', at its highest' : ''}${ends}`]);
    return rows;
  }
  function path(p) {
    const a = compass(p.a.az), m = compass(p.p.az), b = compass(p.b.az);
    const atStart = p.p.t - p.a.t < 3000, atEnd = p.b.t - p.p.t < 3000;
    const there = a === b ? 'there' : `in the ${b}`;
    const tail = p.end === 'shadow' ? `fades out ${there}` : p.end === 'twilight' ? `is lost in the dawn ${there}` : `sets ${there}`;
    const start = p.begin === 'rise' ? `Rises in the ${a}` : `Appears in the ${a}`;
    return a === b ? `${start} and ${tail}` : atStart || atEnd || m === a || m === b ? `${start}, ${tail}` : `${start}, passes through the ${m}, ${tail}`;
  }

  // ----- the section -----
  function render(force) {
    const now = Date.now(), list = upcoming(now), best = bestOf(list);
    const h = headline(list, now), sig = `${h}|${list.length}|${list[0]?.key}|${st.open}`;
    if (!force && sig === st.sig) return;
    st.sig = sig;
    head.textContent = h;
    if (!st.passes) { body.innerHTML = `<p class="vis-note">Checking the next ${DAYS} days for the ISS and other bright satellites.</p>`; return; }
    const names = elements().map((s) => s.name), who = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
    if (!list.length) {
      body.innerHTML = `<p class="vis-none">No bright satellite can be seen from ${esc(S.place.name)} in the next ${DAYS} days.</p><p class="vis-note">${esc(whyNothing(st.stats, S.place.lat))}</p><p class="vis-note">Checked: ${esc(who)}.</p>`;
      return;
    }
    const far = farAway();
    const had = document.activeElement?.closest?.('.vis-row')?.dataset.k;
    const row = (p) => {
      const b = brightness(p.mag), on = st.open === p.key, live = p.t0 <= now;
      const whenText = live ? `Now, until ${tf.format(p.t1)}` : `${dayName(p.t0)} at ${tf.format(p.t0)}`;
      return `<li${p === best ? ' class="best"' : ''}>
        <button type="button" class="vis-row" data-k="${p.key}" aria-expanded="${on}">
          <span class="vis-top"><span class="vis-when">${esc(whenText)}${far ? `<span class="vis-there">, ${duskOrDawn(p.t0)}</span>` : ''}</span><span class="vis-name">${esc(p.name)}${p === best ? '<span class="vis-best">Best</span>' : ''}</span></span>
          <span class="vis-fact">${cap(b.word)}, in view for ${lasts(p.t1 - p.t0)}, up to ${Math.round(p.p.el)}° high</span>
          <span class="vis-path">${esc(path(p))}</span>
        </button>
        ${on ? `<div class="vis-more">
          <dl>${steps(p).map(([k, t, v]) => `<div><dt>${k}</dt><dd><b>${tfs.format(t)}</b> ${esc(v)}</dd></div>`).join('')}</dl>
          <p>${cap(esc(long(p)))}. ${cap(b.word)} at its best (${magText(p.mag)}): ${b.like}. It moves steadily and does not blink; a flashing light is an aeroplane.${app.small.matches ? '' : ' Its path is drawn on the globe: the bright part is where it can be seen.'}</p>
        </div>` : ''}
      </li>`;
    };
    body.innerHTML = `<p class="vis-note">When ${esc(who)} can be seen from ${esc(S.place.name)} without a telescope, over the next ${DAYS} days. Times are in ${esc(app.zone)}${far ? `, your own clock, not the local time in ${esc(S.place.name)}` : ''}. Heights are degrees above the horizon: 0° is the horizon, 90° is straight up.</p>
      <ol class="vis-list">${list.map(row).join('')}</ol>
      <p class="vis-note">Brightness is an estimate: it changes with the angle of the sun and how the satellite is turned. Times can move by a minute or so as orbits are updated, and cloud is not accounted for.</p>`;
    if (had) body.querySelector(`.vis-row[data-k="${had}"]`)?.focus();
  }

  body.addEventListener('click', (e) => {
    const b = e.target.closest('.vis-row');
    if (!b) return;
    st.open = st.open === b.dataset.k ? null : b.dataset.k;
    render(true);
    body.querySelector(`.vis-row[data-k="${b.dataset.k}"]`)?.focus();
    // Secondary: show the pass on the globe, if the list view has the globe to itself.
    if (st.open && !S.selected && S.view === 'list' && !app.small.matches) app.globe.flyTo(app.aim(2500), app.calm.matches ? 0 : 700);
    app.paint();
  });
  mount.querySelector('details').addEventListener('toggle', (e) => { if (!e.target.open && st.open) { st.open = null; render(true); app.paint(); } });

  // The chosen pass on the globe: thin where it is up but unseen, bright where it shows.
  app.layers.push((sc) => {
    const p = st.open && st.passes?.find((q) => q.key === st.open);
    if (!p || !sc.place || S.selected || S.view !== 'list') return;
    const color = app.css('--ink') || '#fff';
    sc.tracks = [...(sc.tracks ?? []), { v: p.lead, color, alpha: 0.4, width: 1.2 }, { v: p.track, color, alpha: 1, width: 3 }];
    if (!sc.marker) sc.marker = { v: p.mark, label: `${p.name} at its highest, ${tf.format(p.p.t)}`, color };
  });

  app.on('place', () => { st.passes = null; st.stats = null; st.open = null; st.job++; render(true); search(); });
  app.on('catalog', () => { loadExtras(); if (S.place) search(); });
  setInterval(() => { if (S.place && st.passes) render(false); }, 30000);
}
