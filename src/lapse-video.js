// Saves the year-by-year pictures as a short video, recorded in the browser from a canvas.
const SIZE = 720, HOLD = 1000, FADE = 350, TAIL = 400, FPS = 30;
const TYPES = [['video/mp4;codecs=avc1.42E01E', 'mp4'], ['video/mp4;codecs=h264', 'mp4'], ['video/mp4', 'mp4'], ['video/webm;codecs=vp9', 'webm'], ['video/webm;codecs=vp8', 'webm'], ['video/webm', 'webm']];

// A canvas may only record pictures fetched with cross-origin permission. The page preloads them that
// way, so this normally comes straight from the cache; if the cached copy lacks permission (the archive
// only grants it when asked), fetch it afresh.
const picture = async (src, signal) => {
  let res;
  try { res = await fetch(src, { mode: 'cors', signal }); }
  catch (err) { if (err.name === 'AbortError') throw err; res = await fetch(src, { mode: 'cors', cache: 'reload', signal }); }
  if (!res.ok) throw new Error('picture failed');
  return createImageBitmap(await res.blob());
};

function paintFrame(c, pics, years, name, t, cut) {
  const per = HOLD + FADE, i = Math.min(pics.length - 1, Math.floor(t / per)), into = t - i * per;
  const k = i < pics.length - 1 && into > HOLD ? (into - HOLD) / FADE : 0;
  const cover = (im) => { const s = Math.max(SIZE / im.width, SIZE / im.height), w = im.width * s, h = im.height * s; c.drawImage(im, (SIZE - w) / 2, (SIZE - h) / 2, w, h); };
  c.globalAlpha = 1; cover(pics[i]);
  if (k > 0 && !cut) { c.globalAlpha = k * k * (3 - 2 * k); cover(pics[i + 1]); c.globalAlpha = 1; }
  // A soft dark foot so the words read over any ground.
  const g = c.createLinearGradient(0, SIZE - 190, 0, SIZE); g.addColorStop(0, 'rgba(2,5,10,0)'); g.addColorStop(1, 'rgba(2,5,10,.78)');
  c.fillStyle = g; c.fillRect(0, SIZE - 190, SIZE, 190);
  c.fillStyle = '#fff'; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
  c.font = '800 64px Archivo, system-ui, sans-serif'; c.fillText(String(years[k > 0.5 ? i + 1 : i]), 28, SIZE - 58);
  c.font = '600 22px Archivo, system-ui, sans-serif'; c.fillText(name, 30, SIZE - 26, SIZE - 60);
  c.textAlign = 'right'; c.font = '500 13px Archivo, system-ui, sans-serif'; c.fillStyle = 'rgba(255,255,255,.8)';
  c.fillText('Contains modified Copernicus Sentinel data', SIZE - 24, SIZE - 66);
}

// button: the "Save as video" button; note: an element for plain messages; frames: [{year, src, ready}];
// signal: aborted when the person leaves the view, which stops the recording and saves nothing.
export async function saveLapseVideo({ button, note, frames, name, signal }) {
  const say = (text) => { if (note.isConnected) note.textContent = text; };
  const label = button.textContent;
  const type = window.MediaRecorder && HTMLCanvasElement.prototype.captureStream ? TYPES.find(([m]) => MediaRecorder.isTypeSupported(m)) : null;
  if (!type) return say('This browser can’t record video. Try a current Chrome, Edge, Firefox or Safari.');
  const ready = frames.filter((f) => f.ready).sort((a, b) => a.year - b.year);
  if (ready.length < 2) return say('A video needs at least two years. Wait for more pictures to arrive, then try again.');

  button.disabled = true; say('');
  const progress = (text) => { button.textContent = text; };
  let rec = null, stream = null, raf = 0, pics = [];
  const tidy = () => { cancelAnimationFrame(raf); stream?.getTracks().forEach((tr) => tr.stop()); pics.forEach((p) => p.close?.()); if (button.isConnected) { button.disabled = false; button.textContent = label; } };
  try {
    progress('Fetching pictures…');
    const got = await Promise.all(ready.map((f) => picture(f.src, signal).catch((err) => { if (err.name === 'AbortError') throw err; return null; })));
    const keep = ready.filter((_, i) => got[i]); pics = got.filter(Boolean);
    if (pics.length < 2) { tidy(); return say('The pictures couldn’t be fetched again for the video. Try again in a moment.'); }
    signal?.throwIfAborted();

    const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }), c = canvas.getContext('2d', { alpha: false });
    const years = keep.map((f) => f.year), total = pics.length * HOLD + (pics.length - 1) * FADE + TAIL;
    const cut = matchMedia('(prefers-reduced-motion: reduce)').matches; // no cross-fades for people who asked for less motion
    paintFrame(c, pics, years, name, 0, cut);
    stream = canvas.captureStream(FPS);
    rec = new MediaRecorder(stream, { mimeType: type[0], videoBitsPerSecond: 5e6 });
    const chunks = []; rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
    const done = new Promise((ok, fail) => { rec.onstop = ok; rec.onerror = (ev) => fail(ev.error ?? new Error('recording failed')); });
    const leave = () => { cancelAnimationFrame(raf); if (rec.state !== 'inactive') rec.stop(); };
    signal?.addEventListener('abort', leave, { once: true });
    rec.start(250);

    // The film's own clock: it never jumps ahead if the tab is hidden for a while, so no year is skipped.
    let t = 0, last = performance.now();
    const tick = (now) => {
      t += Math.min(100, now - last); last = now;
      paintFrame(c, pics, years, name, Math.min(t, total), cut);
      progress(`Recording, ${Math.min(99, Math.round((t / total) * 100))}%`);
      if (t < total) raf = requestAnimationFrame(tick); else if (rec.state !== 'inactive') rec.stop();
    };
    raf = requestAnimationFrame(tick);
    await done;
    signal?.removeEventListener('abort', leave);
    tidy();
    if (signal?.aborted) return;

    const blob = new Blob(chunks, { type: type[0].split(';')[0] });
    const slug = name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'place';
    const href = URL.createObjectURL(blob), a = Object.assign(document.createElement('a'), { href, download: `${slug}-year-by-year.${type[1]}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
    say(`Saved ${years[0]} to ${years[years.length - 1]} as a video, in your downloads.`);
  } catch (err) {
    tidy();
    if (err.name !== 'AbortError' && !signal?.aborted) say('The video couldn’t be made. Try again in a moment.');
  }
}
