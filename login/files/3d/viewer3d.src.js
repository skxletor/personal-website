// The 3D viewer: turns model files into something you can spin around.
// Built into login/files/viewer3d.js with esbuild (three.js is inside it).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const paint = (color) => new THREE.MeshStandardMaterial({ color: color || new THREE.Color('#9db0cc'), metalness: 0.15, roughness: 0.55, side: THREE.DoubleSide });

// STEP files are heavy to read, so that happens in the background (step-worker.js).
function readStep(bytes, kind, base, signal) {
    return new Promise((done, fail) => {
        const w = new Worker(base + 'step-worker.js?v=1');
        const end = (fn, v) => { w.terminate(); fn(v); };
        signal.addEventListener('abort', () => end(fail, new Error('stopped')), { once: true });
        w.onerror = () => end(fail, new Error('The STEP reader could not start.'));
        w.onmessage = ({ data }) => (data.error ? end(fail, new Error(data.error)) : end(done, data.meshes));
        w.postMessage({ bytes, kind }, [bytes.buffer]);
    }).then((meshes) => {
        const group = new THREE.Group();
        for (const m of meshes) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
            if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
            g.setIndex(new THREE.BufferAttribute(m.index, 1));
            if (!m.normal) g.computeVertexNormals();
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
        }
        return group;
    });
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
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, 1, 0.1, 1000), turn = new THREE.Group();
    turn.add(model);
    scene.add(turn, new THREE.HemisphereLight(0xffffff, 0x667088, 1.6), camera);
    const lamp = new THREE.DirectionalLight(0xffffff, 2.2);
    lamp.position.set(0.6, 1, 1);
    camera.add(lamp);

    const size = raw.getSize(new THREE.Vector3());
    model.position.sub(raw.getCenter(new THREE.Vector3()));      // spin around the middle
    const radius = Math.max(size.length() / 2, 1e-6);

    const lines = new THREE.Group();
    let triangles = 0;
    model.updateMatrixWorld(true);
    model.traverse((m) => { if (m.isMesh) triangles += (m.geometry.index || m.geometry.attributes.position).count / 3; });
    const canEdge = triangles < 600000;
    function edges(on) {
        if (on && !lines.children.length) {
            const inverse = turn.matrixWorld.clone().invert();
            model.traverse((m) => {
                if (!m.isMesh) return;
                const l = new THREE.LineSegments(new THREE.EdgesGeometry(m.geometry, 25), new THREE.LineBasicMaterial({ color: 0x1a2b45, transparent: true, opacity: 0.55 }));
                l.applyMatrix4(inverse.clone().multiply(m.matrixWorld));
                lines.add(l);
            });
            turn.add(lines);
        }
        lines.visible = on;
        draw();
    }

    const canvas = renderer.domElement;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    const controls = new OrbitControls(camera, canvas);
    controls.listenToKeyEvents(canvas);
    let waiting = 0;
    function draw() { if (!waiting) waiting = requestAnimationFrame(() => { waiting = 0; renderer.render(scene, camera); }); }
    controls.addEventListener('change', draw);
    function resize() {
        const w = box.clientWidth, h = box.clientHeight;
        if (!w || !h) return;
        renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        draw();
    }
    function fit() {
        const narrow = Math.min(1, camera.aspect), away = (radius / Math.sin((camera.fov * Math.PI) / 360)) / narrow * 1.05;
        camera.near = away / 200; camera.far = away * 20;
        camera.position.set(1, 0.75, 1.3).normalize().multiplyScalar(away);
        camera.updateProjectionMatrix();
        controls.minDistance = radius / 50; controls.maxDistance = away * 8;
        controls.target.set(0, 0, 0);
        controls.update();
        draw();
    }
    // CAD files disagree about which way is up.
    function upright(axis) { up = axis; turn.rotation.set(axis === 'z' ? -Math.PI / 2 : 0, 0, 0); turn.updateMatrixWorld(true); draw(); }

    box.append(canvas);
    const watch = new ResizeObserver(resize);
    watch.observe(box);
    upright(up);
    resize();
    fit();
    if (canEdge) edges(true);
    return {
        size: size.toArray(), triangles: Math.round(triangles), canEdge, canvas, fit, edges,
        flip: () => { upright(up === 'z' ? 'y' : 'z'); fit(); },
        close() {
            watch.disconnect(); controls.dispose(); cancelAnimationFrame(waiting);
            scene.traverse((o) => { if (o.geometry) o.geometry.dispose(); for (const m of [].concat(o.material || [])) m.dispose(); });
            renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
        },
    };
}
window.Viewer3D = { show };
