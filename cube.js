// The spinning cube on the About me page: a tiny 3D engine that only has black and white dots.
(function () {
const BAYER = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5].map((n) => (n + 0.5) / 16);
class Dots {
constructor(canvas, cell, shape, view) { Object.assign(this, { canvas, cell, shape, view, ctx: canvas.getContext('2d') }); this.angle = view.start || 0; this.tilt = view.tilt || 0; this.push = 0; this.still = matchMedia('(prefers-reduced-motion: reduce)');
this.size = this.size.bind(this); this.loop = this.loop.bind(this); this.watch = new ResizeObserver(this.size); this.watch.observe(canvas); this.size();
const at = (e) => [e.clientX, e.clientY];
canvas.onpointerdown = (e) => { this.held = at(e); canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; };
canvas.onpointermove = (e) => { if (!this.held) return; const p = at(e), dx = p[0] - this.held[0], dy = p[1] - this.held[1]; this.held = p; this.push = dx * 0.012; this.angle += this.push; if (view.free) this.tilt = Math.max(-1.2, Math.min(1.2, this.tilt + dy * 0.01)); if (this.still.matches) this.draw(0); };
canvas.onpointerup = canvas.onpointercancel = () => { this.held = null; canvas.style.cursor = 'grab'; };
this.again = () => { cancelAnimationFrame(this.next); this.loop(performance.now()); }; this.still.addEventListener('change', this.again); this.again(); }
stop() { cancelAnimationFrame(this.next); this.watch.disconnect(); this.still.removeEventListener('change', this.again); }
size() { const w = Math.max(8, Math.floor(this.canvas.clientWidth / this.cell)), h = Math.max(8, Math.floor(this.canvas.clientHeight / this.cell)); if (w === this.w && h === this.h) return; this.w = this.canvas.width = w; this.h = this.canvas.height = h; this.img = this.ctx.createImageData(w, h); this.ink = new Float32Array(w * h); this.deep = new Float32Array(w * h); this.draw(0); }
loop(now) { if (this.still.matches) return this.draw(0); this.next = requestAnimationFrame(this.loop); if (now - (this.last || 0) < 40) return; const s = Math.min(0.1, (now - (this.last || now)) / 1000); this.last = now; if (!this.held) { this.angle += this.push + s * 0.3; this.push *= 0.92; } this.time = (this.time || 0) + s; this.draw(this.time); }
draw(time) { const { w, h, ink, deep, view } = this; if (!ink) return; ink.fill(0); deep.fill(-1e9);
const scale = view.scale(w, h), ca = Math.cos(this.angle), sa = Math.sin(this.angle), ct = Math.cos(this.tilt), st = Math.sin(this.tilt), cl = Math.cos(view.lean || 0), sl = Math.sin(view.lean || 0), cx = w * (view.x || 0.5), cy = h * (view.y || 0.5);
if (view.specks) for (let i = 0; i < 26; i++) { const a = (i * 0.7549 + 0.2) % 1, b = (i * 0.5698 + time * 0.14) % 1, len = 1 + (i % 3) * 2, x0 = a * w * 1.3 - b * h * sl * 0.9, y0 = b * h; for (let k = 0; k < len; k++) { const x = Math.round(x0 + k * sl), y = Math.round(y0 - k * cl); if (x >= 0 && x < w && y >= 0 && y < h) ink[y * w + x] = 1; } }
const turn = (p) => { const x = p[0] * ca + p[2] * sa, z = -p[0] * sa + p[2] * ca, y = p[1] * ct - z * st, zz = p[1] * st + z * ct; return [x * cl + y * sl, -x * sl + y * cl, zz]; };
for (const f of this.shape) { const v = f.p.map(turn), s = v.map((q) => [cx + q[0] * scale, cy - q[1] * scale, q[2]]);
const ux = v[1][0] - v[0][0], uy = v[1][1] - v[0][1], uz = v[1][2] - v[0][2], vx = v[2][0] - v[0][0], vy = v[2][1] - v[0][1], vz = v[2][2] - v[0][2]; let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; if (nz < 0) { if (!f.both) continue; nx = -nx; ny = -ny; nz = -nz; }
const light = Math.max(0, nx * -0.55 + ny * 0.45 + nz * 0.7), dark = f.ink !== undefined ? f.ink : Math.min(0.97, Math.max(0.03, 1.02 - light * 0.98 + (f.add || 0)));
for (let t = 1; t < s.length - 1; t++) { const a = s[0], b = s[t], c = s[t + 1], area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]); if (!area) continue;
const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0]))), y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const px = x + 0.5, py = y + 0.5, e0 = ((b[0] - px) * (c[1] - py) - (c[0] - px) * (b[1] - py)) / area, e1 = ((c[0] - px) * (a[1] - py) - (a[0] - px) * (c[1] - py)) / area, e2 = 1 - e0 - e1; if (e0 < -0.001 || e1 < -0.001 || e2 < -0.001) continue; const z = e0 * a[2] + e1 * b[2] + e2 * c[2], i = y * w + x; if (z > deep[i]) { deep[i] = z; ink[i] = dark; } } } }
const d = new Uint32Array(this.img.data.buffer), solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && deep[y * w + x] > -1e8;
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; let on = ink[i] > BAYER[(y & 3) * 4 + (x & 3)]; if (solid(x, y) && !(solid(x - 1, y) && solid(x + 1, y) && solid(x, y - 1) && solid(x, y + 1))) on = true; d[i] = on ? 0xff000000 : 0; }
this.ctx.putImageData(this.img, 0, 0); }
}
function cube() { const q = [-1, 1], out = []; for (const [a, b, c] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) for (const s of q) { const f = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => { const p = [0, 0, 0]; p[a] = u; p[b] = v; p[c] = s; return p; }); out.push({ p: s > 0 ? f : f.reverse() });
for (let e = 0; e < 4; e++) { const g = s > 0 ? f : f, A = g[e], B = g[(e + 1) % 4], w = 0.035, In = (P) => P.map((n, i) => (i === c ? n * 1.014 : n - Math.sign(n) * w * 2)); out.push({ ink: 1, both: true, p: [A.map((n) => n * 1.014), B.map((n) => n * 1.014), In(B), In(A)] }); } } return out; }
const screen = document.getElementById('cube');
new Dots(screen, innerWidth <= 640 ? 3 : 4, cube(), { start: 0.6, tilt: 0.5, free: true, scale: (w, h) => Math.min(w, h) * 0.285 });
})();
