// Works out the corners, edges and faces of a model from its triangles, and measures between them.
import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const deg = (n) => (n * Math.PI) / 180;

// The circle through three points, or null if they're in a line.
function circle3(a, b, c) {
    const u = b.clone().sub(a), v = c.clone().sub(a), n = u.clone().cross(v), nn = n.lengthSq();
    if (nn < 1e-12 * u.lengthSq() * v.lengthSq()) return null;
    const center = a.clone().add(n.clone().cross(u).multiplyScalar(v.lengthSq()).add(v.clone().cross(n).multiplyScalar(u.lengthSq())).multiplyScalar(1 / (2 * nn)));
    return { center, r: center.distanceTo(a), normal: n.normalize() };
}

export class Shape {
    // brep: which triangles make up each real CAD face, if the file says. matrix: moves the points into place.
    constructor(geometry, matrix, brep, size) {
        const pos = geometry.attributes.position, idx = geometry.index, corners = (idx || pos).count, tris = this.tris = Math.floor(corners / 3);
        // Points in the same place become one point.
        const id = new Int32Array(pos.count), seen = new Map(), P = [], v = V(), grid = 1 / (size * 2e-6);
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
            const k = `${Math.round(v.x * grid)},${Math.round(v.y * grid)},${Math.round(v.z * grid)}`;
            let n = seen.get(k);
            if (n === undefined) { n = P.length / 3; seen.set(k, n); P.push(v.x, v.y, v.z); }
            id[i] = n;
        }
        seen.clear();
        this.P = P;
        const T = this.T = new Int32Array(tris * 3), N = this.N = new Float32Array(tris * 3), a = V(), b = V(), c = V(), count = P.length / 3;
        for (let i = 0; i < tris * 3; i++) T[i] = id[idx ? idx.getX(i) : i];
        for (let t = 0; t < tris; t++) {
            this.at(T[3 * t], a); this.at(T[3 * t + 1], b); this.at(T[3 * t + 2], c);
            b.sub(a).cross(c.sub(a)).normalize().toArray(N, 3 * t);
        }
        // Which triangles share each side.
        const sides = new Map(), A = [], B = [], one = [], two = [];
        for (let t = 0; t < tris; t++) for (let j = 0; j < 3; j++) {
            const p = T[3 * t + j], q = T[3 * t + ((j + 1) % 3)];
            if (p === q) continue;
            const k = p < q ? p * count + q : q * count + p, s = sides.get(k);
            if (s === undefined) { sides.set(k, A.length); A.push(p); B.push(q); one.push(t); two.push(-1); }
            else if (two[s] === -1) two[s] = t;
        }
        sides.clear();
        const dot = (s, t) => N[3 * s] * N[3 * t] + N[3 * s + 1] * N[3 * t + 1] + N[3 * s + 2] * N[3 * t + 2];
        // Faces: from the file, or by joining neighbours that are flat with each other.
        const F = this.F = new Int32Array(tris).fill(-1);
        this.real = !!(brep && brep.length);
        let faces = 0;
        if (this.real) { brep.forEach((f, i) => F.fill(i, f.first, f.last + 1)); faces = brep.length; }
        else {
            const up = Int32Array.from({ length: tris }, (_, i) => i), top = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
            for (let s = 0; s < A.length; s++) if (two[s] >= 0 && dot(one[s], two[s]) > Math.cos(deg(1))) up[top(one[s])] = top(two[s]);
            const name = new Map();
            for (let t = 0; t < tris; t++) { const r = top(t); if (!name.has(r)) name.set(r, faces++); F[t] = name.get(r); }
        }
        this.faces = Array.from({ length: faces }, () => ({ tris: [], edges: [], soft: 0 }));
        for (let t = 0; t < tris; t++) if (F[t] >= 0) this.faces[F[t]].tris.push(t);
        // Sides that sit on a real edge.
        const keep = [], at = new Map(), sharp = Math.cos(deg(25));
        for (let s = 0; s < A.length; s++) {
            const f = F[one[s]], g = two[s] < 0 ? -1 : F[two[s]];
            if (f === g) continue;
            if (!this.real && g >= 0 && dot(one[s], two[s]) > sharp) { this.faces[f].soft++; this.faces[g].soft++; continue; }
            keep.push(s);
            for (const p of [A[s], B[s]]) { const l = at.get(p); if (l) l.push(s); else at.set(p, [s]); }
        }
        // Join them end to end into whole edges.
        const pair = (s) => { const f = F[one[s]], g = two[s] < 0 ? -1 : F[two[s]]; return f < g ? `${f},${g}` : `${g},${f}`; };
        const used = new Set(), d1 = V(), d2 = V(), other = (s, p) => (A[s] === p ? B[s] : A[s]);
        const next = (s, p) => {        // the side that carries on from s past point p, if it's the same edge
            const l = at.get(p);
            if (l.length !== 2) return -1;
            const n = l[0] === s ? l[1] : l[0];
            this.at(p, d1).sub(this.at(other(s, p), a)); this.at(other(n, p), d2).sub(this.at(p, a));
            const l1 = d1.length(), l2 = d2.length(), cos = d1.dot(d2) / (l1 * l2 || 1);
            if (cos < Math.cos(deg(35))) return -1;
            if (this.real) return pair(s) === pair(n) ? n : -1;
            return cos < Math.cos(deg(1)) && Math.max(l1, l2) > 1.8 * Math.min(l1, l2) ? -1 : n;      // straight part meets round part
        };
        this.edges = [];
        for (const s of keep) {
            if (used.has(s)) continue;
            used.add(s);
            const chain = [A[s], B[s]], owners = new Set();
            const own = (k) => { owners.add(F[one[k]]); if (two[k] >= 0) owners.add(F[two[k]]); };
            own(s);
            let closed = false;
            for (const end of [1, 0]) {
                let k = s, p = end ? B[s] : A[s];
                for (;;) {
                    const n = next(k, p);
                    if (n < 0) break;
                    if (used.has(n)) { closed = n === s; break; }
                    used.add(n); own(n);
                    p = other(n, p); k = n;
                    if (end) chain.push(p); else chain.unshift(p);
                }
                if (closed) break;
            }
            if (chain[0] === chain[chain.length - 1]) closed = true;
            const e = this.describe(chain, closed);
            this.edges.push(e);
            for (const f of owners) if (f >= 0) this.faces[f].edges.push(e);
        }
        this.size = size;
    }
    at(i, out = V()) { return out.set(this.P[3 * i], this.P[3 * i + 1], this.P[3 * i + 2]); }

    describe(chain, closed) {
        const pts = chain.map((i) => this.at(i)), last = pts.length - 1, e = { kind: 'edge', pts, closed };
        e.length = pts.reduce((n, p, i) => n + (i ? p.distanceTo(pts[i - 1]) : 0), 0);
        if (!closed) {
            const d = pts[last].clone().sub(pts[0]), l = d.length();
            d.normalize();
            if (l > 0 && pts.every((p) => p.clone().sub(pts[0]).cross(d).length() < 1e-4 * l)) return Object.assign(e, { straight: true, length: l, line: { p: pts[0], d, l } });
        }
        if (pts.length >= 4) {
            const c = closed ? circle3(pts[0], pts[Math.floor(last / 3)], pts[Math.floor((2 * last) / 3)]) : circle3(pts[0], pts[Math.floor(last / 2)], pts[last]);
            const slack = c && c.r * 2e-3 + 1e-6;
            if (c && pts.every((p) => Math.abs(p.distanceTo(c.center) - c.r) < slack && Math.abs(p.clone().sub(c.center).dot(c.normal)) < slack)) {
                let angle = 2 * Math.PI;
                if (!closed) angle = pts.reduce((n, p, i) => n + (i ? 2 * Math.asin(Math.min(1, p.distanceTo(pts[i - 1]) / 2 / c.r)) : 0), 0);
                return Object.assign(e, { circle: c, length: c.r * angle });
            }
        }
        return e;
    }
    // What kind of face it is: flat, a cylinder (like a hole), or something curvier.
    face(i) {
        const f = this.faces[i];
        if (!f || f.kind) return f;
        const { N, T } = this, n = (t) => V(N[3 * t], N[3 * t + 1], N[3 * t + 2]), good = f.tris.filter((t) => n(t).lengthSq() > 0.5);
        f.kind = 'face';
        if (!good.length) return f;
        const n0 = n(good[0]);
        f.area = f.tris.reduce((sum, t) => sum + this.at(T[3 * t + 1]).sub(this.at(T[3 * t])).cross(this.at(T[3 * t + 2]).sub(this.at(T[3 * t]))).length() / 2, 0);
        // A tiny strip with soft sides is a piece of something round, not a flat face.
        const strip = !this.real && f.tris.length <= 2 && f.soft >= 2;
        if (!strip && good.every((t) => n(t).dot(n0) > 0.9999)) return Object.assign(f, { flat: { p: this.at(T[3 * good[0]]), n: n0 }, exact: f.edges.every((e) => e.straight) });
        if (strip) return f;
        const n1 = good.map(n).reduce((best, m) => (Math.abs(m.dot(n0)) < Math.abs(best.dot(n0)) ? m : best), n0), axis = n0.clone().cross(n1);
        if (axis.length() < 0.05) return f;
        axis.normalize();
        if (!good.every((t) => Math.abs(n(t).dot(axis)) < 0.01)) return f;
        const u = V(Math.abs(axis.x) < 0.8 ? 1 : 0, Math.abs(axis.x) < 0.8 ? 0 : 1, 0).cross(axis).normalize(), w = axis.clone().cross(u), ids = [...new Set(f.tris.flatMap((t) => [T[3 * t], T[3 * t + 1], T[3 * t + 2]]))].map((k) => this.at(k)), o = ids[0];
        // Best circle through all the points, looking down the axis.
        const m = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0), M = [0, 0, 0, 0, 0, 0], R = V(), flat = ids.map((p) => { const q = p.clone().sub(o); return [q.dot(u), q.dot(w), q.dot(axis)]; });
        for (const [x, y] of flat) { const z = x * x + y * y; M[0] += x * x; M[1] += x * y; M[2] += x; M[3] += y * y; M[4] += y; M[5] += 1; R.add(V(x * z, y * z, z)); }
        m.set(M[0], M[1], M[2], M[1], M[3], M[4], M[2], M[4], M[5]);
        if (Math.abs(m.determinant()) < 1e-30) return f;
        const s = R.applyMatrix3(m.invert()), cx = s.x / 2, cy = s.y / 2, r = Math.sqrt(s.z + cx * cx + cy * cy);
        if (!(r > 0) || r > this.size * 50 || !flat.every(([x, y]) => Math.abs(Math.hypot(x - cx, y - cy) - r) < 2e-3 * r)) return f;
        const h = flat.map((q) => q[2]), low = Math.min(...h.slice(0, 5e4)), high = Math.max(...h.slice(0, 5e4));
        const mid = o.clone().addScaledVector(u, cx).addScaledVector(w, cy);
        return Object.assign(f, { cylinder: { p: mid.clone().addScaledVector(axis, low), d: axis, l: high - low, r } });
    }
    facePoints(f) { const out = new Float32Array(f.tris.length * 9), p = V(); f.tris.forEach((t, i) => { for (let j = 0; j < 3; j++) this.at(this.T[3 * t + j], p).toArray(out, 9 * i + 3 * j); }); return out; }
}

