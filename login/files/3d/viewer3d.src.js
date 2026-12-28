// The 3D viewer: turns model files into something you can spin around.
// Built into login/files/viewer3d.js with esbuild (three.js is inside it).
import * as THREE from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SolidControls } from './controls.src.js';
import { Shape, one, two, nameOf } from './shapes.src.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const paint = (color) => new THREE.MeshStandardMaterial({ color: color || new THREE.Color('#9db0cc'), metalness: 0.15, roughness: 0.55, side: THREE.DoubleSide });

// STEP files are heavy to read, so that happens in the background (step-worker.js).
function readStep(bytes, kind, base, signal) {
    return new Promise((done, fail) => {
        const w = new Worker(base + 'step-worker.js?v=2');
        const end = (fn, v) => { w.terminate(); fn(v); };
        signal.addEventListener('abort', () => end(fail, new Error('stopped')), { once: true });
        w.onerror = () => end(fail, new Error('The STEP reader could not start.'));
        w.onmessage = ({ data }) => (data.error ? end(fail, new Error(data.error)) : end(done, data));
        w.postMessage({ bytes, kind }, [bytes.buffer]);
    }).then(({ meshes, tree }) => {
        const group = new THREE.Group();
        group.userData.tree = tree;
        for (const m of meshes) {
            const at = group.children.length;
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
            if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
            g.setIndex(new THREE.BufferAttribute(m.index, 1));
            if (!m.normal) g.computeVertexNormals();
            g.userData.faces = m.faces;
            const base = m.color ? new THREE.Color(...m.color) : null, mats = [paint(base)];
            // Some faces have their own color.
            if (m.faces.some((f) => f.color)) {
                for (const f of m.faces) {
                    let k = 0;
                    if (f.color) k = mats.push(paint(new THREE.Color(...f.color))) - 1;
                    g.addGroup(f.first * 3, (f.last - f.first + 1) * 3, k);
                }
                group.add(new THREE.Mesh(g, mats));
            } else group.add(new THREE.Mesh(g, mats[0]));
            group.children[at].name = m.name || '';
        }
        return group;
    });
}

// The list of parts: [{ name, mesh }] for a part, [{ name, kids }] for a sub-assembly.
// Some programs call every part "SOLID", so those get the name of what they're in.
const NAMELESS = /^(solid|compound|shell|body|mesh|\(unsaved\)|)(\s*\d+)?$/i;
function listParts(model) {
    const meshes = [];
    model.traverse((m) => { if (m.isMesh) meshes.push(m); });
    const good = (n) => !NAMELESS.test((n || '').trim());
    const tidy = (kids) => {        // same names get numbers, and everything goes in order
        const count = new Map(), nth = new Map();
        for (const k of kids) count.set(k.name, (count.get(k.name) || 0) + 1);
        for (const k of kids) if (count.get(k.name) > 1) { const n = (nth.get(k.name) || 0) + 1; nth.set(k.name, n); k.label = `${k.name} (${n})`; } else k.label = k.name;
        return kids.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
    };
    const build = (node) => {
        const kids = [...(node.children || []).map(build), ...(node.meshes || []).filter((i) => meshes[i]).map((i) => ({ name: good(meshes[i].name) ? meshes[i].name.trim() : 'Part', mesh: i }))].filter(Boolean);
        if (!kids.length) return null;
        const name = good(node.name) ? node.name.trim() : '';
        if (kids.length === 1) return { ...kids[0], name: kids[0].kids ? kids[0].name : name || kids[0].name };
        return { name: name || 'Group', kids: tidy(kids) };
    };
    const { tree } = model.userData;
    const root = tree ? build(tree) : { kids: tidy(meshes.map((m, i) => ({ name: good(m.name) ? m.name.trim() : m.parent && m.parent !== model && good(m.parent.name) ? m.parent.name.trim() : 'Part', mesh: i }))) };
    return { meshes, parts: root && root.kids && root.kids.length > 1 ? root.kids : [] };
}

