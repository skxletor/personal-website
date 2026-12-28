// Opens starred files from their scrambled copies while the PC is off.
// Works like HubConnection, so the rest of the page can use either one.
class CopiesConnection {
    constructor(token) { this.token = token; this.edits = new Map(); }

    async server(path, options = {}) {
        const r = await fetch(LOGIN_SERVER + path, { ...options, headers: { authorization: this.token, ...(options.headers || {}) } })
            .catch(() => { throw new HubError("Couldn't reach the server. Try again.", 'network'); });
        if (r.status === 401) throw new HubError('Log in again.', 'login');
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new HubError(body.error || 'The server had a problem. Try again.', r.status === 503 || r.status === 404 ? 'none' : 'server');
        return body;
    }
    async fetch(url) {
        const r = await fetch(url).catch(() => { throw new HubError("Couldn't open your online copies. If you just set them up, check the hub app for steps left to do.", 'copies'); });
        if (r.status === 404) return null;
        if (!r.ok) throw new HubError("Backblaze wouldn't open that copy. Try again.", 'copies');
        return new Uint8Array(await r.arrayBuffer());
    }

    // Is there anything to open? True or false.
    async look() {
        this.found = await this.server('/hub/cloud');
        this.raw = await this.fetch(this.found.index);
        return !!this.raw;
    }

    async unlock({ password, remembered }) {
        const P = HubProtocol;
        const { front, boxed } = P.unpackIndex(this.raw);
        if (remembered && remembered.salt !== front.salt) throw new HubError('Your Files password was changed. Enter the new one.', 'forget');
        const key = remembered ? remembered.key : await P.keepable(await P.deriveMaster(password, P.unb64(front.salt), front.iterations));
        const lock = await P.storageKey(key);
        let list;
        try { list = await P.unbox(lock, 'index', boxed); }
        catch { throw new HubError("That's not it. Try again.", 'password'); }
        const text = await new Response(new Blob([list]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
        this.index = JSON.parse(text);
        this.lock = lock;
        this.info = { name: this.index.name };
        this.made = this.index.made;

        // Edits from earlier that the PC hasn't picked up yet.
        const got = [];
        for (const e of this.found.edits) {
            try {
                const raw = await this.fetch(e.h);
                if (raw) got.push({ id: e.id, ...JSON.parse(new TextDecoder().decode(await P.unbox(lock, `in:${e.id}:h`, raw))) });
            } catch { /* made with another password, or already picked up */ }
        }
        const replaced = new Set(got.flatMap((e) => e.replaces || []));
        for (const e of got.sort((a, b) => a.made - b.made)) if (!replaced.has(e.id)) this.edits.set(this.at(e.dir, e.name), e);
        return { key, salt: front.salt };
    }
    at(dir, name) { return dir ? `${dir}/${name}` : name; }

    items(dir) {
        const rows = this.index.tree[dir];
        if (!rows) return null;
        const names = new Map(rows.map(([name, size, time]) => {
            const p = this.at(dir, name), folder = size < 0;
            const copied = folder ? Object.keys(this.index.files).some((f) => f.startsWith(p + '/')) : !!this.index.files[p];
            const v = !folder && this.index.files[`.hub-views/${p}.step`];       // 3D view of a SolidWorks file
            return [name, { name, dir: folder, size: folder ? 0 : size, time, copied, ...(folder && !this.index.tree[p]?.length ? { empty: true } : {}), ...(v && Math.abs(v.time - time) <= 2000 ? { view: { size: v.size, time: v.time } } : {}) }];
        }));
        for (const [p, e] of this.edits) if (e.dir === dir) names.set(e.name, { name: e.name, dir: false, size: e.size, time: e.made, copied: true, waiting: true, path: p });
        return names;
    }

    async ask(request) {
        if (request.do !== 'list') throw new HubError('Your laptop has to be on for that.', 'away');
        const items = this.items(request.path);
        if (!items) throw new HubError("That's not there anymore.", 'missing');
        return { items: [...items.values()], more: this.index.more && !request.path };
    }

    async download(path, size, time, { progress, signal } = {}) {
        const P = HubProtocol, stop = () => { if (signal && signal.aborted) throw new HubError('Cancelled.', 'cancelled'); };
        const edit = this.edits.get(path);
        if (edit) {
            const now = (await this.server('/hub/cloud')).edits.find((e) => e.id === edit.id);     // a fresh link
            const raw = now && await this.fetch(now.b);
            if (!raw) throw new HubError('Your PC already picked that up. Refresh the page.', 'changed');
            return [await P.unbox(this.lock, `in:${edit.id}:b`, raw)];
        }
        const f = this.index.files[path];
        if (!f) throw new HubError("That file isn't starred, so it needs your laptop on.", 'away');
        const { links } = await this.server('/hub/cloud/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ names: Array.from({ length: f.n }, (_, n) => `v1/f/${f.id}/${n}`) }) });
        const parts = [];
        let next = 0, done = 0;
        const worker = async () => {
            while (next < f.n) {
                stop();
                const n = next++, raw = await this.fetch(links[n]);
                if (!raw) throw new HubError('That copy was just replaced. Refresh the page.', 'changed');
                parts[n] = await P.unbox(this.lock, `file:${f.id}:${n}:${f.n}`, raw).catch(() => { throw new HubError('That copy is damaged. Open it once your laptop is on.', 'copies'); });
                if (progress) progress(++done / f.n);
            }
        };
        await Promise.all([worker(), worker(), worker()]);
        return parts;
    }

    // Leaves the change in Backblaze for the PC to pick up.
    async upload(dir, name, blob, { mode = 'new', time, progress } = {}) {
        const P = HubProtocol;
        if (blob.size > 20 * 1024 * 1024) throw new HubError('Files over 20 MB need your laptop on.', 'away');
        const items = this.items(dir) || new Map();
        const same = [...items.keys()].find((n) => n.toLowerCase() === name.toLowerCase());
        if (same && mode === 'new') throw new HubError('There is already something with that name.', 'exists');
        if (same && mode === 'replace' && items.get(same).dir) throw new HubError("A folder has that name, so it can't be replaced.", 'exists');
        if (same && mode === 'both') {
            const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
            for (let n = 1; items.has(name); n++) name = `${stem} (${n})${ext}`;
        } else if (same) name = same;
        const path = this.at(dir, name), before = this.edits.get(path), id = crypto.randomUUID();
        const old = same && mode === 'replace' ? items.get(same) : null;
        const e = {
            kind: before ? before.kind : old ? 'save' : 'new', dir, name, size: blob.size, made: Date.now(),
            time: before ? before.time : old ? (time === undefined ? old.time : time) : undefined,
            replaces: before ? [before.id, ...(before.replaces || [])] : [],
        };
        const send = async (part, bytes) => this.server(`/hub/cloud/edit/${id}/${part}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: await P.box(this.lock, `in:${id}:${part}`, bytes) });
        await send('b', new Uint8Array(await blob.arrayBuffer()));
        await send('h', new TextEncoder().encode(JSON.stringify(e)));
        this.edits.set(path, { id, ...e });
        if (progress) progress(1);
        return { name, size: e.size, time: e.made };
    }
    close() {}
}
