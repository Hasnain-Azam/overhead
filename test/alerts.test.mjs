import test from 'node:test';
import assert from 'node:assert/strict';
import { normPrefs, placeKey, cleanPlaces, matches, upcoming, due, firedEntry, wasFired, pruneFired, headline, leadText, describe,
  icsEscape, icsStamp, foldLine, buildIcs, icsName, ICS_CAP, MAX_PLACES } from '../src/features/alerts-core.js';

const MIN = 60000, NOW = Date.UTC(2026, 11, 10, 18, 0, 0);
const sat = (display, kind = 'swath', sensor = 'optical', norad = '40697') => ({ display, l1: `1 ${norad}U 15028A   26344.5`, profile: { kind, sensor } });
const pass = (mins, tier = 'probable', s = sat('Sentinel-2A'), extra = {}) => ({ sat: s, t0: NOW + mins * MIN, t: NOW + mins * MIN + 90e3, t1: NOW + mins * MIN + 180e3, el: 54.4, tier, future: true, ...extra });
const ISS = sat('ISS (Zarya)', 'crewed', undefined, '25544');
const ON = { on: true, range: false, crewed: false, lead: 10 };
const lisbon = { lat: 38.7223, lon: -9.1393, name: 'Lisbon', where: 'Portugal' };
const KEY = placeKey(lisbon);

test('prefs fall back to safe defaults', () => {
  assert.deepEqual(normPrefs(undefined), { on: false, range: false, crewed: false, lead: 10 });
  assert.deepEqual(normPrefs({ on: 'yes', range: 1, crewed: true, lead: 7 }), { on: false, range: false, crewed: true, lead: 10 });
  assert.equal(normPrefs({ lead: 0 }).lead, 0);
});

test('stored places are validated, deduplicated and capped', () => {
  const raw = [lisbon, { ...lisbon, name: 'Lisboa' }, { lat: 'x', lon: 2 }, null, { lat: 95, lon: 0, name: 'nowhere' }, { lat: 1, lon: 2, name: 'x'.repeat(200), alerts: { on: true, lead: 30 } }];
  const out = cleanPlaces(raw);
  assert.equal(out.length, 2);
  assert.equal(out[0].name, 'Lisbon');
  assert.equal(out[1].name.length, 80);
  assert.deepEqual(out[1].alerts, { on: true, range: false, crewed: false, lead: 30 });
  assert.deepEqual(cleanPlaces('junk'), []);
  assert.equal(cleanPlaces(Array.from({ length: 80 }, (_, i) => ({ lat: i, lon: i, name: `p${i}` }))).length, MAX_PLACES);
});

test('matching follows the chosen kinds', () => {
  assert.equal(matches(pass(5, 'probable'), ON), true);
  assert.equal(matches(pass(5, 'range'), ON), false);
  assert.equal(matches(pass(5, 'range'), { ...ON, range: true }), true);
  assert.equal(matches(pass(5, 'over'), { ...ON, range: true, crewed: true }), false, 'a camera passing in the dark never matches');
  assert.equal(matches(pass(5, 'over', ISS), ON), false);
  assert.equal(matches(pass(5, 'over', ISS), { ...ON, crewed: true }), true);
});

test('upcoming keeps only matching passes that have not started, soonest first', () => {
  const list = upcoming([pass(90), pass(-5), pass(20), pass(40, 'range'), pass(30, 'over', ISS)], ON, NOW);
  assert.deepEqual(list.map((p) => (p.t0 - NOW) / MIN), [20, 90]);
});

test('an alert is due inside the lead time and only once', () => {
  const p = pass(12), fired = [];
  assert.deepEqual(due([p], ON, NOW, fired, KEY), [], 'too early');
  assert.deepEqual(due([p], ON, NOW + 2 * MIN, fired, KEY), [p], 'exactly at the lead time');
  assert.deepEqual(due([p], { ...ON, on: false }, NOW + 5 * MIN, fired, KEY), [], 'alerts off');
  fired.push(firedEntry(KEY, p));
  assert.deepEqual(due([p], ON, NOW + 5 * MIN, fired, KEY), [], 'already announced');
  assert.deepEqual(due([p], ON, NOW + 16 * MIN, [], KEY), [], 'the pass is over');
  assert.equal(due([p], { ...ON, lead: 0 }, NOW + 11 * MIN, [], KEY).length, 0);
  assert.equal(due([p], { ...ON, lead: 0 }, NOW + 12 * MIN, [], KEY).length, 1);
});

