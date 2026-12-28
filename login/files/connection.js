// Talks to the hub app on the PC, through the login server.
// Everything is scrambled in this browser first (see protocol.js).
const LOCAL = location.hostname === 'localhost';     // only true when testing
const LOGIN_SERVER = LOCAL ? 'http://localhost:4123' : 'https://login-node-tcxf.onrender.com';

class HubError extends Error {
    constructor(message, code) { super(message); this.code = code; }
}

class HubConnection {
    // on.online(true/false)  the PC came or went
    // on.lost(reason)        the line dropped: 'login' or 'network'
    constructor(on) {
        this.on = on;
        this.waiting = new Map();
        this.nextId = 1;
        this.steps = [];
        this.incoming = Promise.resolve();
        this.outgoing = Promise.resolve();
    }

    connect(token) {
        const ws = this.ws = new WebSocket(LOGIN_SERVER.replace('http', 'ws') + '/hub/web');
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => ws.send(token);
        ws.onclose = (e) => {
            const cut = new HubError('The connection dropped.', 'lost');
            this.failAll(cut);
            if (!this.closed) this.on.lost(e.code === 4401 ? 'login' : 'network');
        };
        ws.onmessage = ({ data }) => {
            if (typeof data === 'string') {
                const { online } = JSON.parse(data);
                this.failAll(new HubError('Your PC disconnected.', 'lost'));    // a new line needs a new unlock
                this.seal = this.open = null;
                return this.on.online(online);
            }
            const message = new Uint8Array(data);
            if (message[0] !== HubProtocol.KIND.SEALED) { const s = this.steps.shift(); return s && s.done(message); }
            this.incoming = this.incoming.then(async () => {
                if (!this.open) return;
                const { header, body } = await this.open(message);
                const w = this.waiting.get(header.id);
                if (!w) return;
                this.waiting.delete(header.id);
                if (header.ok) w.done({ ...header, body });
                else w.fail(new HubError(header.error, header.code));
            }).catch(() => ws.close());
        };
    }

    close() { this.closed = true; this.seal = this.open = null; if (this.ws) this.ws.close(); }

    failAll(error) {
        for (const w of this.waiting.values()) w.fail(error);
        this.waiting.clear();
        for (const s of this.steps.splice(0)) s.fail(error);
    }

    step(message) {
        return new Promise((done, fail) => {
            if (this.ws.readyState !== 1) return fail(new HubError('The connection dropped.', 'lost'));
            this.steps.push({ done, fail });
            this.ws.send(message);
        });
    }

    // Proves the Files password to the PC, and makes the PC prove it back.
    // Takes the password, or a remembered { key, salt }. Gives back { key, salt }.
    async unlock({ password, remembered }) {
        const P = HubProtocol;
        const mine = P.random(32);
        const refused = (m) => {
            const r = P.parse(m);
            if (r.error === 'locked') throw new HubError(`Too many wrong tries. Wait ${Math.ceil(r.wait / 60000)} minutes, then try again.`, 'locked');
            if (r.error === 'password') throw new HubError(`That's not it. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left before a 15 minute wait.`, 'password');
            throw new HubError('That took too long. Try again.', 'again');
        };
        let m = await this.step(P.packet(P.KIND.HELLO, { random: P.b64(mine) }));
        if (m[0] !== P.KIND.CHALLENGE) refused(m);
        const c = P.parse(m);
        // A new salt means the Files password was changed, so the remembered one is no good.
        if (remembered && remembered.salt !== c.salt) throw new HubError('Your Files password was changed. Enter the new one.', 'forget');
        const key = remembered ? remembered.key : await P.keepable(await P.deriveMaster(password, P.unb64(c.salt), c.iterations));
        const keys = await P.sessionKeys(key, mine, P.unb64(c.random));
        m = await this.step(P.packet(P.KIND.PROOF, await P.prove(keys, 'site')));
        if (m[0] !== P.KIND.WELCOME) refused(m);
        if (!await P.checkProof(keys, 'hub', m.slice(1))) throw new HubError("That wasn't your PC answering. Nothing was sent.", 'fake');
        this.seal = P.sealer(keys.toHub);
        this.open = P.opener(keys.toSite);
        this.info = await this.ask({ do: 'info' });
        return { key, salt: c.salt };
    }

    ask(request, body) {
        return new Promise((done, fail) => {
            if (!this.seal || this.ws.readyState !== 1) return fail(new HubError('The connection dropped.', 'lost'));
            const id = this.nextId++;
            this.waiting.set(id, { done, fail });
            const seal = this.seal;
            this.outgoing = this.outgoing.then(async () => this.ws.send(await seal({ ...request, id }, body)))
                .catch((e) => { this.waiting.delete(id); fail(e); });
        });
    }

    // Moves a file in pieces, a few at a time.
    async pieces(size, signal, each) {
        const chunk = this.info.chunk;
        let next = 0, moved = 0;
        const worker = async () => {
            while (next < size) {
                if (signal && signal.aborted) throw new HubError('Cancelled.', 'cancelled');
                const offset = next;
                next += chunk;
                await each(offset, Math.min(chunk, size - offset), (n) => { moved += n; return moved; });
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
    }

    async download(path, size, time, { progress, signal } = {}) {
        const parts = [];
        await this.pieces(size, signal, async (offset, length, add) => {
            const r = await this.ask({ do: 'read', path, offset, length, time });
            if (r.body.length !== length) throw new HubError('The file changed while it was loading. Try again.', 'changed');
            parts[offset / this.info.chunk] = r.body;
            if (progress) progress(add(length) / size);
        });
        return parts;
    }

    async upload(dir, name, blob, { mode = 'new', time, progress, signal } = {}) {
        const { id } = await this.start({ do: 'uploadStart', dir, name, size: blob.size, mode, time });
        try {
            await this.pieces(blob.size, signal, async (offset, length, add) => {
                const body = new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
                await this.ask({ do: 'uploadPart', upload: id, offset }, body);
                if (progress) progress(add(length) / blob.size);
            });
            return await this.ask({ do: 'uploadEnd', upload: id });
        } catch (e) {
            this.ask({ do: 'uploadCancel', upload: id }).catch(() => {});
            throw e;
        }
    }
    // The PC's answer also uses the name "id", so it sends the upload's id separately.
    async start(request) { const r = await this.ask(request); return { id: r.upload }; }
}