// ---- Measuring ----
// Every pick boils down to a point, a line, or a flat plane.
function plain(k) {
    const w = k.what;
    if (k.kind === 'corner' || k.kind === 'spot') return { point: k.at };
    if (k.kind === 'edge') return w.straight ? { line: w.line } : w.circle ? { point: w.circle.center } : { point: k.at };
    return w.flat ? { plane: w.flat } : w.cylinder ? { line: { ...w.cylinder, endless: true } } : { point: k.at };
}
export function nameOf(k) {
    if (k.kind === 'corner') return 'Corner';
    if (k.kind === 'spot') return 'Spot';
    if (k.kind === 'edge') return k.what.straight ? 'Straight edge' : k.what.circle ? (k.what.closed ? 'Circle' : 'Arc') : 'Curved edge';
    return k.what.flat ? 'Flat face' : k.what.cylinder ? 'Round face' : 'Curved face';
}
const len = (label, value) => ({ label, value, unit: 'length' }), ang = (label, value) => ({ label, value, unit: 'angle' });
const xyz = (v) => ({ unit: 'xyz', value: v.toArray() });

export function one(k, offset) {
    const w = k.what;
    if (k.kind === 'corner' || k.kind === 'spot' || (k.kind === 'face' && !w.flat && !w.cylinder)) return { rows: [{ label: 'Position', ...xyz(k.at.clone().add(offset)) }] };
    if (k.kind === 'edge') {
        if (w.circle) return { main: len('Diameter', 2 * w.circle.r), rows: [len('Radius', w.circle.r), len(w.closed ? 'Length around' : 'Arc length', w.length)] };
        return { main: len('Length', w.length), rows: [] };
    }
    if (w.cylinder) return { main: len('Diameter', 2 * w.cylinder.r), rows: [len('Radius', w.cylinder.r), len('Depth', w.cylinder.l)] };
    return { main: { label: w.exact ? 'Area' : 'Area (about)', value: w.area, unit: 'area' }, rows: [] };
}

