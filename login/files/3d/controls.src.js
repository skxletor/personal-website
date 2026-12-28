// Moving the view the way SolidWorks does:
//   middle drag = turn, Ctrl + middle = slide, Shift + middle = zoom, Alt + middle = roll,
//   wheel = zoom at the pointer, middle double-click = fit, middle click on the model = turn around that spot.
// Left drag turns and right drag slides too, for touchpads. On a phone: one finger turns, two slide and zoom.
import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

export class SolidControls {
    // radius: how big the model is. corners(): its 8 outer corners. spot(x, y): what's under the pointer.
    constructor(camera, canvas, { radius, corners, spot, changed, turning, covered }) {
        Object.assign(this, { camera, canvas, radius, corners, spot, changed, turning, covered });
        this.q = new THREE.Quaternion();    // which way we're looking
        this.target = V();                  // what's in the middle of the screen
        this.half = radius;                 // half the height of the screen, in mm
        this.pivot = null;                  // turn around this instead of the middle of the model
        this.aspect = 1;
        this.reversed = false;
        this.down = new Map();
        const on = (name, fn) => canvas.addEventListener(name, fn, { passive: false });
        on('pointerdown', (e) => this.press(e));
        on('pointermove', (e) => this.move(e));
        on('pointerup', (e) => this.lift(e));
        on('pointercancel', (e) => { this.down.delete(e.pointerId); this.drag = null; });
        on('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });      // no auto-scroll
        on('auxclick', (e) => e.preventDefault());
        on('contextmenu', (e) => e.preventDefault());
        on('wheel', (e) => this.wheel(e));
        on('keydown', (e) => this.key(e));
    }
    axes() { return { right: V(1).applyQuaternion(this.q), up: V(0, 1).applyQuaternion(this.q), back: V(0, 0, 1).applyQuaternion(this.q) }; }
    apply() {
        const { camera, radius: r, target, half, aspect } = this, { back } = this.axes();
        camera.quaternion.copy(this.q);
        camera.position.copy(target).addScaledVector(back, 6 * r - target.dot(back));
        camera.top = half; camera.bottom = -half; camera.right = half * aspect; camera.left = -half * aspect;
        camera.near = 3 * r; camera.far = 9 * r;
        camera.updateProjectionMatrix();
        camera.updateMatrixWorld(true);
        this.changed();
    }
    // Turns the model on screen, around the pivot.
    turn(axis, angle) {
        const r = new THREE.Quaternion().setFromAxisAngle(axis, -angle), p = this.pivot || V();
        this.target.sub(p).applyQuaternion(r).add(p);
        this.q.premultiply(r).normalize();
        this.apply();
    }
    spin(dx, dy) {
        const { right, up } = this.axes(), a = Math.hypot(dx, dy);
        if (a) this.turn(up.multiplyScalar(dx).addScaledVector(right, dy).normalize(), a);
    }
    slide(dx, dy) {     // in pixels
        const k = (2 * this.half) / this.canvas.clientHeight, { right, up } = this.axes();
        this.target.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
        this.apply();
    }
    zoom(times, x, y) {     // more than 1 = closer. x, y: the spot that stays still
        const half = Math.min(Math.max(this.half / times, this.radius / 5000), this.radius * 25);
        if (x !== undefined) {
            const b = this.canvas.getBoundingClientRect(), { right, up } = this.axes(), k = this.half - half;
            this.target.addScaledVector(right, (((x - b.left) / b.width) * 2 - 1) * this.aspect * k).addScaledVector(up, (1 - ((y - b.top) / b.height) * 2) * k);
        }
        this.half = half;
        this.apply();
    }
    fit() {
        const { right, up } = this.axes(), low = [Infinity, Infinity], high = [-Infinity, -Infinity];
        for (const c of this.corners()) [c.dot(right), c.dot(up)].forEach((n, i) => { low[i] = Math.min(low[i], n); high[i] = Math.max(high[i], n); });
        this.target.copy(right).multiplyScalar((low[0] + high[0]) / 2).addScaledVector(up, (low[1] + high[1]) / 2);
        // Keep clear of the buttons along the bottom.
        const tall = this.canvas.clientHeight || 1, free = Math.max(0.4, 1 - this.covered() / tall);
        this.half = Math.max((high[1] - low[1]) / 2 / free, (high[0] - low[0]) / 2 / this.aspect, this.radius / 1000) * 1.12;
        this.target.addScaledVector(up, -this.half * (1 - free));
        this.center(null);
        this.apply();
    }
    // The same isometric view as SolidWorks: front, top and right side showing.
    isometric() {
        this.q.setFromRotationMatrix(new THREE.Matrix4().lookAt(V(1, 1, 1), V(), V(0, 1, 0)));
        this.fit();
    }
    center(p) { this.pivot = p; this.turning(p); }

    press(e) {
        if (e.button > 2) return;
        this.used = true;
        if (e.pointerType === 'mouse') e.preventDefault();
        this.canvas.focus({ preventScroll: true });
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* already let go */ }
        this.down.set(e.pointerId, { x: e.clientX, y: e.clientY });
        this.drag = { x: e.clientX, y: e.clientY, button: e.pointerType === 'mouse' ? e.button : 0, far: 0 };
    }
    move(e) {
        const p = this.down.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y, before = [...this.down.values()].map((o) => ({ ...o }));
        if (this.drag) {
            this.drag.far = Math.max(this.drag.far, Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y));
            if (this.drag.far < 4 && this.down.size === 1) return;      // a shaky click isn't a drag
        }
        p.x = e.clientX; p.y = e.clientY;
        if (this.down.size === 2) {
            const now = [...this.down.values()], mid = (a) => [(a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2], gap = (a) => Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1;
            const [x0, y0] = mid(before), [x1, y1] = mid(now);
            this.slide(x1 - x0, y1 - y0);
            return this.zoom(gap(now) / gap(before), x1, y1);
        }
        if (this.down.size > 2 || !this.drag) return;
        if (this.drag.button === 2 || e.ctrlKey || e.metaKey) return this.slide(dx, dy);
        if (e.shiftKey) return this.zoom(Math.exp(-dy * 0.006));
        if (e.altKey) {
            const b = this.canvas.getBoundingClientRect(), cx = b.left + b.width / 2, cy = b.top + b.height / 2;
            let a = Math.atan2(e.clientY - cy, e.clientX - cx) - Math.atan2(e.clientY - dy - cy, e.clientX - dx - cx);
            if (a > Math.PI) a -= 2 * Math.PI; else if (a < -Math.PI) a += 2 * Math.PI;
            return this.turn(this.axes().back, -a);
        }
        this.spin(dx * 0.0065, dy * 0.0065);
    }
    lift(e) {
        const d = this.drag, was = this.down.size;
        this.down.delete(e.pointerId);
        this.drag = null;
        if (!d || was !== 1 || d.far >= 4 || d.button !== 1) return;
        if (e.timeStamp - (this.last || -1e9) < 400) { this.last = 0; return this.fit(); }
        this.last = e.timeStamp;
        this.center(this.spot(e.clientX, e.clientY));
        this.changed();
    }
    wheel(e) {
        e.preventDefault();
        this.used = true;
        const d = Math.max(-300, Math.min(300, e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 300 : 1)));
        // Pinching a touchpad arrives as Ctrl + wheel, and always goes the natural way.
        if (e.ctrlKey) return this.zoom(Math.exp(-Math.max(-30, Math.min(30, d)) * 0.01), e.clientX, e.clientY);
        this.zoom(Math.exp((this.reversed ? -d : d) * 0.0018), e.clientX, e.clientY);
    }
    key(e) {
        this.used = true;
        const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key], letter = e.key.toLowerCase();
        if (arrow) {
            if (e.ctrlKey || e.metaKey) this.slide(arrow[0] * 40, arrow[1] * 40);
            else if (e.altKey) { if (arrow[0]) this.turn(this.axes().back, arrow[0] * -Math.PI / 12); }
            else { const a = e.shiftKey ? Math.PI / 2 : Math.PI / 12; this.spin(arrow[0] * a, arrow[1] * a); }
        } else if (e.key === 'Alt') { /* keeps the browser's menu from popping up */ }
        else if (e.ctrlKey || e.metaKey || e.altKey) return;
        else if (letter === 'f') this.fit();
        else if (letter === 'z') this.zoom(e.shiftKey ? 1.25 : 0.8);
        else return;
        e.preventDefault();
    }
}
