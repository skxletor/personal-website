// "Remember me on this device." Keeps the unlock key, never the password, in
// this browser for 3 days. The browser will use the key but won't show it, so
// it can't be copied off this device.
const Remember = (function () {
    const DAYS = 3;
    const NAME = 'hub-files';

    function store(mode, work) {
        return new Promise((done, fail) => {
            const open = indexedDB.open(NAME, 1);
            open.onupgradeneeded = () => open.result.createObjectStore('keys');
            open.onerror = () => fail(open.error);
            open.onsuccess = () => {
                const db = open.result, t = db.transaction('keys', mode), r = work(t.objectStore('keys'));
                t.oncomplete = () => { db.close(); done(r.result); };
                t.onerror = t.onabort = () => { db.close(); fail(t.error); };
            };
        });
    }

    return {
        async save({ key, salt }) {
            const saved = { key, salt, until: Date.now() + DAYS * 24 * 60 * 60 * 1000 };
            try { await store('readwrite', (s) => s.put(saved, 'main')); return saved; } catch { return null; }
        },
        async load() {
            try {
                const saved = await store('readonly', (s) => s.get('main'));
                if (saved && Date.now() < saved.until) return saved;
                if (saved) await this.forget();
            } catch { /* some private windows don't allow saving */ }
            return null;
        },
        forget: () => store('readwrite', (s) => s.delete('main')).catch(() => {}),
    };
})();
