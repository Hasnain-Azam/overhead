// Replays every satellite's orbit over the time window and reports each time
// one came within reach of the place. Runs off the main thread.
// The search itself, and the argument for why it cannot miss a pass, is in passes.js.
import { makePlace, satPasses } from './passes.js';

self.onmessage = ({ data }) => {
  const { sats, lat, lon, t0, t1, job } = data;
  const place = makePlace(lat, lon);
  let batch = [];
  sats.forEach((sat, n) => {
    // One bad element set must not take the rest of the catalogue down with it.
    try { satPasses(sat, place, t0, t1, batch); } catch { /* skip this satellite */ }
    if (batch.length > 40 || n % 25 === 24 || n === sats.length - 1) {
      self.postMessage({ job, done: n + 1, total: sats.length, passes: batch });
      batch = [];
    }
  });
};
