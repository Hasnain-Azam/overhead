// Pure helpers for saved places and alerts. No DOM, no storage, no network: everything here runs under node --test.

export const LEADS = [0, 5, 10, 15, 30, 60];
export const DEFAULT_PREFS = Object.freeze({ on: false, range: false, crewed: false, lead: 10 });
export const ICS_CAP = 40;
export const MAX_PLACES = 30;
const MIN = 60000;
// A recomputed pass can move by a few seconds as the orbit data ages. Within this window it is the same pass.
const SAME_PASS = 10 * MIN;

export function normPrefs(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return { on: r.on === true, range: r.range === true, crewed: r.crewed === true, lead: LEADS.includes(r.lead) ? r.lead : DEFAULT_PREFS.lead };
}

// Two places are the same saved place when they agree to about 100 metres.
export const placeKey = (p) => `${(+p.lat).toFixed(3)},${(+p.lon).toFixed(3)}`;

// Whatever was in storage, hand back only well-formed places.
export function cleanPlaces(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set(), out = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object' || typeof r.lat !== 'number' || typeof r.lon !== 'number') continue;
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon) || Math.abs(r.lat) > 90 || Math.abs(r.lon) > 180) continue;
    const p = { lat: r.lat, lon: r.lon, name: String(r.name ?? '').trim().slice(0, 80) || placeKey(r), alerts: normPrefs(r.alerts) };
    if (typeof r.where === 'string' && r.where.trim()) p.where = r.where.trim().slice(0, 80);
    const k = placeKey(p);
    if (seen.has(k)) continue;
    seen.add(k); out.push(p);
    if (out.length === MAX_PLACES) break;
  }
  return out;
}

const isCrewed = (p) => p?.sat?.profile?.kind === 'crewed';

// Which passes the person asked to hear about. Probable photographs always; aimed cameras and crewed stations by choice.
export function matches(pass, prefs) {
  if (!pass || !Number.isFinite(pass.t0)) return false;
  if (isCrewed(pass)) return !!prefs.crewed;
  if (pass.tier === 'probable' || pass.tier === 'photo') return true;
  if (pass.tier === 'range') return !!prefs.range;
  return false;
}

// Matching passes that have not started yet, soonest first.
export function upcoming(passes, prefs, now) {
  return passes.filter((p) => matches(p, prefs) && p.t0 > now).sort((a, b) => a.t0 - b.t0);
}

export const satKey = (p) => String(p.sat?.l1?.slice(2, 7).trim() || p.sat?.display || 'sat');
export const firedEntry = (key, p) => ({ k: key, s: satKey(p), t: p.t0 });
export function wasFired(fired, key, p) {
  const s = satKey(p);
  return fired.some((f) => f.k === key && f.s === s && Math.abs(f.t - p.t0) < SAME_PASS);
}

// Drop malformed, old and repeated records of alerts already raised.
export function pruneFired(fired, now) {
  const seen = new Set(), out = [];
  for (const f of Array.isArray(fired) ? fired : []) {
    if (!f || typeof f.k !== 'string' || typeof f.s !== 'string' || !Number.isFinite(f.t) || f.t < now - 3 * 3600e3) continue;
    const id = `${f.k}|${f.s}|${f.t}`;
    if (seen.has(id)) continue;
    seen.add(id); out.push({ k: f.k, s: f.s, t: f.t });
  }
  return out.slice(-400);
}

// The scheduling decision: passes to announce right now. Inside the lead time, not over yet, not announced before.
export function due(passes, prefs, now, fired, key) {
  if (!prefs.on) return [];
  const lead = prefs.lead * MIN, out = [];
  for (const p of passes) {
    if (!matches(p, prefs) || now < p.t0 - lead || now >= Math.max(p.t1 ?? p.t0, p.t0 + MIN)) continue;
    if (wasFired(fired, key, p) || out.some((q) => satKey(q) === satKey(p) && Math.abs(q.t0 - p.t0) < SAME_PASS)) continue;
    out.push(p);
  }
  return out.sort((a, b) => a.t0 - b.t0);
}

