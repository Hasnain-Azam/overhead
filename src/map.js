// The stage: a full-window Earth drawn in one WebGL shader (stars, atmosphere,
// day and night sides), every satellite in low orbit as a point at its real
// height, and a 2D canvas on top for tracks, swaths and the chosen place.
import { RAD, unit, subsolar } from './geo.js';

const QUAD_V = `#version 300 es
in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 0., 1.); }`;

const EARTH_F = `#version 300 es
precision highp float;
out vec4 o;
uniform sampler2D uEarth, uNight, uRegion, uCloud;
uniform float uR, uDpr, uTime, uIntro, uReady, uHasNight, uHasRegion, uFloor, uCloudK;
uniform vec2 uC, uDrift;
uniform vec3 uE, uN, uF, uSun;
uniform vec4 uBox; // region centre lon, centre lat, half-width lon, half-height lat (radians)
const float PI = 3.141592653589793;

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float stars(vec2 px, float cell, float cut){
  vec2 g = px / cell, id = floor(g), f = fract(g) - .5;
  float h = hash(id);
  if (h < cut) return 0.;
  vec2 off = (vec2(hash(id + 3.1), hash(id + 7.7)) - .5) * .7;
  float d = length(f - off) * cell, b = pow((h - cut) / (1. - cut), 3.);
  float tw = .72 + .28 * sin(uTime * (.6 + h * 2.4) + h * 40.);
  return smoothstep(.9 + b * .9, 0., d) * (.22 + .78 * b) * tw;
}

void main(){
  vec2 p = (gl_FragCoord.xy - uC) / uR;
  float r = length(p);
  vec2 dir = p / max(r, 1e-5);
  float lit = smoothstep(-.4, .55, dot(dir.x * uE + dir.y * uN, uSun));
  float behind = smoothstep(.2, -.9, dot(uF, uSun)); // sun behind the planet: a thin ring all round

  // space
  vec2 sp = gl_FragCoord.xy / uDpr + uDrift;
  float st = stars(sp, 23., .9) * .8 + stars(sp + 311., 57., .82);
  float d = max(r - 1., 0.);
  float glow = exp(-d / .014) * .95 + exp(-d / .075) * .2;
  vec3 air = mix(vec3(.24, .5, 1.), vec3(.74, .88, 1.), exp(-d / .007));
  vec3 bg = vec3(.016, .022, .035) + vec3(.8, .87, 1.) * st * smoothstep(0., .05, d)
          + air * glow * max(mix(.1, 1., lit), behind * .5) * uIntro;

  if (r >= 1.) { o = vec4(bg, 1.); return; }

  float z = sqrt(1. - r * r);
  vec3 v = p.x * uE + p.y * uN + z * uF;
  float lat = asin(clamp(v.z, -1., 1.)), lon = atan(v.y, v.x);
  vec2 uv = vec2(lon / (2. * PI) + .5, .5 - lat / PI);
  // Derivatives from whichever parameterisation has no jump here, so the date line shows no seam.
  vec2 alt = vec2(fract(uv.x + .5) - .5, uv.y);
  bool useAlt = fwidth(alt.x) < fwidth(uv.x);
  vec2 dx = useAlt ? dFdx(alt) : dFdx(uv), dy = useAlt ? dFdy(alt) : dFdy(uv);

  vec3 day = mix(vec3(.05, .13, .22), textureGrad(uEarth, uv, dx, dy).rgb, uReady);
  if (uHasRegion > .5) {
    float dl = mod(lon - uBox.x + PI, 2. * PI) - PI;
    vec2 q = vec2(dl / (2. * uBox.z) + .5, .5 - (lat - uBox.y) / (2. * uBox.w));
    vec2 f = smoothstep(vec2(0.), vec2(.06), q) * smoothstep(vec2(0.), vec2(.06), 1. - q);
    day = mix(day, texture(uRegion, q).rgb, f.x * f.y);
  }
  day = mix(vec3(dot(day, vec3(.3, .6, .1))), day, .92);
  day = pow(day, vec3(1.08)) * 1.12;

  float sd = dot(v, uSun);
  // Real cloud from a recent day: white over the ground, with its shadow thrown a little way down-sun.
  float cl = 0.;
  if (uCloudK > 0.) {
    vec3 east = normalize(vec3(-v.y, v.x, 1e-6)), north = cross(v, east);
    vec2 sun = vec2(dot(uSun, east), -dot(uSun, north)) * .0022;
    cl = textureGrad(uCloud, uv, dx, dy).r * uCloudK;
    float shade = textureGrad(uCloud, uv + sun, dx, dy).r * uCloudK;
    day *= 1. - .34 * shade * (1. - cl);
    day = mix(day, vec3(.9, .93, .96) * (.8 + .2 * smoothstep(.35, 1., cl)), smoothstep(0., .85, cl) * .94);
  }
  float k = smoothstep(-.1, .14, sd);
  vec3 lights = textureGrad(uNight, uv, dx, dy).rgb * uHasNight * (1. - .4 * cl);
  float glowing = smoothstep(.06, .5, max(lights.r, lights.g));
  vec3 night = day * vec3(.42, .55, .9) * uFloor + lights * vec3(1.7, 1.3, .85) * (.5 + 1.6 * glowing);
  vec3 col = mix(night, day * (.72 + .36 * smoothstep(0., .7, sd)), k);

  // air seen edge-on at the limb
  float rim = pow(1. - z, 3.2);
  col += air * rim * max(mix(.06, .85, lit), behind * .35);
  col *= mix(.82, 1., pow(z, .5));
  col *= uIntro;

  float edge = fwidth(r) * 1.5;
  o = vec4(mix(col, bg, smoothstep(1. - edge, 1., r)), 1.);
}`;

