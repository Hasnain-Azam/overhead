// alerts: saved places, alerts before upcoming passes, and a calendar file. Receives the app handle built at the bottom of src/app.js.
// Everything stays in this browser: localStorage for the places, the Notification API for alerts, a Blob for the calendar file. No requests.
import { LEADS, ICS_CAP, MAX_PLACES, normPrefs, placeKey, cleanPlaces, upcoming, due, firedEntry, pruneFired, headline, leadText, describe, buildIcs, icsName } from './alerts-core.js';

const PLACES = 'overhead.places.v1', FIRED = 'overhead.alerts.fired.v1';
const MIN = 60000, TICK = 15000, STALE = 12 * 3600e3;

function read(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }

export default function alerts(app) {
  const { S, $, esc } = app;
  const box = $('x-alerts'), home = $('x-home');
  if (!box) return;

  let places = cleanPlaces(read(PLACES));
  let kept = true;        // false once the browser refuses to store the places
  let ready = false;      // all passes for the open place are in
  let shape = '';         // what the section body was last built for
  let memFired = [];      // alerts already raised, for when storage is unavailable
  let ranOut = false;     // the "alerts have run out" notice was shown for this set of passes
  let broken = false;     // this browser has Notification but cannot raise one from a page

  box.innerHTML = '<details class="sec al"><summary><b>Save and alerts</b><span id="al-head">Not saved</span></summary><div id="al-body"></div></details>';
  const head = $('al-head'), body = $('al-body');
  const tray = document.createElement('div');
  tray.className = 'al-tray'; tray.setAttribute('role', 'status'); tray.setAttribute('aria-live', 'polite');
  document.body.append(tray);

  const rec = () => (S.place ? places.find((p) => placeKey(p) === placeKey(S.place)) : null);
  const persist = () => { kept = write(PLACES, places); renderHome(); };
  const clock = (t) => (app.dayName(t) === 'Today' ? app.tf.format(t) : `${app.tf.format(t)} ${app.dayName(t).toLowerCase()}`);
  const perm = () => (!('Notification' in window) ? 'unsupported' : broken ? 'broken' : Notification.permission);

  // ---------- landing: one click back to a saved place ----------
  function renderHome() {
    if (!home) return;
    home.textContent = '';
    if (!places.length) return;
    const p = document.createElement('p');
    p.className = 'samples al-home'; p.textContent = 'Your saved places';
    for (const s of places) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = s.name;
      if (s.where) b.title = `${s.name}, ${s.where}`;
      b.onclick = () => app.selectPlace({ lat: s.lat, lon: s.lon, name: s.name, ...(s.where ? { where: s.where } : {}) });
      p.append(b);
    }
    home.append(p);
  }

  // ---------- the section ----------
  const calendar = '<div class="al-row"><button type="button" class="btn" id="al-cal" disabled>Download calendar file</button><p id="al-cal-note"></p></div>';
  const fine = '<p class="al-fine" id="al-fine"></p>';
  function build() {
    const name = esc(S.place.name), r = rec();
    if (!r) {
      body.innerHTML = `<p>Save ${name} to come back to it in one click, and to be told before a satellite photographs it.</p>
        <div class="al-row"><button type="button" class="btn solid" id="al-save">Save this place</button></div>
        <p class="al-sub">Or put the next 24 hours in your calendar.</p>${calendar}${fine}`;
      return;
    }
    body.innerHTML = `<p>${name} is saved. <button type="button" class="back" id="al-remove">Remove it</button></p>
      <label class="al-check al-main"><input type="checkbox" id="al-on"> Alert me before passes over ${name}</label>
      <fieldset id="al-opts">
        <legend>What to tell me about</legend>
        <p>Always: passes that will probably photograph the place.</p>
        <label class="al-check"><input type="checkbox" id="al-range"> Also cameras that could be aimed here</label>
        <label class="al-check"><input type="checkbox" id="al-crewed"> Also crewed space stations</label>
        <label class="al-lead" for="al-lead">How long before</label>
        <select id="al-lead">${LEADS.map((m) => `<option value="${m}">${m === 0 ? 'When the pass starts' : m === 60 ? '1 hour' : `${m} minutes`}</option>`).join('')}</select>
      </fieldset>
      <div id="al-live">
        <p id="al-status" role="status"></p>
        <p id="al-perm"></p>
        <button type="button" class="back" id="al-ask" hidden>Allow notifications</button>
        <p>Alerts only arrive while this page is open in a tab. There is no server behind it to send them. To be reminded with the page closed, use the calendar file.</p>
        <div id="al-stale" hidden><p id="al-until"></p><button type="button" class="back" id="al-again">Work out the next 24 hours</button></div>
      </div>
      ${calendar}${fine}`;
  }

  function refresh() {
    if (!S.place) return;
    const r = rec(), prefs = normPrefs(r?.alerts), now = Date.now();
    const want = `${placeKey(S.place)}|${r ? 1 : 0}|${S.place.name}`;
    if (want !== shape) { shape = want; build(); }
    if (r && r.name !== S.place.name) { r.name = S.place.name; if (S.place.where) r.where = S.place.where; persist(); } // a dropped pin gets its name later
    const list = ready ? upcoming(S.passes, prefs, now) : [];
    head.textContent = headline({ saved: !!r, on: prefs.on, ready, next: list[0] ? clock(list[0].t) : null });

    const n = list.length, shown = Math.min(n, ICS_CAP), reminder = `a reminder ${leadText(prefs.lead)}`;
    $('al-cal').disabled = !n;
    $('al-cal-note').textContent = !ready ? 'Working out the passes…'
      : !n ? 'No matching pass in the next 24 hours.'
      : n > ICS_CAP ? `The first ${ICS_CAP} of ${n} matching passes in the next 24 hours, each with ${reminder}. The file stops at ${ICS_CAP} to keep your calendar readable, which covers passes up to ${clock(list[ICS_CAP - 1].t)}.`
      : `${shown} ${shown === 1 ? 'pass' : 'passes'} in the next 24 hours, ${shown === 1 ? 'with' : 'each with'} ${reminder}.`;
    $('al-fine').textContent = kept ? 'Saved places stay in this browser. Nothing is sent anywhere.'
      : 'This browser is not letting the page store anything, so saved places will be forgotten when you close the tab. Nothing is sent anywhere.';
    if (!r) return;

    $('al-on').checked = prefs.on; $('al-range').checked = prefs.range; $('al-crewed').checked = prefs.crewed; $('al-lead').value = String(prefs.lead);
    $('al-opts').disabled = false;
    $('al-live').hidden = !prefs.on;
    if (!prefs.on) return;
    $('al-status').textContent = !ready ? 'Working out the passes…'
      : list[0] ? `Next alert: ${list[0].sat.display} at ${clock(list[0].t)}, ${prefs.lead ? `about ${leadText(prefs.lead)}` : 'as it starts'}.`
      : 'No matching pass in the next 24 hours.';
    const state = perm();
    $('al-perm').textContent = {
      granted: 'Alerts arrive as browser notifications, and as a notice on this page.',
      default: 'Notifications are not allowed yet, so alerts will show as a notice on this page.',
      denied: 'Notifications are blocked for this site, so alerts will show as a notice on this page instead. To get them as notifications, allow them for this site in your browser’s site settings.',
      unsupported: 'This browser has no notifications, so alerts will show as a notice on this page instead.',
      broken: 'This browser can’t raise notifications from a web page, so alerts will show as a notice on this page instead.',
    }[state];
    $('al-ask').hidden = state !== 'default';
    const left = (S.t1 ?? 0) - now;
    $('al-stale').hidden = !ready || left > STALE;
    $('al-until').textContent = left > 0 ? `Passes are worked out until ${app.when(S.t1)}. Alerts stop then.` : 'The passes worked out for this visit have all gone by, so alerts have stopped.';
  }

  // Ask only because the person just switched alerts on (or pressed the button). Never on load.
  async function ask() {
    if (perm() !== 'default') return;
    try { const r = Notification.requestPermission(() => { refresh(); }); if (r?.then) await r; } catch { /* stays on the in-page notice */ }
    refresh();
  }

  body.addEventListener('click', (ev) => {
    const id = ev.target.closest('button')?.id;
    if (id === 'al-save' && S.place) {
      if (places.length >= MAX_PLACES) places.pop();
      const { lat, lon, name, where } = S.place;
      places.unshift(...cleanPlaces([{ lat, lon, name, where }]));
      persist(); refresh(); $('al-on')?.focus();
    } else if (id === 'al-remove') {
      const r = rec(); places = places.filter((p) => p !== r);
      persist(); refresh(); $('al-save')?.focus();
    } else if (id === 'al-cal') download();
    else if (id === 'al-ask') ask();
    else if (id === 'al-again') app.selectPlace(S.place, { keepView: true, push: false });
  });
  body.addEventListener('change', (ev) => {
    const r = rec(), id = ev.target.id; if (!r) return;
    if (id === 'al-on') { r.alerts.on = ev.target.checked; if (r.alerts.on) ask(); }
    else if (id === 'al-range') r.alerts.range = ev.target.checked;
    else if (id === 'al-crewed') r.alerts.crewed = ev.target.checked;
    else if (id === 'al-lead') r.alerts.lead = normPrefs({ lead: +ev.target.value }).lead;
    else return;
    persist(); check();
  });

  // ---------- calendar file ----------
  function download() {
    if (!S.place || !ready) return;
    const { text, count } = buildIcs({ place: S.place, passes: S.passes, prefs: normPrefs(rec()?.alerts), now: Date.now() });
    if (!count) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = icsName(S.place); a.hidden = true;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ---------- raising alerts ----------
  function notice(title, text, action) {
    const el = document.createElement('div');
    el.className = 'al-note';
    const b = document.createElement('b'); b.textContent = title;
    const p = document.createElement('p'); p.textContent = text;
    const row = document.createElement('div');
    if (action) { const go = document.createElement('button'); go.type = 'button'; go.className = 'back'; go.textContent = action.label; go.onclick = () => { action.run(); el.remove(); }; row.append(go); }
    const close = document.createElement('button'); close.type = 'button'; close.className = 'back'; close.textContent = 'Dismiss'; close.onclick = () => el.remove();
    row.append(close); el.append(b, p, row); tray.append(el);
    while (tray.children.length > 4) tray.firstChild.remove();
  }
  function notify(title, text, tag, onclick) {
    if (perm() !== 'granted') return;
    try { const n = new Notification(title, { body: text, tag }); n.onclick = () => { window.focus(); onclick?.(); n.close(); }; }
    catch { broken = true; } // some mobile browsers only allow notifications from a service worker
  }
  function announce(p, now, key) {
    const place = S.place.name, mins = Math.round((p.t0 - now) / MIN);
    const title = `${p.sat.display} over ${place} at ${app.tf.format(p.t)}`;
    const text = `${mins > 1 ? `In ${mins} minutes` : mins === 1 ? 'In a minute' : 'Now'}. ${describe(p, place)}`;
    const show = () => { if (S.passes.includes(p)) app.pick(p); };
    notice(title, text, { label: 'Show this pass', run: show });
    notify(title, text, `overhead|${key}|${p.sat.display}|${Math.round(p.t0 / 600000)}`, show);
  }

  function fired(now) {
    const stored = read(FIRED);
    memFired = pruneFired(memFired.concat(Array.isArray(stored) ? stored : []), now);
    return memFired;
  }

  function check() {
    refresh();
    const r = rec();
    if (!r || !ready || !S.place) return;
    const prefs = normPrefs(r.alerts);
    if (!prefs.on) return;
    const now = Date.now(), key = placeKey(S.place), done = fired(now);
    const list = due(S.passes, prefs, now, done, key);
    if (list.length) {
      for (const p of list) done.push(firedEntry(key, p));
      write(FIRED, done); // before announcing, so another tab on the same place stays quiet
      // Several can come due together (a long lead time, or the page was just opened): name the first, sum up the rest.
      const solo = list.length > 2 ? 1 : list.length;
      for (const p of list.slice(0, solo)) announce(p, now, key);
      if (list.length > solo) {
        const rest = list.length - solo, title = `${rest} more passes over ${S.place.name} soon`;
        const text = `${list.slice(solo, solo + 3).map((p) => `${p.sat.display} at ${app.tf.format(p.t)}`).join(', ')}${rest > 3 ? ' and others' : ''}. They are in the list under “Coming up”.`;
        notice(title, text); notify(title, text, `overhead|${key}|more|${Math.round(now / 600000)}`);
      }
    }
    if (!ranOut && S.t1 && now > S.t1) {
      ranOut = true;
      const title = `Alerts for ${S.place.name} have stopped`, text = 'The 24 hours of passes worked out for this visit have gone by. Work out the next 24 hours to keep getting alerts.';
      const again = () => app.selectPlace(S.place, { keepView: true, push: false });
      notice(title, text, { label: 'Work out the next 24 hours', run: again }); notify(title, text, `overhead|${key}|stopped`, again);
      refresh();
    }
  }

  app.on('place', () => { ready = false; ranOut = false; refresh(); });
  app.on('done', () => { ready = true; check(); });
  setInterval(check, TICK);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  // Another tab saved or removed a place.
  addEventListener('storage', (ev) => { if (ev.key === PLACES || ev.key === null) { places = cleanPlaces(read(PLACES)); renderHome(); check(); } });
  renderHome();
}
