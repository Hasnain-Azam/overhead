// Run from the project directory: node --test test/places.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build, use, search, match, fold, ready, NONE } from '../src/places.js';

const file = fileURLToPath(new URL('../data/places.json', import.meta.url));
const doc = JSON.parse(readFileSync(file, 'utf8'));
use(build(doc));
const first = (q) => search(q, 6)[0];
const label = (h) => `${h.name}, ${h.where}`;
const populationOf = (h) => { let pop = 0; for (let i = 0; i < doc.n.length; i++) { pop = i ? pop - doc.p[i] : doc.p[i]; if (doc.n[i] === h.name && doc.y[i] === Math.round(h.lat * 1e4) && doc.x[i] === Math.round(h.lon * 1e4)) return pop; } return -1; };

test('the file is small, dated and credited', () => {
  assert.ok(statSync(file).size < 1_300_000, `places.json is ${statSync(file).size} bytes`);
  assert.match(doc.date, /^\d{4}-\d\d-\d\d$/);
  assert.match(doc.source, /GeoNames/);
  assert.equal(doc.licence, 'CC BY 4.0');
  assert.ok(doc.n.length > 25000 && doc.n.length < 60000, `${doc.n.length} rows`);
  for (const col of ['r', 'y', 'x', 'p']) assert.equal(doc[col].length, doc.n.length, `column ${col}`);
  assert.ok(ready());
});

test('results have the shape the geocoder returns', () => {
  const h = first('lisbon');
  assert.deepEqual(Object.keys(h).sort(), ['lat', 'lon', 'name', 'where']);
  assert.equal(h.name, 'Lisbon');
  assert.match(h.where, /Portugal$/);
  assert.ok(Math.abs(h.lat - 38.72) < 0.1 && Math.abs(h.lon + 9.14) < 0.1, `${h.lat}, ${h.lon}`);
  for (const p of search('a', 6).concat(search('san', 50))) assert.ok(Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180);
});

test('accents and case do not matter', () => {
  assert.equal(fold('Reykjavík'), 'reykjavik');
  assert.equal(first('reykjavik').name, 'Reykjavík');
  assert.equal(first('REYKJAVÍK').name, 'Reykjavík');
  assert.equal(first('sao paulo').name, 'São Paulo');
  assert.match(first('sao paulo').where, /Brazil$/);
  assert.equal(first('São Paulo').name, 'São Paulo');
  assert.equal(first('zurich').name, 'Zürich');
  assert.equal(first('malmo').name, 'Malmö');
  assert.equal(first('lodz').name, 'Łódź');
});

test('other spellings find the city', () => {
  assert.equal(first('cologne').name, 'Köln');
  assert.equal(first('koeln').name, 'Köln');
  assert.equal(first('bombay').name, 'Mumbai');
  assert.equal(first('st petersburg').name, 'Saint Petersburg');
  assert.equal(first('st. louis').name, 'St. Louis');
});

test('ranking: the whole name first, then size', () => {
  assert.equal(label(first('paris')), 'Paris, Île-de-France, France');
  assert.equal(label(first('london')), 'London, England, United Kingdom');
  assert.equal(first('york').name, 'York');
  assert.ok(search('york', 6).some((h) => h.name === 'New York City'), 'a later word still matches');
  // A start-of-name match beats a match inside a name.
  const names = search('lond', 6).map((h) => h.name);
  assert.equal(names[0], 'London');
});

test('ranking: a short prefix returns big cities first', () => {
  const san = search('san', 6).map((h) => h.name);
  assert.equal(san.length, 6);
  assert.equal(san[0], 'Santiago');
  assert.ok(!san.includes('San'), 'the small town called San should not crowd out the big cities');
  // Every result starts with the text and has at least a million people, biggest first.
  const sizes = search('san', 6).map((h) => { assert.ok(fold(h.name).startsWith('san'), h.name); return populationOf(h); });
  for (const size of sizes) assert.ok(size >= 1_000_000, `${san} ${sizes}`);
  assert.deepEqual(sizes, [...sizes].sort((a, b) => b - a));
  assert.ok(search('san f', 6)[0].name === 'San Francisco');
});

test('a region or country after the name picks the right one', () => {
  assert.equal(label(first('springfield, il')), 'Springfield, Illinois, United States');
  assert.equal(label(first('Springfield, Illinois')), 'Springfield, Illinois, United States');
  assert.equal(label(first('springfield il')), 'Springfield, Illinois, United States');
  assert.equal(label(first('springfield, ma')), 'Springfield, Massachusetts, United States');
  assert.notEqual(label(first('springfield')), 'Springfield, Illinois, United States'); // Missouri's is bigger
  assert.equal(label(first('paris, texas')), 'Paris, Texas, United States');
  assert.equal(label(first('paris texas')), 'Paris, Texas, United States');
  assert.equal(label(first('paris, fr')), 'Paris, Île-de-France, France');
  assert.equal(label(first('london, canada')), 'London, Ontario, Canada');
  assert.equal(label(first('london uk')), 'London, England, United Kingdom');
  assert.equal(label(first('san jose, costa rica')), 'San José, Costa Rica');
  assert.equal(first('san jose ca').where, 'California, United States');
  assert.equal(label(first('springfield, illinois, usa')), 'Springfield, Illinois, United States');
  // A half-typed region still narrows.
  assert.ok(search('springfield, i', 6).every((h) => /, United States$/.test(h.where) && /^I/.test(h.where)));
  assert.equal(search('paris, atlantis', 6).length, 0);
});

test('match quality is reported, and nonsense finds nothing', () => {
  assert.equal(match('paris').best, 0);
  assert.equal(match('pari').best, 1);
  assert.equal(match('zzzqqq').best, NONE);
  assert.deepEqual(search('zzzqqq'), []);
  assert.deepEqual(search(''), []);
  assert.deepEqual(search('p'), []);
  assert.deepEqual(search(' , '), []);
  assert.ok(search('eiffel tower').length === 0);
  assert.equal(search('san', 3).length, 3);
});

test('a query takes well under 10 ms', () => {
  const queries = ['san', 'paris', 'sao paulo', 'springfield, il', 'new york', 'st', 'al', 'burg', 'san jose ca', 'london uk', 'zzzqqq', 'los angeles california', 'a b c d', 'reykjavik'];
  for (const q of queries) search(q, 6); // warm up
  let worst = 0, total = 0, runs = 0;
  for (let round = 0; round < 5; round++) for (const q of queries) {
    const t = performance.now(); search(q, 6); const ms = performance.now() - t;
    worst = Math.max(worst, ms); total += ms; runs++;
  }
  assert.ok(total / runs < 5, `mean ${(total / runs).toFixed(2)} ms`);
  assert.ok(worst < 10, `worst ${worst.toFixed(2)} ms`);
});