export function headline({ saved, on, ready, next }) {
  if (!saved) return 'Not saved';
  if (!on) return 'Saved, alerts off';
  if (!ready) return 'Saved, alerts on';
  return next ? `Saved, alerts on: next at ${next}` : 'Saved, alerts on: none due';
}

export const leadText = (lead) => (lead === 0 ? 'when it starts' : lead === 60 ? '1 hour before' : `${lead} minutes before`);

// One plain sentence about what an upcoming pass will do.
export function describe(pass, placeName) {
  const pr = pass.sat?.profile ?? {};
  const noun = { radar: 'radar', weather: 'imager', optical: 'camera' }[pr.sensor] ?? 'camera';
  if (isCrewed(pass)) return `A crewed space station will cross the sky over ${placeName}.`;
  if (pass.tier === 'range') return `Its ${noun} could be aimed at ${placeName}. Only its operator will know whether it is.`;
  return `It will probably photograph ${placeName}: its ${noun} never switches off.`;
}

// ---------- calendar file (RFC 5545) ----------
export function icsEscape(text) {
  return String(text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ')
    .replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function icsStamp(ms) {
  const d = new Date(ms), z = (n, w = 2) => String(n).padStart(w, '0');
  return `${z(d.getUTCFullYear(), 4)}${z(d.getUTCMonth() + 1)}${z(d.getUTCDate())}T${z(d.getUTCHours())}${z(d.getUTCMinutes())}${z(d.getUTCSeconds())}Z`;
}

const enc = new TextEncoder();
// Fold a content line so no physical line is longer than 75 octets, never splitting a character.
export function foldLine(line) {
  const parts = [];
  let cur = '', size = 0, limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > limit) { parts.push(cur); cur = ''; size = 0; limit = 74; }
    cur += ch; size += n;
  }
  parts.push(cur);
  return parts.join('\r\n ');
}

const slug = (s) => String(s).replace(/[^A-Za-z0-9.-]+/g, '_');

// Returns { text, count, total }: the file, how many passes are in it, and how many matched before the cap.
export function buildIcs({ place, passes, prefs, now, cap = ICS_CAP }) {
  const all = upcoming(passes, prefs, now), list = all.slice(0, cap), key = placeKey(place);
  const name = String(place.name ?? key), stamp = icsStamp(now);
  const trigger = prefs.lead > 0 ? `-PT${prefs.lead}M` : 'PT0S';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Overhead//Satellite passes//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', `X-WR-CALNAME:${icsEscape(`Satellite passes over ${name}`)}`];
  for (const p of list) {
    const sat = String(p.sat?.display ?? 'A satellite'), end = Math.max(p.t1 ?? 0, p.t0 + MIN);
    const about = [describe(p, name)];
    if (Number.isFinite(p.el)) about.push(`Highest point: ${Math.round(p.el)}° above the horizon.`);
    about.push('Worked out by Overhead from public orbit data. The time can drift by a minute or so.');
    lines.push('BEGIN:VEVENT',
      `UID:${slug(satKey(p))}-${Math.round(p.t0 / 1000)}-${slug(key)}@overhead.invalid`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icsStamp(p.t0)}`,
      `DTEND:${icsStamp(end)}`,
      `SUMMARY:${icsEscape(`${sat} over ${name}`)}`,
      `DESCRIPTION:${icsEscape(about.join('\n'))}`,
      `LOCATION:${icsEscape(place.where ? `${name}, ${place.where}` : name)}`,
      `GEO:${(+place.lat).toFixed(4)};${(+place.lon).toFixed(4)}`,
      'TRANSP:TRANSPARENT',
      'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(`${sat} over ${name}`)}`, `TRIGGER:${trigger}`, 'END:VALARM',
      'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return { text: lines.map(foldLine).join('\r\n') + '\r\n', count: list.length, total: all.length };
}

export const icsName = (place) => `overhead-${slug(String(place.name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')).replace(/^_+|_+$/g, '').toLowerCase().slice(0, 40) || 'passes'}.ics`;