const SWARM_V = `#version 300 es
in vec3 aA, aB; in float aK;
uniform float uMix, uR, uDpr, uAlpha, uSize;
uniform vec2 uC, uRes;
uniform vec3 uE, uN, uF;
out float vA, vK;
void main(){
  float la = length(aA), lb = length(aB);
  vec3 p = normalize(mix(aA, aB, uMix)) * mix(la, lb, uMix);
  float x = dot(p, uE), y = dot(p, uN), z = dot(p, uF);
  bool hid = la < .5 || lb < .5 || (z < 0. && x * x + y * y < 1.);
  vec2 px = uC + vec2(x, y) * uR;
  gl_Position = hid ? vec4(2., 2., 2., 1.) : vec4(px / uRes * 2. - 1., 0., 1.);
  gl_PointSize = (aK > .5 ? 3.4 : 2.) * uDpr * uSize * (.85 + .15 * z);
  vA = uAlpha * (aK > .5 ? 1. : .62) * (.5 + .5 * smoothstep(-1., .6, z));
  vK = aK;
}`;

const SWARM_F = `#version 300 es
precision mediump float;
in float vA, vK; out vec4 o;
void main(){
  float d = length(gl_PointCoord - .5) * 2.;
  float a = smoothstep(1., .35, d) * vA;
  o = vec4(mix(vec3(.72, .84, 1.), vec3(1., .95, .84), vK) * a, a);
}`;

const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const out3 = (k) => 1 - Math.pow(1 - k, 3);

