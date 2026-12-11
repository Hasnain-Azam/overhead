// compare: put a second place beside the current one. The second place gets its own run of
// the pass worker and its own archive search; both places are then classified by the same rules.
const SAMPLES = [
  { name: 'Lisbon', where: 'Portugal', lat: 38.7223, lon: -9.1393 },
  { name: 'Nairobi', where: 'Kenya', lat: -1.2864, lon: 36.8172 },
  { name: 'Kyoto', where: 'Japan', lat: 35.0116, lon: 135.7681 },
  { name: 'Reykjavík', where: 'Iceland', lat: 64.1466, lon: -21.9426 },
  { name: 'Valparaíso', where: 'Chile', lat: -33.0472, lon: -71.6127 },
];
const ARCHIVES = ['s2', 'landsat', 's1'];
const SHARP = { s2: 0, landsat: 1, s1: 2 };
const ABOUT = { s2: 'true colour, 10 m a pixel', landsat: 'true colour, 30 m a pixel', s1: 'radar, 10 m a pixel' };
const ORDER = ['photo', 'probable', 'range', 'over'];
const BINS = 96; // two hours each across the eight days

const coords = (text) => {
  const m = String(text).trim().match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/); if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}` } : null;
};
const same = (a, b) => a && b && Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02;
const num = (n) => n.toLocaleString();
const times = (n) => (n === 0 ? 'not at all' : n === 1 ? 'once' : n === 2 ? 'twice' : `${num(n)} times`);
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

export default function compare(app) {
  const { S, $, esc, img, TIERS, TIER, tf, df, dayName, when, selectPlace, on } = app;
  const mount = $('x-compare'); if (!mount) return;
  const wd = new Intl.DateTimeFormat(undefined, { weekday: 'short' });

  // A link may ask for a comparison. app.js rewrites the address as soon as it picks the place, so read it now.
  const q0 = new URLSearchParams(location.search), vs = coords(q0.get('vs') ?? '');
  let wanted = vs && coords(q0.get('at') ?? '') ? { ...vs, name: q0.get('vsname')?.trim().slice(0, 80) || vs.name } : null;

  // ---------- the section in the panel ----------
  mount.innerHTML = `<details class="sec" id="cmp-sec"><summary><b>Compare with another place</b><span>Side by side</span></summary><div>
    <form class="cmp-form" id="cmp-form" autocomplete="off">
      <label for="cmp-q">Second place</label>
      <div class="cmp-field"><input id="cmp-q" type="text" role="combobox" aria-expanded="false" aria-controls="cmp-hits" aria-autocomplete="list" placeholder="A town, or 35.01, 135.77" spellcheck="false">
        <button type="submit" class="btn">Compare</button></div>
      <ul id="cmp-hits" role="listbox" aria-label="Places found" hidden></ul>
    </form>
    <p class="cmp-try" id="cmp-try"></p>
    <p class="cmp-status" id="cmp-status" role="status"></p>
  </div></details>`;
  const input = $('cmp-q'), list = $('cmp-hits'), status = $('cmp-status'), summary = mount.querySelector('summary');
  let hits = [], cursor = -1, lookup = null, timer = null;

  function showHits() {
    list.hidden = !hits.length; input.setAttribute('aria-expanded', String(!!hits.length));
    list.innerHTML = hits.map((h, i) => `<li role="option" id="cmp-hit-${i}" aria-selected="${i === cursor}" data-i="${i}">${esc(h.name)} <span>${esc(h.where ?? '')}</span></li>`).join('');
    if (cursor >= 0) input.setAttribute('aria-activedescendant', `cmp-hit-${cursor}`); else input.removeAttribute('aria-activedescendant');
  }
  const closeHits = () => { hits = []; cursor = -1; showHits(); };
  const find = (text) => { lookup?.abort(); lookup = new AbortController(); return img.geocode(text, lookup.signal); };
  function choose(place, opener) {
    closeHits();
    if (!S.place) return;
    if (same(place, S.place)) { status.textContent = `That is the place you are already looking at. Pick a different one.`; return; }
    status.textContent = '';
    open(place, opener);
  }
  input.addEventListener('input', () => {
    clearTimeout(timer); status.textContent = '';
    const text = input.value.trim();
    if (text.length < 3 || coords(text)) return closeHits();
    timer = setTimeout(async () => { try { hits = await find(text); cursor = -1; showHits(); } catch { /* typing on; errors surface on submit */ } }, 220);
  });
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      if (!hits.length) return; ev.preventDefault();
      cursor += ev.key === 'ArrowDown' ? 1 : -1; if (cursor >= hits.length) cursor = -1; if (cursor < -1) cursor = hits.length - 1; showHits();
    } else if (ev.key === 'Escape' && hits.length) { ev.stopPropagation(); closeHits(); }
  });
  list.addEventListener('pointerdown', (ev) => { const li = ev.target.closest('li'); if (!li) return; ev.preventDefault(); choose(hits[+li.dataset.i], input); });
  input.addEventListener('blur', () => setTimeout(closeHits, 120));
  $('cmp-form').addEventListener('submit', async (ev) => {
    ev.preventDefault(); clearTimeout(timer);
    const text = input.value.trim(); if (!text) { status.textContent = 'Type a place first.'; return; }
    const direct = coords(text) ?? (cursor >= 0 ? hits[cursor] : null);
    if (direct) return choose(direct, input);
    try {
      const found = hits.length ? hits : await find(text);
      if (found[0]) choose(found[0], input); else { closeHits(); status.textContent = `No place found for “${text}”. Check the spelling, or enter coordinates like 35.01, 135.77.`; }
    } catch (err) { if (err.name !== 'AbortError') status.textContent = 'The place search didn’t answer. Enter coordinates instead, like 35.01, 135.77.'; }
  });
  function renderSamples() {
    const el = $('cmp-try'); el.textContent = 'Or compare with ';
    for (const s of SAMPLES) {
      if (same(s, S.place)) continue;
      const b = document.createElement('button'); b.type = 'button'; b.textContent = s.name; b.onclick = () => choose(s, b); el.append(b);
    }
  }
  renderSamples();

  // ---------- the dialog ----------
  const dlg = document.createElement('dialog');
  dlg.id = 'cmp'; dlg.setAttribute('aria-labelledby', 'cmp-title');
  dlg.innerHTML = `<div class="cmp-wrap">
    <div class="cmp-top"><h2 id="cmp-title"></h2><div class="cmp-acts"><button type="button" class="link" id="cmp-copy">Copy link</button><button type="button" class="link" id="cmp-close">Close</button></div></div>
    <input id="cmp-url" type="text" readonly aria-label="Link to this comparison" hidden>
    <p class="cmp-lead" id="cmp-lead" role="status"></p>
    <div id="cmp-body"></div>
  </div>`;
  document.body.append(dlg);
  let run = null, returnTo = null, cache = null;
  const waiting = [];
  const ready = () => (S.progress >= 1 ? Promise.resolve() : new Promise((ok) => waiting.push(ok)));

  function cancel() {
    if (!run) return;
    run.ctl.abort(); run.worker?.terminate(); run = null;
  }
  dlg.addEventListener('close', () => {
    cancel();
    const to = returnTo; returnTo = null;
    if (to?.isConnected) { const sec = to.closest('details'); if (sec) sec.open = true; to.focus(); }
  });
  $('cmp-close').onclick = () => dlg.close();
  $('cmp-copy').onclick = async (ev) => {
    if (!run) return;
    const b = ev.currentTarget, u = new URL(app.address(run.a), location.href), field = $('cmp-url');
    u.searchParams.delete('pass');
    u.searchParams.set('vs', `${run.b.lat.toFixed(4)},${run.b.lon.toFixed(4)}`); u.searchParams.set('vsname', run.b.name);
    try { await navigator.clipboard.writeText(u.href); b.textContent = 'Link copied'; setTimeout(() => { b.textContent = 'Copy link'; }, 2200); }
    catch { field.value = u.href; field.hidden = false; field.focus(); field.select(); }
  };
  dlg.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.id === 'cmp-retry' && run) open(run.b);
    if (b.id === 'cmp-goto' && run) { const place = run.b; returnTo = null; dlg.close(); selectPlace(place); }
  });

  function open(b, opener) {
    cancel();
    if (opener) returnTo = opener;
    const r = (run = { a: S.place, b, ctl: new AbortController(), worker: null, progress: 0, stage: 'a' });
    $('cmp-title').textContent = `${r.a.name} and ${b.name}`;
    $('cmp-url').hidden = true; $('cmp-copy').textContent = 'Copy link';
    $('cmp-body').innerHTML = '<div class="cmp-prog"><i id="cmp-bar"></i></div>';
    if (!dlg.open) dlg.showModal();
    dlg.scrollTop = 0;
    progress();
    work(r).catch((err) => {
      if (run !== r) return;
      console.error(err);
      $('cmp-lead').textContent = `The comparison with ${b.name} could not be worked out.`;
      $('cmp-body').innerHTML = '<p class="cmp-note"><button type="button" class="btn" id="cmp-retry">Try again</button></p>';
    });
  }
  function progress() {
    const r = run; if (!r || r.stage === 'done') return;
    const k = r.stage === 'a' ? S.progress * 0.1 : r.stage === 'b' ? 0.1 + r.progress * 0.8 : 0.95;
    const text = r.stage === 'a' ? `Finishing the orbits over ${r.a.name} first…`
      : r.stage === 'b' ? `Replaying eight days of orbits over ${r.b.name}…`
      : 'Checking the archives for pictures of both places…';
    if ($('cmp-lead').textContent !== text) $('cmp-lead').textContent = text;
    const bar = $('cmp-bar'); if (bar) bar.style.width = `${(k * 100).toFixed(0)}%`;
  }

  async function work(r) {
    const alive = () => run === r;
    await ready(); if (!alive()) return;
    const { t0, t1, now } = S, sats = S.sats, job = S.job, key = `${job} ${r.b.lat.toFixed(4)} ${r.b.lon.toFixed(4)}`;
    r.win = { t0, t1, now };
    let other = cache?.key === key ? cache.other : null;
    if (!other) {
      r.stage = 'b'; progress();
      const found = img.searchArchive(r.b.lat, r.b.lon, t0 - 20 * 60000, now, r.ctl.signal).then((items) => ({ items, ok: true }), () => ({ items: [], ok: false }));
      const raw = await passesOver(r, sats, t0, t1); if (!alive()) return;
      r.stage = 'pics'; progress();
      const { items, ok } = await found; if (!alive()) return;
      const seen = raw.filter((p) => sats[p.s] && !(sats[p.s].profile.kind === 'side' && !p.inSwath)).map((p) => ({ sat: sats[p.s], t: p.t, sun: p.sun }));
      other = { passes: classify(seen, items, now), ok };
      if (ok) cache = { key, other };
    }
    r.stage = 'pics'; progress();
    // The first place: the same rules over the passes app.js already found, with the archive items it already asked for.
    const mine = await Promise.resolve(S.archive ?? null).catch(() => null); if (!alive() || job !== S.job) return;
    const okA = S.archiveState !== 'failed';
    const A = sum(r.a, mine ? classify(S.passes, mine, now) : S.passes.map((p) => ({ sat: p.sat, t: p.t, future: p.future, item: p.item ?? null, tier: p.item ? 'photo' : p.tier === 'photo' ? 'probable' : p.tier })), okA);
    const B = sum(r.b, other.passes, other.ok);
    r.stage = 'done';
    show(r, A, B);
  }

  // Our own run of the pass worker, so the page's worker stays free for the place on show.
  function passesOver(r, sats, t0, t1) {
    const send = sats.filter((s) => s.profile.kind !== 'geo').map(({ i, l1, l2, profile }) => ({ i, l1, l2, profile }));
    if (!send.length) return Promise.resolve([]);
    return new Promise((ok, fail) => {
      const w = (r.worker = new Worker(new URL('../worker.js', import.meta.url), { type: 'module' })), out = [];
      w.onmessage = ({ data }) => {
        if (run !== r) return;
        for (const p of data.passes) out.push(p);
        r.progress = data.done / data.total; progress();
        if (data.done === data.total) { w.terminate(); r.worker = null; ok(out); }
      };
      w.onerror = () => { w.terminate(); fail(new Error('The pass worker stopped')); };
      w.postMessage({ job: 1, lat: r.b.lat, lon: r.b.lon, t0, t1, sats: send });
    });
  }

  // The tier rules of app.js, with one difference: only pictures held in the Sentinel and Landsat archives count as photographed.
  function classify(passes, items, now) {
    return passes.map((p) => {
      const pr = p.sat.profile, future = p.t > now;
      const dark = pr.kind !== 'crewed' && !pr.night && p.sun < 0;
      let tier = pr.kind === 'crewed' || dark ? 'over' : pr.kind === 'steer' ? 'range' : 'probable', item = null;
      if (!future && tier === 'probable' && ARCHIVES.includes(pr.archive)) {
        const name = img.norm(p.sat.name);
        item = items.find((it) => it.kind === pr.archive && it.platform === name && Math.abs(it.t - p.t) < 12 * 60000) ?? null;
        if (item) tier = 'photo';
      }
      return { sat: p.sat, t: p.t, tier, future, item };
    }).sort((a, b) => a.t - b.t);
  }

  function sum(place, passes, ok) {
    const past = passes.filter((p) => !p.future), counts = { photo: 0, probable: 0, range: 0, over: 0 }, sats = new Map(), days = new Map();
    for (const p of past) {
      counts[p.tier]++; sats.set(p.sat.i, p.sat);
      const d = new Date(p.t).setHours(0, 0, 0, 0), day = days.get(d) ?? { t: d, n: 0 }; day.n++; days.set(d, day);
    }
    const busiest = [...days.values()].sort((a, b) => b.n - a.n || b.t - a.t)[0] ?? null;
    const pics = past.filter((p) => p.item).sort((a, b) => SHARP[a.item.kind] - SHARP[b.item.kind] || b.t - a.t);
    return { place, ok, passes, past, soon: passes.length - past.length, counts, sats, busiest, pics, radar: pics.filter((p) => p.item.kind === 's1').length };
  }

  // ---------- the comparison ----------
  function lead(A, B) {
    const a = A.place.name, b = B.place.name, pa = A.counts.photo, pb = B.counts.photo, na = A.past.length, nb = B.past.length;
    const passes = na === nb ? `${a} and ${b} each had ${plural(na, 'pass', 'passes')} this week.` : `${a} had ${plural(na, 'pass', 'passes')} this week, ${b} ${num(nb)}.`;
    if (!A.ok || !B.ok) return [passes, 'The image archives didn’t answer, so pictures could not be counted for both places.'];
    if (!pa && !pb) return [passes, 'Neither left a picture in the archives.'];
    if (pa === pb) return [`${a} and ${b} were each photographed ${times(pa)} this week.`, passes];
    return [`${a} was photographed ${times(pa)} this week, ${b} ${times(pb)}.`, passes];
  }

  const cell = (n, max, color, note = '') => `<td><div class="cmp-cell"><b>${num(n)}</b><span class="cmp-bar"><i style="width:${max ? ((n / max) * 100).toFixed(1) : 0}%;background:${color}"></i></span></div>${note ? `<small>${note}</small>` : ''}</td>`;
  const blank = (note) => `<td><div class="cmp-cell"><b>–</b><span class="cmp-bar"></span></div><small>${note}</small></td>`;
  function row(label, a, b, color = 'var(--ink)', max = Math.max(a.n, b.n)) {
    const one = (x) => (x.n == null ? blank(x.note) : cell(x.n, max, color, x.note));
    return `<tr><th scope="row">${label}</th>${one(a)}${one(b)}</tr>`;
  }

  function figure(X) {
    const p = X.pics[0], name = esc(X.place.name);
    if (!p) return `<figure><div class="cmp-shot"><p>${X.ok ? 'No picture in the archives this week.' : 'The image archives didn’t answer.'}</p></div><figcaption><b>${name}</b></figcaption></figure>`;
    const shot = img.archiveImage(p.item, X.place.lat, X.place.lon, 480);
    return `<figure><div class="cmp-shot"><p class="cmp-wait">Fetching the picture…</p><img alt="Satellite picture of ${name} from ${esc(p.sat.display)}, ${when(p.t)}" src="${esc(shot.src)}"><span class="cmp-here"></span></div>
      <figcaption><b>${name}</b>, from ${esc(p.sat.display)}, ${when(p.t)}<br>${shot.km} km across, ${ABOUT[p.item.kind]}. The ring marks the place.</figcaption></figure>`;
  }

  function timeline(A, B, win) {
    const { t0, t1, now } = win, w = (t1 - t0) / BINS, H = 64, TOP = 9;
    const bins = (X) => { const out = Array.from({ length: BINS }, () => ({ photo: 0, probable: 0, range: 0, over: 0, n: 0 })); for (const p of X.passes) { const b = out[Math.max(0, Math.min(BINS - 1, Math.floor((p.t - t0) / w)))]; b[p.tier]++; b.n++; } return out; };
    const ba = bins(A), bb = bins(B), max = Math.max(1, ...ba.map((b) => b.n), ...bb.map((b) => b.n)), scale = (H - TOP - 1) / max;
    const nights = []; for (let d = new Date(t0).setHours(24, 0, 0, 0); d < t1; d = new Date(d).setHours(24, 0, 0, 0)) nights.push(d);
    const x = (t) => ((t - t0) / w).toFixed(2);
    const track = (X, list) => {
      let s = `<rect class="t-soon" x="${x(now)}" y="0" width="${(BINS - (now - t0) / w).toFixed(2)}" height="${H}"/>`;
      for (const d of nights) s += `<line class="t-day" x1="${x(d)}" x2="${x(d)}" y1="0" y2="${H}"/>`;
      list.forEach((b, i) => { let y = H; for (const k of ORDER) { if (!b[k]) continue; const h = b[k] * scale; y -= h; s += `<rect class="t-${k}${t0 + i * w >= now ? ' t-later' : ''}" x="${i + 0.12}" y="${y.toFixed(2)}" width="0.76" height="${h.toFixed(2)}"/>`; } });
      for (const p of X.pics) s += `<line class="t-pic" x1="${x(p.t)}" x2="${x(p.t)}" y1="0" y2="${TOP - 3}"/>`;
      const peak = Math.max(...list.map((b) => b.n));
      return `<div class="cmp-track"><p><b>${esc(X.place.name)}</b> <span>at most ${plural(peak, 'pass', 'passes')} in two hours</span></p>
        <svg viewBox="0 0 ${BINS} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(X.place.name)}: passes in two-hour steps across the last 7 days and the next 24 hours, ${plural(X.pics.length, 'picture', 'pictures')} marked. The busiest two hours had ${plural(peak, 'pass', 'passes')}.">${s}</svg></div>`;
    };
    const axis = nights.map((d) => `<span style="left:${(((d - t0) / (t1 - t0)) * 100).toFixed(2)}%">${wd.format(d)}</span>`).join('');
    return `<div class="cmp-time">${track(A, ba)}${track(B, bb)}<div class="cmp-axis" aria-hidden="true">${axis}</div></div>
      <p class="cmp-key">${TIERS.map((t) => `<span><i style="background:var(--${t.key})"></i>${t.label}</span>`).join('')}</p>
      <p class="cmp-note">Each bar is two hours of passes, drawn to the same scale for both places. The ticks along the top mark pictures. The shaded end is the next 24 hours. Days start at midnight in ${esc(app.zone ?? 'your time zone')}.</p>`;
  }

  function fleets(A, B) {
    const names = (list) => list.map((s) => s.display).sort((x, y) => x.localeCompare(y));
    const both = names([...A.sats.values()].filter((s) => B.sats.has(s.i)));
    const onlyA = names([...A.sats.values()].filter((s) => !B.sats.has(s.i))), onlyB = names([...B.sats.values()].filter((s) => !A.sats.has(s.i)));
    const max = Math.max(both.length, onlyA.length, onlyB.length);
    const one = (label, list) => `<div><p class="cmp-cell"><b>${num(list.length)}</b><span class="cmp-bar"><i style="width:${max ? ((list.length / max) * 100).toFixed(1) : 0}%;background:var(--ink)"></i></span></p><p class="cmp-what">${label}</p>
      ${list.length ? `<details><summary>${list.length === 1 ? 'Show its name' : 'Show their names'}</summary><p>${list.map(esc).join(', ')}</p></details>` : ''}</div>`;
    return `<div class="cmp-fleets">${one('Covered both places', both)}${one(`Only ${esc(A.place.name)}`, onlyA)}${one(`Only ${esc(B.place.name)}`, onlyB)}</div>`;
  }

  function show(r, A, B) {
    const [first, second] = lead(A, B), a = esc(A.place.name), b = esc(B.place.name);
    $('cmp-lead').innerHTML = `${esc(first)} <span>${esc(second)}</span>`;
    const pics = (X) => (!X.ok ? { n: null, note: 'The archives didn’t answer' } : { n: X.counts.photo, note: X.counts.photo ? (!X.radar ? 'All in colour' : X.radar === X.counts.photo ? 'All by radar' : `${num(X.counts.photo - X.radar)} in colour, ${num(X.radar)} by radar`) : '' });
    const day = (X) => (X.busiest ? { n: X.busiest.n, note: dayName(X.busiest.t) } : { n: 0, note: '' });
    const tierMax = Math.max(...ORDER.map((k) => Math.max(A.counts[k], B.counts[k])));
    const head = (X) => `<th scope="col">${esc(X.place.name)}${X.place.where ? ` <span>${esc(X.place.where)}</span>` : ''}</th>`;
    const failed = !A.ok || !B.ok;
    $('cmp-body').innerHTML = `
      <table class="cmp-table">
        <thead><tr><td></td>${head(A)}${head(B)}</tr></thead>
        <tbody>
          ${row('Satellites that had it in view', { n: A.sats.size }, { n: B.sats.size })}
          ${row('Passes in the last 7 days', { n: A.past.length }, { n: B.past.length })}
          ${row('Pictures in the archives', pics(A), pics(B), 'var(--photo)')}
          ${row('Busiest day', day(A), day(B))}
          ${row('Due in the next 24 hours', { n: A.soon }, { n: B.soon })}
        </tbody>
        <tbody>
          <tr class="cmp-group"><th colspan="3" scope="colgroup">Passes in the last 7 days, by kind</th></tr>
          ${ORDER.map((k) => row(`<i class="cmp-sw" style="background:var(--${k})"></i>${TIER[k].label}`, { n: A.counts[k] }, { n: B.counts[k] }, `var(--${k})`, tierMax)).join('')}
        </tbody>
      </table>
      ${failed ? '<p class="cmp-note"><button type="button" class="back" id="cmp-retry">Check the archives again</button></p>' : ''}
      <h3>The sharpest picture of each</h3>
      <div class="cmp-shots">${figure(A)}${figure(B)}</div>
      <h3>When the passes came</h3>
      ${timeline(A, B, r.win)}
      <h3>Which satellites</h3>
      ${fleets(A, B)}
      <p class="cmp-note">Pictures are counted the same way for both places: only passes with a picture in the Sentinel-2, Landsat and Sentinel-1 archives count as photographed. Daily weather mosaics and the parked weather satellites are left out, so ${a} may show fewer pictures here than on its own page. Both places cover the same week, up to ${df.format(r.win.now)} at ${tf.format(r.win.now)}.</p>
      <p class="cmp-foot"><button type="button" class="btn" id="cmp-goto">See ${b} on its own</button></p>`;
    for (const im of dlg.querySelectorAll('.cmp-shot img')) {
      const got = () => { im.classList.add('in'); im.parentElement.querySelector('.cmp-wait')?.remove(); };
      im.onload = got; if (im.complete && im.naturalWidth) got();
      im.onerror = () => { im.parentElement.innerHTML = '<p>The archive didn’t send this picture.</p>'; };
    }
  }

  // ---------- the app's events ----------
  on('place', (place) => {
    renderSamples(); status.textContent = '';
    const b = run?.b; cancel();
    if (!dlg.open) return;
    if (b && !same(b, place)) open(b); else dlg.close();
  });
  on('done', () => {
    for (const ok of waiting.splice(0)) ok();
    if (wanted && !dlg.open) { const b = wanted; wanted = null; if (!same(b, S.place)) open(b, summary); }
  });
  setInterval(() => { if (run?.stage === 'a') progress(); }, 300);
}
