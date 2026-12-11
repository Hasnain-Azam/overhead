// Positions for every active satellite in low orbit, for the swarm drawn
// around the globe. The page asks for two moments and blends between them.
import { twoline2satrec, sgp4 } from '../vendor/satellite.es.js';
import { R, gmst, epochMs } from './geo.js';

let recs = [], last = null; // last: {t, v}, so back-to-back segments propagate once

function at(t) {
  const out = new Float32Array(recs.length * 3), g = gmst(t), c = Math.cos(g), s = Math.sin(g);
  recs.forEach(({ rec, ep }, i) => {
    const p = sgp4(rec, (t - ep) / 60000)?.position;
    if (!p || Number.isNaN(p.x)) return;
    // TEME -> Earth-fixed, in Earth radii
    out[i * 3] = (p.x * c + p.y * s) / R; out[i * 3 + 1] = (-p.x * s + p.y * c) / R; out[i * 3 + 2] = p.z / R;
  });
  return out;
}

self.onmessage = async ({ data }) => {
  if (data.type === 'load') {
    const lines = (await (await fetch(data.url)).text()).split('\n');
    const tracked = new Set(data.tracked), kind = [];
    recs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      if (!lines[i].startsWith('1 ') || !lines[i + 1].startsWith('2 ')) continue;
      const rec = twoline2satrec(lines[i], lines[i + 1]);
      if (rec.error || (rec.no * 1440) / (2 * Math.PI) < 11) continue; // low orbit only
      recs.push({ rec, ep: epochMs(rec) });
      kind.push(tracked.has(lines[i].slice(2, 7)) ? 1 : 0);
    }
    self.postMessage({ type: 'ready', kind: new Float32Array(kind) });
  } else if (data.type === 'seg') {
    const a = last?.t === data.t0 ? last.v : at(data.t0), b = data.t1 === data.t0 ? a.slice() : at(data.t1);
    last = { t: data.t1, v: b.slice() };
    self.postMessage({ type: 'seg', id: data.id, t0: data.t0, t1: data.t1, a, b }, [a.buffer, b.buffer]);
  }
};
