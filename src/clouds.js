// Recent real cloud cover for the globe: one whole-Earth daytime mosaic from NASA GIBS,
// boiled down to a single-channel mask (0 clear or unknown, 255 thick cloud).
const GIBS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
// Tried in order; a satellite that has stopped publishing answers with an all-black picture.
const LAYERS = ['VIIRS_NOAA20', 'VIIRS_NOAA21', 'VIIRS_SNPP', 'MODIS_Terra', 'MODIS_Aqua'].map((s) => `${s}_CorrectedReflectance_TrueColor`);
const COARSE = 8; // the "is there data here" grid is this many times coarser than the mask

const url = (layer, date, w) => `${GIBS}?${new URLSearchParams({ SERVICE: 'WMS', REQUEST: 'GetMap', VERSION: '1.3.0', LAYERS: layer, FORMAT: 'image/jpeg', WIDTH: w, HEIGHT: w / 2, CRS: 'EPSG:4326', BBOX: '-90,-180,90,180', TIME: date })}`;
const load = (src, ms = 25000) => new Promise((ok, fail) => {
  const im = new Image(), t = setTimeout(() => { im.src = ''; fail(new Error('timeout')); }, ms);
  im.crossOrigin = 'anonymous';
  im.onload = () => { clearTimeout(t); ok(im); };
  im.onerror = () => { clearTimeout(t); fail(new Error('image failed')); };
  im.src = src;
});
const pause = () => new Promise((r) => setTimeout(r, 0));
const step = (lo, hi, v) => { const k = Math.max(0, Math.min(1, (v - lo) / (hi - lo))); return k * k * (3 - 2 * k); };

// Where the mosaic has a picture at all, feathered: 0 in the black gaps between swaths and
// over the dark pole, rising to 1 a few degrees inside the covered area.
// Gaps are pure black; even the darkest sea keeps a little blue once averaged over a cell.
function coverage(im, cw, ch) {
  const c = Object.assign(document.createElement('canvas'), { width: cw, height: ch }).getContext('2d', { willReadFrequently: true });
  c.drawImage(im, 0, 0, cw, ch);
  const d = c.getImageData(0, 0, cw, ch).data, n = cw * ch;
  let a = new Float32Array(n), b = new Float32Array(n), seen = 0;
  for (let i = 0; i < n; i++) { a[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) > 9 ? 1 : 0; seen += a[i]; }
  // Shrink the covered area by three cells (the mosaic's edges are dim and tinted), then soften it twice.
  const pass = (src, dst, r, fn) => {
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      let v = src[y * cw + x], sum = 0, cnt = 0;
      for (let j = Math.max(0, y - r); j <= Math.min(ch - 1, y + r); j++) for (let i = x - r; i <= x + r; i++) { const s = src[j * cw + ((i + cw) % cw)]; v = Math.min(v, s); sum += s; cnt++; }
      dst[y * cw + x] = fn === 'min' ? v : sum / cnt;
    }
    return [dst, src];
  };
  [a, b] = pass(a, b, 3, 'min'); [a, b] = pass(a, b, 1, 'mean'); [a, b] = pass(a, b, 1, 'mean');
  return { grid: a, share: seen / n };
}

async function mask(im, w, h) {
  const cw = w / COARSE, ch = h / COARSE, { grid, share } = coverage(im, cw, ch);
  if (share < 0.55) return null; // mostly empty: not published yet, or no longer published
  const cv = Object.assign(document.createElement('canvas'), { width: w, height: h }), c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(im, 0, 0, w, h);
  const out = new Uint8Array(w * h), ROWS = 128;
  // In strips, with a breath between them, so the spinning globe never stalls.
  for (let y0 = 0; y0 < h; y0 += ROWS) {
    const d = c.getImageData(0, y0, w, ROWS).data;
    for (let y = y0; y < y0 + ROWS; y++) {
      const gy = Math.max(0, Math.min(ch - 1, (y + 0.5) / COARSE - 0.5)), j0 = Math.floor(gy), j1 = Math.min(ch - 1, j0 + 1), fy = gy - j0;
      for (let x = 0; x < w; x++) {
        const p = ((y - y0) * w + x) * 4, r = d[p], g = d[p + 1], bl = d[p + 2];
        const lo = Math.min(r, g, bl), hi = Math.max(r, g, bl);
        if (lo < 104) continue;
        // Cloud is bright and colourless; sand is bright but coloured, sea and forest are dark.
        // A curve, not a cut-off: thin cloud stays thin, so thick decks keep their texture instead of filling in flat.
        const white = Math.pow((lo - 104) / 151, 1.5) * (1 - step(0.14, 0.34, (hi - lo) / hi));
        if (white <= 0) continue;
        const gx = (x + 0.5) / COARSE - 0.5 + cw, i0 = Math.floor(gx), fx = gx - i0, a = i0 % cw, b = (i0 + 1) % cw;
        const cover = (grid[j0 * cw + a] * (1 - fx) + grid[j0 * cw + b] * fx) * (1 - fy) + (grid[j1 * cw + a] * (1 - fx) + grid[j1 * cw + b] * fx) * fy;
        out[y * w + x] = Math.round(255 * white * cover);
      }
    }
    await pause();
  }
  cv.width = cv.height = 0;
  // The two ends of the mosaic were photographed a day apart; cross-blend them so the date line shows no cut.
  const band = w >> 6;
  for (let y = 0; y < h; y++) for (let x = 0; x < band; x++) {
    const i = y * w + x, j = y * w + (w - 1 - x), a = out[i], b = out[j], t = 0.5 + 0.5 * step(0, 1, (x + 0.5) / band);
    out[i] = a * t + b * (1 - t); out[j] = b * t + a * (1 - t);
  }
  return { data: out, w, h };
}

// Resolves to { data: Uint8Array, w, h, layer, date }, or to null if nothing usable came back. Never rejects.
export async function loadClouds(w = 4096) {
  try {
    await new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(r, { timeout: 3000 }) : setTimeout(r, 800)));
    // Yesterday first (today's mosaic is still being assembled), then the day before.
    for (const back of [1, 2]) {
      const date = new Date(Date.now() - back * 864e5).toISOString().slice(0, 10);
      for (const layer of LAYERS) {
        let im; try { im = await load(url(layer, date, w)); } catch { continue; }
        const m = await mask(im, w, w / 2);
        if (m) return { ...m, layer, date };
      }
    }
  } catch { /* the globe simply stays cloudless */ }
  return null;
}
