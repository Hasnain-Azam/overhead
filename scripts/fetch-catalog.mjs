// Refreshes data/catalog.json, the bundled snapshot of orbital elements.
// Run: node scripts/fetch-catalog.mjs   (no dependencies; Node 20+)
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CELESTRAK, QUERIES, parseTle, dedupe } from '../src/sources.js';

const out = fileURLToPath(new URL('../data/catalog.json', import.meta.url));
let rows = [];
for (const { q, keep } of QUERIES) {
  const res = await fetch(`${CELESTRAK}?${q}&FORMAT=tle`);
  if (!res.ok) throw new Error(`${q}: HTTP ${res.status}`);
  const got = parseTle(await res.text(), keep);
  console.log(`${q.padEnd(18)} ${got.length}`);
  rows = rows.concat(got);
  await new Promise((r) => setTimeout(r, 400)); // be polite to CelesTrak
}
rows = dedupe(rows);
await writeFile(out, JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'CelesTrak GP', sats: rows }));
console.log(`wrote ${rows.length} satellites to data/catalog.json`);

// Every active satellite, for the swarm drawn around the globe. Element lines only.
const all = await fetch(`${CELESTRAK}?GROUP=active&FORMAT=tle`);
if (!all.ok) throw new Error(`active: HTTP ${all.status}`);
const lines = (await all.text()).split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => /^[12] /.test(l));
await writeFile(fileURLToPath(new URL('../data/swarm.tle', import.meta.url)), lines.join('\n') + '\n');
console.log(`wrote ${lines.length / 2} satellites to data/swarm.tle`);