async function read(bytes, kind, base, signal) {
    const buffer = () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    if (kind === 'stl') { const g = new STLLoader().parse(buffer()); g.computeVertexNormals(); return new THREE.Mesh(g, paint()); }
    if (kind === 'obj') { const o = new OBJLoader().parse(new TextDecoder().decode(bytes)); o.traverse((m) => { if (m.isMesh) m.material = paint(); }); return o; }
    if (kind === '3mf') return new ThreeMFLoader().parse(buffer());
    if (kind === 'glb') return (await new GLTFLoader().parseAsync(buffer(), '')).scene;
    return readStep(bytes.slice(), kind === 'igs' || kind === 'iges' ? 'iges' : 'step', base, signal);
}

async function show(box, bytes, kind, { up = 'z', base = '', signal } = {}) {
    const plain = (text) => Object.assign(new Error(text), { plain: true });
    const model = await read(bytes, kind, base, signal).catch((e) => { console.warn(e); throw plain(kind.startsWith('st') && kind !== 'stl' || kind.startsWith('ig') ? e.message : "This file couldn't be read. It may be damaged."); });
    if (signal.aborted) throw new Error('stopped');
    const raw = new THREE.Box3().setFromObject(model);
    if (raw.isEmpty() || !Number.isFinite(raw.min.x + raw.max.x)) throw plain('There is no 3D shape in this file.');
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.localClippingEnabled = true;
    const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(), turn = new THREE.Group();
    turn.add(model);
    scene.add(turn, new THREE.HemisphereLight(0xffffff, 0x667088, 1.6), camera);
    const lamp = new THREE.DirectionalLight(0xffffff, 2.2);
    lamp.position.set(0.3, 0.55, 1);      // over your shoulder, wherever you look from
    camera.add(lamp, lamp.target);

    const size = raw.getSize(new THREE.Vector3());
    const middle = raw.getCenter(new THREE.Vector3());
    model.position.sub(middle);      // spin around the middle
    const radius = Math.max(size.length() / 2, 1e-6);

    const lines = new THREE.Group();
    let triangles = 0;
    model.updateMatrixWorld(true);
    model.traverse((m) => { if (m.isMesh) triangles += (m.geometry.index || m.geometry.attributes.position).count / 3; });
    const canEdge = triangles < 600000;
    const { meshes, parts } = listParts(model);
    if (!model.userData.tree) for (const m of meshes) m.material = Array.isArray(m.material) ? m.material.map((x) => x.clone()) : m.material.clone();      // so each part can light up alone
    function edges(on) {
        if (on && !lines.children.length) {
            const inverse = turn.matrixWorld.clone().invert();
            model.traverse((m) => {
                if (!m.isMesh) return;
                const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), new THREE.LineBasicMaterial({ color: 0x1a2b45, transparent: true, opacity: 0.55 }));
                l.applyMatrix4(inverse.clone().multiply(m.matrixWorld));
                Object.assign(l.material, cutting());
                l.visible = m.visible;
                lines.add(l);
            });
            turn.add(lines);
        }
        lines.visible = on;
        draw();
    }

    // ---- Section view ----
    // Up to three flat cuts. With more than one, only what's past all of them goes.
    const cuts = { x: null, y: null, z: null };
    const AXIS = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
    let planes = [];
    const insides = new THREE.Group();
    turn.add(insides);
    const cutting = () => ({ clippingPlanes: planes, clipIntersection: true });
    function place() {
        // The cuts are set in the model's own X, Y, Z, so they turn with it.
        turn.updateMatrixWorld(true);
        planes = Object.entries(cuts).filter(([, c]) => c).map(([a, c]) => {
            const n = AXIS[a].clone().multiplyScalar(c.flip ? 1 : -1), at = AXIS[a].clone().multiplyScalar(c.at - middle.dot(AXIS[a]));
            return new THREE.Plane().setFromNormalAndCoplanarPoint(n, at).applyMatrix4(turn.matrixWorld);
        });
        const on = planes.length > 0;
        if (on && !insides.children.length) {
            // Painting the inside walls one flat color makes the cut look solid.
            const inverse = turn.matrixWorld.clone().invert();
            model.traverse((m) => {
                if (!m.isMesh) return;
                const i = new THREE.Mesh(m.geometry, new THREE.MeshBasicMaterial({ color: 0xc8553d, side: THREE.BackSide }));
                i.applyMatrix4(inverse.clone().multiply(m.matrixWorld));
                i.visible = m.visible;
                insides.add(i);
            });
        }
        insides.visible = on;
        for (const g of [model, lines, insides]) {
            g.traverse((o) => {
                for (const m of [].concat(o.material || [])) {
                    const before = m.side, count = (m.clippingPlanes || []).length;
                    Object.assign(m, cutting());
                    if (g === model) m.side = on ? THREE.FrontSide : THREE.DoubleSide;
                    if (m.side !== before || count !== planes.length) m.needsUpdate = true;
                }
            });
        }
        draw();
    }
    function section(axis, cut) { cuts[axis] = cut; place(); if (picks.length) mark(); }

    // ---- Measuring ----
    // Points grab the nearest corner, then the nearest edge, then the face under the pointer.
    const marks = new THREE.Group(), glow = new THREE.Group(), center = new THREE.Group();
    turn.add(glow, marks, center);
    const PICKED = 0xc8553d, HOVER = 0x2f7de1, shapes = new Map(), canvas = renderer.domElement;
    let picks = [], told = null, pressed = null, over = null, looking = 0;
    const onTop = { depthTest: false, transparent: true };
    const empty = (g) => { for (const o of [...g.children]) { o.geometry.dispose(); o.material.dispose(); g.remove(o); } };
    function dots(g, points, color, size) {
        const o = new THREE.Points(new THREE.BufferGeometry().setFromPoints(points), new THREE.PointsMaterial({ color, size: size * renderer.getPixelRatio(), sizeAttenuation: false, ...onTop }));
        o.renderOrder = 12;
        g.add(o);
    }
    function stroke(g, pts, color, width) {
        const flat = [];
        for (let i = 1; i < pts.length; i++) flat.push(...pts[i - 1].toArray(), ...pts[i].toArray());
        const o = new LineSegments2(new LineSegmentsGeometry().setPositions(flat), new LineMaterial({ color, linewidth: width, ...onTop }));
        o.renderOrder = 11;
        g.add(o);
    }
    function light(g, k, color) {
        if (k.kind === 'edge') {
            stroke(g, k.what.pts, color, 4);
            if (k.what.circle) dots(g, [k.what.circle.center], color, 8);
        } else if (k.kind === 'face') {
            const f = new THREE.BufferGeometry();
            f.setAttribute('position', new THREE.BufferAttribute(k.shape.facePoints(k.what), 3));
            const o = new THREE.Mesh(f, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, ...cutting() }));
            o.renderOrder = 9;
            g.add(o);
            if (k.what.cylinder) { const c = k.what.cylinder; stroke(g, [c.p, c.p.clone().addScaledVector(c.d, c.l)], color, 2); }
            else if (!k.what.flat) dots(g, [k.at], color, 9);
        } else dots(g, [k.at], color, 11);
    }
    const result = () => ({ names: picks.map(nameOf), ...(picks.length === 2 ? two(...picks) : picks.length ? one(picks[0], middle) : {}) });
    function mark() {
        empty(marks);
        for (const k of picks) light(marks, k, PICKED);
        const m = result();
        if (m.from && m.from.distanceTo(m.to) > 0) { stroke(marks, [m.from, m.to], 0x1a2b45, 2.5); dots(marks, [m.from, m.to], 0x1a2b45, 7); }
        draw();
        return m;
    }
    // The corners, edges and faces are only worked out once someone measures.
    function shapeOf(mesh) {
        if (!shapes.has(mesh)) shapes.set(mesh, triangles > 900000 ? null : new Shape(mesh.geometry, turn.matrixWorld.clone().invert().multiply(mesh.matrixWorld), mesh.geometry.userData.faces, radius));
        return shapes.get(mesh);
    }
    const ray = new THREE.Raycaster(), hidden = (p) => planes.length > 0 && planes.every((c) => c.distanceToPoint(p) < 0);
    function hitAt(x, y) {
        const r = canvas.getBoundingClientRect();
        ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), camera);
        return ray.intersectObject(model, true).find((h) => h.object.visible && !hidden(h.point));
    }
    function pick(x, y, reach) {
        const k = pickOne(x, y, reach);
        if (k) k.mesh = lastHit;
        return k;
    }
    let lastHit = null;
    function pickOne(x, y, reach = 1) {
        const r = canvas.getBoundingClientRect();
        let hit = hitAt(x, y);
        // Just off the side of the model still counts, so outside edges are easy to grab.
        const out = !hit;
        for (let i = 0; !hit && i < 8; i++) hit = hitAt(x + 7 * reach * Math.cos((i * Math.PI) / 4), y + 7 * reach * Math.sin((i * Math.PI) / 4));
        if (!hit) return null;
        lastHit = hit.object;
        const back = turn.matrixWorld.clone().invert(), at = hit.point.clone().applyMatrix4(back), shape = shapeOf(hit.object), world = new THREE.Vector3();
        const screen = (p) => { world.copy(p).applyMatrix4(turn.matrixWorld).project(camera); return [((world.x + 1) / 2) * r.width + r.left, ((1 - world.y) / 2) * r.height + r.top]; };
        const cutOff = (p) => planes.length > 0 && hidden(p.clone().applyMatrix4(turn.matrixWorld));
        if (!shape) {
            const g = hit.object.geometry.attributes.position, m = back.multiply(hit.object.matrixWorld);
            for (const i of [hit.face.a, hit.face.b, hit.face.c]) { const p = new THREE.Vector3().fromBufferAttribute(g, i).applyMatrix4(m), [sx, sy] = screen(p); if (Math.hypot(sx - x, sy - y) < 12 * reach && !cutOff(p)) return { kind: 'corner', at: p, what: p }; }
            return { kind: 'spot', at };
        }
        const f = shape.F[hit.faceIndex], face = shape.face(f);
        let best = null, near = 11 * reach;
        const edges = face ? face.edges : [];
        for (const e of edges) if (!e.closed) for (const p of [e.pts[0], e.pts[e.pts.length - 1]]) {
            const [sx, sy] = screen(p), d = Math.hypot(sx - x, sy - y);
            if (d < near && !cutOff(p)) { near = d; best = { kind: 'corner', at: p, what: p }; }
        }
        if (best) return best;
        near = 8 * reach;
        for (const e of edges) {
            let [ax, ay] = screen(e.pts[0]);
            for (let i = 1; i < e.pts.length; i++) {
                const [bx, by] = screen(e.pts[i]), dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(ax + t * dx - x, ay + t * dy - y);
                if (d < near) { const p = e.pts[i - 1].clone().lerp(e.pts[i], t); if (!cutOff(p)) { near = d; best = { kind: 'edge', at: p, what: e }; } }
                ax = bx; ay = by;
            }
        }
        if (best || out) return best;
        return face ? { kind: 'face', at, what: face, shape } : { kind: 'spot', at };
    }
    const same = (a, b) => a === b || !!(a && b && a.kind === b.kind && a.what && a.what === b.what && (a.kind !== 'face' || a.what.flat || a.what.cylinder));
    function hover(k) {
        if (same(k, over)) return;
        over = k;
        empty(glow);
        if (k && !picks.some((p) => same(p, k))) light(glow, k, HOVER);
        draw();
    }
    function measure(tell) {
        told = tell;
        picks = [];
        hover(null);
        canvas.style.cursor = tell ? 'default' : '';
        const m = mark();
        if (tell) tell(m);
    }

    // ---- Showing and hiding parts ----
    const shown = () => meshes.filter((m) => m.visible);
    function showParts(which, on) {
        for (const i of which) {
            meshes[i].visible = on;
            for (const g of [lines, insides]) if (g.children[i]) g.children[i].visible = on;
        }
        over = null; empty(glow);
        const kept = picks.filter((k) => k.mesh.visible);
        if (kept.length !== picks.length) { picks = kept; const m = mark(); if (told) told(m); }
        draw();
    }
    // Lights up a part while the mouse is on its name.
    let lit = [];
    function point(which) {
        const paintAll = (list, color) => { for (const i of list) for (const m of [].concat(meshes[i].material)) if (m.emissive) m.emissive.set(color); };
        paintAll(lit, 0x000000);
        lit = which || [];
        paintAll(lit, 0x1d4f94);
        draw();
    }
    // The 8 outer corners of whatever is showing, so Reset view frames just that.
    function outside() {
        const some = shown();
        if (!some.length || some.length === meshes.length) return box8;
        const b = new THREE.Box3(), back = turn.matrixWorld.clone().invert();
        for (const m of some) { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); b.union(m.geometry.boundingBox.clone().applyMatrix4(back.clone().multiply(m.matrixWorld))); }
        return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
    }

    canvas.addEventListener('pointerdown', (e) => { pressed = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : null; if (e.button === 0 && !e.isPrimary) pressed = null; });
    canvas.addEventListener('pointermove', (e) => {
        if (!told || e.pointerType === 'touch' || e.buttons) return;
        const { clientX: x, clientY: y } = e;
        cancelAnimationFrame(looking);
        looking = requestAnimationFrame(() => { if (told) hover(pick(x, y)); });
    });
    canvas.addEventListener('pointerleave', () => { cancelAnimationFrame(looking); hover(null); });
    canvas.addEventListener('pointerup', (e) => {
        // A drag turns the model; only a still click measures.
        if (!told || !pressed || Math.hypot(e.clientX - pressed[0], e.clientY - pressed[1]) > 6) return;
        const k = pick(e.clientX, e.clientY, e.pointerType === 'touch' ? 2 : 1);
        // Clicking empty space clears, and so does a third click.
        picks = !k ? [] : picks.length === 1 && !same(picks[0], k) ? [picks[0], k] : [k];
        over = null; empty(glow);
        told(mark());
    });
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    let waiting = 0;
    function draw() { if (!waiting) waiting = requestAnimationFrame(() => { waiting = 0; renderer.render(scene, camera); }); }
    const box8 = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1).multiply(size).multiplyScalar(0.5));
    const controls = new SolidControls(camera, canvas, {
        radius, changed: draw, covered: () => { const t = box.querySelector('.tools'); return t ? t.offsetHeight + 16 : 0; },
        corners: () => outside().map((c) => c.clone().applyMatrix4(turn.matrixWorld)),
        spot: (x, y) => { const h = hitAt(x, y); return h ? h.point.clone() : null; },
        turning: (p) => { empty(center); if (p) dots(center, [p.clone().applyMatrix4(turn.matrixWorld.clone().invert())], HOVER, 8); },
    });
    function resize() {
        const w = box.clientWidth, h = box.clientHeight;
        if (!w || !h) return;
        renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
        renderer.setSize(w, h, false);
        controls.aspect = w / h;
        if (controls.used) controls.apply(); else controls.fit();      // still untouched, so keep it filling the space
    }
    const home = () => controls.isometric();
    // CAD files disagree about which way is up.
    function upright(axis) { up = axis; turn.rotation.set(axis === 'z' ? -Math.PI / 2 : 0, 0, 0); turn.updateMatrixWorld(true); place(); }

    box.append(canvas);
    const watch = new ResizeObserver(resize);
    watch.observe(box);
    upright(up);
    resize();
    home();
    if (canEdge) edges(true);
    return {
        size: size.toArray(), low: raw.min.toArray(), high: raw.max.toArray(), section, measure, triangles: Math.round(triangles), canEdge, canvas, home, edges, parts, showParts, point,
        reverse: (on) => { controls.reversed = on; },
        close() {
            watch.disconnect(); cancelAnimationFrame(waiting); cancelAnimationFrame(looking); shapes.clear();
            scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); for (const m of [].concat(o.material || [])) m.dispose(); });
            renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
        },
    };
}
window.Viewer3D = { show };