test('dedupe survives a recomputed pass, and is per place and per satellite', () => {
  const p = pass(8), fired = [firedEntry(KEY, p)];
  const again = pass(8, 'probable', sat('Sentinel-2A'), { t0: p.t0 + 40e3 });
  assert.equal(wasFired(fired, KEY, again), true, 'same pass, shifted 40 seconds');
  assert.equal(wasFired(fired, placeKey({ lat: 1, lon: 2 }), p), false, 'another place');
  assert.equal(wasFired(fired, KEY, pass(8, 'probable', sat('Landsat 9', 'swath', 'optical', '49260'))), false, 'another satellite');
  assert.equal(wasFired(fired, KEY, pass(108)), false, 'the next orbit of the same satellite');
  assert.equal(due([p, again], ON, NOW, [], KEY).length, 1, 'a doubled pass in one batch is announced once');
});

test('fired records are pruned', () => {
  const junk = [{ k: KEY, s: 'a', t: NOW }, { k: KEY, s: 'a', t: NOW }, { k: KEY, s: 'b', t: NOW - 5 * 3600e3 }, { k: 1 }, null];
  assert.deepEqual(pruneFired(junk, NOW), [{ k: KEY, s: 'a', t: NOW }]);
  assert.deepEqual(pruneFired('junk', NOW), []);
});

test('headline and small phrases', () => {
  assert.equal(headline({ saved: false }), 'Not saved');
  assert.equal(headline({ saved: true, on: false, ready: true }), 'Saved, alerts off');
  assert.equal(headline({ saved: true, on: true, ready: false }), 'Saved, alerts on');
  assert.equal(headline({ saved: true, on: true, ready: true, next: '18:42' }), 'Saved, alerts on: next at 18:42');
  assert.equal(headline({ saved: true, on: true, ready: true, next: null }), 'Saved, alerts on: none due');
  assert.equal(leadText(0), 'when it starts');
  assert.equal(leadText(60), '1 hour before');
  assert.match(describe(pass(5, 'range', sat('ICEYE-X2', 'steer', 'radar')), 'Lisbon'), /radar could be aimed at Lisbon/);
  assert.match(describe(pass(5, 'over', ISS), 'Lisbon'), /crewed space station/);
});

test('ics text escaping and UTC stamps', () => {
  assert.equal(icsEscape('a,b;c\\d\r\ne\nf'), 'a\\,b\\;c\\\\d\\ne\\nf');
  assert.equal(icsEscape('tab\there\u0007'), 'tab here ');
  assert.equal(icsStamp(Date.UTC(2026, 0, 2, 3, 4, 5)), '20260102T030405Z');
});

test('lines fold at 75 octets without splitting characters', () => {
  const bytes = (s) => Buffer.byteLength(s, 'utf8');
  assert.equal(foldLine('SUMMARY:short'), 'SUMMARY:short');
  assert.equal(foldLine('x'.repeat(75)), 'x'.repeat(75));
  for (const line of ['DESCRIPTION:' + 'x'.repeat(300), 'SUMMARY:' + 'Valparaíso é ø 京都 🛰 '.repeat(20)]) {
    const parts = foldLine(line).split('\r\n');
    assert.ok(parts.length > 1);
    for (const part of parts) assert.ok(bytes(part) <= 75, `${bytes(part)} octets`);
    for (const part of parts.slice(1)) assert.equal(part[0], ' ');
    assert.equal(parts.map((x, i) => (i ? x.slice(1) : x)).join(''), line, 'unfolding gives the line back');
    assert.ok(!foldLine(line).includes('�'));
  }
});