export class Globe {
  constructor(host) {
    this.host = host;
    this.gl_c = host.appendChild(document.createElement('canvas'));
    this.ov_c = host.appendChild(document.createElement('canvas'));
    this.ctx = this.ov_c.getContext('2d');
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.view = { lat: 18, lon: -20, cx: 400, cy: 300, r: 200 };
    this.scene = { time: Date.now() };
    this.spin = 0;            // idle rotation, degrees a second
    this.vel = { lon: 0, lat: 0 };
    this.limits = [100, 1e5]; // radius range the wheel and pinch may reach
    this.zoomable = false;
    this.intro = this.calm.matches ? 1 : 0;
    this.swarmAlpha = 0; this.swarmMix = 0; this.swarmN = 0; this.swarmOn = false;
    this.initGl();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.bind();
    let last = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (this.intro < 1) this.intro = Math.min(1, this.intro + dt / 1.9);
      if (this.swarmOn && this.swarmAlpha < 1) this.swarmAlpha = Math.min(1, this.swarmAlpha + dt / 1.4);
      if (!this.dragging && !this.fly) {
        const v = this.vel;
        if (this.spin || Math.abs(v.lon) + Math.abs(v.lat) > 0.01) {
          this.view.lon += (this.spin + v.lon) * dt;
          this.view.lat = Math.max(-85, Math.min(85, this.view.lat + v.lat * dt));
          const f = Math.exp(-dt * 2.6); v.lon *= f; v.lat *= f;
        }
      }
      if (this.fly) this.stepFly(now);
      this.onframe?.(now);
      this.draw(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------- GL ----------
  initGl() {
    const gl = (this.gl = this.gl_c.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' }));
    if (!gl) return;
    const program = (vs, fs, names) => {
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s)); return s; };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(p));
      const u = {}; for (const n of names) u[n] = gl.getUniformLocation(p, n);
      return { p, u };
    };
    this.earth = program(QUAD_V, EARTH_F, ['uEarth', 'uNight', 'uRegion', 'uCloud', 'uCloudK', 'uR', 'uDpr', 'uTime', 'uIntro', 'uReady', 'uHasNight', 'uHasRegion', 'uFloor', 'uC', 'uDrift', 'uE', 'uN', 'uF', 'uSun', 'uBox']);
    this.pts = program(SWARM_V, SWARM_F, ['uMix', 'uR', 'uDpr', 'uAlpha', 'uSize', 'uC', 'uRes', 'uE', 'uN', 'uF']);

    this.quad = gl.createVertexArray(); gl.bindVertexArray(this.quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(this.earth.p, 'aPos'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);

    this.cloud = gl.createVertexArray(); gl.bindVertexArray(this.cloud);
    this.buf = {};
    for (const [name, size] of [['aA', 3], ['aB', 3], ['aK', 1]]) {
      this.buf[name] = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.buf[name]);
      const loc = gl.getAttribLocation(this.pts.p, name); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);

