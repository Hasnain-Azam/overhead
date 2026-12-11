// The week strip: eight days on one line (seven back, one ahead), a row per
// tier, a tick per pass, night at the place shaded behind.
import { sunElevation, DAY } from './geo.js';

const TOP = 24, ROW = 26, PAD = 5;

export class Strip {
  constructor(canvas, tip, tiers) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.tip = tip; this.tiers = tiers;
    this.passes = []; this.on = {}; this.hover = null; this.pointerT = null; this.shown = 1;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    canvas.addEventListener('pointermove', (ev) => this.move(ev));
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.pointerT = null; this.tip.hidden = true; this.onscrub?.(null); this.draw(); });
    canvas.addEventListener('click', (ev) => { this.move(ev); if (this.hover) this.onpick?.(this.hover); });
    document.fonts?.ready.then(() => this.draw());
  }

  setWindow(place, t0, now, t1) {
    this.t0 = t0; this.now = now; this.t1 = t1;
    // Night at the place, sampled every 10 minutes.
    this.nights = []; let start = null;
    for (let t = t0; t <= t1; t += 600000) {
      const dark = sunElevation(place.lat, place.lon, t) < -0.8;
      if (dark && start == null) start = t;
      if (!dark && start != null) { this.nights.push([start, t]); start = null; }
    }
    if (start != null) this.nights.push([start, t1]);
    this.resize();
  }

  // Reveal the ticks left to right, oldest first, behind a bright leading edge.
  sweep(ms, delay = 0) {
    const run = (this.run = {}), start = performance.now() + delay;
    this.shown = 0;
    const step = (now) => {
      if (this.run !== run) return;
      this.shown = Math.max(0, Math.min(1, (now - start) / ms));
      this.draw();
      if (this.shown < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  resize() {
    const w = this.c.parentElement.clientWidth; if (!w) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    this.w = w; this.h = TOP + ROW * this.tiers.length + 4; this.gutter = w > 720 ? 178 : 0;
    this.c.width = Math.round(w * dpr); this.c.height = Math.round(this.h * dpr);
    this.c.style.height = this.h + 'px'; this.dpr = dpr;
    this.draw();
  }

  x(t) { return this.gutter + ((t - this.t0) / (this.t1 - this.t0)) * (this.w - this.gutter); }
  rowOf(tier) { return this.tiers.findIndex((r) => r.key === tier); }

  move(ev) {
    const b = this.c.getBoundingClientRect(), px = ev.clientX - b.left, py = ev.clientY - b.top;
    if (this.t0 == null || px < this.gutter) { this.hover = null; this.tip.hidden = true; this.draw(); return; }
    const row = Math.floor((py - TOP) / ROW);
    let best = null, bd = 7;
    for (const p of this.passes) {
      if (!this.on[p.tier]) continue;
      const d = Math.abs(this.x(p.t) - px) + (this.rowOf(p.tier) === row ? 0 : 4);
      if (d < bd) { bd = d; best = p; }
    }
    this.hover = best;
    this.pointerT = this.t0 + ((px - this.gutter) / (this.w - this.gutter)) * (this.t1 - this.t0);
    this.c.style.cursor = best ? 'pointer' : 'crosshair';
    this.tip.hidden = false;
    this.tip.textContent = best ? `${best.sat.display}, ${this.fmt(best.t)}` : this.fmt(this.pointerT);
    this.tip.style.left = Math.max(60, Math.min(this.w - 60, px)) + 'px';
    this.onscrub?.(best ? best.t : this.pointerT);
    this.draw();
  }

  draw() {
    if (this.t0 == null || !this.w) return;
    const c = this.ctx, { w, h, gutter, tiers } = this, css = getComputedStyle(document.documentElement);
    const v = (n) => css.getPropertyValue(n).trim();
    const ink = v('--ink'), ink2 = v('--ink-2'), line = v('--line'), bg = v('--bg');
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, w, h);
    const y0 = TOP, y1 = TOP + ROW * tiers.length;

    c.fillStyle = v('--day'); c.fillRect(gutter, y0, w - gutter, y1 - y0);
    c.fillStyle = v('--night');
    for (const [a, b] of this.nights) c.fillRect(this.x(a), y0, this.x(b) - this.x(a), y1 - y0);
    // The day still to come is set apart with a darker wash.
    c.fillStyle = v('--future'); c.fillRect(this.x(this.now), y0, w - this.x(this.now), y1 - y0);

    c.font = '500 12px Archivo, sans-serif'; c.textBaseline = 'middle'; c.fillStyle = ink2; c.strokeStyle = line; c.lineWidth = 1;
    const d = new Date(this.t0); d.setHours(24, 0, 0, 0);
    const dayPx = (DAY / (this.t1 - this.t0)) * (w - gutter);
    for (let t = d.getTime(); t < this.t1; t += DAY) {
      const x = Math.round(this.x(t)) + 0.5;
      c.beginPath(); c.moveTo(x, y0 - 8); c.lineTo(x, y1); c.stroke();
      const label = new Date(t + 3600000).toLocaleDateString(undefined, dayPx > 78 ? { weekday: 'short', day: 'numeric' } : { weekday: 'narrow' });
      const xNow = this.x(this.now), end = x + 6 + c.measureText(label).width;
      if ((end < xNow - 34 || x > xNow) && end < w) c.fillText(label, x + 6, 12);
    }

    tiers.forEach((tier, i) => {
      const y = y0 + i * ROW;
      c.strokeStyle = line; c.beginPath(); c.moveTo(0, y + 0.5); c.lineTo(w, y + 0.5); c.stroke();
      if (gutter) {
        c.fillStyle = this.on[tier.key] ? ink : ink2; c.font = '600 13px Archivo, sans-serif';
        c.fillText(tier.label, 0, y + ROW / 2 + 1);
      }
    });
    c.strokeStyle = line; c.beginPath(); c.moveTo(0, y1 + 0.5); c.lineTo(w, y1 + 0.5); c.stroke();

    const front = gutter + (w - gutter) * (1 - Math.pow(1 - this.shown, 2));
    for (const p of this.passes) {
      if (!this.on[p.tier]) continue;
      const i = this.rowOf(p.tier), x = this.x(p.t), strong = p.tier === 'photo';
      if (x > front) continue;
      c.globalAlpha = p.future ? 0.5 : strong ? 1 : 0.8;
      c.fillStyle = tiers[i].color;
      c.fillRect(Math.round(x) - (strong ? 1.5 : 1), y0 + i * ROW + PAD, strong ? 3 : 2, ROW - PAD * 2);
    }
    c.globalAlpha = 1;
    if (this.shown > 0 && this.shown < 1) {
      const g = c.createLinearGradient(front - 70, 0, front, 0);
      g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,.28)');
      c.fillStyle = g; c.fillRect(front - 70, y0, 70, y1 - y0);
      c.fillStyle = '#fff'; c.fillRect(front - 1, y0 - 4, 1.5, y1 - y0 + 4);
    }

    const xn = Math.round(this.x(this.now)) + 0.5;
    c.strokeStyle = ink; c.lineWidth = 1.5; c.beginPath(); c.moveTo(xn, y0 - 8); c.lineTo(xn, y1); c.stroke();
    c.fillStyle = ink; c.font = '700 12px Archivo, sans-serif'; c.textAlign = 'right'; c.fillText('now', xn - 6, 12); c.textAlign = 'left';

    const mark = (p, width) => {
      const i = this.rowOf(p.tier), x = Math.round(this.x(p.t)) + 0.5;
      c.strokeStyle = ink; c.lineWidth = 1; c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y1); c.stroke();
      c.fillStyle = tiers[i].color; c.fillRect(x - width / 2, y0 + i * ROW + 2, width, ROW - 4);
      c.strokeStyle = bg; c.lineWidth = 1.5; c.strokeRect(x - width / 2, y0 + i * ROW + 2, width, ROW - 4);
    };
    if (this.selected && this.on[this.selected.tier]) mark(this.selected, 7);
    if (this.hover && this.hover !== this.selected) mark(this.hover, 5);
    else if (this.pointerT != null && !this.hover) { const x = Math.round(this.x(this.pointerT)) + 0.5; c.strokeStyle = ink2; c.lineWidth = 1; c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y1); c.stroke(); }
  }
}