test('the calendar file is valid RFC 5545', () => {
  const place = { lat: 38.7223, lon: -9.1393, name: 'Lisbon; "old, town"\nline', where: 'Portugal' };
  const passes = [pass(30), pass(-3), pass(200, 'range'), pass(90, 'over', ISS), pass(400, 'probable', sat('NOAA 20 (JPSS-1) with a very long name that goes on and on and on and on', 'swath', 'weather', '43013'))];
  const { text, count, total } = buildIcs({ place, passes, prefs: { ...ON, lead: 15 }, now: NOW });
  assert.equal(count, 2); assert.equal(total, 2);
  assert.ok(text.endsWith('END:VCALENDAR\r\n'));
  assert.equal(text.replace(/\r\n/g, '').match(/[\r\n]/), null, 'every line break is CRLF');
  const phys = text.split('\r\n').slice(0, -1);
  for (const l of phys) assert.ok(Buffer.byteLength(l, 'utf8') <= 75, l);
  const lines = text.replace(/\r\n /g, '').split('\r\n').slice(0, -1);
  for (const l of lines) assert.match(l, /^[A-Z-]+[:;]/, l);
  assert.deepEqual(lines.slice(0, 3), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Overhead//Satellite passes//EN']);
  const n = (re) => lines.filter((l) => re.test(l)).length;
  assert.equal(n(/^BEGIN:VEVENT$/), 2); assert.equal(n(/^END:VEVENT$/), 2);
  assert.equal(n(/^BEGIN:VALARM$/), 2); assert.equal(n(/^END:VALARM$/), 2);
  assert.equal(n(/^TRIGGER:-PT15M$/), 2); assert.equal(n(/^ACTION:DISPLAY$/), 2);
  assert.equal(n(/^DTSTAMP:20261210T180000Z$/), 2);
  assert.equal(n(/^DTSTART:\d{8}T\d{6}Z$/), 2); assert.equal(n(/^DTEND:\d{8}T\d{6}Z$/), 2);
  assert.ok(lines.includes('DTSTART:20261210T183000Z')); assert.ok(lines.includes('DTEND:20261210T183300Z'));
  const uids = lines.filter((l) => l.startsWith('UID:'));
  assert.equal(new Set(uids).size, 2);
  for (const u of uids) assert.match(u, /^UID:[A-Za-z0-9._-]+@overhead\.invalid$/);
  assert.ok(lines.includes('SUMMARY:Sentinel-2A over Lisbon\\; "old\\, town"\\nline'));
  assert.ok(lines.includes('LOCATION:Lisbon\\; "old\\, town"\\nline\\, Portugal'));
  assert.ok(lines.includes('GEO:38.7223;-9.1393'));
  assert.match(lines.find((l) => l.startsWith('DESCRIPTION:It will')), /Highest point: 54° above the horizon\.\\nWorked out/);
  // Same input, same UIDs: importing twice updates events instead of doubling them.
  assert.deepEqual(buildIcs({ place, passes, prefs: { ...ON, lead: 15 }, now: NOW + MIN }).text.match(/UID:.*/g), text.match(/UID:.*/g));
});

test('the calendar file is capped, and a zero lead still has a valid trigger', () => {
  const passes = Array.from({ length: 70 }, (_, i) => pass(10 + i * 15));
  const { text, count, total } = buildIcs({ place: lisbon, passes, prefs: { ...ON, lead: 0 }, now: NOW });
  assert.equal(count, ICS_CAP); assert.equal(total, 70);
  assert.equal(text.match(/BEGIN:VEVENT/g).length, ICS_CAP);
  assert.equal(text.match(/TRIGGER:PT0S/g).length, ICS_CAP);
  const empty = buildIcs({ place: lisbon, passes: [], prefs: ON, now: NOW });
  assert.equal(empty.count, 0);
  assert.ok(empty.text.startsWith('BEGIN:VCALENDAR\r\n'));
  assert.equal(icsName({ name: 'Valparaíso, Chile' }), 'overhead-valparaiso_chile.ics');
  assert.equal(icsName({ name: '京都' }), 'overhead-passes.ics');
});
