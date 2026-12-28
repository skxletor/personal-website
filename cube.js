// The welded die on the About me page, drawn with only black and white dots.
// For every dot, a straight line is followed into the scene until it touches the die.
(function () {
const BAYER = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5].map((n) => (n + 0.5) / 16);

// ---- The shape (each side runs from -1 to 1), copied from a photo of the real one ----
const ROUND = 0.15;             // how rounded the edges are
const HOLE = 0.235;             // size of the pip holes
const WALL = 0.13;              // how thick the plates are; the middle is hollow
const o = 0.47;                 // how far the pips sit from the middle
const BEAD = 0.13, RISE = 0.016;        // the weld along each edge, ground smooth but still a little proud
const SPOTS = {
    1: [[0, 0]], 2: [[-o, o], [o, -o]], 3: [[-o, -o], [0, 0], [o, o]], 4: [[-o, -o], [o, -o], [-o, o], [o, o]],
    5: [[-o, -o], [o, -o], [0, 0], [-o, o], [o, o]], 6: [[-o, -o], [-o, 0], [-o, o], [o, -o], [o, 0], [o, o]],
};
const FACE = [[SPOTS[3], SPOTS[4]], [SPOTS[1], SPOTS[6]], [SPOTS[2], SPOTS[5]]];      // right/left, top/bottom, front/back: each pair adds up to 7

let part = 1;                   // what the closest surface is: 1 outside, 2 the wall of a hole, 3 the hollow inside
// How far a point is from the metal (negative = inside the metal).
function far(x, y, z) {
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z), k = 1 - ROUND, top = Math.max(ax, ay, az);
    const qx = Math.max(ax - k, 0), qy = Math.max(ay - k, 0), qz = Math.max(az - k, 0);
    let d = Math.sqrt(qx * qx + qy * qy + qz * qz) + Math.min(top - k, 0) - ROUND;
    // The weld: a smooth rod along the closest edge, blended into the plates.
    const low = Math.min(ax, ay, az), e1 = low === ax ? ay : ax, e2 = low === az || (low === ay && low !== ax) ? (low === az ? ay : az) : az, c = 1 - BEAD - ROUND * 0.29 + RISE;
    if (e1 > 0.6 && e2 > 0.6) {
        const u = e1 - c, v = e2 - c, rod = Math.sqrt(u * u + v * v) - BEAD, h = Math.max(0, 0.02 - Math.abs(d - rod)) / 0.02;
        d = Math.min(d, rod) - h * h * 0.005;
    }
    part = 1;
    const hollow = 1 - WALL - top;
    if (hollow > d) { d = hollow; part = 3; }
    // The holes, on whichever side the point is closest to.
    const a = top === ax ? 0 : top === ay ? 1 : 2, s = (a === 0 ? x : a === 1 ? y : z) > 0 ? 0 : 1, m = a === 0 ? z : x, n = a === 1 ? z : y;
    let near = 9;
    for (const p of FACE[a][s]) { const u = m - p[0], v = n - p[1], q = u * u + v * v; if (q < near) near = q; }
    const wall = HOLE - Math.sqrt(near);
    if (wall > d) { d = wall; part = 2; }
    return d;
}

// ---- Turning (a quaternion: one spin around one axis, always free to go any way) ----
const times = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const spin = (x, y, z) => { const t = Math.hypot(x, y, z); if (t < 1e-9) return [0, 0, 0, 1]; const s = Math.sin(t / 2) / t; return [x * s, y * s, z * s, Math.cos(t / 2)]; };
const TILT = 0.5, IDLE = [0, 0.3 * Math.cos(TILT), 0.3 * Math.sin(TILT)];         // the slow turn when nobody touches it

const canvas = document.getElementById('cube'), ctx = canvas.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)');
const CELL = innerWidth <= 640 ? 3 : 4;
let turned = times(spin(TILT, 0, 0), spin(0, -0.72, 0)), speed = IDLE.slice(), w = 0, h = 0, img, ink, solid, last = 0, next, seen = true;

function turn(x, y, z) { turned = times(spin(x, y, z), turned); const l = Math.hypot(...turned); turned = turned.map((n) => n / l); }

// How dark a spot is, from 0 (white) to 1 (black). Polished metal mostly shows what's
// around it, so this looks up a made-up room: bright above, a dark band across the middle.
function shine(X, Y, Z, sx, sy) {
    const vx = sx * 0.22, vy = sy * 0.22, vl = 1 / Math.sqrt(vx * vx + vy * vy + 1), d = 2 * (X * vx + Y * vy + Z) * vl;
    const up = d * Y - vy * vl, side = d * X - vx * vl;
    const light = Math.max(0, X * -0.55 + Y * 0.45 + Z * 0.7);
    const band = Math.exp(-Math.pow((up + side * 0.25 + 0.12) / 0.16, 2)), glint = Math.exp(-Math.pow((up + side * 0.2 - 0.62) / 0.2, 2));
    return Math.min(0.66, Math.max(0.03, 0.66 - light * 0.56 + band * 0.24 - glint * 0.3));
}

