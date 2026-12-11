// Where the orbital elements come from. Shared by the browser (live refresh)
// and scripts/fetch-catalog.mjs (the bundled snapshot).
export const CELESTRAK = 'https://celestrak.org/NORAD/elements/gp.php';

// Each query is one CelesTrak request. `keep` narrows a group to the objects we want.
export const QUERIES = [
  { q: 'GROUP=resource' },
  { q: 'GROUP=weather' },
  { q: 'GROUP=planet' },
  { q: 'GROUP=stations', keep: /^(ISS \(ZARYA\)|CSS \(TIANHE\))/ },
  { q: 'NAME=SENTINEL-1' },
  { q: 'NAME=ICEYE' },
  { q: 'NAME=CAPELLA' },
  { q: 'NAME=UMBRA' },
  { q: 'NAME=JILIN' },
];

// Three-line element sets -> [[name, line1, line2], ...]
export function parseTle(text, keep) {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const out = [];
  for (let i = 0; i + 2 < lines.length + 0; i++) {
    if (lines[i + 1]?.startsWith('1 ') && lines[i + 2]?.startsWith('2 ')) {
      const name = lines[i].replace(/^0 /, '').trim();
      if (!keep || keep.test(name)) out.push([name, lines[i + 1], lines[i + 2]]);
      i += 2;
    }
  }
  return out;
}

export function dedupe(rows) {
  const seen = new Set();
  return rows.filter(([, l1]) => {
    const id = l1.slice(2, 7);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
