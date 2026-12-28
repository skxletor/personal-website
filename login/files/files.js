// The Files page: buttons, lists and pop-ups.
(function () {
    const $ = (id) => document.getElementById(id);
    const token = localStorage.getItem('token');
    if (!token) { location.href = '../'; return; }

    const IDLE_LOCK_MS = 30 * 60 * 1000;
    const PREVIEW_LIMIT = 100 * 1024 * 1024;
    const DOWNLOAD_LIMIT = 500 * 1024 * 1024;
    const TEXT_LIMIT = 2 * 1024 * 1024;
    const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
    const VIDEO = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
    const AUDIO = { mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg' };
    const MODELS = new Set('stl obj 3mf glb step stp iges igs'.split(' '));
    const SOLIDWORKS = new Set(['sldprt', 'sldasm']);
    const TEXT = new Set('txt md csv tsv json xml html css js ts py m c h cpp hpp ino java gcode nc log ini cfg yaml yml tex bat ps1 sh'.split(' '));
    const ext = (name) => (name.match(/\.([^.]+)$/) || ['', ''])[1].toLowerCase();

    let canStar = false, hub = null, path = '', openFile = null, retry = 1000, loadCount = 0, lastTouch = Date.now(), remembered = null, session = null, src = null, turn = 0;

    // ---- Small helpers ----
    function el(tag, props = {}, ...kids) {
        const n = Object.assign(document.createElement(tag), props);
        n.append(...kids);
        return n;
    }
    function size(n) {
        if (n < 1000) return `${n} B`;
        for (const u of ['KB', 'MB', 'GB']) { n /= 1000; if (n < 999.5 || u === 'GB') return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${u}`; }
    }
    const when = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const inPath = (name) => (path ? `${path}/${name}` : name);
    function notice(text, where = 'notice') { const n = $(where); n.textContent = text || ''; n.hidden = !text; }

    // A pop-up question. Gives back the button's value, or null if closed.
    function ask({ title, text = '', value = null, buttons }) {
        const d = $('ask'), input = $('ask-input');
        $('ask-title').textContent = title;
        $('ask-text').textContent = text;
        input.hidden = value === null;
        input.value = value || '';
        input.setAttribute('aria-label', title);
        $('ask-buttons').replaceChildren(...buttons.map(([label, val, main]) =>
            el('button', { type: 'submit', value: val, textContent: label, className: main ? 'btn main' : 'btn' })));
        d.returnValue = '';
        d.showModal();
        if (value !== null) { input.focus(); const dot = value.lastIndexOf('.'); input.setSelectionRange(0, dot > 0 ? dot : value.length); }
        // Enter should press the main button, not the first one.
        input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('ask-buttons').querySelector('.main').click(); } };
        return new Promise((done) => {
            d.onclose = () => done(d.returnValue ? { choice: d.returnValue, text: input.value.trim() } : null);
        });
    }

    // ---- Connecting ----
    function gate(title, text, form) {
        $('gate').hidden = false;
        $('browser').hidden = true;
        $('gate-title').textContent = title;
        $('gate-text').textContent = text;
        $('unlock').hidden = !form;
        if (form && matchMedia('(hover: hover)').matches) $('files-password').focus();
    }
    function pc(text, on) { $('pc').textContent = text; $('pc').classList.toggle('on', !!on); }

    // The page always keeps a line open to hear when the PC comes and goes (hub).
    // Files come from "src": that same line, or the online copies while it's off.
    const know = () => remembered || session;
    function connect() {
        hub = new HubConnection({
            online(yes) {
                retry = 1000;
                turn++;
                if (yes) goLive(); else goAway(turn);
            },
            lost(reason) {
                turn++;
                if (reason === 'login') { logOut(); return; }
                pc('Reconnecting');
                src = null;
                gate('Connecting to the server', 'This can take up to a minute if the server was asleep.');
                setTimeout(connect, retry);
                retry = Math.min(retry * 2, 20000);
            },
        });
        hub.connect(token);
    }
    function logOut() { localStorage.removeItem('token'); Remember.forget().then(() => { location.href = '../'; }); }

    function goLive() {
        pc('PC connected', true);
        if (know()) {
            gate('Unlocking', 'One moment.');
            unlock(hub, {});
        } else locked(hub, 'Unlock your files', 'Enter the Files password you set in the hub app.');
    }
    async function goAway(now) {
        pc('PC offline');
        src = null;
        gate('Your PC is offline', 'Looking for online copies.');
        const copies = new CopiesConnection(token);
        try {
            const any = await copies.look();
            if (now !== turn) return;
            if (!any) return gate('Your PC is offline', "Nothing has been copied online yet. Turn on your laptop, then star the files you want to open while it's off.");
            if (know()) return unlock(copies, {});
            locked(copies, 'Your PC is offline', 'You can still open your starred files. Enter your Files password.');
        } catch (e) {
            if (now !== turn) return;
            if (e.code === 'login') return logOut();
            gate('Your PC is offline', e.code === 'none' ? 'Turn on your laptop and make sure the hub app is running and connected. This page will notice on its own.' : e instanceof HubError ? e.message : 'Turn on your laptop to open your files.');
        }
    }
    let target = null;      // what the password box unlocks
    function locked(what, title, text) { target = what; gate(title, text, true); }

    $('unlock').addEventListener('submit', async (e) => {
        e.preventDefault();
        const box = $('files-password'), button = e.target.querySelector('button');
        $('unlock-error').textContent = '';
        button.disabled = true;
        button.textContent = 'Unlocking';
        try {
            await unlock(target, { password: box.value, keep: $('remember').checked });
        } finally {
            box.value = '';
            button.disabled = false;
            button.textContent = 'Unlock';
        }
    });

    async function unlock(what, { password, keep }) {
        const now = turn;
        try {
            const got = await what.unlock({ password, remembered: password === undefined ? know() : null });
            if (now !== turn) return;
            session = got;
            if (keep) remembered = await Remember.save(got);
            src = what;
            lastTouch = Date.now();
            $('gate').hidden = true;
            $('browser').hidden = false;
            const away = src !== hub;
            for (const id of ['new-folder']) $(id).hidden = away;
            $('mode').hidden = !away;
            $('mode').textContent = away ? `Your laptop is off, so these are your starred copies from ${new Date(src.made).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Anything you change is saved and goes to your laptop when it's back on.` : '';
            await load(path);
        } catch (err) {
            if (now !== turn || err.code === 'lost') return;      // the page is already reconnecting
            if (know() && err.code !== 'locked') { remembered = session = null; await Remember.forget(); }
            locked(what, 'Unlock your files', 'Enter the Files password you set in the hub app.');
            $('unlock-error').textContent = err instanceof HubError ? err.message : 'Something went wrong. Try again.';
        }
    }

    // Locking also makes this device forget, so the password is needed again.
    async function lock() {
        remembered = session = src = null;
        turn++;
        await Remember.forget();
        $('remember').checked = false;
        if ($('viewer').open) { openFile = null; $('viewer').close(); }
        if ($('ask').open) $('ask').close();
        $('list').replaceChildren();
        path = '';
        hub.close();
        connect();
    }
    $('lock').onclick = async () => { if (await okToLeave()) lock(); };
    for (const t of ['pointerdown', 'keydown']) addEventListener(t, () => { lastTouch = Date.now(); }, { passive: true });
    setInterval(() => {
        if (remembered && Date.now() > remembered.until && !$('transfers').children.length && !unsaved()) return lock();
        if (!remembered && !$('browser').hidden && Date.now() - lastTouch > IDLE_LOCK_MS && !$('transfers').children.length && !unsaved()) lock();
    }, 30000);

    // ---- The list ----
    async function load(to) {
        if (!src) return;
        const n = ++loadCount;
        try {
            const r = await src.ask({ do: 'list', path: to });
            if (n !== loadCount) return;
            path = to;
            notice(r.more ? 'This folder has a lot in it, so only the first 5,000 items are shown.' : '');
            crumbs();
            r.items.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            canStar = !!r.stars;
            $('list').replaceChildren(...r.items.map(row));
            $('empty').hidden = r.items.length > 0;
        } catch (e) {
            if (e.code === 'missing' && to) return load(to.split('/').slice(0, -1).join('/'));
            report(e);
        }
    }
    function crumbs() {
        const parts = path ? path.split('/') : [];
        const link = (label, to, last) => el('button', { type: 'button', textContent: label, disabled: last, onclick: () => load(to) });
        const out = [link(src.info.name, '', !parts.length)];
        parts.forEach((p, i) => out.push(el('span', { textContent: '/', ariaHidden: 'true' }), link(p, parts.slice(0, i + 1).join('/'), i === parts.length - 1)));
        $('crumbs').replaceChildren(...out);
    }
    function row(item) {
        const away = src !== hub, gone = away && !item.dir && !item.copied;
        const open = el('button', { type: 'button', className: 'open', onclick: () => (item.dir ? load(inPath(item.name)) : gone ? notice(`${item.name} isn't starred, so it needs your laptop on.`) : view(item)) },
            el('span', { className: 'kind', textContent: item.dir ? 'Folder' : (ext(item.name) || 'file').slice(0, 6).toUpperCase() }),
            el('span', { className: 'name', textContent: item.name }));
        const tag = item.waiting ? 'Waiting for your laptop' : gone ? 'Needs laptop' : item.star ? '\u2605' : '';
        if (tag) open.append(el('span', { className: 'tag', textContent: tag, title: item.star ? (item.dir || item.copied ? 'Starred: opens even when your laptop is off' : 'Starred: the copy is still being made') : '' }));
        const more = el('details', { className: 'more' }, el('summary', { ariaLabel: `Options for ${item.name}`, textContent: 'More' }));
        const act = (label, fn) => el('button', { type: 'button', textContent: label, onclick: () => { more.open = false; fn(item); } });
        const choices = [];
        if (!item.dir && !gone) choices.push(act('Download', save));
        if (!away) {
            if (canStar && item.star !== 'folder') choices.push(act(item.star ? 'Unstar' : 'Star', star));
            choices.push(act('Rename', rename), act('Delete', remove));
        }
        more.append(el('div', { className: 'menu' }, ...choices));
        if (!choices.length) more.style.visibility = 'hidden';
        return el('li', { className: `${item.dir ? 'folder' : ''}${gone || (away && item.dir && !item.copied && !item.empty) ? ' gone' : ''}` }, open,
            el('span', { className: 'meta', textContent: item.dir ? '' : size(item.size) }),
            el('span', { className: 'meta date', textContent: when(item.time) }), more);
    }
    document.addEventListener('click', (e) => document.querySelectorAll('.more[open]').forEach((m) => { if (!m.contains(e.target)) m.open = false; }));

    function report(e) {
        if (e.code === 'cancelled' || e.code === 'lost') return;
        if (!(e instanceof HubError)) console.error(e);
        notice(e instanceof HubError ? e.message : 'Something went wrong. Try again.');
    }

    // ---- Changing things ----
    async function star(item) {
        await src.ask({ do: 'star', path: inPath(item.name), on: !item.star }).then(async () => {
            await load(path);
            if (!item.star) notice(`Starred ${item.name}. Hub is copying it online so you can open it when your laptop is off.`);
        }, report);
    }
    async function rename(item) {
        const a = await ask({ title: `Rename ${item.name}`, value: item.name, buttons: [['Cancel', ''], ['Rename', 'ok', true]] });
        if (!a || !a.text || a.text === item.name) return;
        await src.ask({ do: 'rename', path: inPath(item.name), name: a.text }).then(() => load(path), report);
    }
    async function remove(item) {
        const a = await ask({ title: `Delete ${item.name}?`, text: 'It goes to the Recycle Bin on your PC, so you can still get it back there.', buttons: [['Keep it', ''], ['Delete', 'ok', true]] });
        if (a) await src.ask({ do: 'remove', path: inPath(item.name) }).then(() => load(path), report);
    }
    $('new-folder').onclick = async () => {
        const a = await ask({ title: 'New folder', value: '', buttons: [['Cancel', ''], ['Create', 'ok', true]] });
        if (a && a.text) await src.ask({ do: 'makeFolder', path, name: a.text }).then(() => load(path), report);
    };
    $('new-text').onclick = async () => {
        const a = await ask({ title: 'New text file', value: 'notes.txt', buttons: [['Cancel', ''], ['Create', 'ok', true]] });
        if (!a || !a.text) return;
        const name = ext(a.text) ? a.text : `${a.text}.txt`, dir = path;
        try {
            const r = await src.upload(dir, name, new Blob([]));
            await load(dir);
            view({ name: r.name, size: 0, time: r.time });
        } catch (e) { report(e); }
    };

    // ---- Moving files ----
    // With the laptop on, a file that also has an online copy comes from
    // Backblaze, which doesn't use up Render's monthly data.
    async function get(item, options, p = inPath(item.name)) {
        if (src === hub && item.copy && session) {
            try {
                const copies = new CopiesConnection(token);
                copies.lock = await HubProtocol.storageKey(session.key);
                copies.index = { files: { [p]: item.copy } };
                const parts = await copies.download(p, item.size, item.time, options);
                if (parts.reduce((n, x) => n + x.length, 0) === item.size) return parts;
            } catch (e) { if (e.code === 'cancelled') throw e; }       // otherwise get it from the laptop
        }
        return src.download(p, item.size, item.time, options);
    }
    function transfer(label) {
        const stop = new AbortController();
        const bar = el('progress', { max: 1, value: 0, ariaLabel: label });
        const li = el('li', {}, el('span', { textContent: label }), bar, el('button', { type: 'button', className: 'btn', textContent: 'Cancel', onclick: () => stop.abort() }));
        $('transfers').append(li);
        return { signal: stop.signal, progress: (p) => { bar.value = p; }, done: () => li.remove() };
    }
    async function uploadAll(files) {
        const dir = path;
        notice('');
        let trouble = '';
        for (const file of files) {
            const t = transfer(`Uploading ${file.name}`);
            try {
                await src.upload(dir, file.name, file, t).catch(async (e) => {
                    if (e.code !== 'exists') throw e;
                    const a = await ask({ title: `${file.name} is already there`, text: 'Replacing it moves the old one to the Recycle Bin on your PC.', buttons: [['Skip', ''], ['Replace', 'replace'], ['Keep both', 'both', true]] });
                    if (a) await src.upload(dir, file.name, file, { ...t, mode: a.choice });
                });
            } catch (e) {
                if (e.code === 'lost') { t.done(); return; }
                if (e.code !== 'cancelled') trouble = `${file.name}: ${e instanceof HubError ? e.message : 'could not be read. (Folders have to be uploaded file by file.)'}`;
            } finally { t.done(); }
        }
        if (dir === path) await load(path);
        if (trouble) notice(trouble);
    }
    $('upload').onclick = () => $('picker').click();
    $('picker').onchange = () => { const f = [...$('picker').files]; $('picker').value = ''; uploadAll(f); };
    addEventListener('dragover', (e) => { e.preventDefault(); if (!$('browser').hidden && !$('viewer').open) document.body.classList.add('dropping'); });
    addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
    addEventListener('drop', (e) => {
        e.preventDefault();
        document.body.classList.remove('dropping');
        if (!$('browser').hidden && !$('viewer').open && e.dataTransfer.files.length) uploadAll([...e.dataTransfer.files]);
    });

    function giveFile(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = el('a', { href: url, download: name });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    async function save(item) {
        if (item.size > DOWNLOAD_LIMIT) return notice(`${item.name} is ${size(item.size)}. Files over 500 MB are too big to download here.`);
        const t = transfer(`Downloading ${item.name}`);
        try { giveFile(new Blob(await get(item, t)), item.name); }
        catch (e) { if (e.code === 'changed') await load(path); report(e); }
        finally { t.done(); }
    }

    // ---- Looking at and editing one file ----
    const unsaved = () => !!(openFile && openFile.box && openFile.box.value !== openFile.saved);
    async function okToLeave() {
        if (!unsaved()) return true;
        return !!await ask({ title: 'Leave without saving?', text: `Your changes to ${openFile.item.name} will be lost.`, buttons: [['Keep editing', '', true], ['Leave', 'ok']] });
    }
    async function view(item) {
        const e = ext(item.name), type = IMAGES[e] || VIDEO[e] || AUDIO[e] || (e === 'pdf' && 'application/pdf');
        const isText = TEXT.has(e) && item.size <= TEXT_LIMIT;
        const me = openFile = { item, dir: path, stop: new AbortController() };
        $('viewer-name').textContent = item.name;
        $('viewer-save').hidden = true;
        notice('', 'viewer-note');
        const body = $('viewer-body');
        if (!$('viewer').open) $('viewer').showModal();
        if (SOLIDWORKS.has(e)) return solidworks(me);
        if (MODELS.has(e) && item.size <= PREVIEW_LIMIT) return model(me, inPath(item.name), item, e === 'stp' ? 'step' : e);
        if (!type && !isText || item.size > PREVIEW_LIMIT) {
            body.replaceChildren(el('p', { className: 'empty', textContent: `This kind of file (${size(item.size)}) can't be shown here. Download it to open it. To save your changes back, upload it again and choose Replace.` }));
            return;
        }
        const bar = el('progress', { max: 1, value: 0, ariaLabel: 'Loading' });
        body.replaceChildren(bar);
        try {
            let parts = [];
            if (item.size) parts = await get(item, { signal: me.stop.signal, progress: (p) => { bar.value = p; } });
            if (openFile !== me) return;
            if (isText) return edit(me, parts);
            me.blob = new Blob(parts, { type });
            me.url = URL.createObjectURL(me.blob);
            if (IMAGES[e]) body.replaceChildren(el('img', { src: me.url, alt: item.name }));
            else if (VIDEO[e]) body.replaceChildren(el('video', { src: me.url, controls: true, playsInline: true }));
            else if (AUDIO[e]) body.replaceChildren(el('audio', { src: me.url, controls: true }));
            else body.replaceChildren(el('a', { className: 'btn main', href: me.url, target: '_blank', rel: 'noopener', textContent: 'Open the PDF' }));
        } catch (err) {
            if (openFile !== me) return;
            $('viewer').close();
            if (err.code === 'changed') await load(path);
            report(err);
        }
    }
    // ---- 3D ----
    let ready3d = null;
    function load3d() {
        return ready3d = ready3d || new Promise((done, fail) => {
            document.head.append(el('script', { src: '3d/viewer3d.js?v=5', onload: done, onerror: () => { ready3d = null; fail(new HubError("The 3D viewer didn't load. Try again.", '3d')); } }));
        });
    }
    // Shows a model. "from" is the file to fetch: the file itself, or the 3D view made from it.
    async function model(me, p, from, kind, up) {
        const bar = el('progress', { max: 1, value: 0, ariaLabel: 'Loading' }), say = el('p', { className: 'empty', textContent: 'Loading' });
        $('viewer-body').replaceChildren(el('div', { className: 'wait' }, say, bar));
        try {
            const [parts] = await Promise.all([get(from, { signal: me.stop.signal, progress: (v) => { bar.value = v; } }, p), load3d()]);
            if (openFile !== me) return;
            if (p === inPath(me.item.name)) me.blob = new Blob(parts);
            say.textContent = 'Building the 3D view';
            bar.removeAttribute('value');
            await new Promise((r) => setTimeout(r, 30));
            const stage = el('div', { className: 'stage' }), tools = el('div', { className: 'tools' });
            $('viewer-body').append(stage);
            const bytes = HubProtocol.join(...parts);
            // SolidWorks calls Y up. Most other programs, and 3D printers, call Z up.
            if (!up) up = kind === 'step' && /SwSTEP|SolidWorks/i.test(new TextDecoder().decode(bytes.subarray(0, 4000))) ? 'y' : 'z';
            const v = await Viewer3D.show(stage, bytes, kind, { up, base: new URL('3d/', location.href).href, signal: me.stop.signal });
            if (openFile !== me) return v.close();
            me.close3d = v.close;
            $('viewer-body').firstChild.remove();
            v.canvas.setAttribute('aria-label', `3D view of ${me.item.name}`);
            // Sizes come in mm. The choice of units is remembered in this browser.
            let inches = localStorage.getItem('filesUnits') === 'in';
            const show = (mm) => (inches ? `${(mm / 25.4).toFixed(3)} in` : `${mm.toFixed(2)} mm`);
            const dims = el('span', { className: 'dims', title: ['stl', 'obj', 'glb'].includes(kind) ? "This kind of file doesn't say its units, so this assumes mm" : 'Overall size' });
            const panel = el('div', { className: 'panel', hidden: true }), refresh = [];
            const redo = () => { dims.textContent = v.size.map((n) => (inches ? (n / 25.4).toFixed(3) : n.toFixed(2))).join(' \u00d7 ') + (inches ? ' in' : ' mm'); refresh.forEach((f) => f()); };
            const units = el('button', { type: 'button', className: 'btn', onclick: () => { inches = !inches; localStorage.setItem('filesUnits', inches ? 'in' : 'mm'); units.textContent = inches ? 'Use mm' : 'Use inches'; redo(); }, textContent: inches ? 'Use mm' : 'Use inches' });

            // Section view: one row for each direction.
            const cutRows = ['x', 'y', 'z'].map((axis, i) => {
                const low = v.low[i], high = v.high[i], cut = { at: (low + high) / 2, flip: false };
                const on = el('input', { type: 'checkbox', ariaLabel: `Cut across ${axis.toUpperCase()}` }), value = el('output', {});
                const slide = el('input', { type: 'range', min: 0, max: 1000, value: 500, ariaLabel: `Where to cut ${axis.toUpperCase()}` });
                const apply = () => { value.textContent = show(cut.at); v.section(axis, on.checked ? { ...cut } : null); };
                on.onchange = apply;
                slide.oninput = () => { cut.at = low + ((high - low) * slide.value) / 1000; on.checked = true; apply(); };
                const flip = el('button', { type: 'button', className: 'btn', textContent: 'Flip', onclick: () => { cut.flip = !cut.flip; on.checked = true; apply(); } });
                refresh.push(() => { value.textContent = show(cut.at); });
                return { row: el('div', { className: 'cut' }, el('label', {}, on, axis.toUpperCase()), slide, value, flip), clear: () => { on.checked = false; apply(); } };
            });
            const cutBox = el('div', { hidden: true }, el('p', { textContent: 'With two or three cuts, only what is past all of them is removed.' }), ...cutRows.map((c) => c.row));

            // Measuring: click one thing for its size, or two for what's between them.
            const result = el('div', { hidden: true, role: 'status' });
            let last = null;
            const area = (n) => (inches ? `${(n / 645.16).toFixed(3)} in\u00b2` : `${n.toFixed(2)} mm\u00b2`);
            const say2 = (r) => (r.unit === 'angle' ? `${r.value.toFixed(2)}\u00b0` : r.unit === 'area' ? area(r.value) : r.unit === 'xyz' ? r.value.map((n, i) => `${'XYZ'[i]} ${show(Math.abs(n) < 5e-5 ? 0 : n)}`).join(', ') : show(r.value));
            const tell = (m) => {
                last = m;
                if (!m) return;
                if (!m.names.length) return result.replaceChildren(el('p', { textContent: 'Click a corner, edge or face to see its size. Click a second one to measure between them.' }));
                result.replaceChildren(el('p', { className: 'picked', textContent: m.names.join(' to ') }), ...(m.main ? [el('p', { textContent: m.main.label }), el('strong', { textContent: say2(m.main) })] : []),
                    ...m.rows.map((r) => el('p', { textContent: `${r.label}: ${say2(r)}` })));
            };
            refresh.push(() => tell(last));
            // Parts: uncheck one to hide it. A sub-assembly's box covers everything in it.
            const partBox = el('div', { hidden: true }), rows = [];
            const inIt = (n) => (n.kids ? n.kids.flatMap(inIt) : [n.mesh]);
            const total = v.parts.flatMap(inIt).length;
            const partRow = (n) => {
                const all = inIt(n), tick = el('input', { type: 'checkbox', checked: true }), line = el('div', { className: 'part-row' });
                const row = { n, tick, kids: [] }, kids = n.kids && el('ul', { hidden: total > 30 });
                rows.push(row);
                if (kids) {
                    for (const k of n.kids) { const r = partRow(k); row.kids.push(r.row); kids.append(r.item); }
                    const open = el('button', { type: 'button', className: 'open-part', onclick: () => { kids.hidden = !kids.hidden; label(); } });
                    const label = () => { open.textContent = kids.hidden ? '+' : '-'; open.ariaExpanded = String(!kids.hidden); open.ariaLabel = `${kids.hidden ? 'Show' : 'Hide'} what's in ${n.label}`; };
                    label();
                    line.append(open);
                }
                line.prepend(el('label', {}, tick, el('span', { textContent: n.label })));
                line.onpointerenter = (e) => { if (e.pointerType === 'mouse') v.point(all); };
                line.onpointerleave = () => v.point(null);
                tick.onchange = () => { v.showParts(all, tick.checked); sync(row, tick.checked); above(); };
                return { row, item: el('li', {}, line, ...(kids ? [kids] : [])) };
            };
            const sync = (r, on) => { r.tick.checked = on; r.tick.indeterminate = false; r.kids.forEach((k) => sync(k, on)); };
            const above = () => { for (const r of [...rows].reverse()) if (r.kids.length) { r.tick.checked = r.kids.every((k) => k.tick.checked); r.tick.indeterminate = !r.tick.checked && r.kids.some((k) => k.tick.checked || k.tick.indeterminate); } };
            if (total) {
                const tops = v.parts.map(partRow), everything = v.parts.flatMap(inIt);
                const setAll = (on) => { v.showParts(everything, on); tops.forEach((t) => sync(t.row, on)); };
                partBox.append(el('div', { className: 'part-all' }, el('button', { type: 'button', className: 'btn', textContent: 'Show all', onclick: () => setAll(true) }), el('button', { type: 'button', className: 'btn', textContent: 'Hide all', onclick: () => setAll(false) })),
                    el('ul', { className: 'part-list', ariaLabel: 'Parts' }, ...tops.map((t) => t.item)));
            }
            const partButton = el('button', { type: 'button', className: 'btn', textContent: 'Parts', ariaExpanded: 'false', onclick: () => {
                partBox.hidden = !partBox.hidden;
                partButton.classList.toggle('main', !partBox.hidden);
                partButton.ariaExpanded = String(!partBox.hidden);
                v.point(null);
                tidy();
            } });
            const tidy = () => { panel.hidden = [cutBox, result, mouse, partBox].every((b) => b.hidden); };
            const cutButton = el('button', { type: 'button', className: 'btn', textContent: 'Section', ariaExpanded: 'false', onclick: () => {
                cutBox.hidden = !cutBox.hidden;
                cutButton.classList.toggle('main', !cutBox.hidden);
                cutButton.ariaExpanded = String(!cutBox.hidden);
                if (cutBox.hidden) cutRows.forEach((c) => c.clear());
                tidy();
            } });
            const measureButton = el('button', { type: 'button', className: 'btn', textContent: 'Measure', ariaPressed: 'false', onclick: () => {
                result.hidden = !result.hidden;
                measureButton.classList.toggle('main', !result.hidden);
                measureButton.ariaPressed = String(!result.hidden);
                last = null;
                v.measure(result.hidden ? null : tell);
                tidy();
            } });
            // How to move around, and SolidWorks' own "reverse the wheel" setting.
            const wheel = el('input', { type: 'checkbox', checked: localStorage.getItem('filesWheel') === 'reversed' });
            wheel.onchange = () => { localStorage.setItem('filesWheel', wheel.checked ? 'reversed' : ''); v.reverse(wheel.checked); };
            v.reverse(wheel.checked);
            const mouse = el('div', { hidden: true }, el('dl', { className: 'keys' }, ...[['Middle drag', 'Turn'], ['Ctrl + middle drag', 'Slide'], ['Shift + middle drag', 'Zoom'], ['Alt + middle drag', 'Roll'], ['Wheel', 'Zoom at the pointer'], ['Middle double-click, or F', 'Fit to screen'], ['Middle click on the model', 'Turn around that spot'], ['Arrow keys', 'Turn a little']].flatMap(([k, d]) => [el('dt', { textContent: k }), el('dd', { textContent: d })])),
                el('p', { textContent: 'On a touchpad, left drag turns and right drag slides. On a phone, one finger turns, and two slide and zoom.' }), el('label', { className: 'check' }, wheel, 'Reverse the wheel'));
            const mouseButton = el('button', { type: 'button', className: 'btn', textContent: 'Controls', ariaExpanded: 'false', onclick: () => {
                mouse.hidden = !mouse.hidden;
                mouseButton.classList.toggle('main', !mouse.hidden);
                mouseButton.ariaExpanded = String(!mouse.hidden);
                tidy();
            } });
            panel.append(result, cutBox, partBox, mouse);
            const lines = el('button', { type: 'button', className: 'btn', textContent: 'Hide edges', onclick: () => { const on = lines.textContent === 'Show edges'; v.edges(on); lines.textContent = on ? 'Hide edges' : 'Show edges'; } });
            tools.append(el('button', { type: 'button', className: 'btn', textContent: 'Reset view', onclick: v.home }), ...(v.canEdge ? [lines] : []), ...(total ? [partButton] : []), cutButton, measureButton, units, mouseButton);
            stage.append(tools, panel, dims);
            redo();
            v.home();
        } catch (err) {
            if (openFile !== me) return;
            const text = err instanceof HubError ? err.message : /WebGL/i.test(err.message) ? "This browser can't show 3D. Try another one." : err.plain ? err.message : "That file couldn't be shown. Try downloading it instead.";
            $('viewer-body').replaceChildren(el('p', { className: 'empty', textContent: text }));
        }
    }
    // SolidWorks files are shown from a copy that SolidWorks on the laptop makes.
    async function solidworks(me) {
        const { item } = me, p = inPath(item.name);
        if (item.view) return model(me, `.hub-views/${p}.step`, item.view, 'step', 'y');
        const text = el('p', { className: 'empty' }), panel = el('div', { className: 'ask3d' }, text);
        $('viewer-body').replaceChildren(panel);
        if (src !== hub) { text.textContent = "There's no 3D view of this yet. Open it here once while your laptop is on, and Hub will make one."; return; }
        const make = el('button', { type: 'button', className: 'btn main', textContent: 'Make a 3D view' });
        text.textContent = 'SolidWorks on your laptop needs to make a 3D view of this first. It only has to do that once, until you change the file.';
        panel.append(make);
        make.onclick = async () => {
            make.hidden = true;
            const bar = el('progress', { ariaLabel: 'Working' });
            panel.append(bar);
            text.textContent = 'Starting SolidWorks on your laptop. This can take a couple of minutes.';
            try {
                await src.ask({ do: 'makeView', path: p });
                for (;;) {
                    await new Promise((r) => setTimeout(r, 2000));
                    if (openFile !== me) return;
                    lastTouch = Date.now();
                    const s = await src.ask({ do: 'viewState', path: p });
                    if (s.state === 'working') text.textContent = 'SolidWorks is making the 3D view.';
                    if (s.state === 'failed') throw new HubError(s.why, '3d');
                    if (s.state === 'ready' || s.state === 'none') break;
                }
                const r = await src.ask({ do: 'list', path: me.dir }), now = r.items.find((i) => i.name === item.name);
                if (openFile !== me) return;
                if (!now || !now.view) throw new HubError('The file changed while that was happening. Try again.', '3d');
                me.item = now;
                load(path);
                solidworks(me);
            } catch (err) {
                if (openFile !== me) return;
                bar.remove();
                make.hidden = false;
                make.textContent = 'Try again';
                text.textContent = err instanceof HubError ? err.message : 'Something went wrong. Try again.';
            }
        };
    }
    function edit(me, parts) {
        let bytes = HubProtocol.join(...parts), text;
        me.bom = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch {
            $('viewer-body').replaceChildren(el('p', { className: 'empty', textContent: "This file isn't saved as normal text, so editing it here could scramble it. Download it instead." }));
            return;
        }
        me.crlf = /\r\n/.test(text);         // keep Windows-style line endings if it had them
        me.box = el('textarea', { spellcheck: false, value: text });
        me.box.setAttribute('aria-label', `Contents of ${me.item.name}`);
        me.saved = me.box.value;
        $('viewer-body').replaceChildren(me.box);
        $('viewer-save').hidden = false;
    }
    $('viewer-save').onclick = async () => {
        const me = openFile, button = $('viewer-save');
        const now = me.box.value;
        const text = (me.bom ? '\uFEFF' : '') + (me.crlf ? now.replace(/\n/g, '\r\n') : now);
        if (!src) return notice('Not saved. The connection dropped, so press Download to keep your changes.', 'viewer-note');
        button.disabled = true;
        try {
            let r;
            try { r = await src.upload(me.dir, me.item.name, new Blob([text]), { mode: 'replace', time: me.item.time }); }
            catch (e) {
                if (e.code !== 'changed') throw e;
                const a = await ask({ title: 'This file also changed on your PC', text: 'Keep both saves yours as a second copy, so nothing is lost.', buttons: [['Not yet', ''], ['Keep both', 'both', true]] });
                if (!a) return;
                r = await src.upload(me.dir, me.item.name, new Blob([text]), { mode: 'both' });
                me.item = { ...me.item, name: r.name };
                $('viewer-name').textContent = r.name;
            }
            me.item = { ...me.item, size: r.size, time: r.time };
            me.saved = now;
            notice(src === hub ? 'Saved to your PC.' : "Saved. It'll go to your laptop when it's back on.", 'viewer-note');
            load(path);
        } catch (e) {
            notice(e.code === 'lost' ? 'Not saved. The connection dropped, so press Download to keep your changes.' : e instanceof HubError ? `Not saved. ${e.message}` : 'Not saved. Try again.', 'viewer-note');
        } finally { button.disabled = false; }
    };
    $('viewer-save-as').onclick = () => {
        if (openFile.box) return giveFile(new Blob([openFile.box.value]), openFile.item.name);
        if (openFile.blob) return giveFile(openFile.blob, openFile.item.name);
        const item = openFile.item;
        $('viewer').close();
        save(item);
    };
    $('viewer-close').onclick = async () => { if (await okToLeave()) $('viewer').close(); };
    $('viewer').addEventListener('cancel', (e) => { if (unsaved()) { e.preventDefault(); $('viewer-close').click(); } });
    $('viewer').addEventListener('close', () => {
        if (!openFile) return;
        openFile.stop.abort();
        if (openFile.close3d) openFile.close3d();
        if (openFile.url) { const u = openFile.url; setTimeout(() => URL.revokeObjectURL(u), 60000); }
        openFile = null;
        $('viewer-body').replaceChildren();
    });
    addEventListener('beforeunload', (e) => { if (unsaved() || $('transfers').children.length) e.preventDefault(); });

    gate('Connecting to the server', 'This can take up to a minute if the server was asleep.');
    Remember.load().then((r) => { remembered = r; connect(); });
})();