    gl.useProgram(this.earth.p);
    gl.uniform1i(this.earth.u.uEarth, 0); gl.uniform1i(this.earth.u.uRegion, 1); gl.uniform1i(this.earth.u.uNight, 2); gl.uniform1i(this.earth.u.uCloud, 3);
    // Samplers must point at complete textures even before the pictures arrive.
    for (const i of [0, 1, 2, 3]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0])); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); }
    this.ready = 0; this.hasNight = 0; this.hasRegion = 0; this.box = [0, 0, 1, 1];
  }

  texture(unitIndex, img, repeatX) {
    const gl = this.gl; if (!gl) return;
    gl.activeTexture(gl.TEXTURE0 + unitIndex);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, repeatX ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const ext = gl.getExtension('EXT_texture_filter_anisotropic');
    if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }
  setEarth(img) { this.texture(0, img, true); this.ready = 1; }
  setNight(img) { this.texture(2, img, true); this.hasNight = 1; }
  // A one-byte-a-pixel cloud mask covering the whole Earth, 0 clear to 255 thick. It fades in.
  setClouds(data, w, h) {
    const gl = this.gl; if (!gl || w > gl.getParameter(gl.MAX_TEXTURE_SIZE)) return;
    gl.activeTexture(gl.TEXTURE0 + 3);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.cloudsAt = performance.now();
  }
  // box: {lon, lat, halfLon, halfLat} in degrees
  setRegion(img, box) { this.texture(1, img, false); this.hasRegion = 1; this.box = [box.lon * RAD, box.lat * RAD, box.halfLon * RAD, box.halfLat * RAD]; }
  clearRegion() { this.hasRegion = 0; }

  // kind: 1 for satellites the page follows, 0 for the rest
  setSwarmKind(kind) {
    const gl = this.gl; if (!gl) return;
    this.swarmN = kind.length;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.aK); gl.bufferData(gl.ARRAY_BUFFER, kind, gl.STATIC_DRAW);
  }
  // Positions at two moments; swarmMix blends between them.
  setSwarm(a, b) {
    const gl = this.gl; if (!gl) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.aA); gl.bufferData(gl.ARRAY_BUFFER, a, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.aB); gl.bufferData(gl.ARRAY_BUFFER, b, gl.DYNAMIC_DRAW);
    this.swarmOn = true;
    if (this.calm.matches) this.swarmAlpha = 1;
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight; if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = w; this.h = h; this.dpr = dpr;
    for (const c of [this.gl_c, this.ov_c]) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    this.gl?.viewport(0, 0, this.gl_c.width, this.gl_c.height);
    this.onresize?.();
  }

  basis() {
    const { lat, lon } = this.view, a = lat * RAD, o = lon * RAD;
    return { f: unit(lat, lon), e: [-Math.sin(o), Math.cos(o), 0], n: [-Math.sin(a) * Math.cos(o), -Math.sin(a) * Math.sin(o), Math.cos(a)] };
  }

  // ---------- camera ----------
  flyTo(target, ms = 1600) {
    if (this.calm.matches) ms = 0;
    const from = { ...this.view }, to = { ...from, ...target };
    to.lon = from.lon + ((((to.lon - from.lon + 540) % 360) + 360) % 360 - 180);
    this.vel.lon = this.vel.lat = 0;
    this.fly = { from, to, t0: performance.now(), ms };
    if (!ms) this.stepFly(performance.now() + 1);
  }
  stepFly(now) {
    const { from, to, t0, ms } = this.fly, k = ms ? Math.min(1, (now - t0) / ms) : 1, s = ease(k), v = this.view;
    for (const key of ['lat', 'lon', 'cx', 'cy']) v[key] = from[key] + (to[key] - from[key]) * s;
    v.r = Math.exp(Math.log(from.r) + (Math.log(to.r) - Math.log(from.r)) * s);
    if (k >= 1) this.fly = null;
  }
  clampR(r) { return Math.max(this.limits[0], Math.min(this.limits[1], r)); }
  zoomBy(f) { this.flyTo({ r: this.clampR(this.view.r * f) }, 350); }

  // Latitude and longitude under a point of the window, or null off the planet.
  locate(x, y) {
    const { cx, cy, r } = this.view, px = (x - cx) / r, py = (cy - y) / r, q = px * px + py * py;
    if (q >= 0.98) return null;
    const z = Math.sqrt(1 - q), { e, n, f } = this.basis();
    const v = [0, 1, 2].map((i) => px * e[i] + py * n[i] + z * f[i]);
    return { lat: Math.asin(v[2]) / RAD, lon: Math.atan2(v[1], v[0]) / RAD };
  }

  bind() {
    const c = this.ov_c, pts = new Map(); let last = null, pinch = 0, down = null, lastT = 0;
    c.addEventListener('pointerdown', (ev) => {
      try { c.setPointerCapture(ev.pointerId); } catch { /* pointer already gone */ } pts.set(ev.pointerId, ev); last = ev; lastT = performance.now();
      down = { x: ev.clientX, y: ev.clientY, t: lastT, moved: false };
      this.dragging = true; this.fly = null; pinch = 0; this.vel.lon = this.vel.lat = 0; c.classList.add('grabbing');
    });
    c.addEventListener('pointermove', (ev) => {
      if (!pts.has(ev.pointerId)) return;
      pts.set(ev.pointerId, ev);
      if (down && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) down.moved = true;
      if (pts.size === 2) {
        const [a, b] = [...pts.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
        if (pinch && this.zoomable) this.view.r = this.clampR(this.view.r * (d / pinch));
        pinch = d;
      } else {
        const now = performance.now(), dt = Math.max(0.008, (now - lastT) / 1000), r = this.view.r;
        const dlon = -((ev.clientX - last.clientX) / r / RAD) / Math.max(0.25, Math.cos(this.view.lat * RAD));
        const dlat = (ev.clientY - last.clientY) / r / RAD;
        this.view.lon += dlon; this.view.lat = Math.max(-85, Math.min(85, this.view.lat + dlat));
        // A running average of the drag speed, carried on as inertia at release.
        this.vel.lon = this.vel.lon * 0.6 + (dlon / dt) * 0.4; this.vel.lat = this.vel.lat * 0.6 + (dlat / dt) * 0.4;
        last = ev; lastT = now;
      }
      if (down?.moved) this.onmove?.();
    });
    const up = (ev) => {
      if (!pts.has(ev.pointerId)) return;
      pts.delete(ev.pointerId); pinch = 0; c.classList.remove('grabbing');
      if (pts.size) { last = [...pts.values()][0]; return; }
      this.dragging = false;
      if (performance.now() - lastT > 90 || this.calm.matches) this.vel.lon = this.vel.lat = 0;
      if (ev.type === 'pointerup' && down && !down.moved && performance.now() - down.t < 450) {
        const b = c.getBoundingClientRect(), at = this.locate(ev.clientX - b.left, ev.clientY - b.top);
        if (at) this.onpin?.(at, ev);
      }
      down = null;
    };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (ev) => {
      if (!this.zoomable) return;
      ev.preventDefault(); this.fly = null;
      this.view.r = this.clampR(this.view.r * Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0016)));
      this.onmove?.();
    }, { passive: false });
  }

  // ---------- drawing ----------
  draw(now) {
    const { e, n, f } = this.basis(), gl = this.gl, sc = this.scene, d = this.dpr, v = this.view;
    const grow = this.intro >= 1 ? 1 : 0.88 + 0.12 * out3(this.intro), r = v.r * grow;
    if (gl) {
      const s = subsolar(sc.time ?? Date.now()), u = this.earth.u, C = [v.cx * d, (this.h - v.cy) * d];
      // Seen close, the night side keeps enough of the map to read; seen whole, it is properly dark.
      const near = Math.max(0, Math.min(1, Math.log(r / (Math.min(this.w, this.h) * 0.5)) / Math.log(3)));
      gl.disable(gl.BLEND);
      gl.useProgram(this.earth.p); gl.bindVertexArray(this.quad);
      gl.uniform1f(u.uR, r * d); gl.uniform1f(u.uDpr, d); gl.uniform1f(u.uTime, this.calm.matches ? 0 : now / 1000);
      gl.uniform1f(u.uIntro, out3(this.intro)); gl.uniform1f(u.uReady, this.ready); gl.uniform1f(u.uHasNight, this.hasNight); gl.uniform1f(u.uHasRegion, this.hasRegion);
      gl.uniform1f(u.uFloor, 0.1 + 0.42 * near);
      // Seen close, the clouds thin out so the ground under the place stays readable.
      gl.uniform1f(u.uCloudK, (1 - 0.5 * near) * (this.cloudsAt == null ? 0 : this.calm.matches ? 1 : ease(Math.min(1, (now - this.cloudsAt) / 2600))));
      gl.uniform2fv(u.uC, C); gl.uniform2f(u.uDrift, v.lon * 1.6, -v.lat * 1.6);
      gl.uniform3fv(u.uE, e); gl.uniform3fv(u.uN, n); gl.uniform3fv(u.uF, f); gl.uniform3fv(u.uSun, unit(s.lat, s.lon));
      gl.uniform4fv(u.uBox, this.box);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (this.swarmOn && this.swarmN) {
        const q = this.pts.u;
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
        gl.useProgram(this.pts.p); gl.bindVertexArray(this.cloud);
        gl.uniform1f(q.uMix, Math.max(0, Math.min(1, this.swarmMix))); gl.uniform1f(q.uR, r * d); gl.uniform1f(q.uDpr, d);
        gl.uniform1f(q.uAlpha, this.swarmAlpha * out3(this.intro) * (0.95 - 0.25 * near)); gl.uniform1f(q.uSize, 1 + 0.5 * near);
        gl.uniform2fv(q.uC, C); gl.uniform2f(q.uRes, this.gl_c.width, this.gl_c.height);
        gl.uniform3fv(q.uE, e); gl.uniform3fv(q.uN, n); gl.uniform3fv(q.uF, f);
        gl.drawArrays(gl.POINTS, 0, this.swarmN);
      }
    }

    const c = this.ctx;
    c.setTransform(d, 0, 0, d, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    if (!gl) { c.fillStyle = '#12283a'; c.beginPath(); c.arc(v.cx, v.cy, r, 0, 7); c.fill(); }
    const X = (p, i) => v.cx + (p[i] * e[0] + p[i + 1] * e[1] + p[i + 2] * e[2]) * r;
    const Y = (p, i) => v.cy - (p[i] * n[0] + p[i + 1] * n[1] + p[i + 2] * n[2]) * r;
    const Z = (p, i) => p[i] * f[0] + p[i + 1] * f[1] + p[i + 2] * f[2];
    const line = (p, from = 0, to = p.length / 3) => {
      c.beginPath(); let pen = false;
      for (let i = from * 3; i < to * 3; i += 3) {
        if (Z(p, i) < 0.02) { pen = false; continue; }
        if (pen) c.lineTo(X(p, i), Y(p, i)); else { c.moveTo(X(p, i), Y(p, i)); pen = true; }
      }
    };
    c.lineJoin = c.lineCap = 'round';

    for (const t of sc.tracks ?? []) {
      c.globalAlpha = t.alpha; c.strokeStyle = t.color; c.lineWidth = t.width ?? 1;
      line(t.v); c.stroke();
    }
    c.globalAlpha = 1;

    const a = sc.active;
    if (a) {
      const total = a.v.length / 3;
      // The track draws itself on when a pass is chosen; during a replay it follows the satellite.
      const k = a.upto ?? (this.calm.matches ? 1 : out3(Math.min(1, (now - a.born) / (a.quick ? 320 : 760))));
      const count = Math.max(2, Math.min(total, Math.ceil(k * total)));
      for (const band of a.bands ?? []) {
        c.beginPath(); let started = false;
        const put = (p, i) => { if (Z(p, i) < 0.02) return; if (started) c.lineTo(X(p, i), Y(p, i)); else { c.moveTo(X(p, i), Y(p, i)); started = true; } };
        for (let i = 0; i < count; i++) put(band.a, i * 3);
        for (let i = count - 1; i >= 0; i--) put(band.b, i * 3);
        c.closePath(); c.fillStyle = a.color; c.globalAlpha = band.dashed ? 0.1 : 0.24; c.fill();
        c.globalAlpha = 0.9; c.lineWidth = 1; c.strokeStyle = a.color; c.setLineDash(band.dashed ? [5, 5] : []);
        line(band.a, 0, count); c.stroke(); line(band.b, 0, count); c.stroke(); c.setLineDash([]);
        // The leading edge of what the sensor is covering right now.
        if (a.upto != null && !band.dashed && count < total) {
          const i = (count - 1) * 3;
          if (Z(band.a, i) > 0.02 && Z(band.b, i) > 0.02) {
            c.save(); c.globalAlpha = 1; c.strokeStyle = '#fff'; c.lineWidth = 2.5; c.shadowColor = a.color; c.shadowBlur = 18;
            c.beginPath(); c.moveTo(X(band.a, i), Y(band.a, i)); c.lineTo(X(band.b, i), Y(band.b, i)); c.stroke(); c.restore();
          }
        }
      }
      c.globalAlpha = 1;
      c.strokeStyle = 'rgba(2,5,10,.7)'; c.lineWidth = 5; line(a.v, 0, count); c.stroke();
      c.save(); c.shadowColor = a.color; c.shadowBlur = 10; c.strokeStyle = a.color; c.lineWidth = 2.5; line(a.v, 0, count); c.stroke(); c.restore();
    }

    if (sc.place && Z(sc.place, 0) > 0) {
      const x = X(sc.place, 0), y = Y(sc.place, 0);
      if (!this.calm.matches) {
        // Three rings when a place is chosen, then a slow heartbeat.
        const since = (now - (sc.ping ?? -1e9)) / 1000;
        for (let i = 0; i < 3; i++) {
          const k = (since - i * 0.38) / 1.9;
          if (k <= 0 || k >= 1) continue;
          c.globalAlpha = (1 - k) * 0.9; c.strokeStyle = '#fff'; c.lineWidth = 1.5;
          c.beginPath(); c.arc(x, y, 9 + out3(k) * 96, 0, 7); c.stroke();
        }
        if (since > 3) { const k = (since % 3.2) / 3.2; c.globalAlpha = (1 - k) * 0.5; c.strokeStyle = '#fff'; c.lineWidth = 1; c.beginPath(); c.arc(x, y, 9 + k * 22, 0, 7); c.stroke(); }
        c.globalAlpha = 1;
      }
      c.lineWidth = 4; c.strokeStyle = 'rgba(2,5,10,.75)'; c.beginPath(); c.arc(x, y, 8, 0, 7); c.stroke();
      c.lineWidth = 2; c.strokeStyle = '#fff'; c.beginPath(); c.arc(x, y, 8, 0, 7); c.stroke();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(x, y, 2, 0, 7); c.fill();
    }

    // Optional extra markers (sc.markers), smaller, drawn under the main one; labels step down rather than overlap.
    const taken = [];
    for (const k of sc.markers ?? []) {
      if (!k?.v || Z(k.v, 0) <= 0.02) continue;
      const x = X(k.v, 0), y = Y(k.v, 0);
      if (x < -20 || y < -20 || x > this.w + 20 || y > this.h + 20) continue;
      c.fillStyle = k.color; c.strokeStyle = 'rgba(2,5,10,.85)'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(x, y - 5); c.lineTo(x + 5, y); c.lineTo(x, y + 5); c.lineTo(x - 5, y); c.closePath(); c.stroke(); c.fill();
      if (!k.label) continue;
      c.font = '600 12px Archivo, sans-serif'; c.textBaseline = 'middle';
      const wide = c.measureText(k.label).width, flip = x > this.w - wide - 30, lx = x + (flip ? -11 - wide : 11);
      let ly = y - 11;
      for (let i = 0; i < 6 && taken.some((b) => lx < b.x + b.w + 6 && lx + wide + 6 > b.x && Math.abs(ly - b.y) < 15); i++) ly += 15;
      taken.push({ x: lx, y: ly, w: wide });
      c.textAlign = 'left'; c.lineWidth = 4; c.strokeText(k.label, lx, ly); c.fillStyle = '#fff'; c.fillText(k.label, lx, ly);
    }

    const m = sc.marker;
    if (m && Z(m.v, 0) > 0.02) {
      const x = X(m.v, 0), y = Y(m.v, 0);
      c.save(); c.shadowColor = m.color; c.shadowBlur = 16;
      c.fillStyle = m.color;
      c.beginPath(); c.moveTo(x, y - 7); c.lineTo(x + 7, y); c.lineTo(x, y + 7); c.lineTo(x - 7, y); c.closePath(); c.fill(); c.restore();
      c.strokeStyle = 'rgba(2,5,10,.85)'; c.lineWidth = 2; c.stroke();
      c.font = '650 13px Archivo, sans-serif'; c.textBaseline = 'middle';
      const flip = x > this.w - 190; c.textAlign = flip ? 'right' : 'left';
      c.lineWidth = 4; c.strokeText(m.label, x + (flip ? -15 : 15), y - 14); c.fillStyle = '#fff'; c.fillText(m.label, x + (flip ? -15 : 15), y - 14);
    }
  }
}