// The closest spots on two lines. Edges stop at their ends; the middle of a hole doesn't.
function nearest(a, b) {
    const w = a.p.clone().sub(b.p), k = a.d.dot(b.d), da = a.d.dot(w), db = b.d.dot(w), n = 1 - k * k, clamp = (t, l) => (l.endless ? t : Math.min(Math.max(t, 0), l.l));
    let s = clamp((k * db - da) / n, a);
    const t = clamp(k * s + db, b);
    s = clamp(k * t - da, a);
    return [a.p.clone().addScaledVector(a.d, s), b.p.clone().addScaledVector(b.d, t)];
}
const angleRows = (a) => (a > 0.005 && a < 89.995 ? [ang('Other side', 180 - a)] : []);

export function two(j, k) {
    const a = plain(j), b = plain(k), between = (p, q, label = 'Distance', more = []) => ({ main: len(label, p.distanceTo(q)), rows: more, from: p, to: q });
    if (a.point && b.point) {
        const d = b.point.clone().sub(a.point), round = (x) => x.kind === 'edge' && x.what.circle, label = round(j) && round(k) ? 'Center to center' : round(j) || round(k) ? 'Distance to center' : 'Distance';
        return between(a.point, b.point, label, [{ label: 'Across', unit: 'xyz', value: d.toArray().map(Math.abs) }]);
    }
    if (b.point || (b.line && a.plane)) return two(k, j);
    if (a.point && b.plane) return between(a.point, a.point.clone().addScaledVector(b.plane.n, b.plane.p.clone().sub(a.point).dot(b.plane.n)), 'Straight to the face');
    if (a.point) return between(a.point, b.line.p.clone().addScaledVector(b.line.d, a.point.clone().sub(b.line.p).dot(b.line.d)), b.line.endless ? 'Distance to center line' : 'Straight to the edge');
    if (a.plane) {
        const c = Math.abs(a.plane.n.dot(b.plane.n)), q = j.at;
        if (c > 0.999999) return between(q, q.clone().addScaledVector(b.plane.n, b.plane.p.clone().sub(q).dot(b.plane.n)), 'Between the faces');
        const g = (Math.acos(Math.min(1, c)) * 180) / Math.PI;
        return { main: ang('Angle', g), rows: angleRows(g) };
    }
    if (b.plane) {
        const c = Math.abs(a.line.d.dot(b.plane.n)), q = a.line.p.clone().addScaledVector(a.line.d, a.line.l / 2);
        if (c < 1e-3) return between(q, q.clone().addScaledVector(b.plane.n, b.plane.p.clone().sub(q).dot(b.plane.n)), a.line.endless ? 'Center line to face' : 'Edge to face');
        const g = (Math.asin(Math.min(1, c)) * 180) / Math.PI;
        return { main: ang('Angle', g), rows: angleRows(g) };
    }
    const c = Math.abs(a.line.d.dot(b.line.d)), both = a.line.endless && b.line.endless;
    if (c > 0.999999) {
        const q = a.line.p.clone().addScaledVector(a.line.d, a.line.l / 2);
        return between(q, b.line.p.clone().addScaledVector(b.line.d, q.clone().sub(b.line.p).dot(b.line.d)), both ? 'Center to center' : 'Distance');
    }
    const g = (Math.acos(Math.min(1, c)) * 180) / Math.PI, [p, q] = nearest(a.line, b.line), r = { main: ang('Angle', g), rows: angleRows(g) };
    if (p.distanceTo(q) > 1e-4) { r.rows.push(len('Closest distance', p.distanceTo(q))); r.from = p; r.to = q; }
    return r;
}