function draw() {
    if (!w) return;
    const size = Math.min(w, h) * 0.285, reach = 1.75, [qx, qy, qz, qw] = turned;
    // The die's turn as a grid of 9 numbers. The eye is moved instead of the die.
    const R = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw), 2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw), 2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)];
    const dx = -R[6], dy = -R[7], dz = -R[8];
    ink.fill(0); solid.fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = (x + 0.5 - w / 2) / size, sy = (h / 2 - y - 0.5) / size, off = sx * sx + sy * sy;
        if (off > reach * reach) continue;
        const depth = Math.sqrt(reach * reach - off);
        let px = R[0] * sx + R[3] * sy + R[6] * depth, py = R[1] * sx + R[4] * sy + R[7] * depth, pz = R[2] * sx + R[5] * sy + R[8] * depth;
        for (let k = 0, gone = 0; k < 60 && gone < 2 * depth; k++) {
            const d = far(px, py, pz);
            if (d < 0.004) {
                const i = y * w + x, e = 0.006, what = solid[i] = part;
                if (what === 3) { ink[i] = 1; break; }
                const nx = far(px + e, py, pz) - far(px - e, py, pz), ny = far(px, py + e, pz) - far(px, py - e, pz), nz = far(px, py, pz + e) - far(px, py, pz - e), l = Math.hypot(nx, ny, nz) || 1;
                // Which way the surface points, as you see it: right, up, towards you.
                const X = (R[0] * nx + R[1] * ny + R[2] * nz) / l, Y = (R[3] * nx + R[4] * ny + R[5] * nz) / l, Z = (R[6] * nx + R[7] * ny + R[8] * nz) / l;
                const t = shine(X, Y, Z, sx, sy);
                ink[i] = what === 2 ? 0.12 + t * 0.35 : t;
                break;
            }
            const go = Math.max(0.006, d * 0.9);
            px += dx * go; py += dy * go; pz += dz * go; gone += go;
        }
    }
    const out = new Uint32Array(img.data.buffer), on = (x, y) => x >= 0 && y >= 0 && x < w && y < h ? solid[y * w + x] : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x, me = solid[i];
        const rim = me && !(on(x - 1, y) && on(x + 1, y) && on(x, y - 1) && on(x, y + 1))        // around the die
            || me === 2 && (on(x - 1, y) === 1 || on(x + 1, y) === 1 || on(x, y - 1) === 1 || on(x, y + 1) === 1);      // around each hole
        out[i] = rim || ink[i] > BAYER[(y & 3) * 4 + (x & 3)] ? 0xff000000 : 0;
    }
    ctx.putImageData(img, 0, 0);
}

function fit() {
    const a = Math.max(8, Math.floor(canvas.clientWidth / CELL)), b = Math.max(8, Math.floor(canvas.clientHeight / CELL));
    if (a === w && b === h) return;
    w = canvas.width = a; h = canvas.height = b;
    img = ctx.createImageData(w, h); ink = new Float32Array(w * h); solid = new Uint8Array(w * h);
    draw();
}
function loop(now) {
    cancelAnimationFrame(next);
    if (still.matches || !seen) { last = 0; return; }
    next = requestAnimationFrame(loop);
    if (now - last < 40) return;
    const s = last ? Math.min(0.1, (now - last) / 1000) : 0;
    last = now;
    if (!fingers.size) {
        turn(speed[0] * s, speed[1] * s, speed[2] * s);
        const keep = Math.pow(0.15, s);         // a flick slowly settles back to the lazy turn
        speed = speed.map((v, i) => IDLE[i] + (v - IDLE[i]) * keep);
    }
    draw();
}

// ---- Dragging ----
// Drag on the die to roll it any way. Drag around the outside of it, or twist with
// two fingers, to turn it like a steering wheel.
const fingers = new Map();
let wheel = false, lastMove = 0;
const place = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2]; };
const radius = () => Math.min(canvas.clientWidth, canvas.clientHeight) * 0.285 * 1.5;
const angle = (a, b) => { const t = a - b; return Math.atan2(Math.sin(t), Math.cos(t)); };
// On a phone, only touches on the die itself turn it, so the page still scrolls around it.
canvas.addEventListener('touchstart', (e) => { if (fingers.size || Math.hypot(...place(e.touches[0])) < radius()) e.preventDefault(); }, { passive: false });
canvas.addEventListener('pointerdown', (e) => {
    const p = place(e), out = Math.hypot(...p) > radius();
    if (e.pointerType === 'touch' && out && !fingers.size) return;
    fingers.set(e.pointerId, p);
    wheel = out && fingers.size === 1;
    speed = [0, 0, 0];
    lastMove = e.timeStamp;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
});
canvas.addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    const p = place(e), grip = 1 / radius() * 1.5;
    let by = [(p[1] - was[1]) * grip, (p[0] - was[0]) * grip, 0];
    if (wheel) by = [0, 0, -angle(Math.atan2(p[1], p[0]), Math.atan2(was[1], was[0]))];
    else if (fingers.size > 1) {
        const other = [...fingers].find(([id]) => id !== e.pointerId)[1];
        by = [by[0] / 2, by[1] / 2, -angle(Math.atan2(p[1] - other[1], p[0] - other[0]), Math.atan2(was[1] - other[1], was[0] - other[0]))];
    }
    fingers.set(e.pointerId, p);
    turn(...by);
    const s = Math.max(0.008, (e.timeStamp - lastMove) / 1000);
    lastMove = e.timeStamp;
    speed = by.map((v, i) => speed[i] * 0.6 + Math.max(-9, Math.min(9, v / s)) * 0.4);
    if (still.matches) draw();
});
const release = (e) => {
    if (!fingers.delete(e.pointerId) || fingers.size) return;
    if (e.timeStamp - lastMove > 100) speed = [0, 0, 0];        // held still before letting go: no flick
    canvas.style.cursor = 'grab';
};
canvas.addEventListener('pointerup', release);
canvas.addEventListener('pointercancel', release);

new ResizeObserver(fit).observe(canvas);
new IntersectionObserver((e) => { seen = e[e.length - 1].isIntersecting; loop(performance.now()); }).observe(canvas);      // rests while it's off screen
still.addEventListener('change', () => { draw(); loop(performance.now()); });
fit();
canvas.die = { get turned() { return turned; }, set turned(q) { turned = q; speed = [0, 0, 0]; draw(); }, draw };
})();
